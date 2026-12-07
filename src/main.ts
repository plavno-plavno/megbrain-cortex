import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';

import { AppModule } from 'src/app.module';
import { AllConfigType } from 'src/config/config.type';
import { fastifyInstance } from 'src/config/fastify.config';
import { NovaLogger } from '@logger/nova-logger.service';
import { GlobalData, OperatingMode } from '@utils/types/common';
import swaggerSetup from './swagger';
import CorsObject from './corsObject';
import { configureApp } from './bootstrap';

GlobalData.mode = OperatingMode.HTTP;

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter(fastifyInstance),
    { cors: CorsObject, bufferLogs: true, logger: ['error', 'warn'] },
  );
  app.useLogger(app.get(NovaLogger));
  await configureApp(app);
  swaggerSetup(app);

  const configService = app.get(ConfigService<AllConfigType>);
  const port = configService.getOrThrow('app.port', { infer: true });
  const host = configService.getOrThrow('app.host', { infer: true });
  await app.listen(port, host);
  console.log('cortex listening on', `${host}:${port}`);
}
void bootstrap();
