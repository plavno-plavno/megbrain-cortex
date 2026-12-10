import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { SpaceSummaryResponse } from '@megabrain/contracts';
import { AllConfigType } from '@config/config.type';
import { User } from '@usersModule/entities/user.entity';
import { AuditService } from '@modules/audit/audit.service';
import { TemporalService } from '@modules/temporal/temporal.service';
import { UserScopeService } from '@departmentsModule/user-scope.service';
import { hasPermission } from '@utils/has-permission';
import { parseUserRef, userRef } from '@utils/ids/external-id';

export interface RunListFilter {
  userId?: string;
  user?: string;
  agentId?: string;
  spaceId?: string;
  kind?: string;
  version?: number;
  status?: string;
  from?: string;
  to?: string;
  page: number;
  limit: number;
}

export interface UsageFilter {
  from?: string;
  to?: string;
  agentId?: string;
  spaceId?: string;
}

export interface AgentUsageFilter {
  userId?: string;
  user?: string;
  spaceId?: string;
  kind?: string;
  version?: number;
  status?: string;
  from?: string;
  to?: string;
}

const CancelRunBody = z
  .object({
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();

function parseDateParam(
  raw: string | undefined,
  bound: 'from' | 'to',
): Date | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso =
      bound === 'from'
        ? `${trimmed}T00:00:00.000Z`
        : `${trimmed}T23:59:59.999Z`;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
      throw new BadRequestException({
        code: 'invalid_date',
        message: `invalid ${bound} date`,
      });
    }
    return d;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestException({
      code: 'invalid_date',
      message: `invalid ${bound} date`,
    });
  }
  return d;
}

interface RawRunRow {
  run_id: string;
  tenant: string;
  user_id: number | null;
  user_ref: string;
  department_id: number | null;
  agent_id: string;
  agent_version: number;
  kind: string | null;
  parent_run_id: string | null;
  space_id: string | null;
  thread_id: string | null;
  conversation_id: string | null;
  model_provider: string | null;
  model_id: string | null;
  status: string;
  error_code: string | null;
  reason: string | null;
  steps: number;
  input_tokens: string | number;
  output_tokens: string | number;
  total_tokens: string | number;
  duration_ms: number | null;
  started_at: Date | null;
  completed_at: Date | null;
  updated_at: Date;
  user_email?: string | null;
  user_first_name?: string | null;
  user_last_name?: string | null;
}

function mapRunRow(r: RawRunRow) {
  const userName =
    [r.user_first_name, r.user_last_name].filter(Boolean).join(' ') || null;
  return {
    runId: r.run_id,
    tenant: r.tenant,
    userId: r.user_id,
    userRef: r.user_ref,
    userEmail: r.user_email ?? null,
    userName,
    departmentId: r.department_id,
    agentId: r.agent_id,
    agentVersion: r.agent_version,
    kind: r.kind,
    parentRunId: r.parent_run_id,
    spaceId: r.space_id,
    threadId: r.thread_id,
    conversationId: r.conversation_id,
    modelProvider: r.model_provider,
    modelId: r.model_id,
    status: r.status,
    errorCode: r.error_code,
    reason: r.reason,
    steps: Number(r.steps),
    inputTokens: Number(r.input_tokens),
    outputTokens: Number(r.output_tokens),
    totalTokens: Number(r.total_tokens),
    durationMs: r.duration_ms,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    updatedAt: r.updated_at,
  };
}

