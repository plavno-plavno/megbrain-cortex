import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Connection, WorkflowNotFoundError } from '@temporalio/client';
import { buildRunningWorkflowQuery, TemporalService } from './temporal.service';

function makeService(
  temporal: { address: string; namespace: string; taskQueue: string } | null,
) {
  const cfg = {
    getOrThrow: jest.fn(() => ({ temporal })),
  } as unknown as ConfigService<never>;
  return new TemporalService(cfg);
}

describe('TemporalService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('disabled when cortex.temporal is null: getClient throws ServiceUnavailableException and listRunningWorkflows returns []', async () => {
    const svc = makeService(null);
    expect(svc.enabled).toBe(false);
    await expect(svc.getClient()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(svc.listRunningWorkflows({ tenant: 'acme' })).resolves.toEqual(
      [],
    );
  });

  it('builds escaped visibility query with owner, agent and space search attributes', () => {
    expect(
      buildRunningWorkflowQuery({
        tenant: 'acme',
        userRef: "user:42'quote",
        agentId: 'sales-report',
        spaceId: 'team:ops',
      }),
    ).toBe(
      `ExecutionStatus = 'Running' AND tenant = 'acme' AND owner = 'user:42\\'quote' AND agent = 'sales-report' AND space = 'team:ops'`,
    );
  });

  it('lazily connects once and closes connection onModuleDestroy', async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    const connectSpy = jest
      .spyOn(Connection, 'connect')
      .mockResolvedValue({ close } as never);
    const svc = makeService({
      address: '127.0.0.1:7233',
      namespace: 'acme',
      taskQueue: 'harness',
    });

    const [c1, c2] = await Promise.all([svc.getClient(), svc.getClient()]);
    expect(c1).toBe(c2);
    expect(connectSpy).toHaveBeenCalledTimes(1);

    await svc.onModuleDestroy();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('does not cache failed connections so subsequent calls retry', async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    const connectSpy = jest
      .spyOn(Connection, 'connect')
      .mockRejectedValueOnce(new Error('dial error'))
      .mockResolvedValueOnce({ close } as never);
    const svc = makeService({
      address: '127.0.0.1:7233',
      namespace: 'acme',
      taskQueue: 'harness',
    });

    await expect(svc.getClient()).rejects.toThrow('dial error');
    await expect(svc.getClient()).resolves.toBeDefined();
    expect(connectSpy).toHaveBeenCalledTimes(2);
    await svc.onModuleDestroy();
  });

  it('lists running workflows from client.workflow.list', async () => {
    const svc = makeService({
      address: '127.0.0.1:7233',
      namespace: 'acme',
      taskQueue: 'harness',
    });
    const listMock = jest.fn(async function* () {
      await Promise.resolve();
      yield {
        workflowId: 'wf-1',
        runId: 'run-1',
        status: { name: 'RUNNING' },
        startTime: new Date('2026-12-01T00:00:00Z'),
      };
      yield {
        workflowId: 'wf-2',
        runId: 'run-2',
        status: { name: 'RUNNING' },
        startTime: new Date('2026-12-01T01:00:00Z'),
      };
    });
    jest.spyOn(svc, 'getClient').mockResolvedValue({
      workflow: { list: listMock },
    } as never);

    const rows = await svc.listRunningWorkflows({
      tenant: 'acme',
      userRef: 'user:7',
      limit: 1,
    });
    expect(listMock).toHaveBeenCalledWith({
      query: `ExecutionStatus = 'Running' AND tenant = 'acme' AND owner = 'user:7'`,
    });
    expect(rows).toEqual([
      {
        workflowId: 'wf-1',
        runId: 'run-1',
        status: 'RUNNING',
        startTime: new Date('2026-12-01T00:00:00Z'),
      },
    ]);
  });

  it('cancelRunWorkflow sends cancel signal with reason and handles closed or fallback workflows', async () => {
    const svc = makeService({
      address: '127.0.0.1:7233',
      namespace: 'acme',
      taskQueue: 'harness',
    });
    const signal = jest.fn().mockResolvedValue(undefined);
    const cancel = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(svc, 'getClient').mockResolvedValue({
      workflow: {
        getHandle: jest.fn(() => ({ signal, cancel })),
      },
    } as never);

    await expect(
      svc.cancelRunWorkflow('wf-run', 'runaway loop'),
    ).resolves.toEqual({
      signalled: true,
      alreadyClosed: false,
      fallbackCancelled: false,
    });
    expect(signal).toHaveBeenCalledWith('cancel', { reason: 'runaway loop' });

    signal.mockRejectedValueOnce(
      new WorkflowNotFoundError('gone', 'wf-done', undefined),
    );
    await expect(svc.cancelRunWorkflow('wf-done', 'cleanup')).resolves.toEqual({
      signalled: false,
      alreadyClosed: true,
      fallbackCancelled: false,
    });

    signal.mockRejectedValueOnce(new Error('unknown signal'));
    await expect(svc.cancelRunWorkflow('wf-legacy', 'stop')).resolves.toEqual({
      signalled: false,
      alreadyClosed: false,
      fallbackCancelled: true,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
