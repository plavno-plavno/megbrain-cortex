import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import type { z } from 'zod';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import type { directCommand } from './direct.controller';

type Command = z.infer<typeof directCommand>;
type Dialog = { id: number; last_seq: number };
const unavailable = () => new NotFoundException({ code: 'direct_unavailable' });

@Injectable()
export class DirectService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService,
  ) {}

  async execute(me: number, cmd: Command) {
    const tenant = this.config.getOrThrow<string>('cortex.tenant');
    if (cmd.op === 'list') return this.list(me, tenant, cmd.directory);
    const other = cmd.peer;
    if (me === other) throw unavailable();
    const low = Math.min(me, other);
    const high = Math.max(me, other);
    return this.ds.transaction(async (m) => {
      // Lock both identities in one order, even on simultaneous first sends.
      const users: { id: number; org: number | null; active: boolean }[] =
        await m.query(
          `SELECT id, "organizationId" org, ("statusId"=$3 AND "deletedAt" IS NULL) active
        FROM "user" WHERE id IN ($1,$2) ORDER BY id FOR SHARE`,
          [low, high, StatusEnum.active],
        );
      const actor = users.find((u) => u.id === me);
      const peer = users.find((u) => u.id === other);
      if (!actor?.active || !actor.org)
        throw new ForbiddenException({ code: 'direct_forbidden' });
      const available = peer?.active && peer.org === actor.org;
      const pair = [tenant, actor.org, low, high];
      if (cmd.op === 'send') {
        if (!available) throw unavailable();
        await m.query(
          `INSERT INTO direct_dialog(tenant,organization_id,low_id,high_id)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          pair,
        );
      }
      const [dialog]: Dialog[] = await m.query(
        `SELECT id, last_seq FROM direct_dialog
        WHERE tenant=$1 AND organization_id=$2 AND low_id=$3 AND high_id=$4
        ${cmd.op === 'history' ? '' : 'FOR UPDATE'}`,
        pair,
      );
      if (cmd.op === 'history') {
        if (!dialog && !available) throw unavailable();
        return this.history(m, dialog, me, cmd);
      }
      if (!dialog) throw unavailable();
      if (cmd.op === 'read') {
        if (cmd.seq > dialog.last_seq) throw unavailable();
        const field = low === me ? 'low_read' : 'high_read';
        await m.query(
          `UPDATE direct_dialog SET ${field}=greatest(${field},$2) WHERE id=$1`,
          [dialog.id, cmd.seq],
        );
        return { seq: cmd.seq };
      }
      const [prior]: { seq: number; body: string }[] = await m.query(
        'SELECT seq,body FROM direct_message WHERE dialog_id=$1 AND sender_id=$2 AND client_id=$3',
        [dialog.id, me, cmd.clientId],
      );
      if (prior) {
        if (prior.body !== cmd.text)
          throw new ConflictException({ code: 'id_conflict' });
        return { seq: prior.seq };
      }
      const seq = dialog.last_seq + 1;
      await m.query(
        `WITH saved AS (
        INSERT INTO direct_message(dialog_id,seq,sender_id,client_id,body) VALUES ($1,$2,$3,$4,$5) RETURNING sent_at
      ) UPDATE direct_dialog SET last_seq=$2,last_at=saved.sent_at FROM saved WHERE id=$1`,
        [dialog.id, seq, me, cmd.clientId, cmd.text],
      );
      return { seq };
    });
  }

  private async history(
    m: EntityManager,
    dialog: Dialog | undefined,
    me: number,
    cmd: Extract<Command, { op: 'history' }>,
  ) {
    if (!dialog) return { messages: [], more: false };
    const forwards = cmd.after !== undefined;
    const rows: unknown[] = await m.query(
      `SELECT seq,sender_id=$2 AS mine, body AS text, sent_at AS at
      FROM direct_message WHERE dialog_id=$1 AND seq ${forwards ? '>' : '<'} $3
      ORDER BY seq ${forwards ? 'ASC' : 'DESC'} LIMIT 61`,
      [dialog.id, me, cmd.after ?? cmd.before ?? 2147483647],
    );
    const messages = rows.slice(0, 60);
    return {
      messages: forwards ? messages : messages.reverse(),
      more: rows.length > 60,
    };
  }

  // A single snapshot. Never expose another organization's profile or message previews.
  private async list(me: number, tenant: string, directory: boolean) {
    const [snapshot] = await this.ds.query(
      `
      WITH actor AS (
        SELECT "organizationId" org FROM "user" WHERE id=$1 AND "statusId"=$3
        AND "deletedAt" IS NULL AND "organizationId" IS NOT NULL
      ), dialogs AS (
        SELECT d.*, CASE WHEN low_id=$1 THEN high_id ELSE low_id END peer,
          CASE WHEN low_id=$1 THEN low_read ELSE high_read END seen,
          CASE WHEN low_id=$1 THEN high_read ELSE low_read END theirs
        FROM direct_dialog d JOIN actor ON organization_id=actor.org
        WHERE tenant=$2 AND (low_id=$1 OR high_id=$1)
      ), people AS (
        SELECT u.id, COALESCE(NULLIF(trim(concat_ws(' ',u."firstName",u."lastName")),''),u.email) AS name,
          u.email, dep.name department, CASE WHEN $4 THEN coalesce(av.custom_picture,av.google_picture) END avatar
        FROM "user" u JOIN actor ON u."organizationId"=actor.org
        LEFT JOIN departments dep ON dep.id=u."departmentId" AND dep."archivedAt" IS NULL
        LEFT JOIN user_avatar av ON $4 AND av.user_id=u.id
        WHERE u.id<>$1 AND u."statusId"=$3 AND u."deletedAt" IS NULL
        AND ($4 OR u.id IN (SELECT peer FROM dialogs))
      )
      SELECT org, coalesce((SELECT json_agg(t) FROM (
        SELECT 'user:'||coalesce(p.id,d.peer) AS id, p.name,p.email,p.department,p.avatar,
          coalesce(d.last_seq,0) AS seq, coalesce(d.seen,0) AS seen, coalesce(d.theirs,0) AS "peerSeen",
          d.last_at AS at, incoming.unread, last.seq AS latest, incoming.first, last.sent_at AS received
        FROM people p FULL JOIN dialogs d ON d.peer=p.id
        CROSS JOIN LATERAL (
          SELECT count(*)::int AS unread, min(seq) AS first
          FROM direct_message WHERE dialog_id=d.id AND sender_id=d.peer AND seq>d.seen
        ) incoming
        LEFT JOIN LATERAL (
          SELECT seq,sent_at FROM direct_message WHERE dialog_id=d.id AND sender_id=d.peer
          ORDER BY seq DESC LIMIT 1
        ) last ON true ORDER BY d.last_at DESC NULLS LAST,p.name,p.id
      ) t),'[]') peers FROM actor`,
      [me, tenant, StatusEnum.active, directory],
    );
    if (!snapshot) throw new ForbiddenException({ code: 'direct_forbidden' });
    return snapshot;
  }
}
