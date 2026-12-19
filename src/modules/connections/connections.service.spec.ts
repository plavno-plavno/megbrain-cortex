import type { DataSource, EntityManager } from 'typeorm';
import { ConnectionsService } from './connections.service';

describe('ConnectionsService.check', () => {
  it('returns [] immediately with zero DB repository calls when refs is empty', async () => {
    const getRepository = jest.fn();
    const manager = { getRepository } as unknown as EntityManager;
    const ds = { manager } as unknown as DataSource;
    const svc = new ConnectionsService(
      ds,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(await svc.check([], manager)).toEqual([]);
    expect(await svc.availableTo(['connection:use:*'], [], manager)).toEqual(
      [],
    );
    expect(getRepository).not.toHaveBeenCalled();
  });

  it('evaluates non-empty refs against ConnectionTool rows', async () => {
    const find = jest.fn().mockResolvedValue([
      {
        name: 'stock.get',
        missing: false,
        riskClass: 'read',
        connection: { id: 'erp', status: 'open' },
      },
      {
        name: 'closed.op',
        missing: false,
        riskClass: 'read',
        connection: { id: 'legacy', status: 'closed' },
      },
    ]);
    const manager = {
      getRepository: jest.fn(() => ({ find })),
    } as unknown as EntityManager;
    const ds = { manager } as unknown as DataSource;
    const svc = new ConnectionsService(
      ds,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const res = await svc.check(
      ['mcp:erp/stock.get', 'mcp:legacy/closed.op', 'mcp:erp/unknown'],
      manager,
    );
    expect(find).toHaveBeenCalledTimes(1);
    expect(res).toEqual([
      { ref: 'mcp:erp/stock.get', status: 'ok', riskClass: 'read' },
      { ref: 'mcp:legacy/closed.op', status: 'closed' },
      { ref: 'mcp:erp/unknown', status: 'unknown' },
    ]);
  });
});
