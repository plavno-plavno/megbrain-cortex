import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditService } from '@modules/audit/audit.service';
import { SpacesService } from '@modules/spaces/spaces.service';
import { User } from '@usersModule/entities/user.entity';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { parseUserRef } from '@utils/ids/external-id';
import {
  ConnectorSettings,
  ConnectorSource,
  type ConnectorPolicy,
} from './registry.entity';

const rules = z
  .object({
    account: z.boolean(),
    bot: z.boolean(),
    allowAccountSharing: z.boolean(),
    externalModels: z.boolean(),
    historyDays: z.number().int().min(0).max(3650),
  })
  .strict();
const evidence = z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/);
const media = z
  .array(z.enum(['document', 'image', 'voice']))
  .max(3)
  .default([]);
const grant = z
  .object({
    media,
    provider: evidence,
    participants: evidence,
    purpose: z.literal('telegram-context'),
    externalModels: z.boolean(),
    until: z.string().datetime(),
    audience: z.string(),
    chat: z.string(),
  })
  .strict();
const scope = z.object({
  tenant: z.string().min(1),
  owner: z.string().regex(/^user:[1-9]\d{0,15}$/),
  space: z
    .string()
    .regex(/^[\w-]{1,64}$/)
    .optional(),
});
const mode = z.enum(['account', 'bot']);
const operations = z.discriminatedUnion('op', [
  scope.extend({ op: z.literal('begin'), mode }).strict(),
  scope
    .extend({
      op: z.literal('register'),
      media,
      mode,
      connection: z.string().uuid(),
      telegramUser: z.number().int().positive(),
      chats: z
        .array(
          z
            .number()
            .int()
            .refine((n) => n !== 0),
        )
        .min(1)
        .max(50),
      days: z.number().int().min(0).max(3650),
    })
    .strict(),
  scope
    .extend({
      op: z.enum(['pause', 'resume', 'revoke', 'delete']),
      id: z.string().uuid(),
    })
    .strict(),
  scope.extend({ op: z.literal('view') }).strict(),
  scope.extend({ op: z.literal('list') }).strict(),
  z.object({ tenant: z.string(), op: z.literal('snapshot') }).strict(),
]);
const day = 86400000;
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const res = schema.safeParse(raw);
  if (!res.success) throw new BadRequestException();
  return res.data;
}
@Injectable()
export class RegistryService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly audit: AuditService,
    private readonly spaces: SpacesService,
    private readonly config: ConfigService,
  ) {}
  private get tenant(): string {
    return this.config.getOrThrow<string>('cortex.tenant');
  }

  get locked() {
    return process.env.MB_CONNECTORS_LOCKED === '1';
  }

  async settings(m: EntityManager = this.db.manager): Promise<ConnectorPolicy> {
    const row = await m.findOneBy(ConnectorSettings, { tenant: this.tenant });
    return row && !this.locked
      ? parse(rules, row.rules)
      : {
          account: false,
          bot: false,
          allowAccountSharing: false,
          externalModels: false,
          historyDays: 0,
        };
  }
  async configure(actor: string, raw: unknown) {
    if (this.locked) throw new ForbiddenException();
    const policy = parse(rules, raw);
    return this.db.transaction(async (m) => {
      await m.save(ConnectorSettings, { tenant: this.tenant, rules: policy });
      await this.audit.record(m, {
        actor,
        action: 'connectors.policy',
        subjectType: 'connector_policy',
        subjectId: this.tenant,
        details: { ...policy },
      });
      return policy;
    });
  }
  private async check(owner: string, audience: string, viewing = false) {
    if (audience.startsWith('shared:')) {
      const member = await this.spaces.internalGetMember(
        audience.slice(7),
        owner,
      );
      if (
        !['owner', 'editor'].includes(member.role) &&
        !(viewing && member.role === 'viewer')
      )
        throw new ForbiddenException();
    } else {
      const id = parseUserRef(owner);
      if (!id || audience !== 'personal:' + owner)
        throw new ForbiddenException();
      const u = await this.db
        .getRepository(User)
        .findOne({ where: { id }, relations: { status: true } });
      if (u?.status?.id !== StatusEnum.active) throw new ForbiddenException();
    }
  }
  private enabled(
    p: ConnectorPolicy,
    kind: 'account' | 'bot',
    audience: string,
  ) {
    return (
      p[kind] &&
      (kind === 'bot' ||
        !audience.startsWith('shared:') ||
        p.allowAccountSharing)
    );
  }
  private async save(
    m: EntityManager,
    row: ConnectorSource,
    actor: string,
    action: string,
  ) {
    await m.save(ConnectorSource, row);
    await this.audit.record(m, {
      actor,
      action: 'connectors.' + action,
      subjectType: 'connector_source',
      subjectId: row.id,
      details: { mode: row.mode, state: row.state, permit: row.permit },
    });
    return { id: row.id, state: row.state };
  }
  async review(actor: string, id: string, raw: unknown) {
    return this.db.transaction(async (m) => {
      const row = await m.findOne(ConnectorSource, {
        where: { tenant: this.tenant, id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new NotFoundException();
      if (raw === null) {
        if (row.state === 'deleted') throw new ConflictException();
        row.state = 'revoked';
        return this.save(m, row, actor, 'revoke');
      }
      const g = parse(grant, raw);
      const p = await this.settings(m);
      const expired =
        ['active', 'paused'].includes(row.state) &&
        row.until &&
        row.until.getTime() <= Date.now();
      if (
        (row.state !== 'pending' && !expired) ||
        row.days > p.historyDays ||
        row.audience !== g.audience ||
        row.chat !== g.chat ||
        JSON.stringify([...row.media].sort()) !==
          JSON.stringify([...g.media].sort()) ||
        Date.parse(g.until) <= Date.now() ||
        !this.enabled(p, row.mode, row.audience) ||
        (g.externalModels && !p.externalModels)
      )
        throw new ForbiddenException();
      await this.check(row.owner, row.audience);
      row.evidence = {
        provider: g.provider,
        participants: g.participants,
        purpose: g.purpose,
        externalModels: g.externalModels,
      };
      row.externalModels = g.externalModels;
      row.until = new Date(g.until);
      row.permit = randomUUID();
      if (row.state !== 'paused') row.state = 'active';
      return this.save(m, row, actor, 'approve');
    });
  }
  async catalog() {
    return this.db.manager.find(ConnectorSource, {
      where: { tenant: this.tenant },
    });
  }
  async execute(raw: unknown) {
    const input = parse(operations, raw);
    const tenant = this.tenant;
    if (input.tenant !== tenant) throw new NotFoundException();
    const policy = await this.settings();
    if (input.op === 'snapshot') {
      const sources = await this.catalog();
      for (const row of sources) {
        if (row.state === 'active' || row.state === 'paused') {
          let allowed =
            this.enabled(policy, row.mode, row.audience) &&
            !!row.permit &&
            !!row.until &&
            row.until.getTime() > Date.now();
          if (allowed) {
            try {
              await this.check(row.owner, row.audience);
            } catch {
              allowed = false;
            }
          }
          if (!allowed) row.state = 'pending';
          if (row.days > policy.historyDays) row.state = 'pending';
        }
        row.externalModels =
          row.externalModels &&
          policy.externalModels &&
          ['active', 'paused'].includes(row.state);
      }
      return { sources, policy };
    }
    const owner = input.owner;
    const audience = input.space
      ? 'shared:' + input.space
      : 'personal:' + owner;
    if (input.op === 'view') {
      await this.check(owner, audience, true);
      return { allowed: true };
    }
    if (!['delete', 'revoke'].includes(input.op))
      await this.check(owner, audience);
    if (input.op === 'list')
      return {
        sources: await this.db.manager.find(ConnectorSource, {
          where: { tenant, owner, audience },
        }),
        policy,
      };
    if (input.op === 'register' || input.op === 'begin') {
      const kind = input.mode;
      if (!this.enabled(policy, kind, audience)) throw new ForbiddenException();
      if (input.op === 'begin') return { policy };
      const days =
        kind === 'bot' ? 0 : Math.min(input.days, policy.historyDays);
      if (kind === 'bot' && (input.chats.length !== 1 || input.chats[0] >= 0))
        throw new BadRequestException();
      return this.db.transaction(async (m) => {
        const sources: Pick<ConnectorSource, 'id' | 'state'>[] = [];
        if (kind === 'account') {
          // One TDLib session per Telegram account. A repeated login must not
          // stall reconciliation for other accounts with a unique-key failure.
          await m.query('SELECT pg_advisory_xact_lock(-$1::bigint)', [
            input.telegramUser,
          ]);
          const known = await m.findBy(ConnectorSource, {
            tenant,
            mode: kind,
            telegramUser: String(input.telegramUser),
          });
          if (known.some((r) => !['revoked', 'deleted'].includes(r.state)))
            throw new ConflictException();
        }
        for (const chat of new Set(input.chats)) {
          const row = m.create(ConnectorSource, {
            tenant,
            owner,
            audience,
            id: randomUUID(),
            mode: kind,
            connection: input.connection,
            telegramUser: String(input.telegramUser),
            chat: String(chat),
            media: [...new Set(input.media)],
            state: 'pending',
            days,
            since: new Date(Date.now() - days * day),
            permit: null,
            until: null,
            externalModels: false,
          });
          sources.push(await this.save(m, row, owner, 'register'));
        }
        return { sources };
      });
    }
    return this.db.transaction(async (m) => {
      const row = await m.findOne(ConnectorSource, {
        where: { tenant, owner, audience, id: input.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new NotFoundException();
      if (input.op === 'delete') row.state = 'deleted';
      else if (row.state === 'deleted' || row.state === 'revoked')
        throw new ConflictException();
      else if (input.op === 'revoke') row.state = 'revoked';
      else if (input.op === 'pause' && row.state === 'active')
        row.state = 'paused';
      else if (
        input.op === 'resume' &&
        row.state === 'paused' &&
        row.until &&
        row.until.getTime() > Date.now() &&
        this.enabled(policy, row.mode, audience)
      )
        row.state = 'active';
      else throw new ConflictException();
      return this.save(m, row, owner, input.op);
    });
  }
}
