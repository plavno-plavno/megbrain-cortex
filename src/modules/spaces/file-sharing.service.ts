import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { MailgunService } from '@modules/mailer/mailgun';
import { MailerService } from '@modules/mailer/mailer.service';
import { StatusEnum } from '@modules/statuses/statuses.enum';

const uuid = z.string().uuid();
const source = {
  spaceId: z
    .string()
    .regex(/^[\w-]{1,64}$/)
    .optional(),
  path: z.string().min(1).max(1024),
};
const mode = z.enum(['internal', 'email', 'link']);
const email = z
  .string()
  .trim()
  .max(254)
  .email()
  .transform((s) => s.toLowerCase());
const id = z.number().int().positive().max(2147483647);
export const secret = z.string().regex(/^[\w-]{43}$/);
export const shareCommands = z.discriminatedUnion('op', [
  z.object({ op: z.literal('describe'), ...source }).strict(),
  z
    .object({
      op: z.literal('create'),
      ...source,
      fileId: uuid,
      mode,
      recipient: id.optional(),
      email: email.optional(),
      days: z.number().int().min(1).max(365).optional(),
      message: z.string().trim().max(500).default(''),
    })
    .strict(),
  z.object({ op: z.literal('list') }).strict(),
  z
    .object({
      op: z.literal('action'),
      id: uuid,
      action: z.enum([
        'revoke',
        'reject',
        'approve',
        'resend',
        'rotate',
        'download',
        'history',
        'read',
        'extend',
      ]),
      days: z.number().int().positive().max(365).optional(),
    })
    .strict(),
]);
export const sharePolicy = z
  .object({
    links: z.boolean(),
    maxDays: z.number().int().positive().max(365),
    domains: z
      .array(
        z
          .string()
          .toLowerCase()
          .max(253)
          .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/),
      )
      .max(100),
  })
  .strict();
const metadata = z.object({
  fileId: uuid,
  size: z.number().int().nonnegative(),
  name: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sensitivity: z.enum(['public', 'internal', 'confidential']),
});
type Command = z.infer<typeof shareCommands>;
type Policy = z.infer<typeof sharePolicy> & {
  external: boolean;
  defaultSensitivity: string;
};
type Grant = {
  id: string;
  tenant: string;
  org: number;
  sender: number;
  space_id: string | null;
  membership: number | null;
  file_id: string;
  name: string;
  size: number;
  mode: z.infer<typeof mode>;
  recipient: number | null;
  email: string | null;
  message: string;
  state: string;
  sensitivity: string;
  reviewer: number | null;
  approved_by: number | null;
  expires_at: Date | null;
  delivery: string | null;
  sent_at: Date | null;
  code_hash: string | null;
  code_deadline: Date | null;
  code_sent: Date | null;
  attempts: number;
  token_hash: string | null;
};
const hash = (input: string) =>
  createHash('sha256').update(input).digest('hex');
const random = () => randomBytes(32).toString('base64url');
function deny(): never {
  throw new ForbiddenException({ code: 'share_unavailable' });
}
const seconds = (date: Date | null) =>
  date ? (Date.now() - date.getTime()) / 1000 : Infinity;
const tooSoon = () => new HttpException({ code: 'slow_down' }, 429);

