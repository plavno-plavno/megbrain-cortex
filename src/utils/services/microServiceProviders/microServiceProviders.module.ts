import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ClientProxyFactory, Transport } from '@nestjs/microservices';
import { parseRedisUrl } from '@utils/redis-url-parse';
export const CHAT = 'CHAT';

const createProvider = (name) => {
  return {
    provide: name,
    useFactory: (configService: ConfigService) => {
      const redishost = configService.getOrThrow('redis.redisHost', {
        infer: true,
      });
      const [{ host, port }] = parseRedisUrl(redishost);
      return ClientProxyFactory.create({
        transport: Transport.REDIS,
        options: {
          host,
          port,
        },
      });
    },
    inject: [ConfigService],
  };
};

@Global()
@Module({
  imports: [ConfigModule],
  providers: [createProvider(CHAT)],
  exports: [CHAT],
})
export class MicroServiceProvidersModule {}
