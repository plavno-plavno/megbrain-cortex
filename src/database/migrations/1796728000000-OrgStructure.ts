import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Org structure and directory (active-directory-sync, task 1.1):
 * - department tree: parent, source, external id, archived flag; name is unique within parent;
 * - `ancestors` — path from root to the department inclusive, maintained by a trigger. This makes the effective roles
 *   view a simple join, with the user filter applied before expanding the tree (design, decision 1);
 * - department roles, directory fields on user, sync reports.
 */
export class OrgStructure1796728000000 implements MigrationInterface {
  name = 'OrgStructure1796728000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "departments" DROP CONSTRAINT "UQ_8681da666ad9699d568b3e91064"`,
    );
    await q.query(`ALTER TABLE "departments"
      ADD "parentId" integer NULL REFERENCES "departments"("id") ON DELETE RESTRICT,
      ADD "source" varchar(16) NOT NULL DEFAULT 'manual',
      ADD "externalId" varchar(200) NULL,
      ADD "archivedAt" TIMESTAMP WITH TIME ZONE NULL,
      ADD "ancestors" integer[] NOT NULL DEFAULT '{}'`);
    await q.query(`UPDATE "departments" SET "ancestors" = ARRAY["id"]`);
    await q.query(
      `CREATE UNIQUE INDEX "UQ_departments_parent_name" ON "departments" (COALESCE("parentId", 0), "name") WHERE "archivedAt" IS NULL`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "UQ_departments_external" ON "departments" ("source", "externalId") WHERE "externalId" IS NOT NULL`,
    );
    await q.query(
      `CREATE INDEX "IDX_departments_parent" ON "departments" ("parentId")`,
    );
    await q.query(
      `CREATE INDEX "IDX_departments_ancestors" ON "departments" USING GIN ("ancestors")`,
    );

    // Path is computed before insert and on parent change; a cycle raises a DB error (the app checks earlier and returns 409).
    await q.query(`CREATE FUNCTION departments_set_ancestors() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE parent_path integer[];
      BEGIN
        IF NEW."parentId" IS NULL THEN
          NEW."ancestors" := ARRAY[NEW."id"];
        ELSE
          SELECT "ancestors" INTO parent_path FROM "departments" WHERE "id" = NEW."parentId";
          IF parent_path IS NULL THEN RAISE EXCEPTION 'department parent % not found', NEW."parentId"; END IF;
          IF NEW."id" = ANY(parent_path) THEN
            RAISE EXCEPTION 'department_cycle' USING ERRCODE = '23514';
          END IF;
          NEW."ancestors" := parent_path || NEW."id";
        END IF;
        RETURN NEW;
      END $$`);
    await q.query(`CREATE FUNCTION departments_move_subtree() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE "departments"
           SET "ancestors" = NEW."ancestors" || "ancestors"[array_position("ancestors", NEW."id") + 1:]
         WHERE NEW."id" = ANY("ancestors") AND "id" <> NEW."id";
        RETURN NULL;
      END $$`);
    await q.query(`CREATE TRIGGER "departments_ancestors_ins" BEFORE INSERT ON "departments"
      FOR EACH ROW EXECUTE FUNCTION departments_set_ancestors()`);
    await q.query(`CREATE TRIGGER "departments_ancestors_upd" BEFORE UPDATE OF "parentId" ON "departments"
      FOR EACH ROW WHEN (OLD."parentId" IS DISTINCT FROM NEW."parentId") EXECUTE FUNCTION departments_set_ancestors()`);
    await q.query(`CREATE TRIGGER "departments_subtree_upd" AFTER UPDATE OF "parentId" ON "departments"
      FOR EACH ROW WHEN (OLD."parentId" IS DISTINCT FROM NEW."parentId") EXECUTE FUNCTION departments_move_subtree()`);

    await q.query(`CREATE TABLE "department_role" (
      "departmentId" integer NOT NULL REFERENCES "departments"("id") ON DELETE CASCADE,
      "roleId" integer NOT NULL REFERENCES "role"("id") ON DELETE CASCADE,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      PRIMARY KEY ("departmentId", "roleId"))`);
    await q.query(
      `CREATE INDEX "IDX_department_role_role" ON "department_role" ("roleId")`,
    );

    await q.query(`ALTER TABLE "user"
      ADD "directorySource" varchar(16) NULL,
      ADD "directoryDn" text NULL,
      ADD "directoryLogins" text[] NOT NULL DEFAULT '{}',
      ADD "disabledByDirectory" boolean NOT NULL DEFAULT false`);
    await q.query(`DROP INDEX "IDX_d58fd45364841cbfed0781b9f3"`);
    await q.query(
      `CREATE UNIQUE INDEX "UQ_user_directory" ON "user" ("directorySource", "directoryId") WHERE "directoryId" IS NOT NULL`,
    );
    await q.query(
      `CREATE INDEX "IDX_user_directory_logins" ON "user" USING GIN ("directoryLogins")`,
    );
    await q.query(
      `CREATE INDEX "IDX_user_department" ON "user" ("departmentId")`,
    );

    await q.query(`CREATE TABLE "directory_sync_run" (
      "id" SERIAL PRIMARY KEY,
      "trigger" varchar(64) NOT NULL,
      "status" varchar(16) NOT NULL,
      "reason" varchar(64) NULL,
      "confirmed" boolean NOT NULL DEFAULT false,
      "counts" jsonb NOT NULL DEFAULT '{}',
      "errors" jsonb NOT NULL DEFAULT '[]',
      "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      "finishedAt" TIMESTAMP WITH TIME ZONE NULL)`);
    await q.query(
      `CREATE INDEX "IDX_directory_sync_run_started" ON "directory_sync_run" ("startedAt" DESC)`,
    );

    // Effective roles: direct roles plus roles from the user's department and all its ancestors (org-structure, "Effective roles").
    await q.query(`CREATE VIEW "effective_user_role" AS
      SELECT ur."userId", ur."roleId", 'direct'::varchar AS "source", NULL::integer AS "departmentId"
        FROM "user_role" ur
      UNION ALL
      SELECT u."id" AS "userId", dr."roleId", 'department'::varchar AS "source", dr."departmentId"
        FROM "user" u
        JOIN "departments" d ON d."id" = u."departmentId"
        JOIN "department_role" dr ON dr."departmentId" = ANY(d."ancestors")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP VIEW "effective_user_role"`);
    await q.query(`DROP TABLE "directory_sync_run"`);
    await q.query(`DROP INDEX "IDX_user_department"`);
    await q.query(`DROP INDEX "IDX_user_directory_logins"`);
    await q.query(`DROP INDEX "UQ_user_directory"`);
    await q.query(
      `CREATE INDEX "IDX_d58fd45364841cbfed0781b9f3" ON "user" ("directoryId")`,
    );
    await q.query(`ALTER TABLE "user" DROP COLUMN "disabledByDirectory", DROP COLUMN "directoryLogins",
      DROP COLUMN "directoryDn", DROP COLUMN "directorySource"`);
    await q.query(`DROP TABLE "department_role"`);
    await q.query(`DROP TRIGGER "departments_subtree_upd" ON "departments"`);
    await q.query(`DROP TRIGGER "departments_ancestors_upd" ON "departments"`);
    await q.query(`DROP TRIGGER "departments_ancestors_ins" ON "departments"`);
    await q.query(`DROP FUNCTION departments_move_subtree()`);
    await q.query(`DROP FUNCTION departments_set_ancestors()`);
    await q.query(`DROP INDEX "IDX_departments_ancestors"`);
    await q.query(`DROP INDEX "IDX_departments_parent"`);
    await q.query(`DROP INDEX "UQ_departments_external"`);
    await q.query(`DROP INDEX "UQ_departments_parent_name"`);
    // Tree is flattened into a list; if names collide across branches, a numeric suffix is appended.
    await q.query(`UPDATE "departments" d SET "name" = d."name" || ' #' || d."id"
      WHERE EXISTS (SELECT 1 FROM "departments" o WHERE o."name" = d."name" AND o."id" < d."id")`);
    await q.query(`ALTER TABLE "departments" DROP COLUMN "ancestors", DROP COLUMN "archivedAt",
      DROP COLUMN "externalId", DROP COLUMN "source", DROP COLUMN "parentId"`);
    await q.query(
      `ALTER TABLE "departments" ADD CONSTRAINT "UQ_8681da666ad9699d568b3e91064" UNIQUE ("name")`,
    );
  }
}
