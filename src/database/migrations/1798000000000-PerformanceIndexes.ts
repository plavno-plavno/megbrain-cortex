import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Performance & reliability stage 1 indexes:
 * 1. `audit_record` keyset/filter indexes (`at DESC, id DESC`, `action`, `actor`)
 * 2. `agent_run` effective-timestamp expression index (`tenant, COALESCE(started_at, updated_at) DESC`)
 * 3. `agent_run_event` composite index (`run_id, type`)
 * 4. `agent_watch` tenant+user composite index (`tenant, user_ref`)
 * 5. `usage_daily` tenant+user+day composite index (`tenant, user_ref, day DESC`)
 * 6. `run_permission_set` latest-per-run index (`"runId", id DESC`)
 * 7. `outbox_event` partial unpublished polling index (`"createdAt" ASC, id ASC WHERE "publishedAt" IS NULL`)
 *    plus partial published retention index (`"publishedAt" WHERE "publishedAt" IS NOT NULL`).
 *
 * Note: `quota_usage_entry ("created_at")` is already indexed by `IDX_quota_usage_entry_created_at`
 * from migration `1797400000000-StructuredTokenQuotas`.
 */
export class PerformanceIndexes1798000000000 implements MigrationInterface {
  name = 'PerformanceIndexes1798000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_record_at_id" ON "audit_record" ("at" DESC, "id" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_record_action_at" ON "audit_record" ("action", "at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_record_actor_at" ON "audit_record" ("actor", "at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_agent_run_tenant_effective_ts" ON "agent_run" ("tenant", COALESCE("started_at", "updated_at") DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_agent_run_event_run_type" ON "agent_run_event" ("run_id", "type")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_agent_watch_tenant_user_ref" ON "agent_watch" ("tenant", "user_ref")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_usage_daily_tenant_user_day" ON "usage_daily" ("tenant", "user_ref", "day" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_run_permission_set_run_id_desc" ON "run_permission_set" ("runId", "id" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_outbox_event_unpublished" ON "outbox_event" ("createdAt" ASC, "id" ASC) WHERE "publishedAt" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_outbox_event_published_at" ON "outbox_event" ("publishedAt") WHERE "publishedAt" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_outbox_event_published_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_outbox_event_unpublished"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_run_permission_set_run_id_desc"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_usage_daily_tenant_user_day"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_agent_watch_tenant_user_ref"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_agent_run_event_run_type"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_agent_run_tenant_effective_ts"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_audit_record_actor_at"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_audit_record_action_at"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_audit_record_at_id"`);
  }
}
