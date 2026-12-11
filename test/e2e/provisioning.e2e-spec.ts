import { spawn, ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { Connection } from '@temporalio/client';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { User } from '../../src/modules/users/entities/user.entity';
import { ProvisioningService } from '../../src/modules/provisioning/provisioning.service';
import {
  createUser,
  freePort,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { ssoLogin } from '../utils/oauth';
import { startTestIdp, TestIdp } from '../utils/test-idp';

// Group 8: user provisioning via real Temporal and real provisionUserWorkflow from megabrain-core
// (core test worker with stubbed activities). Requires Temporal at CORTEX_TEST_TEMPORAL_ADDRESS (127.0.0.1:7233).
const ADDRESS = process.env.CORTEX_TEST_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
const NAMESPACE = 'cortex-test';
const WORKER = join(
  __dirname,
  '../../../megabrain-core/packages/worker/scripts/provision-test-worker.mjs',
);

type State = {
  spaces: Record<string, { quotaBytes: number | null; count: number }>;
  harnesses: Record<string, number>;
  attempts: Record<string, number>;
  modes?: Record<string, string>;
};

async function ensureNamespace() {
  const c = await Connection.connect({ address: ADDRESS });
  try {
    await c.workflowService.describeNamespace({ namespace: NAMESPACE });
  } catch {
    await c.workflowService.registerNamespace({
      namespace: NAMESPACE,
      workflowExecutionRetentionPeriod: { seconds: 86_400 as never },
    });
    await new Promise((r) => setTimeout(r, 12_000)); // namespace propagates across server caches
  } finally {
    await c.close();
  }
}

describe('группа 8: подготовка пользователя', () => {
  let t: TestApp;
  let idp: TestIdp;
  let worker: ChildProcess;
  let stateFile: string;
  const queue = unique('provision').toLowerCase();
  const state = (): State =>
    existsSync(stateFile)
      ? (JSON.parse(readFileSync(stateFile, 'utf8')) as State)
      : { spaces: {}, harnesses: {}, attempts: {} };
  const setMode = (userRef: string, mode: string | null) => {
    const s = state();
    s.modes = { ...(s.modes ?? {}), ...(mode ? { [userRef]: mode } : {}) };
    if (!mode) delete s.modes[userRef];
    writeFileSync(stateFile, JSON.stringify(s));
  };
  const svc = () => t.app.get(ProvisioningService);
  const until = async (userId: number, states: string[], ms = 30_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const s = await svc().status(userId);
      if (states.includes(s.state) || Date.now() > end) return s;
      await new Promise((r) => setTimeout(r, 300));
    }
  };
  // With OIDC, local login is disabled: token is obtained via the test provider using the user's e-mail.
  const tokenOf = async (email: string) => {
    idp.login({ sub: unique('sub'), email, groups: [] });
    return (await ssoLogin(t)).body.access_token as string;
  };
  const role = (name: string) =>
    t.app.get(DataSource).getRepository(RoleEntity).findOneByOrFail({ name });

  beforeAll(async () => {
    await ensureNamespace();
    stateFile = join(mkdtempSync(join(tmpdir(), 'cortex-prov-')), 'state.json');
    worker = spawn(process.execPath, [WORKER], {
      cwd: join(WORKER, '../..'),
      env: {
        ...process.env,
        TEMPORAL_ADDRESS: ADDRESS,
        TEMPORAL_NAMESPACE: NAMESPACE,
        STATE_FILE: stateFile,
        PROVISION_TASK_QUEUE: queue,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise<void>((resolve, reject) => {
      worker.stdout?.on(
        'data',
        (d: Buffer) => d.toString().includes('ready') && resolve(),
      );
      worker.on('exit', (code) =>
        reject(new Error(`test worker exited ${code}`)),
      );
    });
    idp = await startTestIdp();
    const port = await freePort();
    t = await startApp(
      {
        CORTEX_PUBLIC_URL: `http://127.0.0.1:${port}`,
        CORTEX_OIDC_ISSUER: idp.issuer,
        CORTEX_OIDC_CLIENT_ID: idp.clientId,
        CORTEX_OIDC_CLIENT_SECRET: idp.clientSecret,
        CORTEX_DEFAULT_ROLE: 'employee',
        CORTEX_TEMPORAL_ADDRESS: ADDRESS,
        CORTEX_TEMPORAL_NAMESPACE: NAMESPACE,
        CORTEX_PROVISION_TASK_QUEUE: queue,
      },
      port,
    );
  }, 120_000);
  afterAll(async () => {
    await t?.close();
    await idp?.close();
    worker?.kill('SIGTERM');
  });

  it('8.1 cortex — только клиент Temporal: нет @temporalio/worker и кода workflow', () => {
    const pkg = JSON.parse(
      readFileSync(join(__dirname, '../../package.json'), 'utf8'),
    ) as {
      dependencies: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(all['@temporalio/client']).toBeDefined();
    expect(all['@temporalio/worker']).toBeUndefined();
    expect(all['@temporalio/workflow']).toBeUndefined();
  });

  it('8.2 первый вход: пространство с квотой роли и harness, статус читается', async () => {
    const sub = unique('sub');
    idp.login({ sub, email: `${unique('p')}@acme.local`, groups: [] });
    const r = await ssoLogin(t);
    const user = await t.app
      .get(DataSource)
      .getRepository(User)
      .findOneByOrFail({ ssoSubject: sub });
    const me = await request(t.url)
      .get('/api/v1/me/provisioning')
      .auth(r.body.access_token, { type: 'bearer' });
    expect(me.status).toBe(200);
    expect(['in_progress', 'done']).toContain(me.body.state);
    expect((await until(user.id, ['done', 'error'])).state).toBe('done');
    const s = state();
    const key = `${process.env.CORTEX_TENANT}/user:${user.id}`;
    expect(s.spaces[key]).toEqual({
      quotaBytes: Number((await role('employee')).spaceQuotaBytes),
      count: 1,
    });
    expect(s.harnesses[`harness/${key}`]).toBe(1);
  });

  it('8.3 временная ошибка проходит повтором; постоянная — статус с шагом и повтор администратором', async () => {
    const flaky = await createUser(t, { roles: [await role('employee')] });
    setMode(`user:${flaky.user.id}`, 'space-flaky');
    await svc().start(flaky.user.id);
    expect((await until(flaky.user.id, ['done', 'error'])).state).toBe('done');
    expect(
      state().attempts[`${process.env.CORTEX_TENANT}/user:${flaky.user.id}`],
    ).toBe(3);

    const broken = await createUser(t, { roles: [await role('employee')] });
    setMode(`user:${broken.user.id}`, 'space-broken');
    await svc().start(broken.user.id);
    const failed = await until(broken.user.id, ['done', 'error']);
    expect(failed).toMatchObject({ state: 'error', step: 'createUserSpace' });

    const admin = await createUser(t, { roles: [await role('client-admin')] });
    const token = await tokenOf(admin.email);
    const shown = await request(t.url)
      .get(`/api/v1/users/${broken.user.id}/provisioning`)
      .auth(token, { type: 'bearer' });
    expect(shown.body).toMatchObject({
      state: 'error',
      step: 'createUserSpace',
    });
    setMode(`user:${broken.user.id}`, null);
    const restart = await request(t.url)
      .post(`/api/v1/users/${broken.user.id}/provisioning`)
      .auth(token, { type: 'bearer' });
    expect(restart.status).toBe(202);
    expect((await until(broken.user.id, ['done'])).state).toBe('done');
    const employee = await createUser(t, { roles: [await role('employee')] });
    const denied = await request(t.url)
      .post(`/api/v1/users/${broken.user.id}/provisioning`)
      .auth(await tokenOf(employee.email), {
        type: 'bearer',
      });
    expect(denied.status).toBe(403);
  });

  it('8.4 повторная и одновременная подготовка: одно пространство и один harness', async () => {
    const u = await createUser(t, { roles: [await role('employee')] });
    await Promise.all([svc().start(u.user.id), svc().start(u.user.id)]);
    await until(u.user.id, ['done']);
    await svc().start(u.user.id);
    await new Promise((r) => setTimeout(r, 300));
    expect((await until(u.user.id, ['done'])).state).toBe('done');
    const key = `${process.env.CORTEX_TENANT}/user:${u.user.id}`;
    expect(state().spaces[key].count).toBe(1);
    expect(state().harnesses[`harness/${key}`]).toBe(1);
  });

  it('8.5 квоты: одна роль — её квота, две роли — большая', async () => {
    const ds = t.app.get(DataSource);
    const small = await ds
      .getRepository(RoleEntity)
      .save({ name: unique('q'), description: 'q', spaceQuotaBytes: '1000' });
    const big = await ds.getRepository(RoleEntity).save({
      name: unique('q'),
      description: 'q',
      spaceQuotaBytes: '9000000000000',
    });
    const one = await createUser(t, { roles: [small] });
    const two = await createUser(t, { roles: [small, big] });
    expect((await svc().input(one.user.id)).quotas).toEqual({
      spaceBytes: 1000,
    });
    expect((await svc().input(two.user.id)).quotas).toEqual({
      spaceBytes: 9_000_000_000_000,
    });
  });
});
