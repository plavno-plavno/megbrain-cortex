import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { BuiltinTool } from '../../src/modules/tools/builtin-tool.entity';
import { ToolsService } from '../../src/modules/tools/tools.service';
import { AuditRecord } from '../../src/modules/audit/audit-record.entity';
import { PolicyVersionService } from '../../src/modules/policy/policy-version.service';
import { createUser, login, startApp, TestApp, unique } from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('группа 4: реестр встроенных инструментов', () => {
  let t: TestApp;
  let worker: string;
  beforeAll(async () => {
    t = await startApp();
    worker = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('worker-release'), ['internal:tools'])
    ).token;
  });
  afterAll(() => t.close());

  const name = () =>
    unique('tool')
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '-');
  const register = (tools: object[], release = 'build-1') =>
    request(t.url)
      .post('/internal/v1/tools')
      .set('Authorization', `Bearer ${worker}`)
      .send({ release, tools });
  const rows = (n: string) =>
    t.app.get(DataSource).getRepository(BuiltinTool).findBy({ name: n });
  const admin = async (role = 'client-admin') => {
    const r = await t.app
      .get(DataSource)
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: role });
    const u = await createUser(t, { roles: [r] });
    return (await login(t, u.email, u.password)).token;
  };

  describe('4.1 регистрация при релизе воркеров', () => {
    it('новая регистрация, две версии одного инструмента', async () => {
      const n = name();
      const r = await register([
        { name: n, version: 1, queue: 'docs' },
        { name: n, version: 2, queue: 'docs' },
      ]);
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ registered: 2, unchanged: 0 });
      const saved = await rows(n);
      expect(saved.map((x) => x.version).sort()).toEqual([1, 2]);
      expect(saved.every((x) => x.riskClass === null)).toBe(true);
      const audit = await t.app
        .get(DataSource)
        .getRepository(AuditRecord)
        .findOneBy({ action: 'tools.registered', subjectId: 'build-1' });
      expect(audit).not.toBeNull();
    });

    it('повторный релиз — без дубля и успешно', async () => {
      const n = name();
      await register([{ name: n, version: 1, queue: 'web-fetch' }]);
      const again = await register([
        { name: n, version: 1, queue: 'web-fetch' },
      ]);
      expect(again.status).toBe(200);
      expect(again.body).toEqual({ registered: 0, unchanged: 1 });
      expect(await rows(n)).toHaveLength(1);
    });

    it('конфликт версии отклонён, прежняя запись и вся регистрация не меняются', async () => {
      const n = name();
      const other = name();
      await register([{ name: n, version: 1, queue: 'docs' }]);
      const r = await register([
        { name: other, version: 1, queue: 'docs' },
        { name: n, version: 1, queue: 'space' },
      ]);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('tool_conflict');
      expect((await rows(n))[0].queue).toBe('docs');
      expect(await rows(other)).toHaveLength(0);
    });

    it('без учётки с internal:tools — отказ; неверное тело — 400', async () => {
      const anon = await request(t.url)
        .post('/internal/v1/tools')
        .send({ release: 'x', tools: [] });
      expect(anon.status).toBe(401);
      const bad = await register([
        { name: 'Bad Name', version: 0, queue: 'x' },
      ]);
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('invalid_request');
    });
  });

  describe('4.2 класс риска', () => {
    it('администратор назначает класс, версия политики растёт; недопустимый класс отклонён', async () => {
      const n = name();
      await register([{ name: n, version: 1, queue: 'docs' }]);
      const token = await admin();
      const pv = await t.app.get(PolicyVersionService).current();
      const ok = await request(t.url)
        .put(`/api/v1/tools/${n}/1/risk-class`)
        .auth(token, bearer)
        .send({ riskClass: 'read' });
      expect(ok.status).toBe(200);
      expect(ok.body.riskClass).toBe('read');
      expect(await t.app.get(PolicyVersionService).current()).toBeGreaterThan(
        pv,
      );
      const write = await request(t.url)
        .put(`/api/v1/tools/${n}/1/risk-class`)
        .auth(token, bearer)
        .send({ riskClass: 'write' });
      expect(write.body.riskClass).toBe('write');
      const bad = await request(t.url)
        .put(`/api/v1/tools/${n}/1/risk-class`)
        .auth(token, bearer)
        .send({ riskClass: 'dangerous' });
      expect(bad.status).toBe(422);
      expect((await rows(n))[0].riskClass).toBe('write');
    });

    it('сотрудник не может назначать класс риска', async () => {
      const n = name();
      await register([{ name: n, version: 1, queue: 'docs' }]);
      const r = await request(t.url)
        .put(`/api/v1/tools/${n}/1/risk-class`)
        .auth(await admin('employee'), bearer)
        .send({ riskClass: 'read' });
      expect(r.status).toBe(403);
    });

    it('инструмент без класса не проходит проверку ссылок спеки', async () => {
      const n = name();
      await register([{ name: n, version: 1, queue: 'docs' }]);
      const svc = t.app.get(ToolsService);
      expect(await svc.check([`${n}@1`, `${n}@9`])).toEqual([
        { ref: `${n}@1`, status: 'no_risk_class' },
        { ref: `${n}@9`, status: 'unknown' },
      ]);
    });
  });

  describe('4.3 право tool:use', () => {
    it('инструмент без права не попадает в доступные', async () => {
      const a = name();
      const b = name();
      await register([
        { name: a, version: 1, queue: 'docs' },
        { name: b, version: 1, queue: 'docs' },
      ]);
      const svc = t.app.get(ToolsService);
      await svc.setRiskClass(a, 1, 'read', 'test');
      await svc.setRiskClass(b, 1, 'external', 'test');
      expect(
        await svc.availableTo([`tool:use:${a}`], [`${a}@1`, `${b}@1`]),
      ).toEqual([{ ref: `${a}@1`, riskClass: 'read' }]);
    });
  });

  describe('generic-page-agent: платформенные инструменты и очередь sandbox', () => {
    it('принимает queue=sandbox и systemOnly, сохраняет флаги при повторной регистрации', async () => {
      const n = name();
      const created = await register([
        { name: n, version: 1, queue: 'sandbox', systemOnly: true },
      ]);
      expect(created.status).toBe(200);
      expect(created.body).toEqual({ registered: 1, unchanged: 0 });
      expect((await rows(n))[0]).toMatchObject({
        queue: 'sandbox',
        systemOnly: true,
        managedByPlatform: false,
      });

      const reReg = await register([
        {
          name: 'page.build',
          version: 1,
          queue: 'sandbox',
          description: 'updated by worker',
          systemOnly: true,
        },
      ]);
      expect(reReg.status).toBe(200);
      expect(reReg.body).toEqual({ registered: 0, unchanged: 1 });
      const pb = (await rows('page.build'))[0];
      expect(pb).toMatchObject({
        queue: 'sandbox',
        riskClass: 'read',
        systemOnly: true,
        managedByPlatform: true,
      });

      const conflict = await register([
        { name: 'page.build', version: 1, queue: 'system' },
      ]);
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe('tool_conflict');
    });

    it('отклоняет смену класса риска платформенного инструмента с 403 platform_tool_immutable', async () => {
      const token = await admin();
      const r = await request(t.url)
        .put('/api/v1/tools/page.create/1/risk-class')
        .auth(token, bearer)
        .send({ riskClass: 'write' });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('platform_tool_immutable');
      expect((await rows('page.create'))[0].riskClass).toBe('read');
    });

    it('отклоняет добавление платформенного инструмента в tenant_policy.deniedTools с 422 platform_tool_protected', async () => {
      const token = await admin();
      const r = await request(t.url)
        .put('/api/v1/policy')
        .auth(token, bearer)
        .send({
          deniedTools: ['page.create@1'],
          maxSteps: null,
          maxTokens: null,
          maxRunSeconds: null,
        });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('platform_tool_protected');
    });
  });

  describe('docx-editor: платформенные инструменты doc.create@1, doc.read@1, doc.edit@1', () => {
    it('повторная регистрация воркерами с очередью docs проходит идемпотентно (unchanged: 3) с сохранением признаков и схем; конфликт очереди даёт 409 tool_conflict', async () => {
      const rereg = await register(
        [
          {
            name: 'doc.create',
            version: 1,
            queue: 'docs',
            description: 'worker override attempt',
          },
          {
            name: 'doc.read',
            version: 1,
            queue: 'docs',
            description: 'worker override attempt',
          },
          {
            name: 'doc.edit',
            version: 1,
            queue: 'docs',
            description: 'worker override attempt',
          },
        ],
        'workers-docs-rereg',
      );
      expect(rereg.status).toBe(200);
      expect(rereg.body).toEqual({ registered: 0, unchanged: 3 });

      for (const toolName of ['doc.create', 'doc.read', 'doc.edit']) {
        const saved = (await rows(toolName))[0];
        expect(saved).toMatchObject({
          name: toolName,
          version: 1,
          queue: 'docs',
          riskClass: 'read',
          systemOnly: false,
          autoAttach: 'client-facing',
          managedByPlatform: true,
        });
        expect(saved.inputSchema).toBeTruthy();
        expect(saved.outputSchema).toBeTruthy();
      }

      const other = name();
      const conflict = await register(
        [
          { name: other, version: 1, queue: 'docs' },
          { name: 'doc.edit', version: 1, queue: 'space' },
        ],
        'workers-docs-conflict',
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe('tool_conflict');
      expect((await rows('doc.edit'))[0].queue).toBe('docs');
      expect(await rows(other)).toHaveLength(0);
    });

    it('отклоняет смену класса риска doc.create@1, doc.read@1 и doc.edit@1 с 403 platform_tool_immutable', async () => {
      const token = await admin();
      for (const toolName of ['doc.create', 'doc.read', 'doc.edit']) {
        const r = await request(t.url)
          .put(`/api/v1/tools/${toolName}/1/risk-class`)
          .auth(token, bearer)
          .send({ riskClass: 'write' });
        expect(r.status).toBe(403);
        expect(r.body.code).toBe('platform_tool_immutable');
        expect((await rows(toolName))[0].riskClass).toBe('read');
      }
    });

    it('отклоняет добавление doc.*@1, doc.edit, registry:doc.create@1 и маски doc.* в tenant_policy.deniedTools с 422 platform_tool_protected', async () => {
      const token = await admin();
      for (const entry of [
        'doc.create@1',
        'doc.read@1',
        'doc.edit@1',
        'doc.edit',
        'registry:doc.create@1',
        'doc.*',
      ]) {
        const r = await request(t.url)
          .put('/api/v1/policy')
          .auth(token, bearer)
          .send({
            deniedTools: [entry],
            maxSteps: null,
            maxTokens: null,
            maxRunSeconds: null,
          });
        expect(r.status).toBe(422);
        expect(r.body.code).toBe('platform_tool_protected');
      }
    });
  });
});
