import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { chromium, type Browser, type Page } from 'playwright';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { AgentsService } from '../../src/modules/agents/agents.service';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { ToolsService } from '../../src/modules/tools/tools.service';
import { BuilderService } from '../../src/modules/agents/builder/builder.service';
import { MemoryBlobStore } from '../../src/modules/agents/builder/blob-store';
import { LlmService } from '../../src/modules/llm/llm.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { ObservabilityConsumer } from '../../src/modules/observability/observability.consumer';
import { TemporalService } from '../../src/modules/temporal/temporal.service';
import { Department } from '../../src/modules/departments/entities/department.entity';
import { startTestVault, TestVault } from '../utils/test-vault';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';
import { startFakeAd } from '../utils/fake-ad';

/**
 * Group 11: admin console in the browser. Cortex runs in the test process, console via `next start`,
 * login uses real OAuth (PKCE) through the cortex login form.
 */
const ADMIN = join(__dirname, '../../admin');
const SECRET = 'top-secret-value-' + Math.random().toString(36).slice(2);
const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 40);

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

async function waitFor(url: string, ms = 60_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url, { redirect: 'manual' });
      if (r.status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} not ready`);
}

jest.setTimeout(180_000);

describe('группа 11: консоль администратора', () => {
  let t: TestApp;
  let vault: TestVault;
  let mcp: TestMcpServer;
  let next: ChildProcess;
  let browser: Browser;
  let adminUrl: string;
  const ds = () => t.app.get(DataSource);
  const role = (name: string) =>
    ds().getRepository(RoleEntity).findOneByOrFail({ name });
  const userWith = async (...names: string[]) =>
    createUser(t, { roles: await Promise.all(names.map(role)) });

  /** New browser context, login via the cortex form. */
  async function signIn(email: string, password: string): Promise<Page> {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(adminUrl);
    await page.getByTestId('login-button').click();
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(password);
    await page.locator('button[type=submit]').click();
    await page.waitForURL(`${adminUrl}/`);
    return page;
  }
  const officer = async () => {
    const u = await userWith('security-officer');
    return { u, page: await signIn(u.email, u.password) };
  };
  const admin = async () => {
    const u = await userWith('client-admin');
    return { u, page: await signIn(u.email, u.password) };
  };
  const registerDevice = async (
    email: string,
    password: string,
    name = 'Ноутбук',
  ) => {
    const { token } = await login(t, email, password);
    const deviceId = unique('dev');
    await request(t.url)
      .post('/api/v1/me/devices')
      .auth(token, { type: 'bearer' })
      .send({ deviceId, name, platform: 'darwin' })
      .expect(200);
    return deviceId;
  };
  const openUser = async (page: Page, email: string) => {
    await page.getByTestId('nav-users').click();
    await page.getByTestId('users-search').fill(email);
    await page.getByTestId('user-row').filter({ hasText: email }).click();
    await page.getByTestId('user-card').waitFor();
  };
  const publishedAgent = async (authorId: number) => {
    const id = slug('ag');
    const svc = t.app.get(AgentsService);
    await svc.upload(
      {
        spec: {
          id,
          version: 1,
          owner: {
            tenant: process.env.CORTEX_TENANT,
            createdBy: `user:${authorId}`,
          },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: `blob://${id}.md`,
          tools: [],
          limits: { maxSteps: 10, maxTokens: 1000, timeout: '1m' },
        },
      },
      authorId,
      'test',
    );
    await svc.publish(id, 1, authorId);
    return id;
  };

  beforeAll(async () => {
    vault = await startTestVault();
    vault.data.set('megabrain/connections/erp', { token: SECRET });
    mcp = await startTestMcpServer([
      { name: 'stock.get' },
      { name: 'order.create' },
    ]);
    const port = await freePort();
    adminUrl = `http://127.0.0.1:${port}`;
    t = await startApp({
      CORTEX_ADMIN_REDIRECT_URI: `${adminUrl}/auth/callback`,
      CORTEX_VAULT_ADDR: vault.address,
      CORTEX_VAULT_TOKEN: vault.token,
    });
    if (!existsSync(join(ADMIN, '.next/BUILD_ID'))) {
      const b = spawnSync('npm', ['run', 'build'], {
        cwd: ADMIN,
        stdio: 'ignore',
      });
      if (b.status !== 0) throw new Error('admin build failed');
    }
    next = spawn(
      'npx',
      ['next', 'start', '-p', String(port), '-H', '127.0.0.1'],
      {
        cwd: ADMIN,
        env: {
          ...process.env,
          CORTEX_URL: t.url,
          ADMIN_PUBLIC_URL: adminUrl,
          NODE_ENV: 'production',
        },
        stdio: 'ignore',
      },
    );
    await waitFor(`${adminUrl}/auth/login`);
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
    next?.kill();
    await t?.close();
    await mcp?.close();
    await vault?.close();
  });

  describe('11.2 вход и сессия', () => {
    it('администратор входит через OIDC клиента и видит данные установки; токен недоступен скриптам', async () => {
      const { u, page } = await admin();
      await page.getByTestId('nav').waitFor();
      await page.getByTestId('users-list').waitFor();
      await expect(
        page.getByTestId('me-email').textContent(),
      ).resolves.toContain(u.email);
      const cookies = await page.evaluate(() => document.cookie);
      expect(cookies).not.toContain('mb_session');
      const all = await page.context().cookies();
      expect(all.find((c) => c.name === 'mb_session')?.httpOnly).toBe(true);
    });

    it('сессию отозвали — следующий запрос возвращает на вход', async () => {
      const { u, page } = await admin();
      await page.getByTestId('users-list').waitFor();
      await ds().query(
        `UPDATE session SET "deletedAt" = now() WHERE "userId" = $1`,
        [u.user.id],
      );
      // Any subsequent request (navigating to a section here) gets 401 and redirects to login.
      await page
        .getByTestId('nav-roles')
        .click({ timeout: 5000 })
        .catch(() => undefined);
      await page.getByTestId('login').waitFor();
    });

    it('без прав admin:* — «нет доступа», разделов нет', async () => {
      const u = await userWith('employee');
      const page = await signIn(u.email, u.password);
      await page.getByTestId('no-access').waitFor();
      expect(await page.getByTestId('nav').count()).toBe(0);
    });
  });

  it('11.3 офицер безопасности: отключение, отзыв, остановка, закрытие — без загрузки версий', async () => {
    const { page } = await officer();
    await page.getByTestId('nav').waitFor();
    for (const k of ['users', 'agents', 'connections', 'tools'])
      expect(await page.getByTestId(`nav-${k}`).count()).toBe(1);
    await page.getByTestId('nav-agents').click();
    await page.getByTestId('agents').waitFor();
    expect(await page.getByTestId('agent-upload-open').count()).toBe(0);
  });

  describe('11.5 пользователи', () => {
    it('отключение из карточки с подтверждением: состояние «отключён», устройства отозваны', async () => {
      const victim = await userWith('employee');
      await registerDevice(victim.email, victim.password);
      const { page } = await officer();
      await openUser(page, victim.email);
      await page.getByTestId('user-disable').click();
      // 11.10: confirmation names the user and the consequences.
      await expect(
        page.getByTestId('confirm-object').textContent(),
      ).resolves.toContain(victim.email);
      const cons =
        (await page.getByTestId('confirm-consequences').textContent()) ?? '';
      for (const w of ['сессии', 'устройства', 'запуски'])
        expect(cons).toContain(w);
      await page.getByTestId('confirm-reason').fill('утечка пароля');
      await page.getByTestId('confirm-ok').click();
      await page
        .getByTestId('user-status')
        .filter({ hasText: 'отключён' })
        .waitFor();
      await expect(
        page.getByTestId('device-status').first().textContent(),
      ).resolves.toBe('отозвано');
    });

    it('подготовка с ошибкой: причина и «повторить»', async () => {
      const victim = await userWith('employee');
      const { page } = await admin();
      await page.route(
        `**/api/admin/users/${victim.user.id}`,
        async (route) => {
          const res = await route.fetch();
          const body = await res.json();
          await route.fulfill({
            response: res,
            json: {
              ...body,
              provisioning: {
                state: 'error',
                step: 'createSpace',
                message: 'space quota exceeded',
                workflowId: 'w',
              },
            },
          });
        },
      );
      await openUser(page, victim.email);
      await expect(
        page.getByTestId('provisioning-reason').textContent(),
      ).resolves.toContain('space quota exceeded');
      expect(await page.getByTestId('provisioning-retry').count()).toBe(1);
    });

    it('снятие роли — карточка показывает новый набор', async () => {
      const victim = await userWith('employee', 'unit-head');
      const { page } = await admin();
      await openUser(page, victim.email);
      await page
        .locator('[data-testid=user-role][data-role=unit-head] label')
        .click();
      await page
        .locator('[data-testid=user-role][data-role=unit-head][data-on=false]')
        .waitFor();
      const roles = await ds().query(
        `SELECT r.name FROM user_role ur JOIN role r ON r.id = ur."roleId" WHERE ur."userId" = $1`,
        [victim.user.id],
      );
      expect(roles).toEqual([{ name: 'employee' }]);
    });
  });

  describe('11.6, 11.11 устройства (в карточке пользователя)', () => {
    it('отзыв с подтверждением: «отозвано» со временем и автором; запись аудита с администратором', async () => {
      const owner = await userWith('employee');
      const deviceId = await registerDevice(
        owner.email,
        owner.password,
        'Рабочий ноутбук',
      );
      const { u, page } = await admin();
      // No separate section: devices are shown in the user details card.
      await page.getByTestId('nav-users').click();
      await page.getByTestId('users-search').fill(owner.email);
      await page
        .getByTestId('user-row')
        .filter({ hasText: owner.email })
        .click();
      const row = page
        .getByTestId('user-devices')
        .getByTestId('device-row')
        .filter({ hasText: 'Рабочий ноутбук' });
      await row.getByTestId('device-revoke').click();
      await page.getByTestId('confirm-ok').click();
      await row
        .getByTestId('device-status')
        .filter({ hasText: 'отозвано' })
        .waitFor();
      await expect(
        row.getByTestId('device-revoked-info').textContent(),
      ).resolves.toContain(`user:${u.user.id}`);
      const audit = await ds().query(
        `SELECT actor, action FROM audit_record WHERE "subjectId" = $1 ORDER BY id DESC LIMIT 1`,
        [deviceId],
      );
      expect(audit[0]).toMatchObject({
        actor: `user:${u.user.id}`,
        action: 'device.revoke',
      });

      // Recovery: device awaits a new login.
      await row.getByTestId('device-restore').click();
      await row
        .getByTestId('device-status')
        .filter({ hasText: 'ожидает входа' })
        .waitFor();
    });
  });

  describe('11.7 роли', () => {
    it('запрет открывать папки сохраняется и показан; сообщение про обновление токена', async () => {
      const r = await t.app
        .get(DataSource)
        .getRepository(RoleEntity)
        .save({
          name: slug('r'),
          description: 'Тестовая роль',
          allowRoots: true,
        });
      const { page } = await admin();
      await page.getByTestId('nav-roles').click();
      await page.getByTestId('role-row').filter({ hasText: r.name }).click();
      await page
        .locator(
          '[data-testid=role-policy] label:has([data-testid=policy-roots])',
        )
        .click();
      await page.getByTestId('policy-save').click();
      await expect(
        page.getByTestId('role-msg').textContent(),
      ).resolves.toContain('при следующем обновлении токена');
      expect(
        (await ds().getRepository(RoleEntity).findOneByOrFail({ id: r.id }))
          .allowRoots,
      ).toBe(false);
      expect(await page.getByTestId('policy-roots').isChecked()).toBe(false);
    });

    it('новая роль из консоли; права через JSON сохраняются в оба набора и видны чекбоксами', async () => {
      const name = slug('role');
      const { page } = await admin();
      await page.getByTestId('nav-roles').click();
      await page.getByTestId('role-create-open').click();
      await page.getByTestId('role-name').fill(name);
      await page.getByTestId('role-description').fill('Роль из консоли');
      await page.getByTestId('role-create-save').click();
      await page.getByTestId('role-card').waitFor();
      const role = await ds()
        .getRepository(RoleEntity)
        .findOneByOrFail({ name });
      await page
        .locator('[data-testid="access-mode"] [data-value="json"]')
        .click();
      await page
        .getByTestId('access-json')
        .locator('.cm-content')
        .fill(
          JSON.stringify({
            grants: ['agent:run:harness', 'connection:use:erp:stock.get'],
            console: ['admin:users:read'],
          }),
        );
      await page.getByTestId('access-save').click();
      await expect(
        page.getByTestId('access-msg').textContent(),
      ).resolves.toContain('Права сохранены');
      const grants = await ds().query(
        `SELECT permission FROM authz_grant WHERE "roleId" = $1 ORDER BY 1`,
        [role.id],
      );
      expect(grants.map((g: { permission: string }) => g.permission)).toEqual([
        'agent:run:harness',
        'connection:use:erp:stock.get',
      ]);
      const consoleP = await ds().query(
        `SELECT p.description FROM role_permission rp JOIN permission p ON p.id = rp."permissionId" WHERE rp."roleId" = $1`,
        [role.id],
      );
      expect(
        consoleP.map((p: { description: string }) => p.description),
      ).toEqual(['admin:users:read']);
      await page
        .locator('[data-testid="access-mode"] [data-value="visual"]')
        .click();
      await page.locator('[data-category="console"] button').first().click();
      expect(await page.getByTestId('perm-admin:users:read').isChecked()).toBe(
        true,
      );
      expect(
        await page.getByTestId('perm-admin:users:create').isChecked(),
      ).toBe(false);
    });

    it('JSON с неверным правом не сохраняется, ошибка рядом с редактором', async () => {
      const r = await ds()
        .getRepository(RoleEntity)
        .save({ name: slug('r'), description: 'Тестовая роль' });
      const { page } = await admin();
      await page.getByTestId('nav-roles').click();
      await page.getByTestId('role-row').filter({ hasText: r.name }).click();
      await page
        .locator('[data-testid="access-mode"] [data-value="json"]')
        .click();
      await page
        .getByTestId('access-json')
        .locator('.cm-content')
        .fill(
          '{"grants": ["tool:use:web.search", "неправильно"], "console": []}',
        );
      await page.getByTestId('access-save').click();
      await page.getByTestId('access-json-error').waitFor();
      const saved = await ds().query(
        `SELECT count(*)::int AS n FROM authz_grant WHERE "roleId" = $1`,
        [r.id],
      );
      expect(saved[0].n).toBe(0);
    });

    it('нельзя снять с последней своей роли право менять права (409 self_lockout)', async () => {
      const a = await admin();
      const roleId = (
        await ds()
          .getRepository(RoleEntity)
          .findOneByOrFail({ name: 'client-admin' })
      ).id;
      const res = await a.page.evaluate(async (id) => {
        const csrf = decodeURIComponent(
          (document.cookie.match(/(?:^|; )mb_csrf=([^;]+)/) || [])[1] || '',
        );
        const r = await fetch(`/api/admin/roles/${id}/access`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ grants: [], console: ['admin:users:read'] }),
        });
        return r.status;
      }, roleId);
      expect(res).toBe(409);
    });

    it('удаление роли из списка и карточки; занятая роль и superuser не удаляются', async () => {
      const rList = await ds()
        .getRepository(RoleEntity)
        .save({
          name: slug('del-r1'),
          description: 'Роль на удаление из списка',
        });
      const rCard = await ds()
        .getRepository(RoleEntity)
        .save({
          name: slug('del-r2'),
          description: 'Роль на удаление из карточки',
        });
      const rBusy = await ds()
        .getRepository(RoleEntity)
        .save({ name: slug('busy-r'), description: 'Занятая роль' });
      await createUser(t, { roles: [rBusy] });

      const { page } = await admin();
      await page.getByTestId('nav-roles').click();
      await page.getByTestId('roles-list').waitFor();

      // superuser has no delete button in the UI and is protected at the API level.
      const suRow = page
        .getByTestId('role-row')
        .filter({ hasText: 'superuser' });
      await suRow.waitFor();
      expect(await suRow.getByTestId('role-delete').count()).toBe(0);
      const suRole = await ds()
        .getRepository(RoleEntity)
        .findOneByOrFail({ name: 'superuser' });
      const suStatus = await page.evaluate(async (id) => {
        const csrf = decodeURIComponent(
          (document.cookie.match(/(?:^|; )mb_csrf=([^;]+)/) || [])[1] || '',
        );
        const r = await fetch(`/api/roles/${id}`, {
          method: 'DELETE',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ reason: 'attempt' }),
        });
        return r.status;
      }, suRole.id);
      expect(suStatus).toBe(409);

      // An assigned role cannot be deleted: error is shown in the dialog, DB record remains.
      const busyRow = page
        .getByTestId('role-row')
        .filter({ hasText: rBusy.name });
      await busyRow.getByTestId('role-delete').click();
      await page.getByTestId('confirm-reason').fill('busy test');
      await page.getByTestId('confirm-ok').click();
      await page.getByTestId('confirm-error').waitFor();
      await page
        .getByTestId('confirm')
        .getByRole('button', { name: 'Отмена' })
        .click();
      expect(
        await ds().getRepository(RoleEntity).findOneBy({ id: rBusy.id }),
      ).not.toBeNull();

      // Deletion from the list with a reason and audit log entry.
      const rowList = page
        .getByTestId('role-row')
        .filter({ hasText: rList.name });
      await rowList.getByTestId('role-delete').click();
      await page.getByTestId('confirm-reason').fill('cleanup role list');
      await page.getByTestId('confirm-ok').click();
      await rowList.waitFor({ state: 'detached' });
      await expect(
        page.getByTestId('roles-msg').textContent(),
      ).resolves.toContain(rList.description);
      expect(
        await ds().getRepository(RoleEntity).findOneBy({ id: rList.id }),
      ).toBeNull();
      const auditRows: { action: string; reason: string | null }[] =
        await ds().query(
          `SELECT "action", "reason" FROM "audit_record" WHERE "subjectType" = 'role' AND "subjectId" = $1 ORDER BY "id" DESC LIMIT 1`,
          [String(rList.id)],
        );
      expect(auditRows[0]).toEqual({
        action: 'role.deleted',
        reason: 'cleanup role list',
      });

      // Deletion from the role details card.
      const rowCard = page
        .getByTestId('role-row')
        .filter({ hasText: rCard.name });
      await rowCard.click();
      await page.getByTestId('role-card').waitFor();
      await page.getByTestId('role-card-delete').click();
      await page.getByTestId('confirm-reason').fill('cleanup role card');
      await page.getByTestId('confirm-ok').click();
      await page.getByTestId('roles-list').waitFor();
      await rowCard.waitFor({ state: 'detached' });
      expect(
        await ds().getRepository(RoleEntity).findOneBy({ id: rCard.id }),
      ).toBeNull();
    });
  });

  describe('11.8 агенты', () => {
    it('остановка с подтверждением: «остановлен», версии не изменились', async () => {
      const author = await userWith('agent-author');
      const id = await publishedAgent(author.user.id);
      const before = await ds().query(
        `SELECT version, spec FROM agent_version WHERE "agentId" = $1`,
        [id],
      );
      const { page } = await officer();
      await page.getByTestId('nav-agents').click();
      await page.getByTestId('agents-search').fill(id);
      await page.getByTestId('agent-row').filter({ hasText: id }).click();
      // Agent details page is URL-addressable: direct link and page reload open the same view.
      expect(page.url()).toMatch(new RegExp(`/agents/${id}$`));
      await page.reload();
      await page.getByTestId('agent-card').waitFor();
      await page.getByTestId('agent-stop').click();
      await page.getByTestId('confirm-ok').click();
      await page
        .getByTestId('agent-status')
        .filter({ hasText: 'остановлен' })
        .waitFor();
      await expect(
        page.getByTestId('agent-current').textContent(),
      ).resolves.toContain('v1');
      expect(
        await ds().query(
          `SELECT version, spec FROM agent_version WHERE "agentId" = $1`,
          [id],
        ),
      ).toEqual(before);
    });

    it('версия не прошла проверку: ошибки с полями, загрузка недоступна', async () => {
      const u = await userWith('client-admin', 'agent-author');
      const page = await signIn(u.email, u.password);
      await page.getByTestId('nav-agents').click();
      await page.getByTestId('agent-upload-open').click();
      await page
        .getByTestId('spec-input')
        .fill(
          JSON.stringify({ id: 'Bad Id', version: 1, tools: ['nope.tool'] }),
        );
      await page.getByTestId('spec-check').click();
      await page.getByTestId('spec-errors').waitFor();
      expect(await page.getByTestId('spec-error').count()).toBeGreaterThan(0);
      expect(
        await page
          .getByTestId('spec-error')
          .first()
          .locator('span')
          .textContent(),
      ).toBeTruthy();
      expect(await page.getByTestId('spec-upload').isDisabled()).toBe(true);
    });

    it('удаление агента из списка и карточки; офицер кнопку не видит; используемый агент не удаляется', async () => {
      const author = await userWith('agent-author');
      const idList = await publishedAgent(author.user.id);
      const idCard = await publishedAgent(author.user.id);
      const idSub = await publishedAgent(author.user.id);
      const idCaller = slug('caller');
      const agentsSvc = t.app.get(AgentsService);
      await agentsSvc.upload(
        {
          spec: {
            id: idCaller,
            version: 1,
            owner: {
              tenant: process.env.CORTEX_TENANT,
              createdBy: `user:${author.user.id}`,
            },
            model: { provider: 'deepseek', id: 'deepseek-chat' },
            instructions: `blob://${idCaller}.md`,
            tools: [],
            capabilities: { canRunAgents: [idSub] },
            limits: { maxSteps: 10, maxTokens: 1000, timeout: '1m' },
          },
        },
        author.user.id,
        'test',
      );
      await agentsSvc.publish(idCaller, 1, author.user.id);

      const { page: offPage } = await officer();
      await offPage.getByTestId('nav-agents').click();
      await offPage.getByTestId('agents-search').fill(idList);
      const offRow = offPage
        .getByTestId('agent-row')
        .filter({ hasText: idList });
      await offRow.waitFor();
      expect(await offRow.getByTestId('agent-delete').count()).toBe(0);
      await offRow.click();
      await offPage.getByTestId('agent-card').waitFor();
      expect(await offPage.getByTestId('agent-card-delete').count()).toBe(0);

      const { page } = await admin();
      await page.getByTestId('nav-agents').click();

      // An agent used by another published agent cannot be deleted (409 agent_in_use).
      await page.getByTestId('agents-search').fill(idSub);
      const subRow = page.getByTestId('agent-row').filter({ hasText: idSub });
      await subRow.waitFor();
      await subRow.getByTestId('agent-delete').click();
      await page.getByTestId('confirm-reason').fill('sub attempt');
      await page.getByTestId('confirm-ok').click();
      await page.getByTestId('confirm-error').waitFor();
      await expect(
        page.getByTestId('confirm-error').textContent(),
      ).resolves.toContain(idCaller);
      await page
        .getByTestId('confirm')
        .getByRole('button', { name: 'Отмена' })
        .click();

      // Deletion from the list with a reason, cascading versions, and audit log entry.
      await page.getByTestId('agents-search').fill(idList);
      const listRow = page.getByTestId('agent-row').filter({ hasText: idList });
      await listRow.waitFor();
      await listRow.getByTestId('agent-delete').click();
      await page.getByTestId('confirm-reason').fill('remove unused agent');
      await page.getByTestId('confirm-ok').click();
      await listRow.waitFor({ state: 'detached' });
      await expect(
        page.getByTestId('agents-msg').textContent(),
      ).resolves.toContain(idList);
      expect(
        await ds().query(`SELECT id FROM agent WHERE id = $1`, [idList]),
      ).toEqual([]);
      expect(
        await ds().query(`SELECT id FROM agent_version WHERE "agentId" = $1`, [
          idList,
        ]),
      ).toEqual([]);
      const auditRows: { action: string; reason: string | null }[] =
        await ds().query(
          `SELECT "action", "reason" FROM "audit_record" WHERE "subjectType" = 'agent' AND "subjectId" = $1 ORDER BY "id" DESC LIMIT 1`,
          [idList],
        );
      expect(auditRows[0]).toEqual({
        action: 'agent.deleted',
        reason: 'remove unused agent',
      });

      // Deletion from the agent details card.
      await page.getByTestId('agents-search').fill(idCard);
      const cardRow = page.getByTestId('agent-row').filter({ hasText: idCard });
      await cardRow.click();
      await page.getByTestId('agent-card').waitFor();
      await page.getByTestId('agent-card-delete').click();
      await page.getByTestId('confirm-reason').fill('remove from agent card');
      await page.getByTestId('confirm-ok').click();
      await page.getByTestId('agents-list').waitFor();
      await cardRow.waitFor({ state: 'detached' });
      expect(
        await ds().query(`SELECT id FROM agent WHERE id = $1`, [idCard]),
      ).toEqual([]);
    });
  });

  describe('11.9 инструменты и подключения', () => {
    it('мастер MCP вручную: адрес → ключ и название → проверка; ключ в vault, подключение открывается', async () => {
      const id = unique('m')
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '')
        .slice(0, 30);
      const { page } = await admin();
      await page.getByTestId('nav-connections').click();
      await page.getByTestId('connection-create-open').click();
      await page
        .locator('[data-testid="mcp-path"] [data-value="manual"]')
        .click();
      await page.getByTestId('mcp-url').fill(mcp.url);
      await page.getByTestId('wizard-next').click();
      await page.getByTestId('mcp-title').fill('Трекер задач');
      await page.getByTestId('mcp-id').fill(id);
      await page.getByTestId('mcp-token').fill('secret-key-77');
      await page.getByTestId('wizard-next').click();
      expect(await page.getByTestId('mcp-summary').textContent()).not.toContain(
        'secret-key-77',
      );
      await page.getByTestId('wizard-submit').click();
      await page.getByTestId('mcp-ok').waitFor();
      expect(vault.data.get(`megabrain/connections/${id}`)).toEqual({
        token: 'secret-key-77',
      });
      await page.getByTestId('wizard-done').click();
      await page.getByTestId('connection-card').waitFor();
    });

    it('мастер MCP: сервер требует вход — «Создать — авторизуется сотрудник» создаёт пустое подключение без ключа', async () => {
      const locked = httpServer((_, res) => void res.writeHead(401).end());
      await new Promise<void>((r) => locked.listen(0, '127.0.0.1', r));
      const lockedUrl = `http://127.0.0.1:${(locked.address() as AddressInfo).port}/mcp`;
      try {
        const id = unique('u')
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '')
          .slice(0, 30);
        const { page } = await admin();
        await page.getByTestId('nav-connections').click();
        await page.getByTestId('connection-create-open').click();
        await page
          .locator('[data-testid="mcp-path"] [data-value="manual"]')
          .click();
        await page.getByTestId('mcp-url').fill(lockedUrl);
        await page.getByTestId('wizard-next').click();
        await page.getByTestId('mcp-title').fill('Jira');
        await page.getByTestId('mcp-id').fill(id);
        await page.getByTestId('wizard-next').click();
        await page.getByTestId('wizard-submit').click();
        await page.getByTestId('mcp-error').waitFor();
        await page.getByTestId('mcp-as-user').click();
        await expect(
          page.getByTestId('mcp-ok').textContent(),
        ).resolves.toContain('сотрудник');
        expect(await page.getByTestId('mcp-summary').textContent()).toContain(
          'авторизуется сотрудник',
        );
        await page.getByTestId('wizard-done').click();
        await page.getByTestId('connection-card').waitFor();
        await expect(
          page.getByTestId('connection-tools').textContent(),
        ).resolves.toContain('после первого входа');
        const [c] = await ds().query(
          `SELECT "authMode" FROM connection WHERE id = $1`,
          [id],
        );
        expect(c.authMode).toBe('user_account');
      } finally {
        await new Promise((r) => locked.close(r));
      }
    });

    it('мастер MCP: выбор «Авторизуется сотрудник» на шаге доступа скрывает поле ключа', async () => {
      const { page } = await admin();
      await page.getByTestId('nav-connections').click();
      await page.getByTestId('connection-create-open').click();
      await page
        .locator('[data-testid="mcp-path"] [data-value="manual"]')
        .click();
      await page.getByTestId('mcp-url').fill(mcp.url);
      await page.getByTestId('wizard-next').click();
      expect(await page.getByTestId('mcp-token').count()).toBe(1);
      await page
        .locator('[data-testid="mcp-access"] [data-value="user"]')
        .click();
      expect(await page.getByTestId('mcp-token').count()).toBe(0);
    });

    it('мастер MCP: каталог пуст — предлагает загрузить из реестра; без каталога путь «вручную» доступен', async () => {
      await ds().query(`DELETE FROM mcp_catalog_entry`);
      const { page } = await admin();
      await page.getByTestId('nav-connections').click();
      await page.getByTestId('connection-create-open').click();
      await page
        .locator('[data-testid="mcp-path"] [data-value="catalog"]')
        .click();
      await page.getByTestId('catalog-empty').waitFor();
      await ds().query(
        `INSERT INTO mcp_catalog_entry (name, title, description, url, headers) VALUES ('com.example/crm', 'Example CRM', 'Customers and deals', $1, '[{"name":"Authorization","isRequired":true,"isSecret":true}]')`,
        [mcp.url],
      );
      await page
        .locator('[data-testid="catalog-official-filter"] [data-value="all"]')
        .click();
      await page.getByTestId('catalog-search').fill('deals');
      await page
        .locator('[data-testid="catalog-entry"][data-name="com.example/crm"]')
        .click();
      expect(await page.getByTestId('mcp-title').inputValue()).toBe(
        'Example CRM',
      );
      expect(await page.getByTestId('wizard-next').isDisabled()).toBe(true);
      await page.getByTestId('mcp-token').fill('k');
      expect(await page.getByTestId('wizard-next').isDisabled()).toBe(false);
    });

    it('мастер базы: движок → подключение → название и доступ → проверка; без toolbox — понятная ошибка, подключения нет', async () => {
      const { page } = await admin();
      await page.getByTestId('nav-databases').click();
      await page.getByTestId('database-create-open').click();
      await page
        .locator('[data-testid="wizard-engine"][data-value="postgres"]')
        .click();
      expect(await page.getByTestId('wizard-port').inputValue()).toBe('5432');
      expect(await page.getByTestId('wizard-next').isDisabled()).toBe(true);
      await page.getByTestId('wizard-host').fill('db.local');
      await page.getByTestId('wizard-database').fill('erp');
      await page.getByTestId('wizard-user').fill('reader');
      await page.getByTestId('wizard-password').fill('pw');
      await page.getByTestId('wizard-next').click();
      await page.getByTestId('wizard-title').fill('Склад Москва');
      expect(await page.getByTestId('wizard-id').inputValue()).toBe(
        'sklad_moskva',
      );
      await page
        .locator('[data-testid="wizard-access"] [data-value="full"]')
        .click();
      await page.getByTestId('wizard-next').click();
      await expect(
        page.getByTestId('wizard-summary').textContent(),
      ).resolves.toContain('чтение и запись');
      expect(
        await page.getByTestId('wizard-summary').textContent(),
      ).not.toContain('pw');
      await page.getByTestId('wizard-submit').click();
      await expect(
        page.getByTestId('wizard-error').textContent(),
      ).resolves.toContain('MCP Toolbox не настроен');
      expect(
        await ds().query(`SELECT 1 FROM connection WHERE id = 'sklad_moskva'`),
      ).toHaveLength(0);
    });

    let conn: string;
    beforeAll(async () => {
      conn = slug('erp');
      const svc = t.app.get(ConnectionsService);
      await svc.create(
        {
          id: conn,
          title: 'ERP',
          url: mcp.url,
          transport: 'streamable-http',
          auth: {
            mode: 'service_account',
            secretRef: 'megabrain/connections/erp#token',
          },
        },
        'test',
      );
      await svc.refreshTools(conn, 'test');
      await svc.setRiskClass(conn, 'stock.get', 'read', 'test');
    });
    const openConn = async (page: Page) => {
      await page.getByTestId('nav-connections').click();
      await page
        .getByTestId('connection-row')
        .filter({ hasText: `mcp:${conn}` })
        .click();
      await page.getByTestId('connection-card').waitFor();
    };

    it('инструмент без класса: «недоступен агентам» и «назначить класс»', async () => {
      const { page } = await admin();
      await openConn(page);
      const tool = page.locator(
        '[data-testid=connection-tool][data-tool="order.create"]',
      );
      await tool.getByTestId('tool-unavailable').waitFor();
      await tool.getByTestId('tool-assign').click();
      await tool
        .locator('[data-testid=tool-risk-pills] [data-value=write]')
        .click();
      await tool
        .getByTestId('tool-risk')
        .filter({ hasText: 'запись' })
        .waitFor();
    });

    it('карточка показывает ссылку на секрет, но не значение', async () => {
      const { page } = await admin();
      await openConn(page);
      await expect(page.getByTestId('secret-ref').textContent()).resolves.toBe(
        'megabrain/connections/erp#token',
      );
      expect(await page.content()).not.toContain(SECRET);
    });

    it('офицер закрывает подключение с подтверждением — «закрыто»', async () => {
      const { page } = await officer();
      await openConn(page);
      await page.getByTestId('connection-close').click();
      await expect(
        page.getByTestId('confirm-object').textContent(),
      ).resolves.toContain(`mcp:${conn}`);
      await page.getByTestId('confirm-ok').click();
      await page
        .getByTestId('connection-status')
        .filter({ hasText: 'закрыто' })
        .waitFor();
    });

    it('удаление MCP-подключения из списка и из карточки; офицер без права удаления кнопку не видит', async () => {
      const svc = t.app.get(ConnectionsService);
      const idList = slug('del-list');
      const idCard = slug('del-card');
      for (const cid of [idList, idCard]) {
        await svc.create(
          {
            id: cid,
            title: `Removable ${cid}`,
            url: mcp.url,
            transport: 'streamable-http',
            auth: { mode: 'none' },
          },
          'test',
        );
      }

      const { page: offPage } = await officer();
      await offPage.getByTestId('nav-connections').click();
      await offPage.getByTestId('connections-list').waitFor();
      expect(await offPage.getByTestId('connection-delete').count()).toBe(0);
      await offPage
        .getByTestId('connection-row')
        .filter({ hasText: `mcp:${idList}` })
        .click();
      await offPage.getByTestId('connection-card').waitFor();
      expect(await offPage.getByTestId('connection-card-delete').count()).toBe(
        0,
      );

      const { page: admPage } = await admin();
      await admPage.getByTestId('nav-connections').click();
      const rowList = admPage
        .getByTestId('connection-row')
        .filter({ hasText: `mcp:${idList}` });
      await rowList.waitFor();
      await rowList.getByTestId('connection-delete').click();
      await admPage.getByTestId('confirm-reason').fill('remove obsolete mcp');
      await admPage.getByTestId('confirm-ok').click();
      await rowList.waitFor({ state: 'detached' });
      await expect(
        admPage.getByTestId('connections-msg').textContent(),
      ).resolves.toContain(idList);

      const rowCard = admPage
        .getByTestId('connection-row')
        .filter({ hasText: `mcp:${idCard}` });
      await rowCard.click();
      await admPage.getByTestId('connection-card').waitFor();
      await admPage.getByTestId('connection-card-delete').click();
      await admPage.getByTestId('confirm-reason').fill('remove from card');
      await admPage.getByTestId('confirm-ok').click();
      await admPage.getByTestId('connections-list').waitFor();
      await rowCard.waitFor({ state: 'detached' });
    });
  });

  it('11.10 ошибка админ-API: причина показана, состояние на экране не меняется', async () => {
    const victim = await userWith('employee');
    const { page } = await officer();
    await openUser(page, victim.email);
    await page.route('**/api/users/*/disable', (route) =>
      route.fulfill({
        status: 409,
        json: { code: 'conflict', message: 'busy' },
      }),
    );
    await page.getByTestId('user-disable').click();
    await page.getByTestId('confirm-ok').click();
    await page.getByTestId('confirm-error').waitFor();
    await expect(page.getByTestId('user-status').textContent()).resolves.toBe(
      'активен',
    );
  });

  describe('agent-builder: экран конструктора', () => {
    beforeAll(() => {
      // Version texts stored in memory instead of S3.
      (
        t.app.get(BuilderService) as unknown as { blobs: MemoryBlobStore }
      ).blobs = new MemoryBlobStore();
    });
    const publishNow = async (page: Page, note: string) => {
      await page.getByTestId('publish-open').click();
      await page.getByTestId('publish-dialog').locator('textarea').fill(note);
      await page.getByTestId('publish-ok').click();
    };
    const saved = (page: Page) =>
      page.locator('[data-testid="saved-at"][data-state="saved"]').waitFor();

    it('создание, автосохранение, проверка, v1, правка, отличия, v2 и откат на v1', async () => {
      const { page } = await admin();
      const id = slug('bld');
      await page.getByTestId('nav-agents').click();
      await page.getByTestId('agent-create-open').click();
      await page.getByTestId('create-title').fill('Сверка платежей');
      await page.getByTestId('create-id').fill(id);
      await page.getByTestId('create-submit').click();
      await page.getByTestId('builder').waitFor();
      expect(page.url()).toMatch(new RegExp(`/agents/${id}/edit$`));
      await expect(
        page.getByTestId('draft-state').textContent(),
      ).resolves.toContain('ещё не опубликован');
      // Empty instructions show a section error and block publishing.
      await page.getByTestId('bs-instructions').waitFor();
      await page
        .locator('[data-testid="bs-instructions"][data-state="error"]')
        .waitFor();
      expect(await page.getByTestId('publish-open').isDisabled()).toBe(true);

      await page.getByTestId('bs-instructions').click();
      await page
        .locator('[data-testid="section-instructions"] .cm-content')
        .first()
        .click();
      await page.keyboard.type('Сверяй платежи банка со счетами.');
      await saved(page);
      await page
        .locator('[data-testid="bs-instructions"][data-state="ok"]')
        .waitFor();
      // Assistant is on the right by default; verification is on its own tab.
      await page.getByTestId('bt-check').click();
      await page.getByTestId('check-ok').waitFor();
      await publishNow(page, 'первая версия');
      await page
        .getByTestId('draft-state')
        .filter({ hasText: 'действует v1' })
        .waitFor();

      await page.getByTestId('bs-basics').click();
      await page.getByTestId('f-description').fill('Описание v2');
      await saved(page);
      await page.getByTestId('bt-diff').click();
      await expect(page.getByTestId('diff').textContent()).resolves.toContain(
        'Описание v2',
      );
      await publishNow(page, 'описание');
      await page
        .getByTestId('draft-state')
        .filter({ hasText: 'действует v2' })
        .waitFor();
      expect(await page.getByTestId('version-row').count()).toBe(2);

      await page.getByTestId('version-rollback').click();
      await page
        .getByTestId('confirm')
        .locator('textarea, input')
        .first()
        .fill('проверка отката');
      await page.getByTestId('confirm-ok').click();
      await page
        .getByTestId('draft-state')
        .filter({ hasText: 'действует v1' })
        .waitFor();
      const [a] = await ds().query(
        `SELECT "currentVersion", source FROM agent WHERE id = $1`,
        [id],
      );
      expect(a).toEqual({ currentVersion: 1, source: 'builder' });
    });

    it('агент из CI: только просмотр, «Перевести в конструктор» открывает экран правки', async () => {
      const { u, page } = await admin();
      const id = await publishedAgent(u.user.id);
      await page.getByTestId('nav-agents').click();
      await page.getByTestId('agents-search').fill(id);
      await page.getByTestId('agent-row').filter({ hasText: id }).click();
      await page.getByTestId('agent-edit').click();
      await page.getByTestId('ci-notice').waitFor();
      await page.getByTestId('builder-adopt').click();
      await page.getByTestId('builder').waitFor();
      await expect(
        page.getByTestId('draft-state').textContent(),
      ).resolves.toContain('действует v1');
    });

    it('две вкладки правят один черновик: вторая видит конфликт и загружает чужую правку', async () => {
      const { page: a } = await admin();
      const id = slug('bld');
      await a.getByTestId('nav-agents').click();
      await a.getByTestId('agent-create-open').click();
      await a.getByTestId('create-title').fill('Два автора');
      await a.getByTestId('create-id').fill(id);
      await a.getByTestId('create-submit').click();
      await a.getByTestId('builder').waitFor();
      const b = await a.context().newPage();
      await b.goto(`${adminUrl}/agents/${id}/edit`);
      await b.getByTestId('builder').waitFor();
      await a.getByTestId('f-description').fill('правка A');
      await saved(a);
      await b.getByTestId('f-description').fill('правка B');
      await b.getByTestId('save-conflict').waitFor();
      await b.getByTestId('save-reload').click();
      // Screen reloads with the draft from cortex: the field holds the edit from the first tab.
      await b.waitForFunction(
        () =>
          (
            document.querySelector(
              '[data-testid="f-description"]',
            ) as HTMLTextAreaElement | null
          )?.value === 'правка A',
      );
      expect(await b.getByTestId('save-conflict').count()).toBe(0);
    });
  });

  describe('agent-builder: разделы, инструменты и проверка вторым человеком', () => {
    let conn: string;
    let grants: RoleEntity;
    beforeAll(async () => {
      (
        t.app.get(BuilderService) as unknown as { blobs: MemoryBlobStore }
      ).blobs = new MemoryBlobStore();
      conn = slug('bconn');
      const svc = t.app.get(ConnectionsService);
      await svc.create(
        {
          id: conn,
          title: 'Склад',
          url: mcp.url,
          transport: 'streamable-http',
          auth: { mode: 'none' },
        },
        'test',
      );
      await svc.refreshTools(conn, 'test');
      await svc.setRiskClass(conn, 'stock.get', 'read', 'test');
      await svc.setRiskClass(conn, 'order.create', 'write', 'test');
      grants = await createRole(t);
      await t.app.get(AuthzService).setRolePermissions(
        grants.id,
        ['stock.get', 'order.create'].map((x) => `connection:use:${conn}:${x}`),
      );
    });
    /** Console administrator with permission for builder connector tools. */
    const author = async () => {
      const u = await createUser(t, {
        roles: [await role('client-admin'), grants],
      });
      return { u, page: await signIn(u.email, u.password) };
    };
    const saved = (page: Page) =>
      page.locator('[data-testid="saved-at"][data-state="saved"]').waitFor();
    const createAgent = async (page: Page, title: string) => {
      const id = slug('bld');
      await page.getByTestId('nav-agents').click();
      await page.getByTestId('agent-create-open').click();
      await page.getByTestId('create-title').fill(title);
      await page.getByTestId('create-id').fill(id);
      await page.getByTestId('create-submit').click();
      await page.getByTestId('builder').waitFor();
      return id;
    };
    const section = (page: Page, key: string, state: string) =>
      page
        .locator(`[data-testid="bs-${key}"][data-state="${state}"]`)
        .waitFor();

    it('разделы на форме: инструменты подключения с политикой, ошибка лимита у поля, «/» в инструкциях выбирает инструмент', async () => {
      const { page } = await author();
      const id = await createAgent(page, 'Остатки склада');

      // Tools: connector group, risk class per row, policy appears after selection.
      await page.getByTestId('bs-tools').click();
      const group = page.getByTestId('tool-group').filter({ hasText: 'Склад' });
      await group.waitFor();
      expect(await group.getByTestId('tool-row').count()).toBe(2);
      expect(await group.getByTestId('tool-policy').count()).toBe(0);
      await group.getByTestId('tool-stock.get').click();
      await group.getByTestId('tool-policy').waitFor();
      await saved(page);

      // Limits: value above the allowed maximum shows an error on the field and section.
      await page.getByTestId('bs-limits').click();
      await page.getByTestId('f-max-steps').fill('20000');
      await expect(
        page.getByTestId('f-max-steps-error').textContent(),
      ).resolves.toContain('10 000');
      await section(page, 'limits', 'error');
      expect(await page.getByTestId('publish-open').isDisabled()).toBe(true);
      await page.getByTestId('f-max-steps').fill('20');
      await section(page, 'limits', 'ok');
      expect(await page.getByTestId('f-max-steps-error').count()).toBe(0);

      // Instructions: '/' opens the tool list; selecting an item inserts a highlighted mention.
      await page.getByTestId('bs-instructions').click();
      await page
        .locator('[data-testid="section-instructions"] .cm-content')
        .first()
        .click();
      await page.keyboard.type('Проверь остатки через /sto');
      const option = page
        .locator('.cm-tooltip-autocomplete li')
        .filter({ hasText: 'stock.get' });
      await option.waitFor();
      await option.click();
      await page
        .locator(
          '[data-testid="section-instructions"] .cm-mention[data-mention="stock.get"]',
        )
        .waitFor();
      await page.getByTestId('f-instructions-tokens').waitFor();
      await saved(page);
      await section(page, 'instructions', 'ok');

      const [d] = await ds().query(
        `SELECT spec, texts FROM agent_draft WHERE "agentId" = $1`,
        [id],
      );
      expect(JSON.stringify(d.spec)).toContain(`mcp:${conn}`);
      expect(d.spec.limits.maxSteps).toBe(20);
      expect(JSON.stringify(d.texts)).toContain('/stock.get');
    });

    it('Главный агент запускает агента отчёта: группа «Агенты» в разделе «Инструменты», выбор — в спеке и в «Стало опаснее»', async () => {
      const { page } = await author();
      const report = await createAgent(page, 'Сводка продаж');
      await page.getByTestId('bs-tools').click();
      await page
        .getByTestId('tool-group')
        .filter({ hasText: 'Склад' })
        .getByTestId('tool-stock.get')
        .click();
      await page.getByTestId('bs-instructions').click();
      await page
        .locator('[data-testid="section-instructions"] .cm-content')
        .first()
        .click();
      await page.keyboard.type('Сводка.');
      await saved(page);
      await page.getByTestId('publish-open').click();
      await page.getByTestId('publish-dialog').locator('textarea').fill('v1');
      await page.getByTestId('publish-ok').click();
      await page
        .getByTestId('draft-state')
        .filter({ hasText: 'действует v1' })
        .waitFor();

      const main = await createAgent(page, 'Главный');
      await page.getByTestId('bs-tools').click();
      const agents = page.getByTestId('tool-group-agents');
      await agents.waitFor();
      // Current agent is omitted from the list; the published report agent is present.
      expect(await agents.getByTestId(`agent-${main}`).count()).toBe(0);
      await agents.getByTestId(`agent-${report}`).click();
      await page.getByTestId('cap-watch-toggle').click();
      await saved(page);
      const [d] = await ds().query(
        `SELECT spec FROM agent_draft WHERE "agentId" = $1`,
        [main],
      );
      expect(d.spec.capabilities).toEqual({
        canCreateWatch: true,
        canRunAgents: [report],
      });
      await page.getByTestId('bt-diff').click();
      await expect(page.getByTestId('diff').innerText()).resolves.toContain(
        `Запускает ещё агентов: ${report}`,
      );
    });

    it('более опасная версия: автор отправляет на проверку, проверяющий отклоняет с причиной, затем одобряет', async () => {
      const { page } = await author();
      const id = await createAgent(page, 'Заказы поставщику');
      await page.getByTestId('bs-tools').click();
      const group = page.getByTestId('tool-group').filter({ hasText: 'Склад' });
      await group.getByTestId('tool-stock.get').click();
      await page.getByTestId('bs-instructions').click();
      await page
        .locator('[data-testid="section-instructions"] .cm-content')
        .first()
        .click();
      await page.keyboard.type('Смотри остатки.');
      await saved(page);
      // Read-only — publishes immediately.
      await page.getByTestId('publish-open').click();
      await page.getByTestId('publish-dialog').locator('textarea').fill('v1');
      await page.getByTestId('publish-ok').click();
      await page
        .getByTestId('draft-state')
        .filter({ hasText: 'действует v1' })
        .waitFor();

      // Write tool added — higher risk, so publishing becomes submitting for review.
      await page.getByTestId('bs-tools').click();
      await group.getByTestId('tool-order.create').click();
      await saved(page);
      await page
        .getByTestId('publish-open')
        .locator('[aria-label="Отправить на проверку"]')
        .waitFor();
      await page.getByTestId('publish-open').click();
      await page
        .getByTestId('publish-dialog')
        .locator('textarea')
        .fill('заказы');
      await page.getByTestId('publish-ok').click();
      await page.getByTestId('review-badge').waitFor();
      expect(await page.getByTestId('publish-open').isDisabled()).toBe(true);
      expect(await page.getByTestId('review-approve').count()).toBe(0);

      // Reviewer rejects with a reason.
      const { page: rp } = await author();
      await rp.goto(`${adminUrl}/agents/${id}/edit`);
      await rp.getByTestId('review-badge').waitFor();
      await rp.getByTestId('review-reject').click();
      await rp
        .getByTestId('confirm')
        .locator('textarea, input')
        .first()
        .fill('нужно согласование на order.create');
      await rp.getByTestId('confirm-ok').click();
      await rp.getByTestId('review-note').waitFor();
      expect(await rp.getByTestId('review-badge').count()).toBe(0);

      // Author sees the reason; no version is created.
      await page.reload();
      await expect(
        page.getByTestId('review-note').textContent(),
      ).resolves.toContain('нужно согласование на order.create');
      await expect(
        page.getByTestId('draft-state').textContent(),
      ).resolves.toContain('действует v1');

      // Resubmission — reviewer approves and publishes v2.
      await page.getByTestId('publish-open').click();
      await page
        .getByTestId('publish-dialog')
        .locator('textarea')
        .fill('заказы, повторно');
      await page.getByTestId('publish-ok').click();
      await page.getByTestId('review-badge').waitFor();
      await rp.reload();
      await rp.getByTestId('review-approve').click();
      await rp
        .getByTestId('draft-state')
        .filter({ hasText: 'действует v2' })
        .waitFor();
      const [a] = await ds().query(
        `SELECT "currentVersion" FROM agent WHERE id = $1`,
        [id],
      );
      expect(a.currentVersion).toBe(2);
    });
  });

  describe('настройки системы: язык', () => {
    it('язык выбирает любой пользователь консоли; справа налево для урду; сохраняется; LLM — только с правом', async () => {
      const { page } = await officer();
      await page.getByTestId('nav-settings').click();
      // Security officer cannot see LLM settings, only language settings.
      expect(await page.getByTestId('nav-settings-llm').count()).toBe(0);
      await page.getByTestId('nav-settings-language').click();
      await page.getByTestId('language-list').waitFor();
      expect(page.url()).toMatch(/\/settings\/language$/);
      expect(
        await page.getByTestId('language-list').locator('li').count(),
      ).toBe(9);
      await page.getByTestId('language-ur').click();
      await page.getByTestId('language-msg').waitFor();
      const html = () =>
        page.evaluate(() => [
          document.documentElement.lang,
          document.documentElement.dir,
        ]);
      expect(await html()).toEqual(['ur', 'rtl']);
      // UI is translated immediately without reloading.
      await page.getByTestId('logout').filter({ hasText: 'لاگ آؤٹ' }).waitFor();
      await page.reload();
      await page.getByTestId('language-list').waitFor();
      expect(await html()).toEqual(['ur', 'rtl']);
      await page.getByTestId('language-en').click();
      await page
        .getByTestId('language-msg')
        .filter({ hasText: 'English' })
        .waitFor();
      expect(await html()).toEqual(['en', 'ltr']);
      // Menu labels use marquee text; full text is in aria-label.
      await page
        .getByTestId('nav-settings')
        .locator('[aria-label="System settings"]')
        .waitFor();
      await page
        .getByTestId('logout')
        .locator('[aria-label="Sign out"]')
        .waitFor();
      // No Cyrillic on the page, except the Russian language name in Russian itself.
      expect(
        (await page.locator('main').innerText()).replace('Русский', ''),
      ).not.toMatch(/[А-Яа-яЁё]/);
    });
  });

  describe('agent-builder: помощник конструктора', () => {
    it('модель помощника вызывает правку формы: описание меняется слева, черновик сохраняется, разговор не теряется при смене вкладки и перезагрузке', async () => {
      // Mock OpenAI-compatible server: step 1 calls set_basics, step 2 replies with text.
      const seen: {
        tools?: { function: { name: string } }[];
        messages: { role: string }[];
      }[] = [];
      const provider = httpServer((q, r) => {
        let raw = '';
        q.on('data', (c: Buffer) => (raw += c.toString()));
        q.on('end', () => {
          const body = JSON.parse(raw || '{}');
          seen.push(body);
          const answered = body.messages?.some(
            (m: { role: string }) => m.role === 'tool',
          );
          const message = answered
            ? { role: 'assistant', content: 'Готово: описание обновлено.' }
            : {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'set_basics',
                      arguments: JSON.stringify({
                        description: 'Сверяет платежи банка со счетами',
                      }),
                    },
                  },
                ],
              };
          r.writeHead(200, { 'content-type': 'application/json' }).end(
            JSON.stringify({
              id: 'x',
              object: 'chat.completion',
              created: 0,
              model: 'fake-model',
              choices: [
                {
                  index: 0,
                  message,
                  finish_reason: answered ? 'stop' : 'tool_calls',
                },
              ],
              usage: {
                prompt_tokens: 5,
                completion_tokens: 5,
                total_tokens: 10,
              },
            }),
          );
        });
      });
      await new Promise<void>((ok) => provider.listen(0, '127.0.0.1', ok));
      const port = (provider.address() as { port: number }).port;
      const llm = t.app.get(LlmService);
      const prev = await llm.harnessModel();
      const connId = slug('fake-llm');
      await llm.create(
        {
          id: connId,
          title: 'Fake',
          kind: 'openai-compatible',
          baseUrl: `http://127.0.0.1:${port}/v1`,
          models: [{ id: 'fake-model' }],
        },
        'user:test',
      );
      await llm.setHarnessModel(
        { model: { provider: connId, id: 'fake-model' } },
        'user:test',
      );
      try {
        const { page } = await admin();
        const id = slug('bld');
        await page.getByTestId('nav-agents').click();
        await page.getByTestId('agent-create-open').click();
        await page.getByTestId('create-title').fill('Помощник рисует');
        await page.getByTestId('create-id').fill(id);
        await page.getByTestId('create-submit').click();
        await page.getByTestId('assistant').waitFor();
        await page
          .getByTestId('assistant-input')
          .fill('Опиши агента для сверки платежей');
        await page.getByTestId('assistant-send').click();
        await page
          .getByTestId('assistant-reply')
          .filter({ hasText: 'описание обновлено' })
          .waitFor();
        expect(await page.getByTestId('assistant-action').count()).toBe(1);
        await page
          .locator('[data-testid="saved-at"][data-state="saved"]')
          .waitFor();
        await page.getByTestId('bs-basics').click();
        await expect(
          page.getByTestId('f-description').inputValue(),
        ).resolves.toBe('Сверяет платежи банка со счетами');
        // Model saw edit tools and form state; step 2 includes the tool result.
        expect(seen).toHaveLength(2);
        expect(seen[0].tools?.map((x) => x.function.name)).toContain(
          'set_tools',
        );
        expect(seen[1].messages.map((m) => m.role)).toContain('tool');
        // Conversation persists after switching tabs.
        await page.getByTestId('bt-diff').click();
        await page.getByTestId('bt-assist').click();
        expect(await page.getByTestId('assistant-user').count()).toBe(1);
        const [d] = await ds().query(
          `SELECT meta FROM agent_draft WHERE "agentId" = $1`,
          [id],
        );
        expect(d.meta.description).toBe('Сверяет платежи банка со счетами');
        // History is saved on the server: conversation remains intact after page reload.
        await page.reload();
        await page
          .getByTestId('assistant-reply')
          .filter({ hasText: 'описание обновлено' })
          .waitFor();
        expect(await page.getByTestId('assistant-user').count()).toBe(1);
        expect(await page.getByTestId('assistant-action').count()).toBe(1);
        const [h] = await ds().query(
          `SELECT jsonb_array_length(messages) AS n FROM agent_assistant_chat WHERE "agentId" = $1`,
          [id],
        );
        expect(Number(h.n)).toBeGreaterThanOrEqual(4);
        // "New conversation" clears the history.
        await page.getByTestId('assistant-reset').click();
        await page.getByTestId('assistant-user').waitFor({ state: 'detached' });
        for (let i = 0; i < 50; i++) {
          if (
            !(
              await ds().query(
                `SELECT 1 FROM agent_assistant_chat WHERE "agentId" = $1`,
                [id],
              )
            ).length
          )
            break;
          await page.waitForTimeout(100);
        }
        expect(
          await ds().query(
            `SELECT 1 FROM agent_assistant_chat WHERE "agentId" = $1`,
            [id],
          ),
        ).toHaveLength(0);
      } finally {
        await llm.setHarnessModel(
          prev.source === 'setting' ? { model: prev.model } : null,
          'user:test',
        );
        await llm.remove(connId, 'user:test');
        await new Promise((ok) => provider.close(ok));
      }
    });
  });

  describe('настройки системы: доступ через MCP', () => {
    it('команда подключения, клиенты и сессии, завершение сессии, отзыв клиента, выключение сервера', async () => {
      const { u, page } = await admin();
      const clientId = slug('mcp-e2e');
      await ds().query(
        `INSERT INTO oauth_client (id, name, "redirectUris") VALUES ($1, 'Claude Code', '["http://localhost:53122/callback"]')`,
        [clientId],
      );
      const [{ id: sid }] = await ds().query(
        `INSERT INTO session ("userId", channel, "clientId", "lastSeenAt") VALUES ($1, 'mcp', $2, now()) RETURNING id`,
        [u.user.id, clientId],
      );
      await ds().query(
        `INSERT INTO session ("userId", channel, "clientId") VALUES ($1, 'mcp', $2)`,
        [u.user.id, clientId],
      );
      try {
        await page.getByTestId('nav-settings').click();
        await page.getByTestId('nav-settings-mcp').click();
        await page.getByTestId('mcp-access').waitFor();
        expect(page.url()).toMatch(/\/settings\/mcp$/);
        await expect(
          page.getByTestId('mcp-command').textContent(),
        ).resolves.toMatch(
          /^claude mcp add --transport http megabrain-cortex http.+\/mcp$/,
        );
        const client = page
          .getByTestId('mcp-client')
          .filter({ hasText: 'Claude Code' });
        await expect(client.textContent()).resolves.toContain('сессий: 2');
        expect(
          await page
            .getByTestId('mcp-session')
            .filter({ hasText: u.email })
            .count(),
        ).toBe(2);
        // Terminate a single session.
        await page
          .getByTestId('mcp-session')
          .filter({ hasText: 'активность' })
          .getByTestId('mcp-session-revoke')
          .click();
        await page.getByTestId('confirm-ok').click();
        await page.getByTestId('mcp-access-msg').waitFor();
        expect(
          await ds().query(
            `SELECT 1 FROM session WHERE id = $1 AND "deletedAt" IS NULL`,
            [sid],
          ),
        ).toHaveLength(0);
        await expect(client.textContent()).resolves.toContain('сессий: 1');
        // Revoking the client closes the remaining sessions.
        await client.getByTestId('mcp-client-revoke').click();
        await page.getByTestId('confirm-ok').click();
        await page.getByTestId('mcp-revoked').waitFor();
        const [c] = await ds().query(
          `SELECT "revokedAt" FROM oauth_client WHERE id = $1`,
          [clientId],
        );
        expect(c.revokedAt).not.toBeNull();
        expect(
          await ds().query(
            `SELECT 1 FROM session WHERE "clientId" = $1 AND "deletedAt" IS NULL`,
            [clientId],
          ),
        ).toHaveLength(0);
        // Stop and start the server.
        const toggle = page.getByTestId('mcp-enabled');
        const before = await toggle.isChecked();
        await page.locator('label:has([data-testid="mcp-enabled"])').click();
        await page
          .getByTestId('mcp-access-msg')
          .filter({ hasText: before ? 'выключен' : 'включён' })
          .waitFor();
        expect(await toggle.isChecked()).toBe(!before);
        const [row] = await ds().query(
          `SELECT value FROM system_setting WHERE key = 'mcp.enabled'`,
        );
        expect(row.value).toBe(!before);
        const audit = await ds().query(
          `SELECT action FROM audit_record WHERE action IN ('mcp.session_revoked', 'mcp.client_revoked', 'mcp.settings_set') AND actor LIKE $1`,
          [`%${u.user.id}%`],
        );
        expect(audit.map((x: { action: string }) => x.action).sort()).toEqual([
          'mcp.client_revoked',
          'mcp.session_revoked',
          'mcp.settings_set',
        ]);
      } finally {
        await ds().query(
          `DELETE FROM system_setting WHERE key = 'mcp.enabled'`,
        );
      }
    });

    it('офицер безопасности не видит экран (нет права на настройки)', async () => {
      const { page } = await officer();
      await page.getByTestId('nav-settings').click();
      expect(await page.getByTestId('nav-settings-mcp').count()).toBe(0);
    });
  });

  describe('настройки системы: подключения LLM', () => {
    it('меню раскрывается; подключение добавляется с проверкой и моделями, ключ не возвращается, удаляется', async () => {
      const KEY = 'sk-ui-' + Math.random().toString(36).slice(2);
      const provider = httpServer((q, r) =>
        q.url === '/v1/models' && q.headers.authorization === `Bearer ${KEY}`
          ? r.writeHead(200, { 'content-type': 'application/json' }).end(
              JSON.stringify({
                data: [{ id: 'qwen3-32b' }, { id: 'gemma-3-27b' }],
              }),
            )
          : r.writeHead(401).end(),
      );
      await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
      const port = (provider.address() as { port: number }).port;
      const cid = slug('llm-ui');
      try {
        const { page } = await admin();
        const seenKey: string[] = [];
        page.on('response', async (r) => {
          if (!r.url().includes('/api/admin/settings/llm')) return;
          const body = await r.text().catch(() => '');
          if (body.includes(KEY)) seenKey.push(r.url());
        });
        // Menu group: submenu item is visible only after expanding.
        await page.getByTestId('nav-settings').click();
        await page.getByTestId('nav-settings-llm').click();
        await page.getByTestId('llm-settings').waitFor();
        expect(page.url()).toMatch(/\/settings\/llm$/);
        await page.getByTestId('llm-add').click();
        await page.getByTestId('llm-kind').click();
        await page.getByRole('option', { name: /OpenAI-совместимый/ }).click();
        await page.getByTestId('llm-title').fill('Локальная модель');
        await page.getByTestId('llm-id').fill(cid);
        await page.getByTestId('llm-url').fill(`http://127.0.0.1:${port}/v1`);
        await page.getByTestId('llm-probe').click();
        await expect(
          page.getByTestId('llm-probe-result').textContent(),
        ).resolves.toContain('отклонил ключ');
        await page.getByTestId('llm-key').fill(KEY);
        await page.getByTestId('llm-probe').click();
        await page
          .getByTestId('llm-probe-result')
          .filter({ hasText: 'моделей: 2' })
          .waitFor();
        await page.getByTestId('llm-model-gemma-3-27b').click();
        await page.getByTestId('llm-save').click();
        await page.getByTestId('llm-msg').waitFor();
        const row = page.getByTestId('llm-row').filter({ hasText: cid });
        await expect(row.textContent()).resolves.toContain('моделей: 1');
        expect(vault.data.get(`megabrain/llm/${cid}`)).toEqual({
          apiKey: KEY,
        });
        // Edit: key field is empty, existing key is preserved.
        await row.click();
        await expect(page.getByTestId('llm-key').inputValue()).resolves.toBe(
          '',
        );
        await page.getByTestId('llm-remove').click();
        await page.getByTestId('confirm-ok').click();
        await page
          .getByTestId('llm-msg')
          .filter({ hasText: 'удалено' })
          .waitFor();
        expect(await row.count()).toBe(0);
        expect(vault.data.has(`megabrain/llm/${cid}`)).toBe(false);
        expect(seenKey).toEqual([]);
      } finally {
        await ds().query(`DELETE FROM llm_connection WHERE id = $1`, [cid]);
        await new Promise((r) => provider.close(r));
      }
    });
  });

  describe('active-directory-sync: Active Directory, департаменты, пользователи', () => {
    it('настройки AD: сохранение без показа пароля, проверка, запуск и отчёт, массовое отключение с подтверждением', async () => {
      const ad = await startFakeAd();
      process.env.CORTEX_DIRECTORY_ALLOW_PLAIN = 'true';
      const n = Math.random().toString(36).slice(2, 7);
      const cns = [`Orlov${n}`, `Belova${n}`, `Popov${n}`];
      ad.addUser(cns[0], ['Филиал', `Склад${n}`]);
      ad.addUser(cns[1], ['Филиал', `Склад${n}`]);
      ad.addUser(cns[2], [`Офис${n}`]);
      await ad.flush();
      try {
        const { page } = await admin();
        const seen: string[] = [];
        page.on('response', async (r) => {
          if (!r.url().includes('/api/admin/directory')) return;
          if ((await r.text().catch(() => '')).includes(ad.password))
            seen.push(r.url());
        });
        await page.getByTestId('nav-settings').click();
        await page.getByTestId('nav-settings-directory').click();
        await page.getByTestId('directory').waitFor();
        expect(page.url()).toMatch(/\/settings\/directory$/);
        await page.getByTestId('directory-url').fill(ad.url);
        await page.getByTestId('directory-bind-dn').fill(ad.bindDn);
        await page.getByTestId('directory-password').fill(ad.password);
        await page.getByTestId('directory-base-dn').fill(ad.baseDn);
        await page
          .locator('label:has([data-testid=directory-enabled])')
          .click();
        await page.locator('label:has([data-testid=directory-login])').click();
        await page.getByTestId('directory-save').click();
        await page
          .getByTestId('directory-msg')
          .filter({ hasText: 'сохранены' })
          .waitFor();
        expect(vault.data.get('megabrain/directory/ad')).toEqual({
          password: ad.password,
        });
        await expect(
          page.getByTestId('directory-password').inputValue(),
        ).resolves.toBe('');
        await expect(
          page.getByTestId('directory-connection').textContent(),
        ).resolves.toContain('Новый пароль');

        await page.getByTestId('directory-test').click();
        await expect(
          page.getByTestId('directory-probe-counts').textContent(),
        ).resolves.toMatch(/Пользователей: \d+/);
        expect(
          await page.getByTestId('directory-sample').count(),
        ).toBeGreaterThan(0);

        await page.getByTestId('directory-sync').click();
        await page
          .getByTestId('directory-report-status')
          .filter({ hasText: /успешно|с ошибками/ })
          .waitFor();
        await expect(
          page.getByTestId('directory-report-counts').textContent(),
        ).resolves.toContain('создано: 3');
        await page.getByTestId('directory-run').first().waitFor();

        // Two of three dismissed — exceeds threshold: run awaits confirmation.
        for (const cn of cns.slice(0, 2))
          ad.remove(
            [...ad.entries.values()].find((e) => e.attrs.cn === cn)!.dn,
          );
        await ad.flush();
        await page.getByTestId('directory-sync').click();
        await page.getByTestId('directory-mass').waitFor();
        const email = `${cns[0].toLowerCase()}@corp.local`;
        const active = async () =>
          (
            await ds().query(
              `SELECT "disabledByDirectory" AS d FROM "user" WHERE email = $1`,
              [email],
            )
          )[0].d as boolean;
        expect(await active()).toBe(false);
        await page.getByTestId('directory-confirm').click();
        await page
          .getByTestId('directory-report-counts')
          .filter({ hasText: 'отключено: 2' })
          .waitFor();
        expect(await active()).toBe(true);
        expect(seen).toEqual([]);
      } finally {
        await ds().query(
          `DELETE FROM system_setting WHERE key = 'directory.ad'`,
        );
        await ds().query(
          `UPDATE "user" SET "directorySource" = NULL, "directoryId" = NULL WHERE "directorySource" = 'ad'`,
        );
        delete process.env.CORTEX_DIRECTORY_ALLOW_PLAIN;
        await ad.close();
      }
    });

    it('Назначение роли в консоли; ручной департамент: создание и переименование; департамент из AD без переименования', async () => {
      const n = Math.random().toString(36).slice(2, 7);
      const [ad] = await ds().query(
        `INSERT INTO departments (name, source, "externalId") VALUES ($1, 'directory', $2) RETURNING id`,
        [`Из AD ${n}`, `guid-${n}`],
      );
      const { page } = await admin();
      await page.getByTestId('nav-departments').click();
      await page.getByTestId('departments').waitFor();
      await page.getByTestId('department-new').click();
      await page.getByTestId('department-name').fill(`Продажи ${n}`);
      await page.getByTestId('department-save').click();
      await page.getByTestId('department-card').waitFor();
      await page
        .getByTestId('department-rename')
        .fill(`Продажи и маркетинг ${n}`);
      await page.getByTestId('department-rename-save').click();
      await page
        .getByTestId('department-msg')
        .filter({ hasText: 'Сохранено' })
        .waitFor();
      const [manual] = await ds().query(
        `SELECT id FROM departments WHERE name = $1`,
        [`Продажи и маркетинг ${n}`],
      );
      expect(manual).toBeDefined();
      // Department role — toggle switch, persisted in department_role.
      await page
        .locator('[data-testid=department-role][data-role=agent-author] label')
        .click();
      await page
        .locator(
          '[data-testid=department-role][data-role=agent-author][data-on=true]',
        )
        .waitFor();
      expect(
        await ds().query(
          `SELECT r.name FROM department_role dr JOIN role r ON r.id = dr."roleId" WHERE dr."departmentId" = $1`,
          [manual.id],
        ),
      ).toEqual([{ name: 'agent-author' }]);
      await page.getByTestId('back').click();
      await page
        .getByTestId('department-row')
        .filter({ hasText: `Из AD ${n}` })
        .click();
      await page.getByTestId('department-managed').waitFor();
      expect(await page.getByTestId('department-edit').count()).toBe(0);
      expect(await page.getByTestId('department-delete').count()).toBe(0);
      await ds().query(
        `DELETE FROM department_role WHERE "departmentId" = ANY($1)`,
        [[manual.id, ad.id]],
      );
      await ds().query(`DELETE FROM departments WHERE id = ANY($1)`, [
        [manual.id, ad.id],
      ]);
    });

    it('Фильтр по департаменту; Карточка пользователя: путь и роль от департамента без переключателя-снятия', async () => {
      const n = Math.random().toString(36).slice(2, 7);
      const [parent] = await ds().query(
        `INSERT INTO departments (name) VALUES ($1) RETURNING id`,
        [`Регион ${n}`],
      );
      const [child] = await ds().query(
        `INSERT INTO departments (name, "parentId") VALUES ($1, $2) RETURNING id`,
        [`Склад ${n}`, parent.id],
      );
      const author = await role('agent-author');
      await ds().query(
        `INSERT INTO department_role ("departmentId", "roleId") VALUES ($1, $2)`,
        [parent.id, author.id],
      );
      const inChild = await userWith('employee');
      const outside = await userWith('employee');
      await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE id = $2`, [
        child.id,
        inChild.user.id,
      ]);
      const { page } = await admin();
      await page.getByTestId('nav-users').click();
      await page.getByTestId('users-department').click();
      await page
        .getByRole('option', { name: `Регион ${n}`, exact: true })
        .click();
      await page
        .getByTestId('user-row')
        .filter({ hasText: inChild.email })
        .waitFor();
      await page
        .getByTestId('user-row')
        .filter({ hasText: outside.email })
        .waitFor({ state: 'detached' });
      // Without nested departments — child department employee disappears.
      await page.locator('label:has([data-testid=users-nested])').click();
      await page
        .getByTestId('users-list')
        .filter({ hasText: 'Никого не нашлось' })
        .waitFor();
      await page.locator('label:has([data-testid=users-nested])').click();
      await page
        .getByTestId('user-row')
        .filter({ hasText: inChild.email })
        .click();
      await page.getByTestId('user-card').waitFor();
      await expect(
        page.getByTestId('user-department-path').textContent(),
      ).resolves.toBe(`Регион ${n} / Склад ${n}`);
      const viaDept = page.locator(
        '[data-testid=user-role][data-role=agent-author]',
      );
      await expect(viaDept.getAttribute('data-on')).resolves.toBe('false');
      await expect(viaDept.getAttribute('data-via-department')).resolves.toBe(
        'true',
      );
      await expect(
        viaDept.getByTestId('user-role-source').textContent(),
      ).resolves.toContain(`Регион ${n}`);
      await ds().query(
        `UPDATE "user" SET "departmentId" = NULL WHERE id = $1`,
        [inChild.user.id],
      );
      await ds().query(
        `DELETE FROM department_role WHERE "departmentId" = $1`,
        [parent.id],
      );
      await ds().query(`DELETE FROM departments WHERE id = ANY($1)`, [
        [child.id, parent.id],
      ]);
    });
  });

  describe('наблюдаемость агентов (user-agent-observability + agent-telemetry-tab)', () => {
    it('меню без «Активность», fallback /activity и роли unit-head / security-officer', async () => {
      const { page: admPage } = await admin();
      await admPage.getByTestId('nav').waitFor();
      expect(await admPage.getByTestId('nav-activity').count()).toBe(0);
      expect(await admPage.getByTestId('nav-agents').count()).toBe(1);
      expect(await admPage.getByTestId('nav-audit').count()).toBe(1);

      // Legacy route /activity redirects to the first accessible section.
      await admPage.goto(`${adminUrl}/activity`);
      await admPage.getByTestId('users-list').waitFor();
      expect(await admPage.getByTestId('activity').count()).toBe(0);

      const { page: offPage } = await officer();
      await offPage.getByTestId('nav').waitFor();
      expect(await offPage.getByTestId('nav-activity').count()).toBe(0);
      expect(await offPage.getByTestId('nav-agents').count()).toBe(1);
      expect(await offPage.getByTestId('nav-audit').count()).toBe(1);

      const head = await userWith('unit-head');
      const dep = await ds()
        .getRepository(Department)
        .save({ name: unique('nav-dep') });
      await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE id = $2`, [
        dep.id,
        head.user.id,
      ]);
      const headPage = await signIn(head.email, head.password);
      await headPage.getByTestId('nav').waitFor();
      expect(await headPage.getByTestId('nav-users').count()).toBe(1);
      expect(await headPage.getByTestId('nav-activity').count()).toBe(0);
      expect(await headPage.getByTestId('nav-agents').count()).toBe(0);
      expect(await headPage.getByTestId('nav-audit').count()).toBe(0);
      await ds().query(
        `UPDATE "user" SET "departmentId" = NULL WHERE id = $1`,
        [head.user.id],
      );
      await ds().query(`DELETE FROM departments WHERE id = $1`, [dep.id]);
    });

    it('карточка агента («Сессии и телеметрия», фильтры, «Стоп», трасса), карточка пользователя и живой журнал конструктора', async () => {
      const target = await userWith('employee');
      const peer = await userWith('employee');
      const { page: offPage } = await officer();
      const { u: admUser, page: admPage } = await admin();
      const author = await userWith('agent-author');
      const authorPage = await signIn(author.email, author.password);

      const agId = await publishedAgent(admUser.user.id);
      const doneRunId = unique('ui-done');
      const peerRunId = unique('ui-peer');
      const liveRunId = unique('ui-live');
      const watchId = unique('ui-watch');

      const today = new Date().toISOString().slice(0, 10);
      const yesterday = new Date(Date.now() - 86_400_000)
        .toISOString()
        .slice(0, 10);

      const obs = t.app.get(ObservabilityConsumer);
      await obs.ingestEvents([
        {
          schema: 1,
          id: `${doneRunId}@1#1`,
          type: 'run.started',
          time: `${today}T10:00:00.000Z`,
          tenant: 'acme',
          user: `user:${target.user.id}`,
          agent: { id: agId, version: 1 },
          runId: doneRunId,
          kind: 'harness',
          model: { provider: 'deepseek', id: 'deepseek-chat' },
        },
        {
          schema: 1,
          id: `${doneRunId}@1#2`,
          type: 'tool.called',
          time: `${today}T10:00:02.000Z`,
          tenant: 'acme',
          user: `user:${target.user.id}`,
          agent: { id: agId, version: 1 },
          runId: doneRunId,
          toolCallId: 'tc_1',
          tool: 'space.save_artifact',
          outcome: 'ok',
          durationMs: 35,
          artifactPath: `artifacts/${agId}/${doneRunId}/report.md`,
        },
        {
          schema: 1,
          id: `${doneRunId}@1#3`,
          type: 'turn.completed',
          time: `${today}T10:00:05.000Z`,
          tenant: 'acme',
          user: `user:${target.user.id}`,
          agent: { id: agId, version: 1 },
          runId: doneRunId,
          kind: 'harness',
          turn: 1,
          steps: 2,
          usage: { inputTokens: 300, outputTokens: 120, totalTokens: 420 },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
        },
        {
          schema: 1,
          id: `${doneRunId}@1#4`,
          type: 'run.completed',
          time: `${today}T10:00:06.000Z`,
          tenant: 'acme',
          user: `user:${target.user.id}`,
          agent: { id: agId, version: 1 },
          runId: doneRunId,
          status: 'completed',
          durationMs: 6000,
          usage: { inputTokens: 300, outputTokens: 120, totalTokens: 420 },
        },
        {
          schema: 1,
          id: `${peerRunId}@1#1`,
          type: 'run.started',
          time: `${yesterday}T09:00:00.000Z`,
          tenant: 'acme',
          user: `user:${peer.user.id}`,
          agent: { id: agId, version: 1 },
          runId: peerRunId,
          kind: 'space_thread',
          model: { provider: 'deepseek', id: 'deepseek-chat' },
        },
        {
          schema: 1,
          id: `${peerRunId}@1#2`,
          type: 'run.completed',
          time: `${yesterday}T09:00:04.000Z`,
          tenant: 'acme',
          user: `user:${peer.user.id}`,
          agent: { id: agId, version: 1 },
          runId: peerRunId,
          status: 'completed',
          durationMs: 4000,
          usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
        },
        {
          schema: 1,
          id: `${liveRunId}@1#1`,
          type: 'run.started',
          time: `${today}T10:10:00.000Z`,
          tenant: 'acme',
          user: `user:${target.user.id}`,
          agent: { id: agId, version: 1 },
          runId: liveRunId,
          kind: 'farm',
        },
        {
          schema: 1,
          id: `${watchId}@w#1`,
          type: 'watch.created',
          time: `${today}T10:11:00.000Z`,
          tenant: 'acme',
          user: `user:${target.user.id}`,
          agent: { id: 'watch', version: 1 },
          watchId,
          expiresAt: '2026-12-25T10:11:00.000Z',
        },
      ]);

      // "Activity and usage" tab in the user card.
      await openUser(offPage, target.email);
      await offPage.getByTestId('user-tab-activity').click();
      await offPage.getByTestId('user-activity-tab').waitFor();
      await expect(
        offPage.getByTestId('user-total-tokens').textContent(),
      ).resolves.toContain('420');
      await expect(
        offPage.getByTestId('user-usage-models').textContent(),
      ).resolves.toContain('deepseek-chat');
      await offPage.getByTestId('user-space-summary').waitFor();
      await expect(
        offPage.getByTestId('user-watches').textContent(),
      ).resolves.toContain(watchId);
      await offPage
        .getByTestId('user-run-row')
        .filter({ hasText: doneRunId })
        .click();
      await offPage.getByTestId('run-trace').waitFor();
      await expect(
        offPage.getByTestId('run-trace-events').textContent(),
      ).resolves.toContain(`artifacts/${agId}/${doneRunId}/report.md`);
      await offPage.getByTestId('run-trace-back').click();

      // "Sessions and telemetry" tab in the agent card, filters, "Stop", and "Audit log".
      await offPage.getByTestId('nav-agents').click();
      await offPage.getByTestId('agents-search').fill(agId);
      await offPage.getByTestId('agent-row').filter({ hasText: agId }).click();
      await offPage.getByTestId('versions').waitFor();
      await offPage.getByTestId('agent-tab-telemetry').click();
      await offPage.getByTestId('agent-telemetry-tab').waitFor();
      expect(offPage.url()).toContain(`/agents/${agId}/telemetry`);

      await expect(
        offPage.getByTestId('telemetry-runs-count').textContent(),
      ).resolves.toBe('3');
      await expect(
        offPage.getByTestId('telemetry-total-tokens').textContent(),
      ).resolves.toContain('520');

      // Quick user filter from the "By users" breakdown.
      await offPage
        .getByTestId('telemetry-user-row')
        .filter({ hasText: peer.email })
        .click();
      await offPage
        .getByTestId('telemetry-run-row')
        .filter({ hasText: doneRunId })
        .waitFor({ state: 'detached' });
      await offPage
        .getByTestId('telemetry-run-row')
        .filter({ hasText: peerRunId })
        .waitFor();
      await expect(
        offPage.getByTestId('telemetry-runs-count').textContent(),
      ).resolves.toBe('1');

      // Reset filters and verify date filtering.
      await offPage.getByTestId('telemetry-reset').click();
      await offPage
        .getByTestId('telemetry-run-row')
        .filter({ hasText: doneRunId })
        .waitFor();
      await offPage.getByTestId('telemetry-from').fill(yesterday);
      await offPage.getByTestId('telemetry-to').fill(yesterday);
      await offPage
        .getByTestId('telemetry-run-row')
        .filter({ hasText: doneRunId })
        .waitFor({ state: 'detached' });
      await offPage
        .getByTestId('telemetry-run-row')
        .filter({ hasText: peerRunId })
        .waitFor();
      await offPage.getByTestId('telemetry-reset').click();

      // Run trace from the agent tab and direct link /agents/{id}/telemetry/{runId}.
      await offPage
        .getByTestId('telemetry-run-row')
        .filter({ hasText: doneRunId })
        .click();
      await offPage.getByTestId('run-trace').waitFor();
      expect(offPage.url()).toContain(`/agents/${agId}/telemetry/${doneRunId}`);
      await expect(
        offPage.getByTestId('run-trace-events').textContent(),
      ).resolves.toContain(`artifacts/${agId}/${doneRunId}/report.md`);
      await offPage.reload();
      await offPage.getByTestId('run-trace').waitFor();
      await offPage.getByTestId('run-trace-back').click();
      await offPage.getByTestId('agent-telemetry-tab').waitFor();
      expect(offPage.url()).toContain(`/agents/${agId}/telemetry`);

      // Stop an active run from the agent tab + write audit entry.
      const cancelSpy = jest
        .spyOn(t.app.get(TemporalService), 'cancelRunWorkflow')
        .mockResolvedValue({
          signalled: true,
          alreadyClosed: false,
          fallbackCancelled: false,
        });
      await offPage
        .getByTestId('telemetry-status')
        .locator('[data-value=running]')
        .click();
      const liveRow = offPage
        .getByTestId('telemetry-run-row')
        .filter({ hasText: liveRunId });
      await liveRow.waitFor();
      await liveRow.getByTestId('run-stop').click();
      await offPage.getByTestId('confirm-reason').fill('ui cancel test');
      await offPage.getByTestId('confirm-ok').click();
      await liveRow.waitFor({ state: 'detached' });
      expect(cancelSpy).toHaveBeenCalledWith(liveRunId, 'ui cancel test');
      cancelSpy.mockRestore();

      await offPage.getByTestId('nav-audit').click();
      await offPage.getByTestId('audit').waitFor();
      await offPage.getByTestId('audit-action').fill('run.cancelled');
      await offPage
        .getByTestId('audit-row')
        .filter({ hasText: liveRunId })
        .waitFor();

      // Agent author: telemetry and user filter work without admin:users:read; "Stop" button is hidden.
      await authorPage.goto(`${adminUrl}/agents/${agId}/telemetry`);
      await authorPage.getByTestId('agent-telemetry-tab').waitFor();
      await authorPage.getByTestId('telemetry-user').fill(target.email);
      await authorPage
        .getByTestId('telemetry-run-row')
        .filter({ hasText: doneRunId })
        .waitFor();
      expect(await authorPage.getByTestId('run-stop').count()).toBe(0);

      // Live "Run log" in the agent builder.
      await admPage.getByTestId('nav-agents').click();
      await admPage.getByTestId('agents-search').fill(agId);
      await admPage.getByTestId('agent-row').filter({ hasText: agId }).click();
      await admPage.getByTestId('agent-edit').click();
      await admPage.getByTestId('ci-notice').waitFor();
      await admPage.getByTestId('builder-adopt').click();
      await admPage.getByTestId('builder').waitFor();
      await admPage.getByTestId('bs-journal').click();
      await admPage.getByTestId('section-journal').waitFor();
      await admPage
        .getByTestId('journal-row')
        .filter({ hasText: doneRunId })
        .waitFor();
      const jText = (await admPage.getByTestId('journal').textContent()) ?? '';
      expect(jText).toContain(doneRunId);
      expect(jText).not.toContain('PAYMENTS_RECON');
      await admPage
        .getByTestId('journal-row')
        .filter({ hasText: doneRunId })
        .click();
      await admPage.getByTestId('run-trace').waitFor();
      await expect(
        admPage.getByTestId('run-trace-events').textContent(),
      ).resolves.toContain('space.save_artifact');
    });
  });

  describe('раздел «Пространства» (collaborative-spaces)', () => {
    it('Пространства: фильтры, карточка состава, передача владения и архивирование; security-officer только просмотр', async () => {
      const firstOwner = await userWith('employee');
      const nextOwner = await userWith('employee');
      const editor = await userWith('employee');
      const { u: admUser, page: admPage } = await admin();
      const { page: offPage } = await officer();
      const agId = await publishedAgent(admUser.user.id);

      const firstTok = (await login(t, firstOwner.email, firstOwner.password))
        .token;
      const orphanTitle = `Orphaned Space ${unique('sp')}`;
      const activeTitle = `Normal Space ${unique('sp')}`;

      const spOrphan = await request(t.url)
        .post('/api/v1/spaces')
        .auth(firstTok, { type: 'bearer' })
        .send({ title: orphanTitle })
        .expect(201);
      const orphanId = spOrphan.body.id as string;

      await request(t.url)
        .post(`/api/v1/spaces/${orphanId}/members`)
        .auth(firstTok, { type: 'bearer' })
        .send({ userId: editor.user.id, role: 'editor' })
        .expect(201);
      await request(t.url)
        .put(`/api/v1/spaces/${orphanId}/agents/${agId}`)
        .auth(firstTok, { type: 'bearer' })
        .expect(200);
      await ds().query(`UPDATE "space" SET "orphaned" = true WHERE id = $1`, [
        orphanId,
      ]);

      const spNormal = await request(t.url)
        .post('/api/v1/spaces')
        .auth(firstTok, { type: 'bearer' })
        .send({ title: activeTitle })
        .expect(201);
      const normalId = spNormal.body.id as string;

      // Security officer can see "Spaces" without management buttons.
      await offPage.getByTestId('nav-spaces').click();
      await offPage.getByTestId('spaces').waitFor();
      await offPage
        .getByTestId('spaces-orphaned')
        .locator('[data-value=true]')
        .click();
      await offPage
        .getByTestId('space-row')
        .filter({ hasText: activeTitle })
        .waitFor({ state: 'detached' });
      await offPage
        .getByTestId('space-row')
        .filter({ hasText: orphanTitle })
        .waitFor();
      await offPage
        .getByTestId('space-row')
        .filter({ hasText: orphanTitle })
        .click();
      await offPage.getByTestId('space-card').waitFor();
      await expect(
        offPage.getByTestId('space-members-list').textContent(),
      ).resolves.toContain(editor.email);
      await expect(
        offPage.getByTestId('space-agents-list').textContent(),
      ).resolves.toContain(agId);
      expect(await offPage.getByTestId('space-transfer-owner').count()).toBe(0);
      expect(await offPage.getByTestId('space-archive-btn').count()).toBe(0);

      // Admin with admin:spaces:manage reassigns the orphaned Space owner and archives the Space.
      await admPage.getByTestId('nav-spaces').click();
      await admPage.getByTestId('spaces').waitFor();
      await admPage
        .getByTestId('spaces-orphaned')
        .locator('[data-value=true]')
        .click();
      await admPage
        .getByTestId('space-row')
        .filter({ hasText: orphanTitle })
        .click();
      await admPage.getByTestId('space-card').waitFor();
      await admPage.getByTestId('space-card-orphaned').waitFor();

      await admPage.getByTestId('space-transfer-search').fill(nextOwner.email);
      await admPage
        .locator('[data-testid="space-transfer-select"]')
        .filter({ hasText: nextOwner.email })
        .waitFor();
      await admPage.getByTestId('space-transfer-select').click();
      await admPage
        .locator(
          `[data-testid="space-transfer-select-option"][data-value="${nextOwner.user.id}"]`,
        )
        .click();
      await admPage
        .getByTestId('space-transfer-reason')
        .fill('assign new owner');
      await admPage.getByTestId('space-transfer-submit').click();
      await admPage
        .getByTestId('space-card-orphaned')
        .waitFor({ state: 'detached' });
      await expect(
        admPage.getByTestId('space-owner').textContent(),
      ).resolves.toContain(nextOwner.email);

      await admPage.getByTestId('space-archive-btn').click();
      await admPage.getByTestId('confirm-reason').fill('ui archive test');
      await admPage.getByTestId('confirm-ok').click();
      await admPage.getByTestId('confirm').waitFor({ state: 'detached' });
      await admPage
        .getByTestId('space-card-status')
        .filter({ hasText: 'в архиве' })
        .waitFor();

      // Clean up created Spaces so subsequent checks are not polluted.
      await ds().query(`DELETE FROM "space" WHERE id = ANY($1)`, [
        [orphanId, normalId],
      ]);
    });

    it('generic-page-agent: бейджи системного агента и инструментов page.*, PlatformAgentView и заблокированный page.create@1 в конструкторе', async () => {
      const { u: admUser, page: admPage } = await admin();

      // 1. Agents list & card: page-builder has lock badge, no delete/publish, has stop & telemetry.
      await admPage.getByTestId('nav-agents').click();
      await admPage.getByTestId('agents').waitFor();
      const pbRow = admPage
        .getByTestId('agent-row')
        .filter({ hasText: 'page-builder' });
      await pbRow.waitFor();
      await pbRow.getByTestId('agent-system-badge').waitFor();
      expect(await pbRow.getByTestId('agent-delete').count()).toBe(0);

      await pbRow.click();
      await admPage.getByTestId('agent-card').waitFor();
      await admPage.getByTestId('agent-system-badge').waitFor();
      expect(await admPage.getByTestId('agent-card-delete').count()).toBe(0);
      expect(await admPage.getByTestId('version-publish').count()).toBe(0);
      await admPage.getByTestId('agent-stop').waitFor();
      await admPage.getByTestId('agent-tab-telemetry').waitFor();

      // 2. Open page-builder in builder -> PlatformAgentView (read-only, 7 skills, no adopt/publish/rollback).
      await admPage.getByTestId('agent-edit').click();
      await admPage.getByTestId('builder-platform').waitFor();
      await admPage.getByTestId('platform-agent-badge').waitFor();
      await admPage.getByTestId('platform-instructions').waitFor();
      expect(await admPage.getByTestId('platform-skill').count()).toBe(7);
      expect(await admPage.getByTestId('builder-adopt').count()).toBe(0);
      expect(await admPage.getByTestId('publish-open').count()).toBe(0);
      expect(await admPage.getByTestId('version-rollback').count()).toBe(0);

      // 3. Tools section: page.create@1 has platform badge, page.build@1 has system-only badge, risk & roles locked.
      await admPage.getByTestId('builder-back').click();
      await admPage.getByTestId('nav-tools').click();
      await admPage.getByTestId('tools').waitFor();
      const createRow = admPage.locator(
        '[data-testid="builtin-row"][data-tool="page.create@1"]',
      );
      await createRow.waitFor();
      await createRow.getByTestId('tool-platform-badge').waitFor();
      expect(await createRow.getByTestId('builtin-roles').count()).toBe(0);
      expect(
        await createRow
          .locator('[data-testid="builtin-risk"] button')
          .first()
          .isDisabled(),
      ).toBe(true);

      const buildRow = admPage.locator(
        '[data-testid="builtin-row"][data-tool="page.build@1"]',
      );
      await buildRow.waitFor();
      await buildRow.getByTestId('tool-system-only-badge').waitFor();
      expect(await buildRow.getByTestId('builtin-roles').count()).toBe(0);

      // 4. Custom agent in builder: page.create@1 checked & locked, systemOnly tools absent.
      const customId = await publishedAgent(admUser.user.id);
      await admPage.goto(
        `${adminUrl}/agents/${encodeURIComponent(customId)}/edit`,
      );
      await admPage.getByTestId('builder-adopt').click();
      await admPage.getByTestId('section-basics').waitFor();
      await admPage.getByTestId('bs-tools').click();
      const toolsSection = admPage.getByTestId('section-tools');
      await toolsSection.waitFor();
      const pageCreateCb = toolsSection.getByTestId('tool-page.create');
      await pageCreateCb.waitFor();
      expect(await pageCreateCb.isDisabled()).toBe(true);
      expect(
        await toolsSection.getByTestId('tool-page.write_files').count(),
      ).toBe(0);
    });

    it('docx-editor: все 4 платформенных инструмента (page.create@1, doc.create@1, doc.read@1, doc.edit@1) заблокированы в «Инструментах» и в Конструкторе без ложного «Стало опаснее»', async () => {
      // Register a selectable non-platform built-in tool so the «Встроенные» mass checkbox is active.
      const selectableTool = `util.${slug('pick')}`.slice(0, 30);
      const toolsSvc = t.app.get(ToolsService);
      await toolsSvc.register(
        {
          release: unique('console-docx'),
          tools: [
            {
              name: selectableTool,
              version: 1,
              queue: 'docs',
              description: 'Тестовый выбираемый инструмент',
            },
          ],
        },
        'test',
      );
      await toolsSvc.setRiskClass(selectableTool, 1, 'read', 'test');

      const { u: admUser, page: admPage } = await admin();

      // 1. Tools section: all 4 client-facing platform tools show badge «Предоставлен платформой», locked «чтение», no «Роли».
      await admPage.getByTestId('nav-tools').click();
      await admPage.getByTestId('tools').waitFor();
      for (const [key, expectedQueue] of [
        ['page.create@1', 'system'],
        ['doc.create@1', 'docs'],
        ['doc.read@1', 'docs'],
        ['doc.edit@1', 'docs'],
      ] as const) {
        const row = admPage.locator(
          `[data-testid="builtin-row"][data-tool="${key}"]`,
        );
        await row.waitFor();
        await row.getByTestId('tool-platform-badge').waitFor();
        expect(await row.innerText()).toContain(expectedQueue);
        expect(await row.getByTestId('builtin-roles').count()).toBe(0);
        const readBtn = row.locator(
          '[data-testid="builtin-risk"] button[data-value="read"]',
        );
        expect(await readBtn.isDisabled()).toBe(true);
        expect(await readBtn.getAttribute('aria-pressed')).toBe('true');
      }

      // 2. Custom agent in Agent Builder: all 4 platform tools checked & disabled, unaffected by mass checkbox, no «Стало опаснее».
      const customId = await publishedAgent(admUser.user.id);
      await admPage.goto(
        `${adminUrl}/agents/${encodeURIComponent(customId)}/edit`,
      );
      await admPage.getByTestId('builder-adopt').click();
      await admPage.getByTestId('section-basics').waitFor();
      await admPage.getByTestId('bs-tools').click();
      const toolsSection = admPage.getByTestId('section-tools');
      await toolsSection.waitFor();

      const platformNames = [
        'page.create',
        'doc.create',
        'doc.read',
        'doc.edit',
      ] as const;
      const assertAllPlatformLocked = async () => {
        for (const name of platformNames) {
          const cb = toolsSection.getByTestId(`tool-${name}`);
          await cb.waitFor();
          expect(await cb.isChecked()).toBe(true);
          expect(await cb.isDisabled()).toBe(true);
          const row = toolsSection
            .getByTestId('tool-row')
            .filter({ has: admPage.getByTestId(`tool-${name}`) });
          await row.getByTestId('tool-platform-badge').waitFor();
          expect(await row.getByTestId('tool-risk').innerText()).toContain(
            'чтение',
          );
          expect(await row.innerText()).toContain('без согласования');
        }
      };

      await assertAllPlatformLocked();

      // Toggle mass checkbox for «Встроенные» on and off: selectable tool toggles, all 4 platform tools stay checked & locked.
      const massCb = toolsSection.getByTestId('tool-group-registry');
      await massCb.waitFor();
      expect(await massCb.isDisabled()).toBe(false);
      await massCb.click();
      expect(
        await toolsSection.getByTestId(`tool-${selectableTool}`).isChecked(),
      ).toBe(true);
      await assertAllPlatformLocked();

      await massCb.click();
      expect(
        await toolsSection.getByTestId(`tool-${selectableTool}`).isChecked(),
      ).toBe(false);
      await assertAllPlatformLocked();

      // Diff panel shows NO «Стало опаснее» warning for the locked platform tools.
      await admPage.getByTestId('bt-diff').click();
      await admPage.getByTestId('dangers-empty').waitFor();
      expect(await admPage.getByTestId('dangers').count()).toBe(0);
    });
  });

  describe('token-quotas: управление квотами в админ-консоли', () => {
    afterEach(async () => {
      // Restore default quota_policy so other suites are unaffected.
      await ds().query(
        `UPDATE "quota_policy"
            SET "session_window_hours" = 5,
                "weekly_reset_day" = 1,
                "weekly_reset_hour" = 0,
                "timezone" = 'UTC',
                "input_weight" = 0.25,
                "cached_input_weight" = 0.05,
                "output_weight" = 1,
                "default_session_quota_units" = NULL,
                "default_weekly_quota_units" = NULL,
                "tenant_session_quota_units" = NULL,
                "tenant_weekly_quota_units" = NULL
          WHERE "id" = 1`,
      );
    });

    it('/settings/quotas: client-admin редактирует и сохраняет политику, security-officer видит read-only', async () => {
      const { page: admPage } = await admin();
      await admPage.getByTestId('nav-settings').click();
      await admPage.getByTestId('nav-settings-quotas').click();
      await admPage.getByTestId('quotas-settings').waitFor();

      await admPage.getByTestId('quota-session-hours').fill('6');
      await admPage.getByTestId('quota-timezone').fill('Europe/Moscow');
      await admPage.getByTestId('quota-default-session').fill('2500000');
      await admPage.getByTestId('quota-tenant-weekly').fill('100000000');
      await admPage.getByTestId('quota-policy-save').click();
      await admPage.getByTestId('quota-policy-msg').waitFor();

      // Reload page and confirm persistence.
      await admPage.goto(`${adminUrl}/settings/quotas`);
      await admPage.getByTestId('quotas-settings').waitFor();
      expect(
        await admPage.getByTestId('quota-session-hours').inputValue(),
      ).toBe('6');
      expect(await admPage.getByTestId('quota-timezone').inputValue()).toBe(
        'Europe/Moscow',
      );
      expect(
        await admPage.getByTestId('quota-default-session').inputValue(),
      ).toBe('2500000');

      // Security officer has admin:policy:read only -> read-only notice, no save button.
      const { page: offPage } = await officer();
      await offPage.goto(`${adminUrl}/settings/quotas`);
      await offPage.getByTestId('quotas-settings').waitFor();
      await offPage.getByTestId('quotas-readonly').waitFor();
      expect(await offPage.getByTestId('quota-policy-save').count()).toBe(0);
    });

    it('роли: редактирование лимитов запусков и возобновляемых квот роли', async () => {
      const testRole = await createRole(t, [], slug('qrole'));
      const { page } = await admin();
      await page.getByTestId('nav-roles').click();
      await page
        .getByTestId('role-row')
        .filter({ hasText: testRole.name })
        .click();
      await page.getByTestId('role-card').waitFor();

      await page.getByTestId('role-max-tokens').fill('600000');
      await page.getByTestId('role-session-quota').fill('1500000');
      await page.getByTestId('role-weekly-quota').fill('10000000');
      await page.getByTestId('role-limits-save').click();
      await page.getByTestId('role-msg').waitFor();

      const [saved] = await ds().query(
        `SELECT "maxTokens", "session_quota_units", "weekly_quota_units" FROM "role" WHERE id = $1`,
        [testRole.id],
      );
      expect(Number(saved.maxTokens)).toBe(600000);
      expect(Number(saved.session_quota_units)).toBe(1500000);
      expect(Number(saved.weekly_quota_units)).toBe(10000000);
    });

    it('департаменты и пользователи: бюджет подразделения, оверрайд, бонус и сброс окна', async () => {
      const parentName = `HQ-${slug('p')}`;
      const childName = `R&D-${slug('c')}`;
      const parent = await ds().getRepository(Department).save({
        name: parentName,
        source: 'manual',
        parentId: null,
        ancestors: [],
        sessionQuotaUnits: '2000000',
        weeklyQuotaUnits: '10000000',
      });
      await ds().query(`UPDATE departments SET ancestors = $1 WHERE id = $2`, [
        [parent.id],
        parent.id,
      ]);
      const child = await ds()
        .getRepository(Department)
        .save({
          name: childName,
          source: 'manual',
          parentId: parent.id,
          ancestors: [parent.id],
        });
      await ds().query(`UPDATE departments SET ancestors = $1 WHERE id = $2`, [
        [parent.id, child.id],
        child.id,
      ]);
      const emp = await userWith('employee');
      await ds().query(`UPDATE "user" SET "departmentId" = $1 WHERE id = $2`, [
        child.id,
        emp.user.id,
      ]);

      const { page } = await admin();
      // 1. Department card: ancestor budget shown, edit own budget, grant bonus, reset session window.
      await page.getByTestId('nav-departments').click();
      await page
        .getByTestId('department-row')
        .filter({ hasText: childName })
        .click();
      await page.getByTestId('department-quotas').waitFor();
      await page.getByTestId('dept-quota-ancestors').waitFor();

      await page.getByTestId('dept-session-quota').fill('500000');
      await page.getByTestId('dept-weekly-quota').fill('3000000');
      await page.getByTestId('dept-quotas-save').click();
      await page.getByTestId('dept-quotas-msg').waitFor();

      await page.getByTestId('dept-quota-bonus').click();
      await page.getByTestId('bonus-dialog').waitFor();
      await page.getByTestId('bonus-units').fill('100000');
      await page.getByTestId('bonus-reason').fill('quarterly launch');
      await page.getByTestId('bonus-ok').click();
      await page.getByTestId('bonus-dialog').waitFor({ state: 'detached' });
      await expect(
        page.getByTestId('dept-quota-session-bar').textContent(),
      ).resolves.toContain('600');

      await page.getByTestId('dept-quota-reset').click();
      await page.getByTestId('confirm-reason').fill('reset dept test');
      await page.getByTestId('confirm-ok').click();
      await page.getByTestId('confirm').waitFor({ state: 'detached' });

      // 2. User card: shows quotas + department budget, override CRUD, bonus and reset.
      await openUser(page, emp.email);
      await page.getByTestId('user-quotas').waitFor();
      await page.getByTestId('user-quota-dept').waitFor();

      await page.getByTestId('user-override-session').fill('900000');
      await page.getByTestId('user-override-note').fill('VIP analyst');
      await page.getByTestId('user-override-save').click();
      await page.getByTestId('user-quota-override-badge').waitFor();

      await page.getByTestId('user-quota-bonus').click();
      await page.getByTestId('bonus-units').fill('50000');
      await page.getByTestId('bonus-reason').fill('urgent report');
      await page.getByTestId('bonus-ok').click();
      await page.getByTestId('bonus-dialog').waitFor({ state: 'detached' });
      await expect(
        page.getByTestId('user-quota-session-bar').textContent(),
      ).resolves.toContain('950');

      await page.getByTestId('user-quota-reset').click();
      await page.getByTestId('confirm-reason').fill('reset user test');
      await page.getByTestId('confirm-ok').click();
      await page.getByTestId('confirm').waitFor({ state: 'detached' });

      await page.getByTestId('user-override-delete').click();
      await page
        .getByTestId('user-quota-override-badge')
        .waitFor({ state: 'detached' });
    });

    it('подключения LLM: сохранение costMultiplier у модели', async () => {
      const connId = slug('qllm');
      const { page } = await admin();
      await page.getByTestId('nav-settings').click();
      await page.getByTestId('nav-settings-llm').click();
      await page.getByTestId('llm-settings').waitFor();

      await page.getByTestId('llm-add').click();
      await page.getByTestId('llm-form').waitFor();
      await page.getByTestId('llm-title').fill('Quota LLM');
      await page.getByTestId('llm-id').fill(connId);
      await page.getByTestId('llm-url').fill('http://127.0.0.1:11434/v1');
      await page.getByTestId('llm-model-manual').fill('claude-opus');
      await page.getByTestId('llm-model-add').click();

      const multInput = page.getByTestId('llm-model-multiplier-claude-opus');
      await multInput.waitFor();
      await multInput.fill('3.5');
      await page.getByTestId('llm-save').click();
      await page.getByTestId('llm-msg').waitFor();

      // Re-open connection and verify multiplier round-tripped from DB.
      await page.getByTestId('llm-row').filter({ hasText: connId }).click();
      await page.getByTestId('llm-form').waitFor();
      expect(
        await page.getByTestId('llm-model-multiplier-claude-opus').inputValue(),
      ).toBe('3.5');

      // Clean up test LLM connection.
      await ds().query(`DELETE FROM "llm_connection" WHERE id = $1`, [connId]);
    });
  });
});
