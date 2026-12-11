import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { CortexEvent } from '@megabrain/contracts/cortex';
import { CortexOutboxEvent } from '../../src/modules/outbox/outbox.service';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { OutboxEvent } from '../../src/modules/outbox/outbox-event.entity';
import { createUser, login, startApp, TestApp, unique } from '../utils/app';

// Tasks 9.7, 10.7: event and device registration examples from docs/contracts pass validation.
const read = (f: string) =>
  readFileSync(join(__dirname, '../../docs/contracts', f), 'utf8');
const blocks = (doc: string, prefix: string) =>
  [
    ...doc.matchAll(
      new RegExp('```json (' + prefix + '[\\w.-]*)\\n([\\s\\S]*?)\\n```', 'g'),
    ),
  ].map((m) => ({
    tag: m[1],
    json: JSON.parse(m[2]) as Record<string, unknown>,
  }));

describe('docs/contracts/cortex-events.md и devices.md', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  it('каждый пример события проходит схему; документ покрывает все типы', () => {
    const ex = blocks(read('cortex-events.md'), 'event-');
    for (const e of ex) {
      expect(CortexEvent.safeParse(e.json).success).toBe(true);
      expect(e.tag).toBe(`event-${e.json.type as string}`);
    }
    const types = CortexEvent.options.map((o) => o.shape.type.value).sort();
    expect(ex.map((e) => e.json.type).sort()).toEqual(types);
  });

  it('регистрация устройства как в документе; события, созданные cortex, проходят схему', async () => {
    const doc = read('devices.md');
    const [req] = blocks(doc, 'register-request');
    const [res] = blocks(doc, 'register-response');
    // Custom role with policy from the doc: shared `employee` role may be modified by other tests.
    const policy = res.json.policy as {
      allowRoots: boolean;
      allowWrite: boolean;
      uploadFileTypes: string[];
    };
    const role = await t.app
      .get(DataSource)
      .getRepository(RoleEntity)
      .save({ name: unique('doc-role'), description: 'doc', ...policy });
    const u = await createUser(t, { roles: [role] });
    const { token } = await login(t, u.email, u.password);
    const deviceId = unique('doc-dev');
    const r = await request(t.url)
      .post('/api/v1/me/devices')
      .auth(token, { type: 'bearer' })
      .send({ ...req.json, deviceId });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(Object.keys(res.json).sort());
    expect(r.body.device).toEqual({ ...(res.json.device as object), deviceId });
    expect(r.body.policy).toEqual(res.json.policy);

    const rows = await t.app.get(DataSource).getRepository(OutboxEvent).find();
    for (const row of rows)
      expect(CortexOutboxEvent.safeParse(row.payload).success).toBe(true);
  });
});
