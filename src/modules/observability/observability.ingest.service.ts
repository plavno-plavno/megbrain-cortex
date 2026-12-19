import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { parseUserRef } from '@utils/ids/external-id';
import {
  extractEventSeq,
  parseTier1AgentEvent,
  type Tier1AgentEvent,
} from './event-schema';

export interface IngestResult {
  processed: number;
  duplicates: number;
  rejected: number;
}

export interface IngestBatchOptions {
  /** Number of raw events processed per DB transaction (default 50). */
  chunkSize?: number;
  /** Invoked after each chunk transaction commits with the 0-based last raw index of the chunk. */
  onChunkDone?: (lastRawIndex: number) => Promise<void> | void;
}

export const DEFAULT_INGEST_CHUNK_SIZE = 50;

interface RunAggregate {
  runId: string;
  tenant: string;
  userId: number | null;
  userRef: string;
  departmentId: number | null;
  agentId: string;
  agentVersion: number;
  kind: string | null;
  parentRunId: string | null;
  spaceId: string | null;
  threadId: string | null;
  conversationId: string | null;
  modelProvider: string | null;
  modelId: string | null;
  startedAt: Date;
  status: string | null;
  completedAt: Date | null;
  durationMs: number | null;
  reason: string | null;
  errorCode: string | null;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

interface WatchAggregate {
  watchId: string;
  tenant: string;
  userId: number | null;
  userRef: string;
  departmentId: number | null;
  agentId: string;
  agentVersion: number;
  status: string;
  checks: number;
  reason: string | null;
  expiresAt: Date | null;
  createdAt: Date;
  completedAt: Date | null;
}

interface UsageDailyAggregate {
  day: string;
  tenant: string;
  userRef: string;
  agentId: string;
  modelId: string;
  spaceId: string;
  userId: number | null;
  departmentId: number | null;
  modelProvider: string | null;
  runs: number;
  turns: number;
  toolCalls: number;
  denied: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

@Injectable()
export class ObservabilityIngestService {
  private readonly log = new Logger(ObservabilityIngestService.name);

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async ingestEvents(rawEvents: unknown[]): Promise<IngestResult> {
    return this.ingestBatch(rawEvents);
  }

  /**
   * Batched transactional ingestion for `mb.agent.events` (Stage 2):
   * slices incoming events into bounded chunks (default 50), running 1 transaction per chunk
   * with batched UNNEST inserts, bulk department/run_grant lookups, and in-memory key folding
   * so no single UNNEST ever conflicts on the same `run_id`, `watch_id`, or `usage_daily` key twice.
   */
  async ingestBatch(
    rawEvents: readonly unknown[],
    opts: IngestBatchOptions = {},
  ): Promise<IngestResult> {
    const chunkSize = Math.max(
      1,
      Math.floor(opts.chunkSize ?? DEFAULT_INGEST_CHUNK_SIZE),
    );
    const total: IngestResult = { processed: 0, duplicates: 0, rejected: 0 };

    for (let start = 0; start < rawEvents.length; start += chunkSize) {
      const end = Math.min(rawEvents.length, start + chunkSize);
      const valid: Tier1AgentEvent[] = [];
      const seenInChunk = new Set<string>();

      for (let i = start; i < end; i += 1) {
        const parsed = parseTier1AgentEvent(rawEvents[i]);
        if (!parsed.ok) {
          total.rejected += 1;
          this.log.warn(`dropped mb.agent.events message (${parsed.code})`);
          continue;
        }
        if (seenInChunk.has(parsed.event.id)) {
          total.duplicates += 1;
          continue;
        }
        seenInChunk.add(parsed.event.id);
        valid.push(parsed.event);
      }

      if (valid.length > 0) {
        const chunkRes = await this.ingestValidChunk(valid);
        total.processed += chunkRes.processed;
        total.duplicates += chunkRes.duplicates;
      }

      if (opts.onChunkDone) {
        await opts.onChunkDone(end - 1);
      }
    }

    return total;
  }

