import { MigrationInterface, QueryRunner } from 'typeorm';
import { CONTEXT_SEARCH_INPUT_SCHEMA } from '../../modules/tools/platform-tools';

const STAGE_1_CONTEXT_SEARCH_INPUT_SCHEMA: Record<string, unknown> = {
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
      maxItems: 6,
      items: {
        type: 'string',
        enum: ['text', 'image', 'table', 'db', 'thread', 'audio'],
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
 * Space Context Stage 2 (`space-context-stage-2`):
 * Synchronizes `context.search@1` inputSchema `modalities` enum with `ContextModality`
 * (`text`, `ocr`, `vision`, `summary`, `table_schema`, `db_catalog`, `transcript`).
 */
export class SpaceContextSearchModalities1797600000000
  implements MigrationInterface
{
  name = 'SpaceContextSearchModalities1797600000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE "builtin_tool"
          SET "inputSchema" = $1::jsonb,
              "updatedAt" = now()
        WHERE "name" = 'context.search'
          AND "version" = 1`,
      [JSON.stringify(CONTEXT_SEARCH_INPUT_SCHEMA)],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE "builtin_tool"
          SET "inputSchema" = $1::jsonb,
              "updatedAt" = now()
        WHERE "name" = 'context.search'
          AND "version" = 1`,
      [JSON.stringify(STAGE_1_CONTEXT_SEARCH_INPUT_SCHEMA)],
    );
  }
}
