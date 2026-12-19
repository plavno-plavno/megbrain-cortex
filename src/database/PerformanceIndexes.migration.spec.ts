import { QueryRunner } from 'typeorm';
import { PerformanceIndexes1798000000000 } from './migrations/1798000000000-PerformanceIndexes';

describe('PerformanceIndexes1798000000000 migration', () => {
  const migration = new PerformanceIndexes1798000000000();

  const expectedIndexes = [
    'IDX_audit_record_at_id',
    'IDX_audit_record_action_at',
    'IDX_audit_record_actor_at',
    'IDX_agent_run_tenant_effective_ts',
    'IDX_agent_run_event_run_type',
    'IDX_agent_watch_tenant_user_ref',
    'IDX_usage_daily_tenant_user_day',
    'IDX_run_permission_set_run_id_desc',
    'IDX_outbox_event_unpublished',
    'IDX_outbox_event_published_at',
  ];

  it('creates all target performance and retention indexes idempotently in up()', async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: jest.fn((sql: string) => {
        queries.push(sql);
        return Promise.resolve();
      }),
    } as unknown as QueryRunner;

    await migration.up(queryRunner);

    expect(queries).toHaveLength(expectedIndexes.length);
    for (const sql of queries) {
      expect(sql).toMatch(/^CREATE INDEX IF NOT EXISTS /);
    }
    for (const name of expectedIndexes) {
      expect(queries.some((sql) => sql.includes(`"${name}"`))).toBe(true);
    }

    // Verify critical expressions and predicates
    expect(
      queries.some((sql) =>
        sql.includes(
          `ON "agent_run" ("tenant", COALESCE("started_at", "updated_at") DESC)`,
        ),
      ),
    ).toBe(true);
    expect(
      queries.some((sql) =>
        sql.includes(
          `ON "outbox_event" ("createdAt" ASC, "id" ASC) WHERE "publishedAt" IS NULL`,
        ),
      ),
    ).toBe(true);
    expect(
      queries.some((sql) =>
        sql.includes(`ON "run_permission_set" ("runId", "id" DESC)`),
      ),
    ).toBe(true);
    expect(
      queries.some((sql) =>
        sql.includes(`ON "usage_daily" ("tenant", "user_ref", "day" DESC)`),
      ),
    ).toBe(true);
  });

  it('drops every created index idempotently in down() without touching table data', async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: jest.fn((sql: string) => {
        queries.push(sql);
        return Promise.resolve();
      }),
    } as unknown as QueryRunner;

    await migration.down(queryRunner);

    expect(queries).toHaveLength(expectedIndexes.length);
    for (const sql of queries) {
      expect(sql).toMatch(/^DROP INDEX IF EXISTS /);
      expect(sql).not.toMatch(/DROP TABLE|TRUNCATE|DELETE/i);
    }
    for (const name of expectedIndexes) {
      expect(queries.some((sql) => sql.includes(`"${name}"`))).toBe(true);
    }
  });
});
