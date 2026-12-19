import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModuleOptions, TypeOrmOptionsFactory } from '@nestjs/typeorm';
import { AllConfigType } from '@config/config.type';

@Injectable()
export class TypeOrmConfigService implements TypeOrmOptionsFactory {
  constructor(private configService: ConfigService<AllConfigType>) {}

  createTypeOrmOptions(): TypeOrmModuleOptions {
    const dbType = this.configService.get('database.type', { infer: true });
    return {
      type: dbType,
      url: this.configService.get('database.url', { infer: true }),
      host: this.configService.get('database.host', { infer: true }),
      port: this.configService.get('database.port', { infer: true }),
      username: this.configService.get('database.username', { infer: true }),
      password: this.configService.get('database.password', { infer: true }),
      database: this.configService.get('database.name', { infer: true }),
      synchronize: this.configService.get('database.synchronize', {
        infer: true,
      }),
      dropSchema: false,
      keepConnectionAlive: true,
      // An undefined value in a where condition is a defect, not a filter.
      // TypeORM's default is to drop the property — and with it the whole
      // condition, nested relations included — so `where: { user: { id } }`
      // with an undefined id stops meaning "this user's rows" and starts
      // meaning "every row". That is how PN-82's order routes served anyone's
      // order to anyone, and PN-81's subscription lookup picked a stranger's
      // subscription. Throwing turns a silently widened query into a 500 and a
      // stack trace pointing at the caller that forgot the id. Where lifting a
      // filter is deliberate — a capability reading another user's row — the
      // condition is built without the key rather than set to undefined.
      invalidWhereValuesBehavior: { undefined: 'throw', null: 'throw' },
      logging: false,
      // this.configService.get('app.nodeEnv', { infer: true }) !== 'production',
      entities: [__dirname + '/../**/*.entity{.ts,.js}'],
      migrations: [__dirname + '/migrations/*{.ts,.js}'],
      cli: {
        entitiesDir: 'src',
        migrationsDir: 'src/database/migrations',
        subscribersDir: 'subscriber',
      },
      extra: {
        max:
          this.configService.get('database.maxConnections', { infer: true }) ??
          100,
        idleTimeoutMillis:
          this.configService.get('database.idleTimeoutMillis', {
            infer: true,
          }) ?? 30_000,
        connectionTimeoutMillis:
          this.configService.get('database.connectionTimeoutMillis', {
            infer: true,
          }) ?? 5_000,
        ssl: this.configService.get('database.sslEnabled', { infer: true })
          ? {
              rejectUnauthorized: this.configService.get(
                'database.rejectUnauthorized',
                { infer: true },
              ),
              ca:
                this.configService.get('database.ca', { infer: true }) ??
                undefined,
              key:
                this.configService.get('database.key', { infer: true }) ??
                undefined,
              cert:
                this.configService.get('database.cert', { infer: true }) ??
                undefined,
            }
          : undefined,
      },
    } as TypeOrmModuleOptions;
  }
}
