export type AppConfig = {
  nodeEnv: string;
  name: string;
  workingDirectory: string;
  frontendDomain?: string;
  frontendAuthPrefix?: string;
  backendDomain: string;
  host: string;
  port: number;
  apiPrefix: string;
  fallbackLanguage: string;
  headerLanguage: string;
};

export type AppleConfig = {
  appAudience: string[];
  clientID: string;
  teamID: string;
  keyID: string;
  keyFilePath: string;
  callbackURL: string;
};

export type RedisConfig = {
  redisHost: string;
};

export type PaySystemConfig = {
  paysystem: string[];
};

export type ElasticSearchConfig = {
  host: string;
};

export type AiConfig = {
  modelVersion: string;
  modelKey: string;
  primaryLLM: string;
};

export type AiDoc = {
  docsIndexName: string;
};
export type Mixpanel = {
  token: string;
};

export type AuthConfig = {
  secret?: string;
  expires?: string;
  setPasswordExpiresIn?: string;
  refreshSecret?: string;
  refreshExpires?: string;
  otpExpiresIn?: string;
};

export type DatabaseConfig = {
  url?: string;
  // The credentials of the read-only role widget queries run as. Separate on
  // purpose: what a widget may read is decided by the database, not by a
  // pattern in the application.
  readonlyUsername?: string;
  readonlyPassword?: string;
  type?: string;
  host?: string;
  port?: number;
  password?: string;
  name?: string;
  username?: string;
  synchronize?: boolean;
  maxConnections: number;
  sslEnabled?: boolean;
  rejectUnauthorized?: boolean;
  ca?: string;
  key?: string;
  cert?: string;
};

export type FacebookConfig = {
  appId?: string;
  appSecret?: string;
};

export type FileConfig = {
  driver: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  awsDefaultS3Bucket?: string;
  awsDefaultS3Url?: string;
  awsS3Region?: string;
  maxFileSize: number;
};

export type GoogleConfig = {
  clientId?: string;
  clientSecret?: string;
  callbackUrl?: string;
};

export type MailConfig = {
  port: number;
  host?: string;
  user?: string;
  password?: string;
  defaultEmail?: string;
  defaultName?: string;
  ignoreTLS: boolean;
  secure: boolean;
  requireTLS: boolean;
};

export type SendgridConfig = {
  apiKey?: string;
  otpTemplateId?: string;
  fromEmail?: string;
  fromName?: string;
};

export type PaypalConfig = {
  clientId: string;
  clientSecret: string;
  environment: string;
};

export type StripeConfig = {
  stripeSecret: string;
  // One per registered webhook endpoint: Stripe issues a signing secret per
  // endpoint, not per account, and returns it only when the endpoint is
  // created.
  stripeWebhookSecrets: {
    checkoutSuccess: string;
    checkoutFail: string;
    subscriptionUpdated: string;
  };
};

export type TwitterConfig = {
  consumerKey?: string;
  consumerSecret?: string;
};

export type DomainAndPortConfig = {
  domain: string;
  backendPort: string;
  customerPort: string;
};

export type UnstructuredConfig = {
  unstructuredApiKey: string;
  useLocalUnstructured: boolean;
  localUnstructuredPort: string;
};

export type AllConfigType = {
  app: AppConfig;
  apple: AppleConfig;
  auth: AuthConfig;
  database: DatabaseConfig;
  facebook: FacebookConfig;
  file: FileConfig;
  google: GoogleConfig;
  mail: MailConfig;
  sendgrid: SendgridConfig;
  twitter: TwitterConfig;
  redis: RedisConfig;
  paysystem: PaySystemConfig;
  stripe: StripeConfig;
  cortex: CortexConfig;
  sso: import('./sso.config').SsoConfig;
  mailbox: import('./mailbox.config').MailboxConfig;
};

/** Настройки установки cortex. */
export type CortexConfig = {
  /** Клиент установки (`tenant`): один на установку, подставляется в токены и события. */
  tenant: string;
  /** `iss` выдаваемых токенов. */
  issuer: string;
  /** Срок жизни сессионного токена, секунды (по умолчанию 1 час). */
  sessionTokenTtlSec: number;
  /** Срок жизни токена полномочий, секунды (по умолчанию 5 минут). */
  capabilityTokenTtlSec: number;
  /** Порог размера набора прав в токене, байты; выше — хэш (по умолчанию 8 КБ). */
  toolsHashThresholdBytes: number;
  /** Ключ шифрования закрытых ключей подписи в базе (32 байта, base64). */
  keyEncryptionKey: string;
  /**
   * Исполняющий контур для подготовки пользователей (user-provisioning): адрес Temporal, namespace
   * (по умолчанию — клиент установки) и очередь workflow подготовки. `null` — подготовка не запускается.
   */
  temporal: { address: string; namespace: string; taskQueue: string } | null;
  /**
   * MCP Toolbox для баз данных, которые подключает мастер: адрес (наборы — `{url}/mcp/{id}`) и папка
   * конфигурации, которую toolbox читает с горячей перезагрузкой. `null` — мастер выключен.
   */
  toolbox: { url: string; configDir: string } | null;
  /**
   * Хранилище объектов платформы (S3; на стенде — SeaweedFS): сюда конструктор агентов пишет тексты
   * инструкций и навыков по ссылкам `blob://` версии. Ключ = префикс + путь ссылки, как читает core.
   * `null` — публикация из конструктора выключена.
   */
  s3: {
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    prefix: string;
    region: string;
  } | null;
  /** Брокеры Kafka/Redpanda для чтения `mb.agent.events` (из `CORTEX_KAFKA_BROKERS` / `KAFKA_BROKERS`). */
  kafkaBrokers: string[];
  /** Внутренний адрес и технический токен Space-сервиса для агрегатных сводок; `null` — выключен. */
  space: { url: string; token: string | null } | null;
  /** Автозапуск фонового консьюмера `ObservabilityConsumer` (`CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART !== 'false'`). */
  observabilityConsumerAutostart: boolean;
};

export interface GrafanaConfig {
  grafanaEnabled: boolean;
  grafanaUrl: string;
  appName: string;
}
