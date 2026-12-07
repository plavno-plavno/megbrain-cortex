// Перед прогоном: чистая схема тестовой базы, все миграции, сиды. Так каждый прогон проверяет и миграции, и сиды.
import 'tsconfig-paths/register';
import './env';
import { NestFactory } from '@nestjs/core';
import { AppDataSource } from '../../src/database/data-source';

export default async function globalSetup(): Promise<void> {
  const ds = AppDataSource.setOptions({ logging: false });
  await ds.initialize();
  await ds.query('DROP SCHEMA public CASCADE');
  await ds.query('CREATE SCHEMA public');
  await ds.runMigrations();
  await ds.destroy();

  const { SeedModule } = await import('../../src/database/seeds/seed.module');
  const { runSeeds } = await import('../../src/database/seeds/run-seed');
  const ctx = await NestFactory.createApplicationContext(SeedModule, {
    logger: ['error'],
  });
  await runSeeds(ctx);
  await ctx.close();
}