@Injectable()
export class FileSharingService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService,
    private readonly mail: MailerService,
    private readonly mailgun: MailgunService,
  ) {}
  // Sharing can use the configured Mailgun connector independently of system notifications.
  private async send(message: { to: string; subject: string; text: string }) {
    if (process.env.MERIDIAN_SHARE_MAILER === 'mailgun') {
      await this.mailgun.manual(message);
      return;
    }
    await this.mail.sendMail({ ...message, templatePath: '', context: {} });
  }
  private get tenant() {
    return this.config.getOrThrow<string>('cortex.tenant');
  }
  private get origin() {
    const url = new URL(
      process.env.MERIDIAN_SHARE_ORIGIN ||
        this.config.getOrThrow<string>('sso.publicUrl'),
    );
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1')
      throw new ServiceUnavailableException();
    return url.origin;
  }
  async policy(m = this.ds.manager): Promise<Policy> {
    const [p] =
      await m.query(`SELECT COALESCE((context_policy->>'allowExternalShare')::boolean,false) AS external,
     COALESCE(context_policy->>'defaultSensitivity','internal') AS "defaultSensitivity"
     FROM tenant_policy WHERE id=1`);
    const [settings] = await m.query(
      'SELECT links,domains,max_days AS "maxDays" FROM file_share_policy WHERE tenant=$1',
      [this.tenant],
    );
    return {
      ...(p ?? { external: false, defaultSensitivity: 'internal' }),
      ...(settings ?? { links: false, domains: [], maxDays: 30 }),
    };
  }
  async configure(raw: unknown) {
    const parsed = sharePolicy.safeParse(raw);
    if (!parsed.success) throw new BadRequestException();
    const { links, maxDays, domains } = parsed.data;
    await this.ds.query(
      `INSERT INTO file_share_policy(tenant,links,domains,max_days) VALUES($1,$2,$3,$4)
    ON CONFLICT(tenant) DO UPDATE SET links=$2,domains=$3,max_days=$4`,
      [this.tenant, links, domains, maxDays],
    );
    return this.policy();
  }
  async audit() {
    return this.ds.query(
      `SELECT e.at,e.kind,e.actor,s.id,s.mode,s.sender,s.email,s.recipient,s.space_id,s.name
     FROM file_share_event e JOIN file_share s ON s.id=e.share_id WHERE tenant=$1 ORDER BY e.id DESC LIMIT 250`,
      [this.tenant],
    );
  }
  private async event(
    m: EntityManager,
    sid: string,
    kind: string,
    actor: number | null = null,
  ) {
    await m.query(
      'INSERT INTO file_share_event(share_id,kind,actor) VALUES($1,$2,$3)',
      [sid, kind, actor],
    );
  }
  private async org(m: EntityManager, user: number) {
    const [row] = await m.query(
      'SELECT "organizationId" org FROM "user" WHERE id=$1 AND "statusId"=$2 AND "deletedAt" IS NULL',
      [user, StatusEnum.active],
    );
    if (!row?.org) deny();
    return Number(row.org);
  }
  private async member(m: EntityManager, user: number, space?: string | null) {
    if (!space) return { owner: user, membership: null, editor: false };
    const [row] = await m.query(
      `SELECT s.owner_id AS owner,a.id AS membership,a.role='editor' AS editor
      FROM space s JOIN space_member a ON s.id=a.space_id AND a.subject_id=$1 AND a.subject_type='user'
      WHERE s.tenant=$2 AND s.id=$3 AND s.status='active' AND NOT s.orphaned
      AND ((a.role='owner' AND s.owner_id=$1) OR a.role='editor')`,
      [user, this.tenant, space],
    );
    if (!row) deny();
    return row as { owner: number; membership: number; editor: boolean };
  }
  private async snapshot(
    user: number,
    cmd: Extract<Command, { op: 'create' | 'describe' }>,
    policy: Policy,
  ) {
    const cfg = this.config.getOrThrow<{ url: string; token: string }>(
      'cortex.space',
    );
    if (!cfg?.url || !cfg.token) throw new ServiceUnavailableException();
    const res = await fetch(new URL('/v1/internal/file-snapshots', cfg.url), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        authorization: 'Bearer ' + cfg.token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        tenant: this.tenant,
        spaceId: cmd.spaceId
          ? 'shared:' + cmd.spaceId
          : 'personal:user:' + user,
        path: cmd.path,
        confidentialDefault: policy.defaultSensitivity === 'confidential',
        fileId: cmd.op === 'create' ? cmd.fileId : undefined,
      }),
    });
    if (res.status === 409)
      throw new ConflictException({ code: 'file_changed' });
    if (res.status === 413)
      throw new BadRequestException({ code: 'file_too_large' });
    if (!res.ok) throw new NotFoundException({ code: 'share_unavailable' });
    return metadata.parse(await res.json());
  }
  private checkPolicy(
    p: Policy,
    kind: Grant['mode'],
    address: string | null | undefined,
    level: string,
  ) {
    if (kind === 'internal') return;
    if (
      !p.external ||
      level === 'confidential' ||
      (kind === 'link' &&
        (!p.links || level !== 'public' || p.domains.length > 0))
    )
      deny();
    if (
      p.domains.length &&
      (!address || !p.domains.includes(address.split('@')[1]))
    )
      deny();
  }
  private async check(m: EntityManager, g: Grant, desired = 'active') {
    if (
      g.tenant !== this.tenant ||
      g.state !== desired ||
      (seconds(g.expires_at) >= 0 && g.expires_at)
    )
      deny();
    if (
      (await this.org(m, g.sender)) !== g.org ||
      (g.recipient && (await this.org(m, g.recipient)) !== g.org)
    )
      deny();
    const current = await this.member(m, g.sender, g.space_id);
    if (
      current.membership !== g.membership ||
      (g.reviewer && current.owner !== g.reviewer)
    )
      deny();
    if (
      current.editor &&
      (g.mode !== 'internal' || g.sensitivity === 'confidential') &&
      desired === 'active' &&
      g.approved_by !== current.owner
    )
      deny();
    const policy = await this.policy(m);
    this.checkPolicy(policy, g.mode, g.email, g.sensitivity);
    return policy;
  }
  async execute(user: number, raw: unknown) {
    const result = shareCommands.safeParse(raw);
    if (!result.success)
      throw new BadRequestException({ code: 'invalid_request' });
    const cmd = result.data,
      m = this.ds.manager,
      org = await this.org(m, user);
    if (cmd.op === 'list') {
      const rows = await m.query(
        `SELECT s.id,s.name,s.size,s.mode,s.created_at AS "createdAt",s.expires_at AS "expiresAt",
       CASE WHEN s.state IN ('pending','active') AND s.expires_at<=now() THEN 'expired' ELSE s.state END AS state,
       s.sender=$1 AS mine, COALESCE(s.approved_by=$1,false) AS "canExtend", s.recipient=$1 AS incoming, (s.reviewer=$1 AND sp.owner_id=$1) AS review,
       s.read_at IS NULL AS unread, u.email AS sender, COALESCE(t.email,s.email) AS target,s.message,s.delivery,
       (SELECT count(*)::int FROM file_share_event WHERE share_id=s.id AND kind='redeemed') AS downloads
       FROM file_share s JOIN "user" u ON s.sender=u.id LEFT JOIN "user" t ON t.id=s.recipient
       LEFT JOIN space sp ON sp.id=s.space_id AND sp.tenant=s.tenant AND sp.status='active' AND NOT sp.orphaned
       WHERE s.tenant=$2 AND s.org=$3 AND (s.sender=$1 OR (s.reviewer=$1 AND sp.owner_id=$1) OR (s.recipient=$1 AND s.state='active' AND (s.expires_at IS NULL OR s.expires_at>now())))
       ORDER BY s.created_at DESC LIMIT 300`,
        [user, this.tenant, org],
      );
      return { rows, policy: await this.policy(m) };
    }
    if (cmd.op === 'action') return this.action(user, org, cmd);
    const member = await this.member(m, user, cmd.spaceId);
    const p = await this.policy(m);
    if (cmd.op === 'describe')
      return {
        file: await this.snapshot(user, cmd, p),
        policy: p,
        editor: member.editor,
      };
    const internal = cmd.mode === 'internal';
    if (
      internal !== !!cmd.recipient ||
      (internal && cmd.email) ||
      (cmd.mode === 'email' && !cmd.email) ||
      cmd.recipient === user
    )
      deny();
    if (cmd.recipient && (await this.org(m, cmd.recipient)) !== org) deny();
    if (!internal && !p.external) deny();
    const days = cmd.days ?? (internal ? null : cmd.mode === 'email' ? 7 : 3);
    if (!internal && days && days > p.maxDays) deny();
    const file = await this.snapshot(user, cmd, p);
    this.checkPolicy(p, cmd.mode, cmd.email, file.sensitivity);
    const review =
      member.editor && (!internal || file.sensitivity === 'confidential');
    const sid = randomUUID();
    await this.ds.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(81974,$1)', [user]);
      const [r] = await tx.query(
        "SELECT count(*)::int AS n FROM file_share WHERE sender=$1 AND created_at>now()-interval '1 hour'",
        [user],
      );
      if (r.n >= 100) throw tooSoon();
      await tx.query(
        `INSERT INTO file_share(id,tenant,org,sender,space_id,membership,file_id,name,size,sha256,sensitivity,mode,
      recipient,email,message,state,reviewer,approved_by,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,now()+$19::int*interval '1 day')`,
        [
          sid,
          this.tenant,
          org,
          user,
          cmd.spaceId ?? null,
          member.membership,
          file.fileId,
          file.name,
          file.size,
          file.sha256,
          file.sensitivity,
          cmd.mode,
          cmd.recipient ?? null,
          cmd.email ?? null,
          cmd.message,
          review ? 'pending' : 'active',
          cmd.spaceId ? member.owner : null,
          member.editor ? null : user,
          days,
        ],
      );
      await this.event(tx, sid, review ? 'requested' : 'created', user);
    });
    if (!review && !internal) return this.deliver(sid, user);
    return { id: sid, state: review ? 'pending' : 'active' };
  }
  private async action(
    user: number,
    org: number,
    cmd: Extract<Command, { op: 'action' }>,
  ) {
    const result = await this.ds.transaction(async (m) => {
      const [g]: Grant[] = await m.query(
        'SELECT * FROM file_share WHERE id=$1 AND tenant=$2 AND org=$3 FOR UPDATE',
        [cmd.id, this.tenant, org],
      );
      if (!g) deny();
      if (cmd.action === 'download' || cmd.action === 'read') {
        if (
          !(g.recipient === user && g.state === 'active') &&
          !(g.reviewer === user && g.state === 'pending')
        )
          deny();
        await this.check(m, g, g.state === 'pending' ? 'pending' : 'active');
        await m.query('UPDATE file_share SET read_at=now() WHERE id=$1', [
          g.id,
        ]);
        if (cmd.action === 'read') return { ok: true };
        return this.ticket(m, g, user, g.state === 'pending');
      }
      if (g.sender !== user && g.reviewer !== user) deny();
      if (
        g.reviewer === user &&
        g.sender !== user &&
        (await this.member(m, user, g.space_id)).owner !== user
      )
        deny();
      if (cmd.action === 'history')
        return {
          events: await m.query(
            'SELECT at,kind,actor FROM file_share_event WHERE share_id=$1 ORDER BY id DESC LIMIT 100',
            [g.id],
          ),
        };
      if (cmd.action === 'revoke') {
        await m.query(
          "UPDATE file_share SET state='revoked',token_hash=null,code_hash=null WHERE id=$1",
          [g.id],
        );
        await this.event(m, g.id, 'revoked', user);
        return { ok: true };
      }
      if (cmd.action === 'approve' || cmd.action === 'reject') {
        if (g.reviewer !== user || g.sender === user) deny();
        await this.check(m, g, 'pending');
        const accepted = cmd.action === 'approve';
        await m.query(
          'UPDATE file_share SET state=$2,approved_by=$3 WHERE id=$1',
          [g.id, accepted ? 'active' : 'rejected', accepted ? user : null],
        );
        await this.event(m, g.id, accepted ? 'approved' : 'rejected', user);
        return { ok: true, deliver: accepted && g.mode !== 'internal' };
      }
      await this.check(m, g);
      if (cmd.action === 'extend') {
        if (
          !cmd.days ||
          cmd.days > (await this.policy(m)).maxDays ||
          g.mode === 'internal' ||
          (g.approved_by && g.approved_by !== user)
        )
          deny();
        await m.query(
          "UPDATE file_share SET expires_at=now()+$2::int*interval '1 day' WHERE id=$1 AND expires_at<now()+$2::int*interval '1 day'",
          [g.id, cmd.days],
        );
        await this.event(m, g.id, 'extended', user);
        return { ok: true };
      }
      if (cmd.action === 'rotate' ? g.mode !== 'link' : !g.email) deny();
      return { deliver: true };
    });
    if ('deliver' in result && result.deliver)
      return this.deliver(cmd.id, user);
    return result;
  }
  private async deliver(sid: string, user: number) {
    const token = random(),
      url = this.origin + '/api/v1/file-shares/open#' + token;
    const g = await this.ds.transaction(async (m) => {
      const [row]: Grant[] = await m.query(
        'SELECT * FROM file_share WHERE id=$1 FOR UPDATE',
        [sid],
      );
      await this.check(m, row);
      if (row.email && seconds(row.sent_at) < 60) throw tooSoon();
      await m.query(
        `UPDATE file_share SET token_hash=$2,code_hash=null,attempts=0,sent_at=now(),delivery=$3 WHERE id=$1`,
        [sid, hash(token), row.email ? 'sending' : null],
      );
      await m.query('DELETE FROM file_share_ticket WHERE share_id=$1', [sid]);
      await this.event(m, sid, 'link_issued', user);
      return row;
    });
    let delivery: string | undefined;
    if (g.email) {
      try {
        await this.send({
          to: g.email,
          subject: 'Meridian · Вам предоставили доступ к файлу',
          text: [
            'Вам предоставили доступ к файлу в Meridian.',
            g.message,
            url,
            'Действует до ' + g.expires_at?.toISOString(),
            g.mode === 'email'
              ? 'Запросите код на странице получения файла.'
              : 'Скачать может любой обладатель ссылки.',
          ].join('\n\n'),
        });
        delivery = 'sent';
      } catch {
        delivery = 'failed';
      }
      await this.ds.query(
        'UPDATE file_share SET delivery=$2 WHERE id=$1 AND token_hash=$3',
        [sid, delivery, hash(token)],
      );
      await this.event(this.ds.manager, sid, delivery, user);
    }
    return {
      id: sid,
      state: 'active',
      delivery,
      url: g.mode === 'link' ? url : undefined,
    };
  }
  private async ticket(
    m: EntityManager,
    g: Grant,
    actor: number | null,
    review = false,
  ) {
    const ticket = random();
    await m.query('DELETE FROM file_share_ticket WHERE expires_at<=now()');
    await m.query(
      'INSERT INTO file_share_ticket(digest,share_id,review) VALUES($1,$2,$3)',
      [hash(ticket), g.id, review],
    );
    await this.event(
      m,
      g.id,
      review ? 'review_requested' : 'download_requested',
      actor,
    );
    return { ticket, name: g.name, size: g.size };
  }
  async redeem(raw: unknown) {
    const parsed = z
      .object({
        token: secret,
        op: z.enum(['info', 'request', 'download']),
        code: z
          .string()
          .regex(/^\d{8}$/)
          .optional(),
      })
      .strict()
      .safeParse(raw);
    if (!parsed.success) deny();
    const { token, op, code } = parsed.data;
    const result = await this.ds.transaction(async (m) => {
      const [g]: Grant[] = await m.query(
        'SELECT * FROM file_share WHERE token_hash=$1 FOR UPDATE',
        [hash(token)],
      );
      if (!g || g.mode === 'internal') deny();
      await this.check(m, g);
      if (op === 'info') return { mode: g.mode, expiresAt: g.expires_at };
      if (op === 'request') {
        if (!g.email || g.mode !== 'email') deny();
        if (seconds(g.code_sent) < 60) throw tooSoon();
        const [count] = await m.query(
          "SELECT count(*)::int n FROM file_share_event WHERE share_id=$1 AND kind='code_requested' AND at>now()-interval '1 hour'",
          [g.id],
        );
        if (count.n >= 6) throw tooSoon();
        const pin = String(randomInt(10000000, 100000000));
        await m.query(
          "UPDATE file_share SET code_hash=$2,code_deadline=now()+interval '10 minutes',code_sent=now(),attempts=0 WHERE id=$1",
          [g.id, hash(token + pin)],
        );
        await this.event(m, g.id, 'code_requested');
        return { pin, to: g.email };
      }
      if (g.mode === 'email') {
        if (
          !g.code_hash ||
          !g.code_deadline ||
          seconds(g.code_deadline) >= 0 ||
          g.attempts >= 5 ||
          !code
        )
          deny();
        if (
          !timingSafeEqual(
            Buffer.from(g.code_hash),
            Buffer.from(hash(token + code)),
          )
        ) {
          await m.query(
            'UPDATE file_share SET attempts=attempts+1 WHERE id=$1',
            [g.id],
          );
          return { invalid: true };
        }
        await m.query(
          'UPDATE file_share SET code_hash=null,checked_at=now() WHERE id=$1',
          [g.id],
        );
        await this.event(m, g.id, 'email_verified');
      }
      return this.ticket(m, g, null);
    });
    if ('invalid' in result) deny();
    if ('pin' in result && result.pin) {
      try {
        await this.send({
          to: result.to,
          subject: 'Meridian · Код подтверждения',
          text:
            'Код для скачивания файла: ' +
            result.pin +
            '. Действует 10 минут. Никому не сообщайте этот код.',
        });
      } catch {
        throw new ServiceUnavailableException();
      }
      return { ok: true };
    }
    return result;
  }
  async consume(raw: unknown) {
    const parsed = z.object({ ticket: secret }).strict().safeParse(raw);
    if (!parsed.success) deny();
    return this.ds.transaction(async (m) => {
      const [g]: (Grant & { review: boolean })[] = await m.query(
        `SELECT s.*,t.review FROM file_share_ticket t JOIN file_share s ON s.id=t.share_id
       WHERE digest=$1 AND t.expires_at>now() FOR UPDATE OF s,t`,
        [hash(parsed.data.ticket)],
      );
      if (!g) deny();
      const policy = await this.check(m, g, g.review ? 'pending' : 'active');
      await m.query('DELETE FROM file_share_ticket WHERE digest=$1', [
        hash(parsed.data.ticket),
      ]);
      await this.event(
        m,
        g.id,
        g.review ? 'reviewed' : 'redeemed',
        g.review ? g.reviewer : g.recipient,
      );
      return {
        tenant: g.tenant,
        spaceId: g.space_id
          ? 'shared:' + g.space_id
          : 'personal:user:' + g.sender,
        fileId: g.file_id,
        mode: g.review ? 'internal' : g.mode,
        approved: g.review || !!g.approved_by,
        confidentialDefault: policy.defaultSensitivity === 'confidential',
        sensitivity: g.sensitivity,
      };
    });
  }
}
