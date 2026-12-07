import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';

export interface TestApp {
  readonly app: NestFastifyApplication;
  /** Базовый адрес, например `http://127.0.0.1:41234`. */
  readonly url: string;
  close(): Promise<void>;
}

/** Приложение cortex в процессе теста на случайном порту, с той же настройкой, что `main.ts`. */
export async function startApp(): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
    { logger: ['error'] },
  );
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  return {
    app,
    url: url.replace('[::1]', '127.0.0.1'),
    close: () => app.close(),
  };
}

export const OPERATOR = {
  email: () => process.env.CORTEX_OPERATOR_EMAIL as string,
  password: () => process.env.CORTEX_OPERATOR_PASSWORD as string,
};
