import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CONTEXT_SAVE_INPUT_SCHEMA,
  PLATFORM_CONTEXT_RELEASE,
  PLATFORM_CONTEXT_TOOLS,
} from '../../modules/tools/platform-tools';

const STAGE_3_CONTEXT_SAVE_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    contextId: {
      type: 'string',
      minLength: 1,
      maxLength: 200,
      description:
        'Existing named context ID when appending members; omit to create a new context.',
    },
    name: {
      type: 'string',
      minLength: 1,
      maxLength: 200,
      description: 'Human-readable name for a newly created named context.',
    },
    description: {
      type: 'string',
      maxLength: 2000,
    },
    members: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['refType', 'refId'],
        properties: {
          refType: {
            type: 'string',
            enum: ['file', 'prefix', 'thread', 'context'],
          },
          refId: { type: 'string', minLength: 1, maxLength: 1024 },
          label: { type: 'string', maxLength: 300 },
        },
      },
    },
  },
};

/**
 * Space Context Stage 4 (`space-context-stage-4`):
 * - Idempotently seeds `context.query@1` (`queue = 'docs'`, `riskClass = 'read'`,
 *   `autoAttach = 'client-facing'`, `managedByPlatform = true`).
 * - Updates `context.save@1` `inputSchema` to accept `refType = 'dataset'`.
 * - Revert removes `context.query@1` and restores Stage 3 `context.save@1` schema.
 */
export class SpaceContextStage4Tools1797800000000
  implements MigrationInterface
{
  name = 'SpaceContextStage4Tools1797800000000';

  public async up(q: QueryRunner): Promise<void> {
    const queryTool = PLATFORM_CONTEXT_TOOLS.find(
      (t) => t.name === 'context.query',
    );
    if (queryTool) {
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
          queryTool.name,
          queryTool.version,
          queryTool.queue,
          queryTool.description,
          queryTool.riskClass,
          queryTool.systemOnly,
          queryTool.autoAttach,
          queryTool.managedByPlatform,
          queryTool.inputSchema ? JSON.stringify(queryTool.inputSchema) : null,
          queryTool.outputSchema
            ? JSON.stringify(queryTool.outputSchema)
            : null,
          PLATFORM_CONTEXT_RELEASE,
        ],
      );
    }

    await q.query(
      `UPDATE "builtin_tool"
          SET "inputSchema" = $1::jsonb,
              "updatedAt" = now()
        WHERE "name" = 'context.save'
          AND "version" = 1
          AND "managedByPlatform" = true`,
      [JSON.stringify(CONTEXT_SAVE_INPUT_SCHEMA)],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM "builtin_tool"
        WHERE "name" = 'context.query'
          AND "version" = 1
          AND "managedByPlatform" = true`,
    );
    await q.query(
      `UPDATE "builtin_tool"
          SET "inputSchema" = $1::jsonb,
              "updatedAt" = now()
        WHERE "name" = 'context.save'
          AND "version" = 1
          AND "managedByPlatform" = true`,
      [JSON.stringify(STAGE_3_CONTEXT_SAVE_INPUT_SCHEMA)],
    );
  }
}
