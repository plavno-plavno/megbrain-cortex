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

@Injectable()
export class ObservabilityIngestService {
  private readonly log = new Logger(ObservabilityIngestService.name);

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async ingestEvents(rawEvents: unknown[]): Promise<IngestResult> {
    const res: IngestResult = { processed: 0, duplicates: 0, rejected: 0 };
    for (const raw of rawEvents) {
      const parsed = parseTier1AgentEvent(raw);
      if (!parsed.ok) {
        res.rejected += 1;
        this.log.warn(`dropped mb.agent.events message (${parsed.code})`);
        continue;
      }
      const inserted = await this.ingestOne(parsed.event);
      if (inserted) res.processed += 1;
      else res.duplicates += 1;
    }
    return res;
  }

  private async ingestOne(event: Tier1AgentEvent): Promise<boolean> {
    return this.ds.transaction(async (m) => {
      const at = new Date(event.time);
      const day = at.toISOString().slice(0, 10);
      const userId = parseUserRef(event.user) ?? null;
      const runKey = 'runId' in event ? event.runId : event.watchId;

      const parsedSeq = extractEventSeq(event.id, -1);
      const seq = parsedSeq >= 0 ? parsedSeq : await this.nextSeq(m, runKey);

      const gate: { event_id: string }[] = await m.query(
        `INSERT INTO "agent_run_event" (
           "event_id", "run_id", "seq", "type", "at",
           "tool", "tool_call_id", "outcome", "error_code", "duration_ms",
           "request_id", "policy", "decision", "decided_by", "decided_by_user_id",
           "turn", "steps", "usage_json", "artifact_path"
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10,
           $11, $12, $13, $14, $15,
           $16, $17, $18, $19
         )
         ON CONFLICT ("event_id") DO NOTHING
         RETURNING "event_id"`,
        [
          event.id,
          runKey,
          seq,
          event.type,
          at,
          'tool' in event ? event.tool : null,
          event.type === 'tool.called' ? event.toolCallId : null,
          event.type === 'tool.called' ? event.outcome : null,
          event.type === 'tool.called' ? (event.errorCode ?? null) : null,
          'durationMs' in event ? event.durationMs : null,
          'requestId' in event ? event.requestId : null,
          event.type === 'approval.requested' ? event.policy : null,
          event.type === 'approval.decided' ? event.decision : null,
          event.type === 'approval.decided' ? event.decidedBy : null,
          event.type === 'approval.decided'
            ? (event.decidedByUserId ?? null)
            : null,
          event.type === 'turn.completed' ? event.turn : null,
          event.type === 'turn.completed' ? event.steps : null,
          'usage' in event ? JSON.stringify(event.usage) : null,
          event.type === 'tool.called' ? (event.artifactPath ?? null) : null,
        ],
      );
      if (gate.length === 0) return false;

      if (!('runId' in event)) {
        await this.projectWatchEvent(m, event, userId, at);
        return true;
      }

      const deptId = await this.lookupDepartmentId(m, userId);

      if (event.type === 'run.started') {
        const grantRows: { parentRunId: string | null }[] = await m.query(
          `SELECT "parentRunId" FROM "run_grant" WHERE "runId" = $1`,
          [event.runId],
        );
        const parentRunId =
          event.parentRunId ?? grantRows[0]?.parentRunId ?? null;

        await m.query(
          `INSERT INTO "agent_run" (
             "run_id", "tenant", "user_id", "user_ref", "department_id",
             "agent_id", "agent_version", "kind", "parent_run_id",
             "space_id", "thread_id", "conversation_id",
             "model_provider", "model_id", "status", "started_at", "updated_at"
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9,
             $10, $11, $12,
             $13, $14, 'running', $15, now()
           )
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
             "status" = CASE WHEN "agent_run"."completed_at" IS NOT NULL THEN "agent_run"."status" ELSE 'running' END,
             "updated_at" = now()`,
          [
            event.runId,
            event.tenant,
            userId,
            event.user,
            deptId,
            event.agent.id,
            event.agent.version,
            event.kind ?? null,
            parentRunId,
            event.spaceId ?? null,
            event.threadId ?? null,
            event.conversationId ?? null,
            event.model?.provider ?? null,
            event.model?.id ?? null,
            at,
          ],
        );

        await this.bumpUsageDaily(m, {
          day,
          tenant: event.tenant,
          userId,
          userRef: event.user,
          departmentId: deptId,
          agentId: event.agent.id,
          modelProvider: event.model?.provider ?? null,
          modelId: event.model?.id ?? '',
          spaceId: event.spaceId ?? '',
          runs: 1,
        });
        return true;
      }

      const existing = await this.ensureRunPlaceholder(
        m,
        event,
        userId,
        deptId,
        at,
      );
      const effectiveDeptId = existing.department_id ?? deptId;
      const effectiveModelProvider =
        ('model' in event ? event.model?.provider : undefined) ??
        existing.model_provider ??
        null;
      const effectiveModelId =
        ('model' in event ? event.model?.id : undefined) ??
        existing.model_id ??
        '';
      const effectiveSpaceId = event.spaceId ?? existing.space_id ?? '';

      if (event.type === 'turn.completed') {
        await m.query(
          `UPDATE "agent_run" SET
             "steps" = GREATEST("steps", $2),
             "input_tokens" = "input_tokens" + $3,
             "output_tokens" = "output_tokens" + $4,
             "total_tokens" = "total_tokens" + $5,
             "model_provider" = COALESCE($6, "model_provider"),
             "model_id" = COALESCE($7, "model_id"),
             "kind" = COALESCE($8, "kind"),
             "space_id" = COALESCE($9, "space_id"),
             "thread_id" = COALESCE($10, "thread_id"),
             "conversation_id" = COALESCE($11, "conversation_id"),
             "updated_at" = now()
           WHERE "run_id" = $1`,
          [
            event.runId,
            event.steps,
            event.usage.inputTokens,
            event.usage.outputTokens,
            event.usage.totalTokens,
            event.model?.provider ?? null,
            event.model?.id ?? null,
            event.kind ?? null,
            event.spaceId ?? null,
            event.threadId ?? null,
            event.conversationId ?? null,
          ],
        );
        await this.bumpUsageDaily(m, {
          day,
          tenant: event.tenant,
          userId,
          userRef: event.user,
          departmentId: effectiveDeptId,
          agentId: event.agent.id,
          modelProvider: effectiveModelProvider,
          modelId: effectiveModelId,
          spaceId: effectiveSpaceId,
          turns: 1,
          inputTokens: event.usage.inputTokens,
          outputTokens: event.usage.outputTokens,
          totalTokens: event.usage.totalTokens,
        });
        return true;
      }

      if (event.type === 'tool.called') {
        await m.query(
          `UPDATE "agent_run" SET
             "error_code" = COALESCE($2, "error_code"),
             "updated_at" = now()
           WHERE "run_id" = $1`,
          [
            event.runId,
            event.outcome === 'failed' ? (event.errorCode ?? null) : null,
          ],
        );
        await this.bumpUsageDaily(m, {
          day,
          tenant: event.tenant,
          userId,
          userRef: event.user,
          departmentId: effectiveDeptId,
          agentId: event.agent.id,
          modelProvider: effectiveModelProvider,
          modelId: effectiveModelId,
          spaceId: effectiveSpaceId,
          toolCalls: 1,
          denied: event.outcome === 'denied' ? 1 : 0,
        });
        return true;
      }

      if (
        event.type === 'approval.requested' ||
        event.type === 'approval.decided'
      ) {
        await m.query(
          `UPDATE "agent_run" SET "updated_at" = now() WHERE "run_id" = $1`,
          [event.runId],
        );
        return true;
      }

      if (event.type === 'run.completed') {
        // Fallback-токены применяем только если ранее не было turn.completed, чтобы не задвоить счётчики.
        const turnCheck: { has_turns: boolean }[] = await m.query(
          `SELECT EXISTS (
             SELECT 1 FROM "agent_run_event"
              WHERE "run_id" = $1 AND "type" = 'turn.completed'
           ) AS has_turns`,
          [event.runId],
        );
        const applyFallbackUsage = !turnCheck[0]?.has_turns;
        await m.query(
          `UPDATE "agent_run" SET
             "status" = $2,
             "duration_ms" = $3,
             "completed_at" = $4,
             "reason" = COALESCE($5, "reason"),
             "model_provider" = COALESCE($6, "model_provider"),
             "model_id" = COALESCE($7, "model_id"),
             "input_tokens" = CASE WHEN $8 THEN "input_tokens" + $9 ELSE "input_tokens" END,
             "output_tokens" = CASE WHEN $8 THEN "output_tokens" + $10 ELSE "output_tokens" END,
             "total_tokens" = CASE WHEN $8 THEN "total_tokens" + $11 ELSE "total_tokens" END,
             "updated_at" = now()
           WHERE "run_id" = $1`,
          [
            event.runId,
            event.status,
            event.durationMs,
            at,
            event.reason ?? null,
            event.model?.provider ?? null,
            event.model?.id ?? null,
            applyFallbackUsage,
            event.usage.inputTokens,
            event.usage.outputTokens,
            event.usage.totalTokens,
          ],
        );
        if (applyFallbackUsage && event.usage.totalTokens > 0) {
          await this.bumpUsageDaily(m, {
            day,
            tenant: event.tenant,
            userId,
            userRef: event.user,
            departmentId: effectiveDeptId,
            agentId: event.agent.id,
            modelProvider: effectiveModelProvider,
            modelId: effectiveModelId,
            spaceId: effectiveSpaceId,
            inputTokens: event.usage.inputTokens,
            outputTokens: event.usage.outputTokens,
            totalTokens: event.usage.totalTokens,
          });
        }
        return true;
      }

      return true;
    });
  }

