import { registerAs } from '@nestjs/config';
import validateConfig from 'src/utils/validate-config'; // Adjust the path as needed

import { IsBoolean, IsString } from 'class-validator';
import { GrafanaConfig } from '@config/config.type';

export class GrafanaConfigValidator {
  @IsBoolean()
  GRAFANA_ENABLED: boolean;

  @IsString()
  GRAFANA_URL: string;

  @IsString()
  APP_NAME: string;
}

export default registerAs<GrafanaConfig>('grafana', () => {
  validateConfig(process.env, GrafanaConfigValidator);
  return {
    grafanaEnabled: process.env.GRAFANA_ENABLED === 'true',
    grafanaUrl: process.env.GRAFANA_URL ?? '',
    appName: process.env.APP_NAME ?? 'nova',
  };
});
