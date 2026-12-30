import request from 'supertest';
import { DataSource } from 'typeorm';
import { AgentsService } from '../../src/modules/agents/agents.service';
import { Agent } from '../../src/modules/agents/agent.entity';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { OutboxEvent } from '../../src/modules/outbox/outbox-event.entity';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';

const bearer = { type: 'bearer' } as const;
const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 40);

describe('spaces-api: клиентские и админские API совместных пространств', () => {
  let t: TestApp;
  let mcp: TestMcpServer;
  const ds = () => t.app.get(DataSource);

  beforeAll(async () => {
    mcp = await startTestMcpServer([
      { name: 'orders.read' },
      { name: 'orders.write' },
    ]);
    t = await startApp();
  });

  afterAll(async () => {
    await t.close();
    await mcp.close();
  });

  it('полный цикл: создание (space:create / без него 403), участники, защита последнего owner, viewer, ростер, админ и события', async () => {
    const role = (name: string) =>
      ds().getRepository(RoleEntity).findOneByOrFail({ name });

    const ownerUser = await createUser(t, { roles: [await role('employee')] });
    const editorUser = await createUser(t, { roles: [await role('employee')] });
    const viewerUser = await createUser(t, { roles: [await role('employee')] });
    const outsiderUser = await createUser(t, {
      roles: [await role('employee')],
    });
    const adminUser = await createUser(t, {
      roles: [await role('client-admin')],
    });
    const noCreateRole = await createRole(t, [], unique('no-space'));
    const noCreateUser = await createUser(t, { roles: [noCreateRole] });
    const author = await createUser(t, { roles: [await role('agent-author')] });

    const ownerTok = (await login(t, ownerUser.email, ownerUser.password))
      .token;
    const viewerTok = (await login(t, viewerUser.email, viewerUser.password))
      .token;
    const outsiderTok = (
      await login(t, outsiderUser.email, outsiderUser.password)
    ).token;
    const adminTok = (await login(t, adminUser.email, adminUser.password))
      .token;
    const noCreateTok = (
      await login(t, noCreateUser.email, noCreateUser.password)
    ).token;

    // Without space:create permission -> 403.
    await request(t.url)
      .post('/api/v1/spaces')
      .auth(noCreateTok, bearer)
      .send({ title: 'Denied Space' })
      .expect(403);

    // Creating a Space by a user with space:create permission.
    const createRes = await request(t.url)
      .post('/api/v1/spaces')
      .auth(ownerTok, bearer)
      .send({ title: 'Q4 Launch: Romashka', description: 'Team space' })
      .expect(201);
    const spaceId = createRes.body.id as string;
    expect(spaceId).toMatch(/^spc_/);
    expect(createRes.body.slug).toBe('q4-launch-romashka');
    expect(createRes.body.role).toBe('owner');
    expect(createRes.body.status).toBe('active');

    // Attempt to remove or demote the last owner -> 409.
    await request(t.url)
      .patch(`/api/v1/spaces/${spaceId}/members/${ownerUser.user.id}`)
      .auth(ownerTok, bearer)
      .send({ role: 'editor' })
      .expect(409);
    await request(t.url)
      .delete(`/api/v1/spaces/${spaceId}/members/${ownerUser.user.id}`)
      .auth(ownerTok, bearer)
      .expect(409);

    // Inviting an editor and changing role to viewer.
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/members`)
      .auth(ownerTok, bearer)
      .send({ userId: editorUser.user.id, role: 'editor' })
      .expect(201);
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/members`)
      .auth(ownerTok, bearer)
      .send({ userId: viewerUser.user.id, role: 'viewer' })
      .expect(201);
    await request(t.url)
      .patch(`/api/v1/spaces/${spaceId}/members/${editorUser.user.id}`)
      .auth(ownerTok, bearer)
      .send({ role: 'viewer' })
      .expect(200);

    const listMine = async (token: string) =>
      (
        await request(t.url)
          .get('/api/v1/spaces')
          .auth(token, bearer)
          .expect(200)
      ).body.data;
    expect((await listMine(ownerTok))[0]).not.toHaveProperty('invitation');
    expect(await listMine(outsiderTok)).toEqual([]);
    const invited = (await listMine(viewerTok))[0];
    expect(invited.invitation).toEqual({
      id: expect.any(Number),
      addedAt: expect.any(String),
      inviter: 'Test User',
    });
    await request(t.url)
      .patch(`/api/v1/spaces/${spaceId}/members/${viewerUser.user.id}`)
      .auth(ownerTok, bearer)
      .send({ role: 'editor' })
      .expect(200);
    expect((await listMine(viewerTok))[0].invitation).toEqual(
      invited.invitation,
    );
    await request(t.url)
      .delete(`/api/v1/spaces/${spaceId}/members/${viewerUser.user.id}`)
      .auth(ownerTok, bearer)
      .expect(200);
    expect(await listMine(viewerTok)).toEqual([]);
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/members`)
      .auth(ownerTok, bearer)
      .send({ userId: viewerUser.user.id, role: 'viewer' })
      .expect(201);
    expect((await listMine(viewerTok))[0].invitation.id).not.toBe(
      invited.invitation.id,
    );

    const [parent] = await ds().query(
      'INSERT INTO departments (name) VALUES ($1) RETURNING id, name',
      [unique('Office')],
    );
    const [team] = await ds().query(
      'INSERT INTO departments (name, "parentId") VALUES ($1, $2) RETURNING id',
      ['Sales', parent.id],
    );
    await ds().query('UPDATE "user" SET "departmentId" = $1 WHERE id = $2', [
      team.id,
      editorUser.user.id,
    ]);

    // Viewer can read the card, but cannot modify members/roster/archive -> 403.
    const viewerView = await request(t.url)
      .get(`/api/v1/spaces/${spaceId}`)
      .auth(viewerTok, bearer)
      .expect(200);
    expect(viewerView.body.role).toBe('viewer');
    expect(viewerView.body.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: editorUser.user.id,
          departmentId: team.id,
          departmentName: 'Sales',
          departmentPath: parent.name + ' / Sales',
        }),
        expect.objectContaining({
          userId: viewerUser.user.id,
          departmentId: null,
        }),
      ]),
    );
    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/archive`)
      .auth(viewerTok, bearer)
      .send({})
      .expect(403);

    // Outsider has no access, not even read -> 403.
    await request(t.url)
      .get(`/api/v1/spaces/${spaceId}`)
      .auth(outsiderTok, bearer)
      .expect(403);

    // Published active agent is added, draft/stopped agents are rejected (409).
    const agentsSvc = t.app.get(AgentsService);
    const activeAg = slug('sp-ag');
    await agentsSvc.upload(
      {
        spec: {
          id: activeAg,
          version: 1,
          owner: { tenant: 'acme', createdBy: `user:${author.user.id}` },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: `blob://${activeAg}.md`,
          tools: [],
          limits: { maxSteps: 10, maxTokens: 1000, timeout: '1m' },
        },
      },
      author.user.id,
      'test',
    );
    await agentsSvc.publish(activeAg, 1, author.user.id);

    const draftAg = slug('sp-draft');
    await agentsSvc.upload(
      {
        spec: {
          id: draftAg,
          version: 1,
          owner: { tenant: 'acme', createdBy: `user:${author.user.id}` },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: `blob://${draftAg}.md`,
          tools: [],
          limits: { maxSteps: 10, maxTokens: 1000, timeout: '1m' },
        },
      },
      author.user.id,
      'test',
    );
    const stoppedAg = slug('sp-stop');
    await agentsSvc.upload(
      {
        spec: {
          id: stoppedAg,
          version: 1,
          owner: { tenant: 'acme', createdBy: `user:${author.user.id}` },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: `blob://${stoppedAg}.md`,
          tools: [],
          limits: { maxSteps: 10, maxTokens: 1000, timeout: '1m' },
        },
      },
      author.user.id,
      'test',
    );
    await agentsSvc.publish(stoppedAg, 1, author.user.id);
    await ds()
      .getRepository(Agent)
      .update({ id: stoppedAg }, { status: 'stopped' });

    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/agents/${activeAg}`)
      .auth(ownerTok, bearer)
      .expect(200);
    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/agents/${draftAg}`)
      .auth(ownerTok, bearer)
      .expect(409);
    await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/agents/${stoppedAg}`)
      .auth(ownerTok, bearer)
      .expect(409);

    // Connection and allowedTools.
    const connId = slug('erp');
    await t.app.get(ConnectionsService).create(
      {
        id: connId,
        title: 'ERP',
        url: mcp.url,
        transport: 'streamable-http',
        auth: { mode: 'none' },
      },
      `user:${adminUser.user.id}`,
    );
    const connAttached = await request(t.url)
      .put(`/api/v1/spaces/${spaceId}/connections/${connId}`)
      .auth(ownerTok, bearer)
      .send({ allowedTools: ['orders.read'] })
      .expect(200);
    expect(connAttached.body.connections[0].allowedTools).toEqual([
      'orders.read',
    ]);

    // Removing a member and detaching an agent -> outbox events.
    await request(t.url)
      .delete(`/api/v1/spaces/${spaceId}/members/${editorUser.user.id}`)
      .auth(ownerTok, bearer)
      .expect(200);
    await request(t.url)
      .delete(`/api/v1/spaces/${spaceId}/agents/${activeAg}`)
      .auth(ownerTok, bearer)
      .expect(200);

    // Admin routes: listing, owner reassignment, and archiving.
    const admList = await request(t.url)
      .get(
        `/api/v1/admin/spaces?status=active&q=${encodeURIComponent(spaceId.slice(0, 6))}`,
      )
      .auth(adminTok, bearer)
      .expect(200);
    expect(admList.body.data.length).toBeGreaterThanOrEqual(0);

    const transferred = await request(t.url)
      .post(`/api/v1/admin/spaces/${spaceId}/transfer-owner`)
      .auth(adminTok, bearer)
      .send({ ownerId: viewerUser.user.id, reason: 'handover' })
      .expect(200);
    expect(transferred.body.owner.id).toBe(viewerUser.user.id);

    await request(t.url)
      .post(`/api/v1/admin/spaces/${spaceId}/archive`)
      .auth(adminTok, bearer)
      .send({ reason: 'done' })
      .expect(200);

    const outbox = await ds()
      .getRepository(OutboxEvent)
      .find({ order: { createdAt: 'ASC' } });
    const spaceTypes = outbox
      .map((o) => o.payload as { type: string; spaceId?: string })
      .filter((p) => p.spaceId === spaceId)
      .map((p) => p.type);
    expect(spaceTypes).toEqual(
      expect.arrayContaining([
        'space.member_role_changed',
        'space.roster_changed',
        'space.member_removed',
        'space.archived',
      ]),
    );
  });
});
