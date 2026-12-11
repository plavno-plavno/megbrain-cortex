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

/** MCP server access key in vault; cortex stores only the `path#token` reference. */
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
    /** `service` — shared cortex key (or no key); `user` — sign-in is performed by the employee running the agent. */
    access: z.enum(['service', 'user']).default('service'),
    catalogName: z.string().max(300).optional(),
  })
  .strict();

/**
 * MCP server connection wizard (from catalog or manual): stores the key in vault, then connects and
 * verifies the tool list. If the server does not respond, the connection and key are deleted and the response explains why.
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
      // User sign-in: the server should not expose tools without credentials — the connection stays empty,
      // tools will appear after the user's first sign-in (user-connections).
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
          // Human-readable text is built by the console from code and parameters; message is for logs and legacy clients.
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