  private async nextSeq(m: EntityManager, runKey: string): Promise<number> {
    const rows: { next_seq: number }[] = await m.query(
      `SELECT COALESCE(MAX("seq"), -1) + 1 AS next_seq FROM "agent_run_event" WHERE "run_id" = $1`,
      [runKey],
    );
    return rows[0]?.next_seq ?? 0;
  }

  private async lookupDepartmentId(
    m: EntityManager,
    userId: number | null,
  ): Promise<number | null> {
    if (userId === null) return null;
    const rows: { departmentId: number | null }[] = await m.query(
      `SELECT "departmentId" FROM "user" WHERE "id" = $1`,
      [userId],
    );
    return rows[0]?.departmentId ?? null;
  }

  private async ensureRunPlaceholder(
    m: EntityManager,
    event: Extract<Tier1AgentEvent, { runId: string }>,
    userId: number | null,
    deptId: number | null,
    at: Date,
  ): Promise<{
    department_id: number | null;
    model_provider: string | null;
    model_id: string | null;
    space_id: string | null;
  }> {
    await m.query(
      `INSERT INTO "agent_run" (
         "run_id", "tenant", "user_id", "user_ref", "department_id",
         "agent_id", "agent_version", "kind",
         "space_id", "thread_id", "conversation_id",
         "status", "started_at", "updated_at"
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8,
         $9, $10, $11,
         'running', $12, now()
       )
       ON CONFLICT ("run_id") DO NOTHING`,
      [
        event.runId,
        event.tenant,
        userId,
        event.user,
        deptId,
        event.agent.id,
        event.agent.version,
        event.kind ?? null,
        event.spaceId ?? null,
        event.threadId ?? null,
        event.conversationId ?? null,
        at,
      ],
    );
    const rows: {
      department_id: number | null;
      model_provider: string | null;
      model_id: string | null;
      space_id: string | null;
    }[] = await m.query(
      `SELECT "department_id", "model_provider", "model_id", "space_id"
         FROM "agent_run" WHERE "run_id" = $1`,
      [event.runId],
    );
    return (
      rows[0] ?? {
        department_id: deptId,
        model_provider: null,
        model_id: null,
        space_id: event.spaceId ?? null,
      }
    );
  }

