import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Session } from '@modules/session/entities/session.entity';
import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { TOKEN_ALG } from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { auditChannel } from '@modules/audit/audit-channel';
import { SessionTokenService } from '@modules/auth/session-token.service';
import { userFromSessionToken } from '@modules/auth/strategies/session-token';
import { KeysService } from '@modules/keys/keys.service';
import { SessionService } from '@modules/session/session.service';
import { DynamicClientsService } from '@modules/sso/dynamic-clients.service';
import { McpSettingsService } from '@modules/sso/mcp-settings.service';
import {
  MCP_CHANNEL,
  mcpResource,
  publicBase,
} from '@modules/sso/mcp-resource';
import { MCP_USE_PERMISSION } from '@modules/sso/sso.service';
import { User } from '@usersModule/entities/user.entity';
import { UsersService } from '@usersModule/users.service';
import { hasPermission } from '@utils/has-permission';
import { TOOLS, ToolError, type Api, type ToolDef } from './catalog';
import { secretPaths, stripSecrets } from './secrets';

/** `/mcp` error prior to MCP protocol handling: status, code, and sign-in-required flag (`WWW-Authenticate` header). */
export class McpHttpError extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    message: string,
    readonly challenge = false,
  ) {
    super({ code, message }, status);
  }
}

/** Caller of `/mcp`: the user, their MCP client session, and the client itself. */
export interface McpCaller {
  user: User;
  sessionId: number;
  clientId: string;
  clientName: string;
}

const TOUCH_EVERY_MS = 60_000;

/**
 * Cortex MCP server (cortex-mcp-server): MCP client token validation, permission-filtered tool catalog,
 * and in-process tool execution relayed to the admin API (design, decisions 1–2).
 */
@Injectable()
export class McpService {
  constructor(
    private readonly config: ConfigService<AllConfigType>,
    private readonly keys: KeysService,
    private readonly users: UsersService,
    private readonly sessions: SessionService,
    private readonly tokens: SessionTokenService,
    private readonly clients: DynamicClientsService,
    private readonly settings: McpSettingsService,
    private readonly http: HttpAdapterHost,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  /** Protected resource metadata URL for `WWW-Authenticate`. */
  resourceMetadataUrl() {
    return `${publicBase(this.config)}/.well-known/oauth-protected-resource`;
  }

  /** MCP client token validation: signature, `/mcp` audience, `mcp` channel session, client, and permission. */
  async authenticate(header: string | undefined): Promise<McpCaller> {
    const unauthorized = (why: string) =>
      new McpHttpError(401, 'unauthorized', why, true);
    const raw = /^Bearer\s+(.+)$/i.exec(header ?? '')?.[1];
    if (!raw) throw unauthorized('bearer token required');
    const kid = jwt.decode(raw, { complete: true })?.header?.kid;
    const key = kid ? await this.keys.publicKeyFor('session', kid) : null;
    if (!key) throw unauthorized('unknown signing key');
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(
        raw,
        key.export({ format: 'pem', type: 'spki' }) as string,
        { algorithms: [TOKEN_ALG], audience: mcpResource(this.config) },
      ) as jwt.JwtPayload;
    } catch {
      throw unauthorized('invalid token');
    }
    let user: User;
    const req: { sessionId?: number } = {};
    try {
      user = await userFromSessionToken(
        req as never,
        payload as never,
        this.users,
        this.sessions,
        ['roles', 'roles.permission'],
      );
    } catch {
      throw unauthorized('session is no longer valid');
    }
    const session = await this.sessions.findOne({
      where: { id: req.sessionId },
    });
    if (!session || session.channel !== MCP_CHANNEL || !session.clientId)
      throw unauthorized('not an MCP session');
    const client = await this.clients.find(session.clientId);
    if (!client) throw unauthorized('client revoked');
    if (!(await this.settings.enabled()))
      throw new McpHttpError(503, 'mcp_disabled', 'MCP access is disabled');
    if (!hasPermission(user, MCP_USE_PERMISSION))
      throw new McpHttpError(
        403,
        'mcp_not_allowed',
        'MCP access is not allowed',
      );
    const seen = session.lastSeenAt?.getTime() ?? 0;
    if (Date.now() - seen > TOUCH_EVERY_MS) {
      await this.ds
        .getRepository(Session)
        .update({ id: session.id }, { lastSeenAt: new Date() });
      await this.clients.touch(client.id);
    }
    return {
      user,
      sessionId: session.id,
      clientId: client.id,
      clientName: client.name,
    };
  }

  /** Tools visible to the user. */
  visibleTools(user: User): ToolDef[] {
    return TOOLS.filter(
      (d) => d.permission === null || hasPermission(user, d.permission),
    );
  }

