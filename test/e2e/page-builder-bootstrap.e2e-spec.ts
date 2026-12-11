import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  PAGE_BUILDER_AGENT_ID,
  PAGE_SYSTEM_TOOL_KEYS,
} from '@megabrain/contracts/cortex';
import { Agent, AgentVersion } from '../../src/modules/agents/agent.entity';
import {
  computePlatformBundleSha256,
  loadPageBuilderBundle,
} from '../../src/modules/agents/platform/page-builder/manifest';
import { PlatformAgentsBootstrapService } from '../../src/modules/agents/platform/platform-agents-bootstrap.service';
import { AuditRecord } from '../../src/modules/audit/audit-record.entity';
import { RoleEntity } from '../../src/modules/role/entities/role.entity';
import { createUser, login, startApp, TestApp } from '../utils/app';

const bearer = { type: 'bearer' } as const;

describe('generic-page-agent: bootstrap, immutability & release updates of page-builder', () => {
  let t: TestApp;
  let adminToken: string;
  let officerToken: string;

  const ds = () => t.app.get(DataSource);

  beforeAll(async () => {
    t = await startApp();
    const roleRepo = ds().getRepository(RoleEntity);
    const admin = await createUser(t, {
      roles: [await roleRepo.findOneByOrFail({ name: 'client-admin' })],
    });
    adminToken = (await login(t, admin.email, admin.password)).token;
    const officer = await createUser(t, {
      roles: [await roleRepo.findOneByOrFail({ name: 'security-officer' })],
    });
    officerToken = (await login(t, officer.email, officer.password)).token;
  });

  afterAll(async () => {
    // Ensure page-builder is restored to active after tests.
    await ds()
      .getRepository(Agent)
      .update({ id: PAGE_BUILDER_AGENT_ID }, { status: 'active' });
    await t.close();
  });

  it('идемпотентно инициализирует page-builder при старте с 7 системными инструментами и 7 навыками', async () => {
    const agent = await ds()
      .getRepository(Agent)
      .findOne({
        where: { id: PAGE_BUILDER_AGENT_ID },
        relations: { owner: true },
      });
    expect(agent).not.toBeNull();
    expect(agent).toMatchObject({
      id: PAGE_BUILDER_AGENT_ID,
      title: 'Конструктор страниц',
      origin: 'platform',
      kind: 'system',
      source: 'platform',
      owner: null,
      status: 'active',
    });
    expect(agent?.currentVersion).toBeGreaterThanOrEqual(1);

    const ver = await ds()
      .getRepository(AgentVersion)
      .findOneByOrFail({
        agent: { id: PAGE_BUILDER_AGENT_ID },
        version: agent!.currentVersion!,
      });
    const spec = JSON.parse(ver.spec);
    expect(spec.owner.createdBy).toBe('platform');
    expect(spec.tools.map((x: { ref: string }) => x.ref)).toEqual(
      PAGE_SYSTEM_TOOL_KEYS.map((k) => `registry:${k}`),
    );
    expect(spec.skills.map((s: { name: string }) => s.name)).toEqual([
      'page-report',
      'page-presentation',
      'page-analytics',
      'page-diagrams',
      'page-timeline',
      'page-comparison',
      'page-spec',
    ]);
    expect(spec.capabilities).toEqual({
      canCreateWatch: false,
      canRunAgents: [],
    });

    // Re-running bootstrap with identical bundle is a no-op.
    const bootstrap = t.app.get(PlatformAgentsBootstrapService);
    const again = await bootstrap.bootstrap();
    expect(again.action).toBe('unchanged');
    expect(again.version).toBe(agent!.currentVersion);
  });

  it('выпускает новую версию при изменении хэша релиза, пишет аудит и не сбрасывает статус stopped', async () => {
    const bootstrap = t.app.get(PlatformAgentsBootstrapService);
    const before = await ds()
      .getRepository(Agent)
      .findOneByOrFail({ id: PAGE_BUILDER_AGENT_ID });

    // Emergency-stop page-builder first.
    await request(t.url)
      .post(`/api/v1/agents/${PAGE_BUILDER_AGENT_ID}/stop`)
      .auth(officerToken, bearer)
      .send({ reason: 'maintenance check' })
      .expect(200);

    try {
      const nextBundle = {
        ...loadPageBuilderBundle(),
        release: '1.0.1-test',
        instructions:
          loadPageBuilderBundle().instructions +
          `\n<!-- release-${Date.now()} -->`,
      };
      const res = await bootstrap.bootstrap(undefined, { bundle: nextBundle });
      expect(res.action).toBe('updated');
      expect(res.version).toBe((before.currentVersion ?? 0) + 1);
      expect(res.status).toBe('stopped');
      expect(res.sha256).toBe(computePlatformBundleSha256(nextBundle));

      const after = await ds()
        .getRepository(Agent)
        .findOneByOrFail({ id: PAGE_BUILDER_AGENT_ID });
      expect(after.status).toBe('stopped');
      expect(after.currentVersion).toBe(res.version);

      const audits = await ds()
        .getRepository(AuditRecord)
        .find({
          where: {
            action: 'agent.platform_released',
            subjectId: PAGE_BUILDER_AGENT_ID,
          },
          order: { id: 'DESC' },
        });
      expect(audits.length).toBeGreaterThanOrEqual(1);
      expect(audits[0].details).toMatchObject({
        version: res.version,
        status: 'stopped',
      });
    } finally {
      // Restore canonical bundle hash and active status for subsequent tests.
      await bootstrap.bootstrap();
      await request(t.url)
        .post(`/api/v1/agents/${PAGE_BUILDER_AGENT_ID}/resume`)
        .auth(adminToken, bearer)
        .send({ reason: 'restored after test' })
        .expect(200);
    }
  });
});
