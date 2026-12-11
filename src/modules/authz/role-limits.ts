import { EntityManager } from 'typeorm';

/** User limits and quotas: for each, the maximum value across their roles (multiple roles — design 1b). */
export interface UserLimits {
  maxSteps: number;
  maxTokens: number;
  maxRunSeconds: number;
  spaceQuotaBytes: number;
}

export async function userLimits(
  m: EntityManager,
  userId: number,
): Promise<UserLimits | null> {
  const [row] = (await m.query(
    `SELECT MAX(r."maxSteps") AS "maxSteps", MAX(r."maxTokens") AS "maxTokens",
            MAX(r."maxRunSeconds") AS "maxRunSeconds", MAX(r."spaceQuotaBytes") AS "spaceQuotaBytes"
       FROM role r JOIN effective_user_role ur ON ur."roleId" = r.id
      WHERE ur."userId" = $1`,
    [userId],
  )) as Record<keyof UserLimits, string | number | null>[];
  if (!row || row.maxSteps === null) return null;
  return {
    maxSteps: Number(row.maxSteps),
    maxTokens: Number(row.maxTokens),
    maxRunSeconds: Number(row.maxRunSeconds),
    spaceQuotaBytes: Number(row.spaceQuotaBytes),
  };
}

/** Whether the user has the nova route permission (`@Permission`, `permission` table) via their roles. */
export async function userHasRoutePermission(
  m: EntityManager,
  userId: number,
  name: string,
): Promise<boolean> {
  const rows: unknown[] = await m.query(
    `SELECT 1 FROM effective_user_role ur
       JOIN role_permission rp ON rp."roleId" = ur."roleId"
       JOIN permission p ON p.id = rp."permissionId"
      WHERE ur."userId" = $1 AND p.description = $2 LIMIT 1`,
    [userId, name],
  );
  return rows.length > 0;
}
