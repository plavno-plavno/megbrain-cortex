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

  it('миграции откатываются и применяются снова', async () => {
    await ds.undoLastMigration();
    const after: { n: string }[] = await ds.query(
      "SELECT count(*)::text AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user'",
    );
    expect(after[0].n).toBe('0');
    await ds.runMigrations();
    // Откат стёр данные сидов — восстановить их для остальных тестов.
    const ctx = await NestFactory.createApplicationContext(SeedModule, {
      logger: ['error'],
    });
    await runSeeds(ctx);
    await ctx.close();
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
