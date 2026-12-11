import request from 'supertest';
import { DataSource } from 'typeorm';
import { CortexEvent } from '@megabrain/contracts/cortex';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { User } from '../../src/modules/users/entities/user.entity';
import { OutboxEvent } from '../../src/modules/outbox/outbox-event.entity';
import { StatusEnum } from '../../src/modules/statuses/statuses.enum';
import { Agent } from '../../src/modules/agents/agent.entity';
import { AgentsService } from '../../src/modules/agents/agents.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { PolicyVersionService } from '../../src/modules/policy/policy-version.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { DESKTOP, tokenRequest } from '../utils/oauth';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';

const bearer = { type: 'bearer' } as const;
const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-');

describe('группа 9: экстренное отключение', () => {
  let t: TestApp;
  let mcp: TestMcpServer;
  let officer: string;
  let admin: string;
  let employee: string;
  let rt: string;
  let authorId: number;

  const ds = () => t.app.get(DataSource);
  const role = (name: string) =>
    ds().getRepository(RoleEntity).findOneByOrFail({ name });
  const tokenOf = async (roleName: string) => {
    const u = await createUser(t, { roles: [await role(roleName)] });
    return (await login(t, u.email, u.password)).token;
  };
  const events = async (pred: (e: CortexEvent) => boolean) =>
    (
      await ds()
        .getRepository(OutboxEvent)
        .find({ order: { createdAt: 'ASC' } })
    )
      .map((e) => e.payload as unknown as CortexEvent)
      .filter(pred);
  const audit = (subjectType: string, subjectId: string, token = admin) =>
    request(t.url)
      .get(
        `/api/v1/audit?subjectType=${subjectType}&subjectId=${encodeURIComponent(subjectId)}`,
      )
      .auth(token, bearer);
  const post = (path: string, token: string, body: object = {}) =>
    request(t.url).post(`/api/v1${path}`).auth(token, bearer).send(body);
  const publishedAgent = async () => {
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
    mcp = await startTestMcpServer([{ name: 'stock.get' }]);
    t = await startApp();
    officer = await tokenOf('security-officer');
    admin = await tokenOf('client-admin');
    employee = await tokenOf('employee');
    authorId = (await createUser(t, { roles: [await role('agent-author')] }))
      .user.id;
    rt = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('rt'), ['internal:runtime'])
    ).token;
  });
  afterAll(async () => {
    await t.close();
    await mcp.close();
  });

  describe('9.2 отключение и включение пользователя', () => {
    it('статус, событие, устройства, отказ во входе, запись аудита, обратное включение', async () => {
      const u = await createUser(t, { roles: [await role('employee')] });
      const { token } = await login(t, u.email, u.password);
      const devices = [unique('dev'), unique('dev')];
      const sessions = [] as { refresh_token: string }[];
      for (const d of devices) {
        const r = await request(t.url)
          .post('/api/v1/me/devices')
          .auth(token, bearer)
          .send({ deviceId: d, name: d, platform: 'linux' });
        sessions.push(r.body.session);
      }
      const pv = await t.app.get(PolicyVersionService).current();
      const r = await post(`/users/${u.user.id}/disable`, officer, {
        reason: 'утечка пароля',
      });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({
        id: `user:${u.user.id}`,
        status: 'disabled',
        devicesRevoked: 2,
      });
      const saved = await ds()
        .getRepository(User)
        .findOneOrFail({
          where: { id: u.user.id },
          relations: { status: true },
        });
      expect(saved.status?.id).toBe(StatusEnum.inactive);
      const ev = await events(
        (e) => e.type === 'user.disabled' && e.userId === `user:${u.user.id}`,
      );
      expect(ev).toHaveLength(1);
      expect(ev[0].pv).toBeGreaterThan(pv);
      const devs = await ds().query(
        `SELECT status FROM device WHERE "deviceId" = ANY($1)`,
        [devices],
      );
      expect(devs.map((d: { status: string }) => d.status)).toEqual([
        'revoked',
        'revoked',
      ]);
      for (const [i, s] of sessions.entries()) {
        const refresh = await tokenRequest(t, {
          grant_type: 'refresh_token',
          refresh_token: s.refresh_token,
          client_id: DESKTOP.clientId,
          device_id: devices[i],
        });
        expect(refresh.status).toBeGreaterThanOrEqual(400);
      }
      await expect(login(t, u.email, u.password)).rejects.toThrow();

      const log = await audit('user', `user:${u.user.id}`);
      expect(log.status).toBe(200);
      expect(log.body.data[0]).toMatchObject({
        action: 'user.disable',
        reason: 'утечка пароля',
        actor: expect.stringMatching(/^user:/),
      });

      const back = await post(`/users/${u.user.id}/enable`, admin, {
        reason: 'пароль сменён',
      });
      expect(back.body.status).toBe('active');
      expect((await login(t, u.email, u.password)).token).toBeTruthy();
      const enabled = await events(
        (e) => e.type === 'user.enabled' && e.userId === `user:${u.user.id}`,
      );
      expect(enabled).toHaveLength(1);
      expect(enabled[0].pv).toBeGreaterThan(ev[0].pv);
    });

    it('без права — отказ, статус не меняется', async () => {
      const u = await createUser(t, { roles: [await role('employee')] });
      expect((await post(`/users/${u.user.id}/disable`, employee)).status).toBe(
        403,
      );
      const saved = await ds()
        .getRepository(User)
        .findOneOrFail({
          where: { id: u.user.id },
          relations: { status: true },
        });
      expect(saved.status?.id).toBe(StatusEnum.active);
    });
  });

  describe('9.3 остановка и включение агента', () => {
    it('статус, событие, версии и указатель не изменились; запись с основанием', async () => {
      const id = await publishedAgent();
      const before = await ds().query(
        `SELECT version, spec FROM agent_version WHERE "agentId" = $1`,
        [id],
      );
      const r = await post(`/agents/${id}/stop`, officer, {
        reason: 'шлёт письма клиентам',
      });
      expect(r.body).toEqual({ id, status: 'stopped', currentVersion: 1 });
      const ev = await events(
        (e) => e.type === 'agent.stopped' && e.agentId === id,
      );
      expect(ev).toHaveLength(1);
      expect(Object.keys(ev[0]).sort()).toEqual([
        'agentId',
        'id',
        'pv',
        'tenant',
        'time',
        'type',
      ]);
      expect(
        await ds().query(
          `SELECT version, spec FROM agent_version WHERE "agentId" = $1`,
          [id],
        ),
      ).toEqual(before);
      expect(
        (await ds().getRepository(Agent).findOneByOrFail({ id }))
          .currentVersion,
      ).toBe(1);
      expect((await audit('agent', id)).body.data[0]).toMatchObject({
        action: 'agent.stop',
        reason: 'шлёт письма клиентам',
      });
      expect((await post(`/agents/${id}/resume`, officer)).body.status).toBe(
        'active',
      );
      expect(
        await events((e) => e.type === 'agent.resumed' && e.agentId === id),
      ).toHaveLength(1);
      expect((await post(`/agents/${id}/stop`, employee)).status).toBe(403);
    });
  });

  describe('9.3a закрытие подключения', () => {
    it('событие, инструменты не в правах, повторное открытие без перенастройки, без права — отказ', async () => {
      const conn = slug('c').slice(0, 50);
      const svc = t.app.get(ConnectionsService);
      await svc.create(
        {
          id: conn,
          url: mcp.url,
          transport: 'streamable-http',
          auth: { mode: 'none' },
        },
        'test',
      );
      await svc.refreshTools(conn, 'test');
      await svc.setRiskClass(conn, 'stock.get', 'read', 'test');
      const granted = [`connection:use:${conn}:stock.get`];
      const ref = [`mcp:${conn}/stock.get`];
      expect(await svc.availableTo(granted, ref)).toHaveLength(1);

      expect((await post(`/connections/${conn}/close`, employee)).status).toBe(
        403,
      );
      expect(
        await events(
          (e) =>
            e.type === 'connection.closed' && e.connectionId === `mcp:${conn}`,
        ),
      ).toHaveLength(0);

      expect(
        (
          await post(`/connections/${conn}/close`, officer, {
            reason: 'компрометация',
          })
        ).body.status,
      ).toBe('closed');
      const ev = await events(
        (e) =>
          e.type === 'connection.closed' && e.connectionId === `mcp:${conn}`,
      );
      expect(ev).toHaveLength(1);
      expect(ev[0].tenant).toBe(process.env.CORTEX_TENANT);
      expect(await svc.availableTo(granted, ref)).toEqual([]);
      const info = await request(t.url)
        .get(`/internal/v1/connections/mcp%3A${conn}`)
        .set('Authorization', `Bearer ${rt}`);
      expect(info.body.status).toBe('closed');

      await post(`/connections/${conn}/open`, admin).expect(200);
      expect(await svc.availableTo(granted, ref)).toEqual([
        { ref: ref[0], riskClass: 'read' },
      ]);
      expect(
        await events(
          (e) =>
            e.type === 'connection.opened' && e.connectionId === `mcp:${conn}`,
        ),
      ).toHaveLength(1);
    });
  });

  describe('9.4 отказ в полномочиях после отключения', () => {
    it('новый запуск остановленного агента и продление отключённого пользователя отклонены', async () => {
      const id = await publishedAgent();
      const r = await createRole(t);
      await t.app
        .get(AuthzService)
        .setRolePermissions(r.id, [`agent:run:${id}`]);
      const u = await createUser(t, { roles: [await role('employee'), r] });
      const runId = slug('run');
      const internal = (path: string, body: object) =>
        request(t.url)
          .post(`/internal/v1${path}`)
          .set('Authorization', `Bearer ${rt}`)
          .send(body);
      const first = await internal('/runs', {
        runId,
        userId: `user:${u.user.id}`,
        agentId: id,
        version: 1,
      });
      expect(first.status).toBe(200);
      await post(`/agents/${id}/stop`, officer);
      const stopped = await internal('/runs', {
        runId: slug('run'),
        userId: `user:${u.user.id}`,
        agentId: id,
        version: 1,
      });
      expect([stopped.status, stopped.body.code]).toEqual([
        403,
        'agent_stopped',
      ]);
      await post(`/agents/${id}/resume`, officer);
      await post(`/users/${u.user.id}/disable`, officer);
      const renew = await internal(`/runs/${runId}/renew`, {
        token: first.body.token,
      });
      expect([renew.status, renew.body.code]).toEqual([403, 'user_disabled']);
    });
  });

  describe('9.5 событие при изменении ролей', () => {
    it('снятие роли даёт user.roles_changed с новой версией политики', async () => {
      const u = await createUser(t, {
        roles: [await role('employee'), await role('unit-head')],
      });
      const pv = await t.app.get(PolicyVersionService).current();
      const res = await request(t.url)
        .patch(`/api/v1/users/${u.user.id}`)
        .auth(admin, bearer)
        .send({ roles: [{ id: (await role('employee')).id }] });
      expect(res.status).toBe(200);
      const ev = await events(
        (e) =>
          e.type === 'user.roles_changed' && e.userId === `user:${u.user.id}`,
      );
      expect(ev).toHaveLength(1);
      expect(ev[0].pv).toBeGreaterThan(pv);
    });
  });

  it('9.6 журнал отключений читает администратор, сотрудник — нет', async () => {
    const id = await publishedAgent();
    await post(`/agents/${id}/stop`, officer, { reason: 'проверка' });
    expect((await audit('agent', id, admin)).body.data[0]).toMatchObject({
      action: 'agent.stop',
      subjectId: id,
    });
    expect((await audit('agent', id, employee)).status).toBe(403);
  });

  describe('generic-page-agent: экстренная остановка системного агента page-builder', () => {
    it('останавливает и возобновляет page-builder: событие в outbox, 403 agent_stopped, снятие/возврат page.create@1 при renew', async () => {
      const parentId = await publishedAgent();
      const r = await createRole(t);
      await t.app
        .get(AuthzService)
        .setRolePermissions(r.id, [`agent:run:${parentId}`]);
      const u = await createUser(t, { roles: [await role('employee'), r] });
      const pb = await ds()
        .getRepository(Agent)
        .findOneByOrFail({ id: 'page-builder' });
      const internal = (path: string, body: object) =>
        request(t.url)
          .post(`/internal/v1${path}`)
          .set('Authorization', `Bearer ${rt}`)
          .send(body);

      const parentRunId = slug('run-pb-stop-parent');
      const parentAuth = await internal('/runs', {
        runId: parentRunId,
        userId: `user:${u.user.id}`,
        agentId: parentId,
        version: 1,
        clientFacing: true,
      }).expect(200);

      const pv = await t.app.get(PolicyVersionService).current();
      const stopped = await post('/agents/page-builder/stop', officer, {
        reason: 'инцидент песочницы',
      });
      expect(stopped.status).toBe(200);
      expect(stopped.body.status).toBe('stopped');

      try {
        expect(await t.app.get(PolicyVersionService).current()).toBeGreaterThan(
          pv,
        );
        const stopEv = await events(
          (e) => e.type === 'agent.stopped' && e.agentId === 'page-builder',
        );
        expect(stopEv.length).toBeGreaterThanOrEqual(1);

        // New page-builder run -> 403 agent_stopped.
        const blocked = await internal('/runs', {
          runId: slug('run-pb-blocked'),
          userId: `user:${u.user.id}`,
          agentId: 'page-builder',
          version: pb.currentVersion!,
          parentRunId,
        });
        expect([blocked.status, blocked.body.code]).toEqual([
          403,
          'agent_stopped',
        ]);

        // Renewing client-facing parent strips page.create@1 and can_run_agents.
        const renewedStopped = await internal(`/runs/${parentRunId}/renew`, {
          token: parentAuth.body.token,
        }).expect(200);
        const stoppedClaims = JSON.parse(
          Buffer.from(
            (renewedStopped.body.token as string).split('.')[1],
            'base64url',
          ).toString('utf8'),
        );
        expect(
          (stoppedClaims.tools ?? []).some(
            (x: { key: string }) => x.key === 'page.create@1',
          ),
        ).toBe(false);
        expect(stoppedClaims.can_run_agents).toBeUndefined();

        // Resume restores page.create@1 on renew and emits agent.resumed.
        const resumed = await post('/agents/page-builder/resume', officer, {
          reason: 'инцидент закрыт',
        });
        expect(resumed.status).toBe(200);
        expect(resumed.body.status).toBe('active');
        const resumeEv = await events(
          (e) => e.type === 'agent.resumed' && e.agentId === 'page-builder',
        );
        expect(resumeEv.length).toBeGreaterThanOrEqual(1);

        const renewedActive = await internal(`/runs/${parentRunId}/renew`, {
          token: renewedStopped.body.token,
        }).expect(200);
        const activeClaims = JSON.parse(
          Buffer.from(
            (renewedActive.body.token as string).split('.')[1],
            'base64url',
          ).toString('utf8'),
        );
        expect(
          (activeClaims.tools ?? []).some(
            (x: { key: string }) => x.key === 'page.create@1',
          ),
        ).toBe(true);
        expect(activeClaims.can_run_agents).toEqual(['page-builder']);
      } finally {
        await post('/agents/page-builder/resume', admin, {
          reason: 'cleanup',
        });
      }
    });
  });
});
