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
          auth: token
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
    try {
      const r = await this.connections.refreshTools(input.id, actor);
      tools = r.added;
    } catch (e) {
      await rollback();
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
            : 'Серверу нужен вход: ключ доступа или вход каждого сотрудника (OAuth). Укажите ключ на шаге «Доступ»; вход сотрудников через OAuth появится с подключениями пользователей.'
          : `Сервер не ответил как MCP (streamable HTTP): ${msg.replace(/^MCP server is unavailable:\s*/, '')}`.slice(
              0,
              500,
            ),
      });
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
          tools,
        },
      }),
    );
    return { id: input.id, tools };
  }
}
