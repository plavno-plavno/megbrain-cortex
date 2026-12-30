import { DirectController } from '@modules/direct/direct.controller';
import { DirectService } from '@modules/direct/direct.service';
import { ReleaseController } from '@modules/client-updates/release.controller';
import { McpModule } from '@modules/mcp/mcp.module';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import JwtTwoFactorGuard from '@utils/guards/common/jwt-two-factor.guard';
import { PermissionGuard } from '@utils/guards/common/permission.guard';
import { UsersModule } from '@modules/users/users.module';
import { AuthModule } from '@modules/auth/auth.module';
import databaseConfig from '@config/database.config';
import authConfig from '@config/auth.config';
import appConfig from '@config/app.config';
import mailConfig from '@config/mail.config';
import redisConfig from '@config/redis.config';
import cortexConfig from '@config/cortex.config';
import ssoConfig from '@config/sso.config';
import mailboxConfig from '@config/mailbox.config';
import { MailboxModule } from '@modules/mailbox/mailbox.module';
import path from 'path';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { I18nModule } from 'nestjs-i18n/dist/i18n.module';
import { HeaderResolver } from 'nestjs-i18n';
import { TypeOrmConfigService } from '@database/typeorm-config.service';
import { MailModule } from '@modules/mail/mail.module';
import { ForgotModule } from '@modules/forgot/forgot.module';
import { LoggerModule } from '@logger/logger.module';
import { DataSource, DataSourceOptions } from 'typeorm';
import { AllConfigType } from '@config/config.type';
import { SessionModule } from '@modules/session/session.module';
import { MailerModule } from '@modules/mailer/mailer.module';
import { OrganizationsModule } from '@modules/organizations/organization.module';
import { DepartmentsModule } from '@modules/departments/department.module';
import { DirectoryModule } from '@modules/directory/directory.module';
import { PermissionsModule } from '@modules/permission/permissions.module';
import { TwofaModule } from '@modules/twofa/twofa.module';
import { RolesModule } from '@modules/role/roles.module';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { RedisModule } from '@infraRedis/redis.module';
import { PolicyModule } from '@modules/policy/policy.module';
import { KeysModule } from '@modules/keys/keys.module';
import { AuthzModule } from '@modules/authz/authz.module';
import { TechnicalAccountsModule } from '@modules/technical-accounts/technical-accounts.module';
import { OutboxModule } from '@modules/outbox/outbox.module';
import { AuditModule } from '@modules/audit/audit.module';
import { DevicesModule } from '@modules/devices/devices.module';
import { SsoModule } from '@modules/sso/sso.module';
import { ProfileModule } from '@modules/profile/profile.module';
import { ToolsModule } from '@modules/tools/tools.module';
import { ConnectionsModule } from '@modules/connections/connections.module';
import { LlmModule } from '@modules/llm/llm.module';
import { AgentsModule } from '@modules/agents/agents.module';
import { RunsModule } from '@modules/runs/runs.module';
import { QuotasModule } from '@modules/quotas/quotas.module';
import { ShutdownModule } from '@modules/shutdown/shutdown.module';
import { TemporalModule } from '@modules/temporal/temporal.module';
import { ObservabilityModule } from '@modules/observability/observability.module';
import { SpacesModule } from '@modules/spaces/spaces.module';
import { ContextsModule } from '@modules/contexts/contexts.module';
import { RegistryModule } from '@modules/connectors/registry.module';
import { ConsoleModule } from '@modules/console/console.module';
import { UtilServices } from '@utils/services/currentUser/utilServices.module';

/** cortex modules (design, decision 1): nova base without store, payments, AI, etc. */
export const ModulesRunning = [
  McpModule,
  UtilServices,
  RedisModule,
  UsersModule,
  AuthModule,
  ForgotModule,
  SessionModule,
  MailModule,
  MailerModule,
  LoggerModule,
  OrganizationsModule,
  PermissionsModule,
  TwofaModule,
  RolesModule,
  EventEmitterModule,
  DepartmentsModule,
  DirectoryModule,
  PolicyModule,
  KeysModule,
  AuthzModule,
  TechnicalAccountsModule,
  OutboxModule,
  AuditModule,
  DevicesModule,
  SsoModule,
  ProfileModule,
  ToolsModule,
  ConnectionsModule,
  LlmModule,
  AgentsModule,
  RunsModule,
  QuotasModule,
  ShutdownModule,
  TemporalModule,
  ObservabilityModule,
  SpacesModule,
  ContextsModule,
  RegistryModule,
  ConsoleModule,
];

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [
        databaseConfig,
        authConfig,
        appConfig,
        redisConfig,
        mailConfig,
        cortexConfig,
        ssoConfig,
        mailboxConfig,
      ],
      envFilePath: ['.env'],
    }),
    TypeOrmModule.forRootAsync({
      useClass: TypeOrmConfigService,
      dataSourceFactory: async (options: DataSourceOptions) => {
        return new DataSource(options).initialize();
      },
    }),
    I18nModule.forRootAsync({
      useFactory: (configService: ConfigService<AllConfigType>) => ({
        fallbackLanguage: configService.getOrThrow('app.fallbackLanguage', {
          infer: true,
        }),
        loaderOptions: { path: path.join(__dirname, '/i18n/'), watch: true },
      }),
      resolvers: [
        {
          use: HeaderResolver,
          useFactory: (configService: ConfigService<AllConfigType>) => {
            return [
              configService.get('app.headerLanguage', {
                infer: true,
              }),
            ];
          },
          inject: [ConfigService],
        },
      ],
      imports: [ConfigModule],
      inject: [ConfigService],
    }),
    ...ModulesRunning,
  ],
  controllers: [ReleaseController, DirectController],
  providers: [
    DirectService,
    // Global guards: every route requires a two-factor-aware JWT and, when
    // @Permission metadata is declared, the matching role permission.
    // Opt out per route or controller with @Public().
    {
      provide: APP_GUARD,
      useClass: JwtTwoFactorGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionGuard,
    },
  ],
})
export class AppModule {}
