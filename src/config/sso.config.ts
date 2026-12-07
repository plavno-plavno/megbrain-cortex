import { registerAs } from '@nestjs/config';
import { IsOptional, IsString, IsUrl } from 'class-validator';
import validateConfig from 'src/utils/validate-config';

/** Публичный клиент OAuth cortex: десктоп-клиент, консоль администратора. */
export interface OAuthClient {
  readonly id: string;
  readonly redirectUris: readonly string[];
}

export type SsoConfig = {
  /** Внешний адрес cortex: на него OIDC-провайдер возвращает пользователя (`/oauth/callback`). */
  publicUrl: string;
  /** OIDC-провайдер клиента; без него вход — локальный (только для первичной настройки и стенда). */
  oidc: {
    issuer: string;
    clientId: string;
    clientSecret: string;
    scopes: string;
    groupsClaim: string;
  } | null;
  /** Отображение групп каталога клиента на роли cortex: `группа → [роли]`. */
  groupRoles: Record<string, string[]>;
  /** Роль сотрудника, у которого ни одна группа не отображена. */
  defaultRole: string;
  clients: OAuthClient[];
};

class EnvironmentVariablesValidator {
  @IsOptional()
  @IsUrl({ require_tld: false, require_protocol: true })
  CORTEX_OIDC_ISSUER: string;

  @IsOptional()
  @IsString()
  CORTEX_OIDC_CLIENT_ID: string;

  @IsOptional()
  @IsString()
  CORTEX_OIDC_CLIENT_SECRET: string;

  @IsOptional()
  @IsString()
  CORTEX_OIDC_GROUP_ROLES: string;

  @IsOptional()
  @IsString()
  CORTEX_OAUTH_CLIENTS: string;
}

const DEFAULT_CLIENTS: OAuthClient[] = [
  { id: 'megabrain-desktop', redirectUris: ['megabrain://auth/callback'] },
];

function parseJson<T>(name: string, raw: string | undefined, d: T): T {
  if (!raw) return d;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`${name} must be JSON`);
  }
}

export default registerAs<SsoConfig>('sso', () => {
  validateConfig(process.env, EnvironmentVariablesValidator);
  const e = process.env;
  const issuer = e.CORTEX_OIDC_ISSUER?.replace(/\/+$/, '');
  if (issuer && !e.CORTEX_OIDC_CLIENT_ID) {
    throw new Error(
      'CORTEX_OIDC_CLIENT_ID is required with CORTEX_OIDC_ISSUER',
    );
  }
  const extraAdmin = e.CORTEX_ADMIN_REDIRECT_URI
    ? [{ id: 'megabrain-admin', redirectUris: [e.CORTEX_ADMIN_REDIRECT_URI] }]
    : [];
  return {
    publicUrl: (
      e.CORTEX_PUBLIC_URL ||
      e.CORTEX_ISSUER ||
      e.BACKEND_DOMAIN ||
      ''
    ).replace(/\/+$/, ''),
    oidc: issuer
      ? {
          issuer,
          clientId: e.CORTEX_OIDC_CLIENT_ID as string,
          clientSecret: e.CORTEX_OIDC_CLIENT_SECRET ?? '',
          scopes: e.CORTEX_OIDC_SCOPES || 'openid email profile',
          groupsClaim: e.CORTEX_OIDC_GROUPS_CLAIM || 'groups',
        }
      : null,
    groupRoles: parseJson(
      'CORTEX_OIDC_GROUP_ROLES',
      e.CORTEX_OIDC_GROUP_ROLES,
      {},
    ),
    defaultRole: e.CORTEX_DEFAULT_ROLE || 'employee',
    clients: [
      ...parseJson<OAuthClient[]>(
        'CORTEX_OAUTH_CLIENTS',
        e.CORTEX_OAUTH_CLIENTS,
        DEFAULT_CLIENTS,
      ),
      ...extraAdmin,
    ],
  };
});
