import request from 'supertest';
import { DataSource } from 'typeorm';
import { CAPABILITY_TOKEN_AUDIENCE } from '@megabrain/contracts/cortex';
import { KeysService } from '../../src/modules/keys/keys.service';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { StatusEnum } from '../../src/modules/statuses/statuses.enum';
import { createUser, login, startApp, TestApp, unique } from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('spaces-internal: внутренний API /internal/v1/spaces и /internal/v1/users/:id/spaces', () => {
  let t: TestApp;
  let rtToken: string;
  const ds = () => t.app.get(DataSource);

  beforeAll(async () => {
    t = await startApp();
    rtToken = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('sp-rt'), ['internal:runtime'])
    ).token;
  });

  afterAll(() => t.close());

  it('возвращает метаданные Space, подписывает ES256 spaceToken для участника и отказывает постороннему', async () => {
    const empRole = await ds()
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'employee' });
    const owner = await createUser(t, { roles: [empRole] });
    const editor = await createUser(t, { roles: [empRole] });
    const outsider = await createUser(t, { roles: [empRole] });
    const ownerJwt = (await login(t, owner.email, owner.password)).token;

    const created = await request(t.url)
      .post('/api/v1/spaces')
      .auth(ownerJwt, bearer)
      .send({ title: 'Internal Space Check' })
      .expect(201);
    const spaceId = created.body.id as string;

    await request(t.url)
      .post(`/api/v1/spaces/${spaceId}/members`)
      .auth(ownerJwt, bearer)
      .send({ userId: editor.user.id, role: 'editor' })
      .expect(201);

    // Without service account -> 401.
    await request(t.url).get(`/internal/v1/spaces/${spaceId}`).expect(401);

    // GET /internal/v1/spaces/:id
    const spaceRes = await request(t.url)
      .get(`/internal/v1/spaces/${spaceId}`)
      .auth(rtToken, bearer)
      .expect(200);
    expect(spaceRes.body).toMatchObject({
      id: spaceId,
      tenant: 'acme',
      title: 'Internal Space Check',
      status: 'active',
      agents: [],
      connections: [],
    });

    await request(t.url)
      .get('/internal/v1/spaces/spc_missing')
      .auth(rtToken, bearer)
      .expect(404);

    // GET /internal/v1/spaces/:id/members/:userId -> ES256 spaceToken
    const memberRes = await request(t.url)
      .get(`/internal/v1/spaces/${spaceId}/members/user:${editor.user.id}`)
      .auth(rtToken, bearer)
      .expect(200);
    expect(memberRes.body).toMatchObject({
      spaceId,
      userId: `user:${editor.user.id}`,
      role: 'editor',
    });
    const claims = await t.app
      .get(KeysService)
      .verify<Record<string, unknown>>('capability', memberRes.body.spaceToken);
    expect(claims).toMatchObject({
      aud: CAPABILITY_TOKEN_AUDIENCE,
      sub: `user:${editor.user.id}`,
      tenant: 'acme',
      space_id: `shared:${spaceId}`,
      space_role: 'editor',
    });

    // Outsider -> 403.
    await request(t.url)
      .get(`/internal/v1/spaces/${spaceId}/members/user:${outsider.user.id}`)
      .auth(rtToken, bearer)
      .expect(403);

    // Disabled member -> 403.
    await ds().query(`UPDATE "user" SET "statusId" = $1 WHERE id = $2`, [
      StatusEnum.inactive,
      editor.user.id,
    ]);
    await request(t.url)
      .get(`/internal/v1/spaces/${spaceId}/members/user:${editor.user.id}`)
      .auth(rtToken, bearer)
      .expect(403);

    // GET /internal/v1/users/:userId/spaces
    const userSpaces = await request(t.url)
      .get(`/internal/v1/users/user:${owner.user.id}/spaces`)
      .auth(rtToken, bearer)
      .expect(200);
    expect(userSpaces.body.spaces).toEqual([
      {
        id: spaceId,
        slug: created.body.slug,
        title: 'Internal Space Check',
        description: '',
        role: 'owner',
        status: 'active',
      },
    ]);

    await request(t.url)
      .get('/internal/v1/users/user:99999999/spaces')
      .auth(rtToken, bearer)
      .expect(404);
  });

  it('workspace-search-metadata: Получение списка Spaces с полями slug и description и сохранение статусов active/archived', async () => {
    const empRole = await ds()
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'employee' });
    const member = await createUser(t, { roles: [empRole] });
    const other = await createUser(t, { roles: [empRole] });
    const memberJwt = (await login(t, member.email, member.password)).token;
    const otherJwt = (await login(t, other.email, other.password)).token;

    const withDesc = await request(t.url)
      .post('/api/v1/spaces')
      .auth(memberJwt, bearer)
      .send({
        title: 'Quarterly Sales Planning',
        description: 'Revenue forecasts and Q2 executive decks',
      })
      .expect(201);

    const withoutDesc = await request(t.url)
      .post('/api/v1/spaces')
      .auth(memberJwt, bearer)
      .send({ title: 'No Description Space' })
      .expect(201);

    const archived = await request(t.url)
      .post('/api/v1/spaces')
      .auth(memberJwt, bearer)
      .send({
        title: 'Old FY25 Space',
        description: 'Archived planning space',
      })
      .expect(201);
    await request(t.url)
      .post(`/api/v1/spaces/${archived.body.id}/archive`)
      .auth(memberJwt, bearer)
      .expect(200);

    // Foreign space owned by another user must never leak into member's list.
    const foreign = await request(t.url)
      .post('/api/v1/spaces')
      .auth(otherJwt, bearer)
      .send({ title: 'Secret Foreign Space', description: 'Top secret' })
      .expect(201);

    const res = await request(t.url)
      .get(`/internal/v1/users/user:${member.user.id}/spaces`)
      .auth(rtToken, bearer)
      .expect(200);

    const byId = new Map<string, Record<string, unknown>>(
      (res.body.spaces as Record<string, unknown>[]).map((s) => [
        String(s.id),
        s,
      ]),
    );
    expect(byId.size).toBe(3);
    expect(byId.has(foreign.body.id)).toBe(false);
    expect(byId.get(withDesc.body.id)).toEqual({
      id: withDesc.body.id,
      slug: withDesc.body.slug,
      title: 'Quarterly Sales Planning',
      description: 'Revenue forecasts and Q2 executive decks',
      role: 'owner',
      status: 'active',
    });
    expect(byId.get(withoutDesc.body.id)).toEqual({
      id: withoutDesc.body.id,
      slug: withoutDesc.body.slug,
      title: 'No Description Space',
      description: '',
      role: 'owner',
      status: 'active',
    });
    expect(byId.get(archived.body.id)).toEqual({
      id: archived.body.id,
      slug: archived.body.slug,
      title: 'Old FY25 Space',
      description: 'Archived planning space',
      role: 'owner',
      status: 'archived',
    });
  });
});
