import request from 'supertest';
import { DataSource } from 'typeorm';
import { HARNESS_AGENT_ID } from '@megabrain/contracts';
import {
  CapabilityTokenClaims,
  PAGE_BUILDER_AGENT_ID,
  PAGE_CREATE_TOOL_KEY,
  PAGE_SYSTEM_TOOL_KEYS,
  TokenResponse,
} from '@megabrain/contracts/cortex';
import { Agent } from '../../src/modules/agents/agent.entity';
import { AgentsService } from '../../src/modules/agents/agents.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { KeysService } from '../../src/modules/keys/keys.service';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { RunGrant } from '../../src/modules/runs/run.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { ToolsService } from '../../src/modules/tools/tools.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';

const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 40);

describe('generic-page-agent: авторизация клиентских запусков и делегирование page-builder', () => {
  let t: TestApp;
  let mcp: TestMcpServer;
  let rt: string;
  let authorId: number;
  const webTool = `web.${slug('pb')}`.slice(0, 30);
  const fsTool = `fs.${slug('pb')}`.slice(0, 30);
  const erpConn = slug('erp').slice(0, 30);

  const ds = () => t.app.get(DataSource);
  const role = (name: string) =>
    ds().getRepository(RoleEntity).findOneByOrFail({ name });
  const postRun = (path: string, body: object) =>
    request(t.url)
      .post(`/internal/v1${path}`)
      .set('Authorization', `Bearer ${rt}`)
      .send(body);
  const verify = async (token: string) =>
    CapabilityTokenClaims.parse(
      await t.app.get(KeysService).verify('capability', token),
    );

  beforeAll(async () => {
    mcp = await startTestMcpServer([{ name: 'stock.get' }]);
    t = await startApp();
    rt = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('pb-rt'), ['internal:runtime'])
    ).token;

    const tools = t.app.get(ToolsService);
    await tools.register(
      {
        release: unique('pb-rel'),
        tools: [
          { name: webTool, version: 1, queue: 'web-fetch' },
          { name: fsTool, version: 1, queue: 'device' },
        ],
      },
      'test',
    );
    await tools.setRiskClass(webTool, 1, 'read', 'test');
    await tools.setRiskClass(fsTool, 1, 'read', 'test');

    const conns = t.app.get(ConnectionsService);
    await conns.create(
      {
        id: erpConn,
        url: mcp.url,
        transport: 'streamable-http',
        auth: { mode: 'none' },
      },
      'test',
    );
    await conns.refreshTools(erpConn, 'test');
    await conns.setRiskClass(erpConn, 'stock.get', 'read', 'test');

    const grants = await createRole(t);
    await t.app
      .get(AuthzService)
      .setRolePermissions(grants.id, [`connection:use:${erpConn}:stock.get`]);
    authorId = (
      await createUser(t, { roles: [await role('agent-author'), grants] })
    ).user.id;
  });

  afterAll(async () => {
    await ds()
      .getRepository(Agent)
      .update({ id: PAGE_BUILDER_AGENT_ID }, { status: 'active' });
    await t.close();
    await mcp.close();
  });

  async function publishAgent(id: string) {
    const svc = t.app.get(AgentsService);
    await svc.upload(
      {
        spec: {
          id,
          version: 1,
          owner: {
            tenant: process.env.CORTEX_TENANT,
            createdBy: `user:${authorId}`,
          },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: `blob://${id}.md`,
          tools: [
            { ref: `registry:${webTool}@1` },
            { ref: `registry:${fsTool}@1` },
            { ref: `mcp:${erpConn}`, allow: ['stock.get'] },
          ],
          limits: { maxSteps: 40, maxTokens: 500_000, timeout: '30m' },
        },
      },
      authorId,
      'test',
    );
    await svc.publish(id, 1, authorId);
  }

  it('автоподключает page.create@1 на клиентском агенте и Space, не подключает на headless/watch, делегирует page-builder с суженным токеном и renew', async () => {
    const agentId = slug('ag-pb');
    await publishAgent(agentId);

    const pbAgent = await ds()
      .getRepository(Agent)
      .findOneByOrFail({ id: PAGE_BUILDER_AGENT_ID });
    const pbVer = pbAgent.currentVersion!;

    const runRole = await createRole(t);
    await t.app
      .get(AuthzService)
      .setRolePermissions(runRole.id, [
        `agent:run:${agentId}`,
        `agent:run:${HARNESS_AGENT_ID}`,
        `tool:use:${webTool}`,
        `tool:use:${fsTool}`,
        `connection:use:${erpConn}:stock.get`,
      ]);
    const user = await createUser(t, {
      roles: [await role('employee'), runRole],
    });
    const otherUser = await createUser(t, { roles: [await role('employee')] });

    // 1. Client-facing catalog agent -> gets page.create@1 + can_run_agents=['page-builder'].
    const parentRunId = slug('run-client');
    const parentRes = await postRun('/runs', {
      runId: parentRunId,
      userId: `user:${user.user.id}`,
      agentId,
      version: 1,
      clientFacing: true,
    }).expect(200);
    const parentToken = TokenResponse.parse(parentRes.body).token;
    const parentClaims = await verify(parentToken);
    expect(parentClaims.tools).toContainEqual({
      key: PAGE_CREATE_TOOL_KEY,
      approval: 'never',
      risk: 'read',
    });
    expect(parentClaims.can_run_agents).toEqual([PAGE_BUILDER_AGENT_ID]);

    // 2. Non-client-facing (watch/CI/headless) -> NO page.create@1 and NO can_run_agents.
    const headlessRunId = slug('run-watch');
    const headlessRes = await postRun('/runs', {
      runId: headlessRunId,
      userId: `user:${user.user.id}`,
      agentId,
      version: 1,
      clientFacing: false,
    }).expect(200);
    const headlessClaims = await verify(
      TokenResponse.parse(headlessRes.body).token,
    );
    expect(
      headlessClaims.tools?.some((x) => x.key === PAGE_CREATE_TOOL_KEY),
    ).toBe(false);
    expect(headlessClaims.can_run_agents).toBeUndefined();

    // 3. Delegated page-builder child run -> narrowToParent bypass, EXACTLY 7 page.*@1 tools, space_access.
    const childRunId = slug('run-pb');
    const childRes = await postRun('/runs', {
      runId: childRunId,
      userId: `user:${user.user.id}`,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: pbVer,
      parentRunId,
      dataSources: ['docs/sales.csv'],
    }).expect(200);
    const childToken = TokenResponse.parse(childRes.body).token;
    const childClaims = await verify(childToken);
    expect(childClaims.tools).toEqual(
      [...PAGE_SYSTEM_TOOL_KEYS].sort().map((key) => ({
        key,
        approval: 'never',
        risk: 'read',
      })),
    );
    expect(childClaims.can_run_agents).toBeUndefined();
    expect(childClaims.limits).toEqual({
      maxSteps: 80,
      maxTokens: 8_000_000,
      timeout: '15m',
    });
    expect(childClaims.space_access).toEqual({
      read: ['docs/sales.csv'],
      writePrefix: `artifacts/${PAGE_BUILDER_AGENT_ID}/${childRunId}/`,
    });

    // 4. Invalid delegations: recursion, headless parent, foreign parent, bad dataSources, headless direct.
    await postRun('/runs', {
      runId: slug('run-rec'),
      userId: `user:${user.user.id}`,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: pbVer,
      parentRunId: childRunId,
    }).expect(403);

    await postRun('/runs', {
      runId: slug('run-no-create'),
      userId: `user:${user.user.id}`,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: pbVer,
      parentRunId: headlessRunId,
    }).expect(403);

    await postRun('/runs', {
      runId: slug('run-foreign'),
      userId: `user:${otherUser.user.id}`,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: pbVer,
      parentRunId,
    }).expect(404);

    for (const badPath of [
      '../secret.txt',
      '/docs/a.csv',
      '.derived/index.json',
    ]) {
      await postRun('/runs', {
        runId: slug('run-badpath'),
        userId: `user:${user.user.id}`,
        agentId: PAGE_BUILDER_AGENT_ID,
        version: pbVer,
        parentRunId,
        dataSources: [badPath],
      }).expect(400);
    }

    await postRun('/runs', {
      runId: slug('run-direct-headless'),
      userId: `user:${user.user.id}`,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: pbVer,
      clientFacing: false,
    }).expect(403);

    // 5. Space delegation: space_role = 'agent' without SpaceAgent, rejects mismatched spaceId.
    const userJwt = (await login(t, user.email, user.password)).token;
    const sp = await request(t.url)
      .post('/api/v1/spaces')
      .auth(userJwt, { type: 'bearer' })
      .send({ title: 'Page Builder Space' })
      .expect(201);
    const spaceId = sp.body.id as string;
    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/agents/${agentId}`)
      .auth(userJwt, { type: 'bearer' })
      .expect(200);

    // Manual attachment of page-builder to Space -> 409 system_agent_managed.
    const attachSys = await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/agents/${PAGE_BUILDER_AGENT_ID}`)
      .auth(userJwt, { type: 'bearer' });
    expect(attachSys.status).toBe(409);
    expect(attachSys.body.code).toBe('system_agent_managed');

    const spaceParentId = slug('run-sp-parent');
    await postRun('/runs', {
      runId: spaceParentId,
      userId: `user:${user.user.id}`,
      agentId,
      version: 1,
      spaceId,
    }).expect(200);

    await postRun('/runs', {
      runId: slug('run-sp-mismatch'),
      userId: `user:${user.user.id}`,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: pbVer,
      parentRunId: spaceParentId,
      spaceId: 'spc_wrong',
    }).expect(403);

    const spaceChildId = slug('run-sp-pb');
    const spaceChildRes = await postRun('/runs', {
      runId: spaceChildId,
      userId: `user:${user.user.id}`,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: pbVer,
      parentRunId: spaceParentId,
      spaceId,
      dataSources: [],
    }).expect(200);
    const spaceChildClaims = await verify(
      TokenResponse.parse(spaceChildRes.body).token,
    );
    expect(spaceChildClaims.space_id).toBe(`shared:${spaceId}`);
    expect(spaceChildClaims.space_role).toBe('agent');
    expect(spaceChildClaims.space_access).toEqual({
      read: [],
      writePrefix: `artifacts/${PAGE_BUILDER_AGENT_ID}/${spaceChildId}/`,
    });

    // 6. Renew preserves delegatedDataSources and clientFacing.
    const saved = await ds()
      .getRepository(RunGrant)
      .findOneByOrFail({ runId: childRunId });
    expect(saved.delegatedDataSources).toEqual(['docs/sales.csv']);
    const renewedChild = await postRun(`/runs/${childRunId}/renew`, {
      token: childToken,
    }).expect(200);
    const renewedChildClaims = await verify(
      TokenResponse.parse(renewedChild.body).token,
    );
    expect(renewedChildClaims.space_access).toEqual({
      read: ['docs/sales.csv'],
      writePrefix: `artifacts/${PAGE_BUILDER_AGENT_ID}/${childRunId}/`,
    });
  });
});