  private async ingestValidChunk(
    events: readonly Tier1AgentEvent[],
  ): Promise<{ processed: number; duplicates: number }> {
    return this.ds.transaction(async (m) => {
      // 1. Resolve sequence numbers (only query DB when legacy event IDs lack `#seq`)
      const needsSeqKeys = new Set<string>();
      for (const e of events) {
        if (extractEventSeq(e.id, -1) < 0) {
          needsSeqKeys.add('runId' in e ? e.runId : e.watchId);
        }
      }
      const nextSeqByRun = new Map<string, number>();
      if (needsSeqKeys.size > 0) {
        const rows: { run_id: string; max_seq: number }[] = await m.query(
          `SELECT "run_id", COALESCE(MAX("seq"), -1)::int AS max_seq
             FROM "agent_run_event"
            WHERE "run_id" = ANY($1::varchar[])
            GROUP BY "run_id"`,
          [[...needsSeqKeys]],
        );
        for (const r of rows) {
          nextSeqByRun.set(r.run_id, Number(r.max_seq) + 1);
        }
      }

      const seqs = events.map((e) => {
        const parsed = extractEventSeq(e.id, -1);
        if (parsed >= 0) return parsed;
        const key = 'runId' in e ? e.runId : e.watchId;
        const cur = nextSeqByRun.get(key) ?? 0;
        nextSeqByRun.set(key, cur + 1);
        return cur;
      });

      // 2. Single batched UNNEST insert into `agent_run_event` for deduplication
      const eventIds: string[] = [];
      const runKeys: string[] = [];
      const types: string[] = [];
      const ats: Date[] = [];
      const tools: (string | null)[] = [];
      const toolCallIds: (string | null)[] = [];
      const outcomes: (string | null)[] = [];
      const errorCodes: (string | null)[] = [];
      const durations: (number | null)[] = [];
      const requestIds: (string | null)[] = [];
      const policies: (string | null)[] = [];
      const decisions: (string | null)[] = [];
      const decidedBys: (string | null)[] = [];
      const decidedByUserIds: (string | null)[] = [];
      const turns: (number | null)[] = [];
      const stepsArr: (number | null)[] = [];
      const usages: (string | null)[] = [];
      const artifactPaths: (string | null)[] = [];

      for (const e of events) {
        eventIds.push(e.id);
        runKeys.push('runId' in e ? e.runId : e.watchId);
        types.push(e.type);
        ats.push(new Date(e.time));
        tools.push('tool' in e ? e.tool : null);
        toolCallIds.push(e.type === 'tool.called' ? e.toolCallId : null);
        outcomes.push(e.type === 'tool.called' ? e.outcome : null);
        errorCodes.push(
          e.type === 'tool.called' ? (e.errorCode ?? null) : null,
        );
        durations.push('durationMs' in e ? e.durationMs : null);
        requestIds.push('requestId' in e ? e.requestId : null);
        policies.push(e.type === 'approval.requested' ? e.policy : null);
        decisions.push(e.type === 'approval.decided' ? e.decision : null);
        decidedBys.push(e.type === 'approval.decided' ? e.decidedBy : null);
        decidedByUserIds.push(
          e.type === 'approval.decided' ? (e.decidedByUserId ?? null) : null,
        );
        turns.push(e.type === 'turn.completed' ? e.turn : null);
        stepsArr.push(e.type === 'turn.completed' ? e.steps : null);
        usages.push('usage' in e ? JSON.stringify(e.usage) : null);
        artifactPaths.push(
          e.type === 'tool.called' ? (e.artifactPath ?? null) : null,
        );
      }

      const gate: { event_id: string }[] = await m.query(
        `INSERT INTO "agent_run_event" (
           "event_id", "run_id", "seq", "type", "at",
           "tool", "tool_call_id", "outcome", "error_code", "duration_ms",
           "request_id", "policy", "decision", "decided_by", "decided_by_user_id",
           "turn", "steps", "usage_json", "artifact_path"
         )
         SELECT * FROM unnest(
           $1::varchar[], $2::varchar[], $3::int[], $4::varchar[], $5::timestamptz[],
           $6::varchar[], $7::varchar[], $8::varchar[], $9::varchar[], $10::int[],
           $11::varchar[], $12::varchar[], $13::varchar[], $14::varchar[], $15::varchar[],
           $16::int[], $17::int[], $18::jsonb[], $19::text[]
         )
         ON CONFLICT ("event_id") DO NOTHING
         RETURNING "event_id"`,
        [
          eventIds,
          runKeys,
          seqs,
          types,
          ats,
          tools,
          toolCallIds,
          outcomes,
          errorCodes,
          durations,
          requestIds,
          policies,
          decisions,
          decidedBys,
          decidedByUserIds,
          turns,
          stepsArr,
          usages,
          artifactPaths,
        ],
      );

      const insertedIds = new Set(gate.map((g) => g.event_id));
      const fresh = events.filter((e) => insertedIds.has(e.id));
      const duplicates = events.length - fresh.length;
      if (fresh.length === 0) {
        return { processed: 0, duplicates };
      }

      // 3. Batch lookups for user departments, parentRunId from run_grant, existing agent_run metadata, and turn presence
      const userIds = new Set<number>();
      const grantLookupRunIds = new Set<string>();
      const existingRunLookupIds = new Set<string>();
      const completedRunIds = new Set<string>();
      const chunkRunsWithTurns = new Set<string>();

      for (const e of fresh) {
        const uid = parseUserRef(e.user);
        if (uid !== undefined) userIds.add(uid);
        if ('runId' in e) {
          if (e.type === 'run.started' && !e.parentRunId) {
            grantLookupRunIds.add(e.runId);
          }
          if (e.type !== 'run.started') {
            existingRunLookupIds.add(e.runId);
          }
          if (e.type === 'turn.completed') {
            chunkRunsWithTurns.add(e.runId);
          }
          if (e.type === 'run.completed') {
            completedRunIds.add(e.runId);
          }
        }
      }

      const deptByUser = new Map<number, number | null>();
      if (userIds.size > 0) {
        const rows: { id: number; departmentId: number | null }[] =
          await m.query(
            `SELECT "id", "departmentId" FROM "user" WHERE "id" = ANY($1::int[])`,
            [[...userIds]],
          );
        for (const r of rows) {
          deptByUser.set(Number(r.id), r.departmentId ?? null);
        }
      }

      const parentRunByRunId = new Map<string, string | null>();
      if (grantLookupRunIds.size > 0) {
        const rows: { runId: string; parentRunId: string | null }[] =
          await m.query(
            `SELECT "runId", "parentRunId" FROM "run_grant" WHERE "runId" = ANY($1::varchar[])`,
            [[...grantLookupRunIds]],
          );
        for (const r of rows) {
          parentRunByRunId.set(r.runId, r.parentRunId ?? null);
        }
      }

      const existingRuns = new Map<
        string,
        {
          department_id: number | null;
          model_provider: string | null;
          model_id: string | null;
          space_id: string | null;
        }
      >();
      if (existingRunLookupIds.size > 0) {
        const rows: {
          run_id: string;
          department_id: number | null;
          model_provider: string | null;
          model_id: string | null;
          space_id: string | null;
        }[] = await m.query(
          `SELECT "run_id", "department_id", "model_provider", "model_id", "space_id"
             FROM "agent_run"
            WHERE "run_id" = ANY($1::varchar[])`,
          [[...existingRunLookupIds]],
        );
        for (const r of rows) {
          existingRuns.set(r.run_id, r);
        }
      }

      const runsWithTurns = new Set<string>(chunkRunsWithTurns);
      const checkTurnRunIds = [...completedRunIds].filter(
        (id) => !runsWithTurns.has(id),
      );
      if (checkTurnRunIds.length > 0) {
        const rows: { run_id: string }[] = await m.query(
          `SELECT DISTINCT "run_id"
             FROM "agent_run_event"
            WHERE "run_id" = ANY($1::varchar[]) AND "type" = 'turn.completed'`,
          [checkTurnRunIds],
        );
        for (const r of rows) runsWithTurns.add(r.run_id);
      }

      // 4. Fold fresh events in memory by unique `run_id`, `watch_id`, and `usage_daily` composite PK
      const runAggs = new Map<string, RunAggregate>();
      const watchAggs = new Map<string, WatchAggregate>();
      const usageAggs = new Map<string, UsageDailyAggregate>();

      const addUsage = (
        base: {
          day: string;
          tenant: string;
          userId: number | null;
          userRef: string;
          departmentId: number | null;
          agentId: string;
          modelProvider: string | null;
          modelId: string;
          spaceId: string;
        },
        delta: {
          runs?: number;
          turns?: number;
          toolCalls?: number;
          denied?: number;
          inputTokens?: number;
          outputTokens?: number;
          totalTokens?: number;
        },
      ) => {
        const key = `${base.day}\0${base.tenant}\0${base.userRef}\0${base.agentId}\0${base.modelId}\0${base.spaceId}`;
        const prev = usageAggs.get(key);
        if (!prev) {
          usageAggs.set(key, {
            day: base.day,
            tenant: base.tenant,
            userRef: base.userRef,
            agentId: base.agentId,
            modelId: base.modelId,
            spaceId: base.spaceId,
            userId: base.userId,
            departmentId: base.departmentId,
            modelProvider: base.modelProvider,
            runs: delta.runs ?? 0,
            turns: delta.turns ?? 0,
            toolCalls: delta.toolCalls ?? 0,
            denied: delta.denied ?? 0,
            inputTokens: delta.inputTokens ?? 0,
            outputTokens: delta.outputTokens ?? 0,
            totalTokens: delta.totalTokens ?? 0,
          });
          return;
        }
        prev.userId = prev.userId ?? base.userId;
        prev.departmentId = prev.departmentId ?? base.departmentId;
        prev.modelProvider = base.modelProvider ?? prev.modelProvider;
        prev.runs += delta.runs ?? 0;
        prev.turns += delta.turns ?? 0;
        prev.toolCalls += delta.toolCalls ?? 0;
        prev.denied += delta.denied ?? 0;
        prev.inputTokens += delta.inputTokens ?? 0;
        prev.outputTokens += delta.outputTokens ?? 0;
        prev.totalTokens += delta.totalTokens ?? 0;
      };

      for (const e of fresh) {
        const at = new Date(e.time);
        const day = at.toISOString().slice(0, 10);
        const userId = parseUserRef(e.user) ?? null;
        const deptId =
          userId !== null ? (deptByUser.get(userId) ?? null) : null;

        if (!('runId' in e)) {
          let w = watchAggs.get(e.watchId);
          if (!w) {
            w = {
              watchId: e.watchId,
              tenant: e.tenant,
              userId,
              userRef: e.user,
              departmentId: deptId,
              agentId: e.agent.id,
              agentVersion: e.agent.version,
              status: 'active',
              checks: 0,
              reason: null,
              expiresAt: null,
              createdAt: at,
              completedAt: null,
            };
            watchAggs.set(e.watchId, w);
          }
          if (e.type === 'watch.created') {
            w.departmentId = deptId ?? w.departmentId;
            w.expiresAt = new Date(e.expiresAt);
          } else if (e.type === 'watch.fired') {
            w.checks = Math.max(w.checks, e.check);
          } else if (e.type === 'watch.completed') {
            w.status = e.reason;
            w.checks = Math.max(w.checks, e.checks);
            w.reason = e.reason;
            w.completedAt = at;
          }
          continue;
        }

        const existing = existingRuns.get(e.runId);
        let agg = runAggs.get(e.runId);
        if (!agg) {
          agg = {
            runId: e.runId,
            tenant: e.tenant,
            userId,
            userRef: e.user,
            departmentId: existing?.department_id ?? deptId,
            agentId: e.agent.id,
            agentVersion: e.agent.version,
            kind: e.kind ?? null,
            parentRunId: null,
            spaceId: e.spaceId ?? existing?.space_id ?? null,
            threadId: e.threadId ?? null,
            conversationId: e.conversationId ?? null,
            modelProvider: existing?.model_provider ?? null,
            modelId: existing?.model_id ?? null,
            startedAt: at,
            status: null,
            completedAt: null,
            durationMs: null,
            reason: null,
            errorCode: null,
            steps: 0,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
          };
          runAggs.set(e.runId, agg);
        }

        if (e.type === 'run.started') {
          agg.departmentId = deptId ?? agg.departmentId;
          agg.agentVersion = e.agent.version || agg.agentVersion;
          agg.kind = e.kind ?? agg.kind;
          agg.parentRunId =
            e.parentRunId ?? parentRunByRunId.get(e.runId) ?? agg.parentRunId;
          agg.spaceId = e.spaceId ?? agg.spaceId;
          agg.threadId = e.threadId ?? agg.threadId;
          agg.conversationId = e.conversationId ?? agg.conversationId;
          agg.modelProvider = e.model?.provider ?? agg.modelProvider;
          agg.modelId = e.model?.id ?? agg.modelId;
          agg.startedAt = at;
          if (!agg.completedAt) agg.status = 'running';

          addUsage(
            {
              day,
              tenant: e.tenant,
              userId,
              userRef: e.user,
              departmentId: deptId,
              agentId: e.agent.id,
              modelProvider: e.model?.provider ?? null,
              modelId: e.model?.id ?? '',
              spaceId: e.spaceId ?? '',
            },
            { runs: 1 },
          );
          continue;
        }

        const effectiveDeptId = agg.departmentId ?? deptId;
        const effectiveModelProvider =
          ('model' in e ? e.model?.provider : undefined) ??
          agg.modelProvider ??
          null;
        const effectiveModelId =
          ('model' in e ? e.model?.id : undefined) ?? agg.modelId ?? '';
        const effectiveSpaceId = e.spaceId ?? agg.spaceId ?? '';

        if (e.type === 'turn.completed') {
          agg.steps = Math.max(agg.steps, e.steps);
          agg.inputTokens += e.usage.inputTokens;
          agg.outputTokens += e.usage.outputTokens;
          agg.totalTokens += e.usage.totalTokens;
          agg.modelProvider = e.model?.provider ?? agg.modelProvider;
          agg.modelId = e.model?.id ?? agg.modelId;
          agg.kind = e.kind ?? agg.kind;
          agg.spaceId = e.spaceId ?? agg.spaceId;
          agg.threadId = e.threadId ?? agg.threadId;
          agg.conversationId = e.conversationId ?? agg.conversationId;

          addUsage(
            {
              day,
              tenant: e.tenant,
              userId,
              userRef: e.user,
              departmentId: effectiveDeptId,
              agentId: e.agent.id,
              modelProvider: effectiveModelProvider,
              modelId: effectiveModelId,
              spaceId: effectiveSpaceId,
            },
            {
              turns: 1,
              inputTokens: e.usage.inputTokens,
              outputTokens: e.usage.outputTokens,
              totalTokens: e.usage.totalTokens,
            },
          );
          continue;
        }

        if (e.type === 'tool.called') {
          if (e.outcome === 'failed' && e.errorCode) {
            agg.errorCode = e.errorCode;
          }
          addUsage(
            {
              day,
              tenant: e.tenant,
              userId,
              userRef: e.user,
              departmentId: effectiveDeptId,
              agentId: e.agent.id,
              modelProvider: effectiveModelProvider,
              modelId: effectiveModelId,
              spaceId: effectiveSpaceId,
            },
            {
              toolCalls: 1,
              denied: e.outcome === 'denied' ? 1 : 0,
            },
          );
          continue;
        }

        if (e.type === 'run.completed') {
          const applyFallbackUsage = !runsWithTurns.has(e.runId);
          agg.status = e.status;
          agg.durationMs = e.durationMs;
          agg.completedAt = at;
          agg.reason = e.reason ?? agg.reason;
          agg.modelProvider = e.model?.provider ?? agg.modelProvider;
          agg.modelId = e.model?.id ?? agg.modelId;
          if (applyFallbackUsage) {
            agg.inputTokens += e.usage.inputTokens;
            agg.outputTokens += e.usage.outputTokens;
            agg.totalTokens += e.usage.totalTokens;
            if (e.usage.totalTokens > 0) {
              addUsage(
                {
                  day,
                  tenant: e.tenant,
                  userId,
                  userRef: e.user,
                  departmentId: effectiveDeptId,
                  agentId: e.agent.id,
                  modelProvider: effectiveModelProvider,
                  modelId: effectiveModelId,
                  spaceId: effectiveSpaceId,
                },
                {
                  inputTokens: e.usage.inputTokens,
                  outputTokens: e.usage.outputTokens,
                  totalTokens: e.usage.totalTokens,
                },
              );
            }
          }
        }
      }

      // 5. Batched UNNEST upsert for folded `agent_run` rows (sorted by `run_id` for deadlock-free locks)
      if (runAggs.size > 0) {
        const sortedRuns = [...runAggs.values()].sort((a, b) =>
          a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0,
        );
        await this.upsertRunsBatch(m, sortedRuns);
      }

      // 6. Batched UNNEST upsert for folded `agent_watch` rows
      if (watchAggs.size > 0) {
        const sortedWatches = [...watchAggs.values()].sort((a, b) =>
          a.watchId < b.watchId ? -1 : a.watchId > b.watchId ? 1 : 0,
        );
        await this.upsertWatchesBatch(m, sortedWatches);
      }

      // 7. Batched UNNEST upsert for folded `usage_daily` rows
      if (usageAggs.size > 0) {
        const sortedUsage = [...usageAggs.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([, v]) => v);
        await this.upsertUsageDailyBatch(m, sortedUsage);
      }

      return { processed: fresh.length, duplicates };
    });
  }

