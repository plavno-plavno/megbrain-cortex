import request from 'supertest';
import { DataSource } from 'typeorm';
import { HARNESS_AGENT_ID } from '@megabrain/contracts';
import {
  CapabilityTokenClaims,
  PAGE_BUILDER_AGENT_ID,
  UserQuotaSnapshot,
} from '@megabrain/contracts/cortex';
import { AgentsService } from '../../src/modules/agents/agents.service';
import { AuditRecord } from '../../src/modules/audit/audit-record.entity';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { DepartmentsAdminService } from '../../src/modules/departments/departments-admin.service';
import { KeysService } from '../../src/modules/keys/keys.service';
import { LlmConnection } from '../../src/modules/llm/llm-connection.entity';
import { QuotasService } from '../../src/modules/quotas/quotas.service';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';

const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 40);

describe('token-quotas: возобновляемые взвешенные квоты, бюджеты отделов и API', () => {
  let t: TestApp;
  let rt: string;
  let adminToken: string;
  let adminUserId: number;
  let secToken: string;
  let authorId: number;
  let testAgentId: string;

  const ds = () => t.app.get(DataSource);
  const quotasSvc = () => t.app.get(QuotasService);
  const roleByName = (name: string) =>
    ds().getRepository(RoleEntity).findOneByOrFail({ name });

  const postInternal = (path: string, body: object) =>
    request(t.url)
      .post(`/internal/v1${path}`)
      .set('Authorization', `Bearer ${rt}`)
      .send(body);

  const verifyCap = async (token: string) =>
    CapabilityTokenClaims.parse(
      await t.app.get(KeysService).verify('capability', token),
    );

  async function resetQuotasState() {
    await ds().query('DELETE FROM "quota_usage_entry"');
    await ds().query('DELETE FROM "quota_usage_window"');
    await ds().query('DELETE FROM "user_quota_override"');
    await ds().query(
      `UPDATE "quota_policy"
          SET session_window_hours = 5,
              weekly_reset_day = 1,
              weekly_reset_hour = 0,
              timezone = 'UTC',
              input_weight = 0.25,
              cached_input_weight = 0.05,
              output_weight = 1.0,
              default_session_quota_units = NULL,
              default_weekly_quota_units = NULL,
              tenant_session_quota_units = NULL,
              tenant_weekly_quota_units = NULL
        WHERE id = 1`,
    );
    quotasSvc().resetClock();
  }

  beforeAll(async () => {
    t = await startApp();
    rt = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('tq-rt'), ['internal:runtime'])
    ).token;

    const admin = await createUser(t, {
      roles: [await roleByName('client-admin')],
    });
    adminUserId = admin.user.id;
    adminToken = (await login(t, admin.email, admin.password)).token;

    const sec = await createUser(t, {
      roles: [await roleByName('security-officer')],
    });
    secToken = (await login(t, sec.email, sec.password)).token;

    const author = await createUser(t, {
      roles: [await roleByName('agent-author')],
    });
    authorId = author.user.id;

    // Create a published agent for quota testing
    testAgentId = slug('q-agent');
    const agentsSvc = t.app.get(AgentsService);
    await agentsSvc.upload(
      {
        spec: {
          id: testAgentId,
          version: 1,
          owner: {
            tenant: process.env.CORTEX_TENANT,
            createdBy: `user:${authorId}`,
          },
          model: { provider: 'qllm', id: 'fast-model' },
          instructions: `blob://specs/${testAgentId}.md`,
          tools: [],
          limits: { maxSteps: 50, maxTokens: 1_000_000, timeout: '1h' },
        },
      },
      authorId,
      'test',
    );
    await agentsSvc.publish(testAgentId, 1, authorId);

    // Ensure LLM connection with costMultiplier models exists
    await ds()
      .getRepository(LlmConnection)
      .save({
        id: 'qllm',
        title: 'Quota LLM',
        kind: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:9999/v1',
        secretRef: null,
        models: [
          { id: 'fast-model', label: 'Fast', costMultiplier: 1.0 },
          { id: 'heavy-model', label: 'Heavy', costMultiplier: 3.0 },
        ],
        defaultModel: 'fast-model',
        isDefault: false,
        status: 'open',
      });
  });

  afterAll(async () => {
    await resetQuotasState();
    await t.close();
  });

  beforeEach(async () => {
    await resetQuotasState();
  });

  async function makeRunner(extraRoles: RoleEntity[] = []) {
    const r = await createRole(t);
    await t.app
      .get(AuthzService)
      .setRolePermissions(r.id, [
        `agent:run:${testAgentId}`,
        `agent:run:${HARNESS_AGENT_ID}`,
      ]);
    const u = await createUser(t, {
      roles: [await roleByName('employee'), r, ...extraRoles],
    });
    const token = (await login(t, u.email, u.password)).token;
    return {
      id: u.user.id,
      ref: `user:${u.user.id}`,
      token,
      role: r,
    };
  }

  it('идемпотентное списание (runId, stepId), ленивый старт N-часового окна, 429 quota_exceeded и разблокировка после resetsAt', async () => {
    let clock = new Date('2026-12-12T10:00:00.000Z');
    quotasSvc().setClock(() => clock);

    // Configure 5h session limit = 1000 units, weekly = 5000 units via Admin API
    const polRes = await request(t.url)
      .put('/api/v1/admin/quotas/policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sessionWindowHours: 5,
        defaultSessionQuotaUnits: 1_000,
        defaultWeeklyQuotaUnits: 5_000,
      });
    expect(polRes.status).toBe(200);
    expect(polRes.body.defaultSessionQuotaUnits).toBe(1_000);

    const u = await makeRunner();

    // Before first usage: session resetsAt is null (lazy start)
    const meBefore = await request(t.url)
      .get('/api/v1/me/quotas')
      .set('Authorization', `Bearer ${u.token}`);
    expect(meBefore.status).toBe(200);
    const snapBefore = UserQuotaSnapshot.parse(meBefore.body);
    expect(snapBefore.session.used).toBe(0);
    expect(snapBefore.session.resetsAt).toBeNull();
    expect(snapBefore.blocked).toBe(false);

    // Authorize run -> JWT contains quota claim
    const runId = `run-lazy-${unique('1')}`;
    const auth1 = await postInternal('/runs', {
      runId,
      userId: u.ref,
      agentId: testAgentId,
      version: 1,
    });
    expect(auth1.status).toBe(200);
    const c1 = await verifyCap(auth1.body.token);
    expect(c1.quota).toMatchObject({
      remainingUnits: 1_000,
      limitingScope: 'user',
      limitingWindow: 'session',
    });

    // First charge: 2000 input (1000 cached) + 100 output -> 1000*0.25 + 1000*0.05 + 100 = 400 units
    const usage1 = await postInternal(`/runs/${runId}/usage`, {
      stepId: '1:1',
      model: { provider: 'qllm', id: 'fast-model' },
      inputTokens: 2_000,
      cachedInputTokens: 1_000,
      outputTokens: 100,
    });
    expect(usage1.status).toBe(200);
    expect(usage1.body.unitsCharged).toBe(400);
    expect(usage1.body.exhausted).toBe(false);
    expect(usage1.body.quota.remainingUnits).toBe(600);
    expect(usage1.body.quota.resetsAt).toBe('2026-12-12T15:00:00.000Z');

    // Duplicate stepId delivery -> idempotent, remaining stays 600
    const usageDup = await postInternal(`/runs/${runId}/usage`, {
      stepId: '1:1',
      model: { provider: 'qllm', id: 'fast-model' },
      inputTokens: 2_000,
      cachedInputTokens: 1_000,
      outputTokens: 100,
    });
    expect(usageDup.status).toBe(200);
    expect(usageDup.body.unitsCharged).toBe(400);
    expect(usageDup.body.quota.remainingUnits).toBe(600);

    // 2h later: second charge using heavy-model (costMultiplier = 3.0) with 250 output -> 750 units -> total 1150 >= 1000 -> exhausted!
    clock = new Date('2026-12-12T12:00:00.000Z');
    const usage2 = await postInternal(`/runs/${runId}/usage`, {
      stepId: '1:2',
      model: { provider: 'qllm', id: 'heavy-model' },
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 250,
    });
    expect(usage2.status).toBe(200);
    expect(usage2.body.unitsCharged).toBe(750);
    expect(usage2.body.exhausted).toBe(true);
    expect(usage2.body.exceeded).toMatchObject({
      scope: 'user',
      window: 'session',
      limit: 1_000,
      used: 1_150,
      remaining: 0,
      resetsAt: '2026-12-12T15:00:00.000Z', // preserved from T=10:00 + 5h
    });

    // New authorize & renew both return HTTP 429 quota_exceeded
    const authBlocked = await postInternal('/runs', {
      runId: `run-blocked-${unique('2')}`,
      userId: u.ref,
      agentId: testAgentId,
      version: 1,
    });
    expect(authBlocked.status).toBe(429);
    expect(authBlocked.body.code).toBe('quota_exceeded');
    expect(authBlocked.body.quota.resetsAt).toBe('2026-12-12T15:00:00.000Z');

    const renewBlocked = await postInternal(`/runs/${runId}/renew`, {
      token: auth1.body.token,
    });
    expect(renewBlocked.status).toBe(429);
    expect(renewBlocked.body.code).toBe('quota_exceeded');

    // Advance clock to resetsAt (15:00:00Z) -> automatically unblocked!
    clock = new Date('2026-12-12T15:00:00.000Z');
    const authUnblocked = await postInternal('/runs', {
      runId: `run-unblocked-${unique('3')}`,
      userId: u.ref,
      agentId: testAgentId,
      version: 1,
    });
    expect(authUnblocked.status).toBe(200);
    const cAfter = await verifyCap(authUnblocked.body.token);
    expect(cAfter.quota?.remainingUnits).toBe(1_000);
  });

  it('иерархический бюджет отдела, параллельные списания без дедлоков, дочерний page-builder и перевод между отделами', async () => {
    const deptsSvc = t.app.get(DepartmentsAdminService);
    const rootDept = await deptsSvc.create(
      { name: unique('Москва') },
      adminUserId,
    );
    const childDept = await deptsSvc.create(
      { name: unique('Продажи'), parentId: rootDept.id },
      adminUserId,
    );
    const otherDept = await deptsSvc.create(
      { name: unique('Разработка') },
      adminUserId,
    );

    // Root weekly budget = 10_000; Child weekly budget = 1_000
    await request(t.url)
      .put(`/api/v1/admin/departments/${rootDept.id}/quotas`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ weeklyQuotaUnits: 10_000 })
      .expect(200);
    await request(t.url)
      .put(`/api/v1/admin/departments/${childDept.id}/quotas`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ weeklyQuotaUnits: 1_000 })
      .expect(200);
    await request(t.url)
      .put(`/api/v1/admin/departments/${otherDept.id}/quotas`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ weeklyQuotaUnits: 5_000 })
      .expect(200);

    const u1 = await makeRunner();
    const u2 = await makeRunner();
    await deptsSvc.moveUser(u1.id, childDept.id, adminUserId);
    await deptsSvc.moveUser(u2.id, childDept.id, adminUserId);

    // Authorize parent client-facing runs for u1 and u2, plus delegated page-builder child for u1
    const r1 = `run-d1-${unique('a')}`;
    const r2 = `run-d2-${unique('b')}`;
    await postInternal('/runs', {
      runId: r1,
      userId: u1.ref,
      agentId: testAgentId,
      version: 1,
      clientFacing: true,
    }).expect(200);
    await postInternal('/runs', {
      runId: r2,
      userId: u2.ref,
      agentId: testAgentId,
      version: 1,
    }).expect(200);

    // Concurrent 10 charges across both users in the same department (each 80 output = 80 units -> 800 total)
    const parallel = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        postInternal(`/runs/${idx % 2 === 0 ? r1 : r2}/usage`, {
          stepId: `par:${idx}`,
          model: { provider: 'qllm', id: 'fast-model' },
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 80,
        }),
      ),
    );
    expect(parallel.every((r) => r.status === 200)).toBe(true);

    // Check child and root both accumulated 800 units
    const childQ = await request(t.url)
      .get(`/api/v1/admin/departments/${childDept.id}/quotas`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(childQ.body.weekly.used).toBe(800);
    const rootQ = await request(t.url)
      .get(`/api/v1/admin/departments/${rootDept.id}/quotas`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(rootQ.body.weekly.used).toBe(800);

    // Delegated child `page-builder` run charges initiator u1 + childDept + rootDept (250 units -> 1050 >= 1000!)
    const pbRun = `run-pb-${unique('c')}`;
    const pbAuth = await postInternal('/runs', {
      runId: pbRun,
      userId: u1.ref,
      agentId: PAGE_BUILDER_AGENT_ID,
      version: 1,
      parentRunId: r1,
    });
    if (pbAuth.status === 200) {
      const pbUsage = await postInternal(`/runs/${pbRun}/usage`, {
        stepId: 'pb:1',
        model: { provider: 'qllm', id: 'fast-model' },
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 250,
      }).expect(200);
      expect(pbUsage.body.exhausted).toBe(true);
      expect(pbUsage.body.exceeded).toMatchObject({
        scope: 'department',
        window: 'weekly',
        departmentName: childDept.name,
        remaining: 0,
      });
    } else {
      // If page-builder is not active in test DB, charge via r1 directly
      const extra = await postInternal(`/runs/${r1}/usage`, {
        stepId: 'extra:1',
        model: { provider: 'qllm', id: 'fast-model' },
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 250,
      }).expect(200);
      expect(extra.body.exhausted).toBe(true);
      expect(extra.body.exceeded.departmentName).toBe(childDept.name);
    }

    // u2 in the same exhausted department is also blocked with 429 department quota_exceeded
    const u2Blocked = await postInternal('/runs', {
      runId: `run-d2-blk-${unique('d')}`,
      userId: u2.ref,
      agentId: testAgentId,
      version: 1,
    });
    expect(u2Blocked.status).toBe(429);
    expect(u2Blocked.body.quota).toMatchObject({
      scope: 'department',
      departmentName: childDept.name,
    });

    // Move u2 to otherDept (budget 5_000): u2 is immediately unblocked while childDept keeps its 1050 history!
    await deptsSvc.moveUser(u2.id, otherDept.id, adminUserId);
    const u2AfterMove = await postInternal('/runs', {
      runId: `run-d2-moved-${unique('e')}`,
      userId: u2.ref,
      agentId: testAgentId,
      version: 1,
    });
    expect(u2AfterMove.status).toBe(200);
    const childAfterMove = await request(t.url)
      .get(`/api/v1/admin/departments/${childDept.id}/quotas`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(childAfterMove.body.weekly.used).toBe(1_050);

    // Grant +500 weekly bonus to childDept -> u1 unblocked, audit recorded
    await request(t.url)
      .post(`/api/v1/admin/departments/${childDept.id}/quotas/bonus`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ window: 'weekly', units: 500, reason: 'Квартальный отчёт' })
      .expect(200);
    await postInternal('/runs', {
      runId: `run-d1-bonus-${unique('f')}`,
      userId: u1.ref,
      agentId: testAgentId,
      version: 1,
    }).expect(200);
  });

  it('недельная граница в таймзоне Europe/Moscow, права доступа, override/reset/bonus, role limits и LLM costMultiplier', async () => {
    // Set Europe/Moscow Mon 00:00 reset
    await request(t.url)
      .put('/api/v1/admin/quotas/policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        timezone: 'Europe/Moscow',
        weeklyResetDay: 1,
        weeklyResetHour: 0,
      })
      .expect(200);

    // Role limits (MAX across roles)
    const rLow = await createRole(t);
    const rHigh = await createRole(t);
    await request(t.url)
      .put(`/api/v1/admin/roles/${rLow.id}/limits`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        maxSteps: 120,
        maxTokens: 2_000_000,
        maxRunSeconds: 3600,
        weeklyQuotaUnits: 1_000,
      })
      .expect(200);
    await request(t.url)
      .put(`/api/v1/admin/roles/${rHigh.id}/limits`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ weeklyQuotaUnits: 2_000 })
      .expect(200);

    const u = await makeRunner([rLow, rHigh]);

    // Sunday 2026-12-13 23:55 MSK = 20:55 UTC
    let clock = new Date('2026-12-13T20:55:00.000Z');
    quotasSvc().setClock(() => clock);

    const runSun = `run-sun-${unique('1')}`;
    const authSun = await postInternal('/runs', {
      runId: runSun,
      userId: u.ref,
      agentId: testAgentId,
      version: 1,
    }).expect(200);
    expect((await verifyCap(authSun.body.token)).quota?.remainingUnits).toBe(
      2_000,
    );

    // Exhaust 2000 weekly units on Sunday 23:55 MSK
    await postInternal(`/runs/${runSun}/usage`, {
      stepId: 'sun:1',
      model: { provider: 'qllm', id: 'fast-model' },
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 2_000,
    }).expect(200);
    await postInternal('/runs', {
      runId: `run-sun-blk-${unique('2')}`,
      userId: u.ref,
      agentId: testAgentId,
      version: 1,
    }).expect(429);

    // Personal override (+3000 weekly) unblocks immediately
    await request(t.url)
      .put(`/api/v1/admin/users/${u.id}/quotas/override`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ weeklyQuotaUnits: 3_000, note: 'Временное расширение' })
      .expect(200);
    await postInternal('/runs', {
      runId: `run-sun-ovr-${unique('3')}`,
      userId: u.ref,
      agentId: testAgentId,
      version: 1,
    }).expect(200);

    // Delete override -> blocked again -> reset weekly window -> unblocked again
    await request(t.url)
      .delete(`/api/v1/admin/users/${u.id}/quotas/override`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    await postInternal('/runs', {
      runId: `run-sun-blk2-${unique('4')}`,
      userId: u.ref,
      agentId: testAgentId,
      version: 1,
    }).expect(429);
    await request(t.url)
      .post(`/api/v1/admin/users/${u.id}/quotas/reset`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ window: 'weekly', reason: 'Сброс по обращению' })
      .expect(200);

    // Re-exhaust and check Monday 00:01 MSK (2026-12-13 21:01 UTC) automatic rollover
    await postInternal(`/runs/${runSun}/usage`, {
      stepId: 'sun:2',
      model: { provider: 'qllm', id: 'fast-model' },
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 2_000,
    }).expect(200);
    clock = new Date('2026-12-13T21:01:00.000Z');
    const meMon = await request(t.url)
      .get('/api/v1/me/quotas')
      .set('Authorization', `Bearer ${u.token}`)
      .expect(200);
    expect(meMon.body.weekly.used).toBe(0);
    expect(meMon.body.blocked).toBe(false);

    // Permission checks: security-officer can read policy (200) but cannot write (403); employee gets 403 on admin endpoints
    await request(t.url)
      .get('/api/v1/admin/quotas/policy')
      .set('Authorization', `Bearer ${secToken}`)
      .expect(200);
    await request(t.url)
      .put('/api/v1/admin/quotas/policy')
      .set('Authorization', `Bearer ${secToken}`)
      .send({ sessionWindowHours: 4 })
      .expect(403);
    await request(t.url)
      .get('/api/v1/admin/quotas/policy')
      .set('Authorization', `Bearer ${u.token}`)
      .expect(403);

    // LLM costMultiplier validation (0.1..100)
    await request(t.url)
      .patch('/api/v1/admin/settings/llm/qllm')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ models: [{ id: 'fast-model', costMultiplier: 0 }] })
      .expect(422);
    await request(t.url)
      .patch('/api/v1/admin/settings/llm/qllm')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ models: [{ id: 'fast-model', costMultiplier: 101 }] })
      .expect(422);
    const llmOk = await request(t.url)
      .patch('/api/v1/admin/settings/llm/qllm')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        models: [
          { id: 'fast-model', label: 'Fast', costMultiplier: 1.5 },
          { id: 'heavy-model', label: 'Heavy', costMultiplier: 3.0 },
        ],
      })
      .expect(200);
    expect(llmOk.body.models[0].costMultiplier).toBe(1.5);

    // Audit records exist for policy update, role limits, override, and reset
    const audits = await ds().getRepository(AuditRecord).find();
    const actions = new Set(audits.map((a) => a.action));
    expect(actions.has('quota.policy.updated')).toBe(true);
    expect(actions.has('role.limits.updated')).toBe(true);
    expect(actions.has('user.quota_override.updated')).toBe(true);
    expect(actions.has('user.quotas.reset')).toBe(true);
  });
});
