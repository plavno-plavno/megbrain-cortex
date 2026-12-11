import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  APPROVAL_COMBINATION_EXAMPLES,
  combineApproval,
} from '@megabrain/contracts';
import { ConnectionInfo } from '@megabrain/contracts/cortex';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { AuditRecord } from '../../src/modules/audit/audit-record.entity';
import { grantedApproval } from '../../src/modules/authz/approval';
import { createUser, login, startApp, TestApp, unique } from '../utils/app';
import { startTestVault, TestVault } from '../utils/test-vault';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';

const bearer = { type: 'bearer' } as const;
const SECRET = 'SECRETVALUE-do-not-store-42';

describe('группа 5: реестр подключений', () => {
  let t: TestApp;
  let vault: TestVault;
  let mcp: TestMcpServer;
  let admin: string;
  let runtime: string;
  beforeAll(async () => {
    vault = await startTestVault();
    vault.data.set('megabrain/connections/erp', { token: SECRET });
    mcp = await startTestMcpServer([
      { name: 'stock.get', description: 'Остатки' },
      { name: 'po.create', description: 'Заказ поставщику' },
    ]);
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
    runtime = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('runtime'), ['internal:runtime'])
    ).token;
  });
  afterAll(async () => {
    await t.close();
    await vault.close();
    await mcp.close();
  });

  const id = () =>
    unique('c')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
  const create = (body: object, token = admin) =>
    request(t.url).post('/api/v1/connections').auth(token, bearer).send(body);
  const erp = (cid: string, extra: object = {}) => ({
    id: cid,
    url: mcp.url,
    transport: 'streamable-http',
    auth: {
      mode: 'service_account',
      secretRef: 'megabrain/connections/erp#token',
    },
    ...extra,
  });

  describe('5.1 записи подключений', () => {
    it('создание: подключение открыто, действие в журнале', async () => {
      const cid = id();
      const r = await create(erp(cid));
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({
        id: cid,
        status: 'open',
        auth: {
          mode: 'service_account',
          secretRef: 'megabrain/connections/erp#token',
        },
      });
      const a = await t.app
        .get(DataSource)
        .getRepository(AuditRecord)
        .findOneBy({ action: 'connection.created', subjectId: cid });
      expect(a).not.toBeNull();
    });

    it('без режима авторизации — отказ', async () => {
      const r = await create({
        id: id(),
        url: mcp.url,
        transport: 'streamable-http',
      });
      expect(r.status).toBe(400);
    });

    it('без административного права — отказ', async () => {
      const role = await t.app
        .get(DataSource)
        .getRepository(RoleEntity)
        .findOneByOrFail({ name: 'employee' });
      const u = await createUser(t, { roles: [role] });
      const token = (await login(t, u.email, u.password)).token;
      const r = await create(erp(id()), token);
      expect(r.status).toBe(403);
    });

    it('ссылка на несуществующий секрет — отказ', async () => {
      const r = await create(
        erp(id(), {
          auth: { mode: 'service_account', secretRef: 'megabrain/nope#token' },
        }),
      );
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('secret_ref_not_found');
    });
  });

  describe('5.2 секрет только ссылкой', () => {
    it('значение секрета в запросе отклонено, не сохранено и не попало в журналы', async () => {
      const writes: string[] = [];
      const out = process.stdout.write.bind(process.stdout);
      const err = process.stderr.write.bind(process.stderr);
      const spy = (chunk: unknown) => {
        writes.push(String(chunk));
        return true;
      };
      process.stdout.write = spy as typeof process.stdout.write;
      process.stderr.write = spy as typeof process.stderr.write;
      const cid = id();
      let r: request.Response;
      let r2: request.Response;
      try {
        r = await create(
          erp(cid, {
            auth: {
              mode: 'service_account',
              secretRef: 'megabrain/connections/erp#token',
              secret: SECRET,
            },
          }),
        );
        r2 = await create(erp(cid, { password: SECRET }));
      } finally {
        process.stdout.write = out;
        process.stderr.write = err;
      }
      expect(r.status).toBe(400);
      expect(r2.status).toBe(400);
      expect(JSON.stringify([r.body, r2.body])).not.toContain(SECRET);
      expect(writes.join('')).not.toContain(SECRET);
      const rows = await t.app
        .get(DataSource)
        .query(`SELECT 1 FROM connection WHERE id = $1`, [cid]);
      expect(rows).toHaveLength(0);
      const audit = await t.app
        .get(DataSource)
        .query(`SELECT 1 FROM audit_record WHERE details::text LIKE $1`, [
          `%${SECRET}%`,
        ]);
      expect(audit).toHaveLength(0);
    });

    it('чтение возвращает только ссылку', async () => {
      const cid = id();
      await create(erp(cid));
      const one = await request(t.url)
        .get(`/api/v1/connections/${cid}`)
        .auth(admin, bearer);
      const all = await request(t.url)
        .get('/api/v1/connections')
        .auth(admin, bearer);
      expect(one.body.auth.secretRef).toBe('megabrain/connections/erp#token');
      expect(JSON.stringify([one.body, all.body])).not.toContain(SECRET);
    });
  });

  describe('5.3 список инструментов с MCP-сервера', () => {
    it('первое получение, недоступный сервер, исчезнувший инструмент', async () => {
      const cid = id();
      await create(erp(cid));
      const refresh = () =>
        request(t.url)
          .post(`/api/v1/connections/${cid}/tools/refresh`)
          .auth(admin, bearer);
      const tools = async () =>
        (
          await request(t.url)
            .get(`/api/v1/connections/${cid}`)
            .auth(admin, bearer)
        ).body.tools as {
          name: string;
          riskClass: string | null;
          missing: boolean;
        }[];

      const first = await refresh();
      expect(first.status).toBe(200);
      expect(first.body.added.sort()).toEqual(['po.create', 'stock.get']);
      expect(
        (await tools()).every((x) => x.riskClass === null && !x.missing),
      ).toBe(true);

      await request(t.url)
        .put(`/api/v1/connections/${cid}/tools/stock.get/risk-class`)
        .auth(admin, bearer)
        .send({ riskClass: 'read' })
        .expect(200);

      mcp.down = true;
      const down = await refresh();
      mcp.down = false;
      expect(down.status).toBe(422);
      expect(down.body.code).toBe('mcp_unavailable');
      const after = await tools();
      expect(after.find((x) => x.name === 'stock.get')?.riskClass).toBe('read');
      expect(after).toHaveLength(2);

      const saved = mcp.tools;
      mcp.tools = [{ name: 'stock.get' }];
      const gone = await refresh();
      mcp.tools = saved;
      expect(gone.body.missing).toEqual(['po.create']);
      const svc = t.app.get(ConnectionsService);
      expect(await svc.check([`mcp:${cid}/po.create`])).toEqual([
        { ref: `mcp:${cid}/po.create`, status: 'missing' },
      ]);
    });
  });

  describe('5.4 допуск инструмента и политика согласования', () => {
    it('без класса недоступен; класс и право — доступен', async () => {
      const cid = id();
      await create(erp(cid));
      await request(t.url)
        .post(`/api/v1/connections/${cid}/tools/refresh`)
        .auth(admin, bearer);
      const svc = t.app.get(ConnectionsService);
      const granted = [
        `connection:use:${cid}:stock.get`,
        `connection:use:${cid}:po.create`,
      ];
      const refs = [`mcp:${cid}/stock.get`, `mcp:${cid}/po.create`];
      expect(await svc.availableTo(granted, refs)).toEqual([]);
      expect((await svc.check(refs)).map((c) => c.status)).toEqual([
        'no_risk_class',
        'no_risk_class',
      ]);
      await svc.setRiskClass(cid, 'stock.get', 'read', 'test');
      expect(await svc.availableTo(granted, refs)).toEqual([
        { ref: `mcp:${cid}/stock.get`, riskClass: 'read' },
      ]);
      // Permission for stock.get does not grant po.create on the same connection.
      await svc.setRiskClass(cid, 'po.create', 'write', 'test');
      expect(await svc.availableTo([granted[0]], refs)).toHaveLength(1);
    });

    it('недопустимый класс отклонён', async () => {
      const cid = id();
      await create(erp(cid));
      await request(t.url)
        .post(`/api/v1/connections/${cid}/tools/refresh`)
        .auth(admin, bearer);
      const r = await request(t.url)
        .put(`/api/v1/connections/${cid}/tools/stock.get/risk-class`)
        .auth(admin, bearer)
        .send({ riskClass: 'harmless' });
      expect(r.status).toBe(422);
    });

    it('политика по классу: запись — always, чтение — never, спека ужесточает, но не ослабляет', () => {
      expect(grantedApproval('write')).toBe('always');
      expect(grantedApproval('read')).toBe('never');
      expect(grantedApproval('read', 'once')).toBe('once');
      expect(grantedApproval('write', 'never')).toBe('always');
    });

    it('25 общих примеров сочетания политик из contracts', () => {
      expect(APPROVAL_COMBINATION_EXAMPLES).toHaveLength(25);
      for (const e of APPROVAL_COMBINATION_EXAMPLES)
        expect(combineApproval(e.spec, e.token)).toBe(e.expected);
    });
  });

  describe('5.5 данные подключения для runtime', () => {
    it('адрес, транспорт, режим и ссылка на секрет; неизвестное — 404', async () => {
      const cid = id();
      await create(erp(cid));
      const r = await request(t.url)
        .get(`/internal/v1/connections/${encodeURIComponent(`mcp:${cid}`)}`)
        .set('Authorization', `Bearer ${runtime}`);
      expect(r.status).toBe(200);
      const info = ConnectionInfo.parse(r.body);
      expect(info).toEqual({
        id: `mcp:${cid}`,
        url: mcp.url,
        transport: 'streamable-http',
        auth: {
          mode: 'service_account',
          secretRef: 'megabrain/connections/erp#token',
        },
        status: 'open',
      });
      expect(JSON.stringify(r.body)).not.toContain(SECRET);
      const missing = await request(t.url)
        .get('/internal/v1/connections/mcp%3Amissing')
        .set('Authorization', `Bearer ${runtime}`);
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('not_found');
      const user = await request(t.url)
        .get(`/internal/v1/connections/mcp%3A${cid}`)
        .auth(admin, bearer);
      expect(user.status).toBe(401);
    });
  });

  describe('класс риска для всех инструментов подключения', () => {
    it('один запрос меняет класс у всех инструментов; повтор — без изменений; неверный класс — 422', async () => {
      const cid = id();
      await create(erp(cid));
      await request(t.url)
        .post(`/api/v1/connections/${cid}/tools/refresh`)
        .auth(admin, bearer)
        .expect(200);
      const r = await request(t.url)
        .put(`/api/v1/connections/${cid}/risk-class`)
        .auth(admin, bearer)
        .send({ riskClass: 'irreversible' });
      expect(r.status).toBe(200);
      expect([...r.body.changed].sort()).toEqual(['po.create', 'stock.get']);
      const rows = await t.app
        .get(DataSource)
        .query(
          `SELECT DISTINCT "riskClass" FROM connection_tool WHERE "connectionId" = $1`,
          [cid],
        );
      expect(rows).toEqual([{ riskClass: 'irreversible' }]);
      const again = await request(t.url)
        .put(`/api/v1/connections/${cid}/risk-class`)
        .auth(admin, bearer)
        .send({ riskClass: 'irreversible' });
      expect(again.body.changed).toEqual([]);
      const bad = await request(t.url)
        .put(`/api/v1/connections/${cid}/risk-class`)
        .auth(admin, bearer)
        .send({ riskClass: 'опасное' });
      expect(bad.status).toBe(422);
    });
  });

  describe('удаление подключения (раздел «Базы данных»)', () => {
    it('удаляет запись, инструменты и права ролей; в журнале — причина; повтор — 404', async () => {
      const cid = id();
      expect(
        (
          await create({
            ...erp(cid),
            kind: 'database',
            engine: 'postgres',
          })
        ).status,
      ).toBe(201);
      const ds = t.app.get(DataSource);
      const role = await ds
        .getRepository(RoleEntity)
        .save({ name: unique('r'), description: 'r' });
      await ds.query(
        `INSERT INTO authz_grant ("roleId", permission) VALUES ($1, $2), ($1, $3)`,
        [role.id, `connection:use:${cid}:stock.get`, 'agent:run:harness'],
      );
      const r = await request(t.url)
        .delete(`/api/v1/connections/${cid}`)
        .auth(admin, bearer)
        .send({ reason: 'база выведена из эксплуатации' });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ deleted: true, revokedGrants: 1 });
      const left = await ds.query(
        `SELECT permission FROM authz_grant WHERE "roleId" = $1`,
        [role.id],
      );
      expect(left).toEqual([{ permission: 'agent:run:harness' }]);
      const audit = await ds.getRepository(AuditRecord).findOneByOrFail({
        action: 'connection.deleted',
        subjectId: `mcp:${cid}`,
      });
      expect(audit.reason).toBe('база выведена из эксплуатации');
      const again = await request(t.url)
        .delete(`/api/v1/connections/${cid}`)
        .auth(admin, bearer)
        .send({});
      expect(again.status).toBe(404);
    });

    it('подключение опубликованного агента не удаляется (409 connection_in_use)', async () => {
      const cid = id();
      await create(erp(cid));
      const ds = t.app.get(DataSource);
      const agentId = unique('a')
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '');
      await ds.query(
        `INSERT INTO agent (id, title, description, status, "currentVersion", "ownerId") VALUES ($1, $1, '', 'active', 1, (SELECT min(id) FROM "user"))`,
        [agentId],
      );
      await ds.query(
        `INSERT INTO agent_version ("agentId", version, spec, "uploadedBy") VALUES ($1, 1, $2, 'technical:ci')`,
        [
          agentId,
          JSON.stringify({
            tools: [{ ref: `mcp:${cid}`, allow: ['stock.get'] }],
          }),
        ],
      );
      const r = await request(t.url)
        .delete(`/api/v1/connections/${cid}`)
        .auth(admin, bearer)
        .send({});
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('connection_in_use');
      expect(
        await ds.query(`SELECT 1 FROM connection WHERE id = $1`, [cid]),
      ).toHaveLength(1);
    });

    it('без права admin:connections:delete — 403', async () => {
      const cid = id();
      await create(erp(cid));
      const u = await createUser(t, {});
      const { token } = await login(t, u.email, u.password);
      const r = await request(t.url)
        .delete(`/api/v1/connections/${cid}`)
        .auth(token, bearer)
        .send({});
      expect(r.status).toBe(403);
    });
  });
});
