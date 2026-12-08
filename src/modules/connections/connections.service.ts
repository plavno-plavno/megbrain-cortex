import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { RiskClass, type ConnectionInfo } from '@megabrain/contracts/cortex';
import { AuditService } from '@modules/audit/audit.service';
import { hasGrant } from '@modules/authz/permission';
import { OutboxService } from '@modules/outbox/outbox.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import {
  CONNECTION_KINDS,
  Connection,
  ConnectionTool,
  DB_ENGINES,
} from './connection.entity';

/** Право на инструмент подключения: `connection:use:{подключение}:{инструмент}` (identity-access, «Формат прав»). */
export const connectionUsePermission = (connection: string, tool: string) =>
  `connection:use:${connection}:${tool}`;

/** Ключ инструмента подключения в спеке и правах запуска: `mcp:erp/stock.get`. */
export const connectionToolKey = (connection: string, tool: string) =>
  `mcp:${connection}/${tool}`;

const SECRET_REF = /^[^#\s]+#[^#\s]+$/;

/**
 * Тело создания подключения. Строгая схема: любое лишнее поле (значение секрета, пароль, токен) — отказ,
 * значение не сохраняется и не попадает в ответ (connection-registry, «Секрет только ссылкой»).
 */
export const CreateConnection = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    title: z.string().max(200).optional(),
    url: z.url().refine((u) => /^https?:\/\//.test(u), 'http(s) only'),
    transport: z.literal('streamable-http'),
    kind: z.enum(CONNECTION_KINDS).optional(),
    engine: z.enum(DB_ENGINES).optional(),
    auth: z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('none') }).strict(),
      z
        .object({
          mode: z.literal('service_account'),
          secretRef: z.string().max(500).regex(SECRET_REF, 'path#field'),
        })
        .strict(),
      z.object({ mode: z.literal('user_account') }).strict(),
    ]),
  })
  .strict();
export type CreateConnection = z.infer<typeof CreateConnection>;

export interface ToolRefCheck {
  ref: string;
  status: 'ok' | 'unknown' | 'no_risk_class' | 'missing' | 'closed';
  riskClass?: RiskClass;
}

/** Реестр MCP-подключений (connection-registry). */
@Injectable()
export class ConnectionsService {
  private readonly log = new Logger(ConnectionsService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly audit: AuditService,
    private readonly policy: PolicyVersionService,
    private readonly vault: VaultKv,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * Удаление подключения: запись, инструменты и права ролей на них. Секрет в vault не трогается.
   * Нельзя удалить подключение, которое использует опубликованная версия агента: агент сломался бы.
   * Идущие запуски получают `connection.closed` и теряют инструменты при пересчёте прав.
   */
  async remove(id: string, actor: string, reason: string | null) {
    return this.ds.transaction(async (m) => {
      const c = await m.getRepository(Connection).findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!c)
        throw new NotFoundException({
          code: 'not_found',
          message: `connection ${id} not found`,
        });
      const users: { id: string }[] = await m.query(
        `SELECT a.id FROM agent a JOIN agent_version v ON v."agentId" = a.id AND v.version = a."currentVersion"
          WHERE position($1 in v.spec) > 0 ORDER BY a.id`,
        [`"mcp:${id}"`],
      );
      if (users.length)
        throw new ConflictException({
          code: 'connection_in_use',
          message: `used by published agents: ${users.map((u) => u.id).join(', ')}`,
          agents: users.map((u) => u.id),
        });
      const grants: { n: number }[] = await m.query(
        `WITH d AS (DELETE FROM authz_grant WHERE permission LIKE $1 RETURNING 1) SELECT count(*)::int AS n FROM d`,
        [`connection:use:${id}:%`],
      );
      await m.getRepository(ConnectionTool).delete({ connection: { id } });
      await m.getRepository(Connection).delete({ id });
      const pv = await this.policy.bump(m);
      await this.outbox.enqueue(m, {
        type: 'connection.closed',
        pv,
        connectionId: `mcp:${id}`,
      });
      await this.audit.record(m, {
        actor,
        action: 'connection.deleted',
        subjectType: 'connection',
        subjectId: `mcp:${id}`,
        reason,
        details: {
          title: c.title,
          url: c.url,
          kind: c.kind,
          engine: c.engine,
          revokedGrants: grants[0]?.n ?? 0,
        },
      });
      return { id, deleted: true, revokedGrants: grants[0]?.n ?? 0 };
    });
  }

