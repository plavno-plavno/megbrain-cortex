import { SharedStorageService } from './shared-storage.service';
import { WorkspaceActions } from './workspace-actions.service';

const config = {
  getOrThrow: () => ({
    tenant: 'acme',
    space: { url: 'http://space/', token: 'service' },
  }),
};

function fixture() {
  const row = { id: 'spc_1', quotaBytes: '5368709120' };
  const repo = {
    find: jest.fn().mockResolvedValue([row]),
    findOne: jest.fn().mockResolvedValue(row),
  };
  const storage = new SharedStorageService(
    { getRepository: () => repo } as never,
    config as never,
  );
  const post = jest
    .spyOn(global, 'fetch')
    .mockImplementation(() =>
      Promise.resolve(Response.json({ created: false })),
    );
  return { storage, row, repo, post };
}

describe('Shared storage', () => {
  afterEach(() => jest.restoreAllMocks());

  it('registers active spaces with their quota and refreshes a changed quota', async () => {
    const { storage, row, repo, post } = fixture();
    await storage.reconcile();
    expect(repo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenant: 'acme', status: 'active', id: row.id },
      }),
    );
    expect(post).toHaveBeenCalledWith(
      'http://space/v1/spaces',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        headers: expect.objectContaining({ authorization: 'Bearer service' }),
        body: JSON.stringify({
          tenant: 'acme',
          spaceId: 'shared:spc_1',
          kind: 'shared',
          quotaBytes: 5368709120,
        }),
      }),
    );
    await storage.reconcile();
    expect(post).toHaveBeenCalledTimes(1);
    row.quotaBytes = '10000000';
    await storage.reconcile();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][1]?.body).toContain('"quotaBytes":10000000');
  });

  it('retries unavailable storage and malformed receipts until registration is confirmed', async () => {
    const { storage, row, post } = fixture();
    post
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ created: true }));
    await storage.ensure(row.id);
    await storage.reconcile();
    await storage.reconcile();
    await storage.reconcile();
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('skips a space archived after the scan', async () => {
    const { storage, repo, post } = fixture();
    repo.findOne.mockResolvedValue(null);
    await storage.reconcile();
    expect(post).not.toHaveBeenCalled();
  });

  it('provisions a workspace action only after its transaction commits', async () => {
    const transaction = jest
      .fn()
      .mockRejectedValueOnce(new Error('rollback'))
      .mockResolvedValueOnce({ spaceId: 'spc_1', replayed: false });
    const ensure = jest.fn();
    const actions = new WorkspaceActions(
      { transaction } as never,
      {} as never,
      {} as never,
      {} as never,
      config as never,
      { ensure } as never,
    );
    const request = {
      phase: 'apply',
      runId: 'harness/acme/user:1',
      actor: 'user:1',
      command: { op: 'create_space', title: 'Test', members: [] },
      key: 'create',
      stamp: 'a'.repeat(64),
    };
    await expect(actions.run(request)).rejects.toThrow('rollback');
    expect(ensure).not.toHaveBeenCalled();
    await actions.run(request);
    expect(ensure).toHaveBeenCalledWith('spc_1');
  });
});
