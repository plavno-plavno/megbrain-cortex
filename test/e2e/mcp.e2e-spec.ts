import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type Redis from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { BuilderService } from '../../src/modules/agents/builder/builder.service';
import {
  MemoryBlobStore,
  type BlobStore,
} from '../../src/modules/agents/builder/blob-store';
import {
  createUser,
  freePort,
  login,
  OPERATOR,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { localFormLogin, pkce, tokenRequest } from '../utils/oauth';
import { startTestMcpServer } from '../utils/test-mcp-server';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { TOOLS } from '../../src/modules/mcp/catalog';
import { startFakeAd } from '../utils/fake-ad';
import { startTestVault, TestVault } from '../utils/test-vault';

/** cortex-mcp-server: вход MCP-клиента, токен только для /mcp, инструменты с правами и аудитом, без секретов. */
describe('cortex как MCP-сервер', () => {
  let t: TestApp;
  let vault: TestVault;
  let base: string;
  const ds = () => t.app.get(DataSource);
  const REDIRECT = 'http://localhost:53122/callback';

  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    vault = await startTestVault();
    t = await startApp(
      {
        CORTEX_PUBLIC_URL: base,
        CORTEX_MCP_ENABLED: 'true',
        CORTEX_VAULT_ADDR: vault.address,
        CORTEX_VAULT_TOKEN: vault.token,
      },
      port,
    );
    (t.app.get(BuilderService) as unknown as { blobs: BlobStore }).blobs =
      new MemoryBlobStore();
    await resetRegistrations();
  });
  /** Счётчик регистраций (не больше 20 в час с адреса) живёт в Redis между прогонами. */
  const resetRegistrations = async () => {
    const redis = t.app.get<Redis>('RedisClient');
    const keys = await redis.keys('oauth:register:*');
    if (keys.length) await redis.del(...keys);
  };
  afterAll(async () => {
    await ds().query(`DELETE FROM system_setting WHERE key LIKE 'mcp.%'`);
    await resetRegistrations();
    await t.close();
    await vault.close();
  });

  const register = (body: Record<string, unknown>) =>
    fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

  const newClient = async (name = 'Claude Code') => {
    const r = await register({ redirect_uris: [REDIRECT], client_name: name });
    expect(r.status).toBe(201);
    return r.body.client_id as string;
  };

  /** Вход MCP-клиента локальной формой; `consent` — решение на экране согласия, если он показан. */
  const mcpLogin = async (
    clientId: string,
    who: { email: string; password: string },
    o: {
      consent?: 'allow' | 'deny';
      redirect?: string;
      resource?: string;
    } = {},
  ) => {
    const { verifier, challenge } = pkce();
    const redirect = o.redirect ?? REDIRECT;
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect,
      state: 'st',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: o.resource ?? `${base}/mcp`,
    });
    const first = await fetch(`${base}/oauth/authorize?${q}`, {
      redirect: 'manual',
    });
    let loc = first.headers.get('location');
    let consentShown = false;
    if (!loc) {
      const html = await first.text();
      const id = /name="request" value="([^"]+)"/.exec(html)?.[1];
      if (!id)
        throw new Error(`no login form: ${first.status} ${html.slice(0, 300)}`);
      const post = await fetch(`${base}/oauth/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ request: id, ...who }).toString(),
      });
      loc = post.headers.get('location') as string;
      if (loc?.includes('/oauth/consent')) {
        consentShown = true;
        const page = await fetch(loc).then((r) => r.text());
        expect(page).toContain('получит право управлять cortex');
        const cid = /name="request" value="([^"]+)"/.exec(page)?.[1] as string;
        const decide = await fetch(`${base}/oauth/consent`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            request: cid,
            decision: o.consent ?? 'allow',
          }).toString(),
        });
        loc = decide.headers.get('location') as string;
      }
    }
    const back = new URL(loc).searchParams;
    const code = back.get('code');
    const tokens = code
      ? await tokenRequest(
          t,
          {
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            redirect_uri: redirect,
            client_id: clientId,
          },
          true,
        )
      : null;
    return { back, tokens, consentShown };
  };

  const operator = () => ({
    email: OPERATOR.email(),
    password: OPERATOR.password(),
  });

  const connect = async (token: string) => {
    const c = new Client({ name: 'e2e', version: '1' });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    return c;
  };

  /** Роль с заданными правами консоли (через admin API оператора). */
  const roleWith = async (consolePerms: string[]) => {
    const role = await ds()
      .getRepository(RoleEntity)
      .save({ name: unique('mcp-r'), description: 'MCP e2e' });
    const op = await login(t, OPERATOR.email(), OPERATOR.password());
    await request(t.url)
      .put(`/api/v1/admin/roles/${role.id}/access`)
      .auth(op.token, { type: 'bearer' })
      .send({ grants: [], console: consolePerms })
      .expect(200);
    return ds().getRepository(RoleEntity).findOneByOrFail({ id: role.id });
  };

  let opToken: string;
  let opClient: string;
  beforeAll(async () => {
    opClient = await newClient();
    const r = await mcpLogin(opClient, operator());
    expect(r.tokens?.status).toBe(200);
    opToken = r.tokens!.body.access_token;
  });

  describe('метаданные и регистрация', () => {
    it('Метаданные ресурса', async () => {
      const r = await fetch(`${base}/.well-known/oauth-protected-resource`);
      expect(await r.json()).toMatchObject({
        resource: `${base}/mcp`,
        authorization_servers: [base],
      });
    });

    it('Метаданные сервера авторизации', async () => {
      const r = await fetch(`${base}/.well-known/oauth-authorization-server`);
      expect(await r.json()).toMatchObject({
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    });

    it('Регистрация Claude Code', async () => {
      const r = await register({
        redirect_uris: [REDIRECT],
        client_name: 'Claude Code',
      });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({
        token_endpoint_auth_method: 'none',
        client_name: 'Claude Code',
      });
      expect(r.body.client_id).toMatch(/^mcp-/);
    });

    it('Чужой адрес возврата', async () => {
      const r = await register({ redirect_uris: ['https://evil.example/cb'] });
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('invalid_redirect_uri');
    });

    it('Конфиденциальный клиент', async () => {
      const r = await register({
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'client_secret_basic',
      });
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('invalid_client_metadata');
    });

    it('Петлевой адрес с другим портом', async () => {
      const r = await mcpLogin(opClient, operator(), {
        redirect: 'http://localhost:60001/callback',
      });
      expect(r.tokens?.status).toBe(200);
    });
  });

  describe('вход, согласие, права, аудитория', () => {
    it('Согласие дано, отказ и запомненное согласие', async () => {
      const role = await roleWith(['admin:mcp:use', 'admin:agents:read']);
      const u = await createUser(t, { roles: [role] });
      const client = await newClient('Claude Desktop');
      const denied = await mcpLogin(client, u, { consent: 'deny' });
      expect(denied.consentShown).toBe(true);
      expect(denied.back.get('error')).toBe('access_denied');
      expect(denied.back.get('code')).toBeNull();
      const ok = await mcpLogin(client, u, { consent: 'allow' });
      expect(ok.consentShown).toBe(true);
      expect(ok.tokens?.status).toBe(200);
      const [c] = await ds().query(
        `SELECT 1 FROM oauth_consent WHERE "clientId" = $1 AND "userId" = $2`,
        [client, u.user.id],
      );
      expect(c).toBeTruthy();
      const again = await mcpLogin(client, u);
      expect(again.consentShown).toBe(false);
      expect(again.tokens?.status).toBe(200);
    });

    it('право admin:mcp:use: у администратора клиента есть, у офицера безопасности нет', async () => {
      const has = async (role: string) =>
        (
          await ds().query(
            `SELECT 1 FROM role_permission rp JOIN role r ON r.id = rp."roleId" JOIN permission p ON p.id = rp."permissionId"
              WHERE r.name = $1 AND p.description = 'admin:mcp:use'`,
            [role],
          )
        ).length > 0;
      expect(await has('client-admin')).toBe(true);
      expect(await has('security-officer')).toBe(false);
    });

    it('Встроенные клиенты без согласия', async () => {
      const r = await localFormLogin(t, OPERATOR.email(), OPERATOR.password());
      expect(r.tokens?.status).toBe(200);
    });

    it('Нет права', async () => {
      const role = await roleWith(['admin:agents:read']);
      const u = await createUser(t, { roles: [role] });
      const r = await mcpLogin(await newClient(), u);
      expect(r.back.get('error')).toBe('access_denied');
      expect(r.back.get('error_description')).toBe('mcp_not_allowed');
    });

    it('Право отозвано', async () => {
      const role = await roleWith(['admin:mcp:use', 'admin:agents:read']);
      const u = await createUser(t, { roles: [role] });
      const r = await mcpLogin(await newClient(), u);
      const token = r.tokens!.body.access_token;
      const op = await login(t, OPERATOR.email(), OPERATOR.password());
      await request(t.url)
        .put(`/api/v1/admin/roles/${role.id}/access`)
        .auth(op.token, { type: 'bearer' })
        .send({ grants: [], console: ['admin:agents:read'] })
        .expect(200);
      const res = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('mcp_not_allowed');
    });

    it('Запрос без токена', async () => {
      const res = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe(
        `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
      );
    });

    it('Токен MCP в admin API', async () => {
      await request(t.url)
        .get('/api/v1/admin/agents/x/builder')
        .auth(opToken, { type: 'bearer' })
        .expect(401);
    });

    it('Токен консоли на /mcp', async () => {
      const desk = await localFormLogin(
        t,
        OPERATOR.email(),
        OPERATOR.password(),
      );
      const res = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${desk.tokens!.body.access_token}`,
        },
        body: '{}',
      });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain(
        'resource_metadata',
      );
    });

    it('Чужой ресурс', async () => {
      const r = await mcpLogin(opClient, operator(), {
        resource: 'https://other.example/mcp',
      });
      expect(r.back.get('error')).toBe('invalid_target');
      expect(r.tokens).toBeNull();
    });

    it('обновление токена сохраняет аудиторию MCP', async () => {
      const r = await mcpLogin(opClient, operator());
      const ref = await tokenRequest(
        t,
        {
          grant_type: 'refresh_token',
          refresh_token: r.tokens!.body.refresh_token,
          client_id: opClient,
        },
        true,
      );
      expect(ref.status).toBe(200);
      const c = await connect(ref.body.access_token);
      expect((await c.listTools()).tools.length).toBeGreaterThan(0);
      await c.close();
    });
  });

  describe('инструменты', () => {
    it('каталог: каждый маршрут существует, каждое право — в каталоге прав', async () => {
      const f = t.app.getHttpAdapter().getInstance() as FastifyInstance;
      const perms = new Set(
        (
          (await ds().query(`SELECT description FROM permission`)) as {
            description: string;
          }[]
        ).map((p) => p.description),
      );
      for (const d of TOOLS) {
        for (const r of d.routes) {
          const [method, path] = r.split(' ');
          expect({
            tool: d.name,
            route: r,
            exists: f.hasRoute({
              method: method as 'GET',
              url: `/api/v1${path}`,
            }),
          }).toMatchObject({ exists: true });
        }
        if (d.permission)
          expect([d.name, perms.has(d.permission)]).toEqual([d.name, true]);
        if (d.destructive) expect(d.readOnly).toBe(false);
      }
      expect(perms.has('admin:mcp:use')).toBe(true);
    });

    it('Инициализация с токеном и состав каталога', async () => {
      const c = await connect(opToken);
      expect(c.getServerVersion()?.name).toBe('megabrain-cortex');
      expect(c.getServerCapabilities()?.tools).toBeDefined();
      const { tools } = await c.listTools();
      const names = tools.map((x) => x.name);
      for (const n of [
        'whoami',
        'agents_list',
        'agent_draft_update',
        'agent_publish',
        'role_access_set',
        'users_list',
        'devices_list',
        'connections_list',
        'databases_list',
        'tools_list',
        'llm_connections_list',
        'audit_search',
      ])
        expect(names).toContain(n);
      for (const x of tools) {
        expect(x.inputSchema.type).toBe('object');
        expect(x.annotations).toBeDefined();
      }
      const pub = tools.find((x) => x.name === 'agent_publish')!;
      expect(pub.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });
      expect(
        tools.find((x) => x.name === 'agents_list')!.annotations?.readOnlyHint,
      ).toBe(true);
      await c.close();
    });

    it('Только чтение агентов и вызов без права', async () => {
      const role = await roleWith(['admin:mcp:use', 'admin:agents:read']);
      const u = await createUser(t, { roles: [role] });
      const r = await mcpLogin(await newClient(), u);
      const c = await connect(r.tokens!.body.access_token);
      const names = (await c.listTools()).tools.map((x) => x.name);
      expect(names).toContain('agents_list');
      expect(names).not.toContain('agent_draft_update');
      expect(names).not.toContain('agent_publish');
      const res = await c.callTool({
        name: 'agent_draft_update',
        arguments: { agentId: 'x', revision: 1 },
      });
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({ code: 'forbidden' });
      await c.close();
    });

    it('Правка инструкций, конфликт ревизий, ошибка проверки и аудит канала', async () => {
      const c = await connect(opToken);
      const id = unique('mcp-ag')
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '-');
      const created = await c.callTool({
        name: 'agent_create',
        arguments: { title: 'Агент из Claude', id },
      });
      expect(created.isError).toBe(false);
      const d = (
        await c.callTool({
          name: 'agent_draft_get',
          arguments: { agentId: id },
        })
      ).structuredContent as { revision: number };
      const upd = await c.callTool({
        name: 'agent_draft_update',
        arguments: {
          agentId: id,
          revision: d.revision,
          texts: { instructions: 'Отвечай кратко.' },
          meta: { description: 'Создан через MCP' },
        },
      });
      expect(upd.isError).toBe(false);
      const after = upd.structuredContent as { revision: number };
      expect(after.revision).toBe(d.revision + 1);
      const [row] = await ds().query(
        `SELECT texts, meta FROM agent_draft WHERE "agentId" = $1`,
        [id],
      );
      expect(row.texts.instructions).toBe('Отвечай кратко.');
      expect(row.meta.description).toBe('Создан через MCP');
      // Конфликт ревизий.
      const stale = await c.callTool({
        name: 'agent_draft_update',
        arguments: { agentId: id, revision: d.revision, meta: { title: 'x' } },
      });
      expect(stale.isError).toBe(true);
      expect(stale.structuredContent).toMatchObject({ code: 'draft_conflict' });
      // Публикация черновика с ошибками проверки — тот же код, что у admin API.
      await c.callTool({
        name: 'agent_draft_update',
        arguments: {
          agentId: id,
          revision: after.revision,
          spec: { tools: [{ ref: 'registry:no.such.tool@1' }] },
        },
      });
      const pub = await c.callTool({
        name: 'agent_publish',
        arguments: { agentId: id, note: 'из MCP' },
      });
      expect(pub.isError).toBe(true);
      expect((pub.structuredContent as { code: string }).code).toBe(
        'invalid_draft',
      );
      // Аудит: действие пользователя с пометкой канала и клиента.
      const [a] = await ds().query(
        `SELECT actor, details FROM audit_record WHERE "subjectId" = $1 AND action = 'agent.created_in_builder' ORDER BY id DESC LIMIT 1`,
        [id],
      );
      expect(a?.details).toMatchObject({ via: 'mcp', client: 'Claude Code' });
      await c.close();
    });

    it('Чтение не засоряет журнал', async () => {
      const c = await connect(opToken);
      const [{ n: before }] = await ds().query(
        `SELECT count(*)::int AS n FROM audit_record`,
      );
      await c.callTool({ name: 'whoami', arguments: {} });
      await c.callTool({ name: 'agents_list', arguments: {} });
      await c.callTool({ name: 'roles_list', arguments: {} });
      const [{ n: after }] = await ds().query(
        `SELECT count(*)::int AS n FROM audit_record`,
      );
      expect(after).toBe(before);
      await c.close();
    });

    it('Правка роли через MCP', async () => {
      const role = await roleWith([]);
      const c = await connect(opToken);
      const r = await c.callTool({
        name: 'role_access_set',
        arguments: {
          roleId: role.id,
          grants: [],
          console: ['admin:agents:read'],
        },
      });
      expect(r.isError).toBe(false);
      const rows = await ds().query(
        `SELECT details FROM audit_record WHERE "subjectType" = 'role' AND "subjectId" = $1 ORDER BY id DESC LIMIT 1`,
        [String(role.id)],
      );
      expect(rows[0]?.details).toMatchObject({
        via: 'mcp',
        client: 'Claude Code',
      });
      await c.close();
    });

    it('Подключение LLM и попытка передать ключ', async () => {
      const c = await connect(opToken);
      const list = await c.callTool({
        name: 'llm_connections_list',
        arguments: {},
      });
      expect(JSON.stringify(list.structuredContent)).not.toMatch(
        /apiKey|"token"|password/i,
      );
      const bad = await c.callTool({
        name: 'llm_connection_update',
        arguments: {
          connectionId: 'x',
          changes: { apiKey: 'sk-should-not-pass' },
        },
      });
      expect(bad.isError).toBe(true);
      expect(bad.structuredContent).toMatchObject({
        code: 'secret_via_console',
      });
      expect((bad.structuredContent as { console: string }).console).toContain(
        '/settings/llm/x',
      );
      const [{ n }] = await ds().query(
        `SELECT count(*)::int AS n FROM audit_record WHERE details::text LIKE '%sk-should-not-pass%'`,
      );
      expect(n).toBe(0);
      await c.close();
    });
  });

  describe('разделы консоли через MCP', () => {
    /** Последняя запись аудита по объекту — с пометкой канала MCP. */
    const viaMcp = async (action: string, subjectId: string) => {
      const [a] = await ds().query(
        `SELECT details FROM audit_record WHERE action = $1 AND "subjectId" = $2 ORDER BY id DESC LIMIT 1`,
        [action, subjectId],
      );
      expect({ action, details: a?.details }).toMatchObject({
        details: { via: 'mcp', client: 'Claude Code' },
      });
    };
    const ok = async (
      c: Client,
      name: string,
      args: Record<string, unknown>,
    ) => {
      const r = await c.callTool({ name, arguments: args });
      if (r.isError)
        console.log('DBG', name, JSON.stringify(r.structuredContent));
      expect({
        name,
        isError: r.isError,
        body: r.structuredContent,
      }).toMatchObject({
        isError: false,
      });
      return r.structuredContent as any;
    };

    it('роли: создание, изменение, удаление', async () => {
      const c = await connect(opToken);
      const name = unique('mcp-role');
      const created = await ok(c, 'role_create', {
        name,
        description: 'Создана из Claude',
      });
      const id = created.id as number;
      expect(id).toBeGreaterThan(0);
      await ok(c, 'role_update', { roleId: id, name: `${name}-2` });
      const [row] = await ds().query(`SELECT name FROM role WHERE id = $1`, [
        id,
      ]);
      expect(row.name).toBe(`${name}-2`);
      await ok(c, 'role_delete', { roleId: id });
      const [gone] = await ds().query(`SELECT 1 FROM role WHERE id = $1`, [id]);
      expect(gone).toBeUndefined();
      await c.close();
    });

    it('пользователи: роли, отключение и включение; устройства: отзыв и восстановление', async () => {
      const role = await roleWith(['admin:agents:read']);
      const u = await createUser(t, { roles: [] });
      const { token } = await login(t, u.email, u.password);
      const deviceId = unique('dev');
      await request(t.url)
        .post('/api/v1/me/devices')
        .auth(token, { type: 'bearer' })
        .send({ deviceId, name: 'Ноутбук', platform: 'darwin' })
        .expect(200);
      const c = await connect(opToken);
      const list = await ok(c, 'users_list', { search: u.email });
      expect(JSON.stringify(list)).toContain(u.email);
      await ok(c, 'user_set_roles', { userId: u.user.id, roleIds: [role.id] });
      const card = await ok(c, 'user_get', { userId: u.user.id });
      expect(JSON.stringify(card.roles)).toContain(role.name);
      await ok(c, 'device_revoke', { deviceId, reason: 'потерян' });
      await viaMcp('device.revoke', deviceId);
      await ok(c, 'device_restore', { deviceId });
      await ok(c, 'user_disable', { userId: u.user.id, reason: 'проверка' });
      expect((await ok(c, 'user_get', { userId: u.user.id })).status).toBe(
        'disabled',
      );
      await ok(c, 'user_enable', { userId: u.user.id });
      expect((await ok(c, 'user_get', { userId: u.user.id })).status).toBe(
        'active',
      );
      await c.close();
    });

    it('MCP-подключения: создание без ключа, класс риска, закрытие, удаление; вход сотрудника; ключ — ссылка на консоль', async () => {
      const srv = await startTestMcpServer([
        { name: 'issues.search', description: 'Поиск задач' },
      ]);
      const locked = createServer((_, res) => void res.writeHead(401).end());
      await new Promise<void>((r) => locked.listen(0, '127.0.0.1', r));
      const lockedUrl = `http://127.0.0.1:${(locked.address() as AddressInfo).port}/mcp`;
      const c = await connect(opToken);
      try {
        const id = unique('mcpc')
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '')
          .slice(0, 30);
        const created = await ok(c, 'connection_create_mcp', {
          id,
          title: 'Трекер',
          url: srv.url,
        });
        expect(created.tools).toEqual(['issues.search']);
        await viaMcp('mcp.connected', `mcp:${id}`);
        await ok(c, 'connection_tool_set_risk', {
          connectionId: id,
          tool: 'issues.search',
          riskClass: 'read',
        });
        const got = await ok(c, 'connection_get', { connectionId: id });
        expect(JSON.stringify(got)).toContain('"riskClass":"read"');
        await ok(c, 'connection_close', {
          connectionId: id,
          reason: 'больше не нужен',
        });
        await ok(c, 'connection_delete', { connectionId: id });
        expect(
          await ds().query(`SELECT 1 FROM connection WHERE id = $1`, [id]),
        ).toHaveLength(0);
        // Серверу нужен ключ: общий ключ вводит человек — ошибка со ссылкой на консоль.
        const needKey = await c.callTool({
          name: 'connection_create_mcp',
          arguments: { id: `${id}-k`, title: 'Jira', url: lockedUrl },
        });
        expect(needKey.isError).toBe(true);
        expect(needKey.structuredContent).toMatchObject({
          code: 'mcp_needs_auth',
        });
        expect(
          (needKey.structuredContent as { console: string }).console,
        ).toMatch(/\/connections$/);
        // Вход каждого сотрудника: пустое подключение без ключа.
        const user = await ok(c, 'connection_create_mcp', {
          id: `${id}-u`,
          title: 'Jira',
          url: lockedUrl,
          access: 'user',
        });
        expect(user).toMatchObject({ tools: [], pendingLogin: true });
      } finally {
        await c.close();
        await srv.close();
        await new Promise((r) => locked.close(r));
      }
    });

    it('реестр инструментов, модель помощника, базы и поиск по журналу', async () => {
      const c = await connect(opToken);
      const tools = await ok(c, 'tools_list', {});
      const items = (tools.items ?? tools) as {
        name: string;
        version: number;
        riskClass: string | null;
      }[];
      if (items.length) {
        const x = items[0];
        const risk = x.riskClass ?? 'read';
        await ok(c, 'tool_set_risk', {
          name: x.name,
          version: x.version,
          riskClass: risk,
        });
      }
      const harness = await ok(c, 'llm_harness_get', {});
      expect(harness).toBeDefined();
      await ok(c, 'databases_list', {});
      const audit = await ok(c, 'audit_search', {
        subjectType: 'role',
        limit: 5,
      });
      expect(JSON.stringify(audit)).toContain('"subjectType":"role"');
      await c.close();
    });

    it('департаменты и Active Directory: Роль департаменту из Claude, Запуск из Claude', async () => {
      const ad = await startFakeAd();
      process.env.CORTEX_DIRECTORY_ALLOW_PLAIN = 'true';
      const c = await connect(opToken);
      try {
        const name = unique('Продажи');
        const d = await ok(c, 'department_create', { name });
        const role = await roleWith([]);
        await ok(c, 'department_set_roles', {
          departmentId: d.id,
          roleIds: [role.id],
        });
        await viaMcp('department.roles_changed', String(d.id));
        const tree = await ok(c, 'departments_tree', {});
        expect(tree.data).toContainEqual(
          expect.objectContaining({
            id: d.id,
            roles: [{ id: role.id, name: role.name }],
          }),
        );
        const u = await createUser(t);
        await ok(c, 'user_set_department', {
          userId: u.user.id,
          departmentId: d.id,
        });
        const card = await ok(c, 'user_get', { userId: u.user.id });
        expect(card.effectiveRoles[0].sources[0]).toMatchObject({
          source: 'department',
          departmentId: d.id,
        });
        const inDept = await ok(c, 'users_list', { departmentId: d.id });
        expect(inDept.data.map((r: { id: number }) => r.id)).toEqual([
          u.user.id,
        ]);

        // Пароль учётной записи AD через MCP не принимается — только в консоли.
        const secret = await c.callTool({
          name: 'directory_update',
          arguments: { changes: { password: ad.password } },
        });
        expect(secret.isError).toBe(true);
        expect(secret.structuredContent).toMatchObject({
          code: 'secret_via_console',
        });
        const op = await login(t, OPERATOR.email(), OPERATOR.password());
        ad.addUser('Mcpuser', ['Склад']);
        await ad.flush();
        await request(t.url)
          .put('/api/v1/admin/directory')
          .auth(op.token, { type: 'bearer' })
          .send({
            url: ad.url,
            bindDn: ad.bindDn,
            password: ad.password,
            baseDn: ad.baseDn,
            enabled: true,
          })
          .expect(200);
        const got = await ok(c, 'directory_get', {});
        expect(got).toMatchObject({ hasPassword: true, url: ad.url });
        expect(JSON.stringify(got)).not.toContain(ad.password);
        const run = await ok(c, 'directory_sync', {});
        expect(run).toMatchObject({ status: 'ok', counts: { created: 1 } });
        await viaMcp('directory.sync', String(run.id));
        const runs = await ok(c, 'directory_runs', {});
        expect(runs.data[0].id).toBe(run.id);
      } finally {
        await c.close();
        await ds().query(
          `DELETE FROM system_setting WHERE key = 'directory.ad'`,
        );
        await ds().query(
          `UPDATE "user" SET "directorySource" = NULL, "directoryId" = NULL WHERE "directorySource" = 'ad'`,
        );
        delete process.env.CORTEX_DIRECTORY_ALLOW_PLAIN;
        await ad.close();
      }
    });
  });

  describe('управление доступом в консоли', () => {
    it('API экрана без права настроек — 403 на чтение и изменения', async () => {
      const role = await roleWith(['admin:agents:read']);
      const u = await createUser(t, { roles: [role] });
      const { token } = await login(t, u.email, u.password);
      const call = (m: 'get' | 'put' | 'delete', path = '') =>
        request(t.url)
          [m](`/api/v1/admin/settings/mcp${path}`)
          .auth(token, { type: 'bearer' });
      await call('get').expect(403);
      await call('put').send({ enabled: false }).expect(403);
      await call('delete', '/sessions/1').expect(403);
      await call('delete', '/clients/mcp-x').expect(403);
    });

    it('Команда подключения, отзыв сессии и выключение сервера', async () => {
      const op = await login(t, OPERATOR.email(), OPERATOR.password());
      const s = await request(t.url)
        .get('/api/v1/admin/settings/mcp')
        .auth(op.token, { type: 'bearer' })
        .expect(200);
      expect(s.body.command).toBe(
        `claude mcp add --transport http megabrain-cortex ${base}/mcp`,
      );
      const client = await newClient('Revoke me');
      const r = await mcpLogin(client, operator());
      const listed = await request(t.url)
        .get('/api/v1/admin/settings/mcp')
        .auth(op.token, { type: 'bearer' })
        .expect(200);
      const sess = listed.body.clients.find(
        (x: { id: string }) => x.id === client,
      ).sessions[0];
      expect(sess.user.email).toBe(OPERATOR.email());
      await request(t.url)
        .delete(`/api/v1/admin/settings/mcp/sessions/${sess.id}`)
        .auth(op.token, { type: 'bearer' })
        .expect(200);
      const gone = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${r.tokens!.body.access_token}` },
        body: '{}',
      });
      expect(gone.status).toBe(401);
      const ref = await tokenRequest(
        t,
        {
          grant_type: 'refresh_token',
          refresh_token: r.tokens!.body.refresh_token,
          client_id: client,
        },
        true,
      );
      expect(ref.status).toBe(401);
      // Выключение сервера.
      await request(t.url)
        .put('/api/v1/admin/settings/mcp')
        .auth(op.token, { type: 'bearer' })
        .send({ enabled: false })
        .expect(200);
      try {
        const off = await fetch(`${base}/mcp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${opToken}` },
          body: '{}',
        });
        expect(off.status).toBe(503);
        expect((await off.json()).error).toBe('mcp_disabled');
        const reg = await register({ redirect_uris: [REDIRECT] });
        expect(reg.status).toBe(403);
      } finally {
        await request(t.url)
          .put('/api/v1/admin/settings/mcp')
          .auth(op.token, { type: 'bearer' })
          .send({ enabled: true })
          .expect(200);
      }
    });
  });
});
