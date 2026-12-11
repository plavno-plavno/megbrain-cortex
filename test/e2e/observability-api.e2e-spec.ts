import { createServer, type Server } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { ObservabilityConsumer } from '../../src/modules/observability/observability.consumer';
import { TemporalService } from '../../src/modules/temporal/temporal.service';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { RunPermissionSet } from '../../src/modules/runs/run.entity';
import {
  createUser,
  freePort,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('observability-api: админ-API наблюдаемости и Temporal', () => {
  let t: TestApp;
  let spaceServer: Server;
  let spacePort: number;
  let spaceMode: 'ok' | 'extra' | 'down' = 'ok';
  let adminToken: string;
  let officerToken: string;
  let authorToken: string;
  let employeeToken: string;
  let ownerUser: { id: number; email: string; password: string };

  const ds = () => t.app.get(DataSource);
  const consumer = () => t.app.get(ObservabilityConsumer);
  const temporal = () => t.app.get(TemporalService);

  beforeAll(async () => {
    spacePort = await freePort();
    spaceServer = createServer((req, res) => {
      if (spaceMode === 'down') {
        res.statusCode = 503;
        res.end('down');
        return;
      }
      res.setHeader('content-type', 'application/json');
      const m = /\/v1\/internal\/spaces\/([^/]+)\/([^/]+)\/summary/.exec(
        req.url ?? '',
      );
      const spaceId = decodeURIComponent(m?.[2] ?? 'personal:user:0');
      if (spaceMode === 'extra') {
        res.end(
          JSON.stringify({
            spaceId,
            usedBytes: 100,
            maxBytes: 1000,
            fileCount: 2,
            artifactCount: 1,
            activeGrantCount: 0,
            files: ['secret.docx'],
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          spaceId,
          usedBytes: 2048,
          maxBytes: 1_048_576,
          fileCount: 4,
          artifactCount: 2,
          activeGrantCount: 1,
        }),
      );
    });
    await new Promise<void>((resolve) =>
      spaceServer.listen(spacePort, '127.0.0.1', resolve),
    );

    t = await startApp({
      CORTEX_SPACE_URL: `http://127.0.0.1:${spacePort}`,
      CORTEX_SPACE_TOKEN: 'space-tech-token',
    });

    const role = (name: string) =>
      ds().getRepository(RoleEntity).findOneByOrFail({ name });

    const adm = await createUser(t, { roles: [await role('client-admin')] });
    const off = await createUser(t, {
      roles: [await role('security-officer')],
    });
    const aut = await createUser(t, { roles: [await role('agent-author')] });
    const emp = await createUser(t, { roles: [await role('employee')] });
    const own = await createUser(t, { roles: [await role('employee')] });
    ownerUser = {
      id: own.user.id,
      email: own.email,
      password: own.password,
    };

    adminToken = (await login(t, adm.email, adm.password)).token;
    officerToken = (await login(t, off.email, off.password)).token;
    authorToken = (await login(t, aut.email, aut.password)).token;
    employeeToken = (await login(t, emp.email, emp.password)).token;
  });

  afterAll(async () => {
    await t.close();
    spaceServer.closeAllConnections?.();
    await new Promise<void>((resolve) => spaceServer.close(() => resolve()));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    spaceMode = 'ok';
  });

  it('возвращает запуски, расход, watches и агрегатную сводку личного пространства с fallback unavailable', async () => {
    const runId = unique('run-u');
    const watchId = unique('watch-u');

    await consumer().ingestEvents([
      {
        schema: 1,
        id: `${runId}@r#1`,
        type: 'run.started',
        time: '2026-12-10T09:00:00.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'digest', version: 1 },
        runId,
        kind: 'harness',
        spaceId: `personal:user:${ownerUser.id}`,
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      },
      {
        schema: 1,
        id: `${runId}@r#2`,
        type: 'turn.completed',
        time: '2026-12-10T09:00:05.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'digest', version: 1 },
        runId,
        kind: 'harness',
        spaceId: `personal:user:${ownerUser.id}`,
        turn: 1,
        steps: 3,
        usage: { inputTokens: 200, outputTokens: 80, totalTokens: 280 },
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      },
      {
        schema: 1,
        id: `${runId}@r#3`,
        type: 'run.completed',
        time: '2026-12-10T09:00:08.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'digest', version: 1 },
        runId,
        status: 'completed',
        durationMs: 8000,
        usage: { inputTokens: 200, outputTokens: 80, totalTokens: 280 },
      },
      {
        schema: 1,
        id: `${watchId}@w#1`,
        type: 'watch.created',
        time: '2026-12-10T09:01:00.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'watch', version: 1 },
        watchId,
        expiresAt: '2026-12-15T09:01:00.000Z',
      },
    ]);

    const runsRes = await request(t.url)
      .get(
        `/api/v1/admin/users/${ownerUser.id}/runs?status=completed&agentId=digest&kind=harness`,
      )
      .auth(adminToken, bearer)
      .expect(200);
    expect(runsRes.body.total).toBe(1);
    expect(runsRes.body.data[0]).toMatchObject({
      runId,
      agentId: 'digest',
      kind: 'harness',
      status: 'completed',
      totalTokens: 280,
    });

    const usageRes = await request(t.url)
      .get(`/api/v1/admin/users/${ownerUser.id}/usage`)
      .auth(adminToken, bearer)
      .expect(200);
    expect(usageRes.body.summary).toMatchObject({
      runsCount: 1,
      turnsCount: 1,
      inputTokens: 200,
      outputTokens: 80,
      totalTokens: 280,
    });
    expect(usageRes.body.byModel[0]).toMatchObject({
      agentId: 'digest',
      modelId: 'deepseek-chat',
      totalTokens: 280,
    });

    const watchRes = await request(t.url)
      .get(`/api/v1/admin/users/${ownerUser.id}/watches`)
      .auth(adminToken, bearer)
      .expect(200);
    expect(
      watchRes.body.data.map((w: { watchId: string }) => w.watchId),
    ).toContain(watchId);

    const summaryOk = await request(t.url)
      .get(`/api/v1/admin/users/${ownerUser.id}/space-summary`)
      .auth(adminToken, bearer)
      .expect(200);
    expect(summaryOk.body).toEqual({
      status: 'ok',
      spaceId: `personal:user:${ownerUser.id}`,
      usedBytes: 2048,
      maxBytes: 1_048_576,
      fileCount: 4,
      artifactCount: 2,
      activeGrantCount: 1,
    });

    // Response with extra `files` field is rejected by strict schema -> unavailable.
    spaceMode = 'extra';
    const summaryRejected = await request(t.url)
      .get(`/api/v1/admin/users/${ownerUser.id}/space-summary`)
      .auth(adminToken, bearer)
      .expect(200);
    expect(summaryRejected.body).toEqual({ status: 'unavailable' });

    spaceMode = 'down';
    const summaryDown = await request(t.url)
      .get(`/api/v1/admin/users/${ownerUser.id}/space-summary`)
      .auth(adminToken, bearer)
      .expect(200);
    expect(summaryDown.body).toEqual({ status: 'unavailable' });
  });

  it('возвращает карточку запуска (хода), дочерние запуски, инструменты и журнал агента без содержимого диалогов', async () => {
    const parentRunId = unique('parent-run');
    const childRunId = unique('child-run');
    const agentId = unique('sales-ag');

    await ds()
      .getRepository(RunPermissionSet)
      .save({
        runId: parentRunId,
        hash: 'h1',
        tools: [{ name: 'web.fetch@1', riskClass: 'read', approval: 'never' }],
      });

    await consumer().ingestEvents([
      {
        schema: 1,
        id: `${parentRunId}@1#1`,
        type: 'run.started',
        time: '2026-12-10T10:00:00.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: agentId, version: 3 },
        runId: parentRunId,
        kind: 'harness',
      },
      {
        schema: 1,
        id: `${parentRunId}@1#2`,
        type: 'approval.requested',
        time: '2026-12-10T10:00:01.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: agentId, version: 3 },
        runId: parentRunId,
        requestId: 'req_1',
        tool: 'space.save_artifact',
        policy: 'always',
      },
      {
        schema: 1,
        id: `${parentRunId}@1#3`,
        type: 'approval.decided',
        time: '2026-12-10T10:00:02.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: agentId, version: 3 },
        runId: parentRunId,
        requestId: 'req_1',
        tool: 'space.save_artifact',
        decision: 'approved',
        decidedBy: 'user',
        decidedByUserId: `user:${ownerUser.id}`,
      },
      {
        schema: 1,
        id: `${parentRunId}@1#4`,
        type: 'tool.called',
        time: '2026-12-10T10:00:03.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: agentId, version: 3 },
        runId: parentRunId,
        toolCallId: 'tc_art',
        tool: 'space.save_artifact',
        outcome: 'ok',
        durationMs: 18,
        artifactPath: `artifacts/${agentId}/${parentRunId}/out.md`,
      },
      {
        schema: 1,
        id: `${childRunId}@2#1`,
        type: 'run.started',
        time: '2026-12-10T10:00:04.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'sub-worker', version: 1 },
        runId: childRunId,
        parentRunId,
        kind: 'farm',
      },
    ]);

    const detail = await request(t.url)
      .get(`/api/v1/admin/runs/${parentRunId}`)
      .auth(officerToken, bearer)
      .expect(200);
    expect(detail.body.run.runId).toBe(parentRunId);
    expect(detail.body.events.map((e: { type: string }) => e.type)).toEqual([
      'run.started',
      'approval.requested',
      'approval.decided',
      'tool.called',
    ]);
    expect(detail.body.events[3].artifactPath).toBe(
      `artifacts/${agentId}/${parentRunId}/out.md`,
    );
    expect(detail.body.children.map((c: { runId: string }) => c.runId)).toEqual(
      [childRunId],
    );
    expect(detail.body.grantedTools).toEqual([
      { name: 'web.fetch@1', riskClass: 'read', approval: 'never' },
    ]);

    // Strict Tier-1: no prompt, message, or tool argument keys.
    const serialized = JSON.stringify(detail.body);
    for (const key of [
      '"prompt"',
      '"messages"',
      '"args"',
      '"arguments"',
      '"output"',
    ]) {
      expect(serialized).not.toContain(key);
    }

    // Agent author can view agent logs and run details.
    const agentJournal = await request(t.url)
      .get(`/api/v1/admin/agents/${agentId}/runs`)
      .auth(authorToken, bearer)
      .expect(200);
    expect(agentJournal.body.total).toBe(1);
    expect(agentJournal.body.data[0].runId).toBe(parentRunId);

    await request(t.url)
      .get(`/api/v1/admin/runs/${parentRunId}`)
      .auth(employeeToken, bearer)
      .expect(403);
  });

  it('сверяет живые workflow с Temporal в GET /v1/admin/runs и выполняет аудируемую остановку', async () => {
    const liveRun = unique('live-run');
    const staleRun = unique('stale-run');

    await consumer().ingestEvents([
      {
        schema: 1,
        id: `${liveRun}@1#1`,
        type: 'run.started',
        time: '2026-12-10T11:00:00.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'watcher-ag', version: 1 },
        runId: liveRun,
      },
      {
        schema: 1,
        id: `${staleRun}@1#1`,
        type: 'run.started',
        time: '2026-12-10T11:00:00.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'watcher-ag', version: 1 },
        runId: staleRun,
      },
    ]);
    // Age updated_at for staleRun > 60s.
    await ds().query(
      `UPDATE "agent_run" SET "updated_at" = now() - interval '5 minutes' WHERE "run_id" = $1`,
      [staleRun],
    );

    jest.spyOn(temporal(), 'enabled', 'get').mockReturnValue(true);
    jest
      .spyOn(temporal(), 'listRunningWorkflows')
      .mockResolvedValue([
        { workflowId: liveRun, runId: 'tr-1', status: 'RUNNING' },
      ]);

    const listRes = await request(t.url)
      .get(`/api/v1/admin/runs?agentId=watcher-ag&status=running`)
      .auth(officerToken, bearer)
      .expect(200);
    expect(listRes.body.temporalStatus).toBe('ok');
    const byId = Object.fromEntries(
      listRes.body.data.map((r: { runId: string }) => [r.runId, r]),
    );
    expect(byId[liveRun]).toMatchObject({
      liveStatus: 'running',
      stale: false,
    });
    expect(byId[staleRun]).toMatchObject({
      liveStatus: 'not_running',
      stale: true,
    });

    // Temporal unavailability does not block responses.
    jest
      .spyOn(temporal(), 'listRunningWorkflows')
      .mockRejectedValueOnce(new Error('temporal down'));
    const degraded = await request(t.url)
      .get(`/api/v1/admin/runs?agentId=watcher-ag&status=running`)
      .auth(officerToken, bearer)
      .expect(200);
    expect(degraded.body.temporalStatus).toBe('unavailable');
    expect(degraded.body.data[0].liveStatus).toBe('unknown');

    // Cancellation without a reason is rejected before calling Temporal.
    const cancelSpy = jest
      .spyOn(temporal(), 'cancelRunWorkflow')
      .mockResolvedValue({
        signalled: true,
        alreadyClosed: false,
        fallbackCancelled: false,
      });
    await request(t.url)
      .post(`/api/v1/admin/runs/${liveRun}/cancel`)
      .auth(officerToken, bearer)
      .send({ reason: '   ' })
      .expect(422);
    expect(cancelSpy).not.toHaveBeenCalled();

    // Without admin:runs:stop -> 403.
    await request(t.url)
      .post(`/api/v1/admin/runs/${liveRun}/cancel`)
      .auth(authorToken, bearer)
      .send({ reason: 'stop attempt' })
      .expect(403);

    // Valid stop with a reason -> signal to Temporal + audit_record.
    const stopped = await request(t.url)
      .post(`/api/v1/admin/runs/${liveRun}/cancel`)
      .auth(officerToken, bearer)
      .send({ reason: 'зависший цикл инструментов' })
      .expect(200);
    expect(stopped.body).toMatchObject({
      runId: liveRun,
      status: 'cancelled',
      signalled: true,
    });
    expect(cancelSpy).toHaveBeenCalledWith(
      liveRun,
      'зависший цикл инструментов',
    );

    const auditRows: { action: string; reason: string; subjectId: string }[] =
      await ds().query(
        `SELECT "action", "reason", "subjectId" FROM "audit_record" WHERE "subjectId" = $1 ORDER BY "id" DESC LIMIT 1`,
        [liveRun],
      );
    expect(auditRows[0]).toEqual({
      action: 'run.cancelled',
      reason: 'зависший цикл инструментов',
      subjectId: liveRun,
    });
  });

  it('фильтрует сессии агента, возвращает телеметрию Tier 1, сверяет Temporal и не требует admin:users:read', async () => {
    const empRole = await ds()
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'employee' });
    const elena = await createUser(t, {
      roles: [empRole],
      email: `${unique('elena.petrova')}@acme.local`,
    });
    await ds().query(
      `UPDATE "user" SET "firstName" = $1, "lastName" = $2 WHERE "id" = $3`,
      ['Елена', 'Петрова', elena.user.id],
    );
    const bob = await createUser(t, {
      roles: [empRole],
      email: `${unique('bob.sidorov')}@acme.local`,
    });

    const agId = unique('telemetry-ag');
    const rElena1 = unique('t-el-1');
    const rElena2 = unique('t-el-2');
    const rBob1 = unique('t-bob-1');
    const rLive = unique('t-live');
    const rStale = unique('t-stale');

    await consumer().ingestEvents([
      {
        schema: 1,
        id: `${rElena1}@1#1`,
        type: 'run.started',
        time: '2026-12-01T10:00:00.000Z',
        tenant: 'acme',
        user: `user:${elena.user.id}`,
        agent: { id: agId, version: 1 },
        runId: rElena1,
        kind: 'harness',
        spaceId: 'space:alpha',
        model: { provider: 'openai', id: 'gpt-4o-mini' },
      },
      {
        schema: 1,
        id: `${rElena1}@1#2`,
        type: 'tool.called',
        time: '2026-12-01T10:00:01.000Z',
        tenant: 'acme',
        user: `user:${elena.user.id}`,
        agent: { id: agId, version: 1 },
        runId: rElena1,
        toolCallId: 'tc_1',
        tool: 'crm.lookup',
        outcome: 'ok',
        durationMs: 25,
      },
      {
        schema: 1,
        id: `${rElena1}@1#3`,
        type: 'turn.completed',
        time: '2026-12-01T10:00:02.000Z',
        tenant: 'acme',
        user: `user:${elena.user.id}`,
        agent: { id: agId, version: 1 },
        runId: rElena1,
        kind: 'harness',
        spaceId: 'space:alpha',
        turn: 1,
        steps: 2,
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        model: { provider: 'openai', id: 'gpt-4o-mini' },
      },
      {
        schema: 1,
        id: `${rElena1}@1#4`,
        type: 'run.completed',
        time: '2026-12-01T10:00:04.000Z',
        tenant: 'acme',
        user: `user:${elena.user.id}`,
        agent: { id: agId, version: 1 },
        runId: rElena1,
        status: 'completed',
        durationMs: 4000,
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      },
      {
        schema: 1,
        id: `${rElena2}@2#1`,
        type: 'run.started',
        time: '2026-12-08T12:00:00.000Z',
        tenant: 'acme',
        user: `user:${elena.user.id}`,
        agent: { id: agId, version: 2 },
        runId: rElena2,
        kind: 'space_thread',
        spaceId: 'space:beta',
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      },
      {
        schema: 1,
        id: `${rElena2}@2#2`,
        type: 'tool.called',
        time: '2026-12-08T12:00:01.000Z',
        tenant: 'acme',
        user: `user:${elena.user.id}`,
        agent: { id: agId, version: 2 },
        runId: rElena2,
        toolCallId: 'tc_2',
        tool: 'erp.write',
        outcome: 'denied',
        durationMs: 12,
      },
      {
        schema: 1,
        id: `${rElena2}@2#3`,
        type: 'run.completed',
        time: '2026-12-08T12:00:02.000Z',
        tenant: 'acme',
        user: `user:${elena.user.id}`,
        agent: { id: agId, version: 2 },
        runId: rElena2,
        status: 'failed',
        reason: 'tool_denied',
        durationMs: 2000,
        usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 },
      },
      {
        schema: 1,
        id: `${rBob1}@2#1`,
        type: 'run.started',
        time: '2026-12-09T14:00:00.000Z',
        tenant: 'acme',
        user: `user:${bob.user.id}`,
        agent: { id: agId, version: 2 },
        runId: rBob1,
        kind: 'harness',
        spaceId: 'space:alpha',
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      },
      {
        schema: 1,
        id: `${rBob1}@2#2`,
        type: 'run.completed',
        time: '2026-12-09T14:00:05.000Z',
        tenant: 'acme',
        user: `user:${bob.user.id}`,
        agent: { id: agId, version: 2 },
        runId: rBob1,
        status: 'completed',
        durationMs: 5000,
        usage: { inputTokens: 300, outputTokens: 100, totalTokens: 400 },
      },
      {
        schema: 1,
        id: `${rLive}@2#1`,
        type: 'run.started',
        time: '2026-12-10T15:00:00.000Z',
        tenant: 'acme',
        user: `user:${bob.user.id}`,
        agent: { id: agId, version: 2 },
        runId: rLive,
        kind: 'harness',
      },
      {
        schema: 1,
        id: `${rStale}@2#1`,
        type: 'run.started',
        time: '2026-12-10T15:01:00.000Z',
        tenant: 'acme',
        user: `user:${bob.user.id}`,
        agent: { id: agId, version: 2 },
        runId: rStale,
        kind: 'harness',
      },
    ]);
    await ds().query(
      `UPDATE "agent_run" SET "updated_at" = now() - interval '5 minutes' WHERE "run_id" = $1`,
      [rStale],
    );

    // 1) Agent author (without admin:users:read) receives telemetry and filters by name/email.
    const fullUsage = await request(t.url)
      .get(`/api/v1/admin/agents/${agId}/usage`)
      .auth(authorToken, bearer)
      .expect(200);
    expect(fullUsage.body.summary).toMatchObject({
      runsCount: 5,
      runningCount: 2,
      completedCount: 2,
      failedCount: 1,
      cancelledCount: 0,
      turnsCount: 1,
      toolCallsCount: 2,
      deniedCount: 1,
      totalTokens: 600,
    });
    expect(fullUsage.body.byModel.length).toBeGreaterThanOrEqual(2);
    expect(fullUsage.body.byUser[0]).toMatchObject({
      userRef: `user:${bob.user.id}`,
      runsCount: 3,
      totalTokens: 400,
    });
    expect(fullUsage.body.daily[0].day).toBe('2026-12-10');

    // Tier-1: no prompts, messages, or arguments.
    const usageJson = JSON.stringify(fullUsage.body);
    for (const key of ['"prompt"', '"messages"', '"args"', '"arguments"']) {
      expect(usageJson).not.toContain(key);
    }

    // 2) Filter by user (Cyrillic name) + date range is synchronized between /runs and /usage.
    const elenaRuns = await request(t.url)
      .get(
        `/api/v1/admin/agents/${agId}/runs?user=${encodeURIComponent('Петрова')}&from=2026-12-08&to=2026-12-09`,
      )
      .auth(authorToken, bearer)
      .expect(200);
    expect(elenaRuns.body.total).toBe(1);
    expect(elenaRuns.body.data[0].runId).toBe(rElena2);

    const elenaUsage = await request(t.url)
      .get(
        `/api/v1/admin/agents/${agId}/usage?user=${encodeURIComponent('Петрова')}&from=2026-12-08&to=2026-12-09`,
      )
      .auth(authorToken, bearer)
      .expect(200);
    expect(elenaUsage.body.summary).toMatchObject({
      runsCount: 1,
      failedCount: 1,
      toolCallsCount: 1,
      deniedCount: 1,
      totalTokens: 50,
    });

    // 3) Filters for version, kind, and spaceId.
    const filtered = await request(t.url)
      .get(
        `/api/v1/admin/agents/${agId}/runs?version=1&kind=harness&spaceId=${encodeURIComponent('space:alpha')}`,
      )
      .auth(officerToken, bearer)
      .expect(200);
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.data[0].runId).toBe(rElena1);

    // 4) Invalid date -> 400 invalid_date (in both /runs and /usage).
    await request(t.url)
      .get(`/api/v1/admin/agents/${agId}/runs?from=bad-date`)
      .auth(authorToken, bearer)
      .expect(400)
      .expect((res) => expect(res.body.code).toBe('invalid_date'));
    await request(t.url)
      .get(`/api/v1/admin/agents/${agId}/usage?to=bad-date`)
      .auth(authorToken, bearer)
      .expect(400)
      .expect((res) => expect(res.body.code).toBe('invalid_date'));

    // 5) Reconciling live workflows with Temporal in GET /v1/admin/agents/:id/runs (and fallback on failure).
    jest.spyOn(temporal(), 'enabled', 'get').mockReturnValue(true);
    jest
      .spyOn(temporal(), 'listRunningWorkflows')
      .mockResolvedValue([
        { workflowId: rLive, runId: 'tr-a', status: 'RUNNING' },
      ]);
    const liveCheck = await request(t.url)
      .get(`/api/v1/admin/agents/${agId}/runs?status=running`)
      .auth(officerToken, bearer)
      .expect(200);
    expect(liveCheck.body.temporalStatus).toBe('ok');
    const byRun = Object.fromEntries(
      liveCheck.body.data.map((r: { runId: string }) => [r.runId, r]),
    );
    expect(byRun[rLive]).toMatchObject({ liveStatus: 'running', stale: false });
    expect(byRun[rStale]).toMatchObject({
      liveStatus: 'not_running',
      stale: true,
    });

    jest
      .spyOn(temporal(), 'listRunningWorkflows')
      .mockRejectedValueOnce(new Error('temporal down'));
    const degraded = await request(t.url)
      .get(`/api/v1/admin/agents/${agId}/runs?status=running`)
      .auth(officerToken, bearer)
      .expect(200);
    expect(degraded.body.temporalStatus).toBe('unavailable');
    expect(degraded.body.data[0].liveStatus).toBe('unknown');

    // 6) Backward compatibility for GET /v1/admin/runs and restriction for employee.
    await request(t.url)
      .get(`/api/v1/admin/runs?agentId=${agId}`)
      .auth(adminToken, bearer)
      .expect(200);
    await request(t.url)
      .get(`/api/v1/admin/agents/${agId}/usage`)
      .auth(employeeToken, bearer)
      .expect(403);
  });

  it('generic-page-agent: телеметрия page-builder отдаётся в /v1/admin/agents/page-builder/runs и /usage', async () => {
    const runId = unique('pb-obs-api');
    await consumer().ingestEvents([
      {
        schema: 1,
        id: `${runId}@1#1`,
        type: 'run.started',
        time: '2026-12-11T12:00:00.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'page-builder', version: 1 },
        runId,
        kind: 'farm',
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      },
      {
        schema: 1,
        id: `${runId}@1#2`,
        type: 'run.completed',
        time: '2026-12-11T12:00:05.000Z',
        tenant: 'acme',
        user: `user:${ownerUser.id}`,
        agent: { id: 'page-builder', version: 1 },
        runId,
        status: 'completed',
        durationMs: 5000,
        usage: { inputTokens: 300, outputTokens: 200, totalTokens: 500 },
      },
    ]);

    const runsRes = await request(t.url)
      .get('/api/v1/admin/agents/page-builder/runs')
      .auth(adminToken, bearer)
      .expect(200);
    expect(
      runsRes.body.data.some((r: { runId: string }) => r.runId === runId),
    ).toBe(true);

    const usageRes = await request(t.url)
      .get('/api/v1/admin/agents/page-builder/usage')
      .auth(officerToken, bearer)
      .expect(200);
    expect(usageRes.body.summary.runsCount).toBeGreaterThanOrEqual(1);
    expect(usageRes.body.summary.totalTokens).toBeGreaterThanOrEqual(500);
  });
});
