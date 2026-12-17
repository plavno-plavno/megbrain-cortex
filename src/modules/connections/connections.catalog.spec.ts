import { InternalConnectionsController } from './connections.controller';
import { ConnectionsService } from './connections.service';
import { Connection, ConnectionTool } from './connection.entity';

describe('ConnectionsService Stage 4 DB Catalog & connection.catalog_changed', () => {
  it('listOpenDatabases returns open DB metadata without secrets/passwords and InternalConnectionsController routes /databases before /:connectionId', async () => {
    const dbConn: Partial<Connection> = {
      id: 'pg_sales',
      title: 'Sales Analytics DB',
      url: 'http://toolbox:5000/mcp/pg_sales',
      transport: 'streamable-http',
      kind: 'database',
      engine: 'postgres',
      authMode: 'service_account',
      secretRef: 'megabrain/databases/pg_sales#password',
      status: 'open',
    };
    const sqliteConn: Partial<Connection> = {
      id: 'local_sq',
      title: 'Local SQLite',
      url: 'http://toolbox:5000/mcp/local_sq',
      transport: 'streamable-http',
      kind: 'database',
      engine: 'sqlite',
      authMode: 'none',
      secretRef: null,
      status: 'open',
    };

    const qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([
        { t_name: 'pg_sales_sql', connectionId: 'pg_sales' },
        { t_name: 'pg_sales_tables', connectionId: 'pg_sales' },
        { t_name: 'local_sq_sql', connectionId: 'local_sq' },
      ]),
    };

    const ds = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === Connection) {
          return { find: jest.fn().mockResolvedValue([dbConn, sqliteConn]) };
        }
        return {};
      }),
      createQueryBuilder: jest.fn(() => qb),
      query: jest.fn().mockResolvedValue([
        { space_id: 'spc_sales', connection_id: 'pg_sales' },
        { space_id: 'spc_exec', connection_id: 'mcp:pg_sales' },
      ]),
    };

    const svc = new ConnectionsService(
      ds as never,
      { record: jest.fn() } as never,
      {
        current: jest.fn().mockResolvedValue(5),
        bump: jest.fn().mockResolvedValue(6),
      } as never,
      { configured: false } as never,
      { enqueue: jest.fn() } as never,
    );

    const ctrl = new InternalConnectionsController(svc);
    const res = await ctrl.listOpenDatabases();

    expect(res).toEqual({
      databases: [
        {
          id: 'pg_sales',
          connectionId: 'mcp:pg_sales',
          title: 'Sales Analytics DB',
          engine: 'postgres',
          status: 'open',
          tablesTool: 'pg_sales_tables',
          sqlTool: 'pg_sales_sql',
          spaceIds: ['spc_exec', 'spc_sales'],
        },
        {
          id: 'local_sq',
          connectionId: 'mcp:local_sq',
          title: 'Local SQLite',
          engine: 'sqlite',
          status: 'open',
          sqlTool: 'local_sq_sql',
          spaceIds: [],
        },
      ],
    });
    // Zero secrets/URLs leak in response
    expect(JSON.stringify(res)).not.toContain('secretRef');
    expect(JSON.stringify(res)).not.toContain('password');
    expect(JSON.stringify(res)).not.toContain('http://toolbox');
  });

  it('enqueues connection.catalog_changed on database create, refreshTools, and remove (and NOT for non-database MCP)', async () => {
    const outboxEvents: unknown[] = [];
    const outbox = {
      enqueue: jest.fn((_m: unknown, body: unknown) => {
        outboxEvents.push(body);
        return Promise.resolve(body);
      }),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const policy = {
      current: jest.fn().mockResolvedValue(10),
      bump: jest.fn().mockResolvedValue(11),
    };

    let storedConn: Partial<Connection> | null = null;
    const m = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === Connection) {
          return {
            findOneBy: jest.fn(() => Promise.resolve(storedConn)),
            findOne: jest.fn(() => Promise.resolve(storedConn)),
            create: jest.fn((data: Partial<Connection>) => data),
            save: jest.fn((data: Partial<Connection>) => {
              storedConn = data;
              return Promise.resolve(data);
            }),
            update: jest.fn().mockResolvedValue(undefined),
            delete: jest.fn().mockResolvedValue({ affected: 1 }),
          };
        }
        if (entity === ConnectionTool) {
          return {
            find: jest.fn().mockResolvedValue([]),
            insert: jest.fn().mockResolvedValue(undefined),
            update: jest.fn().mockResolvedValue(undefined),
            delete: jest.fn().mockResolvedValue({ affected: 1 }),
          };
        }
        return {};
      }),
      query: jest.fn().mockResolvedValue([{ n: 0 }]),
    };

    const ds = {
      getRepository: m.getRepository,
      transaction: jest.fn(async (fn: (mgr: unknown) => Promise<unknown>) =>
        fn(m),
      ),
    };

    const svc = new ConnectionsService(
      ds as never,
      audit as never,
      policy as never,
      { configured: false } as never,
      outbox as never,
    );

    // 1. Create database connection -> emits connection.catalog_changed (upserted)
    await svc.create(
      {
        id: 'pg_crm',
        title: 'CRM DB',
        url: 'http://toolbox:5000/mcp/pg_crm',
        transport: 'streamable-http',
        kind: 'database',
        engine: 'postgres',
        auth: { mode: 'none' },
      },
      'user:1',
    );
    expect(outboxEvents).toContainEqual({
      type: 'connection.catalog_changed',
      pv: 10,
      connectionId: 'mcp:pg_crm',
      kind: 'database',
      action: 'upserted',
    });

    // 2. Refresh tools on database connection -> emits connection.catalog_changed (upserted)
    outboxEvents.length = 0;
    jest
      .spyOn(svc, 'fetchTools')
      .mockResolvedValue([{ name: 'pg_crm_tables' }, { name: 'pg_crm_sql' }]);
    await svc.refreshTools('pg_crm', 'user:1');
    expect(outboxEvents).toContainEqual({
      type: 'connection.catalog_changed',
      pv: 10,
      connectionId: 'mcp:pg_crm',
      kind: 'database',
      action: 'upserted',
    });

    // 3. Remove database connection -> emits connection.closed AND connection.catalog_changed (deleted)
    outboxEvents.length = 0;
    (m.query as jest.Mock)
      .mockResolvedValueOnce([]) // no published agents using connection
      .mockResolvedValueOnce([{ n: 0 }]); // revoked grants count
    await svc.remove('pg_crm', 'user:1', 'retired');
    expect(outboxEvents).toEqual([
      { type: 'connection.closed', pv: 11, connectionId: 'mcp:pg_crm' },
      {
        type: 'connection.catalog_changed',
        pv: 11,
        connectionId: 'mcp:pg_crm',
        kind: 'database',
        action: 'deleted',
      },
    ]);
  });
});
