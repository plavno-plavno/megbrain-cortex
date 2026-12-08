import { Module } from '@nestjs/common';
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
    AuthModule,
    UsersModule,
    SessionModule,
    DevicesModule,
    ProvisioningModule,
    JwtModule.register({}),
  ],
  controllers: [OAuthController],
  providers: [SsoService, OidcClient, OAuthStore, UserProvisioning],
  exports: [OAuthStore],
})
export class SsoModule {}
