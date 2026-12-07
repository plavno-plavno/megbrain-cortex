import { FactoryProvider } from '@nestjs/common';
import Redis from 'ioredis';
import { ConfigService } from '@nestjs/config';

export const redisClientFactory: FactoryProvider<Redis> = {
  provide: 'RedisClient',
  useFactory: (configService: ConfigService) => {
    const host = configService.get<string>('redis.redisHost', { infer: true });
    // ioredis accepts a redis:// connection string and connects automatically.
    const redisClient = host ? new Redis(host) : new Redis();

    redisClient.on('error', (e: Error) => {
      console.error(`Redis connection failed: ${e}`);
    });

    return redisClient;
  },
  inject: [ConfigService],
};
