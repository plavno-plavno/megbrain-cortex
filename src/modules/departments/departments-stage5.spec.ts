import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { SpaceContextStage5Governance1797900000000 } from '@database/migrations/1797900000000-SpaceContextStage5Governance';
import { AuditService } from '@modules/audit/audit.service';
import { SessionTokenService } from '@modules/auth/session-token.service';
import { KeysService } from '@modules/keys/keys.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { DepartmentsAdminService } from './departments-admin.service';
import { InternalDepartmentsController } from './internal-departments.controller';

describe('Stage 5 Org Context Governance — departments, session token, migration', () => {
  it('SpaceContextStage5Governance migration up/down is idempotent and reversible', async () => {
    const queries: string[] = [];
    const qr = {
      query: jest.fn((sql: string) => {
        queries.push(sql);
        return Promise.resolve();
      }),
    };
    const m = new SpaceContextStage5Governance1797900000000();
    await m.up(qr as never);
    await m.down(qr as never);
    expect(queries[0]).toContain('ADD COLUMN IF NOT EXISTS "context_policy"');
    expect(queries[1]).toContain('DROP COLUMN IF EXISTS "context_policy"');
  });

  it('InternalDepartmentsController selects explicit ancestors column for non-archived departments', async () => {
    const ds = {
      query: jest.fn((sql: string) => {
        expect(sql).toContain('ancestors');
        return Promise.resolve([
          { id: 10, name: 'Финансы', parentId: null, ancestors: [10] },
          { id: 20, name: 'Казначейство', parentId: 10, ancestors: [10, 20] },
        ]);
      }),
    } as unknown as DataSource;

    const ctrl = new InternalDepartmentsController(ds);
    const res = await ctrl.list();
    expect(res).toEqual({
      departments: [
        { id: 10, name: 'Финансы', parentId: null, ancestors: [10] },
        { id: 20, name: 'Казначейство', parentId: 10, ancestors: [10, 20] },
      ],
    });
  });

  it('SessionTokenService.issue includes dept_ancestors via explicit SQL query', async () => {
    let signedClaims: Record<string, unknown> = {};
    const keys = {
      sign: jest.fn((_use, claims) => {
        signedClaims = claims;
        return Promise.resolve('jwt-session-token');
      }),
    } as unknown as KeysService;
    const policy = {
      current: jest.fn(() => Promise.resolve(7)),
    } as unknown as PolicyVersionService;
    const config = {
      getOrThrow: () => ({
        issuer: 'cortex',
        tenant: 'acme',
        sessionTokenTtlSec: 3600,
      }),
    } as unknown as ConfigService;
    const ds = {
      query: jest.fn((sql: string) => {
        if (sql.includes('d.ancestors')) {
          return Promise.resolve([{ departmentId: 20, ancestors: [10, 20] }]);
        }
        return Promise.resolve([]);
      }),
      manager: {
        query: jest.fn(() => Promise.resolve([{ name: 'employee' }])),
      },
    } as unknown as DataSource;

    const svc = new SessionTokenService(keys, policy, config, ds);
    await svc.issue({ user: { id: 5, roles: [] }, sessionId: 99 });
    expect(signedClaims.dept_ancestors).toEqual([10, 20]);
  });

  it('DepartmentsAdminService.moveUser bumps pv and emits user.department_changed even when roles did not change', async () => {
    const outboxEvents: unknown[] = [];
    let pv = 10;
    const policy = {
      bump: jest.fn(() => Promise.resolve(++pv)),
    } as unknown as PolicyVersionService;
    const outbox = {
      enqueue: jest.fn((_m, body) => {
        outboxEvents.push(body);
        return Promise.resolve(body);
      }),
    } as unknown as OutboxService;
    const audit = {
      record: jest.fn(() => Promise.resolve(undefined)),
    } as unknown as AuditService;

    const manager = {
      query: jest.fn((sql: string) => {
        if (sql.includes('SELECT "departmentId", "directorySource"')) {
          return Promise.resolve([{ departmentId: 10, directorySource: null }]);
        }
        // Effective roles before & after are identical ("2") -> notifyChanged does nothing!
        if (sql.includes('string_agg')) {
          return Promise.resolve([{ userId: 42, ids: '2' }]);
        }
        return Promise.resolve([]);
      }),
    } as unknown as EntityManager;

    const ds = {
      getRepository: () => ({
        findOneBy: jest.fn(() => Promise.resolve({ id: 20, archivedAt: null })),
      }),
      transaction: jest.fn((fn: (m: EntityManager) => Promise<void>) =>
        fn(manager),
      ),
    } as unknown as DataSource;

    const svc = new DepartmentsAdminService(ds, audit, policy, outbox);
    await svc.moveUser(42, 20, 1);

    expect(policy.bump).toHaveBeenCalledTimes(1);
    expect(outboxEvents).toEqual([
      {
        type: 'user.department_changed',
        pv: 11,
        userIds: ['user:42'],
        departmentId: 20,
      },
    ]);
  });
});
