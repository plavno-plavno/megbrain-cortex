import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { AuditService } from '@modules/audit/audit.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { installationOrganization } from '@modules/organizations/installation-organization';
import { userHasRoutePermission } from '@modules/authz/role-limits';
import { SUPERUSER_ROLE_NAME } from '@utils/has-permission';
import { userRef } from '@utils/ids/external-id';
import { Department } from './entities/department.entity';
import { EFFECTIVE_USER_ROLE } from './effective-roles';

export interface DepartmentNode {
  id: number;
  name: string;
  parentId: number | null;
  source: 'manual' | 'directory';
  archived: boolean;
  /** Employees directly assigned to the department. */
  users: number;
  /** Employees including nested departments. */
  usersTotal: number;
  roles: { id: number; name: string }[];
}

const conflict = (code: string, message: string) =>
  new ConflictException({ code, message });

/**
 * Department tree and department roles (org-structure; tasks 1.3, 1.4). Manual departments are edited by
 * administrators; directory departments are updated only by sync. Changes affecting effective roles
 * increment the policy version and notify runtime with `user.roles_changed` for each affected user.
 */
@Injectable()
export class DepartmentsAdminService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly audit: AuditService,
    private readonly policy: PolicyVersionService,
    private readonly outbox: OutboxService,
  ) {}

  async tree(opts: { archived?: boolean } = {}): Promise<DepartmentNode[]> {
    const rows: {
      id: number;
      name: string;
      parentId: number | null;
      source: 'manual' | 'directory';
      archivedAt: Date | null;
      users: number;
      usersTotal: number;
    }[] = await this.ds.query(
      `SELECT d.id, d.name, d."parentId", d.source, d."archivedAt",
              (SELECT COUNT(*)::int FROM "user" u WHERE u."departmentId" = d.id AND u."deletedAt" IS NULL) AS users,
              (SELECT COUNT(*)::int FROM "user" u JOIN departments c ON c.id = u."departmentId"
                WHERE d.id = ANY(c.ancestors) AND u."deletedAt" IS NULL) AS "usersTotal"
         FROM departments d
        ${opts.archived ? '' : 'WHERE d."archivedAt" IS NULL'}
        ORDER BY d.name, d.id`,
    );
    const roles: { departmentId: number; id: number; name: string }[] =
      await this.ds.query(
        `SELECT dr."departmentId", r.id, r.name FROM department_role dr JOIN role r ON r.id = dr."roleId" ORDER BY r.name`,
      );
    return rows.map((d) => ({
      id: d.id,
      name: d.name,
      parentId: d.parentId,
      source: d.source,
      archived: d.archivedAt !== null,
      users: d.users,
      usersTotal: d.usersTotal,
      roles: roles
        .filter((r) => r.departmentId === d.id)
        .map((r) => ({ id: r.id, name: r.name })),
    }));
  }

  /** Detail card: path from root, roles, employees (direct and in nested departments, up to 500). */
  async card(id: number) {
    const d = await this.get(id);
    const path = await this.path(id);
    const node = (await this.tree({ archived: true })).find((n) => n.id === id);
    const users: {
      id: number;
      email: string;
      firstName: string | null;
      lastName: string | null;
      departmentId: number;
    }[] = await this.ds.query(
      `SELECT u.id, u.email, u."firstName", u."lastName", u."departmentId"
         FROM "user" u JOIN departments c ON c.id = u."departmentId"
        WHERE $1 = ANY(c.ancestors) AND u."deletedAt" IS NULL
        ORDER BY u.email LIMIT 500`,
      [id],
    );
    return {
      ...node!,
      externalId: d.externalId,
      path,
      users: users.map((u) => ({
        id: u.id,
        ref: userRef(u.id),
        email: u.email,
        name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
        departmentId: u.departmentId,
        direct: u.departmentId === id,
      })),
      usersDirect: node!.users,
    };
  }

  /** Department path: names from the root down to the department itself. */
  async path(
    id: number,
    m: EntityManager = this.ds.manager,
  ): Promise<{ id: number; name: string }[]> {
    return m.query(
      `SELECT a.id, a.name FROM departments d
         CROSS JOIN LATERAL unnest(d.ancestors) WITH ORDINALITY AS x(aid, n)
         JOIN departments a ON a.id = x.aid
        WHERE d.id = $1 ORDER BY x.n`,
      [id],
    );
  }

  async create(
    input: { name?: unknown; parentId?: unknown },
    actorId: number,
  ): Promise<Department> {
    const name = this.name(input.name);
    const parentId = await this.parent(input.parentId);
    return this.ds.transaction(async (m) => {
      await this.assertNameFree(m, parentId, name);
      const organization = await installationOrganization(m);
      const saved = await m.save(
        Department,
        m.create(Department, {
          name,
          parent: parentId ? ({ id: parentId } as Department) : null,
          organization,
          source: 'manual',
        }),
      );
      await this.audit.record(m, {
        actor: userRef(actorId),
        action: 'department.created',
        subjectType: 'department',
        subjectId: String(saved.id),
        details: { name, parentId },
      });
      return saved;
    });
  }

  /** Rename and move a manual department. */
  async update(
    id: number,
    input: { name?: unknown; parentId?: unknown },
    actorId: number,
  ): Promise<void> {
    const d = await this.get(id);
    if (d.source === 'directory')
      throw conflict(
        'department_managed_by_directory',
        'this department is managed by directory sync',
      );
    const name = input.name === undefined ? d.name : this.name(input.name);
    const moving = input.parentId !== undefined;
    const parentId = moving ? await this.parent(input.parentId) : d.parentId;
    if (moving && parentId !== null) {
      const [p]: { ancestors: number[] }[] = await this.ds.query(
        'SELECT ancestors FROM departments WHERE id = $1',
        [parentId],
      );
      if (p.ancestors.includes(id))
        throw conflict(
          'department_cycle',
          'a department cannot be moved into itself or its descendant',
        );
    }
    if (name === d.name && parentId === d.parentId) return;
    await this.ds.transaction(async (m) => {
      if (name !== d.name || parentId !== d.parentId)
        await this.assertNameFree(m, parentId, name, id);
      const affected = moving ? await this.usersUnder(m, id) : [];
      const before = await this.snapshot(m, affected);
      const could = await this.canWriteRoles(m, actorId);
      await m.update(Department, id, {
        name,
        parent: parentId ? ({ id: parentId } as Department) : null,
      });
      await this.assertNoLockout(m, actorId, could);
      await this.audit.record(m, {
        actor: userRef(actorId),
        action: moving ? 'department.moved' : 'department.renamed',
        subjectType: 'department',
        subjectId: String(id),
        details: {
          ...(name !== d.name ? { name: { from: d.name, to: name } } : {}),
          ...(moving ? { parentId: { from: d.parentId, to: parentId } } : {}),
        },
      });
      await this.notifyChanged(m, before);
      if (moving && affected.length > 0) {
        await this.notifyDepartmentChanged(m, affected, id);
      }
    });
  }

  async remove(id: number, actorId: number): Promise<void> {
    const d = await this.get(id);
    if (d.source === 'directory')
      throw conflict(
        'department_managed_by_directory',
        'this department is managed by directory sync',
      );
    const [busy]: { n: number }[] = await this.ds.query(
      `SELECT (SELECT COUNT(*) FROM "user" WHERE "departmentId" = $1 AND "deletedAt" IS NULL)
            + (SELECT COUNT(*) FROM departments WHERE "parentId" = $1) AS n`,
      [id],
    );
    if (Number(busy.n) > 0)
      throw conflict(
        'department_not_empty',
        'the department has users or nested departments',
      );
    await this.ds.transaction(async (m) => {
      // Soft-deleted users do not hold a department reference.
      await m.query(
        'UPDATE "user" SET "departmentId" = NULL WHERE "departmentId" = $1',
        [id],
      );
      await m.delete(Department, id);
      await this.audit.record(m, {
        actor: userRef(actorId),
        action: 'department.deleted',
        subjectType: 'department',
        subjectId: String(id),
        details: { name: d.name },
      });
    });
  }

  /** Replace department roles (org-structure, "Department roles"). */
  async setRoles(
    id: number,
    roleIds: unknown,
    actorId: number,
  ): Promise<{ id: number; name: string }[]> {
    const d = await this.get(id);
    const ids = Array.isArray(roleIds)
      ? [...new Set(roleIds.filter((x): x is number => Number.isInteger(x)))]
      : null;
    if (!ids || ids.length !== (roleIds as unknown[]).length)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'roleIds: number[]',
      });
    const roles = await this.ds
      .getRepository(RoleEntity)
      .findBy({ id: In(ids) });
    if (roles.length !== ids.length)
      throw new UnprocessableEntityException({
        code: 'unknown_role',
        message: 'unknown role id',
      });
    await this.ds.transaction(async (m) => {
      const prev: { roleId: number; name: string }[] = await m.query(
        `SELECT dr."roleId", r.name FROM department_role dr JOIN role r ON r.id = dr."roleId" WHERE dr."departmentId" = $1`,
        [id],
      );
      const prevIds = new Set(prev.map((p) => p.roleId));
      const added = roles.filter((r) => !prevIds.has(r.id));
      const removed = prev.filter((p) => !ids.includes(p.roleId));
      if (!added.length && !removed.length) return;
      const before = await this.snapshot(m, await this.usersUnder(m, id));
      const could = await this.canWriteRoles(m, actorId);
      await m.query('DELETE FROM department_role WHERE "departmentId" = $1', [
        id,
      ]);
      if (ids.length)
        await m.query(
          `INSERT INTO department_role ("departmentId", "roleId") SELECT $1, unnest($2::int[])`,
          [id, ids],
        );
      await this.assertNoLockout(m, actorId, could);
      await this.audit.record(m, {
        actor: userRef(actorId),
        action: 'department.roles_changed',
        subjectType: 'department',
        subjectId: String(id),
        details: {
          department: d.name,
          added: added.map((r) => r.name),
          removed: removed.map((r) => r.name),
        },
      });
      await this.notifyChanged(m, before);
    });
    return this.ds.query(
      `SELECT r.id, r.name FROM department_role dr JOIN role r ON r.id = dr."roleId" WHERE dr."departmentId" = $1 ORDER BY r.name`,
      [id],
    );
  }

  /** Move user to a department (or unassign with null), checking against self-lockout. */
  async moveUser(
    userId: number,
    departmentId: unknown,
    actorId: number,
  ): Promise<void> {
    const target =
      departmentId === null ? null : await this.parent(departmentId);
    await this.ds.transaction(async (m) => {
      const [u]: { departmentId: number | null; directorySource: string }[] =
        await m.query(
          'SELECT "departmentId", "directorySource" FROM "user" WHERE id = $1 AND "deletedAt" IS NULL',
          [userId],
        );
      if (!u) throw new NotFoundException({ code: 'not_found' });
      if (u.directorySource)
        throw conflict(
          'user_managed_by_directory',
          'the department of a directory user is set by directory sync',
        );
      if (u.departmentId === target) return;
      const before = await this.snapshot(m, [userId]);
      const could = await this.canWriteRoles(m, actorId);
      await m.query('UPDATE "user" SET "departmentId" = $2 WHERE id = $1', [
        userId,
        target,
      ]);
      await this.assertNoLockout(m, actorId, could);
      await this.audit.record(m, {
        actor: userRef(actorId),
        action: 'user.department_changed',
        subjectType: 'user',
        subjectId: userRef(userId),
        details: { from: u.departmentId, to: target },
      });
      await this.notifyChanged(m, before);
      await this.notifyDepartmentChanged(m, [userId], target);
    });
  }

  private async get(id: number): Promise<Department> {
    const d = await this.ds
      .getRepository(Department)
      .findOne({ where: { id }, relations: { parent: true } });
    if (!d)
      throw new NotFoundException({
        code: 'not_found',
        message: `department ${id} not found`,
      });
    return d;
  }

  private name(v: unknown): string {
    const name = typeof v === 'string' ? v.trim() : '';
    if (!name || name.length > 200)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'name: 1..200 characters',
      });
    return name;
  }

  /** Parent: null or an existing non-archived department. */
  private async parent(v: unknown): Promise<number | null> {
    if (v === null || v === undefined) return null;
    if (!Number.isInteger(v))
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'parentId: number | null',
      });
    const p = await this.ds
      .getRepository(Department)
      .findOneBy({ id: v as number, archivedAt: IsNull() });
    if (!p)
      throw new UnprocessableEntityException({
        code: 'unknown_department',
        message: `department ${String(v)} not found`,
      });
    return p.id;
  }

  private async assertNameFree(
    m: EntityManager,
    parentId: number | null,
    name: string,
    self?: number,
  ): Promise<void> {
    const rows: unknown[] = await m.query(
      `SELECT 1 FROM departments WHERE COALESCE("parentId", 0) = $1 AND name = $2
          AND "archivedAt" IS NULL AND id <> $3 LIMIT 1`,
      [parentId ?? 0, name, self ?? 0],
    );
    if (rows.length)
      throw conflict(
        'department_name_taken',
        'a department with this name already exists here',
      );
  }

  private async usersUnder(m: EntityManager, id: number): Promise<number[]> {
    const rows: { id: number }[] = await m.query(
      `SELECT u.id FROM "user" u JOIN departments c ON c.id = u."departmentId"
        WHERE $1 = ANY(c.ancestors) AND u."deletedAt" IS NULL`,
      [id],
    );
    return rows.map((r) => r.id);
  }

  /** Users' effective roles before the change — used to notify runtime only for users whose roles changed. */
  async snapshot(
    m: EntityManager,
    userIds: number[],
  ): Promise<Map<number, string>> {
    const map = new Map<number, string>(userIds.map((id) => [id, '']));
    if (!userIds.length) return map;
    const rows: { userId: number; ids: string }[] = await m.query(
      `SELECT "userId", string_agg(DISTINCT "roleId"::text, ',' ORDER BY "roleId"::text) AS ids
         FROM ${EFFECTIVE_USER_ROLE} WHERE "userId" = ANY($1::int[]) GROUP BY "userId"`,
      [userIds],
    );
    for (const r of rows) map.set(r.userId, r.ids);
    return map;
  }

  async notifyChanged(
    m: EntityManager,
    before: Map<number, string>,
  ): Promise<void> {
    if (!before.size) return;
    const after = await this.snapshot(m, [...before.keys()]);
    const changed = [...before].filter(([id, ids]) => after.get(id) !== ids);
    if (!changed.length) return;
    const pv = await this.policy.bump(m);
    for (const [id] of changed)
      await this.outbox.enqueue(m, {
        type: 'user.roles_changed',
        pv,
        userId: userRef(id),
      });
  }

  /**
   * Unconditionally bumps `pv` and enqueues `user.department_changed` even when effective roles
   * did not change, so runtime refreshes `dept_ancestors` for org context access (`space-context-stage-5`).
   */
  async notifyDepartmentChanged(
    m: EntityManager,
    userIds: readonly number[],
    departmentId?: number | null,
  ): Promise<void> {
    const unique = [...new Set(userIds)];
    if (!unique.length) return;
    const pv = await this.policy.bump(m);
    await this.outbox.enqueue(m, {
      type: 'user.department_changed',
      pv,
      userIds: unique.map(userRef),
      ...(departmentId !== undefined ? { departmentId } : {}),
    });
  }

  /**
   * An administrator cannot revoke their own last permission to manage roles (org-structure, "Lockout
   * protection"): if the permission existed before the change, it must remain in effective roles in the same transaction.
   */
  private async assertNoLockout(
    m: EntityManager,
    actorId: number,
    could: boolean,
  ): Promise<void> {
    if (!could || (await this.canWriteRoles(m, actorId))) return;
    throw conflict(
      'self_lockout',
      'this change removes admin:roles:write from your last role that has it',
    );
  }

  /** Whether the user can manage roles based on effective roles (installation operator can do everything). */
  private async canWriteRoles(
    m: EntityManager,
    userId: number,
  ): Promise<boolean> {
    const superuser: unknown[] = await m.query(
      `SELECT 1 FROM ${EFFECTIVE_USER_ROLE} e JOIN role r ON r.id = e."roleId"
        WHERE e."userId" = $1 AND r.name = $2 LIMIT 1`,
      [userId, SUPERUSER_ROLE_NAME],
    );
    if (superuser.length) return true;
    return userHasRoutePermission(m, userId, 'admin:roles:write');
  }
}
