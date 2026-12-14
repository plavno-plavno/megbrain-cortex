import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Renewable weighted token quotas (`token-quotas`, task 1.1):
 * - Creates singleton `quota_policy` (`id = 1`) with default weights (0.25 / 0.05 / 1.0) and 5h session / weekly UTC defaults.
 * - Adds nullable `session_quota_units` and `weekly_quota_units` (`bigint`) to `role` and `departments`.
 * - Creates `user_quota_override`, `quota_usage_window`, and `quota_usage_entry` (with `created_at` index for retention).
 */
export class StructuredTokenQuotas1797400000000 implements MigrationInterface {
  name = 'StructuredTokenQuotas1797400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "quota_policy" (
        "id" integer PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
        "session_window_hours" integer NOT NULL DEFAULT 5,
        "weekly_reset_day" integer NOT NULL DEFAULT 1,
        "weekly_reset_hour" integer NOT NULL DEFAULT 0,
        "timezone" varchar(64) NOT NULL DEFAULT 'UTC',
        "input_weight" double precision NOT NULL DEFAULT 0.25,
        "cached_input_weight" double precision NOT NULL DEFAULT 0.05,
        "output_weight" double precision NOT NULL DEFAULT 1.0,
        "default_session_quota_units" bigint NULL,
        "default_weekly_quota_units" bigint NULL,
        "tenant_session_quota_units" bigint NULL,
        "tenant_weekly_quota_units" bigint NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `INSERT INTO "quota_policy" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING`,
    );

    await q.query(`
      ALTER TABLE "role"
        ADD COLUMN "session_quota_units" bigint NULL,
        ADD COLUMN "weekly_quota_units" bigint NULL
    `);

    await q.query(`
      ALTER TABLE "departments"
        ADD COLUMN "session_quota_units" bigint NULL,
        ADD COLUMN "weekly_quota_units" bigint NULL
    `);

    await q.query(`
      CREATE TABLE "user_quota_override" (
        "user_id" integer PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
        "session_quota_units" bigint NULL,
        "weekly_quota_units" bigint NULL,
        "expires_at" timestamptz NULL,
        "note" text NULL,
        "updated_by" varchar(100) NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await q.query(`
      CREATE TABLE "quota_usage_window" (
        "scope_type" varchar(16) NOT NULL,
        "scope_id" bigint NOT NULL,
        "window_kind" varchar(16) NOT NULL,
        "window_start" timestamptz NOT NULL,
        "window_end" timestamptz NOT NULL,
        "used_units" bigint NOT NULL DEFAULT 0,
        "bonus_units" bigint NOT NULL DEFAULT 0,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("scope_type", "scope_id", "window_kind")
      )
    `);

    await q.query(`
      CREATE TABLE "quota_usage_entry" (
        "run_id" varchar(200) NOT NULL,
        "step_id" varchar(200) NOT NULL,
        "user_id" integer NOT NULL,
        "department_ids" integer[] NOT NULL DEFAULT '{}',
        "model_provider" varchar(100) NOT NULL,
        "model_id" varchar(200) NOT NULL,
        "input_tokens" integer NOT NULL,
        "cached_input_tokens" integer NOT NULL DEFAULT 0,
        "output_tokens" integer NOT NULL,
        "weighted_units" bigint NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("run_id", "step_id")
      )
    `);

    await q.query(`
      CREATE INDEX "IDX_quota_usage_entry_created_at"
        ON "quota_usage_entry" ("created_at")
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "IDX_quota_usage_entry_created_at"`);
    await q.query(`DROP TABLE IF EXISTS "quota_usage_entry"`);
    await q.query(`DROP TABLE IF EXISTS "quota_usage_window"`);
    await q.query(`DROP TABLE IF EXISTS "user_quota_override"`);
    await q.query(`
      ALTER TABLE "departments"
        DROP COLUMN IF EXISTS "weekly_quota_units",
        DROP COLUMN IF EXISTS "session_quota_units"
    `);
    await q.query(`
      ALTER TABLE "role"
        DROP COLUMN IF EXISTS "weekly_quota_units",
        DROP COLUMN IF EXISTS "session_quota_units"
    `);
    await q.query(`DROP TABLE IF EXISTS "quota_policy"`);
  }
}
