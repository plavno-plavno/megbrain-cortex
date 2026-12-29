import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ConfigService } from '@nestjs/config';
import { TechnicalAccountsService } from '@modules/technical-accounts/technical-accounts.service';
import { AuditService } from '@modules/audit/audit.service';
import { AuditRecord } from '@modules/audit/audit-record.entity';
import { SpacesService } from '@modules/spaces/spaces.service';
import { ConnectorMedia1798300000000 } from '../../database/migrations/1798300000000-ConnectorMedia';
import { MeridianConnectors1798100000000 } from '../../database/migrations/1798100000000-MeridianConnectors';
import { ConnectorSettings, ConnectorSource } from './registry.entity';
import { InternalConnectorsController } from './registry.module';
import { RegistryService } from './registry.service';

const url = process.env.MB_CONNECTORS_TEST_DB;
(url ? describe : describe.skip)(
  'Connector registry API with PostgreSQL',
  () => {
    let app: NestFastifyApplication;
    let registry: RegistryService;
    const tenant = randomUUID();
    const testSchema = 'mc_api_' + tenant.replaceAll('-', '');
    const db = new DataSource({
      schema: testSchema,
      type: 'postgres',
      url,
      entities: [ConnectorSettings, ConnectorSource, AuditRecord],
      synchronize: false,
      dropSchema: false,
    });
    const scope = { tenant, owner: 'user:7', space: 'team' };
    const call = async (body: Record<string, unknown>, status = 201) => {
      const response = await app.inject({
        method: 'POST',
        url: '/internal/v1/connectors',
        headers: { authorization: 'Bearer synthetic-runtime' },
        payload: body,
      });
      expect(response.statusCode).toBe(status);
      return response.json();
    };
    beforeAll(async () => {
      await db.initialize();
      await db.query('CREATE SCHEMA ' + testSchema);
      await db.synchronize();
      const module = await Test.createTestingModule({
        controllers: [InternalConnectorsController],
        providers: [
          RegistryService,
          {
            provide: TechnicalAccountsService,
            useValue: {
              authenticate: (token: string) =>
                token === 'synthetic-runtime'
                  ? { permissions: ['internal:connectors'] }
                  : null,
            },
          },
          AuditService,
          { provide: DataSource, useValue: db },
          { provide: ConfigService, useValue: { getOrThrow: () => tenant } },
          {
            provide: SpacesService,
            useValue: {
              internalGetMember: (_space: string, user: string) => ({
                role: user === 'user:99' ? 'viewer' : 'editor',
              }),
            },
          },
        ],
      }).compile();
      app = module.createNestApplication<NestFastifyApplication>(
        new FastifyAdapter(),
      );
      await app.init();
      registry = app.get(RegistryService);
    });
    afterAll(async () => {
      await app?.close();
      if (db.isInitialized) {
        await db.query('DROP SCHEMA ' + testSchema + ' CASCADE');
        await db.destroy();
      }
    });
    it('requires connector service credentials even for a snapshot', async () => {
      const result = await app.inject({
        method: 'POST',
        url: '/internal/v1/connectors',
        payload: { tenant, op: 'snapshot' },
      });
      expect(result.statusCode).toBe(401);
    });
    it('migrates and rolls back an isolated schema', async () => {
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      try {
        const schema = 'mc_' + tenant.replaceAll('-', '');
        await runner.query('CREATE SCHEMA ' + schema);
        await runner.query('SET LOCAL search_path TO ' + schema);
        const migration = new MeridianConnectors1798100000000();
        await migration.up(runner);
        const media = new ConnectorMedia1798300000000();
        await media.up(runner);
        await media.down(runner);
        await migration.down(runner);
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
    });
    it('denies by default and binds approval to audience, actor, tenant, period and expiry', async () => {
      const register = {
        ...scope,
        op: 'register',
        mode: 'account',
        connection: randomUUID(),
        telegramUser: 19,
        chats: [-23],
        days: 90,
      };
      await call({ ...scope, op: 'view', owner: 'user:99' });
      await call({ ...scope, op: 'list', owner: 'user:99' }, 403);
      await call(register, 403);
      const policy = {
        account: true,
        bot: false,
        allowAccountSharing: true,
        externalModels: false,
        historyDays: 30,
      };
      await registry.configure('user:1', policy);
      const previous = process.env.MB_CONNECTORS_LOCKED;
      try {
        process.env.MB_CONNECTORS_LOCKED = '1';
        expect(await registry.settings()).toMatchObject({
          account: false,
          bot: false,
          externalModels: false,
          historyDays: 0,
        });
        await expect(
          registry.configure('user:1', policy),
        ).rejects.toMatchObject({
          status: 403,
        });
        await call(register, 403);
      } finally {
        if (previous === undefined) delete process.env.MB_CONNECTORS_LOCKED;
        else process.env.MB_CONNECTORS_LOCKED = previous;
      }
      await call({ ...register, mode: 'bot' }, 403);
      const {
        sources: [{ id }],
      } = await call(register);
      const snapshot = async () =>
        (await call({ tenant, op: 'snapshot' })).sources[0];
      expect(await snapshot()).toMatchObject({ state: 'pending', days: 30 });
      const grant = {
        chat: '-23',
        audience: 'shared:team',
        until: new Date(Date.now() + 90000).toISOString(),
        purpose: 'telegram-context',
        participants: 'evidence-7',
        provider: 'provider-1',
        externalModels: false,
      };
      await expect(
        registry.review('user:1', id, { ...grant, audience: 'shared:other' }),
      ).rejects.toThrow();
      await expect(
        registry.review('user:1', id, { ...grant, externalModels: true }),
      ).rejects.toThrow();
      await expect(
        registry.review('user:1', id, { ...grant, media: ['voice'] }),
      ).rejects.toThrow();
      await registry.configure('user:1', {
        ...policy,
        account: false,
        bot: true,
      });
      await call(register, 403);
      await expect(registry.review('user:1', id, grant)).rejects.toThrow();
      await registry.configure('user:1', policy);
      await registry.review('user:1', id, grant);
      expect(await snapshot()).toMatchObject({ state: 'active' });
      expect(await snapshot()).not.toHaveProperty('evidence');
      await call({ ...scope, id, op: 'pause', owner: 'user:8' }, 404);
      await call({ ...scope, id, op: 'pause', space: 'other' }, 404);
      await call({ ...scope, id, op: 'pause', tenant: 'other' }, 404);
      await call({ ...scope, id, op: 'pause' });
      expect((await snapshot()).state).toBe('paused');
      await call({ ...scope, id, op: 'resume' });
      await db.manager.update(ConnectorSource, { id }, { until: new Date(0) });
      expect((await snapshot()).state).toBe('pending');
      await registry.review('user:1', id, grant);
      expect((await snapshot()).state).toBe('active');
      await call({ ...scope, id, op: 'revoke' });
      await call({ ...scope, id, op: 'resume' }, 409);
      expect((await snapshot()).state).toBe('revoked');
      const records = await db.manager.findBy(AuditRecord, { subjectId: id });
      expect(records).toHaveLength(6);
      expect(JSON.stringify(records)).not.toContain('evidence-7');
      await db.manager.delete(ConnectorSource, { tenant });
      await db.manager.delete(ConnectorSettings, { tenant });
    });
  },
);
