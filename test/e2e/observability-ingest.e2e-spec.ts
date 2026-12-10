import { DataSource } from 'typeorm';
import { Department } from '../../src/modules/departments/entities/department.entity';
import { ObservabilityConsumer } from '../../src/modules/observability/observability.consumer';
import { AgentRun } from '../../src/modules/observability/entities/agent-run.entity';
import { AgentRunEvent } from '../../src/modules/observability/entities/agent-run-event.entity';
import { AgentWatch } from '../../src/modules/observability/entities/agent-watch.entity';
import { UsageDaily } from '../../src/modules/observability/entities/usage-daily.entity';
import { RunGrant } from '../../src/modules/runs/run.entity';
import { createUser, startApp, TestApp, unique } from '../utils/app';

describe('observability-ingest: транзакционная проекция mb.agent.events', () => {
  let t: TestApp;
  const ds = () => t.app.get(DataSource);
  const consumer = () => t.app.get(ObservabilityConsumer);

  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  it('обогащает department_id и run_grant при run.started, обновляет usage_daily и идемпотентен по event_id', async () => {
    const dep = await ds()
      .getRepository(Department)
      .save({ name: unique('dep') });
    const { user } = await createUser(t);
    await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE "id" = $2`, [
      dep.id,
      user.id,
    ]);

    const parentRunId = unique('parent');
    const runId = unique('run');
    await ds().getRepository(RunGrant).save({
      runId,
      userId: user.id,
      agentId: 'sales-report',
      version: 2,
      parentRunId,
    });

    const events = [
      {
        schema: 1,
        id: `${runId}@r1#1`,
        type: 'run.started',
        time: '2026-12-10T10:00:00.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'sales-report', version: 2 },
        runId,
        kind: 'farm',
        spaceId: 'team:sales',
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      },
      {
        schema: 1,
        id: `${runId}@r1#2`,
        type: 'tool.called',
        time: '2026-12-10T10:00:02.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'sales-report', version: 2 },
        runId,
        toolCallId: 'tc_1',
        tool: 'web.fetch@1',
        outcome: 'ok',
        durationMs: 42,
      },
      {
        schema: 1,
        id: `${runId}@r1#3`,
        type: 'tool.called',
        time: '2026-12-10T10:00:03.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'sales-report', version: 2 },
        runId,
        toolCallId: 'tc_2',
        tool: 'mcp:erp/po.create',
        outcome: 'denied',
        durationMs: 3,
        errorCode: 'policy_denied',
      },
      {
        schema: 1,
        id: `${runId}@r1#4`,
        type: 'turn.completed',
        time: '2026-12-10T10:00:05.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'sales-report', version: 2 },
        runId,
        kind: 'farm',
        spaceId: 'team:sales',
        turn: 1,
        steps: 2,
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      },
      {
        schema: 1,
        id: `${runId}@r1#5`,
        type: 'run.completed',
        time: '2026-12-10T10:00:06.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'sales-report', version: 2 },
        runId,
        status: 'completed',
        durationMs: 6000,
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      },
    ];

    const first = await consumer().ingestEvents(events);
    expect(first).toEqual({ processed: 5, duplicates: 0, rejected: 0 });

    const run = await ds().getRepository(AgentRun).findOneByOrFail({ runId });
    expect(run.departmentId).toBe(dep.id);
    expect(run.parentRunId).toBe(parentRunId);
    expect(run.status).toBe('completed');
    expect(run.kind).toBe('farm');
    expect(run.spaceId).toBe('team:sales');
    expect(Number(run.inputTokens)).toBe(100);
    expect(Number(run.outputTokens)).toBe(50);
    expect(Number(run.totalTokens)).toBe(150);

    const savedEvents = await ds()
      .getRepository(AgentRunEvent)
      .find({ where: { runId }, order: { seq: 'ASC' } });
    expect(savedEvents.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);

    const daily = await ds()
      .getRepository(UsageDaily)
      .findOneByOrFail({
        day: '2026-12-10',
        tenant: 'acme',
        userRef: `user:${user.id}`,
        agentId: 'sales-report',
        modelId: 'deepseek-chat',
        spaceId: 'team:sales',
      });
    expect(daily.runsCount).toBe(1);
    expect(daily.turnsCount).toBe(1);
    expect(daily.toolCallsCount).toBe(2);
    expect(daily.deniedCount).toBe(1);
    expect(Number(daily.totalTokens)).toBe(150);

    // Повторная доставка всех событий не меняет счётчики.
    const second = await consumer().ingestEvents(events);
    expect(second).toEqual({ processed: 0, duplicates: 5, rejected: 0 });

    const runAfter = await ds()
      .getRepository(AgentRun)
      .findOneByOrFail({ runId });
    expect(Number(runAfter.totalTokens)).toBe(150);

    const dailyAfter = await ds()
      .getRepository(UsageDaily)
      .findOneByOrFail({
        day: '2026-12-10',
        tenant: 'acme',
        userRef: `user:${user.id}`,
        agentId: 'sales-report',
        modelId: 'deepseek-chat',
        spaceId: 'team:sales',
      });
    expect(dailyAfter.runsCount).toBe(1);
    expect(dailyAfter.toolCallsCount).toBe(2);
    expect(Number(dailyAfter.totalTokens)).toBe(150);
  });

  it('принимает legacy v1 события без опциональных полей, переупорядоченные события и watch lifecycle', async () => {
    const { user } = await createUser(t);
    const runId = unique('legacy');
    const watchId = unique('watch');

    const res = await consumer().ingestEvents([
      // Переупорядочено: turn.completed без kind/model/spaceId приходит до run.started.
      {
        schema: 1,
        id: `${runId}@1#2`,
        type: 'turn.completed',
        time: '2026-12-10T11:00:02.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'legacy-agent', version: 1 },
        runId,
        turn: 1,
        steps: 1,
        usage: { inputTokens: 30, outputTokens: 10, totalTokens: 40 },
      },
      {
        schema: 1,
        id: `${runId}@1#1`,
        type: 'run.started',
        time: '2026-12-10T11:00:00.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'legacy-agent', version: 1 },
        runId,
      },
      // Событие с запрещёнными Tier-1 полями отбрасывается.
      {
        schema: 1,
        id: `${runId}@1#99`,
        type: 'tool.called',
        time: '2026-12-10T11:00:03.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'legacy-agent', version: 1 },
        runId,
        toolCallId: 'tc_bad',
        tool: 'web.fetch@1',
        outcome: 'ok',
        durationMs: 1,
        prompt: 'must be dropped',
      },
      // Watch события.
      {
        schema: 1,
        id: `${watchId}@w1#1`,
        type: 'watch.created',
        time: '2026-12-10T11:00:00.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'watch', version: 1 },
        watchId,
        expiresAt: '2026-12-11T11:00:00.000Z',
      },
      {
        schema: 1,
        id: `${watchId}@w1#2`,
        type: 'watch.fired',
        time: '2026-12-10T11:05:00.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'watch', version: 1 },
        watchId,
        check: 3,
      },
      {
        schema: 1,
        id: `${watchId}@w1#3`,
        type: 'watch.completed',
        time: '2026-12-10T11:05:01.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'watch', version: 1 },
        watchId,
        reason: 'fired',
        checks: 3,
      },
    ]);

    expect(res).toEqual({ processed: 5, duplicates: 0, rejected: 1 });

    const run = await ds().getRepository(AgentRun).findOneByOrFail({ runId });
    expect(run.kind).toBeNull();
    expect(run.modelId).toBeNull();
    expect(run.spaceId).toBeNull();
    expect(run.errorCode).toBeNull();
    expect(Number(run.totalTokens)).toBe(40);

    // Повторная доставка того же turn.completed без modelId/spaceId бьёт в тот же normalized '' ключ usage_daily.
    const dupRes = await consumer().ingestEvents([
      {
        schema: 1,
        id: `${runId}@1#2`,
        type: 'turn.completed',
        time: '2026-12-10T11:00:02.000Z',
        tenant: 'acme',
        user: `user:${user.id}`,
        agent: { id: 'legacy-agent', version: 1 },
        runId,
        turn: 1,
        steps: 1,
        usage: { inputTokens: 30, outputTokens: 10, totalTokens: 40 },
      },
    ]);
    expect(dupRes).toEqual({ processed: 0, duplicates: 1, rejected: 0 });

    const watch = await ds()
      .getRepository(AgentWatch)
      .findOneByOrFail({ watchId });
    expect(watch.status).toBe('fired');
    expect(watch.checks).toBe(3);
  });
});
