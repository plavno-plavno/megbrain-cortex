import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ConsoleController } from './console.controller';
import { UsersService } from '@usersModule/users.service';
import { AuthzService } from '@modules/authz/authz.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { AgentsService } from '@modules/agents/agents.service';
import { ToolsService } from '@modules/tools/tools.service';
import { ProvisioningService } from '@modules/provisioning/provisioning.service';
import { DepartmentsAdminService } from '@departmentsModule/departments-admin.service';
import { UserScopeService } from '@departmentsModule/user-scope.service';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { User } from '@usersModule/entities/user.entity';

function makeController(overrides?: {
  query?: jest.Mock;
  getRepository?: jest.Mock;
  resolveScope?: jest.Mock;
  permissionsByRoles?: jest.Mock;
}) {
  const query = overrides?.query ?? jest.fn();
  const getRepository = overrides?.getRepository ?? jest.fn();
  const ds = { query, getRepository } as unknown as DataSource;
  const resolveScope =
    overrides?.resolveScope ?? jest.fn().mockResolvedValue({ kind: 'all' });
  const authz = {
    permissionsOfRole: jest.fn(),
    permissionsByRoles:
      overrides?.permissionsByRoles ?? jest.fn().mockResolvedValue(new Map()),
  } as unknown as AuthzService;
  const controller = new ConsoleController(
    ds,
    {} as UsersService,
    authz,
    {} as AgentsService,
    {} as ToolsService,
    {} as ProvisioningService,
    {} as DepartmentsAdminService,
    { resolveScope } as unknown as UserScopeService,
  );
  return { controller, query, getRepository, resolveScope, authz };
}

