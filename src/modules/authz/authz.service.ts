import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { AuthzGrant } from './authz-grant.entity';
import {
  hasGrant,
  InvalidPermissionError,
  normalizePermission,
} from './permission';

const MAX_AUTHZ_CACHE = 2_000;
const AUTHZ_CACHE_TTL_MS = 60_000;

/**
 * `resource:action[:qualifier]` permissions assigned to roles (task 2.4). A user's permission set is
 * the union of all their roles' permissions; there are no permissions outside roles (identity-access, "Permissions are assigned via roles").
 */
@Injectable()
export class AuthzService {
  private readonly userPermCache = new Map<
    string,
    { permissions: string[]; at: number }
  >();

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly policy: PolicyVersionService,
  ) {}

  clearCache(): void {
    this.userPermCache.clear();
  }

  /** User permissions: union of their effective roles' permissions (direct and from departments), without duplicates. */
  async permissionsOfUser(
    userId: number,
    m: EntityManager = this.ds.manager,
  ): Promise<string[]> {
    const pv = await this.readPolicyVersion(m);
    const cacheKey = pv !== null ? `${userId}:${pv}` : null;
    const now = Date.now();
    if (cacheKey !== null) {
      const hit = this.userPermCache.get(cacheKey);
      if (hit && now - hit.at < AUTHZ_CACHE_TTL_MS) {
        // Refresh LRU position
        this.userPermCache.delete(cacheKey);
        this.userPermCache.set(cacheKey, hit);
        return [...hit.permissions];
      }
      if (hit) this.userPermCache.delete(cacheKey);
    }

    const rows: { permission: string }[] = await m.query(
      `SELECT DISTINCT g.permission
         FROM authz_grant g
         JOIN effective_user_role ur ON ur."roleId" = g."roleId"
        WHERE ur."userId" = $1
        ORDER BY g.permission`,
      [userId],
    );
    const permissions = rows.map((r) => r.permission);

    if (cacheKey !== null) {
      if (this.userPermCache.size >= MAX_AUTHZ_CACHE) {
        const oldest = this.userPermCache.keys().next().value;
        if (oldest !== undefined) this.userPermCache.delete(oldest);
      }
      this.userPermCache.set(cacheKey, { permissions, at: now });
    }
    return [...permissions];
  }

  private async readPolicyVersion(m: EntityManager): Promise<number | null> {
    if (!this.policy || typeof this.policy.current !== 'function') return null;
    try {
      const pv = await this.policy.current(m);
      return Number.isFinite(pv) ? pv : null;
    } catch {
      return null;
    }
  }

  async userHas(userId: number, required: string): Promise<boolean> {
    return hasGrant(await this.permissionsOfUser(userId), required);
  }

  async permissionsOfRole(roleId: number): Promise<string[]> {
    const rows = await this.ds.getRepository(AuthzGrant).find({
      where: { role: { id: roleId } },
      order: { permission: 'ASC' },
    });
    return rows.map((r) => r.permission);
  }

  /** Batch-load execution permissions for multiple roles in a single SQL query. */
  async permissionsByRoles(
    roleIds: readonly number[],
  ): Promise<Map<number, string[]>> {
    const ids = [...new Set(roleIds)];
    const out = new Map<number, string[]>(ids.map((id) => [id, []]));
    if (ids.length === 0) return out;
    const rows: { roleId: number; permission: string }[] = await this.ds.query(
      `SELECT "roleId", permission
         FROM authz_grant
        WHERE "roleId" = ANY($1::int[])
        ORDER BY "roleId" ASC, permission ASC`,
      [ids],
    );
    for (const r of rows) {
      const id = Number(r.roleId);
      const list = out.get(id);
      if (list) list.push(r.permission);
      else out.set(id, [r.permission]);
    }
    return out;
  }

  /** Replace role permissions; the policy version increments in the same transaction if the set changed. */
  async setRolePermissions(
    roleId: number,
    permissions: readonly string[],
  ): Promise<string[]> {
    let next: string[];
    try {
      next = [...new Set(permissions.map(normalizePermission))].sort();
    } catch (e) {
      if (e instanceof InvalidPermissionError)
        throw new BadRequestException({
          code: 'invalid_permission',
          message: e.message,
        });
      throw e;
    }
    return this.ds.transaction(async (m) => {
      const prev: { permission: string }[] = await m.query(
        'SELECT permission FROM authz_grant WHERE "roleId" = $1 ORDER BY permission',
        [roleId],
      );
      const before = prev.map((r) => r.permission);
      if (before.join('\n') === next.join('\n')) return next;
      await m.query('DELETE FROM authz_grant WHERE "roleId" = $1', [roleId]);
      if (next.length > 0) {
        await m
          .createQueryBuilder()
          .insert()
          .into(AuthzGrant)
          .values(
            next.map((permission) => ({ role: { id: roleId }, permission })),
          )
          .execute();
      }
      await this.policy.bump(m);
      return next;
    });
  }
}
