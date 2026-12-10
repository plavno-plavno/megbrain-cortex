import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { User } from '@usersModule/entities/user.entity';
import { hasPermission } from '@utils/has-permission';

export type UserAccessScope =
  | { kind: 'all' }
  | { kind: 'departments'; departmentIds: number[] };

/**
 * Область видимости для руководителя подразделения (`unit-head`, концепт observability 6.2):
 * при отсутствии глобальных прав (`admin:runs:read`, `admin:audit:read`) ограничивает выборку
 * поддеревом `Department.ancestors` департамента вызывающего.
 */
@Injectable()
export class UserScopeService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async resolveScope(caller: User): Promise<UserAccessScope> {
    if (
      hasPermission(caller, 'admin:runs:read') ||
      hasPermission(caller, 'admin:audit:read')
    ) {
      return { kind: 'all' };
    }
    const callerRows: { departmentId: number | null }[] = await this.ds.query(
      `SELECT "departmentId" FROM "user" WHERE "id" = $1`,
      [caller.id],
    );
    const deptId = callerRows[0]?.departmentId ?? null;
    if (deptId === null) {
      return { kind: 'departments', departmentIds: [] };
    }
    const deptRows: { id: number }[] = await this.ds.query(
      `SELECT "id" FROM "departments" WHERE $1 = ANY("ancestors") OR "id" = $1`,
      [deptId],
    );
    return {
      kind: 'departments',
      departmentIds: deptRows.map((d) => d.id),
    };
  }

  async assertUserInScope(caller: User, targetUserId: number): Promise<void> {
    const scope = await this.resolveScope(caller);
    if (scope.kind === 'all') return;
    if (scope.departmentIds.length === 0) {
      throw new ForbiddenException({ code: 'out_of_scope' });
    }
    const targetRows: { departmentId: number | null }[] = await this.ds.query(
      `SELECT "departmentId" FROM "user" WHERE "id" = $1`,
      [targetUserId],
    );
    const targetDeptId = targetRows[0]?.departmentId ?? null;
    if (targetDeptId === null || !scope.departmentIds.includes(targetDeptId)) {
      throw new ForbiddenException({ code: 'out_of_scope' });
    }
  }

  async assertDepartmentInScope(
    caller: User,
    departmentId: number | null,
  ): Promise<void> {
    const scope = await this.resolveScope(caller);
    if (scope.kind === 'all') return;
    if (departmentId === null || !scope.departmentIds.includes(departmentId)) {
      throw new ForbiddenException({ code: 'out_of_scope' });
    }
  }
}