  private async projectWatchEvent(
    m: EntityManager,
    event: Extract<Tier1AgentEvent, { watchId: string }>,
    userId: number | null,
    at: Date,
  ): Promise<void> {
    const deptId = await this.lookupDepartmentId(m, userId);
    if (event.type === 'watch.created') {
      await m.query(
        `INSERT INTO "agent_watch" (
           "watch_id", "tenant", "user_id", "user_ref", "department_id",
           "agent_id", "agent_version", "status", "checks",
           "expires_at", "created_at"
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', 0, $8, $9)
         ON CONFLICT ("watch_id") DO UPDATE SET
           "department_id" = COALESCE(EXCLUDED."department_id", "agent_watch"."department_id"),
           "expires_at" = COALESCE(EXCLUDED."expires_at", "agent_watch"."expires_at")`,
        [
          event.watchId,
          event.tenant,
          userId,
          event.user,
          deptId,
          event.agent.id,
          event.agent.version,
          new Date(event.expiresAt),
          at,
        ],
      );
      return;
    }
    if (event.type === 'watch.fired') {
      await m.query(
        `INSERT INTO "agent_watch" (
           "watch_id", "tenant", "user_id", "user_ref", "department_id",
           "agent_id", "agent_version", "status", "checks", "created_at"
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9)
         ON CONFLICT ("watch_id") DO UPDATE SET
           "checks" = GREATEST("agent_watch"."checks", EXCLUDED."checks")`,
        [
          event.watchId,
          event.tenant,
          userId,
          event.user,
          deptId,
          event.agent.id,
          event.agent.version,
          event.check,
          at,
        ],
      );
      return;
    }
    if (event.type === 'watch.completed') {
      await m.query(
        `INSERT INTO "agent_watch" (
           "watch_id", "tenant", "user_id", "user_ref", "department_id",
           "agent_id", "agent_version", "status", "checks", "reason",
           "created_at", "completed_at"
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
         ON CONFLICT ("watch_id") DO UPDATE SET
           "status" = EXCLUDED."status",
           "checks" = GREATEST("agent_watch"."checks", EXCLUDED."checks"),
           "reason" = EXCLUDED."reason",
           "completed_at" = EXCLUDED."completed_at"`,
        [
          event.watchId,
          event.tenant,
          userId,
          event.user,
          deptId,
          event.agent.id,
          event.agent.version,
          event.reason,
          event.checks,
          event.reason,
          at,
        ],
      );
    }
  }

