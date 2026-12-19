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
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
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

/** cortex installation settings. */
export type CortexConfig = {
  /** Installation tenant (`tenant`): one per installation, embedded into tokens and events. */
  tenant: string;
  /** `iss` of issued tokens. */
  issuer: string;
  /** Session token TTL in seconds (default 1 hour). */
  sessionTokenTtlSec: number;
  /** Capability token TTL in seconds (default 5 minutes). */
  capabilityTokenTtlSec: number;
  /** Token permission-set size threshold in bytes; hashed above this (default 8 KB). */
  toolsHashThresholdBytes: number;
  /** Encryption key for private signing keys in the database (32 bytes, base64). */
  keyEncryptionKey: string;
  /**
   * Execution runtime for user provisioning (user-provisioning): Temporal address, namespace
   * (defaults to the installation tenant), and provisioning workflow queue. `null` — provisioning is not started.
   */
  temporal: { address: string; namespace: string; taskQueue: string } | null;
  /**
   * MCP Toolbox for databases connected by the wizard: URL (toolsets at `{url}/mcp/{id}`) and config
   * folder read by toolbox with hot reload. `null` — wizard is disabled.
   */
  toolbox: { url: string; configDir: string } | null;
  /**
   * Platform object storage (S3; SeaweedFS on the dev stack): agent builder writes instruction
   * and skill texts here for version `blob://` references. Key = prefix + reference path, as read by core.
   * `null` — publishing from the builder is disabled.
   */
  s3: {
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    prefix: string;
    region: string;
  } | null;
  /** Kafka/Redpanda brokers for consuming `mb.agent.events` (from `CORTEX_KAFKA_BROKERS` / `KAFKA_BROKERS`). */
  kafkaBrokers: string[];
  /** Internal URL and service token for the Space service for aggregate summaries; `null` — disabled. */
  space: { url: string; token: string | null } | null;
  /** Autostart background `ObservabilityConsumer` (`CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART !== 'false'`). */
  observabilityConsumerAutostart: boolean;
};

export interface GrafanaConfig {
  grafanaEnabled: boolean;
  grafanaUrl: string;
  appName: string;
}
