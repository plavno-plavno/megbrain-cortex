import request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { DataSource } from 'typeorm';
import {
  APPROVAL_COMBINATION_EXAMPLES,
  combineApproval,
} from '@megabrain/contracts';
import {
  CapabilityTokenClaims,
  EXAMPLE_CAPABILITY_CLAIMS_HASH,
  EXAMPLE_CAPABILITY_CLAIMS_LIST,
  EXAMPLE_GRANTED_TOOLS,
  PermissionsResponse,
  TokenResponse,
  toolsHash,
} from '@megabrain/contracts/cortex';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { User } from '../../src/modules/users/entities/user.entity';
import { StatusEnum } from '../../src/modules/statuses/statuses.enum';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { ToolsService } from '../../src/modules/tools/tools.service';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { AgentsService } from '../../src/modules/agents/agents.service';
import { Agent } from '../../src/modules/agents/agent.entity';
import { KeysService } from '../../src/modules/keys/keys.service';
import { PolicyVersionService } from '../../src/modules/policy/policy-version.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';
import { startTestVault, TestVault } from '../utils/test-vault';

const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-');
const SECRET_REF = 'megabrain/connections/runs#token';

describe('группа 7: права запуска и токен полномочий', () => {
  let t: TestApp;
  let small: TestApp; // hash threshold 10 bytes, token TTL 120 s
  let mcp: TestMcpServer;
  let vault: TestVault;
  let rt: string;
  let admin: string;
  const tool = slug('fetch');
  const conn = slug('erp').slice(0, 50);
  let authorId: number;

  const ds = () => t.app.get(DataSource);
  const role = (name: string) =>
    ds().getRepository(RoleEntity).findOneByOrFail({ name });

  const agent = async (over: { tools?: object[]; limits?: object } = {}) => {
    const id = slug('ag');
    const spec = (v: object = {}) => ({
      id,
      version: 1,
      owner: {
        tenant: process.env.CORTEX_TENANT,
        createdBy: `user:${authorId}`,
      },
      model: { provider: 'deepseek', id: 'deepseek-chat' },
      instructions: `blob://specs/${id}.md`,
      tools: over.tools ?? [
        { ref: `registry:${tool}@1` },
        { ref: `mcp:${conn}`, allow: ['stock.get', 'po.create'] },
      ],
      limits: over.limits ?? {
        maxSteps: 50,
        maxTokens: 1_000_000,
        timeout: '1h',
      },
      ...v,
    });
    const svc = t.app.get(AgentsService);
    await svc.upload({ spec: spec() }, authorId, 'test');
    await svc.publish(id, 1, authorId);
    return { id, spec, svc };
  };
  /** User with permissions for the agent, registry tool, and specified connection tools. */
  const runner = async (
    agentId: string,
    connTools = ['stock.get', 'po.create'],
  ) => {
    const r = await createRole(t);
    await t.app
      .get(AuthzService)
      .setRolePermissions(r.id, [
        `agent:run:${agentId}`,
        `tool:use:${tool}`,
        ...connTools.map((x) => `connection:use:${conn}:${x}`),
      ]);
    const u = await createUser(t, { roles: [await role('employee'), r] });
    return {
      id: u.user.id,
      ref: `user:${u.user.id}`,
      role: r,
      email: u.email,
      password: u.password,
    };
  };
  const post = (app: TestApp, path: string, body: object, token = rt) =>
    request(app.url)
      .post(`/internal/v1${path}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  const authorize = (body: object, app = t) => post(app, '/runs', body);
  const claims = async (token: string, app = t) =>
    CapabilityTokenClaims.parse(
      await app.app.get(KeysService).verify('capability', token),
    );
  const keysOf = (c: CapabilityTokenClaims) =>
    (c.tools ?? []).map((x) => x.key);

  beforeAll(async () => {
    vault = await startTestVault();
    vault.data.set('megabrain/connections/runs', { token: 'SECRETVALUE-runs' });
    mcp = await startTestMcpServer([
      { name: 'stock.get' },
      { name: 'po.create' },
    ]);
    t = await startApp({
      CORTEX_VAULT_ADDR: vault.address,
      CORTEX_VAULT_TOKEN: vault.token,
    });
    small = await startApp({
      CORTEX_TOOLS_HASH_THRESHOLD_BYTES: '10',
      CORTEX_CAPABILITY_TOKEN_TTL_SEC: '120',
    });
    const tools = t.app.get(ToolsService);
    await tools.register(
      {
        release: 'runs',
        tools: [{ name: tool, version: 1, queue: 'web-fetch' }],
      },
      'test',
    );
    await tools.setRiskClass(tool, 1, 'external', 'test');
    const conns = t.app.get(ConnectionsService);
    await conns.create(
      {
        id: conn,
        url: mcp.url,
        transport: 'streamable-http',
        auth: { mode: 'service_account', secretRef: SECRET_REF },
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
    // Author gets a higher token limit than an employee: the spec may request more than the launcher's role allows.
    await ds()
      .getRepository(RoleEntity)
      .update({ id: grants.id }, { maxTokens: 20_000_000 });
    authorId = (
      await createUser(t, { roles: [await role('agent-author'), grants] })
    ).user.id;
    rt = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('rt'), ['internal:runtime'])
    ).token;
    const a = await createUser(t, { roles: [await role('client-admin')] });
    admin = (await login(t, a.email, a.password)).token;
  });
  afterAll(async () => {
    await request(t.url)
      .put('/api/v1/policy')
      .auth(admin, { type: 'bearer' })
      .send({
        deniedTools: [],
        maxSteps: null,
        maxTokens: null,
        maxRunSeconds: null,
      });
    await small.close();
    await t.close();
    await mcp.close();
    await vault.close();
  });

  describe('7.1 расчёт прав', () => {
    it('инструмент спеки без права пользователя не попадает; лимит — меньший', async () => {
      const a = await agent({
        limits: { maxSteps: 50, maxTokens: 9_000_000, timeout: '1h' },
      });
      const u = await runner(a.id, ['stock.get']);
      const r = await authorize({
        runId: slug('run'),
        userId: u.ref,
        agentId: a.id,
        version: 1,
      });
      expect(r.status).toBe(200);
      const c = await claims(TokenResponse.parse(r.body).token);
      expect(keysOf(c)).toEqual([`${tool}@1`, `mcp:${conn}/stock.get`]);
      expect(c.limits).toEqual({
        maxSteps: 50,
        maxTokens: 5_000_000,
        timeout: '1h',
      });
    });
  });

  describe('7.2 политика клиента', () => {
    it('запрещённый политикой инструмент не попадает; сотрудник политику не меняет', async () => {
      const a = await agent();
      const u = await runner(a.id);
      const put = (token: string, body: object) =>
        request(t.url)
          .put('/api/v1/policy')
          .auth(token, { type: 'bearer' })
          .send(body);
      const empl = await createUser(t, { roles: [await role('employee')] });
      expect(
        (
          await put((await login(t, empl.email, empl.password)).token, {
            deniedTools: [],
            maxSteps: null,
            maxTokens: null,
            maxRunSeconds: null,
          })
        ).status,
      ).toBe(403);
      await put(admin, {
        deniedTools: [`mcp:${conn}/*`],
        maxSteps: 10,
        maxTokens: null,
        maxRunSeconds: 600,
      }).expect(200);
      try {
        const c = await claims(
          (
            await authorize({
              runId: slug('run'),
              userId: u.ref,
              agentId: a.id,
              version: 1,
            })
          ).body.token,
        );
        expect(keysOf(c)).toEqual([`${tool}@1`]);
        expect(c.limits).toEqual({
          maxSteps: 10,
          maxTokens: 1_000_000,
          timeout: '600s',
        });
      } finally {
        await put(admin, {
          deniedTools: [],
          maxSteps: null,
          maxTokens: null,
          maxRunSeconds: null,
        }).expect(200);
      }
    });
  });

  describe('7.3 выдача при старте', () => {
    it('разрешённый запуск, нет права, отключённый пользователь, остановленный агент, без учётки', async () => {
      const a = await agent();
      const u = await runner(a.id);
      expect(
        (
          await authorize({
            runId: slug('run'),
            userId: u.ref,
            agentId: a.id,
            version: 1,
          })
        ).status,
      ).toBe(200);
      const stranger = await createUser(t, { roles: [await role('employee')] });
      const no = await authorize({
        runId: slug('run'),
        userId: `user:${stranger.user.id}`,
        agentId: a.id,
        version: 1,
      });
      expect([no.status, no.body.code]).toEqual([403, 'forbidden']);
      const off = await runner(a.id);
      await ds()
        .getRepository(User)
        .update({ id: off.id }, { status: { id: StatusEnum.inactive } });
      const dis = await authorize({
        runId: slug('run'),
        userId: off.ref,
        agentId: a.id,
        version: 1,
      });
      expect([dis.status, dis.body.code]).toEqual([403, 'user_disabled']);
      const b = await agent();
      const ub = await runner(b.id);
      await ds()
        .getRepository(Agent)
        .update({ id: b.id }, { status: 'stopped' });
      const st = await authorize({
        runId: slug('run'),
        userId: ub.ref,
        agentId: b.id,
        version: 1,
      });
      expect([st.status, st.body.code]).toEqual([403, 'agent_stopped']);
      const anon = await request(t.url)
        .post('/internal/v1/runs')
        .send({ runId: 'x', userId: u.ref, agentId: a.id, version: 1 });
      expect(anon.status).toBe(401);
      const unpublished = await authorize({
        runId: slug('run'),
        userId: u.ref,
        agentId: a.id,
        version: 2,
      });
      expect(unpublished.status).toBe(404);
    });
  });

  describe('7.4 содержимое токена', () => {
    it('состав, без секретов, подмена и истечение, срок из настройки', async () => {
      const a = await agent();
      const u = await runner(a.id);
      const runId = slug('run');
      const r = await authorize(
        { runId, userId: u.ref, agentId: a.id, version: 1 },
        small,
      );
      const token = TokenResponse.parse(r.body).token;
      const c = await claims(token, small);
      expect(c).toMatchObject({
        aud: 'megabrain-run',
        sub: u.ref,
        tenant: process.env.CORTEX_TENANT,
        run_id: runId,
        agent: { id: a.id, version: 1 },
        pv: await t.app.get(PolicyVersionService).current(),
      });
      expect(c.exp - c.iat).toBe(120);
      const payload = Buffer.from(token.split('.')[1], 'base64url').toString();
      expect(payload).not.toContain('SECRETVALUE');
      expect(payload).not.toContain(SECRET_REF);
      expect(payload).not.toContain('megabrain/connections');
      const [h, , s] = token.split('.');
      const forged = `${h}.${Buffer.from(JSON.stringify({ ...c, sub: 'user:1' })).toString('base64url')}.${s}`;
      await expect(
        small.app.get(KeysService).verify('capability', forged),
      ).rejects.toThrow();
      const jwk = (await small.app.get(KeysService).jwks()).keys.find(
        (k) => k.kid === jwt.decode(token, { complete: true })?.header.kid,
      );
      const { createPublicKey } = await import('node:crypto');
      const key = createPublicKey({ key: jwk as never, format: 'jwk' });
      expect(() =>
        jwt.verify(token, key, {
          algorithms: ['ES256'],
          clockTimestamp: c.exp + 1,
        }),
      ).toThrow(/expired/);
    });
  });

  describe('7.5 продление', () => {
    it('права не изменились; право отозвано; версия сохраняется; пользователь отключён', async () => {
      const a = await agent();
      const u = await runner(a.id);
      const runId = slug('run');
      const first = TokenResponse.parse(
        (await authorize({ runId, userId: u.ref, agentId: a.id, version: 1 }))
          .body,
      );
      const c1 = await claims(first.token);
      const again = await post(t, `/runs/${runId}/renew`, {
        token: first.token,
      });
      expect(again.status).toBe(200);
      const c2 = await claims(again.body.token);
      expect(c2.tools).toEqual(c1.tools);
      expect(c2.jti).not.toBe(c1.jti);

      await a.svc.upload({ spec: a.spec() }, authorId, 'test');
      await a.svc.publish(a.id, 2, authorId);
      await t.app
        .get(AuthzService)
        .setRolePermissions(u.role.id, [
          `agent:run:${a.id}`,
          `tool:use:${tool}`,
          `connection:use:${conn}:stock.get`,
        ]);
      const c3 = await claims(
        (await post(t, `/runs/${runId}/renew`, { token: again.body.token }))
          .body.token,
      );
      expect(keysOf(c3)).not.toContain(`mcp:${conn}/po.create`);
      expect(c3.agent.version).toBe(1);
      expect(c3.pv).toBeGreaterThan(c1.pv);

      await ds()
        .getRepository(User)
        .update({ id: u.id }, { status: { id: StatusEnum.inactive } });
      const dis = await post(t, `/runs/${runId}/renew`, {
        token: again.body.token,
      });
      expect([dis.status, dis.body.code]).toEqual([403, 'user_disabled']);
    });

    it('чужой или поддельный токен не продлевается', async () => {
      const a = await agent();
      const u = await runner(a.id);
      const runId = slug('run');
      const { token } = (
        await authorize({ runId, userId: u.ref, agentId: a.id, version: 1 })
      ).body;
      expect(
        (await post(t, `/runs/${slug('other')}/renew`, { token })).status,
      ).toBe(401);
      expect(
        (await post(t, `/runs/${runId}/renew`, { token: token + 'x' })).status,
      ).toBe(401);
    });
  });

  describe('7.6, 7.6a большой набор прав', () => {
    it('хэш в токене совпадает с полным набором; ниже порога — перечень; другой хэш — устарел', async () => {
      const a = await agent();
      const u = await runner(a.id);
      const runId = slug('run');
      const { token } = (
        await authorize(
          { runId, userId: u.ref, agentId: a.id, version: 1 },
          small,
        )
      ).body;
      const c = await claims(token, small);
      expect(c.tools).toBeUndefined();
      const full = PermissionsResponse.parse(
        (
          await request(small.url)
            .get(
              `/internal/v1/runs/${runId}/permissions?hash=${encodeURIComponent(c.tools_hash as string)}`,
            )
            .set('Authorization', `Bearer ${rt}`)
        ).body,
      );
      expect(full.hash).toBe(c.tools_hash);
      expect(toolsHash(full.tools)).toBe(c.tools_hash);
      expect(full.tools.every((x) => x.risk && x.approval)).toBe(true);
      // Permissions recalculated: old hash returns the old set, unknown hash returns "stale".
      await t.app
        .get(AuthzService)
        .setRolePermissions(u.role.id, [
          `agent:run:${a.id}`,
          `tool:use:${tool}`,
        ]);
      await post(small, `/runs/${runId}/renew`, { token });
      const old = await request(small.url)
        .get(
          `/internal/v1/runs/${runId}/permissions?hash=${encodeURIComponent(c.tools_hash as string)}`,
        )
        .set('Authorization', `Bearer ${rt}`);
      expect(old.body.tools).toEqual(full.tools);
      const bad = await request(small.url)
        .get(
          `/internal/v1/runs/${runId}/permissions?hash=sha256:${'0'.repeat(64)}`,
        )
        .set('Authorization', `Bearer ${rt}`);
      expect([bad.status, bad.body.code]).toEqual([
        409,
        'permissions_outdated',
      ]);
      const below = await claims(
        (
          await authorize({
            runId: slug('run'),
            userId: u.ref,
            agentId: a.id,
            version: 1,
          })
        ).body.token,
      );
      expect(below.tools).toBeDefined();
      expect(below.tools_hash).toBeUndefined();
    });

    it('общие примеры токена из contracts', () => {
      expect(
        CapabilityTokenClaims.safeParse(EXAMPLE_CAPABILITY_CLAIMS_LIST).success,
      ).toBe(true);
      expect(EXAMPLE_CAPABILITY_CLAIMS_HASH.tools_hash).toBe(
        toolsHash(EXAMPLE_GRANTED_TOOLS),
      );
    });

    it('политика approval: write — always, read — never', async () => {
      const a = await agent();
      const u = await runner(a.id);
      const c = await claims(
        (
          await authorize({
            runId: slug('run'),
            userId: u.ref,
            agentId: a.id,
            version: 1,
          })
        ).body.token,
      );
      expect(c.tools).toEqual([
        { key: `${tool}@1`, approval: 'always', risk: 'external' },
        { key: `mcp:${conn}/po.create`, approval: 'always', risk: 'write' },
        { key: `mcp:${conn}/stock.get`, approval: 'never', risk: 'read' },
      ]);
    });
  });

  describe('7.6b новая версия идущего запуска', () => {
    it('переход на 2; недоступная версия — отказ, продление старой работает; неопубликованная — отказ', async () => {
      const a = await agent({
        tools: [{ ref: `mcp:${conn}`, allow: ['stock.get'] }],
      });
      const u = await runner(a.id, ['stock.get']);
      const runId = slug('run');
      const { token } = (
        await authorize({ runId, userId: u.ref, agentId: a.id, version: 1 })
      ).body;
      await a.svc.upload(
        {
          spec: a.spec({
            tools: [{ ref: `mcp:${conn}`, allow: ['stock.get'] }],
            limits: { maxSteps: 70, maxTokens: 1_000_000, timeout: '1h' },
          }),
        },
        authorId,
        'test',
      );
      await a.svc.publish(a.id, 2, authorId);
      const up = await post(t, `/runs/${runId}/upgrade`, { token, version: 2 });
      expect(up.status).toBe(200);
      const c = await claims(up.body.token);
      expect(c.agent.version).toBe(2);
      expect(c.limits.maxSteps).toBe(70);

      const both = [{ ref: `mcp:${conn}`, allow: ['stock.get', 'po.create'] }];
      await a.svc.upload({ spec: a.spec({ tools: both }) }, authorId, 'test'); // v3 requires po.create
      await a.svc.publish(a.id, 3, authorId);
      const denied = await post(t, `/runs/${runId}/upgrade`, {
        token: up.body.token,
        version: 3,
      });
      expect(denied.status).toBe(403);
      expect(denied.body.message).toContain('po.create');
      const renew = await post(t, `/runs/${runId}/renew`, {
        token: up.body.token,
      });
      expect((await claims(renew.body.token)).agent.version).toBe(2);

      await a.svc.upload({ spec: a.spec({ tools: both }) }, authorId, 'test'); // v4 is not published
      const unpub = await post(t, `/runs/${runId}/upgrade`, {
        token: up.body.token,
        version: 4,
      });
      expect([unpub.status, unpub.body.code]).toEqual([
        409,
        'version_not_published',
      ]);
    });
  });

  describe('run-version-rollback: откат идущего запуска', () => {
    it('Откат на версию 7 — токен действующей прежней версии; Прежняя версия, которая не действующая — отказ; та же версия — отказ', async () => {
      const a = await agent({
        tools: [{ ref: `mcp:${conn}`, allow: ['stock.get'] }],
      });
      const u = await runner(a.id, ['stock.get']);
      await a.svc.upload(
        {
          spec: a.spec({
            tools: [{ ref: `mcp:${conn}`, allow: ['stock.get'] }],
            limits: { maxSteps: 70, maxTokens: 1_000_000, timeout: '1h' },
          }),
        },
        authorId,
        'test',
      );
      await a.svc.publish(a.id, 2, authorId);
      const runId = slug('run');
      const { token } = (
        await authorize({ runId, userId: u.ref, agentId: a.id, version: 2 })
      ).body;

      // Active is 2: previous 1 is inactive, same 2 is rejected.
      const old = await post(t, `/runs/${runId}/upgrade`, {
        token,
        version: 1,
      });
      expect([old.status, old.body.code]).toEqual([400, 'invalid_request']);
      const same = await post(t, `/runs/${runId}/upgrade`, {
        token,
        version: 2,
      });
      expect([same.status, same.body.code]).toEqual([400, 'invalid_request']);

      // Rollback: version 1 is enabled — run on 2 receives version 1's permissions per its spec.
      await a.svc.publish(a.id, 1, authorId);
      const back = await post(t, `/runs/${runId}/upgrade`, {
        token,
        version: 1,
      });
      expect(back.status).toBe(200);
      const c = await claims(back.body.token);
      expect(c.agent.version).toBe(1);
      expect(c.limits.maxSteps).not.toBe(70);
      const renew = await post(t, `/runs/${runId}/renew`, {
        token: back.body.token,
      });
      expect((await claims(renew.body.token)).agent.version).toBe(1);
    });
  });

  it('7.6c 25 общих примеров сочетания политик', () => {
    expect(APPROVAL_COMBINATION_EXAMPLES).toHaveLength(25);
    for (const e of APPROVAL_COMBINATION_EXAMPLES)
      expect(combineApproval(e.spec, e.token)).toBe(e.expected);
  });

  it('7.7 после снятия роли версия политики в новом токене больше', async () => {
    const a = await agent();
    const u = await runner(a.id);
    const runId = slug('run');
    const { token } = (
      await authorize({ runId, userId: u.ref, agentId: a.id, version: 1 })
    ).body;
    const before = (await claims(token)).pv;
    const extra = await role('unit-head');
    const user = await ds()
      .getRepository(User)
      .findOneOrFail({ where: { id: u.id }, relations: { roles: true } });
    user.roles = [...user.roles, extra];
    await ds().getRepository(User).save(user);
    const res = await request(t.url)
      .patch(`/api/v1/users/${u.id}`)
      .auth(admin, { type: 'bearer' })
      .send({
        roles: user.roles
          .filter((r) => r.id !== extra.id)
          .map((r) => ({ id: r.id })),
      });
    expect(res.status).toBe(200);
    const after = await claims(
      (await post(t, `/runs/${runId}/renew`, { token })).body.token,
    );
    expect(after.pv).toBeGreaterThan(before);
  });
});
