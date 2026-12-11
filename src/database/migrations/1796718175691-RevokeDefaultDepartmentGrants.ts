import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Department permissions were mistakenly marked as default and granted to every role. Revoke them from all roles
 * except platform operator, client admin, and (read-only) department head.
 */
export class RevokeDefaultDepartmentGrants1796718175691
  implements MigrationInterface
{
  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE permission SET "isDefault" = false WHERE description LIKE 'admin:departments:%'`,
    );
    await q.query(
      `DELETE FROM role_permission rp USING permission p, role r
        WHERE rp."permissionId" = p.id AND rp."roleId" = r.id
          AND p.description LIKE 'admin:departments:%'
          AND r.name NOT IN ('superuser', 'client-admin')
          AND NOT (r.name = 'unit-head' AND p.description = 'admin:departments:read')`,
    );
  }

  public async down(): Promise<void> {
    // Do not restore permissions that were granted by mistake.
  }
}
