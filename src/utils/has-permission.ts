import { User } from '@usersModule/entities/user.entity';

export const SUPERUSER_ROLE_NAME = 'superuser';

/**
 * Answers whether the authenticated user holds a permission.
 *
 * Permissions are seeded with the declared permission name stored in the
 * `description` column, which is a permission's stable identity — see
 * PermissionSeedService. JwtTwoFactorStrategy loads `role` and
 * `role.permission`, so req.user carries everything this needs.
 *
 * The superuser role is seeded with every permission; treating it as
 * all-powerful here keeps it working for permissions added after the last seed
 * run.
 *
 * Use this instead of comparing role.id against a RoleEnum constant: access is
 * then granted by assigning a permission to a role, rather than by hardcoding
 * which role id counts as privileged.
 *
 * @param user - The authenticated user, with role and permission relations loaded.
 * @param permissionName - The declared permission name (the `description` column).
 */
export const hasPermission = (
  user: User | undefined,
  permissionName: string,
): boolean => {
  if (!user?.role) {
    return false;
  }

  if (user.role.name === SUPERUSER_ROLE_NAME) {
    return true;
  }

  return (
    user.role.permission?.some(
      (granted) => granted.description === permissionName,
    ) ?? false
  );
};
