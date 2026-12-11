import { MigrationInterface, QueryRunner } from 'typeorm';

export class RoleSeededPermissions1796684310676 implements MigrationInterface {
  name = 'RoleSeededPermissions1796684310676';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "role" ADD "seededPermissions" text array NOT NULL DEFAULT '{}'`,
    );
    // Existing built-in roles: everything they currently have is considered already granted — the seed only adds new permissions.
    await queryRunner.query(
      `UPDATE "role" r SET "seededPermissions" = COALESCE((SELECT array_agg(p."description") FROM "role_permission" rp JOIN "permission" p ON p."id" = rp."permissionId" WHERE rp."roleId" = r."id"), '{}') WHERE r."name" IN ('employee','agent-author','unit-head','client-admin','security-officer')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "role" DROP COLUMN "seededPermissions"`,
    );
  }
}
