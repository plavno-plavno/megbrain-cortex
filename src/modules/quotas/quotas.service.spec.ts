import type { DataSource, EntityManager } from 'typeorm';
import type Redis from 'ioredis';
import type { AuditService } from '@modules/audit/audit.service';
import type { PolicyVersionService } from '@modules/policy/policy-version.service';
import { QuotaPolicy } from './entities/quota-policy.entity';
import { UserQuotaOverride } from './entities/user-quota-override.entity';
import { LlmConnection } from '@modules/llm/llm-connection.entity';
import { RunGrant } from '@modules/runs/run.entity';
import { QuotasService } from './quotas.service';

function makePolicy(over: Partial<QuotaPolicy> = {}): QuotaPolicy {
  return {
    id: 1,
    sessionWindowHours: 5,
    weeklyResetDay: 1,
    weeklyResetHour: 0,
    timezone: 'UTC',
    inputWeight: 0.25,
    cachedInputWeight: 0.05,
    outputWeight: 1.0,
    defaultSessionQuotaUnits: null,
    defaultWeeklyQuotaUnits: null,
    tenantSessionQuotaUnits: null,
    tenantWeeklyQuotaUnits: null,
    updatedAt: new Date('2026-12-12T00:00:00.000Z'),
    ...over,
  };
}

