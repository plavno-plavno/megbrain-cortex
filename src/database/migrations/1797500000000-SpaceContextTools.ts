import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  PLATFORM_CONTEXT_RELEASE,
  PLATFORM_CONTEXT_TOOLS,
} from '../../modules/tools/platform-tools';

/**
 * Space Context platform tools (`space-context-stage-1`, task 3.2):
 * - Idempotently seeds `context.search@1`, `context.read@1`, and `context.list@1` in `builtin_tool`
 *   (`queue = 'space'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`,
 *   `managedByPlatform = true`, with JSON Schema input/output descriptors).
 * - Revert deletes strictly these 3 rows without touching other platform or worker-registered tools.
 */
export class SpaceContextTools1797500000000 implements MigrationInterface {
  name = 'SpaceContextTools1797500000000';

  public async up(q: QueryRunner): Promise<void> {
    for (const tool of PLATFORM_CONTEXT_TOOLS) {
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
           "release" = EXCLUDED."release",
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
          PLATFORM_CONTEXT_RELEASE,
        ],
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM "builtin_tool"
        WHERE ("name" = 'context.search' AND "version" = 1)
           OR ("name" = 'context.read'   AND "version" = 1)
           OR ("name" = 'context.list'   AND "version" = 1)`,
    );
  }
}
