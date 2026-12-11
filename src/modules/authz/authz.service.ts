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

/**
 * `resource:action[:qualifier]` permissions assigned to roles (task 2.4). A user's permission set is
 * the union of all their roles' permissions; there are no permissions outside roles (identity-access, "Permissions are assigned via roles").
 */
@Injectable()
export class AuthzService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly policy: PolicyVersionService,
  ) {}

  /** User permissions: union of their effective roles' permissions (direct and from departments), without duplicates. */
  async permissionsOfUser(
    userId: number,
    m: EntityManager = this.ds.manager,
  ): Promise<string[]> {
    const rows: { permission: string }[] = await m.query(
      `SELECT DISTINCT g.permission
         FROM authz_grant g
         JOIN effective_user_role ur ON ur."roleId" = g."roleId"
        WHERE ur."userId" = $1
        ORDER BY g.permission`,
      [userId],
    );
    return rows.map((r) => r.permission);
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
