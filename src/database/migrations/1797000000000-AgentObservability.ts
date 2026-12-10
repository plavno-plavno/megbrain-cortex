import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Проекции наблюдаемости агентов (user-agent-observability, задача 2.1):
 * `agent_run`, `agent_run_event`, `agent_watch` и `usage_daily` (только метаданные Tier 1).
 */
export class AgentObservability1797000000000 implements MigrationInterface {
  name = 'AgentObservability1797000000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE "agent_run" (
      "run_id" varchar(200) PRIMARY KEY,
      "tenant" varchar(100) NOT NULL,
      "user_id" integer NULL,
      "user_ref" varchar(100) NOT NULL,
      "department_id" integer NULL,
      "agent_id" varchar(100) NOT NULL,
      "agent_version" integer NOT NULL DEFAULT 0,
      "kind" varchar(32) NULL,
      "parent_run_id" varchar(200) NULL,
      "space_id" varchar(200) NULL,
      "thread_id" varchar(200) NULL,
      "conversation_id" varchar(200) NULL,
      "model_provider" varchar(100) NULL,
      "model_id" varchar(200) NULL,
      "status" varchar(32) NOT NULL DEFAULT 'running',
      "error_code" varchar(100) NULL,
      "reason" text NULL,
      "steps" integer NOT NULL DEFAULT 0,
      "input_tokens" bigint NOT NULL DEFAULT '0',
      "output_tokens" bigint NOT NULL DEFAULT '0',
      "total_tokens" bigint NOT NULL DEFAULT '0',
      "duration_ms" integer NULL,
      "started_at" TIMESTAMP WITH TIME ZONE NULL,
      "completed_at" TIMESTAMP WITH TIME ZONE NULL,
      "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
    )`);
    await q.query(
      `CREATE INDEX "IDX_agent_run_user_id" ON "agent_run" ("user_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_run_user_ref" ON "agent_run" ("user_ref")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_run_department_id" ON "agent_run" ("department_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_run_agent_id" ON "agent_run" ("agent_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_run_space_id" ON "agent_run" ("space_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_run_parent_run_id" ON "agent_run" ("parent_run_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_run_status" ON "agent_run" ("status")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_run_tenant_started" ON "agent_run" ("tenant", "started_at" DESC)`,
    );

    await q.query(`CREATE TABLE "agent_run_event" (
      "event_id" varchar(300) PRIMARY KEY,
      "run_id" varchar(200) NOT NULL,
      "seq" integer NOT NULL DEFAULT 0,
      "type" varchar(50) NOT NULL,
      "at" TIMESTAMP WITH TIME ZONE NOT NULL,
      "tool" varchar(200) NULL,
      "tool_call_id" varchar(200) NULL,
      "outcome" varchar(64) NULL,
      "error_code" varchar(100) NULL,
      "duration_ms" integer NULL,
      "request_id" varchar(200) NULL,
      "policy" varchar(64) NULL,
      "decision" varchar(64) NULL,
      "decided_by" varchar(100) NULL,
      "decided_by_user_id" varchar(100) NULL,
      "turn" integer NULL,
      "steps" integer NULL,
      "usage_json" jsonb NULL,
      "artifact_path" text NULL
    )`);
    await q.query(
      `CREATE INDEX "IDX_agent_run_event_run_seq_at" ON "agent_run_event" ("run_id", "seq", "at")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_run_event_at" ON "agent_run_event" ("at")`,
    );

    await q.query(`CREATE TABLE "agent_watch" (
      "watch_id" varchar(200) PRIMARY KEY,
      "tenant" varchar(100) NOT NULL,
      "user_id" integer NULL,
      "user_ref" varchar(100) NOT NULL,
      "department_id" integer NULL,
      "agent_id" varchar(100) NOT NULL,
      "agent_version" integer NOT NULL DEFAULT 0,
      "status" varchar(32) NOT NULL DEFAULT 'active',
      "checks" integer NOT NULL DEFAULT 0,
      "reason" text NULL,
      "expires_at" TIMESTAMP WITH TIME ZONE NULL,
      "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
      "completed_at" TIMESTAMP WITH TIME ZONE NULL
    )`);
    await q.query(
      `CREATE INDEX "IDX_agent_watch_user_id" ON "agent_watch" ("user_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_watch_department_id" ON "agent_watch" ("department_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_agent_watch_status" ON "agent_watch" ("status")`,
    );

    await q.query(`CREATE TABLE "usage_daily" (
      "day" date NOT NULL,
      "tenant" varchar(100) NOT NULL,
      "user_ref" varchar(100) NOT NULL,
      "agent_id" varchar(100) NOT NULL,
      "model_id" varchar(200) NOT NULL DEFAULT '',
      "space_id" varchar(200) NOT NULL DEFAULT '',
      "user_id" integer NULL,
      "department_id" integer NULL,
      "model_provider" varchar(100) NULL,
      "runs_count" integer NOT NULL DEFAULT 0,
      "turns_count" integer NOT NULL DEFAULT 0,
      "tool_calls_count" integer NOT NULL DEFAULT 0,
      "denied_count" integer NOT NULL DEFAULT 0,
      "input_tokens" bigint NOT NULL DEFAULT '0',
      "output_tokens" bigint NOT NULL DEFAULT '0',
      "total_tokens" bigint NOT NULL DEFAULT '0',
      PRIMARY KEY ("day", "tenant", "user_ref", "agent_id", "model_id", "space_id")
    )`);
    await q.query(
      `CREATE INDEX "IDX_usage_daily_user_id" ON "usage_daily" ("user_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_usage_daily_department_id" ON "usage_daily" ("department_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_usage_daily_day" ON "usage_daily" ("day")`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "usage_daily"`);
    await q.query(`DROP TABLE IF EXISTS "agent_watch"`);
    await q.query(`DROP TABLE IF EXISTS "agent_run_event"`);
    await q.query(`DROP TABLE IF EXISTS "agent_run"`);
  }
}
