/**
 * Учётки внутреннего API:
 *   npm run account -- create <name> <permission>[,<permission>…]   — печатает токен один раз
 *   npm run account -- disable <name>
 * Права: `internal:runtime` (megabrain-core), `internal:ci` (загрузка версий агентов),
 * `internal:tools` (регистрация инструментов при релизе воркеров), `internal:ping`.
 */
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, DataSourceOptions } from 'typeorm';
import appConfig from 'src/config/app.config';
import databaseConfig from 'src/config/database.config';
import { TypeOrmConfigService } from 'src/database/typeorm-config.service';
import { TechnicalAccount } from 'src/modules/technical-accounts/technical-account.entity';
import { TechnicalAccountsService } from 'src/modules/technical-accounts/technical-accounts.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, appConfig],
      envFilePath: ['.env'],
    }),
    TypeOrmModule.forRootAsync({
      useClass: TypeOrmConfigService,
      dataSourceFactory: async (o: DataSourceOptions) =>
        new DataSource(o).initialize(),
    }),
    TypeOrmModule.forFeature([TechnicalAccount]),
  ],
  providers: [TechnicalAccountsService],
})
class CliModule {}

async function main() {
  const [cmd, name, perms] = process.argv.slice(2);
  const app = await NestFactory.createApplicationContext(CliModule, {
    logger: ['error'],
  });
  const svc = app.get(TechnicalAccountsService);
  try {
    if (cmd === 'create' && name) {
      const { token } = await svc.upsert(
        name,
        (perms ?? '').split(',').filter(Boolean),
      );
      process.stdout.write(`${token}\n`);
    } else if (cmd === 'disable' && name) {
      await svc.disable(name);
    } else {
      process.stderr.write('usage: create <name> <perm,…> | disable <name>\n');
      process.exitCode = 2;
    }
  } finally {
    await app.close();
  }
}
void main();
