import { MailerModule } from '@modules/mailer/mailer.module';
import { GoogleRequestsController } from './google-approval';
import { DirectorySettingsModule } from '@modules/directory/directory-settings.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '@modules/audit/audit.module';
import { DynamicClientsService } from './dynamic-clients.service';
import { McpSettingsService } from './mcp-settings.service';
import { OAuthClientEntity, OAuthConsentEntity } from './oauth-client.entity';
import { JwtModule } from '@nestjs/jwt';
import { AuthModule } from '@modules/auth/auth.module';
import { UsersModule } from '@modules/users/users.module';
import { SessionModule } from '@modules/session/session.module';
import { DevicesModule } from '@modules/devices/devices.module';
import { OAuthController } from './oauth.controller';
import { OAuthStore } from './oauth-store';
import { OidcClient } from './oidc-client';
import { SsoService } from './sso.service';
import { UserProvisioning } from './user-provisioning';
import { ProvisioningModule } from '@modules/provisioning/provisioning.module';

@Module({
  imports: [
    MailerModule,
    AuthModule,
    UsersModule,
    SessionModule,
    DevicesModule,
    ProvisioningModule,
    JwtModule.register({}),
    AuditModule,
    DirectorySettingsModule,
    TypeOrmModule.forFeature([OAuthClientEntity, OAuthConsentEntity]),
  ],
  controllers: [OAuthController, GoogleRequestsController],
  providers: [
    SsoService,
    OidcClient,
    OAuthStore,
    UserProvisioning,
    DynamicClientsService,
    McpSettingsService,
  ],
  exports: [OAuthStore, DynamicClientsService, McpSettingsService],
})
export class SsoModule {}
