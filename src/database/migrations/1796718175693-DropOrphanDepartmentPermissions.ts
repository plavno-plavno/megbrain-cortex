import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Старые маршруты отделов (`/api/v1departments…`) убраны из кода, но их права остались в таблице с `isDefault`,
 * и сид ролей снова выдавал каждой роли создание и удаление отделов. Права и их выдачи удаляются.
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
    // Права удалённых маршрутов не возвращаются.
  }
}
