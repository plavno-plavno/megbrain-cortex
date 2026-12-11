import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  AgentSpec,
  EXAMPLE_AGENT_SPEC,
  parseAgentSpec,
} from '@megabrain/contracts';
import { AgentInfo, AvailableAgents } from '@megabrain/contracts/cortex';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { ToolsService } from '../../src/modules/tools/tools.service';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { Agent } from '../../src/modules/agents/agent.entity';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';

const bearer = { type: 'bearer' } as const;
const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-');

describe('группа 6: каталог агентов', () => {
  let t: TestApp;
  let mcp: TestMcpServer;
  let ci: string;
  let runtime: string;
  const tool = slug('tool');
  const pending = slug('pending');
  const conn = slug('erp').slice(0, 60);
  let author: { id: number; token: string };
  let other: { id: number; token: string };
  let reader: { id: number };

  const ds = () => t.app.get(DataSource);
  const role = (name: string) =>
    ds().getRepository(RoleEntity).findOneByOrFail({ name });
  const user = async (roles: RoleEntity[]) => {
    const u = await createUser(t, { roles });
    return {
      id: u.user.id,
      token: (await login(t, u.email, u.password)).token,
    };
  };
  const spec = (id: string, over: Partial<AgentSpec> = {}, by = author.id) => ({
    id,
    version: 1,
    owner: {
      tenant: process.env.CORTEX_TENANT as string,
      createdBy: `user:${by}`,
    },
    model: { provider: 'deepseek', id: 'deepseek-chat' },
    instructions: `blob://specs/${id}/instructions.md`,
    tools: [
      { ref: `registry:${tool}@1` },
      {
        ref: `mcp:${conn}`,
        allow: ['stock.get', { name: 'po.create', approval: 'always' }],
      },
    ],
    limits: { maxSteps: 50, maxTokens: 1_000_000, timeout: '1h' },
    ...over,
  });
  const upload = (body: object, token = author.token) =>
    request(t.url)
      .post('/api/v1/agents/versions')
      .auth(token, bearer)
      .send(body);
  const internal = (path: string) =>
    request(t.url)
      .get(`/internal/v1${path}`)
      .set('Authorization', `Bearer ${runtime}`);

  beforeAll(async () => {
    mcp = await startTestMcpServer([
      { name: 'stock.get' },
      { name: 'po.create' },
    ]);
    t = await startApp();
    const tools = t.app.get(ToolsService);
    await tools.register(
      {
        release: 'agents-test',
        tools: [
          { name: tool, version: 1, queue: 'docs' },
          { name: pending, version: 1, queue: 'docs' },
        ],
      },
      'test',
    );
    await tools.setRiskClass(tool, 1, 'read', 'test');
    const conns = t.app.get(ConnectionsService);
    await conns.create(
      {
        id: conn,
        url: mcp.url,
        transport: 'streamable-http',
        auth: { mode: 'none' },
      },
      'test',
    );
    await conns.refreshTools(conn, 'test');
    await conns.setRiskClass(conn, 'stock.get', 'read', 'test');
    await conns.setRiskClass(conn, 'po.create', 'write', 'test');

    const grants = await createRole(t);
    await t.app
      .get(AuthzService)
      .setRolePermissions(grants.id, [
        `connection:use:${conn}:stock.get`,
        `connection:use:${conn}:po.create`,
      ]);
    author = await user([await role('agent-author'), grants]);
    other = await user([await role('agent-author'), grants]);
    reader = await user([await role('employee')]);

    const accounts = t.app.get(TechnicalAccountsService);
    ci = (await accounts.upsert(unique('ci'), ['internal:agents:upload']))
      .token;
    runtime = (await accounts.upsert(unique('rt'), ['internal:runtime'])).token;
  });
  afterAll(async () => {
    await t.close();
    await mcp.close();
  });

  describe('6.1 агенты и неизменяемые версии', () => {
    it('первая версия создаёт агента с владельцем; правка версии отклонена', async () => {
      const id = slug('a');
      const r = await upload({
        spec: spec(id),
        title: 'Монитор',
        description: 'Следит',
      });
      expect(r.status).toBe(201);
      expect(r.body).toEqual({ agentId: id, version: 1 });
      const a = await ds()
        .getRepository(Agent)
        .findOneOrFail({ where: { id }, relations: { owner: true } });
      expect(a.owner?.id).toBe(author.id);
      expect(a.title).toBe('Монитор');
      const put = await request(t.url)
        .put(`/api/v1/agents/${id}/versions/1`)
        .auth(author.token, bearer)
        .send({
          spec: spec(id, {
            limits: { maxSteps: 1, maxTokens: 1, timeout: '1m' },
          }),
        });
      expect(put.status).toBe(409);
      await expect(
        ds().query(
          `UPDATE agent_version SET spec = '{}' WHERE "agentId" = $1`,
          [id],
        ),
      ).rejects.toThrow(/immutable/);
      expect(
        JSON.parse((await internal(`/agents/${id}/versions/1`)).text).spec
          .limits.maxSteps,
      ).toBe(50);
    });

    it('без владельца — отклонено', async () => {
      const id = slug('a');
      const s = spec(id) as Record<string, unknown>;
      delete s.owner;
      const r = await upload({ spec: s });
      expect(r.status).toBe(422);
      expect(r.body.errors.map((e: { path: string }) => e.path)).toContain(
        'owner',
      );
      const ghost = await upload({
        spec: {
          ...spec(id),
          owner: {
            tenant: process.env.CORTEX_TENANT,
            createdBy: 'user:999999',
          },
        },
      });
      expect(ghost.status).toBe(422);
      expect(ghost.body.errors[0].path).toBe('owner.createdBy');
      expect(await ds().getRepository(Agent).findOneBy({ id })).toBeNull();
    });
  });

  it('6.2 пример спеки из концепта проходит схему AgentSpec', () => {
    expect(parseAgentSpec(EXAMPLE_AGENT_SPEC).ok).toBe(true);
  });

  describe('6.3 единая валидация', () => {
    const errorsOf = async (s: object) => {
      const r = await upload({ spec: s });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('invalid_spec');
      return r.body.errors as {
        path: string;
        message: string;
        tool?: string;
      }[];
    };

    it('неизвестный инструмент и недопущенный инструмент названы', async () => {
      const e = await errorsOf(
        spec(slug('a'), {
          tools: [
            { ref: `registry:${tool}@9` },
            { ref: `registry:${pending}@1` },
          ],
        }),
      );
      expect(e.map((x) => x.tool)).toEqual([
        `registry:${tool}@9`,
        `registry:${pending}@1`,
      ]);
    });

    it('инструмент подключения без права автора назван', async () => {
      const narrow = await createRole(t);
      await t.app
        .get(AuthzService)
        .setRolePermissions(narrow.id, [`connection:use:${conn}:stock.get`]);
      const limited = await user([await role('agent-author'), narrow]);
      const r = await upload(
        { spec: spec(slug('a'), {}, limited.id) },
        limited.token,
      );
      expect(r.status).toBe(422);
      expect(r.body.errors).toEqual([
        expect.objectContaining({
          tool: `mcp:${conn}/po.create`,
          message: expect.stringContaining('connection:use'),
        }),
      ]);
    });

    it('лимит выше лимита роли назван', async () => {
      const e = await errorsOf(
        spec(slug('a'), {
          limits: { maxSteps: 50, maxTokens: 50_000_000, timeout: '1h' },
        }),
      );
      expect(e.map((x) => x.path)).toEqual(['limits.maxTokens']);
    });

    it('недопустимое approval названо с инструментом', async () => {
      const e = await errorsOf(
        spec(slug('a'), {
          tools: [
            {
              ref: `mcp:${conn}`,
              allow: [{ name: 'po.create', approval: 'sometimes' as never }],
            },
          ],
        }),
      );
      expect(e).toEqual([
        expect.objectContaining({ tool: `mcp:${conn}/po.create` }),
      ]);
    });

    it('все нарушения в одном ответе', async () => {
      const e = await errorsOf(
        spec(slug('a'), {
          tools: [
            { ref: `registry:${tool}@9` },
            { ref: `mcp:${conn}`, allow: ['nope'] },
          ],
          limits: { maxSteps: 9_000, maxTokens: 50_000_000, timeout: '7d' },
        }),
      );
      expect(e.length).toBeGreaterThanOrEqual(5);
    });

    it('офицер безопасности не загружает версии', async () => {
      const officer = await user([await role('security-officer')]);
      const r = await upload(
        { spec: spec(slug('a'), {}, officer.id) },
        officer.token,
      );
      expect(r.status).toBe(403);
    });
  });

  describe('6.4 загрузка из CI', () => {
    it('следующий номер версии; учётка без права отклонена', async () => {
      const id = slug('a');
      await upload({ spec: spec(id) }).expect(201);
      const r = await request(t.url)
        .post('/internal/v1/agents/versions')
        .set('Authorization', `Bearer ${ci}`)
        .send({ spec: spec(id) });
      expect(r.status).toBe(201);
      expect(r.body).toEqual({ agentId: id, version: 2 });
      const bad = await request(t.url)
        .post('/internal/v1/agents/versions')
        .set('Authorization', `Bearer ${runtime}`)
        .send({ spec: spec(id) });
      expect(bad.status).toBe(403);
      const n = await ds().query(
        `SELECT COUNT(*)::int AS n FROM agent_version WHERE "agentId" = $1`,
        [id],
      );
      expect(n[0].n).toBe(2);
    });

    it('автор без права загрузки — отказ', async () => {
      const r = await request(t.url)
        .post('/internal/v1/agents/versions')
        .set('Authorization', `Bearer ${ci}`)
        .send({ spec: spec(slug('a'), {}, reader.id) });
      expect(r.status).toBe(403);
    });
  });

  describe('6.5 публикация', () => {
    it('указатель переносится, старая версия неизменна, без права — отказ', async () => {
      const id = slug('a');
      await upload({ spec: spec(id) }).expect(201);
      await upload({
        spec: spec(id, {
          limits: { maxSteps: 60, maxTokens: 1_000_000, timeout: '1h' },
        }),
      }).expect(201);
      const publish = (v: number, token: string) =>
        request(t.url)
          .post(`/api/v1/agents/${id}/versions/${v}/publish`)
          .auth(token, bearer);
      expect((await publish(1, author.token)).body.currentVersion).toBe(1);
      const v1 = (await internal(`/agents/${id}/versions/1`)).text;
      expect((await publish(2, other.token)).status).toBe(403);
      expect(
        AgentInfo.parse((await internal(`/agents/${id}`)).body).currentVersion,
      ).toBe(1);
      await t.app
        .get(AuthzService)
        .setRolePermissions((await createRole(t)).id, []);
      expect((await publish(2, author.token)).body.currentVersion).toBe(2);
      expect((await internal(`/agents/${id}/versions/1`)).text).toBe(v1);
      expect((await internal(`/agents/${id}`)).body).toEqual({
        id,
        status: 'active',
        currentVersion: 2,
      });
    });
  });

  describe('6.6 выдача runtime', () => {
    it('конкретная версия, «не найдено», повторное чтение побайтно', async () => {
      const id = slug('a');
      await upload({ spec: spec(id) }).expect(201);
      const a = await internal(`/agents/${id}/versions/1`);
      const b = await internal(`/agents/${id}/versions/1`);
      expect(a.status).toBe(200);
      expect(a.text).toBe(b.text);
      expect(JSON.parse(a.text).spec.version).toBe(1);
      const missing = await internal(`/agents/${id}/versions/99`);
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('version_not_found');
      const anon = await request(t.url).get(
        `/internal/v1/agents/${id}/versions/1`,
      );
      expect(anon.status).toBe(401);
    });

    it('доступные агенты: без права и остановленный — не в списке', async () => {
      const ok = slug('a');
      const noRight = slug('a');
      const stopped = slug('a');
      for (const id of [ok, noRight, stopped]) {
        await upload({ spec: spec(id), title: id }).expect(201);
        await request(t.url)
          .post(`/api/v1/agents/${id}/versions/1/publish`)
          .auth(author.token, bearer)
          .expect(200);
      }
      await ds()
        .getRepository(Agent)
        .update({ id: stopped }, { status: 'stopped' });
      const runRole = await createRole(t);
      await t.app
        .get(AuthzService)
        .setRolePermissions(runRole.id, [
          `agent:run:${ok}`,
          `agent:run:${stopped}`,
        ]);
      const u = await createUser(t, {
        roles: [await role('employee'), runRole],
      });
      const list = AvailableAgents.parse(
        (await internal(`/users/user:${u.user.id}/agents`)).body,
      );
      const ids = list.agents.map((x) => x.id);
      expect(ids).toContain(ok);
      expect(ids).toContain('page-builder');
      expect(ids).not.toContain(noRight);
      expect(ids).not.toContain(stopped);
      expect(list.agents.find((x) => x.id === 'page-builder')).toMatchObject({
        origin: 'platform',
        kind: 'system',
      });
    });
  });

  describe('generic-page-agent: systemOnly валидация и защита page-builder от мутаций', () => {
    it('отклоняет systemOnly-инструмент page.write_files@1 в спеке пользовательского агента', async () => {
      const id = slug('bad-sys');
      const r = await upload({
        spec: spec(id, {
          tools: [{ ref: 'registry:page.write_files@1' }],
        }),
      });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('invalid_spec');
      expect(r.body.errors).toContainEqual(
        expect.objectContaining({
          path: 'tools',
          tool: 'registry:page.write_files@1',
        }),
      );
    });

    it('отклоняет загрузку (REST и CI), правку, публикацию и удаление page-builder с 403 system_agent_immutable', async () => {
      const adm = await user([await role('client-admin')]);

      const restUp = await upload({
        spec: spec('page-builder', { tools: [] }),
      });
      expect([restUp.status, restUp.body.code]).toEqual([
        403,
        'system_agent_immutable',
      ]);

      const ciUp = await request(t.url)
        .post('/internal/v1/agents/versions')
        .set('Authorization', `Bearer ${ci}`)
        .send({ spec: spec('page-builder', { tools: [] }) });
      expect([ciUp.status, ciUp.body.code]).toEqual([
        403,
        'system_agent_immutable',
      ]);

      const putVer = await request(t.url)
        .put('/api/v1/agents/page-builder/versions/1')
        .auth(author.token, bearer)
        .send({});
      expect([putVer.status, putVer.body.code]).toEqual([
        403,
        'system_agent_immutable',
      ]);

      const pub = await request(t.url)
        .post('/api/v1/agents/page-builder/versions/1/publish')
        .auth(adm.token, bearer)
        .send({});
      expect([pub.status, pub.body.code]).toEqual([
        403,
        'system_agent_immutable',
      ]);

      const del = await request(t.url)
        .delete('/api/v1/agents/page-builder')
        .auth(adm.token, bearer)
        .send({ reason: 'try delete' });
      expect([del.status, del.body.code]).toEqual([
        403,
        'system_agent_immutable',
      ]);
    });
  });
});
