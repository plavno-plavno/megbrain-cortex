import { EntityManager, In } from 'typeorm';
import { RoleEntity } from '@modules/role/entities/role.entity';
import type { User } from '@usersModule/entities/user.entity';

/**
 * User effective roles (org-structure, "User effective roles"; design, decision 1): direct roles plus roles
 * of the user's department and all its ancestors. Source of truth is the `effective_user_role` view;
 * all permission checks read it instead of `user_role`.
 */
export const EFFECTIVE_USER_ROLE = 'effective_user_role';
export const MAX_EFFECTIVE_ROLES_CACHE = 2_000;
export const EFFECTIVE_ROLES_CACHE_TTL_MS = 60_000;

const effectiveRolesCache = new Map<
  string,
  { roles: RoleEntity[]; at: number }
>();

/** Clears the in-memory effective roles cache (used in tests). */
export function clearEffectiveRolesCache(): void {
  effectiveRolesCache.clear();
}

export function getEffectiveRolesCacheSize(): number {
  return effectiveRolesCache.size;
}

async function readPolicyVersion(
  m: EntityManager,
  explicitPv?: number,
): Promise<number | null> {
  if (typeof explicitPv === 'number' && Number.isFinite(explicitPv)) {
    return explicitPv;
  }
  try {
    const rows = (await m.query(
      'SELECT value FROM policy_version WHERE id = 1',
    )) as Array<{ value?: string | number }>;
    const raw = rows?.[0]?.value;
    if (raw === undefined || raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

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
 * Loads all effective roles (direct + inherited from departments) with nova permissions,
 * cached by `(userId, policyVersion)` with bounded LRU eviction and 60s TTL.
 */
export async function effectiveRolesOf(
  m: EntityManager,
  userId: number,
  policyVersion?: number,
): Promise<RoleEntity[]> {
  const pv = await readPolicyVersion(m, policyVersion);
  const cacheKey = pv !== null ? `${userId}:${pv}` : null;
  const now = Date.now();
  if (cacheKey !== null) {
    const hit = effectiveRolesCache.get(cacheKey);
    if (hit && now - hit.at < EFFECTIVE_ROLES_CACHE_TTL_MS) {
      effectiveRolesCache.delete(cacheKey);
      effectiveRolesCache.set(cacheKey, hit);
      return [...hit.roles];
    }
    if (hit) effectiveRolesCache.delete(cacheKey);
  }

  const rows: { roleId: number }[] = await m.query(
    `SELECT DISTINCT "roleId" FROM ${EFFECTIVE_USER_ROLE} WHERE "userId" = $1`,
    [userId],
  );
  const roles = rows.length
    ? await m.getRepository(RoleEntity).find({
        where: { id: In(rows.map((r) => r.roleId)) },
        relations: { permission: true },
      })
    : [];

  if (cacheKey !== null) {
    if (effectiveRolesCache.size >= MAX_EFFECTIVE_ROLES_CACHE) {
      const oldest = effectiveRolesCache.keys().next().value;
      if (oldest !== undefined) effectiveRolesCache.delete(oldest);
    }
    effectiveRolesCache.set(cacheKey, { roles, at: now });
  }
  return [...roles];
}

/**
 * Populates `user.effectiveRoles` (direct + inherited from departments) using the `(userId, pv)` cache.
 * Does not require `user.roles` or `user.department` to be eagerly loaded on `User`.
 */
export async function attachEffectiveRoles(
  m: EntityManager,
  user: User,
  policyVersion?: number,
): Promise<User> {
  user.effectiveRoles = await effectiveRolesOf(m, user.id, policyVersion);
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
