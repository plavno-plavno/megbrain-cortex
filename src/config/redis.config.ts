import { registerAs } from '@nestjs/config';
import { RedisConfig } from './config.type';
import { IsOptional } from 'class-validator';
import validateConfig from 'src/utils/validate-config';

class EnvironmentVariablesValidator {
  @IsOptional()
  REDIS_HOST: string;
}
export default registerAs<RedisConfig>('redis', () => {
  validateConfig(process.env, EnvironmentVariablesValidator);
  return {
    redisHost: process.env.REDIS_HOST ?? '',
  };
});
