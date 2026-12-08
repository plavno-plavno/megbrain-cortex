import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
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
 * Мастер подключения базы. Вместо MCP Toolbox — тестовый MCP-сервер, который, как toolbox, читает папку
 * конфигурации: набор `/mcp/{toolset}` отдаёт инструменты набора, если ни один его источник не указывает
 * на адрес `unreachable` (toolbox не смог бы подключиться и не перечитал бы конфигурацию).
 */
function fakeToolbox(dir: () => string) {
  return (path: string) => {
    const set = /\/mcp\/([^/?]+)/.exec(path)?.[1];
    if (!set) return [];
    const docs = readdirSync(dir())
      .filter((n) => n.endsWith('.yaml'))
      .flatMap((n) =>
        readFileSync(join(dir(), n), 'utf8')
          .split('\n---\n')
          .map((d) => d.replace(/^#.*$/gm, '').trim())
          .filter(Boolean)
          .map((d) => JSON.parse(d) as Record<string, unknown>),
      );
    if (docs.some((d) => d.kind === 'source' && d.host === 'unreachable'))
      return [];
    const ts = docs.find((d) => d.kind === 'toolset' && d.name === set);
    return ts ? (ts.tools as string[]).map((name) => ({ name })) : [];
  };
}
describe('мастер подключения базы (MCP Toolbox)', () => {
  let t: TestApp;
  let vault: TestVault;
  let toolbox: TestMcpServer;
  let dir: string;
  let admin: string;
  beforeAll(async () => {
    vault = await startTestVault();
    dir = await mkdtemp(join(tmpdir(), 'toolbox-'));
    toolbox = await startTestMcpServer(
      [],
      fakeToolbox(() => dir),
    );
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
    const r = await wizard(pg('wz_bad', { host: 'unreachable' }));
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

  describe('параметры подключения существующей базы', () => {
    it('показывает источники без паролей; правка с проверкой меняет файл, пароль — в vault', async () => {
      expect((await wizard(pg('wz_ed'))).status).toBe(201);
      const get = await request(t.url)
        .get('/api/v1/connections/wz_ed/database')
        .auth(admin, bearer)
        .expect(200);
      expect(get.body).toMatchObject({
        editable: true,
        file: 'cortex-wz_ed.yaml',
        managed: true,
        sources: [
          {
            name: 'wz_ed-source',
            type: 'postgres',
            values: {
              host: 'demo-db',
              port: 5432,
              database: 'erp',
              user: 'reader',
            },
            password: 'set',
            readOnly: true,
          },
        ],
      });
      expect(JSON.stringify(get.body)).not.toContain(PASSWORD);

      const put = await request(t.url)
        .put('/api/v1/connections/wz_ed/database')
        .auth(admin, bearer)
        .send({
          sources: [
            {
              name: 'wz_ed-source',
              host: 'db2',
              port: 6432,
              password: 'new-pass-9',
            },
          ],
        });
      expect(put.status).toBe(200);
      expect(put.body.changed).toEqual({
        'wz_ed-source': ['host', 'port', 'password'],
      });
      const yaml = await readFile(join(dir, 'cortex-wz_ed.yaml'), 'utf8');
      expect(yaml).toContain('"host": "db2"');
      expect(yaml).toContain('"port": 6432');
      expect(vault.data.get('megabrain/databases/wz_ed')).toEqual({
        password: 'new-pass-9',
      });
      expect((await readdir(dir)).filter((n) => n.includes('probe'))).toEqual(
        [],
      );
      const audit = await t.app
        .get(DataSource)
        .getRepository(AuditRecord)
        .findOneByOrFail({
          action: 'database.updated',
          subjectId: 'mcp:wz_ed',
        });
      expect(JSON.stringify(audit)).not.toContain('new-pass-9');
    });

    it('toolbox не подключился с новыми параметрами — 422, файл и vault прежние', async () => {
      const before = await readFile(join(dir, 'cortex-wz_ed.yaml'), 'utf8');
      const r = await request(t.url)
        .put('/api/v1/connections/wz_ed/database')
        .auth(admin, bearer)
        .send({
          sources: [
            { name: 'wz_ed-source', host: 'unreachable', password: 'bad' },
          ],
        });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('database_unreachable');
      expect(await readFile(join(dir, 'cortex-wz_ed.yaml'), 'utf8')).toBe(
        before,
      );
      expect(vault.data.get('megabrain/databases/wz_ed')).toEqual({
        password: 'new-pass-9',
      });
    }, 40_000);

    it('файл стенда: пароль из переменной окружения не меняется из консоли', async () => {
      await writeFile(
        join(dir, '00-demo.yaml'),
        [
          {
            kind: 'source',
            name: 'dm-read',
            type: 'postgres',
            host: 'demo-db',
            port: 5432,
            database: 'erp',
            user: 'r',
            password: '${DEMO_PW}',
          },
          {
            kind: 'tool',
            name: 'dm_sql',
            type: 'postgres-execute-sql',
            source: 'dm-read',
            description: 'x',
          },
          { kind: 'toolset', name: 'dm', tools: ['dm_sql'] },
        ]
          .map((d) => JSON.stringify(d, null, 2))
          .join('\n---\n'),
      );
      const get = await request(t.url)
        .get('/api/v1/connections/dm/database')
        .auth(admin, bearer)
        .expect(200);
      expect(get.body.sources[0]).toMatchObject({
        password: 'env',
        passwordEnv: 'DEMO_PW',
      });
      expect(get.body.managed).toBe(false);
      const r = await request(t.url)
        .put('/api/v1/connections/dm/database')
        .auth(admin, bearer)
        .send({ sources: [{ name: 'dm-read', password: 'x' }] });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('password_from_env');
      const ok = await request(t.url)
        .put('/api/v1/connections/dm/database')
        .auth(admin, bearer)
        .send({ sources: [{ name: 'dm-read', user: 'r2' }] });
      expect(ok.status).toBe(200);
      const yaml = await readFile(join(dir, '00-demo.yaml'), 'utf8');
      expect(yaml).toContain('"user": "r2"');
      expect(yaml).toContain('"password": "${DEMO_PW}"');
    });
  });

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
