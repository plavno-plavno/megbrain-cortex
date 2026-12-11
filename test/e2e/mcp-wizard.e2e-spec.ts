import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { McpCatalogService } from '../../src/modules/connections/catalog/mcp-catalog.service';
import { createUser, login, startApp, TestApp } from '../utils/app';
import { startTestVault, TestVault } from '../utils/test-vault';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';

const bearer = { type: 'bearer' } as const;
const KEY = 'mcp-key-NOT-in-cortex-5';

describe('мастер MCP-подключения и каталог', () => {
  let t: TestApp;
  let vault: TestVault;
  let mcp: TestMcpServer;
  let locked: Server;
  let lockedUrl: string;
  let admin: string;
  beforeAll(async () => {
    vault = await startTestVault();
    mcp = await startTestMcpServer([
      { name: 'issues.search', description: 'Поиск задач' },
      { name: 'issues.create', description: 'Создать задачу' },
    ]);
    locked = createServer((_, res) => void res.writeHead(401).end());
    await new Promise<void>((r) => locked.listen(0, '127.0.0.1', r));
    lockedUrl = `http://127.0.0.1:${(locked.address() as AddressInfo).port}/mcp`;
    t = await startApp({
      CORTEX_VAULT_ADDR: vault.address,
      CORTEX_VAULT_TOKEN: vault.token,
    });
    const role = await t.app
      .get(DataSource)
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'client-admin' });
    const u = await createUser(t, { roles: [role] });
    admin = (await login(t, u.email, u.password)).token;
  });
  afterAll(async () => {
    await t.close();
    await vault.close();
    await mcp.close();
    await new Promise((r) => locked.close(r));
  });

  const wizard = (body: object) =>
    request(t.url)
      .post('/api/v1/connections/mcp')
      .auth(admin, bearer)
      .send(body);
  const ds = () => t.app.get(DataSource);

  it('с ключом: ключ в vault, в подключении только ссылка, инструменты получены', async () => {
    const r = await wizard({
      id: 'tracker',
      title: 'Трекер',
      url: mcp.url,
      token: `Bearer ${KEY}`,
      catalogName: 'io.github.acme/tracker',
    });
    expect(r.status).toBe(201);
    expect([...r.body.tools].sort()).toEqual([
      'issues.create',
      'issues.search',
    ]);
    expect(vault.data.get('megabrain/connections/tracker')).toEqual({
      token: KEY,
    });
    const [c] = await ds().query(
      `SELECT "authMode", "secretRef", kind, row_to_json(connection)::text AS j FROM connection WHERE id = 'tracker'`,
    );
    expect(c).toMatchObject({
      authMode: 'service_account',
      secretRef: 'megabrain/connections/tracker#token',
      kind: 'mcp',
    });
    expect(c.j).not.toContain(KEY);
    const again = await wizard({ id: 'tracker', title: 'x', url: mcp.url });
    expect(again.status).toBe(409);
  });

  it('сервер не отвечает — 422 mcp_unavailable, подключения и ключа нет', async () => {
    mcp.down = true;
    const r = await wizard({
      id: 'down1',
      title: 'x',
      url: mcp.url,
      token: 'k',
    });
    mcp.down = false;
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('mcp_unavailable');
    expect(
      await ds().query(`SELECT 1 FROM connection WHERE id = 'down1'`),
    ).toHaveLength(0);
    expect(vault.data.has('megabrain/connections/down1')).toBe(false);
  });

  it('сервер требует вход (401) — 422 mcp_needs_auth с понятным текстом', async () => {
    const r = await wizard({ id: 'locked1', title: 'x', url: lockedUrl });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('mcp_needs_auth');
    expect(r.body.message).toContain('ключ');
    expect(r.body.message).toContain('Авторизуется сотрудник');
  });

  it('авторизуется сотрудник: сервер требует вход — пустое подключение user_account без ключа', async () => {
    const r = await wizard({
      id: 'locked-user',
      title: 'Jira',
      url: lockedUrl,
      access: 'user',
    });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({
      id: 'locked-user',
      tools: [],
      pendingLogin: true,
    });
    const [c] = await ds().query(
      `SELECT "authMode", "secretRef", "lastError", status FROM connection WHERE id = 'locked-user'`,
    );
    expect(c).toMatchObject({
      authMode: 'user_account',
      secretRef: null,
      lastError: null,
      status: 'open',
    });
    expect(vault.data.has('megabrain/connections/locked-user')).toBe(false);
    const [a] = await ds().query(
      `SELECT details FROM audit_record WHERE action = 'mcp.connected' AND "subjectId" = 'mcp:locked-user'`,
    );
    expect(a.details).toMatchObject({
      access: 'user',
      withKey: false,
      tools: [],
    });
    const card = await request(t.url)
      .get('/api/v1/connections/locked-user')
      .auth(admin, bearer)
      .expect(200);
    expect(card.body.auth).toEqual({ mode: 'user_account' });
  });

  it('авторизуется сотрудник: открытый сервер — инструменты получены сразу', async () => {
    const r = await wizard({
      id: 'open-user',
      title: 'Трекер',
      url: mcp.url,
      access: 'user',
    });
    expect(r.status).toBe(201);
    expect(r.body.pendingLogin).toBe(false);
    expect(r.body.tools.sort()).toEqual(['issues.create', 'issues.search']);
  });

  it('авторизуется сотрудник: ключ не принимается; недоступный сервер — подключение не создаётся', async () => {
    const withKey = await wizard({
      id: 'user-key',
      title: 'x',
      url: mcp.url,
      access: 'user',
      token: 'k',
    });
    expect(withKey.status).toBe(422);
    expect(
      await ds().query(`SELECT 1 FROM connection WHERE id = 'user-key'`),
    ).toHaveLength(0);
    mcp.down = true;
    const down = await wizard({
      id: 'user-down',
      title: 'x',
      url: mcp.url,
      access: 'user',
    });
    mcp.down = false;
    expect(down.status).toBe(422);
    expect(down.body.code).toBe('mcp_unavailable');
    expect(
      await ds().query(`SELECT 1 FROM connection WHERE id = 'user-down'`),
    ).toHaveLength(0);
  });

  it('каталог: загрузка из реестра (без сети), поиск по названию и описанию', async () => {
    // Catalog is shared across e2e suites: other suites add their own entries.
    await ds().query(`DELETE FROM mcp_catalog_entry`);
    const pages = [
      {
        servers: [
          {
            server: {
              name: 'com.atlassian/rovo',
              title: 'Atlassian Rovo',
              description: 'Jira and Confluence',
              remotes: [
                {
                  type: 'streamable-http',
                  url: 'https://mcp.atlassian.com/v1/mcp',
                },
              ],
            },
          },
          { server: { name: 'local.only/x', description: 'stdio' } },
        ],
        metadata: { nextCursor: 'p2' },
      },
      {
        servers: [
          {
            server: {
              name: 'io.github.acme/crm',
              title: 'Acme CRM',
              description: 'Customers',
              remotes: [
                {
                  type: 'streamable-http',
                  url: 'https://crm-hub.example.net/mcp',
                  headers: [
                    { name: 'Authorization', isSecret: true, isRequired: true },
                  ],
                },
              ],
            },
          },
        ],
        metadata: {},
      },
    ];
    let i = 0;
    const stub = (() =>
      Promise.resolve(
        new Response(JSON.stringify(pages[i++]), { status: 200 }),
      )) as unknown as typeof fetch;
    await t.app.get(McpCatalogService).refresh('user:1', stub);
    const all = await request(t.url)
      .get('/api/v1/connections/catalog')
      .auth(admin, bearer)
      .expect(200);
    expect(all.body.total).toBe(2);
    expect(all.body.status.entries).toBe(2);
    const jira = await request(t.url)
      .get('/api/v1/connections/catalog?q=jira')
      .auth(admin, bearer)
      .expect(200);
    expect(jira.body.data.map((e: { name: string }) => e.name)).toEqual([
      'com.atlassian/rovo',
    ]);
    const crm = await request(t.url)
      .get('/api/v1/connections/catalog?q=acme')
      .auth(admin, bearer)
      .expect(200);
    expect(jira.body.data[0]).toMatchObject({
      official: true,
      category: 'tasks',
      hasIcon: false,
    });
    expect(jira.body.data[0].iconUrl).toBeUndefined();
    const official = await request(t.url)
      .get('/api/v1/connections/catalog?official=true')
      .auth(admin, bearer)
      .expect(200);
    expect(official.body.data.map((e: { name: string }) => e.name)).toEqual([
      'com.atlassian/rovo',
    ]);
    const tasks = await request(t.url)
      .get('/api/v1/connections/catalog?category=tasks')
      .auth(admin, bearer)
      .expect(200);
    expect(tasks.body.total).toBe(1);
    expect(all.body.facets).toEqual({ tasks: 1, crm: 1 });
    expect(crm.body.data[0].headers).toEqual([
      { name: 'Authorization', isSecret: true, isRequired: true },
    ]);
  });

  it('без прав — 403 на каталог и мастер', async () => {
    const u = await createUser(t, {});
    const { token } = await login(t, u.email, u.password);
    expect(
      (
        await request(t.url)
          .get('/api/v1/connections/catalog')
          .auth(token, bearer)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(t.url)
          .post('/api/v1/connections/mcp')
          .auth(token, bearer)
          .send({ id: 'zz', title: 'x', url: mcp.url })
      ).status,
    ).toBe(403);
  });
});
