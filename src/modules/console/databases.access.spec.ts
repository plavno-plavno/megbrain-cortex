import { DataSource } from 'typeorm';
import {
  accessMode,
  DatabasesController,
  grantsFor,
} from './databases.controller';
import { AuthzService } from '@modules/authz/authz.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { AuditService } from '@modules/audit/audit.service';
import {
  Connection,
  ConnectionTool,
} from '@modules/connections/connection.entity';
import { RoleEntity } from '@modules/role/entities/role.entity';

const tools = {
  all: ['create_order', 'erp_sql', 'stock'],
  read: ['erp_sql', 'stock'],
};
const g = (...t: string[]) => new Set(t.map((x) => `connection:use:erp:${x}`));

describe('доступ роли к базе целиком', () => {
  it('режим по выданным правам', () => {
    expect(accessMode('erp', tools, new Set())).toBe('none');
    expect(accessMode('erp', tools, g('erp_sql', 'stock'))).toBe('read');
    expect(
      accessMode('erp', tools, g('erp_sql', 'stock', 'create_order')),
    ).toBe('full');
    expect(accessMode('erp', tools, g('stock'))).toBe('custom');
    expect(accessMode('erp', tools, g('create_order'))).toBe('custom');
  });

  it('права другой базы и посторонние права не влияют', () => {
    const other = new Set([
      'connection:use:erp2:erp_sql',
      'agent:run:*',
      ...g('erp_sql', 'stock'),
    ]);
    expect(accessMode('erp', tools, other)).toBe('read');
  });

  it('база только из инструментов чтения: режим «чтение»', () => {
    const ro = { all: ['a', 'b'], read: ['a', 'b'] };
    expect(accessMode('erp', ro, g('a', 'b'))).toBe('read');
  });

  it('права для режима', () => {
    expect(grantsFor('erp', tools, 'none')).toEqual([]);
    expect(grantsFor('erp', tools, 'read')).toEqual([
      'connection:use:erp:erp_sql',
      'connection:use:erp:stock',
    ]);
    expect(grantsFor('erp', tools, 'full')).toHaveLength(3);
  });
});

describe('DatabasesController — O(1) batched GET /admin/databases (Stage 2, Task 4.2)', () => {
  it('loads 50 roles with constant O(1) SQL queries (<= 5) and computes exact accessMode matrix', async () => {
    const roles: RoleEntity[] = Array.from({ length: 50 }, (_, idx) => ({
      id: idx + 1,
      name: `role-${idx + 1}`,
    })) as RoleEntity[];

    const dbConn = {
      id: 'erp',
      title: 'ERP DB',
      engine: 'postgres',
      url: 'https://toolbox.local/erp',
      kind: 'database',
      status: 'open',
      lastError: null,
    } as Connection;

    const dbTools: ConnectionTool[] = [
      {
        connection: dbConn,
        name: 'erp_sql',
        description: 'Read SQL',
        riskClass: 'read',
        missing: false,
      } as ConnectionTool,
      {
        connection: dbConn,
        name: 'stock',
        description: 'Read stock',
        riskClass: 'read',
        missing: false,
      } as ConnectionTool,
      {
        connection: dbConn,
        name: 'create_order',
        description: 'Write order',
        riskClass: 'write',
        missing: false,
      } as ConnectionTool,
    ];

    let totalDbOps = 0;
    const query = jest.fn().mockImplementation((sql: string) => {
      totalDbOps += 1;
      if (sql.includes('FROM authz_grant')) {
        return Promise.resolve([
          // role 1: read
          { roleId: 1, permission: 'connection:use:erp:erp_sql' },
          { roleId: 1, permission: 'connection:use:erp:stock' },
          // role 2: full
          { roleId: 2, permission: 'connection:use:erp:create_order' },
          { roleId: 2, permission: 'connection:use:erp:erp_sql' },
          { roleId: 2, permission: 'connection:use:erp:stock' },
          // role 3: custom
          { roleId: 3, permission: 'connection:use:erp:stock' },
        ]);
      }
      return Promise.resolve([]);
    });

    const ds = {
      query,
      getRepository: jest.fn((entity: unknown) => {
        if (entity === Connection) {
          return {
            find: jest.fn().mockImplementation(() => {
              totalDbOps += 1;
              return Promise.resolve([dbConn]);
            }),
          };
        }
        if (entity === ConnectionTool) {
          return {
            find: jest.fn().mockImplementation(() => {
              totalDbOps += 1;
              return Promise.resolve(dbTools);
            }),
          };
        }
        if (entity === RoleEntity) {
          return {
            find: jest.fn().mockImplementation(() => {
              totalDbOps += 1;
              return Promise.resolve(roles);
            }),
          };
        }
        return {};
      }),
    } as unknown as DataSource;

    const realAuthz = new AuthzService(ds, {} as PolicyVersionService);
    const singleSpy = jest.spyOn(realAuthz, 'permissionsOfRole');
    const controller = new DatabasesController(
      ds,
      realAuthz,
      {} as AuditService,
    );

    const overview = await controller.overview();

    expect(totalDbOps).toBe(4);
    expect(totalDbOps).toBeLessThanOrEqual(5);
    expect(singleSpy).not.toHaveBeenCalled();
    expect(overview.roles).toHaveLength(50);
    expect(overview.databases).toHaveLength(1);
    expect(overview.databases[0].access[1]).toBe('read');
    expect(overview.databases[0].access[2]).toBe('full');
    expect(overview.databases[0].access[3]).toBe('custom');
    expect(overview.databases[0].access[4]).toBe('none');
    expect(overview.databases[0].access[50]).toBe('none');
  });
});
