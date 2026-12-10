import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Совместные пространства (collaborative-spaces, задача 1.1):
 * таблицы `space`, `space_member`, `space_agent`, `space_connection` и поля
 * `space_id`, `thread_id` в `run_grant`.
 */
export class CollaborativeSpaces1797100000000 implements MigrationInterface {
  name = 'CollaborativeSpaces1797100000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE "space" (
      "id" varchar(64) PRIMARY KEY,
      "tenant" varchar(64) NOT NULL,
      "slug" varchar(100) NOT NULL,
      "title" varchar(200) NOT NULL,
      "description" text NOT NULL DEFAULT '',
      "owner_id" integer NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
      "status" varchar(16) NOT NULL DEFAULT 'active',
      "orphaned" boolean NOT NULL DEFAULT false,
      "quota_bytes" bigint NOT NULL DEFAULT '5368709120',
      "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "UQ_space_tenant_slug" UNIQUE ("tenant", "slug")
    )`);
    await q.query(
      `CREATE INDEX "IDX_space_tenant_status" ON "space" ("tenant", "status")`,
    );

    await q.query(`CREATE TABLE "space_member" (
      "id" SERIAL PRIMARY KEY,
      "space_id" varchar(64) NOT NULL REFERENCES "space"("id") ON DELETE CASCADE,
      "subject_type" varchar(16) NOT NULL DEFAULT 'user',
      "subject_id" integer NOT NULL,
      "role" varchar(16) NOT NULL,
      "added_by" varchar(200) NOT NULL,
      "added_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "UQ_space_member_subject" UNIQUE ("space_id", "subject_type", "subject_id")
    )`);
    await q.query(
      `CREATE INDEX "IDX_space_member_subject" ON "space_member" ("subject_type", "subject_id")`,
    );

    await q.query(`CREATE TABLE "space_agent" (
      "id" SERIAL PRIMARY KEY,
      "space_id" varchar(64) NOT NULL REFERENCES "space"("id") ON DELETE CASCADE,
      "agent_id" varchar(100) NOT NULL REFERENCES "agent"("id") ON DELETE CASCADE,
      "added_by" varchar(200) NOT NULL,
      "added_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "UQ_space_agent_unique" UNIQUE ("space_id", "agent_id")
    )`);
    await q.query(
      `CREATE INDEX "IDX_space_agent_agent_id" ON "space_agent" ("agent_id")`,
    );

    await q.query(`CREATE TABLE "space_connection" (
      "id" SERIAL PRIMARY KEY,
      "space_id" varchar(64) NOT NULL REFERENCES "space"("id") ON DELETE CASCADE,
      "connection_id" varchar(64) NOT NULL REFERENCES "connection"("id") ON DELETE CASCADE,
      "allowed_tools" text[] NULL,
      "added_by" varchar(200) NOT NULL,
      "added_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "UQ_space_connection_unique" UNIQUE ("space_id", "connection_id")
    )`);
    await q.query(
      `CREATE INDEX "IDX_space_connection_connection_id" ON "space_connection" ("connection_id")`,
    );

    await q.query(`ALTER TABLE "run_grant"
      ADD "space_id" varchar(64) NULL,
      ADD "thread_id" varchar(200) NULL`);
    await q.query(
      `CREATE INDEX "IDX_run_grant_space_id" ON "run_grant" ("space_id")`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "IDX_run_grant_space_id"`);
    await q.query(`ALTER TABLE "run_grant"
      DROP COLUMN IF EXISTS "thread_id",
      DROP COLUMN IF EXISTS "space_id"`);
    await q.query(`DROP TABLE IF EXISTS "space_connection"`);
    await q.query(`DROP TABLE IF EXISTS "space_agent"`);
    await q.query(`DROP TABLE IF EXISTS "space_member"`);
    await q.query(`DROP TABLE IF EXISTS "space"`);
  }
}