  private async upsertRunsBatch(
    m: EntityManager,
    runs: readonly RunAggregate[],
  ): Promise<void> {
    await m.query(
      `INSERT INTO "agent_run" (
         "run_id", "tenant", "user_id", "user_ref", "department_id",
         "agent_id", "agent_version", "kind", "parent_run_id",
         "space_id", "thread_id", "conversation_id",
         "model_provider", "model_id", "status", "error_code", "reason",
         "steps", "input_tokens", "output_tokens", "total_tokens",
         "duration_ms", "started_at", "completed_at", "updated_at"
       )
       SELECT
         v.run_id, v.tenant, v.user_id, v.user_ref, v.department_id,
         v.agent_id, v.agent_version, v.kind, v.parent_run_id,
         v.space_id, v.thread_id, v.conversation_id,
         v.model_provider, v.model_id, COALESCE(v.status, 'running'), v.error_code, v.reason,
         v.steps, v.input_tokens, v.output_tokens, v.total_tokens,
         v.duration_ms, v.started_at, v.completed_at, now()
       FROM unnest(
         $1::varchar[], $2::varchar[], $3::int[], $4::varchar[], $5::int[],
         $6::varchar[], $7::int[], $8::varchar[], $9::varchar[],
         $10::varchar[], $11::varchar[], $12::varchar[],
         $13::varchar[], $14::varchar[], $15::varchar[], $16::varchar[], $17::text[],
         $18::int[], $19::bigint[], $20::bigint[], $21::bigint[],
         $22::int[], $23::timestamptz[], $24::timestamptz[]
       ) WITH ORDINALITY AS v(
         run_id, tenant, user_id, user_ref, department_id,
         agent_id, agent_version, kind, parent_run_id,
         space_id, thread_id, conversation_id,
         model_provider, model_id, status, error_code, reason,
         steps, input_tokens, output_tokens, total_tokens,
         duration_ms, started_at, completed_at, ord
       )
       ORDER BY v.ord ASC
       ON CONFLICT ("run_id") DO UPDATE SET
         "user_id" = COALESCE("agent_run"."user_id", EXCLUDED."user_id"),
         "department_id" = COALESCE(EXCLUDED."department_id", "agent_run"."department_id"),
         "agent_version" = CASE WHEN "agent_run"."agent_version" = 0 THEN EXCLUDED."agent_version" ELSE "agent_run"."agent_version" END,
         "kind" = COALESCE(EXCLUDED."kind", "agent_run"."kind"),
         "parent_run_id" = COALESCE(EXCLUDED."parent_run_id", "agent_run"."parent_run_id"),
         "space_id" = COALESCE(EXCLUDED."space_id", "agent_run"."space_id"),
         "thread_id" = COALESCE(EXCLUDED."thread_id", "agent_run"."thread_id"),
         "conversation_id" = COALESCE(EXCLUDED."conversation_id", "agent_run"."conversation_id"),
         "model_provider" = COALESCE(EXCLUDED."model_provider", "agent_run"."model_provider"),
         "model_id" = COALESCE(EXCLUDED."model_id", "agent_run"."model_id"),
         "started_at" = COALESCE("agent_run"."started_at", EXCLUDED."started_at"),
         "status" = CASE
           WHEN EXCLUDED."completed_at" IS NOT NULL THEN EXCLUDED."status"
           WHEN "agent_run"."completed_at" IS NOT NULL THEN "agent_run"."status"
           ELSE COALESCE(EXCLUDED."status", "agent_run"."status")
         END,
         "error_code" = COALESCE(EXCLUDED."error_code", "agent_run"."error_code"),
         "reason" = COALESCE(EXCLUDED."reason", "agent_run"."reason"),
         "steps" = GREATEST("agent_run"."steps", EXCLUDED."steps"),
         "input_tokens" = "agent_run"."input_tokens" + EXCLUDED."input_tokens",
         "output_tokens" = "agent_run"."output_tokens" + EXCLUDED."output_tokens",
         "total_tokens" = "agent_run"."total_tokens" + EXCLUDED."total_tokens",
         "duration_ms" = COALESCE(EXCLUDED."duration_ms", "agent_run"."duration_ms"),
         "completed_at" = COALESCE(EXCLUDED."completed_at", "agent_run"."completed_at"),
         "updated_at" = now()`,
      [
        runs.map((r) => r.runId),
        runs.map((r) => r.tenant),
        runs.map((r) => r.userId),
        runs.map((r) => r.userRef),
        runs.map((r) => r.departmentId),
        runs.map((r) => r.agentId),
        runs.map((r) => r.agentVersion),
        runs.map((r) => r.kind),
        runs.map((r) => r.parentRunId),
        runs.map((r) => r.spaceId),
        runs.map((r) => r.threadId),
        runs.map((r) => r.conversationId),
        runs.map((r) => r.modelProvider),
        runs.map((r) => r.modelId),
        runs.map((r) => r.status),
        runs.map((r) => r.errorCode),
        runs.map((r) => r.reason),
        runs.map((r) => r.steps),
        runs.map((r) => r.inputTokens),
        runs.map((r) => r.outputTokens),
        runs.map((r) => r.totalTokens),
        runs.map((r) => r.durationMs),
        runs.map((r) => r.startedAt),
        runs.map((r) => r.completedAt),
      ],
    );
  }