describe('token-quotas: QuotasService unit', () => {
  it('resolveEffectiveLimits применяет иерархию override ?? MAX(roles) ?? policyDefault и загружает дерево ancestors', async () => {
    const policy = makePolicy({
      defaultSessionQuotaUnits: '10000',
      defaultWeeklyQuotaUnits: '100000',
      tenantWeeklyQuotaUnits: '1000000',
    });
    const override: UserQuotaOverride = {
      userId: 42,
      sessionQuotaUnits: '30000',
      weeklyQuotaUnits: null,
      expiresAt: new Date('2026-12-20T00:00:00.000Z'),
      note: 'VIP',
      updatedBy: 'user:1',
      updatedAt: new Date('2026-12-12T00:00:00.000Z'),
    };
    const m = {
      getRepository: jest.fn((entity) => {
        if (entity === QuotaPolicy)
          return { findOneBy: jest.fn().mockResolvedValue(policy) };
        if (entity === UserQuotaOverride)
          return { findOneBy: jest.fn().mockResolvedValue(override) };
        if (entity === LlmConnection)
          return { findOneBy: jest.fn().mockResolvedValue(null) };
        return { findOneBy: jest.fn().mockResolvedValue(null) };
      }),
      query: jest.fn((sql: string) => {
        if (sql.includes('effective_user_role')) {
          return Promise.resolve([
            { sessionMax: '20000', weeklyMax: '200000' },
          ]);
        }
        if (sql.includes('SELECT "departmentId"')) {
          return Promise.resolve([{ departmentId: 20 }]);
        }
        if (sql.includes('SELECT ancestors FROM departments')) {
          return Promise.resolve([{ ancestors: [10, 20] }]);
        }
        if (sql.includes('WHERE id = ANY')) {
          return Promise.resolve([
            {
              id: 10,
              name: 'Москва',
              session_quota_units: null,
              weekly_quota_units: '500000',
            },
            {
              id: 20,
              name: 'Продажи',
              session_quota_units: '50000',
              weekly_quota_units: '250000',
            },
          ]);
        }
        return Promise.resolve([]);
      }),
    } as unknown as EntityManager;

    const svc = new QuotasService(
      { manager: m } as unknown as DataSource,
      { record: jest.fn() } as unknown as AuditService,
      { bump: jest.fn() } as unknown as PolicyVersionService,
    );

    const eff = await svc.resolveEffectiveLimits(
      m,
      42,
      new Date('2026-12-12T12:00:00.000Z'),
    );
    // Session: override (30000) beats roleMax (20000) and default (10000)
    expect(eff.user.sessionLimit).toBe(30_000);
    // Weekly: override is null -> roleMax (200000) beats default (100000)
    expect(eff.user.weeklyLimit).toBe(200_000);
    // Leaf-to-root department order
    expect(eff.departments.map((d) => d.name)).toEqual(['Продажи', 'Москва']);
    expect(eff.tenant.weeklyLimit).toBe(1_000_000);
  });

  it('recordUsage использует детерминированный порядок блокировки окон (tenant < dept asc < user) и инвалидирует Redis', async () => {
    const policy = makePolicy({
      defaultSessionQuotaUnits: '10000',
    });
    const upsertOrder: string[] = [];
    const redis = {
      get: jest.fn().mockResolvedValue('1'),
      del: jest.fn().mockResolvedValue(1),
      incr: jest.fn().mockResolvedValue(2),
      set: jest.fn().mockResolvedValue('OK'),
    } as unknown as Redis;

    const m = {
      getRepository: jest.fn((entity) => {
        if (entity === RunGrant)
          return {
            findOneBy: jest
              .fn()
              .mockResolvedValue({ runId: 'r-1', userId: 42 }),
          };
        if (entity === QuotaPolicy)
          return { findOneBy: jest.fn().mockResolvedValue(policy) };
        if (entity === UserQuotaOverride)
          return { findOneBy: jest.fn().mockResolvedValue(null) };
        if (entity === LlmConnection)
          return {
            findOneBy: jest.fn().mockResolvedValue({
              id: 'deepseek',
              models: [{ id: 'deepseek-reasoner', costMultiplier: 2.0 }],
            }),
          };
        return { findOneBy: jest.fn().mockResolvedValue(null) };
      }),
      query: jest.fn((sql: string, params?: unknown[]) => {
        if (sql.includes('INSERT INTO "quota_usage_entry"')) {
          return Promise.resolve([{ weighted_units: params?.[9] }]);
        }
        if (sql.includes('INSERT INTO "quota_usage_window"')) {
          upsertOrder.push(`${params?.[0]}:${params?.[1]}:${params?.[2]}`);
          return Promise.resolve([]);
        }
        if (sql.includes('SELECT "departmentId"'))
          return Promise.resolve([{ departmentId: 20 }]);
        if (sql.includes('SELECT ancestors FROM departments'))
          return Promise.resolve([{ ancestors: [5, 20] }]);
        if (sql.includes('WHERE id = ANY')) {
          return Promise.resolve([
            {
              id: 5,
              name: 'HQ',
              session_quota_units: null,
              weekly_quota_units: '1000000',
            },
            {
              id: 20,
              name: 'Sales',
              session_quota_units: '2000',
              weekly_quota_units: null,
            },
          ]);
        }
        if (sql.includes('effective_user_role'))
          return Promise.resolve([{ sessionMax: null, weeklyMax: null }]);
        if (sql.includes('FROM quota_usage_window')) {
          return Promise.resolve([
            {
              scope_type: 'department',
              scope_id: '20',
              window_kind: 'session',
              window_start: new Date('2026-12-12T12:00:00.000Z'),
              window_end: new Date('2026-12-12T17:00:00.000Z'),
              used_units: '2500',
              bonus_units: '0',
            },
          ]);
        }
        return Promise.resolve([]);
      }),
    } as unknown as EntityManager;

    const ds = {
      manager: m,
      transaction: jest.fn(
        async (fn: (em: EntityManager) => Promise<unknown>) => fn(m),
      ),
    } as unknown as DataSource;

    const svc = new QuotasService(
      ds,
      { record: jest.fn() } as unknown as AuditService,
      { bump: jest.fn() } as unknown as PolicyVersionService,
      redis,
    );

    // uncached=1000*0.25=250, out=1000*1=1000 -> 1250 * 2.0 (modelMultiplier) = 2500
    const res = await svc.recordUsage(
      'r-1',
      {
        stepId: '1:1',
        model: { provider: 'deepseek', id: 'deepseek-reasoner' },
        inputTokens: 1_000,
        cachedInputTokens: 0,
        outputTokens: 1_000,
      },
      new Date('2026-12-12T12:00:00.000Z'),
    );

    expect(res.unitsCharged).toBe(2_500);
    expect(res.exhausted).toBe(true);
    expect(res.exceeded).toMatchObject({
      scope: 'department',
      window: 'session',
      departmentName: 'Sales',
      remaining: 0,
    });
    expect(upsertOrder).toEqual([
      'tenant:1:session',
      'tenant:1:weekly',
      'department:5:session',
      'department:5:weekly',
      'department:20:session',
      'department:20:weekly',
      'user:42:session',
      'user:42:weekly',
    ]);
    expect(redis.incr).toHaveBeenCalledWith('mb:quota:gen');
  });

  it('recordUsage при дублирующемся stepId не выполняет повторного списания', async () => {
    const policy = makePolicy({ defaultSessionQuotaUnits: '10000' });
    let windowUpserts = 0;
    const m = {
      getRepository: jest.fn((entity) => {
        if (entity === RunGrant)
          return {
            findOneBy: jest
              .fn()
              .mockResolvedValue({ runId: 'r-1', userId: 42 }),
          };
        if (entity === QuotaPolicy)
          return { findOneBy: jest.fn().mockResolvedValue(policy) };
        if (entity === UserQuotaOverride)
          return { findOneBy: jest.fn().mockResolvedValue(null) };
        if (entity === LlmConnection)
          return { findOneBy: jest.fn().mockResolvedValue(null) };
        return { findOneBy: jest.fn().mockResolvedValue(null) };
      }),
      query: jest.fn((sql: string) => {
        if (sql.includes('INSERT INTO "quota_usage_entry"'))
          return Promise.resolve([]); // conflict!
        if (sql.includes('SELECT "weighted_units" FROM "quota_usage_entry"'))
          return Promise.resolve([{ weighted_units: '1250' }]);
        if (sql.includes('INSERT INTO "quota_usage_window"')) {
          windowUpserts += 1;
          return Promise.resolve([]);
        }
        if (sql.includes('SELECT "departmentId"'))
          return Promise.resolve([{ departmentId: null }]);
        if (sql.includes('effective_user_role'))
          return Promise.resolve([{ sessionMax: null, weeklyMax: null }]);
        return Promise.resolve([]);
      }),
    } as unknown as EntityManager;

    const ds = {
      manager: m,
      transaction: jest.fn(
        async (fn: (em: EntityManager) => Promise<unknown>) => fn(m),
      ),
    } as unknown as DataSource;

    const svc = new QuotasService(
      ds,
      { record: jest.fn() } as unknown as AuditService,
      { bump: jest.fn() } as unknown as PolicyVersionService,
    );

    const res = await svc.recordUsage('r-1', {
      stepId: '1:1',
      model: { provider: 'deepseek', id: 'deepseek-chat' },
      inputTokens: 1_000,
      cachedInputTokens: 0,
      outputTokens: 1_000,
    });
    expect(res.unitsCharged).toBe(1_250);
    expect(windowUpserts).toBe(0);
  });
});
