import {
  ClassSerializerInterceptor,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { useContainer } from 'class-validator';
import { AppModule } from 'src/app.module';
import validationOptions from 'src/utils/validation-options';
import { AllConfigType } from 'src/config/config.type';

/** Общая настройка HTTP-приложения: одна и та же в `main.ts` и в e2e-тестах. */
export function configureApp(app: NestFastifyApplication): Promise<void> {
  // form-urlencoded (`/oauth/login`, `/oauth/token` по RFC 6749) разбирает FastifyAdapter Nest.
  useContainer(app.select(AppModule), { fallbackOnErrors: true });
  const configService = app.get(ConfigService<AllConfigType>);
  app.enableShutdownHooks();
  // Адреса стандартов (JWKS, OIDC) и внутренний API живут вне префикса пользовательского API.
  app.setGlobalPrefix(
    configService.getOrThrow('app.apiPrefix', { infer: true }),
    {
      exclude: ['/', '.well-known/(.*)', 'oauth/(.*)', 'internal/(.*)', 'mcp'],
    },
  );
  app.enableVersioning({ type: VersioningType.URI });
  app.useGlobalPipes(new ValidationPipe(validationOptions));
  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));
  return Promise.resolve();
}
