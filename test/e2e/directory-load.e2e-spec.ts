import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { createUser, login, startApp, TestApp } from '../utils/app';
import { startFakeAd, FakeAd } from '../utils/fake-ad';
import { startTestVault, TestVault } from '../utils/test-vault';

/**
 * Нагрузочная проверка active-directory-sync (задача 5.2): 1000 департаментов глубиной до 10 и 10 000 сотрудников.
 * Пороги: синхронизация 10 000 пользователей ≤ 60 с, p95 `/me/access` ≤ 20 мс. Запуск перед архивированием:
 * `CORTEX_LOAD=1 npx jest --config test/jest-e2e.config.js test/e2e/directory-load.e2e-spec.ts`.
 */
const run = process.env.CORTEX_LOAD === '1' ? describe : describe.skip;
const DEPARTMENTS = 1000;
const USERS = 10_000;
const MAX_DEPTH = 10;

run('нагрузка: 1000 департаментов, 10 000 сотрудников', () => {
  let t: TestApp;
  let ds: DataSource;
  let ad: FakeAd;
  let vault: TestVault;
  let admin: string;
  const report: Record<string, unknown> = {};

  beforeAll(async () => {
    process.env.CORTEX_DIRECTORY_ALLOW_PLAIN = 'true';
    ad = await startFakeAd();
    vault = await startTestVault();
    t = await startApp({
      CORTEX_VAULT_ADDR: vault.address,
      CORTEX_VAULT_TOKEN: vault.token,
    });
    ds = t.app.get(DataSource);
    const role = await ds
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'client-admin' });
    const u = await createUser(t, { roles: [role] });
    admin = (await login(t, u.email, u.password)).token;
  }, 120_000);
  afterAll(async () => {
    console.log('ОТЧЁТ НАГРУЗКИ', JSON.stringify(report, null, 2));
    await ds.query(`DELETE FROM system_setting WHERE key = 'directory.ad'`);
    await ds.query(
      `UPDATE "user" SET "directorySource" = NULL, "directoryId" = NULL WHERE "directorySource" = 'ad'`,
    );
    delete process.env.CORTEX_DIRECTORY_ALLOW_PLAIN;
    await t.close();
    await ad.close();
    await vault.close();
  });

  /** Детерминированный генератор: каждый узел — потомок случайного предыдущего, глубина ≤ 10. */
  const tree = () => {
    let seed = 42;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const paths: string[][] = [];
    while (paths.length < DEPARTMENTS) {
      const parent =
        paths.length && rnd() < 0.9
          ? paths[Math.floor(rnd() * paths.length)]
          : [];
      if (parent.length >= MAX_DEPTH) continue;
      paths.push([...parent, `Отдел ${paths.length}`]);
    }
    return paths;
  };

  it('синхронизация 10 000 пользователей ≤ 60 с; повтор без изменений', async () => {
    const paths = tree();
    for (const p of paths) ad.addOu(p);
    for (let i = 0; i < USERS; i++)
      ad.addUser(`Load${i}`, paths[i % paths.length]);
    await ad.flush();
    const put = await request(t.url)
      .put('/api/v1/admin/directory')
      .auth(admin, { type: 'bearer' })
      .send({
        url: ad.url,
        bindDn: ad.bindDn,
        password: ad.password,
        baseDn: ad.baseDn,
        enabled: true,
      });
    expect(put.status).toBe(200);

    const started = Date.now();
    const first = await request(t.url)
      .post('/api/v1/admin/directory/sync')
      .auth(admin, { type: 'bearer' })
      .send({ wait: true })
      .timeout(300_000);
    report.firstSyncMs = Date.now() - started;
    report.firstSync = { status: first.body.status, counts: first.body.counts };
    expect(first.body.status).toBe('ok');
    expect(first.body.counts).toMatchObject({
      created: USERS,
      departmentsCreated: DEPARTMENTS,
    });
    expect(report.firstSyncMs).toBeLessThanOrEqual(60_000);

    const again = Date.now();
    const second = await request(t.url)
      .post('/api/v1/admin/directory/sync')
      .auth(admin, { type: 'bearer' })
      .send({ wait: true })
      .timeout(300_000);
    report.repeatSyncMs = Date.now() - again;
    expect(second.body.counts).toMatchObject({
      created: 0,
      updated: 0,
      moved: 0,
      departmentsCreated: 0,
    });
    const depth: { max: number }[] = await ds.query(
      `SELECT max(array_length(ancestors, 1))::int AS max FROM departments WHERE source = 'directory'`,
    );
    report.maxDepth = depth[0].max;
  }, 600_000);

  it('p95 /me/access ≤ 20 мс у сотрудника самого глубокого департамента с ролями на предках', async () => {
    const [deep]: { id: number; ancestors: number[] }[] = await ds.query(
      `SELECT id, ancestors FROM departments WHERE source = 'directory' ORDER BY array_length(ancestors, 1) DESC, id LIMIT 1`,
    );
    // Роли на каждом предке и ещё на 200 других департаментах — права собираются по всему пути.
    const roles = await ds
      .getRepository(RoleEntity)
      .find({
        where: [
          { name: 'employee' },
          { name: 'agent-author' },
          { name: 'unit-head' },
        ],
      });
    const others: { id: number }[] = await ds.query(
      `SELECT id FROM departments WHERE source = 'directory' ORDER BY id LIMIT 200`,
    );
    const targets = [
      ...new Set([...deep.ancestors, ...others.map((o) => o.id)]),
    ];
    for (const [i, d] of targets.entries())
      await ds.query(
        `INSERT INTO department_role ("departmentId", "roleId") VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [d, roles[i % roles.length].id],
      );
    const u = await createUser(t);
    await ds.query(`UPDATE "user" SET "departmentId" = $1 WHERE id = $2`, [
      deep.id,
      u.user.id,
    ]);
    const { token } = await login(t, u.email, u.password);

    const times: number[] = [];
    for (let i = 0; i < 220; i++) {
      const s = process.hrtime.bigint();
      const r = await request(t.url)
        .get('/api/v1/me/access')
        .auth(token, { type: 'bearer' });
      const ms = Number(process.hrtime.bigint() - s) / 1e6;
      expect(r.status).toBe(200);
      if (i >= 20) times.push(ms); // первые 20 — прогрев
    }
    times.sort((a, b) => a - b);
    const p = (q: number) => +times[Math.ceil(q * times.length) - 1].toFixed(2);
    report.meAccess = {
      depth: deep.ancestors.length,
      departmentRoles: targets.length,
      p50: p(0.5),
      p95: p(0.95),
      max: p(1),
    };
    const me = await request(t.url)
      .get('/api/v1/me/access')
      .auth(token, { type: 'bearer' });
    expect(me.body.roles).toEqual(
      expect.arrayContaining(['agent-author', 'unit-head']),
    );
    expect(p(0.95)).toBeLessThanOrEqual(20);
  }, 120_000);
});