  private async bumpUsageDaily(
    m: EntityManager,
    inc: {
      day: string;
      tenant: string;
      userId: number | null;
      userRef: string;
      departmentId: number | null;
      agentId: string;
      modelProvider: string | null;
      modelId: string;
      spaceId: string;
      runs?: number;
      turns?: number;
      toolCalls?: number;
      denied?: number;
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
    },
  ): Promise<void> {
    await m.query(
      `INSERT INTO "usage_daily" (
         "day", "tenant", "user_ref", "agent_id", "model_id", "space_id",
         "user_id", "department_id", "model_provider",
         "runs_count", "turns_count", "tool_calls_count", "denied_count",
         "input_tokens", "output_tokens", "total_tokens"
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9,
         $10, $11, $12, $13,
         $14, $15, $16
       )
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
        inc.day,
        inc.tenant,
        inc.userRef,
        inc.agentId,
        inc.modelId,
        inc.spaceId,
        inc.userId,
        inc.departmentId,
        inc.modelProvider,
        inc.runs ?? 0,
        inc.turns ?? 0,
        inc.toolCalls ?? 0,
        inc.denied ?? 0,
        inc.inputTokens ?? 0,
        inc.outputTokens ?? 0,
        inc.totalTokens ?? 0,
      ],
    );
  }
}