  private async upsertWatchesBatch(
    m: EntityManager,
    watches: readonly WatchAggregate[],
  ): Promise<void> {
    await m.query(
      `INSERT INTO "agent_watch" (
         "watch_id", "tenant", "user_id", "user_ref", "department_id",
         "agent_id", "agent_version", "status", "checks", "reason",
         "expires_at", "created_at", "completed_at"
       )
       SELECT
         v.watch_id, v.tenant, v.user_id, v.user_ref, v.department_id,
         v.agent_id, v.agent_version, v.status, v.checks, v.reason,
         v.expires_at, v.created_at, v.completed_at
       FROM unnest(
         $1::varchar[], $2::varchar[], $3::int[], $4::varchar[], $5::int[],
         $6::varchar[], $7::int[], $8::varchar[], $9::int[], $10::text[],
         $11::timestamptz[], $12::timestamptz[], $13::timestamptz[]
       ) WITH ORDINALITY AS v(
         watch_id, tenant, user_id, user_ref, department_id,
         agent_id, agent_version, status, checks, reason,
         expires_at, created_at, completed_at, ord
       )
       ORDER BY v.ord ASC
       ON CONFLICT ("watch_id") DO UPDATE SET
         "department_id" = COALESCE(EXCLUDED."department_id", "agent_watch"."department_id"),
         "expires_at" = COALESCE(EXCLUDED."expires_at", "agent_watch"."expires_at"),
         "checks" = GREATEST("agent_watch"."checks", EXCLUDED."checks"),
         "status" = CASE
           WHEN EXCLUDED."completed_at" IS NOT NULL THEN EXCLUDED."status"
           WHEN "agent_watch"."completed_at" IS NOT NULL THEN "agent_watch"."status"
           ELSE EXCLUDED."status"
         END,
         "reason" = COALESCE(EXCLUDED."reason", "agent_watch"."reason"),
         "completed_at" = COALESCE(EXCLUDED."completed_at", "agent_watch"."completed_at")`,
      [
        watches.map((w) => w.watchId),
        watches.map((w) => w.tenant),
        watches.map((w) => w.userId),
        watches.map((w) => w.userRef),
        watches.map((w) => w.departmentId),
        watches.map((w) => w.agentId),
        watches.map((w) => w.agentVersion),
        watches.map((w) => w.status),
        watches.map((w) => w.checks),
        watches.map((w) => w.reason),
        watches.map((w) => w.expiresAt),
        watches.map((w) => w.createdAt),
        watches.map((w) => w.completedAt),
      ],
    );
  }

