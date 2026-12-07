import { DataSource } from 'typeorm';
import { NestFactory } from '@nestjs/core';
import { AppDataSource } from '../../src/database/data-source';
import { SeedModule } from '../../src/database/seeds/seed.module';
import { runSeeds } from '../../src/database/seeds/run-seed';

// Задачи 1.2 и 1.4: схема без таблиц убранных модулей, сиды дают одну организацию и оператора.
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
});