describe('ConsoleController — SQL pagination (Stage 2, Task 4.1)', () => {
  const adminReq = { user: { id: 1 } as User };

  describe('GET /admin/users', () => {
    it('applies search, role, department subtree, status, unit-head scope, sort and SQL LIMIT/OFFSET', async () => {
      const queries: { sql: string; params: unknown[] }[] = [];
      const createdAt = new Date('2026-06-01T10:00:00Z');
      const query = jest
        .fn()
        .mockImplementation((sql: string, params: unknown[] = []) => {
          queries.push({ sql, params });
          if (sql.includes('COUNT(*)::int AS total')) {
            return Promise.resolve([{ total: 42 }]);
          }
          if (sql.includes('FROM "user" u')) {
            return Promise.resolve([
              {
                id: 15,
                email: 'ivan@example.com',
                firstName: 'Ivan',
                lastName: 'Petrov',
                statusId: StatusEnum.active,
                departmentId: 4,
                departmentName: 'Analytics',
                directorySource: null,
                createdAt,
              },
            ]);
          }
          if (sql.includes('FROM "user_role" ur')) {
            return Promise.resolve([
              {
                userId: 15,
                id: 3,
                name: 'analyst',
                description: 'Analyst',
              },
            ]);
          }
          return Promise.resolve([]);
        });

      const resolveScope = jest.fn().mockResolvedValue({
        kind: 'departments',
        departmentIds: [4, 7, 9],
      });
      const { controller } = makeController({ query, resolveScope });

      const res = await controller.userList(
        {
          search: 'ivan_100%',
          role: 'analyst',
          department: '4',
          status: 'active',
          page: '2',
          limit: '20',
          sort: '-createdAt',
        },
        adminReq,
      );

      expect(res).toEqual({
        data: [
          {
            id: 15,
            ref: 'user:15',
            email: 'ivan@example.com',
            name: 'Ivan Petrov',
            status: 'active',
            roles: [{ id: 3, name: 'analyst', description: 'Analyst' }],
            department: { id: 4, name: 'Analytics' },
            directorySource: null,
            createdAt,
          },
        ],
        total: 42,
        page: 2,
        limit: 20,
      });

      expect(queries).toHaveLength(3);
      // 1. COUNT query with subtree isolation, escaped ILIKE, status, role EXISTS, department ancestors
      expect(queries[0].sql).toContain('COUNT(*)::int AS total');
      expect(queries[0].sql).toContain('u."departmentId" = ANY($1::int[])');
      expect(queries[0].sql).toContain("ILIKE $2 ESCAPE '\\'");
      expect(queries[0].sql).toContain('u."statusId" = $3');
      expect(queries[0].sql).toContain('FROM effective_user_role eur');
      expect(queries[0].sql).toContain('$5 = ANY(d."ancestors")');
      expect(queries[0].params).toEqual([
        [4, 7, 9],
        '%ivan\\_100\\%%',
        StatusEnum.active,
        'analyst',
        4,
      ]);

      // 2. Page query with ORDER BY, LIMIT 20, OFFSET 20
      expect(queries[1].sql).toContain(
        'ORDER BY u."createdAt" DESC, u."id" ASC',
      );
      expect(queries[1].sql).toContain('LIMIT $6 OFFSET $7');
      expect(queries[1].params.slice(-2)).toEqual([20, 20]);

      // 3. Roles fetched ONLY for current page user IDs
      expect(queries[2].sql).toContain('WHERE ur."userId" = ANY($1::int[])');
      expect(queries[2].params).toEqual([[15]]);
    });

    it('short-circuits with 0 SQL queries when unit-head has empty department scope', async () => {
      const query = jest.fn();
      const resolveScope = jest.fn().mockResolvedValue({
        kind: 'departments',
        departmentIds: [],
      });
      const { controller } = makeController({ query, resolveScope });

      const res = await controller.userList(
        { page: '1', limit: '25' },
        adminReq,
      );

      expect(res).toEqual({ data: [], total: 0, page: 1, limit: 25 });
      expect(query).not.toHaveBeenCalled();
    });

    it('supports department=none and department=4&nested=false', async () => {
      const queries: { sql: string; params: unknown[] }[] = [];
      const query = jest
        .fn()
        .mockImplementation((sql: string, params: unknown[] = []) => {
          queries.push({ sql, params });
          return Promise.resolve([{ total: 0 }]);
        });
      const { controller } = makeController({ query });

      await controller.userList({ department: 'none' }, adminReq);
      expect(queries[0].sql).toContain('u."departmentId" IS NULL');

      await controller.userList(
        { department: '4', nested: 'false', status: 'disabled' },
        adminReq,
      );
      expect(queries[1].sql).toContain('u."departmentId" = $2');
      expect(queries[1].sql).toContain('u."statusId" <> $1');
      expect(queries[1].params).toEqual([StatusEnum.active, 4]);
    });

    it('rejects unknown sort fields with HTTP 400 invalid_sort', async () => {
      const { controller } = makeController();
      await expect(
        controller.userList({ sort: 'password; DROP TABLE user' }, adminReq),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('GET /admin/devices', () => {
    it('paginates devices in SQL with INNER JOIN user, search, status, and userId ref', async () => {
      const queries: { sql: string; params: unknown[] }[] = [];
      const ts = new Date('2026-06-02T12:00:00Z');
      const query = jest
        .fn()
        .mockImplementation((sql: string, params: unknown[] = []) => {
          queries.push({ sql, params });
          if (sql.includes('COUNT(*)::int AS total')) {
            return Promise.resolve([{ total: 3 }]);
          }
          return Promise.resolve([
            {
              deviceId: 'dev-1',
              userId: 7,
              ownerEmail: 'alice@example.com',
              name: 'MacBook Pro',
              platform: 'darwin',
              status: 'active',
              registeredAt: ts,
              lastSeenAt: ts,
              revokedAt: null,
              revokedBy: null,
            },
          ]);
        });
      const { controller } = makeController({ query });

      const res = await controller.deviceList({
        q: 'MacBook',
        status: 'active',
        userId: 'user:7',
        page: '1',
        limit: '10',
        sort: 'owner',
      });

      expect(res.total).toBe(3);
      expect(res.data).toEqual([
        {
          deviceId: 'dev-1',
          userId: 'user:7',
          name: 'MacBook Pro',
          platform: 'darwin',
          status: 'active',
          registeredAt: ts.toISOString(),
          lastSeenAt: ts.toISOString(),
          revokedAt: null,
          revokedBy: null,
          owner: 'alice@example.com',
        },
      ]);
      expect(queries).toHaveLength(2);
      expect(queries[1].sql).toContain(
        'INNER JOIN "user" u ON u."id" = d."userId"',
      );
      expect(queries[1].sql).toContain(
        'ORDER BY u."email" ASC NULLS LAST, d."id" ASC',
      );
      expect(queries[1].sql).toContain('LIMIT $4 OFFSET $5');
      expect(queries[1].params).toEqual(['%MacBook%', 'active', 7, 10, 0]);
    });

    it('returns empty page without DB query when userId filter is malformed', async () => {
      const query = jest.fn();
      const { controller } = makeController({ query });
      const res = await controller.deviceList({ userId: 'bad-ref' });
      expect(res).toEqual({ data: [], total: 0, page: 1, limit: 50 });
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe('GET /admin/agents', () => {
    it('paginates agents in SQL and fetches version counts only for current page', async () => {
      const queries: { sql: string; params: unknown[] }[] = [];
      const createdAt = new Date('2026-06-03T08:00:00Z');
      const query = jest
        .fn()
        .mockImplementation((sql: string, params: unknown[] = []) => {
          queries.push({ sql, params });
          if (sql.includes('COUNT(*)::int AS total')) {
            return Promise.resolve([{ total: 15 }]);
          }
          if (sql.includes('FROM "agent" a')) {
            return Promise.resolve([
              {
                id: 'sys-helper',
                title: 'Helper',
                description: 'Desc',
                ownerEmail: null,
                origin: 'platform',
                kind: 'system',
                source: 'platform',
                status: 'active',
                currentVersion: 2,
                createdAt,
              },
            ]);
          }
          if (sql.includes('FROM "agent_version"')) {
            return Promise.resolve([{ agentId: 'sys-helper', n: 4 }]);
          }
          return Promise.resolve([]);
        });
      const { controller } = makeController({ query });

      const res = await controller.agentList({
        search: 'helper',
        status: 'active',
        page: '2',
        limit: '5',
        sort: '-title',
      });

      expect(res).toEqual({
        data: [
          {
            id: 'sys-helper',
            title: 'Helper',
            description: 'Desc',
            owner: 'platform',
            origin: 'platform',
            kind: 'system',
            source: 'platform',
            status: 'active',
            currentVersion: 2,
            versions: 4,
            createdAt,
          },
        ],
        total: 15,
        page: 2,
        limit: 5,
      });
      expect(queries).toHaveLength(3);
      expect(queries[1].sql).toContain('ORDER BY a."title" DESC');
      expect(queries[1].sql).toContain('LIMIT $3 OFFSET $4');
      expect(queries[1].params).toEqual(['%helper%', 'active', 5, 5]);
      expect(queries[2].sql).toContain('WHERE "agentId" = ANY($1::varchar[])');
      expect(queries[2].params).toEqual([['sys-helper']]);
    });
  });

  describe('GET /admin/connections', () => {
    it('paginates connections via SQL CTE and aggregates tool counts via FILTER', async () => {
      const queries: { sql: string; params: unknown[] }[] = [];
      const refreshedAt = new Date('2026-06-04T09:30:00Z');
      const query = jest
        .fn()
        .mockImplementation((sql: string, params: unknown[] = []) => {
          queries.push({ sql, params });
          if (sql.includes('COUNT(*)::int AS total')) {
            return Promise.resolve([{ total: 6 }]);
          }
          return Promise.resolve([
            {
              id: 'erp',
              title: 'ERP',
              url: 'https://erp.local/mcp',
              transport: 'streamable-http',
              kind: 'database',
              engine: 'postgres',
              authMode: 'service_account',
              secretRef: 'secret/erp#token',
              status: 'open',
              tools: 8,
              pendingTools: 2,
              toolsRefreshedAt: refreshedAt,
              lastError: null,
            },
          ]);
        });
      const { controller } = makeController({ query });

      const res = await controller.connectionList({
        search: 'erp',
        status: 'open',
        kind: 'database',
        page: '1',
        limit: '2',
        sort: 'title',
      });

      expect(res).toEqual({
        data: [
          {
            id: 'erp',
            title: 'ERP',
            url: 'https://erp.local/mcp',
            transport: 'streamable-http',
            kind: 'database',
            engine: 'postgres',
            auth: { mode: 'service_account', secretRef: 'secret/erp#token' },
            status: 'open',
            tools: 8,
            pendingTools: 2,
            toolsRefreshedAt: refreshedAt,
            lastError: null,
          },
        ],
        total: 6,
        page: 1,
        limit: 2,
      });
      expect(queries).toHaveLength(2);
      expect(queries[1].sql).toContain('WITH page_conns AS');
      expect(queries[1].sql).toContain('LIMIT $4 OFFSET $5');
      expect(queries[1].sql).toContain('COUNT(*) FILTER (WHERE NOT "missing")');
      expect(queries[1].sql).toContain(
        'COUNT(*) FILTER (WHERE NOT "missing" AND "riskClass" IS NULL)',
      );
      expect(queries[1].params).toEqual(['%erp%', 'open', 'database', 2, 0]);
    });
  });
});

describe('ConsoleController — O(1) batched GET /admin/roles (Stage 2, Task 4.2)', () => {
  it('loads 50 roles with constant O(1) SQL queries (<= 5) instead of 2N+1', async () => {
    const roles: RoleEntity[] = Array.from({ length: 50 }, (_, idx) => {
      const id = idx + 1;
      return {
        id,
        name: `role-${String(id).padStart(2, '0')}`,
        description: `Role ${id}`,
        allowRoots: false,
        allowWrite: id % 2 === 0,
        uploadFileTypes: null,
        maxSteps: 10,
        maxTokens: 1000,
        maxRunSeconds: 60,
        sessionQuotaUnits: '5000',
        weeklyQuotaUnits: null,
      } as unknown as RoleEntity;
    });

    let totalDbOps = 0;
    const roleFind = jest.fn().mockImplementation(() => {
      totalDbOps += 1;
      return Promise.resolve(roles);
    });
    const query = jest.fn().mockImplementation((sql: string) => {
      totalDbOps += 1;
      if (sql.includes('FROM effective_user_role')) {
        return Promise.resolve([
          { roleId: 1, n: 12 },
          { roleId: 50, n: 3 },
        ]);
      }
      if (sql.includes('FROM authz_grant')) {
        return Promise.resolve([
          { roleId: 1, permission: 'agent:run:alpha' },
          { roleId: 1, permission: 'tool:use:search' },
          { roleId: 50, permission: 'agent:run:beta' },
        ]);
      }
      if (sql.includes('FROM role_permission rp')) {
        return Promise.resolve([
          { roleId: 1, description: 'admin:roles:list' },
          { roleId: 50, description: 'admin:users:read' },
        ]);
      }
      return Promise.resolve([]);
    });

    const ds = {
      query,
      getRepository: jest.fn((entity: unknown) => {
        if (entity === RoleEntity) return { find: roleFind };
        return {};
      }),
    } as unknown as DataSource;

    const realAuthz = new AuthzService(ds, {} as PolicyVersionService);
    const singleSpy = jest.spyOn(realAuthz, 'permissionsOfRole');
    const controller = new ConsoleController(
      ds,
      {} as UsersService,
      realAuthz,
      {} as AgentsService,
      {} as ToolsService,
      {} as ProvisioningService,
      {} as DepartmentsAdminService,
      { resolveScope: jest.fn() } as unknown as UserScopeService,
    );

    const res = await controller.roleList({ page: '1', limit: '50' });

    expect(res.total).toBe(50);
    expect(res.data).toHaveLength(50);
    expect(totalDbOps).toBe(4);
    expect(totalDbOps).toBeLessThanOrEqual(5);
    expect(singleSpy).not.toHaveBeenCalled();

    const first = res.data.find((r) => r.id === 1);
    const middle = res.data.find((r) => r.id === 25);
    const last = res.data.find((r) => r.id === 50);
    expect(first).toMatchObject({
      id: 1,
      name: 'role-01',
      users: 12,
      grants: ['agent:run:alpha', 'tool:use:search'],
      console: ['admin:roles:list'],
      limits: { sessionQuotaUnits: 5000, weeklyQuotaUnits: null },
    });
    expect(middle).toMatchObject({
      id: 25,
      users: 0,
      grants: [],
      console: [],
    });
    expect(last).toMatchObject({
      id: 50,
      users: 3,
      grants: ['agent:run:beta'],
      console: ['admin:users:read'],
    });
  });
});
