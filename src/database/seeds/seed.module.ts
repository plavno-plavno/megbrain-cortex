import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import appConfig from 'src/config/app.config';
import cortexConfig from 'src/config/cortex.config';
import databaseConfig from 'src/config/database.config';
import { AllConfigType } from '@config/config.type';
import { DataSource, DataSourceOptions } from 'typeorm';
import {
  BLOB_STORE,
  DisabledBlobStore,
  S3BlobStore,
} from '@modules/agents/builder/blob-store';
import { PlatformAgentsBootstrapService } from '@modules/agents/platform/platform-agents-bootstrap.service';
import { TypeOrmConfigService } from '../typeorm-config.service';
import { StatusSeedModule } from './status/status-seed.module';
import { UserSeedModule } from './user/user-seed.module';
import { PermissionSeedModule } from './permissions/permissions-seed.module';
import { RolesSeedModule } from './roles/roles-seed.module';
import { OrganizationsSeedModule } from '@database/seeds/organizations/organizations.module';

@Module({
  imports: [
    StatusSeedModule,
    PermissionSeedModule,
    RolesSeedModule,
    UserSeedModule,
    OrganizationsSeedModule,
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, appConfig, cortexConfig],
      envFilePath: ['.env'],
    }),
    TypeOrmModule.forRootAsync({
      useClass: TypeOrmConfigService,
      dataSourceFactory: async (options: DataSourceOptions) => {
        return new DataSource(options).initialize();
      },
    }),
  ],
  providers: [
    PlatformAgentsBootstrapService,
    {
      provide: BLOB_STORE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AllConfigType>) => {
        const s3 = config.get('cortex', { infer: true })?.s3;
        return s3 ? new S3BlobStore(s3) : new DisabledBlobStore();
      },
    },
  ],
})
export class SeedModule {}
