import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type Redis from 'ioredis';
import { DataSource, EntityManager } from 'typeorm';
import type {
  DepartmentQuotaSummary,
  QuotaScope,
  QuotaWeights,
  QuotaWindowKind,
  QuotaWindowState,
  ReportUsageRequest,
  ReportUsageResponse,
  UserQuotaSnapshot,
} from '@megabrain/contracts/cortex';
import { AuditService } from '@modules/audit/audit.service';
import { EFFECTIVE_USER_ROLE } from '@modules/departments/effective-roles';
import { Department } from '@modules/departments/entities/department.entity';
import { LlmConnection } from '@modules/llm/llm-connection.entity';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { RunGrant } from '@modules/runs/run.entity';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { User } from '@usersModule/entities/user.entity';
import { QuotaPolicy } from './entities/quota-policy.entity';
import { UserQuotaOverride } from './entities/user-quota-override.entity';
import {
  ActiveWindowSnapshot,
  computeWeightedUnits,
  evaluateHierarchy,
  evaluateWindowState,
  isValidIanaTimezone,
  MAX_QUOTA_UNITS,
  parseBigIntNullable,
  QuotaCandidate,
  QuotaCheckVerdict,
  resolveSessionWindowBounds,
  resolveUserEffectiveLimit,
  resolveWeeklyWindow,
  sortWindowLockKeys,
  WindowLockKey,
} from './quota-calc';

export interface QuotaPolicyDto {
  sessionWindowHours: number;
  weeklyResetDay: number;
  weeklyResetHour: number;
  timezone: string;
  inputWeight: number;
  cachedInputWeight: number;
  outputWeight: number;
  defaultSessionQuotaUnits: number | null;
  defaultWeeklyQuotaUnits: number | null;
  tenantSessionQuotaUnits: number | null;
  tenantWeeklyQuotaUnits: number | null;
  updatedAt: string;
}

export interface UpdateQuotaPolicyInput {
  sessionWindowHours?: number;
  weeklyResetDay?: number;
  weeklyResetHour?: number;
  timezone?: string;
  inputWeight?: number;
  cachedInputWeight?: number;
  outputWeight?: number;
  defaultSessionQuotaUnits?: number | null;
  defaultWeeklyQuotaUnits?: number | null;
  tenantSessionQuotaUnits?: number | null;
  tenantWeeklyQuotaUnits?: number | null;
}

export interface UpdateRoleLimitsInput {
  maxSteps?: number;
  maxTokens?: number;
  maxRunSeconds?: number;
  sessionQuotaUnits?: number | null;
  weeklyQuotaUnits?: number | null;
}

export interface DepartmentChainEntry {
  id: number;
  name: string;
  sessionQuotaUnits: number | null;
  weeklyQuotaUnits: number | null;
}

export interface EffectiveLimitsResult {
  policy: QuotaPolicyDto;
  user: {
    sessionLimit: number | null;
    weeklyLimit: number | null;
    roleMaxSession: number | null;
    roleMaxWeekly: number | null;
    override: {
      sessionQuotaUnits: number | null;
      weeklyQuotaUnits: number | null;
      expiresAt: string | null;
      note: string | null;
      updatedBy: string;
      updatedAt: string;
      active: boolean;
    } | null;
  };
  departments: DepartmentChainEntry[];
  tenant: {
    sessionLimit: number | null;
    weeklyLimit: number | null;
  };
}

export interface AdminDepartmentQuotasResponse {
  departmentId: number;
  departmentName: string;
  sessionQuotaUnits: number | null;
  weeklyQuotaUnits: number | null;
  session: QuotaWindowState;
  weekly: QuotaWindowState;
  ancestors: DepartmentQuotaSummary[];
}

export interface AdminUserQuotasResponse {
  userId: number;
  snapshot: UserQuotaSnapshot;
  effective: EffectiveLimitsResult;
  departments: DepartmentQuotaSummary[];
}

interface QuotaUsageWindowRow {
  scope_type: QuotaScope;
  scope_id: string | number;
  window_kind: QuotaWindowKind;
  window_start: Date | string;
  window_end: Date | string;
  used_units: string | number;
  bonus_units: string | number;
}

interface PreloadedQuotaContext {
  policy?: QuotaPolicyDto;
  departments?: DepartmentChainEntry[];
  modelMultiplier?: number;
  windows?: Map<string, ActiveWindowSnapshot>;
}

function rowsToWindowMap(
  rows: readonly QuotaUsageWindowRow[],
): Map<string, ActiveWindowSnapshot> {
  const map = new Map<string, ActiveWindowSnapshot>();
  for (const r of rows) {
    map.set(`${r.scope_type}:${Number(r.scope_id)}:${r.window_kind}`, {
      windowStart:
        r.window_start instanceof Date
          ? r.window_start
          : new Date(r.window_start),
      windowEnd:
        r.window_end instanceof Date ? r.window_end : new Date(r.window_end),
      usedUnits: Number(r.used_units),
      bonusUnits: Number(r.bonus_units),
    });
  }
  return map;
}

const CACHE_GEN_KEY = 'mb:quota:gen';
const CACHE_DEPT_GEN_PREFIX = 'mb:quota:gen:dept:';
const CACHE_USER_KEY_PREFIX = 'mb:quota:me:';
const CACHE_TTL_SEC = 15;

interface CachedUserSnapshotEnvelope {
  tenantGen: string;
  deptGens: Record<string, string>;
  snapshot: UserQuotaSnapshot;
}
export const DEFAULT_QUOTA_ENTRY_RETENTION_DAYS = 30;
export const MIN_QUOTA_ENTRY_RETENTION_DAYS = 7;
export const DEFAULT_QUOTA_PRUNE_BATCH = 1000;
export const MAX_QUOTA_PRUNE_BATCH = 10_000;
const QUOTA_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

