import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  TokenResponse,
  type CapabilityTokenClaims,
} from '@megabrain/contracts/cortex';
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

describe('run-authorization-spaces: авторизация Space-запусков и пересчёт при renew', () => {
  let t: TestApp;
  let mcpErp: TestMcpServer;
  let mcpCrm: TestMcpServer;
  let rt: string;

  const ds = () => t.app.get(DataSource);
  const role = (name: string) =>
    ds().getRepository(RoleEntity).findOneByOrFail({ name });

  const webTool = `web.${slug('fetch')}`.slice(0, 30);
  const fsTool = `fs.${slug('read')}`.slice(0, 30);
  const erpConn = slug('erp').slice(0, 30);
  const crmConn = slug('crm').slice(0, 30);

  beforeAll(async () => {
    mcpErp = await startTestMcpServer([
      { name: 'orders.read' },
      { name: 'orders.delete' },
    ]);
    mcpCrm = await startTestMcpServer([{ name: 'crm.search' }]);
    t = await startApp();

    const tools = t.app.get(ToolsService);
    await tools.register(
      {
        release: unique('sp-runs'),
        tools: [
          { name: webTool, version: 1, queue: 'web-fetch' },
          { name: fsTool, version: 1, queue: 'device' },
        ],
      },
      'test',
    );
    await tools.setRiskClass(webTool, 1, 'external', 'test');
    await tools.setRiskClass(fsTool, 1, 'read', 'test');

    const conns = t.app.get(ConnectionsService);
    await conns.create(
      {
        id: erpConn,
        url: mcpErp.url,
        transport: 'streamable-http',
        auth: { mode: 'none' },
      },
      'test',
    );
    await conns.refreshTools(erpConn, 'test');
    await conns.setRiskClass(erpConn, 'orders.read', 'read', 'test');
    await conns.setRiskClass(erpConn, 'orders.delete', 'write', 'test');

    await conns.create(
      {
        id: crmConn,
        url: mcpCrm.url,
        transport: 'streamable-http',
        auth: { mode: 'none' },
      },
      'test',
    );
    await conns.refreshTools(crmConn, 'test');
    await conns.setRiskClass(crmConn, 'crm.search', 'read', 'test');

    rt = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('sp-run-rt'), ['internal:runtime'])
    ).token;
  });

  afterAll(async () => {
    await t.close();
    await mcpErp.close();
    await mcpCrm.close();
  });

  it('авторизует owner/editor в Space, фильтрует fs.*/allowedTools, отклоняет viewer/постороннего/архив и перепроверяет при renew', async () => {
    const authz = t.app.get(AuthzService);
    const authorRole = await role('agent-author');
    const authorGrant = await createRole(t);
    await authz.setRolePermissions(authorGrant.id, [
      `tool:use:${webTool}`,
      `tool:use:${fsTool}`,
      `connection:use:${erpConn}:orders.read`,
      `connection:use:${erpConn}:orders.delete`,
      `connection:use:${crmConn}:crm.search`,
    ]);
    const author = await createUser(t, { roles: [authorRole, authorGrant] });

    const agentId = slug('sp-ag');
    const agents = t.app.get(AgentsService);
    await agents.upload(
      {
        spec: {
          id: agentId,
          version: 1,
          owner: { tenant: 'acme', createdBy: `user:${author.user.id}` },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: `blob://${agentId}.md`,
          tools: [
            { ref: `registry:${webTool}@1` },
            { ref: `registry:${fsTool}@1` },
            { ref: `mcp:${erpConn}`, allow: ['orders.read', 'orders.delete'] },
            { ref: `mcp:${crmConn}`, allow: ['crm.search'] },
          ],
          limits: { maxSteps: 20, maxTokens: 50_000, timeout: '10m' },
        },
      },
      author.user.id,
      'test',
    );
    await agents.publish(agentId, 1, author.user.id);

    const empRole = await role('employee');
    const runnerRole = await createRole(t);
    await authz.setRolePermissions(runnerRole.id, [
      `agent:run:${agentId}`,
      `tool:use:${webTool}`,
      `tool:use:${fsTool}`,
      `connection:use:${erpConn}:orders.read`,
      `connection:use:${erpConn}:orders.delete`,
      `connection:use:${crmConn}:crm.search`,
    ]);

    const owner = await createUser(t, { roles: [empRole, runnerRole] });
    const editor = await createUser(t, { roles: [empRole, runnerRole] });
    const viewer = await createUser(t, { roles: [empRole, runnerRole] });
    const outsider = await createUser(t, { roles: [empRole, runnerRole] });

    const ownerJwt = (await login(t, owner.email, owner.password)).token;
    const sp = await request(t.url)
      .post('/api/v1/spaces')
      .auth(ownerJwt, { type: 'bearer' })
      .send({ title: 'Run Auth Space' })
      .expect(201);
    const spaceId = sp.body.id as string;

    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/members`)
      .auth(ownerJwt, { type: 'bearer' })
      .send({ userId: editor.user.id, role: 'editor' })
      .expect(201);
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/members`)
      .auth(ownerJwt, { type: 'bearer' })
      .send({ userId: viewer.user.id, role: 'viewer' })
      .expect(201);
    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/agents/${agentId}`)
      .auth(ownerJwt, { type: 'bearer' })
      .expect(200);
    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/connections/${erpConn}`)
      .auth(ownerJwt, { type: 'bearer' })
      .send({ allowedTools: ['orders.read'] })
      .expect(200);

    const postRun = (path: string, body: object) =>
      request(t.url)
        .post(`/internal/v1${path}`)
        .set('Authorization', `Bearer ${rt}`)
        .send(body);
    const verifyClaims = (token: string) =>
      t.app
        .get(KeysService)
        .verify<
          CapabilityTokenClaims & { space_id?: string; space_role?: string }
        >('capability', token);

    // 1. Regular personal run without spaceId (regression): fs.* and both MCP connections are preserved.
    const personalRes = await postRun('/runs', {
      runId: slug('run-pers'),
      userId: `user:${editor.user.id}`,
      agentId,
      version: 1,
    }).expect(200);
    const personalClaims = await verifyClaims(
      TokenResponse.parse(personalRes.body).token,
    );
    expect(personalClaims.space_id).toBeUndefined();
    expect(personalClaims.space_role).toBeUndefined();
    expect((personalClaims.tools ?? []).map((x) => x.key)).toEqual(
      [
        `${fsTool}@1`,
        `${webTool}@1`,
        `mcp:${crmConn}/crm.search`,
        `mcp:${erpConn}/orders.delete`,
        `mcp:${erpConn}/orders.read`,
      ].sort(),
    );

    // 2. Space run by editor: preserves spaceId/threadId, strips fs.* and unattached/disallowed MCP.
    const editorRunId = slug('run-ed');
    const editorRes = await postRun('/runs', {
      runId: editorRunId,
      userId: `user:${editor.user.id}`,
      agentId,
      version: 1,
      spaceId,
      threadId: 'thr_auth_01',
    }).expect(200);
    const editorToken = TokenResponse.parse(editorRes.body).token;
    const editorClaims = await verifyClaims(editorToken);
    expect(editorClaims.space_id).toBe(`shared:${spaceId}`);
    expect(editorClaims.space_role).toBe('editor');
    expect((editorClaims.tools ?? []).map((x) => x.key)).toEqual(
      [
        `${webTool}@1`,
        'doc.create@1',
        'doc.edit@1',
        'doc.read@1',
        `mcp:${erpConn}/orders.read`,
        'page.create@1',
      ].sort(),
    );
    expect(editorClaims.can_run_agents).toEqual(['page-builder']);

    const savedGrant = await ds()
      .getRepository(RunGrant)
      .findOneByOrFail({ runId: editorRunId });
    expect(savedGrant.spaceId).toBe(spaceId);
    expect(savedGrant.threadId).toBe('thr_auth_01');

    // 3. Space run by owner: space_role = owner.
    const ownerRes = await postRun('/runs', {
      runId: slug('run-own'),
      userId: `user:${owner.user.id}`,
      agentId,
      version: 1,
      spaceId,
      threadId: 'thr_auth_02',
    }).expect(200);
    const ownerClaims = await verifyClaims(
      TokenResponse.parse(ownerRes.body).token,
    );
    expect(ownerClaims.space_id).toBe(`shared:${spaceId}`);
    expect(ownerClaims.space_role).toBe('owner');

    // 4. viewer and outsider get 403.
    await postRun('/runs', {
      runId: slug('run-vw'),
      userId: `user:${viewer.user.id}`,
      agentId,
      version: 1,
      spaceId,
    }).expect(403);
    await postRun('/runs', {
      runId: slug('run-out'),
      userId: `user:${outsider.user.id}`,
      agentId,
      version: 1,
      spaceId,
    }).expect(403);

    // 5. Agent not in SpaceAgent -> 403.
    const otherAgent = slug('ag-other');
    await agents.upload(
      {
        spec: {
          id: otherAgent,
          version: 1,
          owner: { tenant: 'acme', createdBy: `user:${author.user.id}` },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: `blob://${otherAgent}.md`,
          tools: [],
          limits: { maxSteps: 10, maxTokens: 1000, timeout: '1m' },
        },
      },
      author.user.id,
      'test',
    );
    await agents.publish(otherAgent, 1, author.user.id);
    await authz.setRolePermissions(runnerRole.id, [
      `agent:run:${agentId}`,
      `agent:run:${otherAgent}`,
      `tool:use:${webTool}`,
      `tool:use:${fsTool}`,
      `connection:use:${erpConn}:orders.read`,
      `connection:use:${erpConn}:orders.delete`,
      `connection:use:${crmConn}:crm.search`,
    ]);
    await postRun('/runs', {
      runId: slug('run-noag'),
      userId: `user:${owner.user.id}`,
      agentId: otherAgent,
      version: 1,
      spaceId,
    }).expect(403);

    // 6. Expanding allowedTools on SpaceConnection updates permissions on renew.
    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/connections/${erpConn}`)
      .auth(ownerJwt, { type: 'bearer' })
      .send({ allowedTools: null })
      .expect(200);
    const renewed1 = await postRun(`/runs/${editorRunId}/renew`, {
      token: editorToken,
    }).expect(200);
    const renewed1Token = TokenResponse.parse(renewed1.body).token;
    const renewed1Claims = await verifyClaims(renewed1Token);
    expect((renewed1Claims.tools ?? []).map((x) => x.key)).toEqual(
      [
        `${webTool}@1`,
        'doc.create@1',
        'doc.edit@1',
        'doc.read@1',
        `mcp:${erpConn}/orders.delete`,
        `mcp:${erpConn}/orders.read`,
        'page.create@1',
      ].sort(),
    );
    expect(renewed1Claims.can_run_agents).toEqual(['page-builder']);

    // 7. Demoting editor -> viewer, removing the agent, or archiving breaks renew.
    await request(t.url)
      .patch(`/api/v1/spaces/${spaceId}/members/${editor.user.id}`)
      .auth(ownerJwt, { type: 'bearer' })
      .send({ role: 'viewer' })
      .expect(200);
    await postRun(`/runs/${editorRunId}/renew`, {
      token: renewed1Token,
    }).expect(403);

    await request(t.url)
      .patch(`/api/v1/spaces/${spaceId}/members/${editor.user.id}`)
      .auth(ownerJwt, { type: 'bearer' })
      .send({ role: 'editor' })
      .expect(200);
    await request(t.url)
      .delete(`/api/v1/spaces/${spaceId}/agents/${agentId}`)
      .auth(ownerJwt, { type: 'bearer' })
      .expect(200);
    await postRun(`/runs/${editorRunId}/renew`, {
      token: renewed1Token,
    }).expect(403);

    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/agents/${agentId}`)
      .auth(ownerJwt, { type: 'bearer' })
      .expect(200);
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/archive`)
      .auth(ownerJwt, { type: 'bearer' })
      .send({ reason: 'done' })
      .expect(200);
    await postRun(`/runs/${editorRunId}/renew`, {
      token: renewed1Token,
    }).expect(409);

    // 8. New run in an archived Space -> 409 conflict.
    await postRun('/runs', {
      runId: slug('run-arch'),
      userId: `user:${owner.user.id}`,
      agentId,
      version: 1,
      spaceId,
    }).expect(409);
  });
});
