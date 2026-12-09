import request from 'supertest';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { BuilderService } from '../../src/modules/agents/builder/builder.service';
import {
  createRole,
  createUser,
  login,
  startApp,
  TestApp,
  unique,
} from '../utils/app';
import { startTestMcpServer, TestMcpServer } from '../utils/test-mcp-server';

/**
 * Замер конструктора (change agent-builder, test-plan «Нагрузка», задача 8.2): публикация черновика
 * с 200 инструментами и инструкциями 50 КБ ≤ 2 с, сохранение черновика ≤ 300 мс.
 * Хранилище текстов — то же, что у приложения (S3 стенда, если задан `CORTEX_S3_*`).
 * Долгий набор, запускается отдельно:
 * `CORTEX_LOAD=1 npx jest --config test/jest-e2e.config.js test/e2e/builder-load.e2e-spec.ts`.
 */
const run = process.env.CORTEX_LOAD === '1' ? describe : describe.skip;
const bearer = { type: 'bearer' } as const;
const TOOLS = 200;
const SAVES = 30;

jest.setTimeout(300_000);

run('agent-builder: нагрузка', () => {
  let t: TestApp;
  let mcp: TestMcpServer;
  const conn = unique('load')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-');
  const names = Array.from(
    { length: TOOLS },
    (_, i) => `tool.n${String(i).padStart(3, '0')}`,
  );

  beforeAll(async () => {
    mcp = await startTestMcpServer(
      names.map((name) => ({ name, description: `Инструмент ${name}` })),
    );
    t = await startApp();
    const conns = t.app.get(ConnectionsService);
    await conns.create(
      {
        id: conn,
        url: mcp.url,
        transport: 'streamable-http',
        auth: { mode: 'none' },
      },
      'test',
    );
    await conns.refreshTools(conn, 'test');
    for (const n of names) await conns.setRiskClass(conn, n, 'read', 'test');
  });
  afterAll(async () => {
    await t.close();
    await mcp.close();
  });

  const pct = (xs: number[], p: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
  };

  it(`публикация: ${TOOLS} инструментов и 50 КБ инструкций ≤ 2 с; сохранение черновика ≤ 300 мс`, async () => {
    const grants = await createRole(t);
    await t.app.get(AuthzService).setRolePermissions(
      grants.id,
      names.map((n) => `connection:use:${conn}:${n}`),
    );
    const edit = await createRole(t, [
      'admin:agents:read',
      'admin:agents:edit',
      'admin:agents:publish',
    ]);
    const u = await createUser(t, { roles: [edit, grants] });
    const { token } = await login(t, u.email, u.password);
    const api = (method: 'post' | 'put', path: string, body: object) =>
      request(t.url)
        [method](`/api/v1/admin/agents${path}`)
        .auth(token, bearer)
        .send(body);

    const id = unique('load-agent')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .slice(0, 50);
    const c = await api('post', '', { title: 'Нагрузка конструктора', id });
    expect(c.status).toBe(201);
    // Инструкции ≈ 50 КБ: абзацы с упоминаниями подключённых инструментов.
    let instructions = '';
    for (let i = 0; instructions.length < 50_000; i++)
      instructions += `Шаг ${i}: проверь данные через /${names[i % TOOLS]} и сверь итог с предыдущим шагом.\n`;
    const body = (revision: number, n: number) => ({
      revision,
      spec: {
        ...c.body.draft.spec,
        tools: [{ ref: `mcp:${conn}`, allow: names }],
        limits: { maxSteps: 50, maxTokens: 1_000_000, timeout: '30m' },
      },
      texts: { instructions: `${instructions}Правка ${n}.`, skills: {} },
      meta: {
        title: 'Нагрузка конструктора',
        description: '',
        starters: [],
        run: [],
      },
    });

    let revision = c.body.draft.revision as number;
    const saves: number[] = [];
    for (let i = 0; i < SAVES; i++) {
      const t0 = performance.now();
      const r = await api('put', `/${id}/draft`, body(revision, i));
      saves.push(performance.now() - t0);
      expect(r.status).toBe(200);
      revision = r.body.revision;
    }

    const t0 = performance.now();
    const p = await api('post', `/${id}/draft/publish`, {
      note: 'нагрузка',
      revision,
    });
    const publishMs = performance.now() - t0;
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ state: 'published', version: 1 });

    const store = (t.app.get(BuilderService) as unknown as { blobs: object })
      .blobs.constructor.name;
    console.log(
      `builder load (${store}): instructions ${(Buffer.byteLength(instructions) / 1024).toFixed(0)} KB, ` +
        `${TOOLS} tools; save p50 ${pct(saves, 50).toFixed(0)} ms, p95 ${pct(saves, 95).toFixed(0)} ms, ` +
        `max ${Math.max(...saves).toFixed(0)} ms; publish ${publishMs.toFixed(0)} ms`,
    );
    expect(pct(saves, 95)).toBeLessThanOrEqual(300);
    expect(publishMs).toBeLessThanOrEqual(2000);
  });
});
