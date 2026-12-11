import { Module } from '@nestjs/common';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { DirectoryLoginService } from './directory-login.service';
import { DirectorySettingsService } from './directory-settings.service';

/**
 * Directory settings and AD password sign-in are separate from sync: SSO imports them, while the mail module
 * (where VaultKv normally comes from) itself depends on SSO. VaultKv is stateless, so a dedicated instance is safe.
 */
@Module({
  providers: [VaultKv, DirectorySettingsService, DirectoryLoginService],
  exports: [DirectorySettingsService, DirectoryLoginService],
})
export class DirectorySettingsModule {}
