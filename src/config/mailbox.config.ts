import { registerAs } from '@nestjs/config';

export type MailProviderId = 'google' | 'microsoft';

/** OAuth-приложение почтового провайдера (спека `notification-channels`). */
export interface MailProviderConfig {
  readonly id: MailProviderId;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly scopes: string;
  /** Дополнительные параметры адреса входа: offline-доступ и повторное согласие. */
  readonly extraParams: Record<string, string>;
}

export type MailboxConfig = {
  /** Настроенные провайдеры; без настроек провайдер пользователю не предлагается. */
  providers: Partial<Record<MailProviderId, MailProviderConfig>>;
  /** Хранилище refresh-токенов (API Vault, на стенде — OpenBao), движок KV v2. */
  vault: { address: string; token: string; mount: string } | null;
};

export default registerAs<MailboxConfig>('mailbox', () => {
  const e = process.env;
  const providers: MailboxConfig['providers'] = {};
  if (e.CORTEX_GOOGLE_CLIENT_ID) {
    providers.google = {
      id: 'google',
      clientId: e.CORTEX_GOOGLE_CLIENT_ID,
      clientSecret: e.CORTEX_GOOGLE_CLIENT_SECRET ?? '',
      authorizeUrl:
        e.CORTEX_GOOGLE_AUTHORIZE_URL ||
        'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl:
        e.CORTEX_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
      scopes: 'openid email https://www.googleapis.com/auth/gmail.send',
      extraParams: { access_type: 'offline', prompt: 'consent' },
    };
  }
  if (e.CORTEX_MICROSOFT_CLIENT_ID) {
    const base = (
      e.CORTEX_MICROSOFT_AUTHORITY || 'https://login.microsoftonline.com/common'
    ).replace(/\/+$/, '');
    providers.microsoft = {
      id: 'microsoft',
      clientId: e.CORTEX_MICROSOFT_CLIENT_ID,
      clientSecret: e.CORTEX_MICROSOFT_CLIENT_SECRET ?? '',
      authorizeUrl: `${base}/oauth2/v2.0/authorize`,
      tokenUrl: `${base}/oauth2/v2.0/token`,
      scopes:
        'openid email offline_access https://graph.microsoft.com/Mail.Send',
      extraParams: { prompt: 'select_account' },
    };
  }
  const vault =
    e.CORTEX_VAULT_ADDR && e.CORTEX_VAULT_TOKEN
      ? {
          address: e.CORTEX_VAULT_ADDR.replace(/\/+$/, ''),
          token: e.CORTEX_VAULT_TOKEN,
          mount: e.CORTEX_VAULT_MOUNT || 'secret',
        }
      : null;
  return { providers, vault };
});
