import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SpacesService, slugifySpaceTitle } from './spaces.service';

describe('SpacesService business rules', () => {
  it('slugifySpaceTitle transliterates Cyrillic titles and handles empty fallback', () => {
    expect(slugifySpaceTitle('Q4 Launch: Romashka')).toBe('q4-launch-romashka');
    expect(slugifySpaceTitle('Отдел продаж 2026')).toBe('otdel-prodazh-2026');
    expect(slugifySpaceTitle('!!!')).toBe('space');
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
});
