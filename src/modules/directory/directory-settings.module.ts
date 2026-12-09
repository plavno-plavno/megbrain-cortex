import { Module } from '@nestjs/common';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { DirectoryLoginService } from './directory-login.service';
import { DirectorySettingsService } from './directory-settings.service';

/**
 * Настройки каталога и вход паролем AD — отдельно от синхронизации: их импортирует SSO, а модуль почты (откуда
 * обычно берётся VaultKv) сам зависит от SSO. VaultKv без состояния, свой экземпляр безопасен.
 */
@Module({
  providers: [VaultKv, DirectorySettingsService, DirectoryLoginService],
  exports: [DirectorySettingsService, DirectoryLoginService],
})
export class DirectorySettingsModule {}
