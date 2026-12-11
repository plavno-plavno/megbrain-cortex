// Before the run: clean test database schema, all migrations, seeds. This way each run verifies both migrations and seeds.
import 'tsconfig-paths/register';
import './env';
import { NestFactory } from '@nestjs/core';
import Redis from 'ioredis';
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

  // User IDs start over: Redis keys by user ID from a previous run would interfere.
  const redis = process.env.REDIS_HOST
    ? new Redis(process.env.REDIS_HOST)
    : new Redis();
  for (const pattern of ['phone-verification*', 'notification-test:*']) {
    const keys = await redis.keys(pattern);
    if (keys.length) await redis.del(...keys);
  }
  redis.disconnect();
}
