import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  PLATFORM_DOC_RELEASE,
  PLATFORM_DOC_TOOLS,
} from '../../modules/tools/platform-tools';

/**
 * Structured DOCX platform tools (`docx-editor`, task 1.1):
 * - Idempotently seeds `doc.create@1`, `doc.read@1`, and `doc.edit@1` in `builtin_tool`
 *   (`queue = 'docs'`, `riskClass = 'read'`, `systemOnly = false`, `autoAttach = 'client-facing'`,
 *   `managedByPlatform = true`, with JSON Schema input/output descriptors).
 * - Revert deletes strictly these 3 rows without touching `page.*@1` or worker-registered tools.
 */
export class StructuredDocxTools1797300000000 implements MigrationInterface {
  name = 'StructuredDocxTools1797300000000';

  public async up(q: QueryRunner): Promise<void> {
    for (const tool of PLATFORM_DOC_TOOLS) {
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
          PLATFORM_DOC_RELEASE,
        ],
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM "builtin_tool"
        WHERE ("name" = 'doc.create' AND "version" = 1)
           OR ("name" = 'doc.read'   AND "version" = 1)
           OR ("name" = 'doc.edit'   AND "version" = 1)`,
    );
  }
}