@Injectable()
export class QuotasService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(QuotasService.name);
  private clock: () => Date = () => new Date();
  private pruneTimer: NodeJS.Timeout | undefined;
  private pruning = false;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly audit: AuditService,
    private readonly policyVersion: PolicyVersionService,
    @Optional() @Inject('RedisClient') private readonly redis?: Redis,
  ) {}

  onModuleInit(): void {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.CORTEX_QUOTA_PRUNE_ENABLED === 'false'
    ) {
      return;
    }
    this.schedulePrune(QUOTA_PRUNE_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.pruneTimer) clearTimeout(this.pruneTimer);
    this.pruneTimer = undefined;
  }

  private schedulePrune(ms: number): void {
    this.pruneTimer = setTimeout(() => {
      void this.pruneOldUsageEntries()
        .catch((e) =>
          this.log.warn(
            `quota_usage_entry retention prune failed: ${(e as Error).message}`,
          ),
        )
        .finally(() => {
          if (this.pruneTimer) this.schedulePrune(QUOTA_PRUNE_INTERVAL_MS);
        });
    }, ms);
    this.pruneTimer.unref?.();
  }

  /**
   * Deletes a bounded batch of expired `quota_usage_entry` idempotency records older than
   * `retentionDays` (default 30 days, enforced minimum 7 days so weekly windows and Temporal
   * step retries are never affected).
   */
  async pruneOldUsageEntries(
    opts: {
      retentionDays?: number;
      batchSize?: number;
      now?: Date;
      manager?: EntityManager;
    } = {},
  ): Promise<number> {
    if (this.pruning) return 0;
    this.pruning = true;
    try {
      const envDays = process.env.CORTEX_QUOTA_ENTRY_RETENTION_DAYS
        ? Number.parseInt(process.env.CORTEX_QUOTA_ENTRY_RETENTION_DAYS, 10)
        : DEFAULT_QUOTA_ENTRY_RETENTION_DAYS;
      const rawDays =
        opts.retentionDays ??
        (Number.isFinite(envDays) && envDays > 0
          ? envDays
          : DEFAULT_QUOTA_ENTRY_RETENTION_DAYS);
      const retentionDays = Math.max(
        MIN_QUOTA_ENTRY_RETENTION_DAYS,
        Math.floor(rawDays),
      );
      const rawBatch = opts.batchSize ?? DEFAULT_QUOTA_PRUNE_BATCH;
      const batchSize = Math.max(
        1,
        Math.min(MAX_QUOTA_PRUNE_BATCH, Math.floor(rawBatch)),
      );
      const now = opts.now ?? this.now();
      const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
      const m = opts.manager ?? this.ds.manager;
      const deleted: unknown = await m.query(
        `DELETE FROM "quota_usage_entry"
          WHERE ctid IN (
            SELECT ctid
            FROM "quota_usage_entry"
            WHERE "created_at" < $1
            ORDER BY "created_at" ASC
            LIMIT $2
          )
          RETURNING "run_id"`,
        [cutoff, batchSize],
      );
      return Array.isArray(deleted) ? deleted.length : 0;
    } finally {
      this.pruning = false;
    }
  }

  /** Test hook for deterministic clock progression in unit and e2e tests. */
  setClock(fn: () => Date): void {
    this.clock = fn;
  }

  resetClock(): void {
    this.clock = () => new Date();
  }

  private now(): Date {
    return this.clock();
  }

  private async readRedisKeys(keys: readonly string[]): Promise<string[]> {
    if (!this.redis || keys.length === 0) return [];
    if (typeof this.redis.mget === 'function') {
      const vals = await this.redis.mget(...keys);
      return vals.map((v) => v ?? '0');
    }
    const vals = await Promise.all(keys.map((k) => this.redis!.get(k)));
    return vals.map((v) => v ?? '0');
  }

  private async invalidateUserCache(userId: number): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.del(`${CACHE_USER_KEY_PREFIX}${userId}`);
    } catch {
      // Redis cache is strictly advisory; Postgres is the source of truth.
    }
  }

  private async invalidateDepartmentCache(
    deptIds: readonly number[],
  ): Promise<void> {
    if (!this.redis) return;
    const unique = [...new Set(deptIds)];
    if (unique.length === 0) return;
    try {
      if (typeof this.redis.pipeline === 'function') {
        const pipe = this.redis.pipeline();
        for (const id of unique) pipe.incr(`${CACHE_DEPT_GEN_PREFIX}${id}`);
        await pipe.exec();
      } else {
        await Promise.all(
          unique.map((id) => this.redis!.incr(`${CACHE_DEPT_GEN_PREFIX}${id}`)),
        );
      }
    } catch {
      // Best-effort cache invalidation.
    }
  }

  private async invalidateUsageCache(
    userId: number,
    deptIds: readonly number[],
    hasTenantLimit: boolean,
  ): Promise<void> {
    if (!this.redis) return;
    const uniqueDepts = [...new Set(deptIds)];
    try {
      if (typeof this.redis.pipeline === 'function') {
        const pipe = this.redis.pipeline();
        pipe.del(`${CACHE_USER_KEY_PREFIX}${userId}`);
        for (const id of uniqueDepts) {
          pipe.incr(`${CACHE_DEPT_GEN_PREFIX}${id}`);
        }
        if (hasTenantLimit) {
          pipe.incr(CACHE_GEN_KEY);
        }
        await pipe.exec();
      } else {
        const ops: Promise<unknown>[] = [
          this.redis.del(`${CACHE_USER_KEY_PREFIX}${userId}`),
          ...uniqueDepts.map((id) =>
            this.redis!.incr(`${CACHE_DEPT_GEN_PREFIX}${id}`),
          ),
        ];
        if (hasTenantLimit) {
          ops.push(this.redis.incr(CACHE_GEN_KEY));
        }
        await Promise.all(ops);
      }
    } catch {
      // Best-effort cache invalidation.
    }
  }

  private async invalidateAllCache(): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.incr(CACHE_GEN_KEY);
    } catch {
      // Best-effort cache invalidation.
    }
  }

  private formatPolicy(row: QuotaPolicy): QuotaPolicyDto {
    return {
      sessionWindowHours: row.sessionWindowHours,
      weeklyResetDay: row.weeklyResetDay,
      weeklyResetHour: row.weeklyResetHour,
      timezone: row.timezone,
      inputWeight: Number(row.inputWeight),
      cachedInputWeight: Number(row.cachedInputWeight),
      outputWeight: Number(row.outputWeight),
      defaultSessionQuotaUnits: parseBigIntNullable(
        row.defaultSessionQuotaUnits,
      ),
      defaultWeeklyQuotaUnits: parseBigIntNullable(row.defaultWeeklyQuotaUnits),
      tenantSessionQuotaUnits: parseBigIntNullable(row.tenantSessionQuotaUnits),
      tenantWeeklyQuotaUnits: parseBigIntNullable(row.tenantWeeklyQuotaUnits),
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt.toISOString()
          : new Date(row.updatedAt).toISOString(),
    };
  }

  async getPolicyEntity(
    m: EntityManager = this.ds.manager,
  ): Promise<QuotaPolicy> {
    const repo = m.getRepository(QuotaPolicy);
    let row = await repo.findOneBy({ id: 1 });
    if (!row) {
      await m.query(
        `INSERT INTO "quota_policy" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING`,
      );
      row = (await repo.findOneBy({ id: 1 }))!;
    }
    return row;
  }

  async getPolicy(): Promise<QuotaPolicyDto> {
    return this.formatPolicy(await this.getPolicyEntity());
  }

  private async resolveModelMultiplier(
    m: EntityManager,
    model?: { provider: string; id: string },
  ): Promise<number> {
    if (!model?.provider || !model?.id) return 1.0;
    const conn = await m.getRepository(LlmConnection).findOneBy({
      id: model.provider,
    });
    const found = conn?.models?.find((x) => x.id === model.id);
    const mult = found?.costMultiplier;
    return typeof mult === 'number' && Number.isFinite(mult) && mult > 0
      ? mult
      : 1.0;
  }

  private async loadDepartmentChain(
    m: EntityManager,
    userId: number,
  ): Promise<DepartmentChainEntry[]> {
    const uRows: { departmentId: number | null }[] = await m.query(
      `SELECT "departmentId" FROM "user" WHERE id = $1`,
      [userId],
    );
    const deptId = uRows[0]?.departmentId ?? null;
    if (!deptId) return [];
    const dRows: { ancestors: number[] | null }[] = await m.query(
      `SELECT ancestors FROM departments WHERE id = $1`,
      [deptId],
    );
    const ancestorIds = dRows[0]?.ancestors?.length
      ? dRows[0].ancestors
      : [deptId];
    const rows: {
      id: number;
      name: string;
      session_quota_units: string | null;
      weekly_quota_units: string | null;
    }[] = await m.query(
      `SELECT id, name, session_quota_units, weekly_quota_units
         FROM departments
        WHERE id = ANY($1::int[])`,
      [ancestorIds],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    // Leaf-to-root order (closest department first)
    const out: DepartmentChainEntry[] = [];
    for (let i = ancestorIds.length - 1; i >= 0; i -= 1) {
      const r = byId.get(ancestorIds[i]!);
      if (r) {
        out.push({
          id: r.id,
          name: r.name,
          sessionQuotaUnits: parseBigIntNullable(r.session_quota_units),
          weeklyQuotaUnits: parseBigIntNullable(r.weekly_quota_units),
        });
      }
    }
    return out;
  }

  private async loadActiveWindows(
    m: EntityManager,
    pairs: readonly { scopeType: QuotaScope; scopeId: number }[],
  ): Promise<Map<string, ActiveWindowSnapshot>> {
    if (pairs.length === 0) return new Map();
    const scopeTypes = pairs.map((p) => p.scopeType);
    const scopeIds = pairs.map((p) => String(p.scopeId));
    const rows: QuotaUsageWindowRow[] = await m.query(
      `SELECT w.scope_type, w.scope_id, w.window_kind, w.window_start, w.window_end, w.used_units, w.bonus_units
         FROM quota_usage_window w
         JOIN unnest($1::varchar[], $2::bigint[]) AS k(st, sid)
           ON w.scope_type = k.st AND w.scope_id = k.sid`,
      [scopeTypes, scopeIds],
    );
    return rowsToWindowMap(rows);
  }

  async resolveEffectiveLimits(
    m: EntityManager,
    userId: number,
    now: Date = this.now(),
    preloaded?: Pick<PreloadedQuotaContext, 'policy' | 'departments'>,
  ): Promise<EffectiveLimitsResult> {
    const policy =
      preloaded?.policy ?? this.formatPolicy(await this.getPolicyEntity(m));

    const roleRows: {
      sessionMax: string | null;
      weeklyMax: string | null;
    }[] = await m.query(
      `SELECT MAX(r.session_quota_units) AS "sessionMax",
              MAX(r.weekly_quota_units)  AS "weeklyMax"
         FROM ${EFFECTIVE_USER_ROLE} e
         JOIN "role" r ON r.id = e."roleId"
        WHERE e."userId" = $1`,
      [userId],
    );
    const roleMaxSession = parseBigIntNullable(roleRows[0]?.sessionMax);
    const roleMaxWeekly = parseBigIntNullable(roleRows[0]?.weeklyMax);

    const overrideRow = await m
      .getRepository(UserQuotaOverride)
      .findOneBy({ userId });
    const overrideActive = Boolean(
      overrideRow &&
        (overrideRow.expiresAt === null ||
          overrideRow.expiresAt.getTime() > now.getTime()),
    );
    const activeSessionOverride = overrideActive
      ? parseBigIntNullable(overrideRow!.sessionQuotaUnits)
      : null;
    const activeWeeklyOverride = overrideActive
      ? parseBigIntNullable(overrideRow!.weeklyQuotaUnits)
      : null;

    const departments =
      preloaded?.departments ?? (await this.loadDepartmentChain(m, userId));

    return {
      policy,
      user: {
        sessionLimit: resolveUserEffectiveLimit(
          activeSessionOverride,
          roleMaxSession,
          policy.defaultSessionQuotaUnits,
        ),
        weeklyLimit: resolveUserEffectiveLimit(
          activeWeeklyOverride,
          roleMaxWeekly,
          policy.defaultWeeklyQuotaUnits,
        ),
        roleMaxSession,
        roleMaxWeekly,
        override: overrideRow
          ? {
              sessionQuotaUnits: parseBigIntNullable(
                overrideRow.sessionQuotaUnits,
              ),
              weeklyQuotaUnits: parseBigIntNullable(
                overrideRow.weeklyQuotaUnits,
              ),
              expiresAt: overrideRow.expiresAt
                ? overrideRow.expiresAt.toISOString()
                : null,
              note: overrideRow.note,
              updatedBy: overrideRow.updatedBy,
              updatedAt:
                overrideRow.updatedAt instanceof Date
                  ? overrideRow.updatedAt.toISOString()
                  : new Date(overrideRow.updatedAt).toISOString(),
              active: overrideActive,
            }
          : null,
      },
      departments,
      tenant: {
        sessionLimit: policy.tenantSessionQuotaUnits,
        weeklyLimit: policy.tenantWeeklyQuotaUnits,
      },
    };
  }

  private async evaluateUserInternal(
    m: EntityManager,
    userId: number,
    model?: { provider: string; id: string },
    now: Date = this.now(),
    preloaded?: PreloadedQuotaContext,
  ): Promise<{
    effective: EffectiveLimitsResult;
    verdict: QuotaCheckVerdict;
    userSession: QuotaWindowState;
    userWeekly: QuotaWindowState;
    departmentSummaries: DepartmentQuotaSummary[];
    tenantSession: QuotaWindowState;
    tenantWeekly: QuotaWindowState;
    weights: QuotaWeights;
  }> {
    const effective = await this.resolveEffectiveLimits(m, userId, now, {
      policy: preloaded?.policy,
      departments: preloaded?.departments,
    });
    const { policy } = effective;
    const week = resolveWeeklyWindow(
      now,
      policy.weeklyResetDay,
      policy.weeklyResetHour,
      policy.timezone,
    );
    const fallbackSessionReset = resolveSessionWindowBounds(
      now,
      policy.sessionWindowHours,
    ).windowEnd.toISOString();
    const modelMultiplier =
      preloaded?.modelMultiplier ??
      (await this.resolveModelMultiplier(m, model));
    const weights: QuotaWeights = {
      input: policy.inputWeight,
      cachedInput: policy.cachedInputWeight,
      output: policy.outputWeight,
      modelMultiplier,
    };

    const pairs: { scopeType: QuotaScope; scopeId: number }[] = [
      { scopeType: 'tenant', scopeId: 1 },
      { scopeType: 'user', scopeId: userId },
      ...effective.departments.map((d) => ({
        scopeType: 'department' as const,
        scopeId: d.id,
      })),
    ];
    const windows =
      preloaded?.windows ?? (await this.loadActiveWindows(m, pairs));
    const getWin = (
      scope: QuotaScope,
      scopeId: number,
      kind: QuotaWindowKind,
    ) => windows.get(`${scope}:${scopeId}:${kind}`);

    const userSession = evaluateWindowState(
      'session',
      effective.user.sessionLimit,
      getWin('user', userId, 'session'),
      now,
      week,
    );
    const userWeekly = evaluateWindowState(
      'weekly',
      effective.user.weeklyLimit,
      getWin('user', userId, 'weekly'),
      now,
      week,
    );

    const tenantSession = evaluateWindowState(
      'session',
      effective.tenant.sessionLimit,
      getWin('tenant', 1, 'session'),
      now,
      week,
    );
    const tenantWeekly = evaluateWindowState(
      'weekly',
      effective.tenant.weeklyLimit,
      getWin('tenant', 1, 'weekly'),
      now,
      week,
    );

    const candidates: QuotaCandidate[] = [
      { scope: 'user', scopeId: userId, window: 'session', state: userSession },
      { scope: 'user', scopeId: userId, window: 'weekly', state: userWeekly },
      { scope: 'tenant', scopeId: 1, window: 'session', state: tenantSession },
      { scope: 'tenant', scopeId: 1, window: 'weekly', state: tenantWeekly },
    ];

    const departmentSummaries: DepartmentQuotaSummary[] = [];
    for (const d of effective.departments) {
      const ds = evaluateWindowState(
        'session',
        d.sessionQuotaUnits,
        getWin('department', d.id, 'session'),
        now,
        week,
      );
      const dw = evaluateWindowState(
        'weekly',
        d.weeklyQuotaUnits,
        getWin('department', d.id, 'weekly'),
        now,
        week,
      );
      candidates.push(
        {
          scope: 'department',
          scopeId: d.id,
          window: 'session',
          state: ds,
          departmentName: d.name,
        },
        {
          scope: 'department',
          scopeId: d.id,
          window: 'weekly',
          state: dw,
          departmentName: d.name,
        },
      );
      departmentSummaries.push({
        departmentId: d.id,
        departmentName: d.name,
        session: ds,
        weekly: dw,
      });
    }

    const verdict = evaluateHierarchy(
      candidates,
      weights,
      fallbackSessionReset,
    );
    return {
      effective,
      verdict,
      userSession,
      userWeekly,
      departmentSummaries,
      tenantSession,
      tenantWeekly,
      weights,
    };
  }

  /** Checks all applicable quota windows for `userId` and returns either a budget for JWT or exhaustion detail. */
  async checkForRun(
    m: EntityManager,
    userId: number,
    model?: { provider: string; id: string },
    now: Date = this.now(),
    preloaded?: PreloadedQuotaContext,
  ): Promise<QuotaCheckVerdict> {
    const res = await this.evaluateUserInternal(
      m,
      userId,
      model,
      now,
      preloaded,
    );
    return res.verdict;
  }

  /**
   * Idempotently records weighted token usage for `(runId, stepId)` inside a single transaction
   * with deterministic window lock ordering (`tenant < department(id asc) < user`).
   */
  async recordUsage(
    runId: string,
    req: ReportUsageRequest,
    now: Date = this.now(),
  ): Promise<ReportUsageResponse> {
    const out = await this.ds.transaction(async (m) => {
      const grant = await m.getRepository(RunGrant).findOneBy({ runId });
      if (!grant) {
        throw new InternalError(404, 'not_found', `unknown run ${runId}`);
      }
      const userId = grant.userId;
      const policy = this.formatPolicy(await this.getPolicyEntity(m));
      const modelMultiplier = await this.resolveModelMultiplier(m, req.model);
      const weights: QuotaWeights = {
        input: policy.inputWeight,
        cachedInput: policy.cachedInputWeight,
        output: policy.outputWeight,
        modelMultiplier,
      };
      const units = computeWeightedUnits(req, weights);
      const departments = await this.loadDepartmentChain(m, userId);
      const deptIds = departments.map((d) => d.id);

      const inserted: { weighted_units: string }[] = await m.query(
        `INSERT INTO "quota_usage_entry"
           ("run_id", "step_id", "user_id", "department_ids", "model_provider", "model_id",
            "input_tokens", "cached_input_tokens", "output_tokens", "weighted_units")
         VALUES ($1, $2, $3, $4::int[], $5, $6, $7, $8, $9, $10)
         ON CONFLICT ("run_id", "step_id") DO NOTHING
         RETURNING "weighted_units"`,
        [
          runId,
          req.stepId,
          userId,
          deptIds,
          req.model.provider,
          req.model.id,
          req.inputTokens,
          req.cachedInputTokens ?? 0,
          req.outputTokens,
          String(units),
        ],
      );

      if (inserted.length === 0) {
        // Idempotent duplicate delivery: do NOT deduct again.
        const existing: { weighted_units: string }[] = await m.query(
          `SELECT "weighted_units" FROM "quota_usage_entry" WHERE "run_id" = $1 AND "step_id" = $2`,
          [runId, req.stepId],
        );
        const prevUnits = Number(existing[0]?.weighted_units ?? units);
        const verdict = await this.checkForRun(m, userId, req.model, now, {
          policy,
          departments,
          modelMultiplier,
        });
        return {
          userId,
          changed: false,
          hasTenantLimit:
            policy.tenantSessionQuotaUnits !== null ||
            policy.tenantWeeklyQuotaUnits !== null,
          response: {
            unitsCharged: prevUnits,
            exhausted: verdict.exhausted,
            ...(verdict.budget ? { quota: verdict.budget } : {}),
            ...(verdict.exceeded ? { exceeded: verdict.exceeded } : {}),
          } satisfies ReportUsageResponse,
        };
      }

      let preloadedWindows: Map<string, ActiveWindowSnapshot> | undefined;
      if (units > 0) {
        const sessionBounds = resolveSessionWindowBounds(
          now,
          policy.sessionWindowHours,
        );
        const weeklyBounds = resolveWeeklyWindow(
          now,
          policy.weeklyResetDay,
          policy.weeklyResetHour,
          policy.timezone,
        );

        const rawKeys: WindowLockKey[] = [
          { scopeType: 'tenant', scopeId: 1, windowKind: 'session' },
          { scopeType: 'tenant', scopeId: 1, windowKind: 'weekly' },
          { scopeType: 'user', scopeId: userId, windowKind: 'session' },
          { scopeType: 'user', scopeId: userId, windowKind: 'weekly' },
          ...deptIds.flatMap((id): WindowLockKey[] => [
            { scopeType: 'department', scopeId: id, windowKind: 'session' },
            { scopeType: 'department', scopeId: id, windowKind: 'weekly' },
          ]),
        ];
        const sortedKeys = sortWindowLockKeys(rawKeys);

        const scopeTypes = sortedKeys.map((k) => k.scopeType);
        const scopeIds = sortedKeys.map((k) => String(k.scopeId));
        const windowKinds = sortedKeys.map((k) => k.windowKind);
        const windowStarts = sortedKeys.map((k) =>
          k.windowKind === 'session'
            ? sessionBounds.windowStart
            : weeklyBounds.windowStart,
        );
        const windowEnds = sortedKeys.map((k) =>
          k.windowKind === 'session'
            ? sessionBounds.windowEnd
            : weeklyBounds.windowEnd,
        );
        const unitsArr = sortedKeys.map(() => String(units));

        const updatedRows: QuotaUsageWindowRow[] = await m.query(
          `INSERT INTO "quota_usage_window"
             ("scope_type", "scope_id", "window_kind", "window_start", "window_end", "used_units", "bonus_units", "updated_at")
           SELECT v.scope_type, v.scope_id, v.window_kind, v.window_start, v.window_end, v.used_units, 0, $7
             FROM unnest(
               $1::varchar[],
               $2::bigint[],
               $3::varchar[],
               $4::timestamptz[],
               $5::timestamptz[],
               $6::bigint[]
             ) WITH ORDINALITY AS v(scope_type, scope_id, window_kind, window_start, window_end, used_units, ord)
           ORDER BY v.ord ASC
           ON CONFLICT ("scope_type", "scope_id", "window_kind") DO UPDATE SET
             "window_start" = CASE
               WHEN $7 >= "quota_usage_window"."window_end" THEN EXCLUDED."window_start"
               ELSE "quota_usage_window"."window_start"
             END,
             "window_end" = CASE
               WHEN $7 >= "quota_usage_window"."window_end" THEN EXCLUDED."window_end"
               ELSE "quota_usage_window"."window_end"
             END,
             "used_units" = CASE
               WHEN $7 >= "quota_usage_window"."window_end" THEN EXCLUDED."used_units"
               ELSE "quota_usage_window"."used_units" + EXCLUDED."used_units"
             END,
             "bonus_units" = CASE
               WHEN $7 >= "quota_usage_window"."window_end" THEN 0
               ELSE "quota_usage_window"."bonus_units"
             END,
             "updated_at" = $7
           RETURNING "scope_type", "scope_id", "window_kind", "window_start", "window_end", "used_units", "bonus_units"`,
          [
            scopeTypes,
            scopeIds,
            windowKinds,
            windowStarts,
            windowEnds,
            unitsArr,
            now,
          ],
        );
        preloadedWindows = rowsToWindowMap(updatedRows);
      }

      const verdict = await this.checkForRun(m, userId, req.model, now, {
        policy,
        departments,
        modelMultiplier,
        windows: preloadedWindows,
      });
      return {
        userId,
        changed: true,
        deptIds,
        hasTenantLimit:
          policy.tenantSessionQuotaUnits !== null ||
          policy.tenantWeeklyQuotaUnits !== null,
        response: {
          unitsCharged: units,
          exhausted: verdict.exhausted,
          ...(verdict.budget ? { quota: verdict.budget } : {}),
          ...(verdict.exceeded ? { exceeded: verdict.exceeded } : {}),
        } satisfies ReportUsageResponse,
      };
    });

    if (out.changed) {
      await this.invalidateUsageCache(
        out.userId,
        out.deptIds ?? [],
        out.hasTenantLimit,
      );
    }
    return out.response;
  }

  /** Builds user-facing `GET /api/v1/me/quotas` snapshot (with optional 15s Redis read-through cache). */
  async getUserSnapshot(
    userId: number,
    customNow?: Date,
  ): Promise<UserQuotaSnapshot> {
    const useCache = !customNow && Boolean(this.redis);
    const cacheKey = `${CACHE_USER_KEY_PREFIX}${userId}`;
    if (useCache && this.redis) {
      try {
        const cached = await this.redis.get(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached) as CachedUserSnapshotEnvelope;
          if (
            parsed &&
            parsed.snapshot &&
            typeof parsed.tenantGen === 'string'
          ) {
            const deptIds = Object.keys(parsed.deptGens ?? {});
            const genKeys = [
              CACHE_GEN_KEY,
              ...deptIds.map((id) => `${CACHE_DEPT_GEN_PREFIX}${id}`),
            ];
            const currentGens = await this.readRedisKeys(genKeys);
            const tenantMatches = currentGens[0] === parsed.tenantGen;
            const deptsMatch = deptIds.every(
              (id, idx) => currentGens[idx + 1] === parsed.deptGens[id],
            );
            if (tenantMatches && deptsMatch) {
              return parsed.snapshot;
            }
          }
        }
      } catch {
        // Fall through to Postgres
      }
    }

    const now = customNow ?? this.now();
    const evalRes = await this.evaluateUserInternal(
      this.ds.manager,
      userId,
      undefined,
      now,
    );
    const snapshot = this.buildSnapshot(evalRes);

    if (useCache && this.redis) {
      try {
        const deptIds = evalRes.effective.departments.map((d) => String(d.id));
        const genKeys = [
          CACHE_GEN_KEY,
          ...deptIds.map((id) => `${CACHE_DEPT_GEN_PREFIX}${id}`),
        ];
        const currentGens = await this.readRedisKeys(genKeys);
        const deptGens: Record<string, string> = {};
        for (let i = 0; i < deptIds.length; i += 1) {
          deptGens[deptIds[i]!] = currentGens[i + 1] ?? '0';
        }
        const envelope: CachedUserSnapshotEnvelope = {
          tenantGen: currentGens[0] ?? '0',
          deptGens,
          snapshot,
        };
        await this.redis.set(
          cacheKey,
          JSON.stringify(envelope),
          'EX',
          CACHE_TTL_SEC,
        );
      } catch {
        // Ignore Redis errors
      }
    }
    return snapshot;
  }

  private buildSnapshot(
    evalRes: Awaited<ReturnType<QuotasService['evaluateUserInternal']>>,
  ): UserQuotaSnapshot {
    const {
      effective,
      verdict,
      userSession,
      userWeekly,
      departmentSummaries,
      tenantSession,
      tenantWeekly,
    } = evalRes;
    const limitedDepts = departmentSummaries.filter(
      (d) => d.session.limit !== null || d.weekly.limit !== null,
    );
    const department =
      [...limitedDepts].sort((a, b) => {
        const aMax = Math.max(a.session.percent ?? -1, a.weekly.percent ?? -1);
        const bMax = Math.max(b.session.percent ?? -1, b.weekly.percent ?? -1);
        if (bMax !== aMax) return bMax - aMax;
        const aRem = Math.min(
          a.session.remaining ?? Number.MAX_SAFE_INTEGER,
          a.weekly.remaining ?? Number.MAX_SAFE_INTEGER,
        );
        const bRem = Math.min(
          b.session.remaining ?? Number.MAX_SAFE_INTEGER,
          b.weekly.remaining ?? Number.MAX_SAFE_INTEGER,
        );
        return aRem - bRem;
      })[0] ?? null;

    const tenant =
      effective.tenant.sessionLimit !== null ||
      effective.tenant.weeklyLimit !== null
        ? { session: tenantSession, weekly: tenantWeekly }
        : null;

    return {
      sessionWindowHours: effective.policy.sessionWindowHours,
      timezone: effective.policy.timezone,
      session: userSession,
      weekly: userWeekly,
      department,
      tenant,
      blocked: verdict.exhausted,
      blockedBy: verdict.exceeded ?? null,
    };
  }

  // =========================================================================
  // Admin Operations (all audited in the same DB transaction)
  // =========================================================================

  private assertNullableUnits(
    value: number | null | undefined,
    field: string,
  ): void {
    if (value === undefined || value === null) return;
    if (!Number.isInteger(value) || value < 0 || value > MAX_QUOTA_UNITS) {
      throw new BadRequestException({
        code: 'invalid_quota_value',
        message: `${field} must be an integer between 0 and ${MAX_QUOTA_UNITS} or null`,
      });
    }
  }

  async updatePolicy(
    actor: string,
    input: UpdateQuotaPolicyInput,
  ): Promise<QuotaPolicyDto> {
    if (
      input.sessionWindowHours !== undefined &&
      (!Number.isInteger(input.sessionWindowHours) ||
        input.sessionWindowHours < 1 ||
        input.sessionWindowHours > 72)
    ) {
      throw new BadRequestException({
        code: 'invalid_quota_policy',
        message: 'sessionWindowHours must be an integer between 1 and 72',
      });
    }
    if (
      input.weeklyResetDay !== undefined &&
      (!Number.isInteger(input.weeklyResetDay) ||
        input.weeklyResetDay < 1 ||
        input.weeklyResetDay > 7)
    ) {
      throw new BadRequestException({
        code: 'invalid_quota_policy',
        message: 'weeklyResetDay must be an integer between 1 and 7',
      });
    }
    if (
      input.weeklyResetHour !== undefined &&
      (!Number.isInteger(input.weeklyResetHour) ||
        input.weeklyResetHour < 0 ||
        input.weeklyResetHour > 23)
    ) {
      throw new BadRequestException({
        code: 'invalid_quota_policy',
        message: 'weeklyResetHour must be an integer between 0 and 23',
      });
    }
    if (input.timezone !== undefined && !isValidIanaTimezone(input.timezone)) {
      throw new BadRequestException({
        code: 'invalid_timezone',
        message: `invalid IANA timezone: ${input.timezone}`,
      });
    }
    for (const [k, v] of [
      ['inputWeight', input.inputWeight],
      ['cachedInputWeight', input.cachedInputWeight],
      ['outputWeight', input.outputWeight],
    ] as const) {
      if (
        v !== undefined &&
        (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 10)
      ) {
        throw new BadRequestException({
          code: 'invalid_quota_policy',
          message: `${k} must be a number between 0 and 10`,
        });
      }
    }
    this.assertNullableUnits(
      input.defaultSessionQuotaUnits,
      'defaultSessionQuotaUnits',
    );
    this.assertNullableUnits(
      input.defaultWeeklyQuotaUnits,
      'defaultWeeklyQuotaUnits',
    );
    this.assertNullableUnits(
      input.tenantSessionQuotaUnits,
      'tenantSessionQuotaUnits',
    );
    this.assertNullableUnits(
      input.tenantWeeklyQuotaUnits,
      'tenantWeeklyQuotaUnits',
    );

    const saved = await this.ds.transaction(async (m) => {
      const row = await this.getPolicyEntity(m);
      const before = this.formatPolicy(row);

      if (input.sessionWindowHours !== undefined)
        row.sessionWindowHours = input.sessionWindowHours;
      if (input.weeklyResetDay !== undefined)
        row.weeklyResetDay = input.weeklyResetDay;
      if (input.weeklyResetHour !== undefined)
        row.weeklyResetHour = input.weeklyResetHour;
      if (input.timezone !== undefined) row.timezone = input.timezone;
      if (input.inputWeight !== undefined) row.inputWeight = input.inputWeight;
      if (input.cachedInputWeight !== undefined)
        row.cachedInputWeight = input.cachedInputWeight;
      if (input.outputWeight !== undefined)
        row.outputWeight = input.outputWeight;
      if (input.defaultSessionQuotaUnits !== undefined) {
        row.defaultSessionQuotaUnits =
          input.defaultSessionQuotaUnits === null
            ? null
            : String(input.defaultSessionQuotaUnits);
      }
      if (input.defaultWeeklyQuotaUnits !== undefined) {
        row.defaultWeeklyQuotaUnits =
          input.defaultWeeklyQuotaUnits === null
            ? null
            : String(input.defaultWeeklyQuotaUnits);
      }
      if (input.tenantSessionQuotaUnits !== undefined) {
        row.tenantSessionQuotaUnits =
          input.tenantSessionQuotaUnits === null
            ? null
            : String(input.tenantSessionQuotaUnits);
      }
      if (input.tenantWeeklyQuotaUnits !== undefined) {
        row.tenantWeeklyQuotaUnits =
          input.tenantWeeklyQuotaUnits === null
            ? null
            : String(input.tenantWeeklyQuotaUnits);
      }

      const persisted = await m.getRepository(QuotaPolicy).save(row);
      const after = this.formatPolicy(persisted);
      await this.policyVersion.bump(m);
      await this.audit.record(m, {
        actor,
        action: 'quota.policy.updated',
        subjectType: 'quota_policy',
        subjectId: 'tenant',
        details: { before, after },
      });
      return after;
    });

    await this.invalidateAllCache();
    return saved;
  }

  async updateRoleLimits(
    actor: string,
    roleId: number,
    input: UpdateRoleLimitsInput,
  ): Promise<{
    id: number;
    name: string;
    maxSteps: number;
    maxTokens: number;
    maxRunSeconds: number;
    sessionQuotaUnits: number | null;
    weeklyQuotaUnits: number | null;
  }> {
    if (
      input.maxSteps !== undefined &&
      (!Number.isInteger(input.maxSteps) ||
        input.maxSteps < 1 ||
        input.maxSteps > 10_000)
    ) {
      throw new BadRequestException({
        code: 'invalid_role_limits',
        message: 'maxSteps must be an integer between 1 and 10000',
      });
    }
    if (
      input.maxTokens !== undefined &&
      (!Number.isInteger(input.maxTokens) ||
        input.maxTokens < 1_000 ||
        input.maxTokens > 1_000_000_000)
    ) {
      throw new BadRequestException({
        code: 'invalid_role_limits',
        message: 'maxTokens must be an integer between 1000 and 1000000000',
      });
    }
    if (
      input.maxRunSeconds !== undefined &&
      (!Number.isInteger(input.maxRunSeconds) ||
        input.maxRunSeconds < 10 ||
        input.maxRunSeconds > 86_400)
    ) {
      throw new BadRequestException({
        code: 'invalid_role_limits',
        message: 'maxRunSeconds must be an integer between 10 and 86400',
      });
    }
    this.assertNullableUnits(input.sessionQuotaUnits, 'sessionQuotaUnits');
    this.assertNullableUnits(input.weeklyQuotaUnits, 'weeklyQuotaUnits');

    const result = await this.ds.transaction(async (m) => {
      const repo = m.getRepository(RoleEntity);
      const role = await repo.findOneBy({ id: roleId });
      if (!role) {
        throw new NotFoundException({
          code: 'role_not_found',
          message: `role ${roleId} not found`,
        });
      }
      const before = {
        maxSteps: role.maxSteps,
        maxTokens: role.maxTokens,
        maxRunSeconds: role.maxRunSeconds,
        sessionQuotaUnits: parseBigIntNullable(role.sessionQuotaUnits),
        weeklyQuotaUnits: parseBigIntNullable(role.weeklyQuotaUnits),
      };

      if (input.maxSteps !== undefined) role.maxSteps = input.maxSteps;
      if (input.maxTokens !== undefined) role.maxTokens = input.maxTokens;
      if (input.maxRunSeconds !== undefined)
        role.maxRunSeconds = input.maxRunSeconds;
      if (input.sessionQuotaUnits !== undefined) {
        role.sessionQuotaUnits =
          input.sessionQuotaUnits === null
            ? null
            : String(input.sessionQuotaUnits);
      }
      if (input.weeklyQuotaUnits !== undefined) {
        role.weeklyQuotaUnits =
          input.weeklyQuotaUnits === null
            ? null
            : String(input.weeklyQuotaUnits);
      }

      const saved = await repo.save(role);
      const after = {
        maxSteps: saved.maxSteps,
        maxTokens: saved.maxTokens,
        maxRunSeconds: saved.maxRunSeconds,
        sessionQuotaUnits: parseBigIntNullable(saved.sessionQuotaUnits),
        weeklyQuotaUnits: parseBigIntNullable(saved.weeklyQuotaUnits),
      };
      await this.policyVersion.bump(m);
      await this.audit.record(m, {
        actor,
        action: 'role.limits.updated',
        subjectType: 'role',
        subjectId: String(role.id),
        details: { roleName: role.name, before, after },
      });
      return { id: saved.id, name: saved.name, ...after };
    });

    await this.invalidateAllCache();
    return result;
  }

  async getDepartmentQuotas(
    departmentId: number,
    now: Date = this.now(),
  ): Promise<AdminDepartmentQuotasResponse> {
    const m = this.ds.manager;
    const rows: {
      id: number;
      name: string;
      ancestors: number[] | null;
      session_quota_units: string | null;
      weekly_quota_units: string | null;
    }[] = await m.query(
      `SELECT id, name, ancestors, session_quota_units, weekly_quota_units
         FROM departments WHERE id = $1`,
      [departmentId],
    );
    const dept = rows[0];
    if (!dept) {
      throw new NotFoundException({
        code: 'department_not_found',
        message: `department ${departmentId} not found`,
      });
    }
    const policy = this.formatPolicy(await this.getPolicyEntity(m));
    const week = resolveWeeklyWindow(
      now,
      policy.weeklyResetDay,
      policy.weeklyResetHour,
      policy.timezone,
    );
    const ancestorIds = dept.ancestors?.length ? dept.ancestors : [dept.id];
    const ancRows: {
      id: number;
      name: string;
      session_quota_units: string | null;
      weekly_quota_units: string | null;
    }[] = await m.query(
      `SELECT id, name, session_quota_units, weekly_quota_units
         FROM departments WHERE id = ANY($1::int[])`,
      [ancestorIds],
    );
    const byId = new Map(ancRows.map((r) => [r.id, r]));
    const windows = await this.loadActiveWindows(
      m,
      ancestorIds.map((id) => ({ scopeType: 'department', scopeId: id })),
    );

    const buildSummary = (id: number): DepartmentQuotaSummary => {
      const r = byId.get(id)!;
      return {
        departmentId: r.id,
        departmentName: r.name,
        session: evaluateWindowState(
          'session',
          parseBigIntNullable(r.session_quota_units),
          windows.get(`department:${r.id}:session`),
          now,
          week,
        ),
        weekly: evaluateWindowState(
          'weekly',
          parseBigIntNullable(r.weekly_quota_units),
          windows.get(`department:${r.id}:weekly`),
          now,
          week,
        ),
      };
    };

    const selfSummary = buildSummary(dept.id);
    const ancestors = ancestorIds
      .filter((id) => id !== dept.id && byId.has(id))
      .reverse()
      .map(buildSummary);

    return {
      departmentId: dept.id,
      departmentName: dept.name,
      sessionQuotaUnits: parseBigIntNullable(dept.session_quota_units),
      weeklyQuotaUnits: parseBigIntNullable(dept.weekly_quota_units),
      session: selfSummary.session,
      weekly: selfSummary.weekly,
      ancestors,
    };
  }

  async updateDepartmentQuotas(
    actor: string,
    departmentId: number,
    input: {
      sessionQuotaUnits?: number | null;
      weeklyQuotaUnits?: number | null;
    },
  ): Promise<AdminDepartmentQuotasResponse> {
    this.assertNullableUnits(input.sessionQuotaUnits, 'sessionQuotaUnits');
    this.assertNullableUnits(input.weeklyQuotaUnits, 'weeklyQuotaUnits');

    await this.ds.transaction(async (m) => {
      const repo = m.getRepository(Department);
      const dept = await repo.findOneBy({ id: departmentId });
      if (!dept) {
        throw new NotFoundException({
          code: 'department_not_found',
          message: `department ${departmentId} not found`,
        });
      }
      const before = {
        sessionQuotaUnits: parseBigIntNullable(dept.sessionQuotaUnits),
        weeklyQuotaUnits: parseBigIntNullable(dept.weeklyQuotaUnits),
      };
      if (input.sessionQuotaUnits !== undefined) {
        dept.sessionQuotaUnits =
          input.sessionQuotaUnits === null
            ? null
            : String(input.sessionQuotaUnits);
      }
      if (input.weeklyQuotaUnits !== undefined) {
        dept.weeklyQuotaUnits =
          input.weeklyQuotaUnits === null
            ? null
            : String(input.weeklyQuotaUnits);
      }
      const saved = await repo.save(dept);
      await this.audit.record(m, {
        actor,
        action: 'department.quotas.updated',
        subjectType: 'department',
        subjectId: String(departmentId),
        details: {
          departmentName: dept.name,
          before,
          after: {
            sessionQuotaUnits: parseBigIntNullable(saved.sessionQuotaUnits),
            weeklyQuotaUnits: parseBigIntNullable(saved.weeklyQuotaUnits),
          },
        },
      });
    });

    await this.invalidateDepartmentCache([departmentId]);
    return this.getDepartmentQuotas(departmentId);
  }

  async getAdminUserQuotas(
    userId: number,
    now: Date = this.now(),
  ): Promise<AdminUserQuotasResponse> {
    const exists = await this.ds.getRepository(User).findOneBy({ id: userId });
    if (!exists) {
      throw new NotFoundException({
        code: 'user_not_found',
        message: `user ${userId} not found`,
      });
    }
    const evalRes = await this.evaluateUserInternal(
      this.ds.manager,
      userId,
      undefined,
      now,
    );
    return {
      userId,
      snapshot: this.buildSnapshot(evalRes),
      effective: evalRes.effective,
      departments: evalRes.departmentSummaries,
    };
  }

  async setUserOverride(
    actor: string,
    userId: number,
    input: {
      sessionQuotaUnits?: number | null;
      weeklyQuotaUnits?: number | null;
      expiresAt?: string | null;
      note?: string | null;
    },
  ): Promise<AdminUserQuotasResponse> {
    this.assertNullableUnits(input.sessionQuotaUnits, 'sessionQuotaUnits');
    this.assertNullableUnits(input.weeklyQuotaUnits, 'weeklyQuotaUnits');
    let expiresAt: Date | null = null;
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      expiresAt = new Date(input.expiresAt);
      if (Number.isNaN(expiresAt.getTime())) {
        throw new BadRequestException({
          code: 'invalid_expires_at',
          message: 'expiresAt must be a valid ISO timestamp or null',
        });
      }
    }

    await this.ds.transaction(async (m) => {
      const user = await m.getRepository(User).findOneBy({ id: userId });
      if (!user) {
        throw new NotFoundException({
          code: 'user_not_found',
          message: `user ${userId} not found`,
        });
      }
      const repo = m.getRepository(UserQuotaOverride);
      const existing = await repo.findOneBy({ userId });
      const before = existing
        ? {
            sessionQuotaUnits: parseBigIntNullable(existing.sessionQuotaUnits),
            weeklyQuotaUnits: parseBigIntNullable(existing.weeklyQuotaUnits),
            expiresAt: existing.expiresAt?.toISOString() ?? null,
            note: existing.note,
          }
        : null;

      const next: Partial<UserQuotaOverride> = {
        userId,
        sessionQuotaUnits:
          input.sessionQuotaUnits !== undefined
            ? input.sessionQuotaUnits === null
              ? null
              : String(input.sessionQuotaUnits)
            : (existing?.sessionQuotaUnits ?? null),
        weeklyQuotaUnits:
          input.weeklyQuotaUnits !== undefined
            ? input.weeklyQuotaUnits === null
              ? null
              : String(input.weeklyQuotaUnits)
            : (existing?.weeklyQuotaUnits ?? null),
        expiresAt:
          input.expiresAt !== undefined
            ? expiresAt
            : (existing?.expiresAt ?? null),
        note:
          input.note !== undefined
            ? (input.note?.slice(0, 1000) ?? null)
            : (existing?.note ?? null),
        updatedBy: actor,
      };
      await repo.save(next);
      await this.audit.record(m, {
        actor,
        action: 'user.quota_override.updated',
        subjectType: 'user',
        subjectId: String(userId),
        reason: next.note ?? null,
        details: {
          before,
          after: {
            sessionQuotaUnits: parseBigIntNullable(next.sessionQuotaUnits),
            weeklyQuotaUnits: parseBigIntNullable(next.weeklyQuotaUnits),
            expiresAt: next.expiresAt?.toISOString() ?? null,
            note: next.note ?? null,
          },
        },
      });
    });

    await this.invalidateUserCache(userId);
    return this.getAdminUserQuotas(userId);
  }

  async deleteUserOverride(
    actor: string,
    userId: number,
    reason?: string | null,
  ): Promise<AdminUserQuotasResponse> {
    await this.ds.transaction(async (m) => {
      const user = await m.getRepository(User).findOneBy({ id: userId });
      if (!user) {
        throw new NotFoundException({
          code: 'user_not_found',
          message: `user ${userId} not found`,
        });
      }
      const repo = m.getRepository(UserQuotaOverride);
      const existing = await repo.findOneBy({ userId });
      if (existing) {
        await repo.delete({ userId });
        await this.audit.record(m, {
          actor,
          action: 'user.quota_override.deleted',
          subjectType: 'user',
          subjectId: String(userId),
          reason: reason ?? null,
          details: {
            before: {
              sessionQuotaUnits: parseBigIntNullable(
                existing.sessionQuotaUnits,
              ),
              weeklyQuotaUnits: parseBigIntNullable(existing.weeklyQuotaUnits),
              expiresAt: existing.expiresAt?.toISOString() ?? null,
              note: existing.note,
            },
          },
        });
      }
    });

    await this.invalidateUserCache(userId);
    return this.getAdminUserQuotas(userId);
  }

  async resetWindow(
    actor: string,
    scopeType: 'user' | 'department',
    scopeId: number,
    windowKind: QuotaWindowKind,
    reason: string,
  ): Promise<void> {
    const trimmedReason = reason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException({
        code: 'reason_required',
        message: 'reason is required for quota reset',
      });
    }
    await this.ds.transaction(async (m) => {
      if (scopeType === 'user') {
        const u = await m.getRepository(User).findOneBy({ id: scopeId });
        if (!u) {
          throw new NotFoundException({
            code: 'user_not_found',
            message: `user ${scopeId} not found`,
          });
        }
      } else {
        const d = await m.getRepository(Department).findOneBy({ id: scopeId });
        if (!d) {
          throw new NotFoundException({
            code: 'department_not_found',
            message: `department ${scopeId} not found`,
          });
        }
      }
      await m.query(
        `DELETE FROM "quota_usage_window"
          WHERE "scope_type" = $1 AND "scope_id" = $2 AND "window_kind" = $3`,
        [scopeType, String(scopeId), windowKind],
      );
      await this.audit.record(m, {
        actor,
        action: `${scopeType}.quotas.reset`,
        subjectType: scopeType,
        subjectId: String(scopeId),
        reason: trimmedReason.slice(0, 500),
        details: { window: windowKind },
      });
    });

    if (scopeType === 'department')
      await this.invalidateDepartmentCache([scopeId]);
    else await this.invalidateUserCache(scopeId);
  }

  async grantBonus(
    actor: string,
    scopeType: 'user' | 'department',
    scopeId: number,
    windowKind: QuotaWindowKind,
    units: number,
    reason: string,
    now: Date = this.now(),
  ): Promise<void> {
    if (!Number.isInteger(units) || units <= 0 || units > MAX_QUOTA_UNITS) {
      throw new BadRequestException({
        code: 'invalid_bonus_units',
        message: `units must be a positive integer <= ${MAX_QUOTA_UNITS}`,
      });
    }
    const trimmedReason = reason?.trim();
    if (!trimmedReason) {
      throw new BadRequestException({
        code: 'reason_required',
        message: 'reason is required for bonus grant',
      });
    }

    await this.ds.transaction(async (m) => {
      if (scopeType === 'user') {
        const u = await m.getRepository(User).findOneBy({ id: scopeId });
        if (!u) {
          throw new NotFoundException({
            code: 'user_not_found',
            message: `user ${scopeId} not found`,
          });
        }
      } else {
        const d = await m.getRepository(Department).findOneBy({ id: scopeId });
        if (!d) {
          throw new NotFoundException({
            code: 'department_not_found',
            message: `department ${scopeId} not found`,
          });
        }
      }
      const policy = this.formatPolicy(await this.getPolicyEntity(m));
      const bounds =
        windowKind === 'session'
          ? resolveSessionWindowBounds(now, policy.sessionWindowHours)
          : resolveWeeklyWindow(
              now,
              policy.weeklyResetDay,
              policy.weeklyResetHour,
              policy.timezone,
            );

      await m.query(
        `INSERT INTO "quota_usage_window"
           ("scope_type", "scope_id", "window_kind", "window_start", "window_end", "used_units", "bonus_units", "updated_at")
         VALUES ($1, $2, $3, $4, $5, 0, $6, $7)
         ON CONFLICT ("scope_type", "scope_id", "window_kind") DO UPDATE SET
           "window_start" = CASE
             WHEN $7 >= "quota_usage_window"."window_end" THEN EXCLUDED."window_start"
             ELSE "quota_usage_window"."window_start"
           END,
           "window_end" = CASE
             WHEN $7 >= "quota_usage_window"."window_end" THEN EXCLUDED."window_end"
             ELSE "quota_usage_window"."window_end"
           END,
           "used_units" = CASE
             WHEN $7 >= "quota_usage_window"."window_end" THEN 0
             ELSE "quota_usage_window"."used_units"
           END,
           "bonus_units" = CASE
             WHEN $7 >= "quota_usage_window"."window_end" THEN EXCLUDED."bonus_units"
             ELSE "quota_usage_window"."bonus_units" + EXCLUDED."bonus_units"
           END,
           "updated_at" = $7`,
        [
          scopeType,
          String(scopeId),
          windowKind,
          bounds.windowStart,
          bounds.windowEnd,
          String(units),
          now,
        ],
      );
      await this.audit.record(m, {
        actor,
        action: `${scopeType}.quotas.bonus_granted`,
        subjectType: scopeType,
        subjectId: String(scopeId),
        reason: trimmedReason.slice(0, 500),
        details: { window: windowKind, units },
      });
    });

    if (scopeType === 'department')
      await this.invalidateDepartmentCache([scopeId]);
    else await this.invalidateUserCache(scopeId);
  }
}
