import {
  ForbiddenException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type {
  ContextLevel,
  ContextSensitivity,
  IndexStatus,
  InternalContextSourceSummary,
  InternalCreateOrgContextRequest,
  InternalCurateContextRequest,
  InternalCurateSourceRequest,
  InternalPromoteContextRequest,
  NamedContextDetail,
  NamedContextSummary,
} from '@megabrain/contracts';
import { AuditService } from '@modules/audit/audit.service';
import {
  UserScopeService,
  type UserAccessScope,
} from '@modules/departments/user-scope.service';
import { User } from '@usersModule/entities/user.entity';
import { hasPermission } from '@utils/has-permission';
import { userRef } from '@utils/ids/external-id';
import { SpaceGovernanceClient } from './space-governance.client';

const GLOBAL_CURATOR_ROLES = new Set([
  'superuser',
  'client-admin',
  'context-curator',
]);

function departmentIdFromScope(scopeId: string): number | null {
  if (!scopeId.startsWith('dept:')) return null;
  const n = Number(scopeId.slice('dept:'.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}

@Injectable()
export class ContextsAdminService {
  constructor(
    private readonly space: SpaceGovernanceClient,
    private readonly userScope: UserScopeService,
    private readonly audit: AuditService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  /**
   * Resolves curation scope:
   * - `superuser`, `client-admin`, `context-curator`, or global admin permissions -> tenant-wide (`all`).
   * - `unit-head` (or any other role without global curation privileges) -> strictly restricted
   *   to their `Department.ancestors` subtree via `UserScopeService`.
   */
  async resolveCurationScope(caller: User): Promise<UserAccessScope> {
    const roles = caller.effectiveRoles ?? caller.roles ?? [];
    if (
      roles.some((r) => GLOBAL_CURATOR_ROLES.has(r.name)) ||
      hasPermission(caller, 'admin:policy:update')
    ) {
      return { kind: 'all' };
    }
    return this.userScope.resolveScope(caller);
  }

  private assertScopePermitted(scope: UserAccessScope, scopeId: string): void {
    if (scope.kind === 'all') return;
    const deptId = departmentIdFromScope(scopeId);
    if (deptId === null || !scope.departmentIds.includes(deptId)) {
      throw new ForbiddenException({
        code: 'out_of_scope',
        message: 'Context curation is restricted to your department subtree',
      });
    }
  }

  async listContexts(
    caller: User,
    filter?: {
      level?: ContextLevel;
      scopeId?: string;
      verified?: boolean;
      includeArchived?: boolean;
      expiringBefore?: string;
    },
  ): Promise<{ contexts: NamedContextSummary[]; scope: UserAccessScope }> {
    const scope = await this.resolveCurationScope(caller);
    if (scope.kind === 'departments') {
      if (filter?.level && filter.level !== 'department') {
        throw new ForbiddenException({ code: 'out_of_scope' });
      }
      if (filter?.scopeId) {
        this.assertScopePermitted(scope, filter.scopeId);
      }
    }

    const all = await this.space.listContexts({
      ...filter,
      ...(scope.kind === 'departments' ? { level: 'department' } : {}),
    });

    const contexts =
      scope.kind === 'all'
        ? all
        : all.filter((c) => {
            const deptId = departmentIdFromScope(c.scopeId);
            return deptId !== null && scope.departmentIds.includes(deptId);
          });
    return { contexts, scope };
  }

  async getContext(
    caller: User,
    contextId: string,
  ): Promise<NamedContextDetail> {
    const scope = await this.resolveCurationScope(caller);
    const detail = await this.space.getContext(contextId);
    this.assertScopePermitted(scope, detail.scopeId);
    return detail;
  }

  async createOrgContext(
    caller: User,
    input: Omit<InternalCreateOrgContextRequest, 'createdBy'>,
  ): Promise<NamedContextDetail> {
    const scope = await this.resolveCurationScope(caller);
    if (input.level === 'department') {
      if (!input.departmentId) {
        throw new UnprocessableEntityException({
          code: 'invalid_request',
          message: 'departmentId is required for department context',
        });
      }
      if (
        scope.kind === 'departments' &&
        !scope.departmentIds.includes(input.departmentId)
      ) {
        throw new ForbiddenException({ code: 'out_of_scope' });
      }
    } else if (scope.kind === 'departments') {
      throw new ForbiddenException({
        code: 'out_of_scope',
        message: 'Unit heads cannot create company-wide contexts',
      });
    }

    const actor = userRef(caller.id);
    const created = await this.space.createOrgContext({
      ...input,
      createdBy: actor,
    });
    await this.audit.record(this.ds.manager, {
      actor,
      action: 'context.created',
      subjectType: 'context',
      subjectId: created.id,
      details: {
        level: created.level,
        scopeId: created.scopeId,
        name: created.name,
        verified: created.verified,
        sensitivity: created.sensitivity ?? 'internal',
        ...(created.expiresAt ? { expiresAt: created.expiresAt } : {}),
      },
    });
    return created;
  }

  async curateContext(
    caller: User,
    contextId: string,
    patch: InternalCurateContextRequest,
  ): Promise<NamedContextSummary> {
    const scope = await this.resolveCurationScope(caller);
    const current = await this.space.getContext(contextId);
    this.assertScopePermitted(scope, current.scopeId);

    const updated = await this.space.curateContext(contextId, patch);
    await this.audit.record(this.ds.manager, {
      actor: userRef(caller.id),
      action: 'context.curated',
      subjectType: 'context',
      subjectId: contextId,
      details: {
        scopeId: current.scopeId,
        patch: {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.verified !== undefined ? { verified: patch.verified } : {}),
          ...(patch.sensitivity !== undefined
            ? { sensitivity: patch.sensitivity }
            : {}),
          ...(patch.expiresAt !== undefined
            ? { expiresAt: patch.expiresAt }
            : {}),
          ...(patch.isDefault !== undefined
            ? { isDefault: patch.isDefault }
            : {}),
          ...(patch.archive !== undefined ? { archive: patch.archive } : {}),
        },
      },
    });
    return updated;
  }

  async promoteToOrgContext(
    caller: User,
    contextId: string,
    input: Omit<InternalPromoteContextRequest, 'actor'>,
  ): Promise<NamedContextDetail> {
    const scope = await this.resolveCurationScope(caller);
    const target = await this.space.getContext(contextId);
    this.assertScopePermitted(scope, target.scopeId);

    const actor = userRef(caller.id);
    const detail = await this.space.promoteToOrgContext(contextId, {
      ...input,
      actor,
    });
    await this.audit.record(this.ds.manager, {
      actor,
      action: 'context.promoted',
      subjectType: 'context',
      subjectId: contextId,
      details: {
        targetScope: target.scopeId,
        memberCount: input.members.length,
        ...(input.verified !== undefined ? { verified: input.verified } : {}),
        ...(input.sensitivity !== undefined
          ? { sensitivity: input.sensitivity }
          : {}),
      },
    });
    return detail;
  }

  async revokeShare(
    caller: User,
    contextId: string,
    shareId: string,
  ): Promise<{ contextId: string; shareId: string; revoked: true }> {
    const scope = await this.resolveCurationScope(caller);
    const current = await this.space.getContext(contextId);
    this.assertScopePermitted(scope, current.scopeId);

    const res = await this.space.revokeShare(contextId, shareId);
    await this.audit.record(this.ds.manager, {
      actor: userRef(caller.id),
      action: 'context.share_revoked',
      subjectType: 'context',
      subjectId: contextId,
      details: {
        scopeId: current.scopeId,
        shareId,
      },
    });
    return res;
  }

  async listSources(
    caller: User,
    filter?: {
      scope?: string;
      verified?: boolean;
      sensitivity?: ContextSensitivity;
      expiringBefore?: string;
      status?: IndexStatus | 'deleted';
      limit?: number;
    },
  ): Promise<{ sources: InternalContextSourceSummary[] }> {
    const scope = await this.resolveCurationScope(caller);
    if (scope.kind === 'departments' && filter?.scope) {
      this.assertScopePermitted(scope, filter.scope);
    }
    const all = await this.space.listSources(filter);
    const sources =
      scope.kind === 'all'
        ? all
        : all.filter((s) => {
            const deptId = departmentIdFromScope(s.scope);
            return deptId !== null && scope.departmentIds.includes(deptId);
          });
    return { sources };
  }

  async curateSource(
    caller: User,
    input: InternalCurateSourceRequest,
  ): Promise<InternalContextSourceSummary> {
    const scope = await this.resolveCurationScope(caller);
    this.assertScopePermitted(scope, input.scope);

    const updated = await this.space.curateSource(input);
    await this.audit.record(this.ds.manager, {
      actor: userRef(caller.id),
      action: 'context.source_curated',
      subjectType: 'context_source',
      subjectId: `${input.scope}/${input.sourceKind}/${input.sourceId}`,
      details: {
        scope: input.scope,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        ...(input.verified !== undefined ? { verified: input.verified } : {}),
        ...(input.sensitivity !== undefined
          ? { sensitivity: input.sensitivity }
          : {}),
        ...(input.expiresAt !== undefined
          ? { expiresAt: input.expiresAt }
          : {}),
      },
    });
    return updated;
  }
}
