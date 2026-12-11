import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  PLATFORM_PAGE_TOOLS,
  PLATFORM_TOOL_RELEASE,
} from '../../modules/tools/platform-tools';

/**
 * Generic page agent (`generic-page-agent`, task 1.1):
 * - `agent`: `origin`, `kind`, widened `source`, nullable `ownerId` + CHECK constraint, `platformSpecSha256`,
 *   and `agent_system_no_delete` trigger preventing direct SQL DELETE of system agents.
 * - `builtin_tool`: `systemOnly`, `autoAttach`, `managedByPlatform`, `inputSchema`, `outputSchema`,
 *   and idempotent seed of all 8 platform `page.*@1` tools.
 * - `run_grant`: `client_facing`, `delegated_data_sources`.
 */
export class GenericPageAgent1797200000000 implements MigrationInterface {
  name = 'GenericPageAgent1797200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "agent" ADD "origin" character varying(20) NOT NULL DEFAULT 'tenant'`,
    );
    await q.query(
      `ALTER TABLE "agent" ADD "kind" character varying(20) NOT NULL DEFAULT 'custom'`,
    );
    await q.query(
      `ALTER TABLE "agent" ALTER COLUMN "source" TYPE character varying(20)`,
    );
    await q.query(`ALTER TABLE "agent" ALTER COLUMN "ownerId" DROP NOT NULL`);
    await q.query(
      `ALTER TABLE "agent" ADD "platformSpecSha256" character varying(64)`,
    );
    await q.query(
      `ALTER TABLE "agent" ADD CONSTRAINT "CHK_agent_owner_required" CHECK (("origin" = 'platform' AND "kind" = 'system') OR "ownerId" IS NOT NULL)`,
    );
    // System agents cannot be deleted even by direct SQL (agent-catalog, "Protection of system agent").
    await q.query(
      `CREATE FUNCTION agent_system_protect_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.kind = 'system' THEN RAISE EXCEPTION 'system agent cannot be deleted: %', OLD.id; END IF; RETURN OLD; END $$`,
    );
    await q.query(
      `CREATE TRIGGER agent_system_no_delete BEFORE DELETE ON "agent" FOR EACH ROW EXECUTE FUNCTION agent_system_protect_delete()`,
    );

    await q.query(
      `ALTER TABLE "builtin_tool" ADD "systemOnly" boolean NOT NULL DEFAULT false`,
    );
    await q.query(
      `ALTER TABLE "builtin_tool" ADD "autoAttach" character varying(32) NOT NULL DEFAULT 'none'`,
    );
    await q.query(
      `ALTER TABLE "builtin_tool" ADD "managedByPlatform" boolean NOT NULL DEFAULT false`,
    );
    await q.query(`ALTER TABLE "builtin_tool" ADD "inputSchema" jsonb`);
    await q.query(`ALTER TABLE "builtin_tool" ADD "outputSchema" jsonb`);

    await q.query(
      `ALTER TABLE "run_grant" ADD "client_facing" boolean NOT NULL DEFAULT false`,
    );
    await q.query(`ALTER TABLE "run_grant" ADD "delegated_data_sources" jsonb`);

    // Idempotent seed of the 8 platform-managed `page.*@1` tools.
    for (const tool of PLATFORM_PAGE_TOOLS) {
      await q.query(
        `INSERT INTO "builtin_tool" (
           "name", "version", "queue", "description", "riskClass",
           "systemOnly", "autoAttach", "managedByPlatform",
           "inputSchema", "outputSchema", "release"
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11)
         ON CONFLICT ("name", "version") DO UPDATE SET
           "queue" = EXCLUDED."queue",
           "description" = EXCLUDED."description",
           "riskClass" = EXCLUDED."riskClass",
           "systemOnly" = EXCLUDED."systemOnly",
           "autoAttach" = EXCLUDED."autoAttach",
           "managedByPlatform" = EXCLUDED."managedByPlatform",
           "inputSchema" = EXCLUDED."inputSchema",
           "outputSchema" = EXCLUDED."outputSchema",
           "updatedAt" = now()`,
        [
          tool.name,
          tool.version,
          tool.queue,
          tool.description,
          tool.riskClass,
          tool.systemOnly,
          tool.autoAttach,
          tool.managedByPlatform,
          tool.inputSchema ? JSON.stringify(tool.inputSchema) : null,
          tool.outputSchema ? JSON.stringify(tool.outputSchema) : null,
          PLATFORM_TOOL_RELEASE,
        ],
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TRIGGER IF EXISTS agent_system_no_delete ON "agent"`);
    await q.query(`DROP FUNCTION IF EXISTS agent_system_protect_delete()`);

    // Remove platform system agents before restoring NOT NULL on ownerId.
    await q.query(
      `DELETE FROM "agent" WHERE "kind" = 'system' OR "ownerId" IS NULL`,
    );
    await q.query(
      `DELETE FROM "builtin_tool" WHERE "managedByPlatform" = true`,
    );

    await q.query(
      `ALTER TABLE "run_grant" DROP COLUMN IF EXISTS "delegated_data_sources"`,
    );
    await q.query(
      `ALTER TABLE "run_grant" DROP COLUMN IF EXISTS "client_facing"`,
    );

    await q.query(
      `ALTER TABLE "builtin_tool" DROP COLUMN IF EXISTS "outputSchema"`,
    );
    await q.query(
      `ALTER TABLE "builtin_tool" DROP COLUMN IF EXISTS "inputSchema"`,
    );
    await q.query(
      `ALTER TABLE "builtin_tool" DROP COLUMN IF EXISTS "managedByPlatform"`,
    );
    await q.query(
      `ALTER TABLE "builtin_tool" DROP COLUMN IF EXISTS "autoAttach"`,
    );
    await q.query(
      `ALTER TABLE "builtin_tool" DROP COLUMN IF EXISTS "systemOnly"`,
    );

    await q.query(
      `ALTER TABLE "agent" DROP CONSTRAINT IF EXISTS "CHK_agent_owner_required"`,
    );
    await q.query(
      `ALTER TABLE "agent" DROP COLUMN IF EXISTS "platformSpecSha256"`,
    );
    await q.query(`ALTER TABLE "agent" ALTER COLUMN "ownerId" SET NOT NULL`);
    await q.query(
      `ALTER TABLE "agent" ALTER COLUMN "source" TYPE character varying(10)`,
    );
    await q.query(`ALTER TABLE "agent" DROP COLUMN IF EXISTS "kind"`);
    await q.query(`ALTER TABLE "agent" DROP COLUMN IF EXISTS "origin"`);
  }
}
