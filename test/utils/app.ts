import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { DataSource } from 'typeorm';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { PermissionEntity } from '../../src/modules/permission/entities/permission.entity';
import { User } from '../../src/modules/users/entities/user.entity';
import { StatusEnum } from '../../src/modules/statuses/statuses.enum';
import request from 'supertest';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';

export interface TestApp {
  readonly app: NestFastifyApplication;
  /** Base URL, e.g. `http://127.0.0.1:41234`. */
  readonly url: string;
  close(): Promise<void>;
}

/** In-process cortex test application on a random port, with the same setup as `main.ts`. */
export async function startApp(
  env: Record<string, string | undefined> = {},
  port = 0,
): Promise<TestApp> {
  // Tests do not inherit MCP Toolbox from developer .env: the DB wizard would write to the real toolbox folder.
  // Background observability Kafka consumer is only enabled explicitly in E2E to avoid reading from the shared staging broker.
  env = {
    CORTEX_TOOLBOX_URL: undefined,
    CORTEX_TOOLBOX_CONFIG_DIR: undefined,
    CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART: 'false',
    ...env,
  };
  // Settings are read during module compilation: the environment is overridden only for the build duration.
  const saved = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  let moduleRef: import('@nestjs/testing').TestingModule;
  try {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
    { logger: ['error'] },
  );
  await configureApp(app);
  await app.listen(port, '127.0.0.1');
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

let seq = 0;
export const unique = (p: string) =>
  `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** Role with nova `@Permission` rights (by permission name, `description` column). */
export async function createRole(
  t: TestApp,
  novaPermissions: string[] = [],
  name = unique('role'),
): Promise<RoleEntity> {
  const ds = t.app.get(DataSource);
  const perms = novaPermissions.length
    ? await ds
        .getRepository(PermissionEntity)
        .createQueryBuilder('p')
        .where('p.description IN (:...d)', { d: novaPermissions })
        .getMany()
    : [];
  if (perms.length !== novaPermissions.length) {
    throw new Error(`unknown nova permissions: ${novaPermissions.join(', ')}`);
  }
  return ds.getRepository(RoleEntity).save({
    name,
    description: name,
    permission: perms,
  });
}

/** User with password and roles; `id` can be specified (contract fixtures: `user:42`). */
export async function createUser(
  t: TestApp,
  opts: {
    roles?: RoleEntity[];
    email?: string;
    password?: string;
    id?: number;
    active?: boolean;
  } = {},
): Promise<{ user: User; email: string; password: string }> {
  const ds = t.app.get(DataSource);
  const email = opts.email ?? `${unique('u')}@acme.local`;
  const password = opts.password ?? 'pw-' + unique('p');
  const repo = ds.getRepository(User);
  const user = await repo.save(
    repo.create({
      ...(opts.id ? { id: opts.id } : {}),
      email,
      password,
      firstName: 'Test',
      lastName: 'User',
      roles: opts.roles ?? [],
      status: {
        id: opts.active === false ? StatusEnum.inactive : StatusEnum.active,
      },
    }),
  );
  return { user, email, password };
}

/** Password login: nova response tokens. */
export async function login(
  t: TestApp,
  email: string,
  password: string,
): Promise<{ token: string; refreshToken: string }> {
  const res = await request(t.url)
    .post('/api/v1/auth/email/login')
    .send({ email, password });
  if (res.status !== 200) {
    throw new Error(`login ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

/** Claims without signature verification (for reading in tests). */
export const claimsOf = (token: string): Record<string, any> =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

/** Free port: for the OIDC redirect URI, known before starting the app. */
export async function freePort(): Promise<number> {
  const net = await import('node:net');
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as import('node:net').AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}
