import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { GoogleApproval1798400000000 } from '../../database/migrations/1798400000000-GoogleApproval';
import {
  approvedGoogleIdentity,
  GOOGLE_ISSUER,
  GoogleRequestsController,
} from './google-approval';
import { UserProvisioning } from './user-provisioning';

const id = {
  sub: '10001',
  iss: GOOGLE_ISSUER,
  email_verified: true,
  email: 'User@example.com',
};
const cfg = {
  getOrThrow: () => ({
    oidc: { issuer: GOOGLE_ISSUER },
    publicUrl: 'https://example.com',
    groupRoles: {},
  }),
};
test('unverified identity is denied before recording a request', async () => {
  const query = jest.fn();
  await expect(
    approvedGoogleIdentity({ query } as never, {
      ...id,
      email_verified: false,
    }),
  ).rejects.toMatchObject({ pending: false });
  expect(query).not.toHaveBeenCalled();
});
test('Google cannot inherit a local administrator account by email', async () => {
  const m = {
    query: jest.fn(),
    findOne: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
      email: id.email,
      provider: 'email',
      ssoSubject: null,
    }),
  };
  const db = {
    query: jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { state: 'approved', email: id.email.toLowerCase() },
      ]),
    transaction: (cb: (manager: typeof m) => Promise<unknown>) => cb(m),
  };
  const p = new UserProvisioning(
    db as never,
    {} as never,
    {} as never,
    cfg as never,
    {} as never,
    {} as never,
  );
  await expect(p.fromIdentity(id)).rejects.toMatchObject({ pending: false });
});
const url = process.env.MB_APPROVAL_TEST_DB;
(url ? describe : describe.skip)('Google review in PostgreSQL', () => {
  const schema = 'approve_' + randomUUID().replaceAll('-', '');
  const db = new DataSource({
    type: 'postgres',
    url,
    extra: { options: '-c search_path=' + schema },
  });
  const record = jest.fn();
  const notifyApproval = jest.fn().mockResolvedValue('queued');
  const controller = new GoogleRequestsController(
    db,
    cfg as never,
    { record } as never,
    { notifyApproval } as never,
  );
  const operator = { user: { id: 1 } };
  beforeAll(async () => {
    await db.initialize();
    await db.query('CREATE SCHEMA ' + schema);
    const runner = db.createQueryRunner();
    try {
      await new GoogleApproval1798400000000().up(runner);
    } finally {
      await runner.release();
    }
  });
  afterAll(async () => {
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.destroy();
  });
  test('concurrent login creates one request and concurrent decisions cannot overwrite it', async () => {
    await Promise.all(
      [1, 2].map(() =>
        expect(approvedGoogleIdentity(db, id)).rejects.toMatchObject({
          pending: true,
        }),
      ),
    );
    const { items } = await controller.list();
    expect(items).toHaveLength(1);
    await expect(
      controller.decide(operator, items[0].id, 'approved'),
    ).resolves.toEqual({ state: 'approved', notification: 'queued' });
    await expect(
      controller.decide(operator, items[0].id, 'approved'),
    ).rejects.toThrow();
    expect(notifyApproval).toHaveBeenCalledTimes(1);
    expect(notifyApproval).toHaveBeenCalledWith(
      'user@example.com',
      'https://example.com',
    );
    await expect(
      controller.decide(operator, items[0].id, 'rejected'),
    ).rejects.toThrow();
    expect((await approvedGoogleIdentity(db, id)).sub).toBe('google:10001');
    await expect(
      approvedGoogleIdentity(db, { ...id, email: 'other@example.com' }),
    ).rejects.toMatchObject({ pending: false });
    expect(record).toHaveBeenCalledTimes(1);
  });
  test('rejection persists across sign-ins', async () => {
    const second = { ...id, sub: '20002' };
    await expect(approvedGoogleIdentity(db, second)).rejects.toMatchObject({
      pending: true,
    });
    const { items } = await controller.list();
    await controller.decide(operator, items[0].id, 'rejected');
    await expect(approvedGoogleIdentity(db, second)).rejects.toMatchObject({
      pending: false,
    });
    expect((await controller.list()).items).toHaveLength(0);
  });

  const policy = { domain: 'example.com', audit: { record } as never };
  test('exact verified Workspace domain auto approves once, without reviving a rejection', async () => {
    const identity = { ...id, sub: '30001', hd: 'EXAMPLE.com' };
    const rows = await Promise.all(
      [1, 2].map(() => approvedGoogleIdentity(db, identity, policy)),
    );
    expect(rows.every((x) => x.automatic === true)).toBe(true);
    expect(
      record.mock.calls.filter(
        (x) => x[1].action === 'google_access.auto_approved',
      ),
    ).toHaveLength(1);
    await expect(
      approvedGoogleIdentity(db, { ...identity, hd: null }, policy),
    ).rejects.toMatchObject({ pending: false });
    await expect(
      approvedGoogleIdentity(db, { ...identity, sub: '20002' }, policy),
    ).rejects.toMatchObject({ pending: false });
    expect(notifyApproval).toHaveBeenCalledTimes(1);
    expect((await controller.list()).items).toHaveLength(0);
  });
  test('missing or mismatched Workspace domain and email suffix stay pending', async () => {
    for (const [index, claims] of [
      {},
      { hd: 'other.com' },
      { hd: 'example.com', email: 'user@sub.example.com' },
      { hd: 'example.com', email: 'user@notexample.com' },
    ].entries()) {
      await expect(
        approvedGoogleIdentity(
          db,
          { ...id, ...claims, sub: 'other' + index },
          policy,
        ),
      ).rejects.toMatchObject({ pending: true });
    }
    expect((await controller.list()).items).toHaveLength(4);
  });
  test('manual approval remains committed if sending is unconfirmed', async () => {
    notifyApproval.mockResolvedValueOnce('unconfirmed');
    const [entry] = (await controller.list()).items;
    await expect(
      controller.decide(operator, entry.id, 'approved'),
    ).resolves.toEqual({ state: 'approved', notification: 'unconfirmed' });
    await expect(
      controller.decide(operator, entry.id, 'approved'),
    ).rejects.toThrow();
  });
});