@Injectable()
export class ObservabilityService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService<AllConfigType>,
    private readonly temporal: TemporalService,
    private readonly audit: AuditService,
    private readonly userScope: UserScopeService,
  ) {}

  private get cortex() {
    return this.config.getOrThrow('cortex', { infer: true });
  }

  private async ensureTargetUserExistsWhenUnscoped(
    caller: User,
    targetUserId: number,
  ): Promise<void> {
    await this.userScope.assertUserInScope(caller, targetUserId);
    const exists: { id: number }[] = await this.ds.query(
      `SELECT "id" FROM "user" WHERE "id" = $1`,
      [targetUserId],
    );
    if (exists.length === 0) {
      throw new NotFoundException({ code: 'not_found' });
    }
  }

  async userRuns(caller: User, targetUserId: number, filter: RunListFilter) {
    await this.ensureTargetUserExistsWhenUnscoped(caller, targetUserId);
    return this.queryRuns({
      ...filter,
      userId: String(targetUserId),
      includeUserJoin: false,
    });
  }

  async userUsage(caller: User, targetUserId: number, filter: UsageFilter) {
    await this.ensureTargetUserExistsWhenUnscoped(caller, targetUserId);
    const fromDate = parseDateParam(filter.from, 'from');
    const toDate = parseDateParam(filter.to, 'to');

    const conds = [`"tenant" = $1`, `"user_ref" = $2`];
    const params: unknown[] = [this.cortex.tenant, userRef(targetUserId)];
    const push = (sql: (idx: number) => string, val: unknown) => {
      params.push(val);
      conds.push(sql(params.length));
    };

    if (fromDate)
      push((i) => `"day" >= $${i}::date`, fromDate.toISOString().slice(0, 10));
    if (toDate)
      push((i) => `"day" <= $${i}::date`, toDate.toISOString().slice(0, 10));
    if (filter.agentId) push((i) => `"agent_id" = $${i}`, filter.agentId);
    if (filter.spaceId) push((i) => `"space_id" = $${i}`, filter.spaceId);

    const whereSql = conds.join(' AND ');
    const rows: {
      day: string;
      agent_id: string;
      model_provider: string | null;
      model_id: string;
      space_id: string;
      runs_count: number;
      turns_count: number;
      tool_calls_count: number;
      denied_count: number;
      input_tokens: string | number;
      output_tokens: string | number;
      total_tokens: string | number;
    }[] = await this.ds.query(
      `SELECT "day", "agent_id", "model_provider", "model_id", "space_id",
              "runs_count", "turns_count", "tool_calls_count", "denied_count",
              "input_tokens", "output_tokens", "total_tokens"
         FROM "usage_daily"
        WHERE ${whereSql}
        ORDER BY "day" DESC, "total_tokens" DESC`,
      params,
    );

    const summary = {
      runsCount: 0,
      turnsCount: 0,
      toolCallsCount: 0,
      deniedCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    };
    const modelMap = new Map<
      string,
      {
        agentId: string;
        modelProvider: string | null;
        modelId: string | null;
        runsCount: number;
        turnsCount: number;
        toolCallsCount: number;
        deniedCount: number;
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
      }
    >();

    const daily = rows.map((r) => {
      const modelId = r.model_id === '' ? null : r.model_id;
      const spaceId = r.space_id === '' ? null : r.space_id;
      const inTok = Number(r.input_tokens);
      const outTok = Number(r.output_tokens);
      const totTok = Number(r.total_tokens);
      const runsCount = Number(r.runs_count);
      const turnsCount = Number(r.turns_count);
      const toolCallsCount = Number(r.tool_calls_count);
      const deniedCount = Number(r.denied_count);

      summary.runsCount += runsCount;
      summary.turnsCount += turnsCount;
      summary.toolCallsCount += toolCallsCount;
      summary.deniedCount += deniedCount;
      summary.inputTokens += inTok;
      summary.outputTokens += outTok;
      summary.totalTokens += totTok;

      const key = `${r.agent_id}::${r.model_provider ?? ''}::${modelId ?? ''}`;
      const existing = modelMap.get(key) ?? {
        agentId: r.agent_id,
        modelProvider: r.model_provider,
        modelId,
        runsCount: 0,
        turnsCount: 0,
        toolCallsCount: 0,
        deniedCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
      };
      existing.runsCount += runsCount;
      existing.turnsCount += turnsCount;
      existing.toolCallsCount += toolCallsCount;
      existing.deniedCount += deniedCount;
      existing.inputTokens += inTok;
      existing.outputTokens += outTok;
      existing.totalTokens += totTok;
      modelMap.set(key, existing);

      return {
        day:
          typeof r.day === 'string'
            ? r.day.slice(0, 10)
            : String(r.day).slice(0, 10),
        agentId: r.agent_id,
        modelProvider: r.model_provider,
        modelId,
        spaceId,
        runsCount,
        turnsCount,
        toolCallsCount,
        deniedCount,
        inputTokens: inTok,
        outputTokens: outTok,
        totalTokens: totTok,
      };
    });

    const byModel = [...modelMap.values()].sort(
      (a, b) => b.totalTokens - a.totalTokens,
    );

    return { summary, byModel, daily };
  }

  async userWatches(
    caller: User,
    targetUserId: number,
    filter: { status?: string; page: number; limit: number },
  ) {
    await this.ensureTargetUserExistsWhenUnscoped(caller, targetUserId);
    const conds = [`"tenant" = $1`, `"user_ref" = $2`];
    const params: unknown[] = [this.cortex.tenant, userRef(targetUserId)];
    if (filter.status) {
      params.push(filter.status);
      conds.push(`"status" = $${params.length}`);
    }
    const whereSql = conds.join(' AND ');
    const countRows: { cnt: string }[] = await this.ds.query(
      `SELECT COUNT(*)::text AS cnt FROM "agent_watch" WHERE ${whereSql}`,
      params,
    );
    const total = Number(countRows[0]?.cnt ?? 0);
    const offset = (filter.page - 1) * filter.limit;
    const rows: {
      watch_id: string;
      tenant: string;
      user_id: number | null;
      user_ref: string;
      department_id: number | null;
      agent_id: string;
      agent_version: number;
      status: string;
      checks: number;
      reason: string | null;
      expires_at: Date | null;
      created_at: Date;
      completed_at: Date | null;
    }[] = await this.ds.query(
      `SELECT "watch_id", "tenant", "user_id", "user_ref", "department_id",
              "agent_id", "agent_version", "status", "checks", "reason",
              "expires_at", "created_at", "completed_at"
         FROM "agent_watch"
        WHERE ${whereSql}
        ORDER BY "created_at" DESC, "watch_id" DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, offset],
    );
    return {
      data: rows.map((w) => ({
        watchId: w.watch_id,
        tenant: w.tenant,
        userId: w.user_id,
        userRef: w.user_ref,
        departmentId: w.department_id,
        agentId: w.agent_id,
        agentVersion: w.agent_version,
        status: w.status,
        checks: Number(w.checks),
        reason: w.reason,
        expiresAt: w.expires_at,
        createdAt: w.created_at,
        completedAt: w.completed_at,
      })),
      total,
      page: filter.page,
      limit: filter.limit,
    };
  }

  async userSpaceSummary(caller: User, targetUserId: number) {
    await this.ensureTargetUserExistsWhenUnscoped(caller, targetUserId);
    const space = this.cortex.space;
    if (!space) return { status: 'unavailable' as const };

    const tenant = encodeURIComponent(this.cortex.tenant);
    const spaceId = encodeURIComponent(`personal:${userRef(targetUserId)}`);
    try {
      const res = await fetch(
        `${space.url}/v1/internal/spaces/${tenant}/${spaceId}/summary`,
        {
          headers: space.token
            ? { authorization: `Bearer ${space.token}` }
            : undefined,
          signal: AbortSignal.timeout(2000),
        },
      );
      if (!res.ok) return { status: 'unavailable' as const };
      const json: unknown = await res.json();
      const parsed = SpaceSummaryResponse.safeParse(json);
      if (!parsed.success) return { status: 'unavailable' as const };
      return { status: 'ok' as const, ...parsed.data };
    } catch {
      return { status: 'unavailable' as const };
    }
  }

  async listRuns(filter: RunListFilter) {
    const res = await this.queryRuns({ ...filter, includeUserJoin: true });
    return this.reconcileWithTemporal(res, filter);
  }

  async agentRuns(agentId: string, filter: RunListFilter) {
    const res = await this.queryRuns({
      ...filter,
      agentId,
      includeUserJoin: true,
    });
    return this.reconcileWithTemporal(res, { ...filter, agentId });
  }

  async agentUsage(agentId: string, filter: AgentUsageFilter) {
    const { whereSql, params } = this.buildRunWhere({
      ...filter,
      agentId,
    });

    const summaryRows: {
      runs_count: number;
      running_count: number;
      completed_count: number;
      failed_count: number;
      cancelled_count: number;
      input_tokens: string | number;
      output_tokens: string | number;
      total_tokens: string | number;
      avg_duration_ms: number | null;
    }[] = await this.ds.query(
      `SELECT COUNT(*)::int AS runs_count,
              COUNT(*) FILTER (WHERE r."status" = 'running')::int AS running_count,
              COUNT(*) FILTER (WHERE r."status" = 'completed')::int AS completed_count,
              COUNT(*) FILTER (WHERE r."status" IN ('failed', 'limit_exceeded', 'timed_out'))::int AS failed_count,
              COUNT(*) FILTER (WHERE r."status" = 'cancelled')::int AS cancelled_count,
              COALESCE(SUM(r."input_tokens"), 0)::bigint AS input_tokens,
              COALESCE(SUM(r."output_tokens"), 0)::bigint AS output_tokens,
              COALESCE(SUM(r."total_tokens"), 0)::bigint AS total_tokens,
              ROUND(AVG(r."duration_ms"))::int AS avg_duration_ms
         FROM "agent_run" r
         LEFT JOIN "user" u ON u."id" = r."user_id"
        WHERE ${whereSql}`,
      params,
    );

    const eventSummaryRows: {
      turns_count: number;
      tool_calls_count: number;
      denied_count: number;
    }[] = await this.ds.query(
      `SELECT COUNT(*) FILTER (WHERE e."type" = 'turn.completed')::int AS turns_count,
              COUNT(*) FILTER (WHERE e."type" = 'tool.called')::int AS tool_calls_count,
              COUNT(*) FILTER (WHERE (e."type" = 'tool.called' AND e."outcome" IN ('denied', 'rejected'))
                                  OR (e."type" = 'approval.decided' AND e."decision" IN ('denied', 'rejected')))::int AS denied_count
         FROM "agent_run_event" e
        INNER JOIN "agent_run" r ON r."run_id" = e."run_id"
         LEFT JOIN "user" u ON u."id" = r."user_id"
        WHERE ${whereSql}`,
      params,
    );

    const byModelRows: {
      model_provider: string | null;
      model_id: string | null;
      runs_count: number;
      failed_count: number;
      turns_count: number;
      tool_calls_count: number;
      denied_count: number;
      input_tokens: string | number;
      output_tokens: string | number;
      total_tokens: string | number;
    }[] = await this.ds.query(
      `WITH filtered AS (
         SELECT r."run_id", r."model_provider", r."model_id", r."status",
                r."input_tokens", r."output_tokens", r."total_tokens"
           FROM "agent_run" r
           LEFT JOIN "user" u ON u."id" = r."user_id"
          WHERE ${whereSql}
       ),
       ev AS (
         SELECT e."run_id",
                COUNT(*) FILTER (WHERE e."type" = 'turn.completed')::int AS turns_count,
                COUNT(*) FILTER (WHERE e."type" = 'tool.called')::int AS tool_calls_count,
                COUNT(*) FILTER (WHERE (e."type" = 'tool.called' AND e."outcome" IN ('denied', 'rejected'))
                                    OR (e."type" = 'approval.decided' AND e."decision" IN ('denied', 'rejected')))::int AS denied_count
           FROM "agent_run_event" e
          WHERE e."run_id" IN (SELECT "run_id" FROM filtered)
          GROUP BY e."run_id"
       )
       SELECT f."model_provider",
              f."model_id",
              COUNT(*)::int AS runs_count,
              COUNT(*) FILTER (WHERE f."status" IN ('failed', 'limit_exceeded', 'timed_out'))::int AS failed_count,
              COALESCE(SUM(ev.turns_count), 0)::int AS turns_count,
              COALESCE(SUM(ev.tool_calls_count), 0)::int AS tool_calls_count,
              COALESCE(SUM(ev.denied_count), 0)::int AS denied_count,
              COALESCE(SUM(f."input_tokens"), 0)::bigint AS input_tokens,
              COALESCE(SUM(f."output_tokens"), 0)::bigint AS output_tokens,
              COALESCE(SUM(f."total_tokens"), 0)::bigint AS total_tokens
         FROM filtered f
         LEFT JOIN ev ON ev."run_id" = f."run_id"
        GROUP BY f."model_provider", f."model_id"
        ORDER BY total_tokens DESC, runs_count DESC`,
      params,
    );

    const byUserRows: {
      user_id: number | null;
      user_ref: string;
      user_email: string | null;
      user_first_name: string | null;
      user_last_name: string | null;
      runs_count: number;
      failed_count: number;
      total_tokens: string | number;
      last_started_at: Date | null;
    }[] = await this.ds.query(
      `SELECT r."user_id",
              r."user_ref",
              u."email" AS user_email,
              u."firstName" AS user_first_name,
              u."lastName" AS user_last_name,
              COUNT(*)::int AS runs_count,
              COUNT(*) FILTER (WHERE r."status" IN ('failed', 'limit_exceeded', 'timed_out'))::int AS failed_count,
              COALESCE(SUM(r."total_tokens"), 0)::bigint AS total_tokens,
              MAX(COALESCE(r."started_at", r."updated_at")) AS last_started_at
         FROM "agent_run" r
         LEFT JOIN "user" u ON u."id" = r."user_id"
        WHERE ${whereSql}
        GROUP BY r."user_id", r."user_ref", u."email", u."firstName", u."lastName"
        ORDER BY total_tokens DESC, runs_count DESC
        LIMIT 50`,
      params,
    );

    const dailyRows: {
      day: string;
      runs_count: number;
      failed_count: number;
      total_tokens: string | number;
    }[] = await this.ds.query(
      `SELECT TO_CHAR(COALESCE(r."started_at", r."updated_at") AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
              COUNT(*)::int AS runs_count,
              COUNT(*) FILTER (WHERE r."status" IN ('failed', 'limit_exceeded', 'timed_out'))::int AS failed_count,
              COALESCE(SUM(r."total_tokens"), 0)::bigint AS total_tokens
         FROM "agent_run" r
         LEFT JOIN "user" u ON u."id" = r."user_id"
        WHERE ${whereSql}
        GROUP BY 1
        ORDER BY 1 DESC
        LIMIT 90`,
      params,
    );

    const s = summaryRows[0];
    const es = eventSummaryRows[0];

    return {
      summary: {
        runsCount: Number(s?.runs_count ?? 0),
        runningCount: Number(s?.running_count ?? 0),
        completedCount: Number(s?.completed_count ?? 0),
        failedCount: Number(s?.failed_count ?? 0),
        cancelledCount: Number(s?.cancelled_count ?? 0),
        turnsCount: Number(es?.turns_count ?? 0),
        toolCallsCount: Number(es?.tool_calls_count ?? 0),
        deniedCount: Number(es?.denied_count ?? 0),
        inputTokens: Number(s?.input_tokens ?? 0),
        outputTokens: Number(s?.output_tokens ?? 0),
        totalTokens: Number(s?.total_tokens ?? 0),
        avgDurationMs:
          s?.avg_duration_ms !== null && s?.avg_duration_ms !== undefined
            ? Number(s.avg_duration_ms)
            : null,
      },
      byModel: byModelRows.map((m) => ({
        modelProvider: m.model_provider,
        modelId: m.model_id,
        runsCount: Number(m.runs_count),
        failedCount: Number(m.failed_count),
        turnsCount: Number(m.turns_count),
        toolCallsCount: Number(m.tool_calls_count),
        deniedCount: Number(m.denied_count),
        inputTokens: Number(m.input_tokens),
        outputTokens: Number(m.output_tokens),
        totalTokens: Number(m.total_tokens),
      })),
      byUser: byUserRows.map((u) => ({
        userId: u.user_id,
        userRef: u.user_ref,
        userEmail: u.user_email,
        userName:
          [u.user_first_name, u.user_last_name].filter(Boolean).join(' ') ||
          null,
        runsCount: Number(u.runs_count),
        failedCount: Number(u.failed_count),
        totalTokens: Number(u.total_tokens),
        lastStartedAt: u.last_started_at,
      })),
      daily: dailyRows.map((d) => ({
        day: d.day,
        runsCount: Number(d.runs_count),
        failedCount: Number(d.failed_count),
        totalTokens: Number(d.total_tokens),
      })),
    };
  }

  private async reconcileWithTemporal<T extends ReturnType<typeof mapRunRow>>(
    res: { data: T[]; total: number; page: number; limit: number },
    filter: { userId?: string; agentId?: string; spaceId?: string },
  ) {
    const hasRunning = res.data.some((r) => r.status === 'running');
    if (!hasRunning) {
      return {
        ...res,
        temporalStatus: (this.temporal.enabled ? 'ok' : 'unavailable') as
          | 'ok'
          | 'unavailable',
        data: res.data.map((r) => ({
          ...r,
          liveStatus: r.status,
          stale: false,
        })),
      };
    }

    let temporalStatus: 'ok' | 'unavailable' = 'unavailable';
    let liveSet: Set<string> | null = null;
    if (this.temporal.enabled) {
      try {
        const refFilter = filter.userId
          ? parseUserRef(filter.userId) !== undefined
            ? filter.userId
            : /^\d+$/.test(filter.userId)
              ? userRef(Number(filter.userId))
              : undefined
          : undefined;
        const live = await this.temporal.listRunningWorkflows({
          tenant: this.cortex.tenant,
          userRef: refFilter,
          agentId: filter.agentId,
          spaceId: filter.spaceId,
        });
        temporalStatus = 'ok';
        liveSet = new Set<string>();
        for (const w of live) {
          liveSet.add(w.workflowId);
          liveSet.add(w.runId);
        }
      } catch {
        temporalStatus = 'unavailable';
        liveSet = null;
      }
    }

    const now = Date.now();
    return {
      ...res,
      temporalStatus,
      data: res.data.map((r) => {
        if (r.status !== 'running') {
          return { ...r, liveStatus: r.status, stale: false };
        }
        if (!liveSet) {
          return { ...r, liveStatus: 'unknown', stale: false };
        }
        if (liveSet.has(r.runId)) {
          return { ...r, liveStatus: 'running', stale: false };
        }
        const stale = now - new Date(r.updatedAt).getTime() > 60_000;
        return {
          ...r,
          liveStatus: stale ? 'not_running' : 'pending',
          stale,
        };
      }),
    };
  }

  async runDetail(caller: User, runId: string) {
    const canGlobal =
      hasPermission(caller, 'admin:runs:read') ||
      hasPermission(caller, 'admin:audit:read');
    const canAgent = hasPermission(caller, 'admin:agents:read');
    const canUser =
      hasPermission(caller, 'admin:users:read') ||
      hasPermission(caller, 'admin:users:read-one');
    if (!canGlobal && !canAgent && !canUser) {
      throw new ForbiddenException({ code: 'forbidden' });
    }

    const rows: RawRunRow[] = await this.ds.query(
      `SELECT r.*, u."email" AS user_email, u."firstName" AS user_first_name, u."lastName" AS user_last_name
         FROM "agent_run" r
         LEFT JOIN "user" u ON u."id" = r."user_id"
        WHERE r."run_id" = $1 AND r."tenant" = $2`,
      [runId, this.cortex.tenant],
    );
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({ code: 'not_found' });
    }

    if (!canGlobal && !canAgent) {
      if (row.user_id !== null) {
        await this.userScope.assertUserInScope(caller, row.user_id);
      } else {
        await this.userScope.assertDepartmentInScope(caller, row.department_id);
      }
    }

    const events: {
      event_id: string;
      seq: number;
      type: string;
      at: Date;
      tool: string | null;
      tool_call_id: string | null;
      outcome: string | null;
      error_code: string | null;
      duration_ms: number | null;
      request_id: string | null;
      policy: string | null;
      decision: string | null;
      decided_by: string | null;
      decided_by_user_id: string | null;
      turn: number | null;
      steps: number | null;
      usage_json: {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
      } | null;
      artifact_path: string | null;
    }[] = await this.ds.query(
      `SELECT "event_id", "seq", "type", "at",
              "tool", "tool_call_id", "outcome", "error_code", "duration_ms",
              "request_id", "policy", "decision", "decided_by", "decided_by_user_id",
              "turn", "steps", "usage_json", "artifact_path"
         FROM "agent_run_event"
        WHERE "run_id" = $1
        ORDER BY "seq" ASC, "at" ASC`,
      [runId],
    );

    const children: RawRunRow[] = await this.ds.query(
      `SELECT r.*, u."email" AS user_email, u."firstName" AS user_first_name, u."lastName" AS user_last_name
         FROM "agent_run" r
         LEFT JOIN "user" u ON u."id" = r."user_id"
        WHERE r."parent_run_id" = $1 AND r."tenant" = $2
        ORDER BY COALESCE(r."started_at", r."updated_at") ASC, r."run_id" ASC`,
      [runId, this.cortex.tenant],
    );

    const permRows: { tools: unknown }[] = await this.ds.query(
      `SELECT "tools" FROM "run_permission_set"
        WHERE "runId" = $1
        ORDER BY "id" DESC
        LIMIT 1`,
      [runId],
    );

    return {
      run: mapRunRow(row),
      events: events.map((e) => ({
        eventId: e.event_id,
        seq: e.seq,
        type: e.type,
        at: e.at,
        tool: e.tool,
        toolCallId: e.tool_call_id,
        outcome: e.outcome,
        errorCode: e.error_code,
        durationMs: e.duration_ms,
        requestId: e.request_id,
        policy: e.policy,
        decision: e.decision,
        decidedBy: e.decided_by,
        decidedByUserId: e.decided_by_user_id,
        turn: e.turn,
        steps: e.steps,
        usage: e.usage_json,
        artifactPath: e.artifact_path,
      })),
      children: children.map(mapRunRow),
      grantedTools: Array.isArray(permRows[0]?.tools) ? permRows[0].tools : [],
    };
  }

  async cancelRun(caller: User, runId: string, body: unknown) {
    const parsed = CancelRunBody.safeParse(body);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'reason is required',
      });
    }
    const { reason } = parsed.data;

    const rows: {
      run_id: string;
      agent_id: string;
      user_ref: string;
      status: string;
    }[] = await this.ds.query(
      `SELECT "run_id", "agent_id", "user_ref", "status"
           FROM "agent_run"
          WHERE "run_id" = $1 AND "tenant" = $2`,
      [runId, this.cortex.tenant],
    );
    const run = rows[0];
    if (!run) {
      throw new NotFoundException({ code: 'not_found' });
    }

    const cancelRes = await this.temporal.cancelRunWorkflow(runId, reason);

    await this.ds.transaction(async (m) => {
      await m.query(
        `UPDATE "agent_run"
            SET "status" = CASE WHEN "status" = 'running' THEN 'cancelled' ELSE "status" END,
                "reason" = COALESCE("reason", $2),
                "completed_at" = COALESCE("completed_at", now()),
                "updated_at" = now()
          WHERE "run_id" = $1`,
        [runId, reason],
      );
      await this.audit.record(m, {
        actor: userRef(caller.id),
        action: 'run.cancelled',
        subjectType: 'run',
        subjectId: runId,
        reason,
        details: {
          agentId: run.agent_id,
          userRef: run.user_ref,
          signalled: cancelRes.signalled,
          alreadyClosed: cancelRes.alreadyClosed,
          fallbackCancelled: cancelRes.fallbackCancelled,
        },
      });
    });

    return {
      runId,
      status: 'cancelled',
      ...cancelRes,
    };
  }

  private buildRunWhere(filter: Omit<RunListFilter, 'page' | 'limit'>) {
    const fromDate = parseDateParam(filter.from, 'from');
    const toDate = parseDateParam(filter.to, 'to');
    const conds = [`r."tenant" = $1`];
    const params: unknown[] = [this.cortex.tenant];
    const push = (sql: (idx: number) => string, val: unknown) => {
      params.push(val);
      conds.push(sql(params.length));
    };
    let needsUserJoin = false;

    if (filter.userId) {
      const parsedNumeric = parseUserRef(filter.userId);
      if (parsedNumeric !== undefined) {
        push((i) => `r."user_ref" = $${i}`, filter.userId);
      } else if (/^\d+$/.test(filter.userId)) {
        const uid = Number(filter.userId);
        params.push(uid);
        const uidIdx = params.length;
        params.push(userRef(uid));
        const refIdx = params.length;
        conds.push(`(r."user_id" = $${uidIdx} OR r."user_ref" = $${refIdx})`);
      } else {
        push((i) => `r."user_ref" = $${i}`, filter.userId);
      }
    }
    if (filter.user?.trim()) {
      needsUserJoin = true;
      push(
        (i) =>
          `(r."user_ref" ILIKE $${i} OR COALESCE(u."email", '') ILIKE $${i} OR TRIM(CONCAT_WS(' ', u."firstName", u."lastName")) ILIKE $${i})`,
        `%${filter.user.trim()}%`,
      );
    }
    if (filter.agentId) push((i) => `r."agent_id" = $${i}`, filter.agentId);
    if (filter.spaceId) push((i) => `r."space_id" = $${i}`, filter.spaceId);
    if (filter.kind) push((i) => `r."kind" = $${i}`, filter.kind);
    if (filter.version !== undefined) {
      push((i) => `r."agent_version" = $${i}`, filter.version);
    }
    if (filter.status) {
      if (filter.status === 'failed') {
        conds.push(`r."status" IN ('failed', 'limit_exceeded', 'timed_out')`);
      } else {
        push((i) => `r."status" = $${i}`, filter.status);
      }
    }
    if (fromDate)
      push(
        (i) => `COALESCE(r."started_at", r."updated_at") >= $${i}`,
        fromDate,
      );
    if (toDate)
      push((i) => `COALESCE(r."started_at", r."updated_at") <= $${i}`, toDate);

    return {
      whereSql: conds.join(' AND '),
      params,
      needsUserJoin,
    };
  }

  private async queryRuns(
    filter: RunListFilter & { includeUserJoin: boolean },
  ) {
    const { whereSql, params, needsUserJoin } = this.buildRunWhere(filter);
    const countJoinSql = needsUserJoin
      ? `LEFT JOIN "user" u ON u."id" = r."user_id"`
      : '';
    const countRows: { cnt: string }[] = await this.ds.query(
      `SELECT COUNT(*)::text AS cnt
         FROM "agent_run" r
         ${countJoinSql}
        WHERE ${whereSql}`,
      params,
    );
    const total = Number(countRows[0]?.cnt ?? 0);
    const offset = (filter.page - 1) * filter.limit;
    const joinSql = filter.includeUserJoin
      ? `LEFT JOIN "user" u ON u."id" = r."user_id"`
      : '';
    const userCols = filter.includeUserJoin
      ? `, u."email" AS user_email, u."firstName" AS user_first_name, u."lastName" AS user_last_name`
      : '';

    const rows: RawRunRow[] = await this.ds.query(
      `SELECT r.*${userCols}
         FROM "agent_run" r
         ${joinSql}
        WHERE ${whereSql}
        ORDER BY COALESCE(r."started_at", r."updated_at") DESC, r."run_id" DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, offset],
    );

    return {
      data: rows.map(mapRunRow),
      total,
      page: filter.page,
      limit: filter.limit,
    };
  }
}
