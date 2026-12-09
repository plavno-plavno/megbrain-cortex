import request from 'supertest';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { StatusEnum } from '../../src/modules/statuses/statuses.enum';
import { DirectorySyncService } from '../../src/modules/directory/directory-sync.service';
import { createUser, login, startApp, TestApp } from '../utils/app';
import { startFakeAd, FakeAd } from '../utils/fake-ad';
import { startTestVault, TestVault } from '../utils/test-vault';
import { localFormLogin } from '../utils/oauth';

const bearer = { type: 'bearer' } as const;

/** directory-sync (active-directory-sync, задачи 2.1–2.6): подключение, синхронизация, отключение, вход паролем AD. */
describe('синхронизация с Active Directory', () => {
  let t: TestApp;
  let ds: DataSource;
  let ad: FakeAd;
  let vault: TestVault;
  let admin: string;
  let redis: Redis;

  beforeAll(async () => {
    process.env.CORTEX_DIRECTORY_ALLOW_PLAIN = 'true';
    ad = await startFakeAd();
    vault = await startTestVault();
    t = await startApp({
      CORTEX_VAULT_ADDR: vault.address,
      CORTEX_VAULT_TOKEN: vault.token,
    });
    ds = t.app.get(DataSource);
    redis = process.env.REDIS_HOST
      ? new Redis(process.env.REDIS_HOST)
      : new Redis();
    await redis.del('directory:sync');
    const keys = await redis.keys('login-fail:*');
    if (keys.length) await redis.del(...keys);
    const role = await ds
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'client-admin' });
    const u = await createUser(t, { roles: [role] });
    admin = (await login(t, u.email, u.password)).token;
  });
  afterAll(async () => {
    // Другие наборы делят базу: пользователи каталога и настройки отсюда не должны попасть в их синхронизацию.
    await ds.query(
      `UPDATE "user" SET "directorySource" = NULL, "directoryId" = NULL WHERE "directorySource" = 'ad'`,
    );
    await ds.query(`DELETE FROM system_setting WHERE key = 'directory.ad'`);
    delete process.env.CORTEX_DIRECTORY_ALLOW_PLAIN;
    redis.disconnect();
    await t.close();
    await ad.close();
    await vault.close();
  });

  const api = (method: 'get' | 'post' | 'put', path: string, token = admin) =>
    request(t.url)[method](`/api/v1${path}`).auth(token, bearer);
  const configure = (patch: Record<string, unknown> = {}) =>
    api('put', '/admin/directory').send({
      url: ad.url,
      bindDn: ad.bindDn,
      password: ad.password,
      baseDn: ad.baseDn,
      enabled: true,
      departmentSource: 'ou',
      loginEnabled: true,
      ...patch,
    });
  const sync = async (body: Record<string, unknown> = {}) => {
    const r = await api('post', '/admin/directory/sync').send({
      wait: true,
      ...body,
    });
    expect(r.status).toBe(202);
    return r.body as {
      id: number;
      status: string;
      reason: string | null;
      counts: Record<string, number>;
      errors: { code: string; dn: string }[];
    };
  };
  const userByEmail = async (email: string) =>
    (
      (await ds.query(
        `SELECT u.id, u."directorySource", u."directoryId", u."statusId", u."disabledByDirectory", u."firstName", u."lastName", d.name AS department, d.id AS "departmentId"
           FROM "user" u LEFT JOIN departments d ON d.id = u."departmentId" WHERE lower(u.email) = $1`,
        [email],
      )) as {
        id: number;
        directorySource: string | null;
        directoryId: string | null;
        statusId: number;
        disabledByDirectory: boolean;
        firstName: string;
        lastName: string;
        department: string | null;
        departmentId: number | null;
      }[]
    )[0];
  const dept = async (name: string, parentName: string | null) =>
    (
      (await ds.query(
        `SELECT d.id, d.source, d."archivedAt" FROM departments d LEFT JOIN departments p ON p.id = d."parentId"
          WHERE d.name = $1 AND d.source = 'directory' AND (p.name IS NOT DISTINCT FROM $2)`,
        [name, parentName],
      )) as { id: number; source: string; archivedAt: Date | null }[]
    )[0];

  describe('Подключение к каталогу', () => {
    it('Незащищённое соединение', async () => {
      delete process.env.CORTEX_DIRECTORY_ALLOW_PLAIN;
      const r = await configure();
      process.env.CORTEX_DIRECTORY_ALLOW_PLAIN = 'true';
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('directory_insecure');
      const ldaps = await api('put', '/admin/directory').send({
        url: 'ldaps://dc.corp.local',
      });
      expect(ldaps.status).toBe(200);
    });

    it('Сохранение подключения: пароль только в vault, hasPassword, журнал без пароля', async () => {
      const r = await configure({ enabled: false });
      expect(r.status).toBe(200);
      expect(r.body.hasPassword).toBe(true);
      expect(JSON.stringify(r.body)).not.toContain(ad.password);
      expect(vault.data.get('megabrain/directory/ad')).toEqual({
        password: ad.password,
      });
      const got = await api('get', '/admin/directory');
      expect(got.body).toMatchObject({
        url: ad.url,
        baseDn: ad.baseDn,
        hasPassword: true,
      });
      expect(JSON.stringify(got.body)).not.toContain(ad.password);
      const audit: { details: unknown }[] = await ds.query(
        `SELECT details FROM audit_record WHERE action = 'directory.settings_changed' ORDER BY id DESC LIMIT 1`,
      );
      expect(audit[0].details).toMatchObject({ passwordChanged: true });
      expect(JSON.stringify(audit)).not.toContain(ad.password);
    });

    it('Проверка подключения: числа и примеры без изменений в базе', async () => {
      ad.addUser('Ivanov', ['Москва', 'Продажи']);
      ad.addUser('Sidorov', ['Москва', 'ИТ']);
      ad.addUser('Kuznetsov', ['Казань', 'Продажи']);
      ad.addUser('Smirnova', ['Бухгалтерия']);
      ad.addUser('Admin', null);
      await ad.flush();
      const before = await ds.query('SELECT COUNT(*)::int AS n FROM "user"');
      const r = await api('post', '/admin/directory/test');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        users: 5,
        departments: 6,
        withoutDepartment: 1,
      });
      expect(r.body.samples.length).toBeLessThanOrEqual(10);
      expect(r.body.samples).toContainEqual({
        name: 'Имя Ivanov',
        email: 'ivanov@corp.local',
        department: 'Продажи',
      });
      expect(await ds.query('SELECT COUNT(*)::int AS n FROM "user"')).toEqual(
        before,
      );
    });

    it('Неверный пароль учётной записи: directory_bind_failed без пароля в тексте', async () => {
      const put = await api('put', '/admin/directory').send({
        password: 'wrong-secret-xyz',
      });
      expect(put.body).toMatchObject({ hasPassword: true });
      const r = await api('post', '/admin/directory/test');
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('directory_bind_failed');
      expect(JSON.stringify(r.body)).not.toContain('wrong-secret-xyz');
      await configure();
      const run = await sync();
      expect(run.status === 'failed').toBe(false);
    });
  });

  describe('Синхронизация пользователей и департаментов', () => {
    it('Дерево из подразделений; Новый сотрудник', async () => {
      const ivanov = await userByEmail('ivanov@corp.local');
      expect(ivanov).toMatchObject({
        directorySource: 'ad',
        statusId: StatusEnum.active,
        department: 'Продажи',
      });
      const msk = await dept('Москва', null);
      const sales = await dept('Продажи', 'Москва');
      expect(msk).toBeDefined();
      expect(sales.id).toBe(ivanov.departmentId);
      expect(await dept('Продажи', 'Казань')).toBeDefined();
      const roles: { name: string }[] = await ds.query(
        `SELECT r.name FROM user_role ur JOIN role r ON r.id = ur."roleId" WHERE ur."userId" = $1`,
        [ivanov.id],
      );
      expect(roles.map((r) => r.name)).toEqual(['employee']);
      const audit = await ds.query(
        `SELECT actor FROM audit_record WHERE action = 'user.created_from_directory' AND "subjectId" = $1`,
        [`user:${ivanov.id}`],
      );
      expect(audit).toEqual([{ actor: 'directory:ad' }]);
      expect((await userByEmail('admin@corp.local')).department).toBeNull();
    });

    it('Вход по e-mail и паролю для сотрудника из AD без локального пароля — отказ 422, не 500', async () => {
      const r = await request(t.url)
        .post('/api/v1/auth/email/login')
        .send({ email: 'ivanov@corp.local', password: 'anything-1' });
      expect(r.status).toBe(422);
    });

    it('Отчёт после запуска; повторный запуск без изменений — ноль изменений', async () => {
      const run = await sync();
      expect(run.status).toBe('ok');
      expect(run.counts).toMatchObject({
        found: 5,
        created: 0,
        updated: 0,
        moved: 0,
        disabled: 0,
        departmentsCreated: 0,
      });
      const got = await api('get', `/admin/directory/runs/${run.id}`);
      expect(got.body.status).toBe('ok');
      const list = await api('get', '/admin/directory/runs');
      expect(list.body.data[0].id).toBe(run.id);
      const audit = await ds.query(
        `SELECT details FROM audit_record WHERE action = 'directory.sync' AND "subjectId" = $1`,
        [String(run.id)],
      );
      expect(audit[0].details).toMatchObject({
        status: 'ok',
        counts: { found: 5 },
      });
    });

    it('Переименование и перенос: тот же пользователь, новый департамент', async () => {
      const before = await userByEmail('ivanov@corp.local');
      const entry = [...ad.entries.values()].find(
        (e) => e.attrs.cn === 'Ivanov',
      )!;
      entry.attrs.sn = 'Иванов-Петров';
      ad.move(entry.dn, ['Москва', 'ИТ']);
      await ad.flush();
      const run = await sync();
      expect(run.counts).toMatchObject({ updated: 1, moved: 1, created: 0 });
      const after = await userByEmail('ivanov@corp.local');
      expect(after).toMatchObject({
        id: before.id,
        lastName: 'Иванов-Петров',
        department: 'ИТ',
      });
    });

    it('Привязка существующего пользователя: роли сохраняются', async () => {
      const role = await ds
        .getRepository(RoleEntity)
        .findOneByOrFail({ name: 'agent-author' });
      const manual = await createUser(t, {
        email: 'petrova@corp.local',
        roles: [role],
      });
      ad.addUser('Petrova', ['Бухгалтерия']);
      await ad.flush();
      const run = await sync();
      expect(run.counts.linked).toBe(1);
      const u = await userByEmail('petrova@corp.local');
      expect(u).toMatchObject({
        id: manual.user.id,
        directorySource: 'ad',
        department: 'Бухгалтерия',
      });
      const roles: { name: string }[] = await ds.query(
        `SELECT r.name FROM user_role ur JOIN role r ON r.id = ur."roleId" WHERE ur."userId" = $1`,
        [u.id],
      );
      expect(roles.map((r) => r.name)).toEqual(['agent-author']);
      expect(
        await ds.query(
          `SELECT 1 FROM audit_record WHERE action = 'user.linked_to_directory' AND "subjectId" = $1`,
          [`user:${u.id}`],
        ),
      ).toHaveLength(1);
    });

    it('Учётная запись без e-mail — ошибка в отчёте, остальные обрабатываются', async () => {
      ad.addUser('Nomail', null, { mail: null, upn: null });
      await ad.flush();
      const run = await sync();
      expect(run.status).toBe('partial');
      expect(run.errors).toContainEqual(
        expect.objectContaining({ code: 'no_email' }),
      );
      ad.remove(
        [...ad.entries.values()].find((e) => e.attrs.cn === 'Nomail')!.dn,
      );
      await ad.flush();
    });

    it('Подразделение удалено в AD: департамент архивирован, роли сохранены; переименовать нельзя', async () => {
      const kzn = await dept('Продажи', 'Казань');
      const role = await ds
        .getRepository(RoleEntity)
        .findOneByOrFail({ name: 'employee' });
      await api('put', `/admin/departments/${kzn.id}/roles`).send({
        roleIds: [role.id],
      });
      const rename = await request(t.url)
        .patch(`/api/v1/admin/departments/${kzn.id}`)
        .auth(admin, bearer)
        .send({ name: 'x' });
      expect(rename.body.code).toBe('department_managed_by_directory');
      const entry = [...ad.entries.values()].find(
        (e) => e.attrs.cn === 'Kuznetsov',
      )!;
      ad.move(entry.dn, ['Москва', 'Продажи']);
      ad.remove(`OU=Продажи,OU=Казань,${ad.baseDn}`);
      ad.remove(`OU=Казань,${ad.baseDn}`);
      await ad.flush();
      const run = await sync();
      expect(run.counts.departmentsArchived).toBe(2);
      expect((await userByEmail('kuznetsov@corp.local')).department).toBe(
        'Продажи',
      );
      const archived = await ds.query(
        `SELECT "archivedAt" IS NOT NULL AS a FROM departments WHERE id = $1`,
        [kzn.id],
      );
      expect(archived).toEqual([{ a: true }]);
      expect(
        await ds.query(
          `SELECT 1 FROM department_role WHERE "departmentId" = $1`,
          [kzn.id],
        ),
      ).toHaveLength(1);
      const tree = await api('get', '/admin/departments/tree');
      expect(tree.body.data.map((d: { id: number }) => d.id)).not.toContain(
        kzn.id,
      );
    });

    it('Плоский список из атрибута; Пустой атрибут', async () => {
      const smirnova = [...ad.entries.values()].find(
        (e) => e.attrs.cn === 'Smirnova',
      )!;
      smirnova.attrs.department = 'Финансы';
      await ad.flush();
      await configure({ departmentSource: 'attribute' });
      const run = await sync();
      expect(run.counts.withoutDepartment).toBeGreaterThan(0);
      expect((await userByEmail('smirnova@corp.local')).department).toBe(
        'Финансы',
      );
      expect(await dept('Финансы', null)).toBeDefined();
      expect((await userByEmail('sidorov@corp.local')).department).toBeNull();
      await configure({ departmentSource: 'ou' });
      const back = await sync();
      expect(['ok', 'partial']).toContain(back.status);
      expect((await userByEmail('smirnova@corp.local')).department).toBe(
        'Бухгалтерия',
      );
    });
  });

  describe('Отключение и включение по каталогу', () => {
    it('Сотрудник уволен: отключён, сессии отозваны, журнал с актором directory:ad', async () => {
      const u = await userByEmail('sidorov@corp.local');
      await ds.query(`INSERT INTO session ("userId") VALUES ($1)`, [u.id]);
      const entry = [...ad.entries.values()].find(
        (e) => e.attrs.cn === 'Sidorov',
      )!;
      entry.attrs.userAccountControl = '514';
      await ad.flush();
      const run = await sync();
      expect(run.counts.disabled).toBe(1);
      const after = await userByEmail('sidorov@corp.local');
      expect(after).toMatchObject({
        statusId: StatusEnum.inactive,
        disabledByDirectory: true,
      });
      expect(
        await ds.query(
          `SELECT 1 FROM session WHERE "userId" = $1 AND "deletedAt" IS NULL`,
          [u.id],
        ),
      ).toHaveLength(0);
      expect(
        await ds.query(
          `SELECT actor FROM audit_record WHERE action = 'user.disable' AND "subjectId" = $1`,
          [`user:${u.id}`],
        ),
      ).toEqual([{ actor: 'directory:ad' }]);
    });

    it('Возвращён в AD: включён', async () => {
      const entry = [...ad.entries.values()].find(
        (e) => e.attrs.cn === 'Sidorov',
      )!;
      entry.attrs.userAccountControl = '512';
      await ad.flush();
      const run = await sync();
      expect(run.counts.enabled).toBe(1);
      expect(await userByEmail('sidorov@corp.local')).toMatchObject({
        statusId: StatusEnum.active,
        disabledByDirectory: false,
      });
    });

    it('Отключён администратором cortex: синхронизация не включает', async () => {
      const u = await userByEmail('admin@corp.local');
      const r = await request(t.url)
        .post(`/api/v1/users/${u.id}/disable`)
        .auth(admin, bearer)
        .send({ reason: 'test' });
      expect([200, 201]).toContain(r.status);
      await sync();
      expect(await userByEmail('admin@corp.local')).toMatchObject({
        statusId: StatusEnum.inactive,
        disabledByDirectory: false,
      });
    });

    it('Ошибочный фильтр: aborted directory_empty, ничего не изменено', async () => {
      await configure({ userFilter: '(objectClass=nothing)' });
      const run = await sync({ confirm: true });
      expect(run).toMatchObject({
        status: 'aborted',
        reason: 'directory_empty',
      });
      expect(await userByEmail('ivanov@corp.local')).toMatchObject({
        statusId: StatusEnum.active,
      });
      await configure({
        userFilter: '(&(objectCategory=person)(objectClass=user))',
      });
    });

    it('Подтверждённое массовое отключение', async () => {
      const gone = ['Ivanov', 'Kuznetsov'].map(
        (cn) => [...ad.entries.values()].find((e) => e.attrs.cn === cn)!,
      );
      for (const e of gone) ad.remove(e.dn);
      await ad.flush();
      const aborted = await sync();
      expect(aborted).toMatchObject({
        status: 'aborted',
        reason: 'directory_mass_disable',
      });
      expect(await userByEmail('ivanov@corp.local')).toMatchObject({
        statusId: StatusEnum.active,
      });
      const run = await sync({ confirm: true });
      expect(run.counts.disabled).toBe(2);
      expect(await userByEmail('ivanov@corp.local')).toMatchObject({
        statusId: StatusEnum.inactive,
        disabledByDirectory: true,
      });
      const audit = await ds.query(
        `SELECT actor, details FROM audit_record WHERE action = 'directory.sync' AND "subjectId" = $1`,
        [String(run.id)],
      );
      expect(audit[0]).toMatchObject({
        actor: expect.stringMatching(/^user:/),
        details: { confirmed: true },
      });
    });
  });

  describe('Запуски', () => {
    it('Запуск уже идёт: directory_sync_running', async () => {
      await redis.set('directory:sync', 'other', 'EX', 60);
      const r = await api('post', '/admin/directory/sync').send({});
      await redis.del('directory:sync');
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('directory_sync_running');
    });

    it('Ручной запуск: 202 с номером, отчёт по номеру', async () => {
      const r = await api('post', '/admin/directory/sync').send({});
      expect(r.status).toBe(202);
      expect(r.body).toMatchObject({
        id: expect.any(Number),
        status: 'running',
      });
      for (let i = 0; i < 50; i++) {
        const got = await api('get', `/admin/directory/runs/${r.body.id}`);
        if (got.body.status !== 'running') return;
        await new Promise((res) => setTimeout(res, 100));
      }
      throw new Error('run did not finish');
    });

    it('по расписанию — когда прошёл интервал', async () => {
      const svc = t.app.get(DirectorySyncService);
      await configure({ intervalMinutes: 60 });
      await ds.query(
        `UPDATE directory_sync_run SET trigger = 'schedule', "startedAt" = now() - interval '2 hours' WHERE id = (SELECT max(id) FROM directory_sync_run)`,
      );
      const started = await svc.runIfDue();
      expect(started).toMatchObject({ trigger: 'schedule' });
      for (
        let i = 0;
        i < 50 && (await svc.get(started!.id))!.status === 'running';
        i++
      )
        await new Promise((res) => setTimeout(res, 100));
      expect(await svc.runIfDue()).toBeNull();
    });

    it('без права — 403', async () => {
      const u = await createUser(t);
      const token = (await login(t, u.email, u.password)).token;
      expect(
        (await api('post', '/admin/directory/sync', token).send({})).status,
      ).toBe(403);
      expect((await api('get', '/admin/directory', token)).status).toBe(403);
    });
  });

  describe('Вход паролем каталога', () => {
    it('Успешный вход по sAMAccountName, UPN и e-mail', async () => {
      const binds = await ad.userBinds();
      for (const login of ['sidorov', 'SIDOROV@corp.local']) {
        const r = await localFormLogin(t, login, 'pw-sidorov');
        // Возврат в приложение — страница «Вход выполнен» (200), код в ней.
        expect(r.status).toBe(200);
        expect(r.tokens?.status).toBe(200);
      }
      expect(await ad.userBinds()).toBe(binds + 2);
    });

    it('Неверный пароль: форма снова, попытка считается; пароль нигде не записан', async () => {
      const r = await localFormLogin(t, 'smirnova', 'not-the-password-123');
      expect(r.status).toBe(401);
      expect(await redis.keys('login-fail:*')).not.toHaveLength(0);
      const audit = await ds.query(
        `SELECT 1 FROM audit_record WHERE details::text LIKE '%not-the-password-123%' OR details::text LIKE '%pw-smirnova%'`,
      );
      expect(audit).toHaveLength(0);
    });

    it('ограничение частоты: после 10 неудач — 429', async () => {
      for (let i = 0; i < 10; i++) await localFormLogin(t, 'petrova', 'bad');
      const r = await localFormLogin(t, 'petrova', 'pw-petrova');
      expect(r.status).toBe(429);
      const keys = await redis.keys('login-fail:*');
      await redis.del(...keys);
    });

    it('Отключён в cortex: верный пароль AD не впускает', async () => {
      const r = await localFormLogin(t, 'admin', 'pw-admin');
      expect(r.status).toBe(401);
    });

    it('Вход паролем AD выключен', async () => {
      await configure({ loginEnabled: false });
      const r = await localFormLogin(t, 'sidorov', 'pw-sidorov');
      expect(r.status).toBe(401);
      await configure({ loginEnabled: true });
    });
  });
});
