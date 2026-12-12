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
import { KeysService } from '../../src/modules/keys/keys.service';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { RunGrant } from '../../src/modules/runs/run.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import {
  DOC_CREATE_TOOL_KEY,
  DOC_EDIT_TOOL_KEY,
  DOC_READ_TOOL_KEY,
  PLATFORM_DOC_TOOL_KEYS,
} from '../../src/modules/tools/platform-tools';
import { ToolsService } from '../../src/modules/tools/tools.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';

const bearer = { type: 'bearer' } as const;
const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 40);

describe('docx-editor: обобщённое автоподключение doc.*@1, независимость от page-builder и роли Space', () => {
  let t: TestApp;
  let rt: string;
  let officerJwt: string;
  let authorId: number;
  const webTool = `web.${slug('docx')}`.slice(0, 30);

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

  async function ensurePublishedAgent(
    id: string,
    tools: object[] = [{ ref: `registry:${webTool}@1` }],
    version?: number,
  ) {
    const svc = t.app.get(AgentsService);
    const up = await svc.upload(
      {
        spec: {
          id,
          version: version ?? 1,
          owner: {
            tenant: process.env.CORTEX_TENANT,
            createdBy: `user:${authorId}`,
          },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: `blob://${id}.md`,
          tools,
          limits: { maxSteps: 40, maxTokens: 500_000, timeout: '30m' },
        },
      },
      authorId,
      'test',
    );
    await svc.publish(id, up.version, authorId);
    return up.version;
  }

  beforeAll(async () => {
    t = await startApp();
    rt = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('docx-rt'), ['internal:runtime'])
    ).token;

    const tools = t.app.get(ToolsService);
    await tools.register(
      {
        release: unique('docx-rel'),
        tools: [{ name: webTool, version: 1, queue: 'web-fetch' }],
      },
      'test',
    );
    await tools.setRiskClass(webTool, 1, 'read', 'test');

    authorId = (await createUser(t, { roles: [await role('agent-author')] }))
      .user.id;
    const officer = await createUser(t, {
      roles: [await role('security-officer')],
    });
    officerJwt = (await login(t, officer.email, officer.password)).token;

    // Ensure personal `harness` agent exists and has a published version.
    const existingHarness = await ds()
      .getRepository(Agent)
      .findOneBy({ id: HARNESS_AGENT_ID });
    if (!existingHarness || existingHarness.currentVersion === null) {
      await ensurePublishedAgent(HARNESS_AGENT_ID, [
        { ref: `registry:${webTool}@1` },
      ]);
    }
  });

  afterAll(async () => {
    await ds()
      .getRepository(Agent)
      .update({ id: PAGE_BUILDER_AGENT_ID }, { status: 'active' });
    await t.close();
  });

  it('автоподключает doc.*@1 на harness, каталожном агенте и Space (owner/editor), сохраняет при остановке page-builder, исключает headless/page-builder/viewer, поддерживает renew/upgrade и дедупликацию', async () => {
    const agentId = slug('ag-docx');
    await ensurePublishedAgent(agentId, [{ ref: `registry:${webTool}@1` }]);
    const harness = await ds()
      .getRepository(Agent)
      .findOneByOrFail({ id: HARNESS_AGENT_ID });
    const pb = await ds()
      .getRepository(Agent)
      .findOneByOrFail({ id: PAGE_BUILDER_AGENT_ID });

    const runRole = await createRole(t);
    // Notice: NO `tool:use:doc.create`, `tool:use:doc.read`, `tool:use:doc.edit` grants!
    await t.app
      .get(AuthzService)
      .setRolePermissions(runRole.id, [
        `agent:run:${agentId}`,
        `agent:run:${HARNESS_AGENT_ID}`,
        `tool:use:${webTool}`,
      ]);
    const owner = await createUser(t, {
      roles: [await role('employee'), runRole],
    });
    const editor = await createUser(t, {
      roles: [await role('employee'), runRole],
    });
    const viewer = await createUser(t, {
      roles: [await role('employee'), runRole],
    });
    const outsider = await createUser(t, {
      roles: [await role('employee'), runRole],
    });

    // 1. Personal `harness` (no explicit clientFacing flag) -> auto-attaches doc.*@1 and page.create@1.
    const harnessRes = await postRun('/runs', {
      runId: slug('run-harness'),
      userId: `user:${owner.user.id}`,
      agentId: HARNESS_AGENT_ID,
      version: harness.currentVersion!,
    }).expect(200);
    const harnessClaims = await verify(
      TokenResponse.parse(harnessRes.body).token,
    );
    for (const key of [PAGE_CREATE_TOOL_KEY, ...PLATFORM_DOC_TOOL_KEYS]) {
      expect(harnessClaims.tools).toContainEqual({
        key,
        approval: 'never',
        risk: 'read',
      });
    }
    expect(harnessClaims.can_run_agents).toEqual([PAGE_BUILDER_AGENT_ID]);

    // 2. Client-facing catalog agent -> auto-attaches doc.*@1 and page.create@1, persists clientFacing=true.
    const clientRunId = slug('run-client');
    const clientRes = await postRun('/runs', {
      runId: clientRunId,
      userId: `user:${owner.user.id}`,
      agentId,
      version: 1,
      clientFacing: true,
    }).expect(200);
    const clientToken = TokenResponse.parse(clientRes.body).token;
    const clientClaims = await verify(clientToken);
    for (const key of [PAGE_CREATE_TOOL_KEY, ...PLATFORM_DOC_TOOL_KEYS]) {
      expect(clientClaims.tools).toContainEqual({
        key,
        approval: 'never',
        risk: 'read',
      });
    }
    const savedClientRun = await ds()
      .getRepository(RunGrant)
      .findOneByOrFail({ runId: clientRunId });
    expect(savedClientRun.clientFacing).toBe(true);

    // 3. Upgrade to v2 explicitly mentioning `registry:doc.create@1` in spec -> deduplicated & succeeds.
    await ensurePublishedAgent(
      agentId,
      [
        { ref: `registry:${webTool}@1` },
        { ref: `registry:${DOC_CREATE_TOOL_KEY}` },
      ],
      2,
    );
    const upgradedRes = await postRun(`/runs/${clientRunId}/upgrade`, {
      token: clientToken,
      version: 2,
    }).expect(200);
    const upgradedToken = TokenResponse.parse(upgradedRes.body).token;
    const upgradedClaims = await verify(upgradedToken);
    expect(upgradedClaims.agent.version).toBe(2);
    expect(
      upgradedClaims.tools?.filter((x) => x.key === DOC_CREATE_TOOL_KEY),
    ).toEqual([{ key: DOC_CREATE_TOOL_KEY, approval: 'never', risk: 'read' }]);
    expect(upgradedClaims.tools).toContainEqual({
      key: DOC_READ_TOOL_KEY,
      approval: 'never',
      risk: 'read',
    });
    expect(upgradedClaims.tools).toContainEqual({
      key: DOC_EDIT_TOOL_KEY,
      approval: 'never',
      risk: 'read',
    });

    // 4. Headless / watch / CI (`clientFacing=false` or regular catalog agent without flag) -> NO doc.*@1.
    for (const body of [
      {
        runId: slug('run-headless-flag'),
        userId: `user:${owner.user.id}`,
        agentId,
        version: 1,
        clientFacing: false,
      },
      {
        runId: slug('run-catalog-default'),
        userId: `user:${owner.user.id}`,
        agentId,
        version: 1,
      },
      {
        runId: slug('run-harness-headless'),
        userId: `user:${owner.user.id}`,
        agentId: HARNESS_AGENT_ID,
        version: harness.currentVersion!,
        clientFacing: false,
      },
    ]) {
      const res = await postRun('/runs', body).expect(200);
      const c = await verify(TokenResponse.parse(res.body).token);
      for (const key of [PAGE_CREATE_TOOL_KEY, ...PLATFORM_DOC_TOOL_KEYS]) {
        expect(c.tools?.some((x) => x.key === key)).toBe(false);
      }
      expect(c.can_run_agents).toBeUndefined();
    }

    // 5. System agent `page-builder` NEVER receives doc.*@1.
    const pbRes = await postRun('/runs', {
      runId: slug('run-pb'),
      userId: `user:${owner.user.id}`,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: pb.currentVersion!,
      parentRunId: clientRunId,
      dataSources: [],
    }).expect(200);
    const pbClaims = await verify(TokenResponse.parse(pbRes.body).token);
    expect(pbClaims.tools?.map((x) => x.key)).toEqual(
      [...PAGE_SYSTEM_TOOL_KEYS].sort(),
    );
    for (const key of PLATFORM_DOC_TOOL_KEYS) {
      expect(pbClaims.tools?.some((x) => x.key === key)).toBe(false);
    }

    // 6. Emergency stop of `page-builder`: removes ONLY page.create@1 and can_run_agents, keeps doc.*@1!
    await request(t.url)
      .post('/api/v1/agents/page-builder/stop')
      .auth(officerJwt, bearer)
      .send({ reason: 'docx independence check' })
      .expect(200);
    try {
      const renewedDuringStop = await postRun(`/runs/${clientRunId}/renew`, {
        token: upgradedToken,
      }).expect(200);
      const stoppedRenewClaims = await verify(
        TokenResponse.parse(renewedDuringStop.body).token,
      );
      expect(
        stoppedRenewClaims.tools?.some((x) => x.key === PAGE_CREATE_TOOL_KEY),
      ).toBe(false);
      expect(stoppedRenewClaims.can_run_agents).toBeUndefined();
      for (const key of PLATFORM_DOC_TOOL_KEYS) {
        expect(stoppedRenewClaims.tools).toContainEqual({
          key,
          approval: 'never',
          risk: 'read',
        });
      }

      const freshDuringStop = await postRun('/runs', {
        runId: slug('run-fresh-stopped'),
        userId: `user:${owner.user.id}`,
        agentId,
        version: 1,
        clientFacing: true,
      }).expect(200);
      const freshClaims = await verify(
        TokenResponse.parse(freshDuringStop.body).token,
      );
      expect(
        freshClaims.tools?.some((x) => x.key === PAGE_CREATE_TOOL_KEY),
      ).toBe(false);
      expect(freshClaims.can_run_agents).toBeUndefined();
      for (const key of PLATFORM_DOC_TOOL_KEYS) {
        expect(freshClaims.tools).toContainEqual({
          key,
          approval: 'never',
          risk: 'read',
        });
      }
    } finally {
      await request(t.url)
        .post('/api/v1/agents/page-builder/resume')
        .auth(officerJwt, bearer)
        .send({ reason: 'cleanup' })
        .expect(200);
    }

    // 7. Space threads: owner and editor get doc.*@1 + space_id/space_role; viewer & outsider get 403; archived Space gets 409.
    const ownerJwt = (await login(t, owner.email, owner.password)).token;
    const sp = await request(t.url)
      .post('/api/v1/spaces')
      .auth(ownerJwt, bearer)
      .send({ title: 'DOCX Space' })
      .expect(201);
    const spaceId = sp.body.id as string;
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/members`)
      .auth(ownerJwt, bearer)
      .send({ userId: editor.user.id, role: 'editor' })
      .expect(201);
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/members`)
      .auth(ownerJwt, bearer)
      .send({ userId: viewer.user.id, role: 'viewer' })
      .expect(201);
    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/agents/${agentId}`)
      .auth(ownerJwt, bearer)
      .expect(200);

    const ownerSpaceRes = await postRun('/runs', {
      runId: slug('run-sp-owner'),
      userId: `user:${owner.user.id}`,
      agentId,
      version: 1,
      spaceId,
      threadId: 'thr_docx_owner',
    }).expect(200);
    const ownerSpaceClaims = await verify(
      TokenResponse.parse(ownerSpaceRes.body).token,
    );
    expect(ownerSpaceClaims.space_id).toBe(`shared:${spaceId}`);
    expect(ownerSpaceClaims.space_role).toBe('owner');
    for (const key of PLATFORM_DOC_TOOL_KEYS) {
      expect(ownerSpaceClaims.tools).toContainEqual({
        key,
        approval: 'never',
        risk: 'read',
      });
    }

    const editorRunId = slug('run-sp-editor');
    const editorSpaceRes = await postRun('/runs', {
      runId: editorRunId,
      userId: `user:${editor.user.id}`,
      agentId,
      version: 1,
      spaceId,
      threadId: 'thr_docx_editor',
    }).expect(200);
    const editorSpaceToken = TokenResponse.parse(editorSpaceRes.body).token;
    const editorSpaceClaims = await verify(editorSpaceToken);
    expect(editorSpaceClaims.space_id).toBe(`shared:${spaceId}`);
    expect(editorSpaceClaims.space_role).toBe('editor');
    for (const key of PLATFORM_DOC_TOOL_KEYS) {
      expect(editorSpaceClaims.tools).toContainEqual({
        key,
        approval: 'never',
        risk: 'read',
      });
    }

    // Viewer & outsider -> 403 forbidden.
    const viewerRes = await postRun('/runs', {
      runId: slug('run-sp-viewer'),
      userId: `user:${viewer.user.id}`,
      agentId,
      version: 1,
      spaceId,
    });
    expect([viewerRes.status, viewerRes.body.code]).toEqual([403, 'forbidden']);

    const outsiderRes = await postRun('/runs', {
      runId: slug('run-sp-outsider'),
      userId: `user:${outsider.user.id}`,
      agentId,
      version: 1,
      spaceId,
    });
    expect([outsiderRes.status, outsiderRes.body.code]).toEqual([
      403,
      'forbidden',
    ]);

    // Demoting editor -> viewer rejects renew with 403 forbidden.
    await request(t.url)
      .patch(`/api/v1/spaces/${spaceId}/members/${editor.user.id}`)
      .auth(ownerJwt, bearer)
      .send({ role: 'viewer' })
      .expect(200);
    const demotedRenew = await postRun(`/runs/${editorRunId}/renew`, {
      token: editorSpaceToken,
    });
    expect([demotedRenew.status, demotedRenew.body.code]).toEqual([
      403,
      'forbidden',
    ]);

    // Archived Space -> 409 conflict.
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/archive`)
      .auth(ownerJwt, bearer)
      .send({ reason: 'archived for docx test' })
      .expect(200);
    const archivedRes = await postRun('/runs', {
      runId: slug('run-sp-archived'),
      userId: `user:${owner.user.id}`,
      agentId,
      version: 1,
      spaceId,
    });
    expect([archivedRes.status, archivedRes.body.code]).toEqual([
      409,
      'conflict',
    ]);
  });
});
