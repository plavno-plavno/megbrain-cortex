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

    // Без технической учётки -> 401.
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

    // Посторонний -> 403.
    await request(t.url)
      .get(`/internal/v1/spaces/${spaceId}/members/user:${outsider.user.id}`)
      .auth(rtToken, bearer)
      .expect(403);

    // Отключённый участник -> 403.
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
        title: 'Internal Space Check',
        role: 'owner',
        status: 'active',
      },
    ]);

    await request(t.url)
      .get('/internal/v1/users/user:99999999/spaces')
      .auth(rtToken, bearer)
      .expect(404);
  });
});
