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

/** Shared HTTP application setup: identical in `main.ts` and in e2e tests. */
export function configureApp(app: NestFastifyApplication): Promise<void> {
  // form-urlencoded (`/oauth/login`, `/oauth/token` per RFC 6749) is parsed by Nest FastifyAdapter.
  useContainer(app.select(AppModule), { fallbackOnErrors: true });
  const configService = app.get(ConfigService<AllConfigType>);
  app.enableShutdownHooks();
  // Standard endpoints (JWKS, OIDC) and internal API live outside the user API prefix.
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
