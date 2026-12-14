import { DataSource } from 'typeorm';
import { NestFactory } from '@nestjs/core';
import { AppDataSource } from '../../src/database/data-source';
import { SeedModule } from '../../src/database/seeds/seed.module';
import { runSeeds } from '../../src/database/seeds/run-seed';

// Tasks 1.2 and 1.4: schema without tables of removed modules, seeds provide one organization and an operator.
describe('схема и сиды', () => {
  let ds: DataSource;
  beforeAll(async () => {
    ds = await AppDataSource.setOptions({ logging: false }).initialize();
  });
  afterAll(() => ds.destroy());

  it('в схеме нет таблиц убранных модулей', async () => {
    const rows: { table_name: string }[] = await ds.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
    );
    const names = rows.map((r) => r.table_name);
    for (const gone of [
      'order',
      'cart_item',
      'shipping_address',
      'billing_address',
      'stripe_account',
      'widget',
      'kanban',
      'task',
      'subscribe_plan',
      'file',
      'mcp_servers',
      'user_widgets_widget',
      'user_kanbans_kanban',
    ]) {
      expect(names).not.toContain(gone);
    }
    expect(names).toEqual(
      expect.arrayContaining(['user', 'role', 'permission', 'session']),
    );
  });

  const executed = async (): Promise<string[]> =>
    (await ds.query('SELECT name FROM migrations ORDER BY id')).map(
      (r: { name: string }) => r.name,
    );
  const revertUntil = async (pred: (names: string[]) => boolean) => {
    while (!pred(await executed())) await ds.undoLastMigration();
  };
  const reseed = async () => {
    const ctx = await NestFactory.createApplicationContext(SeedModule, {
      logger: ['error'],
    });
    await runSeeds(ctx);
    await ctx.close();
  };

  it('миграции откатываются полностью и применяются снова', async () => {
    await revertUntil((n) => n.length === 0);
    const after: { n: string }[] = await ds.query(
      "SELECT count(*)::text AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user'",
    );
    expect(after[0].n).toBe('0');
    await ds.runMigrations();
    await reseed();
  });

  it('2.3: миграция ролей переносит прежнюю роль пользователя в связь многие-ко-многим', async () => {
    await revertUntil((n) => !n.some((x) => x.startsWith('RolesKeysAuthz')));
    const [{ id: roleId }] = await ds.query(
      "INSERT INTO role (name, description) VALUES ('legacy-role', 'x') RETURNING id",
    );
    const [{ id: userId }] = await ds.query(
      `INSERT INTO "user" (email, "roleId") VALUES ('legacy@acme.local', $1) RETURNING id`,
      [roleId],
    );
    await ds.runMigrations();
    expect(
      await ds.query('SELECT "roleId" FROM user_role WHERE "userId" = $1', [
        userId,
      ]),
    ).toEqual([{ roleId }]);
    await ds.query('DELETE FROM "user" WHERE id = $1', [userId]);
    await ds.query('DELETE FROM role WHERE id = $1', [roleId]);
  });

  it('сиды: одна организация и оператор платформы', async () => {
    const [{ n }] = await ds.query(
      'SELECT count(*)::int AS n FROM organizations',
    );
    expect(n).toBe(1);
    const ops = await ds.query('SELECT email FROM "user"');
    expect(ops).toEqual([{ email: process.env.CORTEX_OPERATOR_EMAIL }]);
  });

  it('generic-page-agent & docx-editor: 11 платформенных инструментов в builtin_tool (8 page.* + 3 doc.*), обратимость StructuredDocxTools и триггер agent_system_no_delete', async () => {
    const queryPlatformTools = () =>
      ds.query<
        {
          name: string;
          version: number;
          queue: string;
          riskClass: string;
          systemOnly: boolean;
          autoAttach: string;
          managedByPlatform: boolean;
          inputSchema: unknown;
          outputSchema: unknown;
          release: string;
        }[]
      >(
        `SELECT name, version, queue, "riskClass", "systemOnly", "autoAttach", "managedByPlatform", "inputSchema", "outputSchema", release
           FROM "builtin_tool"
          WHERE "managedByPlatform" = true
          ORDER BY name ASC`,
      );

    const rows = await queryPlatformTools();
    expect(rows).toHaveLength(11);
    const create = rows.find((r) => r.name === 'page.create');
    expect(create).toMatchObject({
      version: 1,
      queue: 'system',
      riskClass: 'read',
      systemOnly: false,
      autoAttach: 'client-facing',
      managedByPlatform: true,
    });
    expect(create?.inputSchema).toBeTruthy();
    expect(create?.outputSchema).toBeTruthy();

    const docTools = rows.filter((r) => r.name.startsWith('doc.'));
    expect(docTools.map((t) => t.name)).toEqual([
      'doc.create',
      'doc.edit',
      'doc.read',
    ]);
    for (const dt of docTools) {
      expect(dt).toMatchObject({
        version: 1,
        queue: 'docs',
        riskClass: 'read',
        systemOnly: false,
        autoAttach: 'client-facing',
        managedByPlatform: true,
        release: 'platform:docx-editor@1',
      });
      expect(dt.inputSchema).toBeTruthy();
      expect(dt.outputSchema).toBeTruthy();
    }

    const sysTools = rows.filter(
      (r) => r.name.startsWith('page.') && r.name !== 'page.create',
    );
    expect(sysTools).toHaveLength(7);
    expect(sysTools.every((t) => t.systemOnly && t.riskClass === 'read')).toBe(
      true,
    );
    expect(
      sysTools
        .filter((t) => t.queue === 'sandbox')
        .map((t) => t.name)
        .sort(),
    ).toEqual([
      'page.behave',
      'page.build',
      'page.check',
      'page.load_data',
      'page.snapshot',
      'page.write_files',
    ]);
    expect(sysTools.find((t) => t.name === 'page.review')?.queue).toBe('llm');

    // Revert StructuredDocxTools migration: deletes strictly the 3 doc.*@1 rows, keeping all 8 page.*@1 rows intact.
    await revertUntil(
      (n) => !n.some((x) => x.startsWith('StructuredDocxTools')),
    );
    const afterRevert = await queryPlatformTools();
    expect(afterRevert).toHaveLength(8);
    expect(afterRevert.every((r) => r.name.startsWith('page.'))).toBe(true);

    // Re-running migrations idempotently restores all 11 platform tools.
    await ds.runMigrations();
    const afterRerun = await queryPlatformTools();
    expect(afterRerun).toHaveLength(11);
    expect(
      afterRerun.filter((r) => r.name.startsWith('doc.')).map((r) => r.name),
    ).toEqual(['doc.create', 'doc.edit', 'doc.read']);

    // Ensure a system agent row exists (after migration revert+run above, before seeds) so FOR EACH ROW trigger fires.
    await ds.query(
      `INSERT INTO "agent" (id, title, description, origin, kind, source, "ownerId", status)
       VALUES ('page-builder', 'Конструктор страниц', '', 'platform', 'system', 'platform', NULL, 'active')
       ON CONFLICT (id) DO NOTHING`,
    );

    // Direct SQL DELETE of system agent `page-builder` MUST be blocked by trigger `agent_system_no_delete`.
    await expect(
      ds.query(`DELETE FROM "agent" WHERE id = 'page-builder'`),
    ).rejects.toThrow(/system agent cannot be deleted/i);
  });

  it('token-quotas: таблицы квот, дефолтная строка quota_policy(1), колонки role/departments и обратимость миграции', async () => {
    const policyRows = await ds.query(
      `SELECT id, session_window_hours, weekly_reset_day, weekly_reset_hour, timezone, input_weight, cached_input_weight, output_weight
         FROM "quota_policy" WHERE id = 1`,
    );
    expect(policyRows).toEqual([
      {
        id: 1,
        session_window_hours: 5,
        weekly_reset_day: 1,
        weekly_reset_hour: 0,
        timezone: 'UTC',
        input_weight: 0.25,
        cached_input_weight: 0.05,
        output_weight: 1,
      },
    ]);

    const tableRows: { table_name: string }[] = await ds.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('quota_policy', 'user_quota_override', 'quota_usage_window', 'quota_usage_entry')`,
    );
    expect(tableRows.map((r) => r.table_name).sort()).toEqual([
      'quota_policy',
      'quota_usage_entry',
      'quota_usage_window',
      'user_quota_override',
    ]);

    const colRows: { table_name: string; column_name: string }[] =
      await ds.query(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name IN ('role', 'departments')
            AND column_name IN ('session_quota_units', 'weekly_quota_units')
          ORDER BY table_name, column_name`,
      );
    expect(colRows).toEqual([
      { table_name: 'departments', column_name: 'session_quota_units' },
      { table_name: 'departments', column_name: 'weekly_quota_units' },
      { table_name: 'role', column_name: 'session_quota_units' },
      { table_name: 'role', column_name: 'weekly_quota_units' },
    ]);

    // Revert StructuredTokenQuotas and verify clean rollback + re-apply
    await ds.undoLastMigration();
    const afterUndo: { table_name: string }[] = await ds.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('quota_policy', 'user_quota_override', 'quota_usage_window', 'quota_usage_entry')`,
    );
    expect(afterUndo).toEqual([]);

    await ds.runMigrations();
    const afterReapply = await ds.query(
      `SELECT id FROM "quota_policy" WHERE id = 1`,
    );
    expect(afterReapply).toEqual([{ id: 1 }]);
  });
});
