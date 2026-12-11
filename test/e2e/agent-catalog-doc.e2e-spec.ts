import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { User } from '../../src/modules/users/entities/user.entity';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';

// Task 6.7: examples from docs/contracts/agent-catalog.md execute against the service.
const doc = readFileSync(
  join(__dirname, '../../docs/contracts/agent-catalog.md'),
  'utf8',
);
const block = (tag: string) => {
  const m = new RegExp('```json ' + tag + '\\n([\\s\\S]*?)\\n```').exec(doc);
  if (!m) throw new Error(`block ${tag} not found`);
  return JSON.parse(m[1]) as Record<string, unknown>;
};

describe('docs/contracts/agent-catalog.md', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  it('загрузка, публикация, выдача и список доступных — как в документе', async () => {
    const ds = t.app.get(DataSource);
    const roles = ds.getRepository(RoleEntity);
    const req = block('upload-request') as {
      spec: { owner: { tenant: string; createdBy: string } };
    };
    req.spec.owner.tenant = process.env.CORTEX_TENANT as string;
    const run = await createRole(t);
    await t.app
      .get(AuthzService)
      .setRolePermissions(run.id, ['agent:run:price-watch']);
    const author = await roles.findOneByOrFail({ name: 'agent-author' });
    // `user:42` from the doc is an example: substitute the owner created by the test.
    const created = await createUser(t, { roles: [author, run] });
    const ownerId = created.user.id;
    req.spec.owner.createdBy = `user:${ownerId}`;
    const accounts = t.app.get(TechnicalAccountsService);
    const ci = (await accounts.upsert(unique('ci'), ['internal:agents:upload']))
      .token;
    const rt = (await accounts.upsert(unique('rt'), ['internal:runtime']))
      .token;

    const up = await request(t.url)
      .post('/internal/v1/agents/versions')
      .set('Authorization', `Bearer ${ci}`)
      .send(req);
    expect(up.status).toBe(201);
    expect(up.body).toEqual(block('upload-response'));

    // Published by the owner: using their session token.
    const token = (await login(t, created.email, created.password)).token;
    await request(t.url)
      .post('/api/v1/agents/price-watch/versions/1/publish')
      .auth(token, { type: 'bearer' })
      .expect(200);

    const get = (p: string) =>
      request(t.url)
        .get(`/internal/v1${p}`)
        .set('Authorization', `Bearer ${rt}`);
    expect((await get('/agents/price-watch')).body).toEqual(
      block('agent-response'),
    );
    const v = JSON.parse((await get('/agents/price-watch/versions/1')).text);
    expect(v.spec.id).toBe('price-watch');
    expect((await get(`/users/user:${ownerId}/agents`)).body).toEqual(
      block('available-response'),
    );
  });
});
