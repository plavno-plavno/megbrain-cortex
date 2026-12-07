import { User } from '@usersModule/entities/user.entity';

export const SUPERUSER_ROLE_NAME = 'superuser';

/**
 * Есть ли у пользователя право nova `@Permission` (имя права хранится в `description`, см.
 * PermissionSeedService). Набор прав — объединение прав всех ролей (design, решение 1б).
 * Роль оператора установки (`superuser`) имеет все права, в том числе добавленные после сида.
 */
export const hasPermission = (
  user: User | undefined,
  permissionName: string,
): boolean => {
  const roles = user?.roles ?? [];
  if (roles.some((r) => r.name === SUPERUSER_ROLE_NAME)) return true;
  return roles.some(
    (r) => r.permission?.some((p) => p.description === permissionName) ?? false,
  );
};