  async create(c: CreateConnection, actor: string): Promise<Connection> {
    const secretRef =
      c.auth.mode === 'service_account' ? c.auth.secretRef : null;
    // Cortex значение не читает: проверяет только, что по ссылке что-то есть (design, решение 9г).
    if (secretRef && this.vault.configured) {
      const path = secretRef.split('#')[0];
      if (!(await this.vault.exists(path)))
        throw new UnprocessableEntityException({
          code: 'secret_ref_not_found',
          message: 'no secret at the referenced path',
        });
    }
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(Connection);
      if (await repo.findOneBy({ id: c.id }))
        throw new ConflictException({
          code: 'conflict',
          message: `connection ${c.id} exists`,
        });
      const saved = await repo.save(
        repo.create({
          id: c.id,
          title: c.title ?? c.id,
          url: c.url,
          transport: c.transport,
          kind: c.kind ?? 'mcp',
          engine: c.kind === 'database' ? (c.engine ?? 'other') : null,
          authMode: c.auth.mode,
          secretRef,
          status: 'open',
        }),
      );
      await this.audit.record(m, {
        actor,
        action: 'connection.created',
        subjectType: 'connection',
        subjectId: c.id,
        details: {
          url: c.url,
          mode: c.auth.mode,
          secretRef,
          kind: c.kind ?? 'mcp',
          engine: c.engine ?? null,
        },
      });
      return saved;
    });
  }

  list(): Promise<Connection[]> {
    return this.ds.getRepository(Connection).find({ order: { id: 'ASC' } });
  }

  async get(id: string): Promise<Connection> {
    const c = await this.ds.getRepository(Connection).findOneBy({ id });
    if (!c)
      throw new NotFoundException({
        code: 'not_found',
        message: `connection ${id} not found`,
      });
    return c;
  }

  tools(id: string): Promise<ConnectionTool[]> {
    return this.ds.getRepository(ConnectionTool).find({
      where: { connection: { id } },
      order: { name: 'ASC' },
    });
  }

  /** Запись для runtime в виде контракта `ConnectionInfo`. */
  info(c: Connection): ConnectionInfo {
    return {
      id: `mcp:${c.id}`,
      url: c.url,
      transport: c.transport,
      auth:
        c.authMode === 'service_account'
          ? { mode: 'service_account', secretRef: c.secretRef ?? '' }
          : { mode: c.authMode },
      status: c.status,
    };
  }

  /**
   * Получить `tools/list` с сервера. Недоступен — сохранённое не меняется, ошибка возвращается администратору.
   * Исчезнувшие инструменты помечаются `missing` (их класс и права сохраняются на случай возврата).
   * Сервисная учётка: cortex секрет не читает, поэтому список с таких серверов получает без него; если сервер
   * требует авторизацию — это ошибка обновления, список заводит runtime (этап 2).
   */
  async refreshTools(
    id: string,
    actor: string,
  ): Promise<{ added: string[]; missing: string[]; restored: string[] }> {
    const c = await this.get(id);
    let listed: { name: string; description?: string; inputSchema?: unknown }[];
    let secret: string | undefined;
    try {
      // Сервисная учётная запись: секрет читается из vault только для запроса и нигде не сохраняется.
      secret = await this.serviceSecret(c);
      listed = await this.fetchTools(c.url, secret);
    } catch (e) {
      // У ошибок транспорта MCP код HTTP — в `code`, в тексте его нет (401/403 — серверу нужен вход).
      const code = (e as { code?: unknown }).code;
      let message =
        `MCP server is unavailable: ${e instanceof Error ? e.message.trim() : String(e)}${typeof code === 'number' ? ` (HTTP ${code})` : ''}`.slice(
          0,
          500,
        );
      if (secret) message = message.split(secret).join('***');
      await this.ds
        .getRepository(Connection)
        .update({ id }, { lastError: message });
      this.log.warn(`refresh ${id}: ${message}`);
      throw new UnprocessableEntityException({
        code: 'mcp_unavailable',
        message,
      });
    }
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(ConnectionTool);
      const prev = await repo.find({ where: { connection: { id } } });
      const byName = new Map(prev.map((t) => [t.name, t]));
      const seen = new Set<string>();
      const added: string[] = [];
      const restored: string[] = [];
      for (const t of listed) {
        seen.add(t.name);
        const old = byName.get(t.name);
        if (!old) {
          await repo.insert({
            connection: { id },
            name: t.name,
            description: t.description ?? '',
            inputSchema: (t.inputSchema ?? {}) as never,
            riskClass: null,
            missing: false,
          });
          added.push(t.name);
          continue;
        }
        if (old.missing) restored.push(t.name);
        await repo.update(
          { id: old.id },
          {
            description: t.description ?? '',
            inputSchema: (t.inputSchema ?? {}) as never,
            missing: false,
          },
        );
      }
      const missing = prev
        .filter((t) => !seen.has(t.name) && !t.missing)
        .map((t) => t.name);
      if (missing.length)
        await m
          .createQueryBuilder()
          .update(ConnectionTool)
          .set({ missing: true })
          .where('"connectionId" = :id AND name IN (:...names)', {
            id,
            names: missing,
          })
          .execute();
      await m
        .getRepository(Connection)
        .update({ id }, { toolsRefreshedAt: new Date(), lastError: null });
      // Набор доступных инструментов изменился — права запуска пересчитываются.
      if (missing.length || restored.length) await this.policy.bump(m);
      await this.audit.record(m, {
        actor,
        action: 'connection.tools_refreshed',
        subjectType: 'connection',
        subjectId: id,
        details: { added, missing, restored },
      });
      return { added, missing, restored };
    });
  }

  private async serviceSecret(c: Connection): Promise<string | undefined> {
    if (
      c.authMode !== 'service_account' ||
      !c.secretRef ||
      !this.vault.configured
    )
      return undefined;
    const [path, field] = c.secretRef.split('#');
    const value = (await this.vault.get(path))?.[field];
    if (!value) throw new Error('service account secret not found');
    return value;
  }

  async fetchTools(url: string, secret?: string) {
    const client = new Client({ name: 'megabrain-cortex', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: {
        signal: AbortSignal.timeout(10_000),
        ...(secret ? { headers: { authorization: `Bearer ${secret}` } } : {}),
      },
    });
    try {
      await client.connect(transport);
      const out: {
        name: string;
        description?: string;
        inputSchema?: unknown;
      }[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        out.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor && out.length < 1000);
      return out;
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  /** Один класс риска для всех инструментов подключения (кнопки в карточке базы). */
  async setRiskClassAll(id: string, raw: unknown, actor: string) {
    const parsed = RiskClass.safeParse(raw);
    if (!parsed.success)
      throw new UnprocessableEntityException({
        code: 'invalid_risk_class',
        message: `riskClass must be one of ${RiskClass.options.join(', ')}`,
      });
    await this.get(id);
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(ConnectionTool);
      const tools = await repo.find({
        where: { connection: { id }, missing: false },
      });
      const changed = tools.filter((t) => t.riskClass !== parsed.data);
      if (!changed.length) return { riskClass: parsed.data, changed: [] };
      for (const t of changed) {
        await this.audit.record(m, {
          actor,
          action: 'connection.tool_risk_class_changed',
          subjectType: 'connection_tool',
          subjectId: connectionToolKey(id, t.name),
          details: { from: t.riskClass, to: parsed.data, bulk: true },
        });
        t.riskClass = parsed.data;
      }
      await repo.save(changed);
      await this.policy.bump(m);
      return { riskClass: parsed.data, changed: changed.map((t) => t.name) };
    });
  }

  async setRiskClass(
    id: string,
    tool: string,
    raw: unknown,
    actor: string,
  ): Promise<ConnectionTool> {
    const parsed = RiskClass.safeParse(raw);
    if (!parsed.success)
      throw new UnprocessableEntityException({
        code: 'invalid_risk_class',
        message: `riskClass must be one of ${RiskClass.options.join(', ')}`,
      });
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(ConnectionTool);
      const t = await repo.findOne({
        where: { connection: { id }, name: tool },
      });
      if (!t)
        throw new NotFoundException({
          code: 'not_found',
          message: `${id}/${tool} not found`,
        });
      if (t.riskClass === parsed.data) return t;
      const before = t.riskClass;
      t.riskClass = parsed.data;
      await repo.save(t);
      await this.policy.bump(m);
      await this.audit.record(m, {
        actor,
        action: 'connection.tool_risk_class_changed',
        subjectType: 'connection_tool',
        subjectId: connectionToolKey(id, tool),
        details: { from: before, to: parsed.data },
      });
      return t;
    });
  }

  /** Ссылки спеки `mcp:{подключение}/{инструмент}`: найдены ли и допущены ли. */
  async check(
    refs: readonly string[],
    m: EntityManager = this.ds.manager,
  ): Promise<ToolRefCheck[]> {
    const tools = await m
      .getRepository(ConnectionTool)
      .find({ relations: { connection: true } });
    const byKey = new Map(
      tools.map((t) => [connectionToolKey(t.connection.id, t.name), t]),
    );
    return refs.map((ref) => {
      const t = byKey.get(ref);
      if (!t) return { ref, status: 'unknown' };
      if (t.connection.status !== 'open') return { ref, status: 'closed' };
      if (t.missing) return { ref, status: 'missing' };
      if (!t.riskClass) return { ref, status: 'no_risk_class' };
      return { ref, status: 'ok', riskClass: t.riskClass };
    });
  }

  /** Инструменты подключений из `refs`, доступные обладателю прав `granted` (задача 5.4). */
  async availableTo(
    granted: readonly string[],
    refs: readonly string[],
    m: EntityManager = this.ds.manager,
  ): Promise<{ ref: string; riskClass: RiskClass }[]> {
    return (await this.check(refs, m))
      .filter((c): c is ToolRefCheck & { riskClass: RiskClass } => {
        if (c.status !== 'ok') return false;
        const [conn, tool] = c.ref.slice('mcp:'.length).split('/', 2);
        return hasGrant(granted, connectionUsePermission(conn, tool));
      })
      .map((c) => ({ ref: c.ref, riskClass: c.riskClass }));
  }
}
