import type { DataSource, EntityManager } from 'typeorm';
import type Redis from 'ioredis';
import type { AuditService } from '@modules/audit/audit.service';
import type { PolicyVersionService } from '@modules/policy/policy-version.service';
import { QuotaPolicy } from './entities/quota-policy.entity';
import { UserQuotaOverride } from './entities/user-quota-override.entity';
import { LlmConnection } from '@modules/llm/llm-connection.entity';
import { RunGrant } from '@modules/runs/run.entity';
import {
  DEFAULT_QUOTA_ENTRY_RETENTION_DAYS,
  DEFAULT_QUOTA_PRUNE_BATCH,
  MIN_QUOTA_ENTRY_RETENTION_DAYS,
  QuotasService,
} from './quotas.service';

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

  it('recordUsage обновляет все окна одним батчевым UNNEST ... RETURNING в детерминированном порядке без повторных SELECT', async () => {
    const policy = makePolicy({
      defaultSessionQuotaUnits: '10000',
    });
    const upsertOrder: string[] = [];
    let windowUpsertQueries = 0;
    let windowSelectQueries = 0;
    const policyFindOneBy = jest.fn().mockResolvedValue(policy);
    const llmFindOneBy = jest.fn().mockResolvedValue({
      id: 'deepseek',
      models: [{ id: 'deepseek-reasoner', costMultiplier: 2.0 }],
    });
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
        if (entity === QuotaPolicy) return { findOneBy: policyFindOneBy };
        if (entity === UserQuotaOverride)
          return { findOneBy: jest.fn().mockResolvedValue(null) };
        if (entity === LlmConnection) return { findOneBy: llmFindOneBy };
        return { findOneBy: jest.fn().mockResolvedValue(null) };
      }),
      query: jest.fn((sql: string, params?: unknown[]) => {
        if (sql.includes('INSERT INTO "quota_usage_entry"')) {
          return Promise.resolve([{ weighted_units: params?.[9] }]);
        }
        if (sql.includes('INSERT INTO "quota_usage_window"')) {
          windowUpsertQueries += 1;
          expect(sql).toContain('FROM unnest(');
          expect(sql).toContain('WITH ORDINALITY');
          expect(sql).toContain('ORDER BY v.ord ASC');
          expect(sql).toContain('RETURNING');
          const scopeTypes = params?.[0] as string[];
          const scopeIds = params?.[1] as string[];
          const windowKinds = params?.[2] as string[];
          const windowStarts = params?.[3] as Date[];
          const windowEnds = params?.[4] as Date[];
          const unitsArr = params?.[5] as string[];
          return Promise.resolve(
            scopeTypes.map((st, idx) => {
              upsertOrder.push(`${st}:${scopeIds[idx]}:${windowKinds[idx]}`);
              return {
                scope_type: st,
                scope_id: scopeIds[idx],
                window_kind: windowKinds[idx],
                window_start: windowStarts[idx],
                window_end: windowEnds[idx],
                used_units: unitsArr[idx],
                bonus_units: '0',
              };
            }),
          );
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
          windowSelectQueries += 1;
          return Promise.resolve([]);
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
    expect(windowUpsertQueries).toBe(1);
    expect(windowSelectQueries).toBe(0); // Reused RETURNING rows without re-reading!
    expect(policyFindOneBy).toHaveBeenCalledTimes(1);
    expect(llmFindOneBy).toHaveBeenCalledTimes(1);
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

  it('pruneOldUsageEntries deletes a bounded batch strictly older than 30 days by default', async () => {
    const now = new Date('2026-12-20T12:00:00.000Z');
    const query = jest
      .fn()
      .mockResolvedValue([{ run_id: 'r-old-1' }, { run_id: 'r-old-2' }]);
    const m = { query } as unknown as EntityManager;
    const svc = new QuotasService(
      { manager: m } as unknown as DataSource,
      { record: jest.fn() } as unknown as AuditService,
      { bump: jest.fn() } as unknown as PolicyVersionService,
    );

    const deleted = await svc.pruneOldUsageEntries({ now, batchSize: 500 });

    expect(deleted).toBe(2);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, [Date, number]];
    expect(sql).toContain('DELETE FROM "quota_usage_entry"');
    expect(sql).toContain('"created_at" < $1');
    expect(sql).toContain('LIMIT $2');
    expect(params[0]).toEqual(
      new Date(now.getTime() - DEFAULT_QUOTA_ENTRY_RETENTION_DAYS * 86_400_000),
    );
    expect(params[1]).toBe(500);
  });

  it('pruneOldUsageEntries enforces minimum 7-day retention floor to protect fresh rows and retries', async () => {
    const now = new Date('2026-12-20T12:00:00.000Z');
    const query = jest.fn().mockResolvedValue([]);
    const m = { query } as unknown as EntityManager;
    const svc = new QuotasService(
      { manager: m } as unknown as DataSource,
      { record: jest.fn() } as unknown as AuditService,
      { bump: jest.fn() } as unknown as PolicyVersionService,
    );

    svc.onModuleInit();
    await svc.pruneOldUsageEntries({ now, retentionDays: 2 });
    svc.onModuleDestroy();

    const [, params] = query.mock.calls[0] as [string, [Date, number]];
    expect(params[0]).toEqual(
      new Date(now.getTime() - MIN_QUOTA_ENTRY_RETENTION_DAYS * 86_400_000),
    );
    expect(params[1]).toBe(DEFAULT_QUOTA_PRUNE_BATCH);
  });

  it('targeted Redis invalidation isolates disjoint department users while invalidating user U and shared ancestors D1/D0', async () => {
    // In-memory fake Redis implementing get, mget, set, del, incr, pipeline
    const kv = new Map<string, string>();
    const incrCalls: string[] = [];
    const delCalls: string[] = [];
    const redis = {
      get: jest.fn((k: string) => Promise.resolve(kv.get(k) ?? null)),
      mget: jest.fn((...ks: string[]) =>
        Promise.resolve(ks.map((k) => kv.get(k) ?? null)),
      ),
      set: jest.fn((k: string, v: string) => {
        kv.set(k, v);
        return Promise.resolve('OK');
      }),
      del: jest.fn((k: string) => {
        delCalls.push(k);
        kv.delete(k);
        return Promise.resolve(1);
      }),
      incr: jest.fn((k: string) => {
        incrCalls.push(k);
        const next = String(Number(kv.get(k) ?? '0') + 1);
        kv.set(k, next);
        return Promise.resolve(Number(next));
      }),
      pipeline: jest.fn(() => {
        const ops: Array<() => void> = [];
        const pipe = {
          del: (k: string) => {
            ops.push(() => {
              delCalls.push(k);
              kv.delete(k);
            });
            return pipe;
          },
          incr: (k: string) => {
            ops.push(() => {
              incrCalls.push(k);
              const next = String(Number(kv.get(k) ?? '0') + 1);
              kv.set(k, next);
            });
            return pipe;
          },
          exec: () => {
            for (const fn of ops) fn();
            return Promise.resolve([]);
          },
        };
        return pipe;
      }),
    } as unknown as Redis;

    // No tenant-wide ceiling -> only user + department chain generations change on usage
    const policy = makePolicy({
      defaultSessionQuotaUnits: '10000',
      tenantSessionQuotaUnits: null,
      tenantWeeklyQuotaUnits: null,
    });
    const userDept: Record<number, { deptId: number; ancestors: number[] }> = {
      101: { deptId: 11, ancestors: [10, 11] }, // User U in D1(11) under D0(10)
      102: { deptId: 11, ancestors: [10, 11] }, // Sibling U2 in same D1(11)
      202: { deptId: 22, ancestors: [22] }, // User V in disjoint D2(22)
    };
    const dbHits: number[] = [];

    const m = {
      getRepository: jest.fn((entity) => {
        if (entity === RunGrant)
          return {
            findOneBy: jest
              .fn()
              .mockResolvedValue({ runId: 'run-u', userId: 101 }),
          };
        if (entity === QuotaPolicy)
          return { findOneBy: jest.fn().mockResolvedValue(policy) };
        if (entity === UserQuotaOverride)
          return { findOneBy: jest.fn().mockResolvedValue(null) };
        return { findOneBy: jest.fn().mockResolvedValue(null) };
      }),
      query: jest.fn((sql: string, params?: unknown[]) => {
        if (sql.includes('INSERT INTO "quota_usage_entry"')) {
          return Promise.resolve([{ weighted_units: params?.[9] }]);
        }
        if (sql.includes('INSERT INTO "quota_usage_window"')) {
          const scopeTypes = params?.[0] as string[];
          const scopeIds = params?.[1] as string[];
          const windowKinds = params?.[2] as string[];
          const windowStarts = params?.[3] as Date[];
          const windowEnds = params?.[4] as Date[];
          const unitsArr = params?.[5] as string[];
          return Promise.resolve(
            scopeTypes.map((st, idx) => ({
              scope_type: st,
              scope_id: scopeIds[idx],
              window_kind: windowKinds[idx],
              window_start: windowStarts[idx],
              window_end: windowEnds[idx],
              used_units: unitsArr[idx],
              bonus_units: '0',
            })),
          );
        }
        if (sql.includes('effective_user_role')) {
          dbHits.push(Number(params?.[0]));
          return Promise.resolve([{ sessionMax: null, weeklyMax: null }]);
        }
        if (sql.includes('SELECT "departmentId"')) {
          const uid = Number(params?.[0]);
          return Promise.resolve([
            { departmentId: userDept[uid]?.deptId ?? null },
          ]);
        }
        if (sql.includes('SELECT ancestors FROM departments')) {
          const did = Number(params?.[0]);
          const found = Object.values(userDept).find((x) => x.deptId === did);
          return Promise.resolve([{ ancestors: found?.ancestors ?? [did] }]);
        }
        if (sql.includes('WHERE id = ANY')) {
          const ids = (params?.[0] as number[]) ?? [];
          return Promise.resolve(
            ids.map((id) => ({
              id,
              name: `Dept-${id}`,
              session_quota_units: '50000',
              weekly_quota_units: null,
            })),
          );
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

    // Warm caches for U (101), U2 (102), and disjoint V (202)
    await svc.getUserSnapshot(101);
    await svc.getUserSnapshot(102);
    await svc.getUserSnapshot(202);
    dbHits.length = 0;

    // Charge usage for U (101) in D1=11 / D0=10
    await svc.recordUsage('run-u', {
      stepId: 's-1',
      model: { provider: 'deepseek', id: 'deepseek-chat' },
      inputTokens: 400,
      cachedInputTokens: 0,
      outputTokens: 100,
    });

    // Global tenant gen must NOT be incremented; only user 101 and depts 11 & 10 are invalidated
    expect(delCalls).toContain('mb:quota:me:101');
    expect(incrCalls).toEqual(
      expect.arrayContaining(['mb:quota:gen:dept:11', 'mb:quota:gen:dept:10']),
    );
    expect(incrCalls).not.toContain('mb:quota:gen');
    expect(incrCalls).not.toContain('mb:quota:gen:dept:22');

    // Clear DB hits tracker and check reads
    dbHits.length = 0;
    // User V (202, disjoint dept 22) stays warm in Redis -> ZERO DB hits!
    await svc.getUserSnapshot(202);
    expect(dbHits).toEqual([]);

    // User U (101) and sibling U2 (102, same dept 11) miss Redis and reload from DB
    await svc.getUserSnapshot(101);
    await svc.getUserSnapshot(102);
    expect(dbHits).toEqual([101, 102]);
  });
});