  /** Per-request MCP server (stateless mode): listing and invoking tools. */
  server(caller: McpCaller): Server {
    const s = new Server(
      { name: 'megabrain-cortex', version: '1.0.0' },
      {
        capabilities: { tools: {} },
        instructions:
          'megabrain cortex administration: agents (drafts, publishing), roles and access, users, departments, Active Directory sync, devices, MCP connections, databases, tool registry, LLM settings, audit. Every call runs with the signed-in user permissions and is audited. Secrets (API keys, passwords) are never accepted or returned: the user enters them in the cortex console. Ask the user before destructive actions.',
      },
    );
    s.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: this.visibleTools(caller.user).map((d) => ({
        name: d.name,
        title: d.title,
        description: d.description,
        inputSchema: z.toJSONSchema(d.input, {
          target: 'draft-7',
        }) as { type: 'object' },
        annotations: {
          title: d.title,
          readOnlyHint: d.readOnly,
          destructiveHint: !d.readOnly && !!d.destructive,
          openWorldHint: false,
        },
      })),
    }));
    s.setRequestHandler(CallToolRequestSchema, (r) =>
      this.call(caller, r.params.name, r.params.arguments ?? {}),
    );
    return s;
  }

  /** Tool invocation; errors are returned as a result with `isError` and an admin-API-style error code. */
  async call(
    caller: McpCaller,
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const def = TOOLS.find((d) => d.name === name);
    try {
      if (!def) throw new ToolError('unknown_tool', `unknown tool ${name}`);
      if (def.permission && !hasPermission(caller.user, def.permission))
        throw new ToolError(
          'forbidden',
          `permission ${def.permission} required`,
        );
      const secrets = secretPaths(args);
      if (secrets.length)
        throw new ToolError(
          'secret_via_console',
          'Secrets are never passed through MCP: ask the user to enter them in the cortex console.',
          {
            fields: secrets,
            console: `${this.consoleBase()}${def.consolePath?.(args) ?? ''}`,
          },
        );
      const parsed = def.input.safeParse(args);
      if (!parsed.success)
        throw new ToolError('invalid_request', 'invalid tool input', {
          errors: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        });
      const r = await auditChannel.run(
        { via: 'mcp', client: caller.clientName },
        () => def.run(parsed.data as Record<string, unknown>, this.api(caller)),
      );
      if (r.status >= 300) {
        const b = (r.body ?? {}) as Record<string, unknown>;
        const code =
          typeof b.code === 'string'
            ? b.code
            : r.status === 403
              ? 'forbidden'
              : r.status === 404
                ? 'not_found'
                : `http_${r.status}`;
        // The connection server requires a key entered by a user in the console: link to it.
        const console =
          code === 'mcp_needs_auth'
            ? `${this.consoleBase()}${def.consolePath?.(parsed.data as Record<string, unknown>) ?? ''}`
            : undefined;
        return result(
          {
            status: r.status,
            ...stripSecrets(b),
            code,
            ...(console ? { console } : {}),
          },
          true,
        );
      }
      return result(stripSecrets(r.body ?? { ok: true }), false);
    } catch (e) {
      if (e instanceof ToolError)
        return result(
          { code: e.code, message: e.message, ...stripSecrets(e.params) },
          true,
        );
      throw e;
    }
  }

  /** Console URL for "enter secret here" links. */
  private consoleBase() {
    return (process.env.CORTEX_ADMIN_URL ?? publicBase(this.config)).replace(
      /\/+$/,
      '',
    );
  }

  /**
   * Relay to admin API (design, decision 2): short-lived session token for the same session — it never leaves
   * the process; revoking the session invalidates it as well.
   */
  private api(caller: McpCaller): Api {
    const prefix = `/${this.config.getOrThrow('app.apiPrefix', { infer: true })}/v1`;
    let token: string | undefined;
    return async (method, path, opts = {}) => {
      token ??= (
        await this.tokens.issue({
          user: caller.user,
          sessionId: caller.sessionId,
          ttlSec: 60,
        })
      ).token;
      const query = Object.fromEntries(
        Object.entries(opts.query ?? {})
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => [k, String(v)]),
      );
      const app = this.http.httpAdapter.getInstance<FastifyInstance>();
      const res = await app.inject({
        method,
        url: prefix + path,
        query,
        headers: {
          authorization: `Bearer ${token}`,
          ...(opts.body !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
        },
        ...(opts.body !== undefined
          ? { payload: JSON.stringify(opts.body) }
          : {}),
      });
      let body: unknown = null;
      try {
        body = res.body ? JSON.parse(res.body) : null;
      } catch {
        body = { message: res.body.slice(0, 500) };
      }
      return { status: res.statusCode, body };
    };
  }
}

/** Tool result: structured content and its text representation for clients without structuredContent. */
function result(value: unknown, isError: boolean): CallToolResult {
  const structured =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : { result: value };
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError,
  };
}
