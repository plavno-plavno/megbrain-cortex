import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Права на отделы ошибочно были «по умолчанию» и выдавались каждой роли. Снимаем их со всех ролей,
 * кроме оператора, администратора клиента и (только чтение) руководителя подразделения.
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
    // Выданные по ошибке права не возвращаем.
  }
}
