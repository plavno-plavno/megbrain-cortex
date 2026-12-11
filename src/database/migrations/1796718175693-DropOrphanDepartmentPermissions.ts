import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Legacy department routes (`/api/v1departments…`) were removed from code, but their permissions remained in the table with `isDefault`,
 * causing the role seed to grant department creation and deletion to every role again. Delete these permissions and their grants.
 */
export class DropOrphanDepartmentPermissions1796718175693
  implements MigrationInterface
{
  public async up(q: QueryRunner): Promise<void> {
    const orphan = `SELECT id FROM permission WHERE path LIKE '/api/v1departments%' AND description NOT LIKE 'admin:%'`;
    await q.query(
      `DELETE FROM role_permission WHERE "permissionId" IN (${orphan})`,
    );
    await q.query(`DELETE FROM permission WHERE id IN (${orphan})`);
  }

  public async down(): Promise<void> {
    // Permissions for removed routes are not restored.
  }
}
