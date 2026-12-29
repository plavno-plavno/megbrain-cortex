import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { TechnicalAccountsService } from '../../src/modules/technical-accounts/technical-accounts.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { ToolsService } from '../../src/modules/tools/tools.service';
import { ConnectionsService } from '../../src/modules/connections/connections.service';
import { Connection } from '../../src/modules/connections/connection.entity';
import { BuilderService } from '../../src/modules/agents/builder/builder.service';
import {
  MemoryBlobStore,
  type BlobStore,
} from '../../src/modules/agents/builder/blob-store';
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
 * change agent-builder: drafts, review, diffs, two-person approval publishing, rollback,
 * CI agents. Object storage is in-memory behind the same interface (test-plan, "Data and Environments").
 */
const bearer = { type: 'bearer' } as const;
const slug = (p: string) =>
  unique(p)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 50);

jest.setTimeout(60_000);

describe('agent-builder: конструктор агентов', () => {
  let t: TestApp;
  let mcp: TestMcpServer;
  let store: MemoryBlobStore;
  let ci: string;
  let runtime: string;
  const tool = slug('read-tool');
  const conn = slug('inv');
  const closed = slug('closed');
  const nogrant = slug('nogrant');
  type U = { id: number; ref: string; token: string };
  let author: U;
  let reviewer: U;
  let editorOnly: U;
  let reader: U;

  const ds = () => t.app.get(DataSource);
  const user = async (roles: RoleEntity[]): Promise<U> => {
    const u = await createUser(t, { roles });
    return {
      id: u.user.id,
      ref: `user:${u.user.id}`,
      token: (await login(t, u.email, u.password)).token,
    };
  };
  const api = (
    method: 'get' | 'post' | 'put',
    path: string,
    who: U,
    body?: object,
  ) => {
    const r = request(t.url)
      [method](`/api/v1/admin/agents${path}`)
      .auth(who.token, bearer);
    return body ? r.send(body) : r;
  };
  const internal = (path: string) =>
    request(t.url)
      .get(`/internal/v1${path}`)
      .set('Authorization', `Bearer ${runtime}`);
  const audit = async (id: string) =>
    (
      (await ds().query(
        `SELECT action, actor, details FROM audit_record WHERE "subjectType" = 'agent' AND "subjectId" = $1 ORDER BY id`,
        [id],
      )) as {
        action: string;
        actor: string;
        details: Record<string, unknown>;
      }[]
    ).filter((a) => a.action !== 'agent.version_uploaded');

  /** New agent and saved draft with `allow` connection tools. */
  const draftWith = async (
    allow: (string | { name: string; approval?: string })[] = ['stock.get'],
    who = author,
    extra: Record<string, unknown> = {},
  ) => {
    const c = await api('post', '', who, {
      title: 'Сверка платежей',
      id: slug('pr'),
    });
    expect(c.status).toBe(201);
    const id = c.body.agent.id as string;
    const d = c.body.draft as {
      spec: Record<string, unknown>;
      revision: number;
    };
    const s = await api('put', `/${id}/draft`, who, {
      revision: d.revision,
      spec: {
        ...d.spec,
        tools: [{ ref: `registry:${tool}@1` }, { ref: `mcp:${conn}`, allow }],
        skills: [
          { name: 'matching-rules', description: 'Правила сопоставления' },
        ],
        ...extra,
      },
      texts: {
        instructions: 'Найди платежи через /stock.get.',
        skills: { 'matching-rules': 'Номер инвойса и сумма.' },
      },
      meta: {
        title: 'Сверка платежей',
        description: 'Разносит сверку',
        starters: ['Разнеси сверку'],
        run: [],
      },
    });
    expect(s.status).toBe(200);
    return {
      id,
      draft: s.body as {
        revision: number;
        spec: Record<string, unknown>;
        texts: { instructions: string };
      },
    };
  };
  const save = async (id: string, who: U, patch: (d: any) => any) => {
    const cur = (await api('get', `/${id}/draft`, who)).body;
    return api('put', `/${id}/draft`, who, patch(cur));
  };
  const publish = (id: string, who: U, note: string | null = 'первая версия') =>
    api('post', `/${id}/draft/publish`, who, note === null ? {} : { note });
  const current = async (id: string) =>
    (await internal(`/agents/${id}`)).body.currentVersion as number | null;

  beforeAll(async () => {
    mcp = await startTestMcpServer([
      { name: 'stock.get' },
      { name: 'po.create' },
      { name: 'pending.tool' },
    ]);
    t = await startApp();
    store = new MemoryBlobStore();
    (t.app.get(BuilderService) as unknown as { blobs: BlobStore }).blobs =
      store;
    const tools = t.app.get(ToolsService);
    await tools.register(
      {
        release: 'builder-test',
        tools: [{ name: tool, version: 1, queue: 'docs' }],
      },
      'test',
    );
    await tools.setRiskClass(tool, 1, 'read', 'test');
    const conns = t.app.get(ConnectionsService);
    for (const id of [conn, closed, nogrant]) {
      await conns.create(
        {
          id,
          url: mcp.url,
          transport: 'streamable-http',
          auth: { mode: 'none' },
        },
        'test',
      );
      await conns.refreshTools(id, 'test');
      await conns.setRiskClass(id, 'stock.get', 'read', 'test');
      await conns.setRiskClass(id, 'po.create', 'write', 'test');
    }
    await ds()
      .getRepository(Connection)
      .update({ id: closed }, { status: 'closed' });

    const grants = await createRole(t);
    await t.app.get(AuthzService).setRolePermissions(
      grants.id,
      [conn, closed].flatMap((c) =>
        ['stock.get', 'po.create', 'pending.tool'].map(
          (x) => `connection:use:${c}:${x}`,
        ),
      ),
    );
    const edit = await createRole(t, [
      'admin:agents:read',
      'admin:agents:edit',
      'admin:agents:publish',
      'admin:agents:upload',
    ]);
    const editNoPublish = await createRole(t, [
      'admin:agents:read',
      'admin:agents:edit',
    ]);
    const readOnly = await createRole(t, ['admin:agents:read']);
    author = await user([edit, grants]);
    reviewer = await user([edit, grants]);
    editorOnly = await user([editNoPublish, grants]);
    reader = await user([readOnly]);

    const accounts = t.app.get(TechnicalAccountsService);
    ci = (await accounts.upsert(unique('ci'), ['internal:agents:upload']))
      .token;
    runtime = (await accounts.upsert(unique('rt'), ['internal:runtime'])).token;
  });
  afterAll(async () => {
    await t.close();
    await mcp.close();
  });

  describe('создание агента и черновик', () => {
    it('Новый агент: без действующей версии, с черновиком, владелец — автор, идентификатор латиницей', async () => {
      const s = await api(
        'get',
        '/builder/suggest-id?title=' + encodeURIComponent('Сверка платежей'),
        author,
      );
      expect(s.body).toEqual({ id: 'sverka-platezhey' });
      const id = slug('new');
      const r = await api('post', '', author, { title: 'Сверка платежей', id });
      expect(r.status).toBe(201);
      expect(await current(id)).toBeNull();
      expect(r.body.draft).toMatchObject({
        state: 'draft',
        revision: 1,
        baseVersion: null,
      });
      expect(r.body.draft.spec.owner.createdBy).toBe(author.ref);
      const [row] = await ds().query(
        `SELECT "ownerId", source FROM agent WHERE id = $1`,
        [id],
      );
      expect(row).toEqual({ ownerId: author.id, source: 'builder' });
    });

    it('Занятый идентификатор: отказ с названием идентификатора', async () => {
      const id = slug('taken');
      await api('post', '', author, { title: 'A', id }).expect(201);
      const r = await api('post', '', author, { title: 'B', id });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'agent_exists', id });
    });

    it('Идентификатор после публикации не меняется', async () => {
      const { id } = await draftWith();
      await publish(id, author).expect(200);
      await api('post', `/${id}/draft`, author).expect(200);
      const r = await save(id, author, (d) => ({
        ...d,
        spec: { ...d.spec, id: 'renamed' },
      }));
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('agent_id_immutable');
    });

    it('Правка сохраняется в черновик, runtime получает прежнюю версию', async () => {
      const { id } = await draftWith();
      await publish(id, author).expect(200);
      const v = await current(id);
      const before = (await internal(`/agents/${id}/versions/${v}`)).text;
      await api('post', `/${id}/draft`, author).expect(200);
      const r = await save(id, author, (d) => ({
        ...d,
        texts: { ...d.texts, instructions: 'Новые инструкции /stock.get' },
      }));
      expect(r.status).toBe(200);
      expect(r.body.texts.instructions).toBe('Новые инструкции /stock.get');
      expect(await current(id)).toBe(v);
      expect((await internal(`/agents/${id}/versions/${v}`)).text).toBe(before);
    });

    it('Черновик создаётся из действующей версии; второй черновик не создаётся', async () => {
      const { id, draft } = await draftWith();
      await publish(id, author).expect(200);
      expect((await api('get', `/${id}/draft`, author)).status).toBe(404);
      const a = await api('post', `/${id}/draft`, author);
      expect(a.status).toBe(200);
      expect(a.body.baseVersion).toBe(1);
      expect(a.body.texts).toEqual({
        instructions: draft.texts.instructions,
        skills: { 'matching-rules': 'Номер инвойса и сумма.' },
      });
      expect(a.body.spec.tools).toEqual(draft.spec.tools);
      expect(a.body.meta.title).toBe('Сверка платежей');
      const b = await api('post', `/${id}/draft`, author);
      expect(b.body.revision).toBe(a.body.revision);
      const [{ n }] = await ds().query(
        `SELECT COUNT(*)::int AS n FROM agent_draft WHERE "agentId" = $1`,
        [id],
      );
      expect(n).toBe(1);
    });

    it('Два автора правят один черновик: вторая правка — 409 draft_conflict, черновик с правкой A', async () => {
      const { id, draft } = await draftWith();
      const base = (await api('get', `/${id}/draft`, author)).body;
      const a = await api('put', `/${id}/draft`, author, {
        ...base,
        texts: { ...base.texts, instructions: 'правка A' },
      });
      expect(a.status).toBe(200);
      const b = await api('put', `/${id}/draft`, reviewer, {
        ...base,
        texts: { ...base.texts, instructions: 'правка B' },
      });
      expect(b.status).toBe(409);
      expect(b.body.code).toBe('draft_conflict');
      expect(b.body.draft.texts.instructions).toBe('правка A');
      expect(
        (await api('get', `/${id}/draft`, author)).body.texts.instructions,
      ).toBe('правка A');
      expect(draft.revision).toBe(2);
    });

    it('Правка без права: 403, черновик не меняется', async () => {
      const { id } = await draftWith();
      const before = (await api('get', `/${id}/draft`, reader)).body;
      const r = await api('put', `/${id}/draft`, reader, {
        ...before,
        meta: { ...before.meta, title: 'чужая' },
      });
      expect(r.status).toBe(403);
      expect((await api('get', `/${id}/draft`, reader)).body.revision).toBe(
        before.revision,
      );
      expect((await api('post', '', reader, { title: 'X' })).status).toBe(403);
    });
  });

  describe('проверка и инструменты', () => {
    it('Ошибки по разделам: инструмент без права connection:use и лимит выше роли', async () => {
      const { id } = await draftWith(['stock.get'], author, {
        tools: [
          { ref: `registry:${tool}@1` },
          { ref: `mcp:${nogrant}`, allow: ['stock.get'] },
        ],
        limits: { maxSteps: 50, maxTokens: 100_000_000, timeout: '15m' },
      });
      const r = await api('post', `/${id}/draft/validate`, author);
      expect(r.status).toBe(200);
      expect(r.body.valid).toBe(false);
      expect(r.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            section: 'tools',
            path: 'tools',
            message: expect.stringMatching(/connection:use/),
          }),
          expect.objectContaining({
            section: 'limits',
            path: 'limits.maxTokens',
          }),
        ]),
      );
    });

    it('Инструмент без класса риска — ошибка для этого инструмента', async () => {
      const { id } = await draftWith(['stock.get', 'pending.tool']);
      const r = await api('post', `/${id}/draft/validate`, author);
      expect(r.body.errors).toEqual([
        expect.objectContaining({
          tool: `mcp:${conn}/pending.tool`,
          section: 'tools',
          message: expect.stringMatching(/no risk class/),
        }),
      ]);
    });

    it('Упоминание неподключённого инструмента — предупреждение, публикацию не блокирует', async () => {
      const { id } = await draftWith();
      await save(id, author, (d) => ({
        ...d,
        texts: { ...d.texts, instructions: 'Создай заказ через /po.create' },
      }));
      const r = await api('post', `/${id}/draft/validate`, author);
      expect(r.body.valid).toBe(true);
      expect(r.body.warnings).toEqual([
        expect.objectContaining({
          section: 'instructions',
          message: expect.stringContaining('/po.create'),
        }),
      ]);
      await publish(id, author).expect(200);
    });

    it('Закрытое подключение: его инструменты не предлагаются; без права — тоже', async () => {
      const r = await api('get', '/builder/catalog', author);
      const refs = r.body.groups.map((g: { ref: string }) => g.ref);
      expect(refs).toContain(`mcp:${conn}`);
      expect(refs).not.toContain(`mcp:${closed}`);
      expect(refs).not.toContain(`mcp:${nogrant}`);
      const builtin = r.body.groups.find(
        (g: { ref: string }) => g.ref === 'registry',
      );
      expect(builtin.tools).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: `registry:${tool}@1`,
            riskClass: 'read',
          }),
        ]),
      );
      const mine = r.body.groups.find(
        (g: { ref: string }) => g.ref === `mcp:${conn}`,
      );
      expect(
        mine.tools.find((x: { name: string }) => x.name === 'po.create')
          .riskClass,
      ).toBe('write');
      const noGrants = await api('get', '/builder/catalog', reader);
      expect(noGrants.body.groups.map((g: { ref: string }) => g.ref)).toEqual([
        'registry',
      ]);
    });

    it('Новый инструмент подключения не попадает ни в версию, ни в черновик сам', async () => {
      const { id } = await draftWith();
      await publish(id, author).expect(200);
      const v = await current(id);
      const spec = (await internal(`/agents/${id}/versions/${v}`)).text;
      mcp.tools = [...mcp.tools, { name: 'late.tool' }];
      await t.app.get(ConnectionsService).refreshTools(conn, 'test');
      expect((await internal(`/agents/${id}/versions/${v}`)).text).toBe(spec);
      const d = await api('post', `/${id}/draft`, author);
      expect(JSON.stringify(d.body.spec.tools)).not.toContain('late.tool');
      mcp.tools = mcp.tools.filter((x) => x.name !== 'late.tool');
    });
  });

  describe('группа «Агенты» и наблюдения', () => {
    it('Главный агент запускает агента отчёта; Запуск себя или неизвестного агента — ошибка раздела «Инструменты»', async () => {
      const other = await draftWith();
      await publish(other.id, author).expect(200);
      const cat = await api('get', '/builder/catalog', author);
      expect(cat.body.agents).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: other.id })]),
      );

      const { id } = await draftWith();
      await publish(id, author).expect(200);
      await api('post', `/${id}/draft`, author).expect(200);
      const caps = (canRunAgents: string[], canCreateWatch = false) =>
        save(id, author, (d) => ({
          ...d,
          spec: { ...d.spec, capabilities: { canCreateWatch, canRunAgents } },
        }));
      await caps([id, 'no-such-agent']);
      const bad = await api('post', `/${id}/draft/validate`, author);
      expect(bad.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            section: 'tools',
            path: 'capabilities.canRunAgents',
            message: 'an agent cannot run itself',
          }),
          expect.objectContaining({
            section: 'tools',
            message: 'unknown agent no-such-agent',
          }),
        ]),
      );

      await caps([other.id], true);
      expect(
        (await api('post', `/${id}/draft/validate`, author)).body.valid,
      ).toBe(true);
      const r = await api('get', `/${id}/draft/diff`, author);
      expect(r.body.risks).toEqual([
        expect.objectContaining({
          code: 'capability_added',
          path: 'capabilities.canCreateWatch',
        }),
        expect.objectContaining({
          code: 'capability_added',
          path: 'capabilities.canRunAgents',
          to: [other.id],
        }),
      ]);
      // Author cannot self-publish: version goes to review; after publishing, the spec includes capabilities.
      expect((await publish(id, author)).body.state).toBe('review');
      expect((await publish(id, reviewer)).body.state).toBe('published');
      const spec = JSON.parse(
        (await internal(`/agents/${id}/versions/2`)).text,
      ) as { spec: { capabilities: unknown } };
      expect(spec.spec.capabilities).toEqual({
        canCreateWatch: true,
        canRunAgents: [other.id],
      });
    });
  });

  describe('Jobs: publishing within existing permissions', () => {
    const jobDraft = async () => {
      const role = await createRole(t, [
        'admin:agents:read',
        'admin:agents:edit',
        'admin:agents:publish',
      ]);
      const access = t.app.get(AuthzService);
      const who = await user([role]);
      const { id } = await draftWith(
        ['stock.get', { name: 'po.create', approval: 'always' }],
        who,
        { capabilities: { canCreateWatch: true, canRunAgents: [] } },
      );
      const tools = [
        `connection:use:${conn}:stock.get`,
        `connection:use:${conn}:po.create`,
        `tool:use:${tool}`,
      ];
      await access.setRolePermissions(role.id, [...tools, `agent:run:${id}`]);
      await save(id, who, (d) => ({
        ...d,
        meta: { ...d.meta, run: [role.name] },
      }));
      return { id, role, who, tools, access };
    };

    it('author can publish with existing grants, keeping the write confirmation and run roles', async () => {
      const { id, who, role, access } = await jobDraft();
      const before = await access.permissionsOfRole(role.id);
      const preview = await api('post', `/${id}/draft/validate`, who);
      expect(preview.body).toMatchObject({
        valid: true,
        requiresReview: false,
        revision: 3,
      });
      expect((await publish(id, who)).body).toMatchObject({
        state: 'published',
        reviewedBy: null,
      });
      expect(await access.permissionsOfRole(role.id)).toEqual(before);
      expect((await audit(id)).pop()?.details).toMatchObject({
        jobWithinGrants: true,
        reviewer: null,
      });
      expect(
        JSON.parse((await internal(`/agents/${id}/versions/1`)).text).spec
          .tools[1].allow[1].approval,
      ).toBe('always');
    });

    it('revoked run permission after preview forces review without restoring grants', async () => {
      const { id, who, role, access, tools } = await jobDraft();
      expect(
        (await api('post', `/${id}/draft/validate`, who)).body.requiresReview,
      ).toBe(false);
      await access.setRolePermissions(role.id, tools);
      expect((await publish(id, who)).body.state).toBe('review');
      expect(await access.permissionsOfRole(role.id)).not.toContain(
        `agent:run:${id}`,
      );
      expect(await current(id)).toBeNull();
    });

    it('first publish cannot add another role or use a different author without review', async () => {
      const { id, who, role } = await jobDraft();
      expect(
        (await api('post', `/${id}/draft/validate`, reviewer)).body
          .requiresReview,
      ).toBe(true);
      const extra = await createRole(t);
      await save(id, who, (d) => ({
        ...d,
        meta: { ...d.meta, run: [role.name, extra.name] },
      }));
      expect((await publish(id, who)).body.state).toBe('review');
    });

    it('an editor without publish permission can submit their Job only, never publish it', async () => {
      const { id } = await draftWith(['stock.get'], editorOnly, {
        capabilities: { canCreateWatch: true, canRunAgents: [] },
      });
      const submit = (agent: string) =>
        api('post', `/${agent}/draft/submit-job`, editorOnly, { note: 'Job' });
      await publish(id, editorOnly).expect(403);
      expect((await submit(id)).body.state).toBe('review');
      await submit(id).expect(403);
      expect(await current(id)).toBeNull();
      expect((await publish(id, reviewer)).body.reviewedBy).toBe(reviewer.ref);
      await submit((await draftWith(['stock.get'], editorOnly)).id).expect(403);
    });
  });

  describe('отличия и спека', () => {
    it('Первая версия: всё новое, инструмент записи — в «Стало опаснее»', async () => {
      const { id } = await draftWith(['stock.get', 'po.create']);
      const r = await api('get', `/${id}/draft/diff`, author);
      expect(r.body.baseVersion).toBeNull();
      expect(r.body.current).toBeNull();
      expect(r.body.risks).toEqual([
        expect.objectContaining({
          code: 'tool_added',
          tool: `mcp:${conn}/po.create`,
        }),
      ]);
    });

    it('Новый инструмент записи и ослабленное согласование — в «Стало опаснее»', async () => {
      const { id } = await draftWith([
        'stock.get',
        { name: 'po.create', approval: 'always' },
      ]);
      // First version with write access goes to review: a second person publishes it.
      expect((await publish(id, author)).body.state).toBe('review');
      expect((await publish(id, reviewer)).body.state).toBe('published');
      await api('post', `/${id}/draft`, author).expect(200);
      await save(id, author, (d) => ({
        ...d,
        spec: {
          ...d.spec,
          tools: [{ ref: `mcp:${conn}`, allow: ['stock.get', 'po.create'] }],
        },
      }));
      const r = await api('get', `/${id}/draft/diff`, author);
      expect(r.body.baseVersion).toBe(1);
      expect(r.body.risks).toEqual([
        expect.objectContaining({
          code: 'approval_weakened',
          from: 'always',
          to: 'never',
        }),
      ]);
      expect(r.body.raisesRisk).toBe(true);
    });

    it('Правка только инструкций: «Стало опаснее» пуст, оба текста отданы', async () => {
      const { id } = await draftWith();
      await publish(id, author).expect(200);
      await api('post', `/${id}/draft`, author).expect(200);
      await save(id, author, (d) => ({
        ...d,
        texts: { ...d.texts, instructions: 'Другие инструкции' },
      }));
      const r = await api('get', `/${id}/draft/diff`, author);
      expect(r.body.risks).toEqual([]);
      expect(r.body.current.texts.instructions).toBe(
        'Найди платежи через /stock.get.',
      );
      expect(r.body.draft.texts.instructions).toBe('Другие инструкции');
    });

    it('Спека версии побайтно совпадает с выдачей runtime; спека черновика — с номером следующей версии', async () => {
      const { id } = await draftWith();
      await publish(id, author).expect(200);
      const admin = await request(t.url)
        .get(`/api/v1/agents/${id}/versions/1`)
        .auth(author.token, bearer);
      const rt = (await internal(`/agents/${id}/versions/1`)).text;
      expect(rt).toBe(
        `{"agentId":${JSON.stringify(id)},"version":1,"spec":${admin.text}}`,
      );
      await api('post', `/${id}/draft`, author).expect(200);
      const ds2 = await api('get', `/${id}/draft/spec`, author);
      expect(JSON.parse(ds2.text)).toMatchObject({
        id,
        version: 2,
        instructions: `blob://agents/${process.env.CORTEX_TENANT}/${id}/2/instructions.md`,
      });
    });
  });

  describe('публикация', () => {
    it('Успешная публикация: версия, указатель, черновика нет, тексты по ссылке версии', async () => {
      const { id, draft } = await draftWith();
      const r = await publish(id, author, 'уточнены правила сопоставления');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ state: 'published', version: 1 });
      expect(await current(id)).toBe(1);
      expect((await api('get', `/${id}/draft`, author)).status).toBe(404);
      const spec = JSON.parse(
        (await internal(`/agents/${id}/versions/1`)).text,
      ).spec;
      expect(await store.getText(spec.instructions)).toBe(
        draft.texts.instructions,
      );
      expect(await store.getText(spec.skills[0].ref)).toBe(
        'Номер инвойса и сумма.',
      );
      expect((await internal(`/agents/${id}`)).body).toMatchObject({
        currentVersion: 1,
      });
      const [a] = (await audit(id)).filter(
        (x) => x.action === 'agent.published_from_builder',
      );
      expect(a).toMatchObject({
        actor: author.ref,
        details: expect.objectContaining({
          note: 'уточнены правила сопоставления',
          to: 1,
        }),
      });
      expect(JSON.stringify(a.details)).not.toContain(draft.texts.instructions);
    });

    it('Черновик с ошибками и без заметки — версия не создаётся', async () => {
      const { id } = await draftWith(['pending.tool']);
      const bad = await publish(id, author);
      expect(bad.status).toBe(422);
      expect(bad.body.code).toBe('invalid_draft');
      const { id: id2 } = await draftWith();
      const noNote = await publish(id2, author, null);
      expect(noNote.status).toBe(400);
      expect(noNote.body.code).toBe('note_required');
      expect(await current(id)).toBeNull();
      expect(await current(id2)).toBeNull();
    });

    it('Сбой хранилища: версия не создаётся, указатель и черновик не меняются', async () => {
      const { id } = await draftWith();
      store.failNextPut = true;
      const r = await publish(id, author);
      expect(r.status).toBe(503);
      expect(await current(id)).toBeNull();
      const [{ n }] = await ds().query(
        `SELECT COUNT(*)::int AS n FROM agent_version WHERE "agentId" = $1`,
        [id],
      );
      expect(n).toBe(0);
      expect((await api('get', `/${id}/draft`, author)).status).toBe(200);
    });

    it('Тексты прежних версий не меняются', async () => {
      const { id } = await draftWith();
      await publish(id, author).expect(200);
      await api('post', `/${id}/draft`, author).expect(200);
      await save(id, author, (d) => ({
        ...d,
        texts: { ...d.texts, instructions: 'Инструкции v2' },
      }));
      await publish(id, author, 'v2').expect(200);
      const v1 = JSON.parse(
        (await internal(`/agents/${id}/versions/1`)).text,
      ).spec;
      const v2 = JSON.parse(
        (await internal(`/agents/${id}/versions/2`)).text,
      ).spec;
      expect(await store.getText(v1.instructions)).toBe(
        'Найди платежи через /stock.get.',
      );
      expect(await store.getText(v2.instructions)).toBe('Инструкции v2');
    });

    it('Публикация без права: 403, версия не создаётся', async () => {
      const { id } = await draftWith(['stock.get'], editorOnly);
      const r = await publish(id, editorOnly);
      expect(r.status).toBe(403);
      expect(await current(id)).toBeNull();
    });
  });

  describe('проверка вторым человеком', () => {
    it('Автор публикует более опасную версию — «на проверке», версии нет; проверяющий публикует — в аудите оба', async () => {
      const { id } = await draftWith(['stock.get', 'po.create']);
      const a = await publish(id, author, 'запись заказов');
      expect(a.body).toMatchObject({
        state: 'review',
        risks: [expect.objectContaining({ code: 'tool_added' })],
      });
      expect(await current(id)).toBeNull();
      expect((await api('get', `/${id}/draft`, author)).body).toMatchObject({
        state: 'review',
        submittedBy: author.ref,
        note: 'запись заказов',
      });
      // Author cannot "approve" themselves via a repeated request.
      expect((await publish(id, author)).body.state).toBe('review');
      const b = await publish(id, reviewer, null);
      expect(b.body).toMatchObject({
        state: 'published',
        version: 1,
        reviewedBy: reviewer.ref,
      });
      const [p] = (await audit(id)).filter(
        (x) => x.action === 'agent.published_from_builder',
      );
      expect(p).toMatchObject({
        actor: reviewer.ref,
        details: expect.objectContaining({
          author: author.ref,
          reviewer: reviewer.ref,
        }),
      });
      expect((await audit(id)).map((x) => x.action)).toEqual([
        'agent.created_in_builder',
        'agent.draft_submitted',
        'agent.draft_submitted',
        'agent.published_from_builder',
      ]);
    });

    it('Проверяющий отклоняет: версии нет, черновик у автора с причиной', async () => {
      const { id } = await draftWith(['stock.get', 'po.create']);
      await publish(id, author, 'запись');
      expect(
        (
          await api('post', `/${id}/draft/reject`, author, {
            reason: 'сам себе',
          })
        ).status,
      ).toBe(403);
      const r = await api('post', `/${id}/draft/reject`, reviewer, {
        reason: 'нужно согласование на po.create',
      });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        state: 'draft',
        reviewNote: 'нужно согласование на po.create',
      });
      expect(await current(id)).toBeNull();
      expect((await audit(id)).map((x) => x.action)).toContain(
        'agent.draft_rejected',
      );
    });

    it('Правка во время проверки возвращает черновик в «черновик»: нужна новая отправка', async () => {
      const { id } = await draftWith(['stock.get', 'po.create']);
      await publish(id, author, 'запись');
      await save(id, author, (d) => ({
        ...d,
        meta: { ...d.meta, description: 'ещё правка' },
      }));
      expect((await api('get', `/${id}/draft`, author)).body).toMatchObject({
        state: 'draft',
        submittedBy: null,
      });
      // Reviewer cannot publish an unsubmitted draft — it is submitted for review on their behalf instead.
      expect((await publish(id, reviewer, 'посмотрю')).body.state).toBe(
        'review',
      );
      expect(await current(id)).toBeNull();
    });

    it('Не стало опаснее — автор публикует сам', async () => {
      const { id } = await draftWith(['stock.get']);
      expect((await publish(id, author)).body).toMatchObject({
        state: 'published',
        reviewedBy: null,
      });
    });
  });

  describe('откат и агенты из CI', () => {
    it('Откат на прежнюю версию: новые запуски получают её, поздняя версия остаётся', async () => {
      const { id } = await draftWith();
      await publish(id, author).expect(200);
      await api('post', `/${id}/draft`, author).expect(200);
      await save(id, author, (d) => ({
        ...d,
        texts: { ...d.texts, instructions: 'v2' },
      }));
      await publish(id, author, 'v2').expect(200);
      expect(
        (await api('post', `/${id}/rollback`, author, { version: 1 })).status,
      ).toBe(400);
      const r = await api('post', `/${id}/rollback`, author, {
        version: 1,
        reason: 'v2 путает инвойсы',
      });
      expect(r.body).toEqual({ id, currentVersion: 1 });
      expect(await current(id)).toBe(1);
      expect((await internal(`/agents/${id}/versions/2`)).status).toBe(200);
      expect(
        (
          await api('post', `/${id}/rollback`, editorOnly, {
            version: 2,
            reason: 'x',
          })
        ).status,
      ).toBe(403);
      await api('post', `/${id}/rollback`, author, {
        version: 2,
        reason: 'вернули',
      }).expect(200);
      expect(await current(id)).toBe(2);
      expect(
        (await audit(id)).filter((x) => x.action === 'agent.rolled_back'),
      ).toHaveLength(2);
    });

    it('Агент из CI: только просмотр; «Перевести в конструктор» — черновик из версии и аудит; загрузка из CI потом отклоняется', async () => {
      const id = slug('ci');
      const spec = {
        id,
        version: 1,
        owner: {
          tenant: process.env.CORTEX_TENANT as string,
          createdBy: author.ref,
        },
        model: { provider: 'deepseek', id: 'deepseek-chat' },
        instructions: `blob://specs/${id}/instructions.md`,
        tools: [{ ref: `registry:${tool}@1` }],
        limits: { maxSteps: 50, maxTokens: 1_000_000, timeout: '15m' },
      };
      store.objects.set(`specs/${id}/instructions.md`, 'из CI');
      const up = () =>
        request(t.url)
          .post('/internal/v1/agents/versions')
          .set('Authorization', `Bearer ${ci}`)
          .send({ spec, title: 'Из CI' });
      expect((await up()).status).toBe(201);
      await request(t.url)
        .post(`/api/v1/agents/${id}/versions/1/publish`)
        .auth(author.token, bearer)
        .send({})
        .expect(200);
      const ro = await api('post', `/${id}/draft`, author);
      expect(ro.status).toBe(409);
      expect(ro.body.code).toBe('agent_managed_by_ci');
      expect((await api('post', `/${id}/adopt`, reader)).status).toBe(403);
      const a = await api('post', `/${id}/adopt`, author);
      expect(a.status).toBe(200);
      expect(a.body).toMatchObject({
        baseVersion: 1,
        texts: { instructions: 'из CI' },
        meta: { title: 'Из CI' },
      });
      expect((await audit(id)).map((x) => x.action)).toContain(
        'agent.adopted_into_builder',
      );
      const again = await up();
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('agent_managed_by_builder');
    });

    it('Роли запуска из «Доступа»: после публикации агент виден ролям из списка', async () => {
      const runner = await createRole(t);
      const emp = await createUser(t, { roles: [runner] });
      const { id } = await draftWith();
      await save(id, author, (d) => ({
        ...d,
        meta: { ...d.meta, run: [runner.name] },
      }));
      // New run role expands access, but access is not diffed for the first version.
      await publish(id, author).expect(200);
      const r = await internal(`/users/user:${emp.user.id}/agents`);
      expect(r.body.agents.map((x: { id: string }) => x.id)).toContain(id);
    });

    it('generic-page-agent: каталог скрывает systemOnly и системных агентов, помечает page.create@1 locked, а мутации page-builder дают 403 system_agent_immutable', async () => {
      const cat = await api('get', '/builder/catalog', author);
      expect(cat.status).toBe(200);
      const regGroup = cat.body.groups.find(
        (g: { ref: string }) => g.ref === 'registry',
      );
      const regKeys = regGroup.tools.map((x: { key: string }) => x.key);
      expect(regKeys).toContain('registry:page.create@1');
      expect(regKeys).not.toContain('registry:page.write_files@1');
      expect(regKeys).not.toContain('registry:page.review@1');
      expect(
        regGroup.tools.find(
          (x: { key: string }) => x.key === 'registry:page.create@1',
        ),
      ).toMatchObject({ locked: true, autoAttach: 'client-facing' });
      expect(
        cat.body.agents.some((a: { id: string }) => a.id === 'page-builder'),
      ).toBe(false);

      // Summary & read-only content endpoint work cleanly for page-builder.
      const sum = await api('get', '/page-builder/builder', reader);
      expect(sum.status).toBe(200);
      expect(sum.body).toMatchObject({
        id: 'page-builder',
        origin: 'platform',
        kind: 'system',
        source: 'platform',
        owner: 'platform',
      });
      const content = await api(
        'get',
        `/page-builder/versions/${sum.body.currentVersion}/content`,
        reader,
      );
      expect(content.status).toBe(200);
      expect(content.body.texts.instructions.length).toBeGreaterThan(100);
      expect(Object.keys(content.body.texts.skills)).toHaveLength(7);

      // All builder mutation routes on page-builder return 403 system_agent_immutable.
      const createRes = await api('post', '', author, {
        title: 'Fake',
        id: 'page-builder',
      });
      expect([createRes.status, createRes.body.code]).toEqual([
        403,
        'system_agent_immutable',
      ]);
      for (const [method, path, body] of [
        ['post', '/page-builder/draft', {}],
        [
          'put',
          '/page-builder/draft',
          { revision: 1, spec: {}, texts: {}, meta: {} },
        ],
        ['post', '/page-builder/adopt', {}],
        ['post', '/page-builder/draft/publish', { note: 'x' }],
        ['post', '/page-builder/draft/reject', { reason: 'x' }],
        ['post', '/page-builder/rollback', { version: 1, reason: 'x' }],
        ['post', '/page-builder/draft/assist', { messages: [{}], form: {} }],
        [
          'put',
          '/page-builder/draft/assist/history',
          { messages: [], lines: [] },
        ],
      ] as const) {
        const res = await api(method, path, author, body as object);
        expect([res.status, res.body.code]).toEqual([
          403,
          'system_agent_immutable',
        ]);
      }
    });

    it('docx-editor: каталог конструктора помечает все 4 client-facing инструмента locked, а их присутствие в черновике не вызывает «Стало опаснее»', async () => {
      const cat = await api('get', '/builder/catalog', author);
      expect(cat.status).toBe(200);
      const regGroup = cat.body.groups.find(
        (g: { ref: string }) => g.ref === 'registry',
      );
      for (const key of [
        'registry:page.create@1',
        'registry:doc.create@1',
        'registry:doc.read@1',
        'registry:doc.edit@1',
      ]) {
        expect(
          regGroup.tools.find((x: { key: string }) => x.key === key),
        ).toMatchObject({
          key,
          riskClass: 'read',
          locked: true,
          autoAttach: 'client-facing',
          managedByPlatform: true,
        });
      }

      // Adding doc.*@1 / page.create@1 to a custom agent draft does NOT raise risk or require review.
      const { id } = await draftWith();
      await publish(id, author).expect(200);
      await api('post', `/${id}/draft`, author).expect(200);
      await save(id, author, (d) => ({
        ...d,
        spec: {
          ...d.spec,
          tools: [
            ...((d.spec.tools as object[]) ?? []),
            { ref: 'registry:page.create@1' },
            { ref: 'registry:doc.create@1' },
            { ref: 'registry:doc.read@1' },
            { ref: 'registry:doc.edit@1' },
          ],
        },
      }));

      const diff = await api('get', `/${id}/draft/diff`, author);
      expect(diff.status).toBe(200);
      expect(diff.body.raisesRisk).toBe(false);
      expect(diff.body.risks).toEqual([]);

      const pub = await publish(id, author, 'добавлены платформенные doc.*');
      expect(pub.status).toBe(200);
      expect(pub.body).toMatchObject({ state: 'published', version: 2 });
    });
  });
});
