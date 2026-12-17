import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CONTEXT_SEARCH_INPUT_SCHEMA,
  PLATFORM_CONTEXT_RELEASE,
  PLATFORM_CONTEXT_TOOLS,
} from '../../modules/tools/platform-tools';

const STAGE_2_CONTEXT_SEARCH_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['query'],
  properties: {
    query: {
      type: 'string',
      minLength: 1,
      maxLength: 1000,
      description: 'Search query text or exact document identifier.',
    },
    modalities: {
      type: 'array',
      minItems: 1,
      maxItems: 7,
      description:
        'Optional modality filter (text, ocr/vision for images and scanned PDFs, summary for thread digests, table_schema, db_catalog, transcript).',
      items: {
        type: 'string',
        enum: [
          'text',
          'ocr',
          'vision',
          'summary',
          'table_schema',
          'db_catalog',
          'transcript',
        ],
      },
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 20,
      default: 6,
    },
  },
};

/**
 * Space Context Stage 3 (`space-context-stage-3`):
 * - Idempotently seeds `context.save@1` and `context.share@1` (`queue = 'space'`, `riskClass = 'write'`,
 *   `autoAttach = 'client-facing'`, `managedByPlatform = true`).
 * - Updates `context.search@1` `inputSchema` to accept optional `contextIds[]`.
 * - Revert removes `context.save@1` / `context.share@1` and restores Stage 2 `context.search@1` schema.
 */
export class SpaceContextStage3Tools1797700000000
  implements MigrationInterface
{
  name = 'SpaceContextStage3Tools1797700000000';

  public async up(q: QueryRunner): Promise<void> {
    const stage3Tools = PLATFORM_CONTEXT_TOOLS.filter(
      (t) => t.name === 'context.save' || t.name === 'context.share',
    );
    for (const tool of stage3Tools) {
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

    await q.query(
      `UPDATE "builtin_tool"
          SET "inputSchema" = $1::jsonb,
              "updatedAt" = now()
        WHERE "name" = 'context.search'
          AND "version" = 1
          AND "managedByPlatform" = true`,
      [JSON.stringify(CONTEXT_SEARCH_INPUT_SCHEMA)],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM "builtin_tool"
        WHERE (("name" = 'context.save'  AND "version" = 1)
            OR ("name" = 'context.share' AND "version" = 1))
          AND "managedByPlatform" = true`,
    );
    await q.query(
      `UPDATE "builtin_tool"
          SET "inputSchema" = $1::jsonb,
              "updatedAt" = now()
        WHERE "name" = 'context.search'
          AND "version" = 1
          AND "managedByPlatform" = true`,
      [JSON.stringify(STAGE_2_CONTEXT_SEARCH_INPUT_SCHEMA)],
    );
  }
}
