import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { createUser, login, startApp, TestApp } from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('язык системы текущего пользователя', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  const userWith = async (role: string) => {
    const r = await t.app
      .get(DataSource)
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: role });
    const u = await createUser(t, { roles: [r] });
    return (await login(t, u.email, u.password)).token;
  };
  const settings = (tok: string) =>
    request(t.url).get('/api/v1/me/settings').auth(tok, bearer);
  const put = (tok: string, body: object) =>
    request(t.url).put('/api/v1/me/settings').auth(tok, bearer).send(body);

  it('по умолчанию английский; список из 9 языков, арабский и урду — справа налево', async () => {
    const tok = await userWith('employee');
    const r = await settings(tok);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      language: 'en',
      languages: ['ru', 'en', 'de', 'es', 'sv', 'fi', 'pl', 'ar', 'ur'],
      rtl: ['ar', 'ur'],
    });
  });

  it('сотрудник без прав администратора выбирает язык; он сохраняется и виден в me/access; другого пользователя не трогает', async () => {
    const a = await userWith('employee');
    const b = await userWith('client-admin');
    const r = await put(a, { language: 'ar' });
    expect(r.status).toBe(200);
    expect(r.body.language).toBe('ar');
    expect((await settings(a)).body.language).toBe('ar');
    expect((await settings(b)).body.language).toBe('en');
    await put(b, { language: 'de' });
    const access = await request(t.url)
      .get('/api/v1/me/access')
      .auth(b, bearer);
    expect(access.body.user.language).toBe('de');
    expect((await settings(a)).body.language).toBe('ar');
  });

  it('неизвестный язык — 422, прежний сохраняется; без входа — 401', async () => {
    const tok = await userWith('employee');
    await put(tok, { language: 'fi' });
    for (const language of ['xx', 'EN', '', null, 1]) {
      const r = await put(tok, { language });
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('invalid_language');
    }
    expect((await settings(tok)).body.language).toBe('fi');
    expect((await request(t.url).get('/api/v1/me/settings')).status).toBe(401);
  });
});
