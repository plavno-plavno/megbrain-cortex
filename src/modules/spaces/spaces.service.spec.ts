import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SpacesService, slugifySpaceTitle } from './spaces.service';

describe('SpacesService business rules', () => {
  it.each([true, false])(
    'checks membership before reading card details (member=%s)',
    async (member) => {
      const query = jest
        .fn()
        .mockResolvedValueOnce([{ id: 's', member, owner_id: 1 }])
        .mockResolvedValue([]);
      const svc = new SpacesService(
        { manager: { query } } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { getOrThrow: () => ({ tenant: 'acme' }) } as never,
        { ensure: jest.fn() } as never,
      );
      const card = svc.getForUser('s', { id: 7, roles: [] } as never);
      if (member) await expect(card).resolves.toMatchObject({ id: 's' });
      else await expect(card).rejects.toBeInstanceOf(ForbiddenException);
      expect(query).toHaveBeenCalledTimes(member ? 4 : 1);
      expect(query).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('EXISTS'),
        ['s', 'acme', 7],
      );
    },
  );

  it('slugifySpaceTitle transliterates Cyrillic titles and handles empty fallback', () => {
    expect(slugifySpaceTitle('Q4 Launch: Romashka')).toBe('q4-launch-romashka');
    expect(slugifySpaceTitle('Отдел продаж 2026')).toBe('otdel-prodazh-2026');
    expect(slugifySpaceTitle('!!!')).toBe('space');
  });

  it('registers the committed space from the direct create API', async () => {
    const transaction = jest.fn().mockResolvedValue('spc_1');
    const ensure = jest.fn();
    const svc = new SpacesService(
      { transaction } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { getOrThrow: () => ({ tenant: 'acme' }) } as never,
      { ensure } as never,
    );
    jest
      .spyOn(svc as never, 'buildSpaceCard')
      .mockResolvedValue({ id: 'spc_1' } as never);
    const actor = { id: 1, roles: [{ name: 'superuser' }] } as never;
    await svc.create(actor, { title: 'Test' });
    expect(ensure).toHaveBeenCalledWith('spc_1');
  });

  it('rejects create when caller lacks both space:create and admin:spaces:manage', async () => {
    const svc = new SpacesService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        getOrThrow: () => ({ tenant: 'acme' }),
      } as unknown as ConfigService<never>,
      { ensure: jest.fn() } as never,
    );
    const noPermsUser = { id: 10, roles: [] } as never;
    await expect(
      svc.create(noPermsUser, { title: 'Test' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('blocks removing or demoting the last owner with 409 last_owner', async () => {
    const space = { id: 'spc_1', tenant: 'acme', status: 'active', ownerId: 1 };
    const singleOwner = {
      id: 11,
      spaceId: 'spc_1',
      subjectType: 'user',
      subjectId: 1,
      role: 'owner',
    };
    const m = {
      getRepository: jest.fn((entity: { name?: string }) => {
        if (entity.name === 'Space') {
          return {
            findOne: jest.fn().mockResolvedValue(space),
            save: jest.fn(),
          };
        }
        return {
          findOneBy: jest.fn().mockResolvedValue(singleOwner),
          find: jest.fn().mockResolvedValue([singleOwner]),
          delete: jest.fn(),
          save: jest.fn(),
        };
      }),
    };
    const ds = {
      manager: m,
      transaction: jest.fn(async (fn: (mgr: unknown) => Promise<unknown>) =>
        fn(m),
      ),
    };
    const svc = new SpacesService(
      ds as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        getOrThrow: () => ({ tenant: 'acme' }),
      } as unknown as ConfigService<never>,
      { ensure: jest.fn() } as never,
    );
    const owner = { id: 1, roles: [] } as never;

    await expect(
      svc.updateMemberRole('spc_1', owner, 1, 'editor'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.removeMember('spc_1', owner, 1)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects unpublished or stopped agents when attaching to Space', async () => {
    const space = { id: 'spc_1', tenant: 'acme', status: 'active', ownerId: 1 };
    const ownerMember = {
      id: 11,
      spaceId: 'spc_1',
      subjectType: 'user',
      subjectId: 1,
      role: 'owner',
    };
    const draftAgent = {
      id: 'ag-draft',
      status: 'active',
      currentVersion: null,
    };
    const stoppedAgent = {
      id: 'ag-stop',
      status: 'stopped',
      currentVersion: 2,
    };
    let currentAgent: {
      id: string;
      status: string;
      currentVersion: number | null;
    } = draftAgent;
    const m = {
      getRepository: jest.fn((entity: { name?: string }) => {
        if (entity.name === 'Space') {
          return { findOne: jest.fn().mockResolvedValue(space) };
        }
        if (entity.name === 'Agent') {
          return { findOneBy: jest.fn(() => Promise.resolve(currentAgent)) };
        }
        return { findOneBy: jest.fn().mockResolvedValue(ownerMember) };
      }),
    };
    const ds = {
      manager: m,
      transaction: jest.fn(async (fn: (mgr: unknown) => Promise<unknown>) =>
        fn(m),
      ),
    };
    const svc = new SpacesService(
      ds as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        getOrThrow: () => ({ tenant: 'acme' }),
      } as unknown as ConfigService<never>,
      { ensure: jest.fn() } as never,
    );
    const owner = { id: 1, roles: [] } as never;

    await expect(
      svc.addAgent('spc_1', owner, 'ag-draft'),
    ).rejects.toBeInstanceOf(ConflictException);
    currentAgent = stoppedAgent;
    await expect(
      svc.addAgent('spc_1', owner, 'ag-stop'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('emits connection.catalog_changed when attaching or detaching a database connection on a Space (Stage 4)', async () => {
    const space = { id: 'spc_1', tenant: 'acme', status: 'active', ownerId: 1 };
    const ownerMember = {
      id: 11,
      spaceId: 'spc_1',
      subjectType: 'user',
      subjectId: 1,
      role: 'owner',
    };
    const dbConn = { id: 'pg_sales', kind: 'database', status: 'open' };
    const enqueued: unknown[] = [];
    const m = {
      getRepository: jest.fn((entity: { name?: string }) => {
        if (entity.name === 'Space') {
          return {
            findOne: jest.fn().mockResolvedValue(space),
            findOneBy: jest.fn().mockResolvedValue(space),
          };
        }
        if (entity.name === 'Connection') {
          return { findOneBy: jest.fn().mockResolvedValue(dbConn) };
        }
        if (entity.name === 'SpaceConnection') {
          return {
            delete: jest.fn().mockResolvedValue({ affected: 1 }),
            find: jest.fn().mockResolvedValue([]),
          };
        }
        if (entity.name === 'SpaceMember') {
          return {
            findOneBy: jest.fn().mockResolvedValue(ownerMember),
            find: jest.fn().mockResolvedValue([ownerMember]),
          };
        }
        return { find: jest.fn().mockResolvedValue([]) };
      }),
      query: jest.fn().mockResolvedValue([]),
    };
    const ds = {
      manager: m,
      transaction: jest.fn(async (fn: (mgr: unknown) => Promise<unknown>) =>
        fn(m),
      ),
    };
    const svc = new SpacesService(
      ds as never,
      { bump: jest.fn().mockResolvedValue(42) } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      {
        enqueue: jest.fn((_mgr: unknown, body: unknown) => {
          enqueued.push(body);
          return Promise.resolve(body);
        }),
      } as never,
      {} as never,
      {
        getOrThrow: () => ({ tenant: 'acme' }),
      } as unknown as ConfigService<never>,
      { ensure: jest.fn() } as never,
    );
    jest
      .spyOn(svc as never, 'buildSpaceCard')
      .mockResolvedValue({ id: 'spc_1' } as never);

    const owner = { id: 1, roles: [] } as never;
    await svc.upsertConnection('spc_1', owner, 'mcp:pg_sales', [
      'pg_sales_sql',
    ]);
    await svc.removeConnection('spc_1', owner, 'mcp:pg_sales');

    expect(enqueued).toEqual([
      { type: 'space.roster_changed', pv: 42, spaceId: 'spc_1' },
      {
        type: 'connection.catalog_changed',
        pv: 42,
        connectionId: 'mcp:pg_sales',
        kind: 'database',
        action: 'upserted',
      },
      { type: 'space.roster_changed', pv: 42, spaceId: 'spc_1' },
      {
        type: 'connection.catalog_changed',
        pv: 42,
        connectionId: 'mcp:pg_sales',
        kind: 'database',
        action: 'upserted',
      },
    ]);
  });

  it('Stage 5: internalGetMember embeds context_policy and dept_ancestors in SpaceTokenClaims', async () => {
    let signedClaims: Record<string, unknown> = {};
    const customContextPolicy = {
      blockConfidentialWithExternalTools: true,
      defaultSensitivity: 'internal' as const,
      allowDepartmentPublishByUnitHead: true,
      defaultExpirationDays: 180,
      allowExternalShare: false,
    };
    const ds = {
      getRepository: (entity: { name?: string }) => {
        if (entity.name === 'Space') {
          return {
            findOneBy: jest.fn().mockResolvedValue({
              id: 'spc_1',
              tenant: 'acme',
              status: 'active',
            }),
          };
        }
        if (entity.name === 'User') {
          return {
            findOne: jest.fn().mockResolvedValue({
              id: 5,
              status: { id: 1 },
              department: { id: 20 },
            }),
          };
        }
        if (entity.name === 'SpaceMember') {
          return {
            findOneBy: jest.fn().mockResolvedValue({
              spaceId: 'spc_1',
              subjectType: 'user',
              subjectId: 5,
              role: 'editor',
            }),
          };
        }
        if (entity.name === 'TenantPolicy') {
          return {
            findOneBy: jest.fn().mockResolvedValue({
              id: 1,
              contextPolicy: customContextPolicy,
            }),
          };
        }
        return { findOneBy: jest.fn().mockResolvedValue(null) };
      },
      query: jest.fn().mockResolvedValue([{ ancestors: [10, 20] }]),
      manager: {},
    };
    const svc = new SpacesService(
      ds as never,
      { current: jest.fn().mockResolvedValue(9) } as never,
      {} as never,
      {} as never,
      {
        sign: jest.fn((_use, claims) => {
          signedClaims = claims;
          return Promise.resolve('jwt-space-token');
        }),
      } as never,
      {
        getOrThrow: () => ({
          tenant: 'acme',
          issuer: 'cortex',
          capabilityTokenTtlSec: 300,
        }),
      } as unknown as ConfigService<never>,
      { ensure: jest.fn() } as never,
    );

    const res = await svc.internalGetMember('spc_1', 'user:5');
    expect(res.spaceToken).toBe('jwt-space-token');
    expect(signedClaims.dept_ancestors).toEqual([10, 20]);
    expect(signedClaims.context_policy).toEqual(customContextPolicy);
  });
});
