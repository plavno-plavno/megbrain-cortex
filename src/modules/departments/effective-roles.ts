import { EntityManager, In } from 'typeorm';
import { RoleEntity } from '@modules/role/entities/role.entity';
import type { User } from '@usersModule/entities/user.entity';

/**
 * User effective roles (org-structure, "User effective roles"; design, decision 1): direct roles plus roles
 * of the user's department and all its ancestors. Source of truth is the `effective_user_role` view;
 * all permission checks read it instead of `user_role`.
 */
export const EFFECTIVE_USER_ROLE = 'effective_user_role';

export interface RoleOrigin {
  source: 'direct' | 'department';
  departmentId: number | null;
}

/** Roles inherited by the user from departments (excluding direct roles), including nova permissions. */
export async function departmentRolesOf(
  m: EntityManager,
  userId: number,
): Promise<RoleEntity[]> {
  const rows: { roleId: number }[] = await m.query(
    `SELECT DISTINCT "roleId" FROM ${EFFECTIVE_USER_ROLE} WHERE "userId" = $1 AND "source" = 'department'`,
    [userId],
  );
  if (!rows.length) return [];
  return m.getRepository(RoleEntity).find({
    where: { id: In(rows.map((r) => r.roleId)) },
    relations: { permission: true },
  });
}

/**
 * Populates `user.effectiveRoles`: direct roles (as loaded) plus department roles. `hasPermission` and
 * the operator flag read from these. Skips the extra query for users without a department.
 */
export async function attachEffectiveRoles(
  m: EntityManager,
  user: User,
): Promise<User> {
  const direct = user.roles ?? [];
  const fromDepartments = user.department
    ? await departmentRolesOf(m, user.id)
    : [];
  const seen = new Set(direct.map((r) => r.id));
  user.effectiveRoles = [
    ...direct,
    ...fromDepartments.filter((r) => !seen.has(r.id)),
  ];
  return user;
}

/** Effective role names — for the session token's `roles` claim. */
export async function effectiveRoleNames(
  m: EntityManager,
  userId: number,
): Promise<string[]> {
  const rows: { name: string }[] = await m.query(
    `SELECT DISTINCT r.name FROM ${EFFECTIVE_USER_ROLE} e JOIN role r ON r.id = e."roleId"
      WHERE e."userId" = $1 ORDER BY r.name`,
    [userId],
  );
  return rows.map((r) => r.name);
}

/** Sorted effective role IDs in ascending order — used to detect permission changes. */
export async function effectiveRoleIds(
  m: EntityManager,
  userId: number,
): Promise<number[]> {
  const rows: { roleId: number }[] = await m.query(
    `SELECT DISTINCT "roleId" FROM ${EFFECTIVE_USER_ROLE} WHERE "userId" = $1 ORDER BY "roleId"`,
    [userId],
  );
  return rows.map((r) => r.roleId);
}

/** Effective roles with provenance — for the user card (org-structure, "Role provenance"). */
export async function effectiveRolesWithOrigin(
  m: EntityManager,
  userId: number,
): Promise<
  {
    id: number;
    name: string;
    description: string;
    sources: RoleOrigin[];
  }[]
> {
  const rows: {
    roleId: number;
    name: string;
    description: string;
    source: 'direct' | 'department';
    departmentId: number | null;
  }[] = await m.query(
    `SELECT e."roleId", r.name, r.description, e.source, e."departmentId"
       FROM ${EFFECTIVE_USER_ROLE} e JOIN role r ON r.id = e."roleId"
      WHERE e."userId" = $1
      ORDER BY r.name, e.source DESC, e."departmentId"`,
    [userId],
  );
  const byRole = new Map<
    number,
    { id: number; name: string; description: string; sources: RoleOrigin[] }
  >();
  for (const r of rows) {
    const entry = byRole.get(r.roleId) ?? {
      id: r.roleId,
      name: r.name,
      description: r.description,
      sources: [],
    };
    entry.sources.push({ source: r.source, departmentId: r.departmentId });
    byRole.set(r.roleId, entry);
  }
  return [...byRole.values()];
}
