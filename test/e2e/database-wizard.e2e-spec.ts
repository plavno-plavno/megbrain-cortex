import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { AuditRecord } from '../../src/modules/audit/audit-record.entity';
import { createUser, login, startApp, TestApp } from '../utils/app';
import { startTestVault, TestVault } from '../utils/test-vault';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';

const bearer = { type: 'bearer' } as const;
const PASSWORD = 'db-pass-NOT-in-cortex-7';

/**
 * Мастер подключения базы. Вместо MCP Toolbox — тестовый MCP-сервер, который уже отдаёт инструменты
 * `wz_ok_*` (как toolbox после перечитывания файла); для `wz_bad` инструментов нет — «toolbox не подключился».
 */
describe('мастер подключения базы (MCP Toolbox)', () => {
  let t: TestApp;
  let vault: TestVault;
  let toolbox: TestMcpServer;
  let dir: string;
  let admin: string;
  beforeAll(async () => {
    vault = await startTestVault();
    toolbox = await startTestMcpServer([
      { name: 'wz_ok_tables', description: 'Таблицы' },
      { name: 'wz_ok_sql', description: 'SQL' },
    ]);
    dir = await mkdtemp(join(tmpdir(), 'toolbox-'));
    t = await startApp({
      CORTEX_VAULT_ADDR: vault.address,
      CORTEX_VAULT_TOKEN: vault.token,
      CORTEX_TOOLBOX_URL: toolbox.url.replace(/\/mcp$/, ''),
      CORTEX_TOOLBOX_CONFIG_DIR: dir,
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
    await toolbox.close();
  });

  const wizard = (body: object, token = admin) =>
    request(t.url)
      .post('/api/v1/connections/databases')
      .auth(token, bearer)
      .send(body);
  const pg = (id: string, extra: object = {}) => ({
    id,
    title: 'ERP',
    engine: 'postgres',
    access: 'read',
    host: 'demo-db',
    port: 5432,
    database: 'erp',
    user: 'reader',
    password: PASSWORD,
    ...extra,
  });

  it('список движков мастера: поля и порт по умолчанию', async () => {
    const r = await request(t.url)
      .get('/api/v1/connections/databases/engines')
      .auth(admin, bearer)
      .expect(200);
    expect(r.body.engines.postgres).toEqual({
      fields: ['host', 'port', 'database', 'user', 'password'],
      required: ['host', 'port', 'database', 'user'],
      port: 5432,
    });
    expect(r.body.engines.sqlite.fields).toEqual(['path']);
    expect(r.body.engines.mongodb).toBeUndefined();
  });

  it('база подключена: файл toolbox, пароль только в vault, классы риска, журнал без пароля', async () => {
    const r = await wizard(pg('wz_ok'));
    expect(r.status).toBe(201);
    expect(r.body.tools).toEqual([
      { name: 'wz_ok_tables', riskClass: 'read' },
      { name: 'wz_ok_sql', riskClass: 'read' },
    ]);
    expect(JSON.stringify(r.body)).not.toContain(PASSWORD);
    const yaml = await readFile(join(dir, 'cortex-wz_ok.yaml'), 'utf8');
    expect(yaml).toContain('"type": "postgres"');
    expect(vault.data.get('megabrain/databases/wz_ok')).toEqual({
      password: PASSWORD,
    });
    const ds = t.app.get(DataSource);
    const [c] = await ds.query(
      `SELECT kind, engine, url, "authMode" FROM connection WHERE id = 'wz_ok'`,
    );
    expect(c).toEqual({
      kind: 'database',
      engine: 'postgres',
      url: `${toolbox.url}/wz_ok`,
      authMode: 'none',
    });
    const rows = await ds.query(
      `SELECT row_to_json(c)::text AS j FROM connection c WHERE id = 'wz_ok'`,
    );
    expect(rows[0].j).not.toContain(PASSWORD);
    const audit = await ds.getRepository(AuditRecord).findOneByOrFail({
      action: 'database.connected',
      subjectId: 'mcp:wz_ok',
    });
    expect(JSON.stringify(audit)).not.toContain(PASSWORD);

    const again = await wizard(pg('wz_ok'));
    expect(again.status).toBe(409);

    await request(t.url)
      .delete('/api/v1/connections/wz_ok')
      .auth(admin, bearer)
      .send({})
      .expect(200);
    expect(await readdir(dir)).not.toContain('cortex-wz_ok.yaml');
    expect(vault.data.has('megabrain/databases/wz_ok')).toBe(false);
  });

  it('toolbox не поднял набор — 422 database_unreachable, файл и пароль убраны, подключения нет', async () => {
    const r = await wizard(pg('wz_bad'));
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('database_unreachable');
    expect(await readdir(dir)).not.toContain('cortex-wz_bad.yaml');
    expect(vault.data.has('megabrain/databases/wz_bad')).toBe(false);
    expect(
      await t.app
        .get(DataSource)
        .query(`SELECT 1 FROM connection WHERE id = 'wz_bad'`),
    ).toHaveLength(0);
  }, 40_000);

  it('проверка полей: нет обязательного, неизвестный движок, лишнее поле', async () => {
    const noHost = await wizard(pg('wz_x', { host: '' }));
    expect(noHost.status).toBe(422);
    expect(noHost.body.errors).toEqual([{ path: 'host', message: 'required' }]);
    const mongo = await wizard(pg('wz_x', { engine: 'mongodb' }));
    expect(mongo.body.code).toBe('engine_not_supported');
    const extra = await wizard(pg('wz_x', { sslKey: 'secret' }));
    expect(extra.status).toBe(422);
    expect(JSON.stringify(extra.body)).not.toContain(PASSWORD);
  });

  it('без права admin:connections:create — 403', async () => {
    const u = await createUser(t, {});
    const { token } = await login(t, u.email, u.password);
    expect((await wizard(pg('wz_y'), token)).status).toBe(403);
  });
});
