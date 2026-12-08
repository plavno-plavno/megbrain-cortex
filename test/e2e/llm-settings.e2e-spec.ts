import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { LlmConnections } from '@megabrain/contracts/cortex';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { startTestVault, TestVault } from '../utils/test-vault';

const bearer = { type: 'bearer' } as const;
const KEY = 'sk-llm-key-NOT-in-cortex-7';

/** Провайдер-заглушка: `/v1/models` отвечает только с правильным ключом (Bearer или x-api-key). */
function fakeProvider() {
  const seen: Record<string, string | undefined>[] = [];
  const srv = createServer((req, res) => {
    seen.push({
      auth: req.headers.authorization,
      xkey: req.headers['x-api-key'] as string | undefined,
      version: req.headers['anthropic-version'] as string | undefined,
    });
    const ok =
      req.headers.authorization === `Bearer ${KEY}` ||
      req.headers['x-api-key'] === KEY;
    if (req.url !== '/v1/models') return void res.writeHead(404).end();
    if (!ok) return void res.writeHead(401).end('{"error":"bad key"}');
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        data: [
          { id: 'model-b', display_name: 'Model B' },
          { id: 'model-a' },
          { id: '' },
        ],
      }),
    );
  });
  return { srv, seen };
}

describe('настройки системы: подключения к LLM', () => {
  let t: TestApp;
  let vault: TestVault;
  let provider: Server;
  let seen: Record<string, string | undefined>[];
  let base: string;
  let admin: string;
  let reader: string;
  let runtime: string;
  let author: string;
  let prevDefault: string | null = null;
  const ids: string[] = [];
  const id = () => {
    const v = unique('llm')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-');
    ids.push(v);
    return v;
  };

  beforeAll(async () => {
    vault = await startTestVault();
    ({ srv: provider, seen } = fakeProvider());
    await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
    t = await startApp({
      CORTEX_VAULT_ADDR: vault.address,
      CORTEX_VAULT_TOKEN: vault.token,
    });
    const ds = t.app.get(DataSource);
    // Тесты идут на базе разработки: запоминаем подключение по умолчанию, чтобы вернуть флаг.
    const [d] = await ds.query(
      `SELECT id FROM llm_connection WHERE "isDefault"`,
    );
    prevDefault = d?.id ?? null;
    const role = await ds
      .getRepository(RoleEntity)
      .findOneByOrFail({ name: 'client-admin' });
    const u = await createUser(t, { roles: [role] });
    admin = (await login(t, u.email, u.password)).token;
    const r = await createUser(t, {
      roles: [await createRole(t, ['admin:settings:read'])],
    });
    reader = (await login(t, r.email, r.password)).token;
    const a = await createUser(t, {
      roles: [await createRole(t, ['admin:agents:read', 'admin:agents:edit'])],
    });
    author = (await login(t, a.email, a.password)).token;
    runtime = (
      await t.app
        .get(TechnicalAccountsService)
        .upsert(unique('runtime'), ['internal:runtime'])
    ).token;
  });
  afterAll(async () => {
    const ds = t.app.get(DataSource);
    if (ids.length)
      await ds.query(`DELETE FROM llm_connection WHERE id = ANY($1)`, [ids]);
    if (prevDefault)
      await ds.query(
        `UPDATE llm_connection SET "isDefault" = true WHERE id = $1`,
        [prevDefault],
      );
    await t.close();
    await vault.close();
    await new Promise((r) => provider.close(r));
  });

  const api = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    token = admin,
  ) =>
    request(t.url)
      [method](`/api/v1/admin/settings/llm${path}`)
      .auth(token, bearer);
  const ds = () => t.app.get(DataSource);
  const compat = (cid: string, over: object = {}) => ({
    id: cid,
    title: 'Локальная модель',
    kind: 'openai-compatible',
    baseUrl: base,
    apiKey: `Bearer ${KEY}`,
    models: [{ id: 'model-a' }, { id: 'model-b', label: 'Model B' }],
    ...over,
  });

  it('создание: ключ в vault, в базе и ответе только ссылка и признак ключа', async () => {
    const cid = id();
    const r = await api('post', '').send(compat(cid));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      id: cid,
      kind: 'openai-compatible',
      baseUrl: base,
      hasKey: true,
      defaultModel: 'model-a',
      status: 'open',
    });
    expect(JSON.stringify(r.body)).not.toContain(KEY);
    expect(vault.data.get(`megabrain/llm/${cid}`)).toEqual({ apiKey: KEY });
    const [row] = await ds().query(
      `SELECT "secretRef", row_to_json(l)::text AS j FROM llm_connection l WHERE id = $1`,
      [cid],
    );
    expect(row.secretRef).toBe(`megabrain/llm/${cid}#apiKey`);
    expect(row.j).not.toContain(KEY);
    const audit = await ds().query(
      `SELECT action, details::text AS d FROM audit_record WHERE "subjectId" = $1`,
      [cid],
    );
    expect(audit.map((x: { action: string }) => x.action)).toEqual([
      'llm.connection_created',
    ]);
    expect(audit[0].d).not.toContain(KEY);
    const list = await api('get', '');
    expect(list.status).toBe(200);
    expect(
      list.body.items.find((x: { id: string }) => x.id === cid),
    ).toBeTruthy();
    expect(list.body.defaults.deepseek).toBe('https://api.deepseek.com/v1');
    expect(JSON.stringify(list.body)).not.toContain(KEY);
  });

  it('неверные данные: занятый id — 409, совместимый без адреса и модель по умолчанию вне списка — 422', async () => {
    const cid = id();
    expect((await api('post', '').send(compat(cid))).status).toBe(201);
    const dup = await api('post', '').send(compat(cid));
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('llm_connection_exists');
    const noUrl = await api('post', '').send(
      compat(id(), { baseUrl: undefined }),
    );
    expect(noUrl.status).toBe(422);
    expect(noUrl.body.errors[0].path).toBe('baseUrl');
    const badDefault = await api('post', '').send(
      compat(id(), { defaultModel: 'nope' }),
    );
    expect(badDefault.status).toBe(422);
    const badKind = await api('post', '').send(compat(id(), { kind: 'x' }));
    expect(badKind.status).toBe(422);
  });

  it('проверка до сохранения: верный ключ — модели по алфавиту, неверный — unauthorized, недоступен — unreachable', async () => {
    const ok = await api('post', '/probe').send({
      kind: 'openai-compatible',
      baseUrl: base,
      apiKey: KEY,
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({
      ok: true,
      models: [{ id: 'model-a' }, { id: 'model-b', label: 'Model B' }],
    });
    const bad = await api('post', '/probe').send({
      kind: 'openai',
      baseUrl: base,
      apiKey: 'wrong',
    });
    expect(bad.body).toEqual({ ok: false, models: [], error: 'unauthorized' });
    const down = await api('post', '/probe').send({
      kind: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:1/v1',
    });
    expect(down.body).toMatchObject({ ok: false, error: 'unreachable' });
  });

  it('Anthropic: ключ в x-api-key и версия API, не в Authorization', async () => {
    seen.length = 0;
    const r = await api('post', '/probe').send({
      kind: 'anthropic',
      baseUrl: base,
      apiKey: KEY,
    });
    expect(r.body.ok).toBe(true);
    expect(seen[0]).toEqual({
      auth: undefined,
      xkey: KEY,
      version: '2023-06-01',
    });
  });

  it('проверка сохранённого: ключ берётся из vault; после смены ключа — новый', async () => {
    const cid = id();
    await api('post', '').send(compat(cid));
    const r = await api('post', '/probe').send({
      kind: 'openai-compatible',
      id: cid,
    });
    expect(r.body.ok).toBe(true);
    const rot = await api('patch', `/${cid}`).send({ apiKey: 'other' });
    expect(rot.status).toBe(200);
    expect(vault.data.get(`megabrain/llm/${cid}`)).toEqual({
      apiKey: 'other',
    });
    const after = await api('post', '/probe').send({
      kind: 'openai-compatible',
      id: cid,
    });
    expect(after.body.error).toBe('unauthorized');
    const [a] = await ds().query(
      `SELECT details FROM audit_record WHERE "subjectId" = $1 AND action = 'llm.connection_updated'`,
      [cid],
    );
    expect(a.details.key).toBe('rotated');
    const off = await api('patch', `/${cid}`).send({ apiKey: '' });
    expect(off.body.hasKey).toBe(false);
    expect(vault.data.has(`megabrain/llm/${cid}`)).toBe(false);
  });

  it('подключение по умолчанию одно', async () => {
    const a = id();
    const b = id();
    await api('post', '').send(compat(a, { isDefault: true }));
    await api('post', '').send(compat(b));
    const r = await api('patch', `/${b}`).send({
      isDefault: true,
      defaultModel: 'model-b',
    });
    expect(r.body).toMatchObject({ isDefault: true, defaultModel: 'model-b' });
    const rows = await ds().query(
      `SELECT id FROM llm_connection WHERE "isDefault"`,
    );
    expect(rows).toEqual([{ id: b }]);
  });

  it('runtime: список подключений по контракту, ключа нет; пользовательский токен — 401', async () => {
    const cid = id();
    await api('post', '').send(compat(cid));
    const r = await request(t.url)
      .get('/internal/v1/llm-connections')
      .set('Authorization', `Bearer ${runtime}`);
    expect(r.status).toBe(200);
    const info = LlmConnections.parse(r.body).connections.find(
      (c) => c.id === cid,
    );
    expect(info).toEqual({
      id: cid,
      kind: 'openai-compatible',
      baseUrl: base,
      auth: { mode: 'api_key', secretRef: `megabrain/llm/${cid}#apiKey` },
      models: [{ id: 'model-a' }, { id: 'model-b', label: 'Model B' }],
      isDefault: false,
      defaultModel: 'model-a',
      status: 'open',
    });
    expect(JSON.stringify(r.body)).not.toContain(KEY);
    const user = await request(t.url)
      .get('/internal/v1/llm-connections')
      .auth(admin, bearer);
    expect(user.status).toBe(401);
  });

  it('конструктор агентов предлагает модели открытых подключений; закрытое — нет', async () => {
    const open = id();
    const closed = id();
    await api('post', '').send(compat(open));
    await api('post', '').send(compat(closed));
    await api('patch', `/${closed}`).send({ status: 'closed' });
    const r = await request(t.url)
      .get('/api/v1/admin/agents/builder/catalog')
      .auth(author, bearer);
    expect(r.status).toBe(200);
    const providers = r.body.models.map(
      (m: { provider: string }) => m.provider,
    );
    expect(providers).toContain(open);
    expect(providers).not.toContain(closed);
    // Подключения deepseek в настройках нет — его модели остаются (запасной DeepSeek runtime).
    expect(r.body.models).toContainEqual(
      expect.objectContaining({ provider: 'deepseek', id: 'deepseek-chat' }),
    );
    expect(r.body.models).toContainEqual(
      expect.objectContaining({
        provider: open,
        id: 'model-b',
        label: 'Model B',
      }),
    );
  });

  it('права: только чтение — список виден, изменить нельзя; удаление убирает ключ из vault', async () => {
    const cid = id();
    await api('post', '').send(compat(cid));
    expect((await api('get', '', reader)).status).toBe(200);
    expect((await api('post', '', reader).send(compat(id()))).status).toBe(403);
    expect(
      (await api('patch', `/${cid}`, reader).send({ title: 'x' })).status,
    ).toBe(403);
    expect((await api('delete', `/${cid}`, reader)).status).toBe(403);
    expect((await api('get', '', author)).status).toBe(403);
    const del = await api('delete', `/${cid}`);
    expect(del.status).toBe(204);
    expect(vault.data.has(`megabrain/llm/${cid}`)).toBe(false);
    expect(
      await ds().query(`SELECT 1 FROM llm_connection WHERE id = $1`, [cid]),
    ).toEqual([]);
  });
});
