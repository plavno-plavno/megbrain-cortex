import { User } from '@usersModule/entities/user.entity';

export const SUPERUSER_ROLE_NAME = 'superuser';

/**
 * Checks whether the user has the nova `@Permission` (permission name is stored in `description`, see
 * PermissionSeedService). The permission set is the union of effective role permissions: direct and from departments
 * (org-structure, "User effective roles"), if loaded.
 * The installation operator role (`superuser`) has all permissions, including those added after seeding.
 */
export const hasPermission = (
  user: User | undefined,
  permissionName: string,
): boolean => {
  const roles = user?.effectiveRoles ?? user?.roles ?? [];
  if (roles.some((r) => r.name === SUPERUSER_ROLE_NAME)) return true;
  return roles.some(
    (r) => r.permission?.some((p) => p.description === permissionName) ?? false,
  );
};