  private async upsertUsageDailyBatch(
    m: EntityManager,
    rows: readonly UsageDailyAggregate[],
  ): Promise<void> {
    await m.query(
      `INSERT INTO "usage_daily" (
         "day", "tenant", "user_ref", "agent_id", "model_id", "space_id",
         "user_id", "department_id", "model_provider",
         "runs_count", "turns_count", "tool_calls_count", "denied_count",
         "input_tokens", "output_tokens", "total_tokens"
       )
       SELECT
         v.day, v.tenant, v.user_ref, v.agent_id, v.model_id, v.space_id,
         v.user_id, v.department_id, v.model_provider,
         v.runs_count, v.turns_count, v.tool_calls_count, v.denied_count,
         v.input_tokens, v.output_tokens, v.total_tokens
       FROM unnest(
         $1::date[], $2::varchar[], $3::varchar[], $4::varchar[], $5::varchar[], $6::varchar[],
         $7::int[], $8::int[], $9::varchar[],
         $10::int[], $11::int[], $12::int[], $13::int[],
         $14::bigint[], $15::bigint[], $16::bigint[]
       ) WITH ORDINALITY AS v(
         day, tenant, user_ref, agent_id, model_id, space_id,
         user_id, department_id, model_provider,
         runs_count, turns_count, tool_calls_count, denied_count,
         input_tokens, output_tokens, total_tokens, ord
       )
       ORDER BY v.ord ASC
       ON CONFLICT ("day", "tenant", "user_ref", "agent_id", "model_id", "space_id") DO UPDATE SET
         "user_id" = COALESCE("usage_daily"."user_id", EXCLUDED."user_id"),
         "department_id" = COALESCE("usage_daily"."department_id", EXCLUDED."department_id"),
         "model_provider" = COALESCE(EXCLUDED."model_provider", "usage_daily"."model_provider"),
         "runs_count" = "usage_daily"."runs_count" + EXCLUDED."runs_count",
         "turns_count" = "usage_daily"."turns_count" + EXCLUDED."turns_count",
         "tool_calls_count" = "usage_daily"."tool_calls_count" + EXCLUDED."tool_calls_count",
         "denied_count" = "usage_daily"."denied_count" + EXCLUDED."denied_count",
         "input_tokens" = "usage_daily"."input_tokens" + EXCLUDED."input_tokens",
         "output_tokens" = "usage_daily"."output_tokens" + EXCLUDED."output_tokens",
         "total_tokens" = "usage_daily"."total_tokens" + EXCLUDED."total_tokens"`,
      [
        rows.map((r) => r.day),
        rows.map((r) => r.tenant),
        rows.map((r) => r.userRef),
        rows.map((r) => r.agentId),
        rows.map((r) => r.modelId),
        rows.map((r) => r.spaceId),
        rows.map((r) => r.userId),
        rows.map((r) => r.departmentId),
        rows.map((r) => r.modelProvider),
        rows.map((r) => r.runs),
        rows.map((r) => r.turns),
        rows.map((r) => r.toolCalls),
        rows.map((r) => r.denied),
        rows.map((r) => r.inputTokens),
        rows.map((r) => r.outputTokens),
        rows.map((r) => r.totalTokens),
      ],
    );
  }
}
