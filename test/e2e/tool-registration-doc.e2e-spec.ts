import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { startApp, TestApp, unique } from '../utils/app';

// Task 4.4: request from docs/contracts/tool-registration.md executes against the service.
const doc = readFileSync(
  join(__dirname, '../../docs/contracts/tool-registration.md'),
  'utf8',
);
const block = (tag: string) => {
  const m = new RegExp('```json ' + tag + '\\n([\\s\\S]*?)\\n```').exec(doc);
  if (!m) throw new Error(`block ${tag} not found`);
  return JSON.parse(m[1]) as unknown;
};

describe('docs/contracts/tool-registration.md', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  it('пример запроса даёт ответ из документа, повтор — без изменений', async () => {
    const { token } = await t.app
      .get(TechnicalAccountsService)
      .upsert(unique('release'), ['internal:tools']);
    const send = () =>
      request(t.url)
        .post('/internal/v1/tools')
        .set('Authorization', `Bearer ${token}`)
        .send(block('request') as object);
    const first = await send();
    expect(first.status).toBe(200);
    // Example tools could have been registered by other tests: the total is always two.
    expect(first.body.registered + first.body.unchanged).toBe(2);
    const again = await send();
    expect(again.body).toEqual({ registered: 0, unchanged: 2 });
    expect(Object.keys(first.body).sort()).toEqual(
      Object.keys(block('response') as object).sort(),
    );
  });
});
