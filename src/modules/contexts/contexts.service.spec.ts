import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { TYPICAL_ROLES } from '@database/seeds/roles/typical-roles';
import { AuditService } from '@modules/audit/audit.service';
import { UserScopeService } from '@modules/departments/user-scope.service';
import { User } from '@usersModule/entities/user.entity';
import { ContextsAdminService } from './contexts-admin.service';
import { SpaceGovernanceClient } from './space-governance.client';

function makeUser(id: number, roleNames: string[], perms: string[] = []): User {
  return {
    id,
    roles: roleNames.map((name) => ({
      name,
      permission: perms.map((description) => ({ description })),
    })),
  } as unknown as User;
}

describe('ContextsAdminService & SpaceGovernanceClient (Stage 5)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('seeds built-in context-curator role and extends unit-head with admin:contexts:read/curate', () => {
    const curator = TYPICAL_ROLES.find((r) => r.name === 'context-curator');
    expect(curator).toBeDefined();
    expect(curator?.admin).toContain('admin:contexts:read');
    expect(curator?.admin).toContain('admin:contexts:curate');

    const unitHead = TYPICAL_ROLES.find((r) => r.name === 'unit-head');
    expect(unitHead?.admin).toContain('admin:contexts:read');
    expect(unitHead?.admin).toContain('admin:contexts:curate');
  });

  it('enforces unit-head department subtree scope, grants tenant-wide scope to context-curator, and records metadata-only audits', async () => {
    const audited: Array<{
      action: string;
      subjectId: string;
      details: unknown;
    }> = [];
    const audit = {
      record: jest.fn((_m, rec) => {
        audited.push({
          action: rec.action,
          subjectId: rec.subjectId,
          details: rec.details,
        });
        return Promise.resolve();
      }),
    } as unknown as AuditService;

    const userScope = {
      resolveScope: jest.fn(() =>
        Promise.resolve({
          kind: 'departments' as const,
          departmentIds: [10, 20],
        }),
      ),
    } as unknown as UserScopeService;

    const sampleContexts = [
      {
        id: 'ctx_comp',
        level: 'company' as const,
        scopeId: 'company:acme',
        name: 'Стандарты компании',
        description: '',
        isDefault: true,
        verified: true,
        sensitivity: 'internal' as const,
        memberCount: 2,
        shareCount: 0,
        createdBy: 'user:1',
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
      {
        id: 'ctx_dept10',
        level: 'department' as const,
        scopeId: 'dept:10',
        departmentName: 'Финансы',
        name: 'База Финансов',
        description: '',
        isDefault: false,
        verified: true,
        sensitivity: 'internal' as const,
        memberCount: 1,
        shareCount: 1,
        createdBy: 'user:1',
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
      {
        id: 'ctx_dept99',
        level: 'department' as const,
        scopeId: 'dept:99',
        departmentName: 'HR',
        name: 'База HR',
        description: '',
        isDefault: false,
        verified: false,
        sensitivity: 'confidential' as const,
        memberCount: 1,
        shareCount: 0,
        createdBy: 'user:1',
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
    ];

    const spaceClient = {
      listContexts: jest.fn(() => Promise.resolve(sampleContexts)),
      getContext: jest.fn((id: string) => {
        const found = sampleContexts.find((c) => c.id === id);
        if (!found) return Promise.reject(new Error('not found'));
        return Promise.resolve({
          ...found,
          members: [],
          shares: [],
          readOnly: false,
        });
      }),
      createOrgContext: jest.fn((input) =>
        Promise.resolve({
          id: 'ctx_new',
          level: input.level,
          scopeId:
            input.level === 'company'
              ? 'company:acme'
              : `dept:${input.departmentId}`,
          name: input.name,
          description: input.description ?? '',
          isDefault: false,
          verified: Boolean(input.verified),
          sensitivity: input.sensitivity ?? 'internal',
          memberCount: 0,
          shareCount: 0,
          createdBy: input.createdBy,
          updatedAt: '2026-12-17T00:00:00.000Z',
          members: [],
          shares: [],
          readOnly: false,
        }),
      ),
      curateContext: jest.fn((id: string, patch) =>
        Promise.resolve({
          ...sampleContexts.find((c) => c.id === id)!,
          ...patch,
        }),
      ),
      promoteToOrgContext: jest.fn((id: string) =>
        Promise.resolve({
          ...sampleContexts.find((c) => c.id === id)!,
          members: [],
          shares: [],
          readOnly: false,
        }),
      ),
      revokeShare: jest.fn((contextId: string, shareId: string) =>
        Promise.resolve({
          contextId,
          shareId,
          revoked: true as const,
        }),
      ),
      listSources: jest.fn(() =>
        Promise.resolve([
          {
            scope: 'dept:10',
            sourceKind: 'file' as const,
            sourceId: 'docs/budget.pdf',
            versionId: 'v1',
            status: 'ready' as const,
            chunkCount: 3,
            verified: false,
            sensitivity: 'internal' as const,
            expired: false,
            updatedAt: '2026-12-17T00:00:00.000Z',
          },
          {
            scope: 'dept:99',
            sourceKind: 'file' as const,
            sourceId: 'docs/salaries.pdf',
            versionId: 'v1',
            status: 'ready' as const,
            chunkCount: 2,
            verified: false,
            sensitivity: 'confidential' as const,
            expired: false,
            updatedAt: '2026-12-17T00:00:00.000Z',
          },
        ]),
      ),
      curateSource: jest.fn((input) =>
        Promise.resolve({
          scope: input.scope,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          versionId: 'v1',
          status: 'ready' as const,
          chunkCount: 3,
          verified: Boolean(input.verified),
          sensitivity: input.sensitivity ?? 'internal',
          expired: false,
          updatedAt: '2026-12-17T00:00:00.000Z',
        }),
      ),
    } as unknown as SpaceGovernanceClient;

    const ds = { manager: {} } as unknown as DataSource;
    const service = new ContextsAdminService(spaceClient, userScope, audit, ds);

    // 1. unit-head sees ONLY dept:10 (subtree [10, 20]), never company or dept:99
    const unitHead = makeUser(
      5,
      ['unit-head'],
      ['admin:contexts:read', 'admin:contexts:curate'],
    );
    const headList = await service.listContexts(unitHead);
    expect(headList.contexts.map((c) => c.id)).toEqual(['ctx_dept10']);

    await expect(
      service.createOrgContext(unitHead, {
        level: 'company',
        name: 'Попытка на компанию',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.createOrgContext(unitHead, {
        level: 'department',
        departmentId: 99,
        name: 'Чужой отдел',
      }),
    ).rejects.toThrow(ForbiddenException);

    // unit-head CAN create and curate inside own subtree (dept:20)
    const createdByHead = await service.createOrgContext(unitHead, {
      level: 'department',
      departmentId: 20,
      name: 'База подотдела',
      verified: true,
    });
    expect(createdByHead.scopeId).toBe('dept:20');

    // unit-head source listing filters out dept:99
    const headSources = await service.listSources(unitHead);
    expect(headSources.sources.map((s) => s.scope)).toEqual(['dept:10']);
    await expect(
      service.curateSource(unitHead, {
        scope: 'dept:99',
        sourceKind: 'file',
        sourceId: 'docs/salaries.pdf',
        verified: true,
      }),
    ).rejects.toThrow(ForbiddenException);

    // 2. context-curator sees all scopes and can curate company + promote + revoke + curateSource
    const curator = makeUser(
      7,
      ['context-curator'],
      ['admin:contexts:read', 'admin:contexts:curate'],
    );
    const curatorList = await service.listContexts(curator);
    expect(curatorList.contexts).toHaveLength(3);

    await service.curateContext(curator, 'ctx_comp', {
      verified: true,
      sensitivity: 'internal',
    });
    await service.promoteToOrgContext(curator, 'ctx_comp', {
      members: [
        { refType: 'file', refScope: 'shared:spc_1', refId: 'docs/guide.md' },
      ],
      verified: true,
    });
    await service.revokeShare(curator, 'ctx_dept10', 'csh_1');
    await service.curateSource(curator, {
      scope: 'dept:10',
      sourceKind: 'file',
      sourceId: 'docs/budget.pdf',
      verified: true,
      sensitivity: 'confidential',
    });

    expect(audited.map((a) => a.action)).toEqual([
      'context.created',
      'context.curated',
      'context.promoted',
      'context.share_revoked',
      'context.source_curated',
    ]);
  });

  it('SpaceGovernanceClient rejects rogue content fields via strict metadata-only Zod parsing and accepts clean metadata', async () => {
    const config = {
      getOrThrow: () => ({
        tenant: 'acme',
        space: { url: 'http://space.local', token: 'tech-token' },
      }),
    } as unknown as ConfigService;

    const cleanSource = {
      scope: 'company:acme',
      sourceKind: 'file',
      sourceId: 'docs/policy.pdf',
      versionId: 'v1',
      status: 'ready',
      chunkCount: 4,
      verified: true,
      sensitivity: 'internal',
      expired: false,
      updatedAt: '2026-12-17T00:00:00.000Z',
    };

    // Rogue fields MUST be rejected by strict schema (two-contour privacy)
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            sources: [
              {
                ...cleanSource,
                body: 'SECRET DOCUMENT TEXT',
                snippet: 'SECRET SNIPPET',
                embedding: [0.1, 0.2],
              },
            ],
          }),
      }),
    ) as unknown as typeof fetch;

    const client = new SpaceGovernanceClient(config);
    await expect(client.listSources()).rejects.toThrow(/Unrecognized keys/);

    // Clean metadata-only payload succeeds
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ sources: [cleanSource] }),
      }),
    ) as unknown as typeof fetch;

    const sources = await client.listSources();
    expect(sources).toHaveLength(1);
    expect(sources[0]?.sourceId).toBe('docs/policy.pdf');
    expect(sources[0]).not.toHaveProperty('body');
    expect(sources[0]).not.toHaveProperty('snippet');
    expect(sources[0]).not.toHaveProperty('embedding');
  });
});
