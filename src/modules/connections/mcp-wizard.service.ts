import {
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AuditService } from '@modules/audit/audit.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { Connection } from './connection.entity';
import { ConnectionsService } from './connections.service';

/** Ключ доступа MCP-сервера в vault; в cortex хранится только ссылка `путь#token`. */
export const mcpSecretPath = (id: string) => `megabrain/connections/${id}`;

const McpWizardInput = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/),
    title: z.string().trim().min(1).max(200),
    url: z
      .url()
      .refine((u) => /^https?:\/\//.test(u), 'http(s) only')
      .max(1000),
    token: z.string().trim().max(4000).optional(),
    /** `service` — общий ключ cortex (или без ключа); `user` — вход выполняет сотрудник, запускающий агента. */
    access: z.enum(['service', 'user']).default('service'),
    catalogName: z.string().max(300).optional(),
  })
  .strict();

/**
 * Мастер подключения MCP-сервера (из каталога или вручную): ключ — в vault, затем подключение и проверка
 * списка инструментов. Сервер не ответил — подключение и ключ удаляются, ответ объясняет причину.
 */
@Injectable()
export class McpWizardService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly connections: ConnectionsService,
    private readonly vault: VaultKv,
    private readonly audit: AuditService,
  ) {}

  async create(raw: unknown, actor: string) {
    const parsed = McpWizardInput.safeParse(raw);
    if (!parsed.success)
      throw new UnprocessableEntityException({
        code: 'invalid_connection',
        message: 'invalid connection',
        errors: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    const input = parsed.data;
    if (await this.ds.getRepository(Connection).existsBy({ id: input.id }))
      throw new ConflictException({
        code: 'connection_exists',
        message: `connection ${input.id} already exists`,
      });
    const userAccess = input.access === 'user';
    if (userAccess && input.token)
      throw new UnprocessableEntityException({
        code: 'invalid_connection',
        message: 'token is not used when each user signs in',
      });
    const token = input.token?.replace(/^Bearer\s+/i, '') || undefined;
    if (token) await this.vault.put(mcpSecretPath(input.id), { token });
    const rollback = async () => {
      await this.ds
        .getRepository(Connection)
        .delete({ id: input.id })
        .catch(() => undefined);
      if (token)
        await this.vault.remove(mcpSecretPath(input.id)).catch(() => undefined);
    };
    try {
      await this.connections.create(
        {
          id: input.id,
          title: input.title,
          url: input.url,
          transport: 'streamable-http',
          kind: 'mcp',
          auth: userAccess
            ? { mode: 'user_account' }
            : token
              ? {
                  mode: 'service_account',
                  secretRef: `${mcpSecretPath(input.id)}#token`,
                }
              : { mode: 'none' },
        },
        actor,
      );
    } catch (e) {
      await rollback();
      throw e;
    }
    let tools: string[];
    let pendingLogin = false;
    try {
      const r = await this.connections.refreshTools(input.id, actor);
      tools = r.added;
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      const msg =
        typeof (e as { getResponse?: () => unknown }).getResponse === 'function'
          ? String(
              (
                (
                  e as { getResponse: () => { message?: string } }
                ).getResponse() ?? {}
              ).message ?? text,
            )
          : text;
      const needsAuth =
        /\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid_token/i.test(msg);
      // Вход сотрудника: сервер без учётки и не должен отдавать инструменты — подключение остаётся пустым,
      // инструменты появятся после первого входа пользователя (user-connections).
      if (userAccess && needsAuth) {
        pendingLogin = true;
        tools = [];
        await this.ds
          .getRepository(Connection)
          .update({ id: input.id }, { lastError: null });
      } else {
        await rollback();
        throw new UnprocessableEntityException({
          code: needsAuth ? 'mcp_needs_auth' : 'mcp_unavailable',
          // Текст для человека консоль строит сама по коду и параметрам; message — для журналов и старых клиентов.
          params: needsAuth
            ? { variant: token ? 'key_rejected' : 'login_required' }
            : {
                detail: msg
                  .replace(/^MCP server is unavailable:\s*/, '')
                  .slice(0, 400),
              },
          message: needsAuth
            ? token
              ? 'Сервер отклонил ключ доступа. Проверьте ключ и его права.'
              : 'Серверу нужен вход: укажите ключ доступа или выберите «Авторизуется сотрудник» — тогда войдёт пользователь, запускающий агента.'
            : `Сервер не ответил как MCP (streamable HTTP): ${msg.replace(/^MCP server is unavailable:\s*/, '')}`.slice(
                0,
                500,
              ),
        });
      }
    }
    await this.ds.transaction((m) =>
      this.audit.record(m, {
        actor,
        action: 'mcp.connected',
        subjectType: 'connection',
        subjectId: `mcp:${input.id}`,
        details: {
          url: input.url,
          catalog: input.catalogName ?? null,
          withKey: !!token,
          access: input.access,
          tools,
        },
      }),
    );
    return { id: input.id, tools, pendingLogin };
  }
}
