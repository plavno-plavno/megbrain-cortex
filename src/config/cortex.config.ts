import { registerAs } from '@nestjs/config';
import { IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';
import validateConfig from 'src/utils/validate-config';
import { CortexConfig } from './config.type';

class EnvironmentVariablesValidator {
  /** Решение 1а: клиент установки — настройка, а не значение из запроса. */
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]*$/)
  CORTEX_TENANT: string;

  @IsOptional()
  @IsString()
  CORTEX_ISSUER: string;

  @IsOptional()
  @Matches(/^\d+$/)
  CORTEX_SESSION_TOKEN_TTL_SEC: string;

  @IsOptional()
  @Matches(/^\d+$/)
  CORTEX_CAPABILITY_TOKEN_TTL_SEC: string;

  @IsOptional()
  @Matches(/^\d+$/)
  CORTEX_TOOLS_HASH_THRESHOLD_BYTES: string;

  @IsString()
  @IsNotEmpty()
  CORTEX_KEY_ENCRYPTION_KEY: string;

  @IsOptional()
  @IsString()
  CORTEX_TOOLBOX_URL: string;

  @IsOptional()
  @IsString()
  CORTEX_TOOLBOX_CONFIG_DIR: string;

  @IsOptional()
  @IsString()
  CORTEX_S3_ENDPOINT: string;
}

const int = (v: string | undefined, d: number) =>
  v === undefined || v === '' ? d : parseInt(v, 10);

export default registerAs<CortexConfig>('cortex', () => {
  validateConfig(process.env, EnvironmentVariablesValidator);
  const kek = Buffer.from(
    process.env.CORTEX_KEY_ENCRYPTION_KEY ?? '',
    'base64',
  );
  if (kek.length !== 32) {
    throw new Error('CORTEX_KEY_ENCRYPTION_KEY must be 32 bytes in base64');
  }
  return {
    tenant: process.env.CORTEX_TENANT as string,
    issuer:
      process.env.CORTEX_ISSUER ||
      process.env.BACKEND_DOMAIN ||
      'https://cortex.megabrain.local',
    sessionTokenTtlSec: int(process.env.CORTEX_SESSION_TOKEN_TTL_SEC, 3600),
    capabilityTokenTtlSec: int(
      process.env.CORTEX_CAPABILITY_TOKEN_TTL_SEC,
      300,
    ),
    toolsHashThresholdBytes: int(
      process.env.CORTEX_TOOLS_HASH_THRESHOLD_BYTES,
      8192,
    ),
    keyEncryptionKey: process.env.CORTEX_KEY_ENCRYPTION_KEY as string,
    toolbox:
      process.env.CORTEX_TOOLBOX_URL && process.env.CORTEX_TOOLBOX_CONFIG_DIR
        ? {
            url: process.env.CORTEX_TOOLBOX_URL.replace(/\/+$/, ''),
            configDir: process.env.CORTEX_TOOLBOX_CONFIG_DIR,
          }
        : null,
    s3:
      process.env.CORTEX_S3_ENDPOINT &&
      process.env.CORTEX_S3_BUCKET &&
      process.env.CORTEX_S3_ACCESS_KEY &&
      process.env.CORTEX_S3_SECRET_KEY
        ? {
            endpoint: process.env.CORTEX_S3_ENDPOINT,
            bucket: process.env.CORTEX_S3_BUCKET,
            accessKeyId: process.env.CORTEX_S3_ACCESS_KEY,
            secretAccessKey: process.env.CORTEX_S3_SECRET_KEY,
            prefix: process.env.CORTEX_S3_PREFIX ?? 'platform/',
            region: process.env.CORTEX_S3_REGION || 'us-east-1',
          }
        : null,
    temporal: process.env.CORTEX_TEMPORAL_ADDRESS
      ? {
          address: process.env.CORTEX_TEMPORAL_ADDRESS,
          namespace:
            process.env.CORTEX_TEMPORAL_NAMESPACE ||
            (process.env.CORTEX_TENANT as string),
          taskQueue: process.env.CORTEX_PROVISION_TASK_QUEUE || 'harness',
        }
      : null,
  };
});
