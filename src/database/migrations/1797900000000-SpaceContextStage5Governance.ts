import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Megabrain Context Stage 5:
 * Adds `context_policy jsonb NOT NULL DEFAULT '{}'::jsonb` to `tenant_policy`
 * for tenant-wide context governance policies (e.g. `blockConfidentialWithExternalTools`,
 * `allowUserShareToDepartment`, `allowExternalSharing`).
 */
export class SpaceContextStage5Governance1797900000000
  implements MigrationInterface
{
  name = 'SpaceContextStage5Governance1797900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tenant_policy" ADD COLUMN IF NOT EXISTS "context_policy" jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tenant_policy" DROP COLUMN IF EXISTS "context_policy"`,
    );
  }
}
