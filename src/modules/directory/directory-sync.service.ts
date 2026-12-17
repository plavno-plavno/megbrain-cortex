import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { Interval } from '@nestjs/schedule';
import Redis from 'ioredis';
import { DataSource, EntityManager } from 'typeorm';
import { AllConfigType } from '@config/config.type';
import { AuditService } from '@modules/audit/audit.service';
import { DepartmentsAdminService } from '@departmentsModule/departments-admin.service';
import { installationOrganization } from '@modules/organizations/installation-organization';
import { ProvisioningService } from '@modules/provisioning/provisioning.service';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { ShutdownService } from '@modules/shutdown/shutdown.service';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { User } from '@usersModule/entities/user.entity';
import { userRef } from '@utils/ids/external-id';
import { DirectoryError, readDirectory } from './directory-client';
import {
  DeptRef,
  KnownDepartment,
  KnownUser,
  planSync,
  SyncPlan,
} from './directory-plan';
import { DirectorySettingsService } from './directory-settings.service';

/** Actor for sync actions in the audit log (directory-sync, "Deactivation and activation by directory"). */
export const DIRECTORY_ACTOR = 'directory:ad';
const LOCK = 'directory:sync';
const LOCK_TTL_SEC = 30 * 60;
const MAX_ERRORS = 200;

export type RunStatus = 'running' | 'ok' | 'partial' | 'aborted' | 'failed';

export interface RunCounts {
  found: number;
  created: number;
  linked: number;
  updated: number;
  moved: number;
  disabled: number;
  enabled: number;
  withoutDepartment: number;
  departmentsCreated: number;
  departmentsUpdated: number;
  departmentsArchived: number;
  departmentsRestored: number;
}

export interface SyncRun {
  id: number;
  trigger: string;
  status: RunStatus;
  reason: string | null;
  confirmed: boolean;
  counts: Partial<RunCounts> & { pendingDisable?: number };
  errors: { dn: string; code: string; message: string }[];
  startedAt: Date;
  finishedAt: Date | null;
}

const zeroCounts = (): RunCounts => ({
  found: 0,
  created: 0,
  linked: 0,
  updated: 0,
  moved: 0,
  disabled: 0,
  enabled: 0,
  withoutDepartment: 0,
  departmentsCreated: 0,
  departmentsUpdated: 0,
  departmentsArchived: 0,
  departmentsRestored: 0,
});

/**
 * AD sync (active-directory-sync, tasks 2.3–2.5; design, decision 4): read directory -> plan ->
 * thresholds -> apply. One run at a time (Redis lock); scheduled and manual; report in
 * `directory_sync_run` and `directory.sync` entry in the audit log.
 */
@Injectable()
export class DirectorySyncService {
  private readonly log = new Logger('DirectorySync');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @Inject('RedisClient') private readonly redis: Redis,
    private readonly settings: DirectorySettingsService,
    private readonly departments: DepartmentsAdminService,
    private readonly shutdown: ShutdownService,
    private readonly provisioning: ProvisioningService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AllConfigType>,
  ) {}

  /**
   * Start sync. Returns the run ID immediately; `wait` awaits the report (for MCP). If a run is already
   * in progress, returns 409 `directory_sync_running`.
   */
  async start(
    trigger: string,
    opts: { confirm?: boolean; wait?: boolean } = {},
  ): Promise<SyncRun> {
    const s = await this.settings.get();
    if (!s.enabled)
      throw new ConflictException({
        code: 'directory_disabled',
        message: 'directory sync is not enabled',
      });
    const token = `${process.pid}:${Date.now()}`;
    if ((await this.redis.set(LOCK, token, 'EX', LOCK_TTL_SEC, 'NX')) !== 'OK')
      throw new ConflictException({
        code: 'directory_sync_running',
        message: 'a directory sync is already running',
      });
    let run: SyncRun;
    try {
      const [row] = (await this.ds.query(
        `INSERT INTO directory_sync_run (trigger, status, confirmed) VALUES ($1, 'running', $2) RETURNING id`,
        [trigger, !!opts.confirm],
      )) as { id: number }[];
      run = (await this.get(row.id))!;
    } catch (e) {
      await this.release(token);
      throw e;
    }
    const done = (async () => {
      try {
        await this.execute(run.id, trigger, !!opts.confirm);
      } finally {
        await this.release(token);
      }
    })();
    if (!opts.wait) {
      done.catch(() => undefined);
      return run;
    }
    await done;
    return (await this.get(run.id))!;
  }

  private async release(token: string): Promise<void> {
    // Release only our own lock.
    await this.redis.eval(
      `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`,
      1,
      LOCK,
      token,
    );
  }

  /** Runs every minute to check if the sync interval has elapsed. Disabled in tests (`CORTEX_DIRECTORY_SCHEDULE=off`). */
  @Interval('directory-sync', 60_000)
  async tick(): Promise<SyncRun | null> {
    if (process.env.CORTEX_DIRECTORY_SCHEDULE === 'off') return null;
    return this.runIfDue();
  }

  async runIfDue(now = new Date()): Promise<SyncRun | null> {
    const s = await this.settings.get();
    if (!s.enabled || s.intervalMinutes <= 0) return null;
    const [last] = (await this.ds.query(
      `SELECT "startedAt" FROM directory_sync_run WHERE trigger = 'schedule' ORDER BY "startedAt" DESC LIMIT 1`,
    )) as {
      startedAt: Date;
    }[];
    if (
      last &&
      now.getTime() - new Date(last.startedAt).getTime() <
        s.intervalMinutes * 60_000
    )
      return null;
    try {
      return await this.start('schedule');
    } catch (e) {
      if (
        (e as { response?: { code?: string } }).response?.code !==
        'directory_sync_running'
      )
        this.log.warn(`scheduled sync not started: ${(e as Error).message}`);
      return null;
    }
  }

  async get(id: number): Promise<SyncRun | null> {
    const [r] = (await this.ds.query(
      'SELECT * FROM directory_sync_run WHERE id = $1',
      [id],
    )) as SyncRun[];
    return r ?? null;
  }

  async list(limit = 20): Promise<SyncRun[]> {
    return this.ds.query(
      'SELECT * FROM directory_sync_run ORDER BY id DESC LIMIT $1',
      [Math.min(Math.max(limit, 1), 100)],
    );
  }

  async getOrFail(id: number): Promise<SyncRun> {
    const r = await this.get(id);
    if (!r)
      throw new NotFoundException({
        code: 'not_found',
        message: `run ${id} not found`,
      });
    return r;
  }

  /** "Test connection": read-only bind and search — counts and up to 10 sample entries. */
  async test(): Promise<{
    users: number;
    departments: number;
    withoutDepartment: number;
    samples: {
      name: string;
      email: string | null;
      department: string | null;
    }[];
  }> {
    const s = await this.settings.get();
    const snap = await readDirectory(await this.settings.connection(s));
    const plan = planSync(snap, this.options(s, true), {
      departments: [],
      users: [],
    });
    const deptName = new Map(
      plan.departments.create.map((d) => [d.key, d.name]),
    );
    return {
      users: snap.users.length,
      departments: plan.departments.create.length,
      withoutDepartment: plan.counts.withoutDepartment,
      samples: plan.users.create.slice(0, 10).map((u) => ({
        name: [u.firstName, u.lastName].filter(Boolean).join(' '),
        email: u.email,
        department:
          u.department && 'key' in u.department
            ? (deptName.get(u.department.key) ?? null)
            : null,
      })),
    };
  }

  private options(
    s: Awaited<ReturnType<DirectorySettingsService['get']>>,
    confirmed: boolean,
  ) {
    return {
      source: s.departmentSource,
      baseDn: s.baseDn,
      searchOus: s.searchOus,
      disableThreshold: s.disableThreshold,
      confirmed,
    };
  }

  private async execute(
    runId: number,
    trigger: string,
    confirmed: boolean,
  ): Promise<void> {
    const counts = zeroCounts();
    let errors: SyncRun['errors'] = [];
    let status: RunStatus = 'ok';
    let reason: string | null = null;
    try {
      const s = await this.settings.get();
      const snap = await readDirectory(await this.settings.connection(s));
      const plan = planSync(
        snap,
        this.options(s, confirmed),
        await this.known(),
      );
      counts.found = plan.counts.found;
      counts.withoutDepartment = plan.counts.withoutDepartment;
      errors = [...plan.errors];
      if (plan.abort) {
        status = 'aborted';
        reason = plan.abort.reason;
        errors.unshift({
          dn: '',
          code: plan.abort.reason,
          message: plan.abort.detail,
        });
        (counts as RunCounts & { pendingDisable?: number }).pendingDisable =
          plan.users.disable.length;
      } else {
        await this.apply(plan, counts, errors);
        if (errors.length) status = 'partial';
      }
    } catch (e) {
      status = 'failed';
      reason =
        e instanceof DirectoryError
          ? e.code
          : ((e as { response?: { code?: string } }).response?.code ??
            'sync_failed');
      errors.push({
        dn: '',
        code: reason,
        message: (e as Error).message ?? 'error',
      });
      if (!(e instanceof DirectoryError))
        this.log.error(
          `directory sync ${runId} failed: ${(e as Error).stack ?? String(e)}`,
        );
    }
    await this.ds.transaction(async (m) => {
      await m.query(
        `UPDATE directory_sync_run SET status = $2, reason = $3, counts = $4::jsonb, errors = $5::jsonb, "finishedAt" = now() WHERE id = $1`,
        [
          runId,
          status,
          reason,
          JSON.stringify(counts),
          JSON.stringify(errors.slice(0, MAX_ERRORS)),
        ],
      );
      await this.audit.record(m, {
        actor: trigger === 'schedule' ? DIRECTORY_ACTOR : trigger,
        action: 'directory.sync',
        subjectType: 'directory',
        subjectId: String(runId),
        reason,
        details: { trigger, status, confirmed, counts, errors: errors.length },
      });
    });
  }

  /** Current state: directory departments and all users (for e-mail linking). */
  private async known(): Promise<{
    departments: KnownDepartment[];
    users: KnownUser[];
  }> {
    const departments = (await this.ds.query(
      `SELECT id, "externalId", name, "parentId", "archivedAt" IS NOT NULL AS archived FROM departments WHERE source = 'directory' AND "externalId" IS NOT NULL`,
    )) as KnownDepartment[];
    const users = (await this.ds.query(
      `SELECT id, lower(email) AS email, "directoryId", "directorySource", "statusId" = $1 AS active, "disabledByDirectory",
              "firstName", "lastName", "departmentId", "directoryDn", "directoryLogins"
         FROM "user" WHERE "deletedAt" IS NULL`,
      [StatusEnum.active],
    )) as KnownUser[];
    return { departments, users };
  }

  private async apply(
    plan: SyncPlan,
    counts: RunCounts,
    errors: SyncRun['errors'],
  ): Promise<void> {
    const keyToId = new Map<string, number>();
    const resolve = (r: DeptRef): number | null =>
      r === null ? null : 'id' in r ? r.id : (keyToId.get(r.key) ?? null);
    const fail = (dn: string, e: unknown) =>
      errors.push({
        dn,
        code: 'apply_failed',
        message: (e as Error).message ?? 'error',
      });
    const organization = await installationOrganization(this.ds.manager);

    // Effective roles & department ancestry of all users before changes: afterwards, notify runtime.
    const beforeUsers = (await this.ds.query(
      `SELECT u.id, COALESCE(d.ancestors, '{}'::int[]) AS ancestors
       FROM "user" u
       LEFT JOIN departments d ON d.id = u."departmentId"
       WHERE u."deletedAt" IS NULL`,
    )) as Array<{ id: number; ancestors: number[] | null }>;
    const everyone = beforeUsers.map((r) => r.id);
    const beforeAncestors = new Map<number, string>(
      beforeUsers.map((r) => [
        r.id,
        Array.isArray(r.ancestors) ? r.ancestors.join(',') : '',
      ]),
    );
    const before = await this.departments.snapshot(this.ds.manager, everyone);

    // Departments: restore, create, and update top-down.
    for (const d of plan.departments.restore)
      await this.ds
        .query(
          `UPDATE departments SET "archivedAt" = NULL, name = $2, "parentId" = $3 WHERE id = $1`,
          [d.id, d.name, resolve(d.parent)],
        )
        .then(
          () => counts.departmentsRestored++,
          (e) => fail(`department:${d.name}`, e),
        );
    for (const d of plan.departments.create)
      await this.ds
        .query(
          `INSERT INTO departments (name, "parentId", source, "externalId", "organizationId") VALUES ($1, $2, 'directory', $3, $4) RETURNING id`,
          [d.name, resolve(d.parent), d.key, organization?.id ?? null],
        )
        .then(
          (rows: { id: number }[]) => {
            keyToId.set(d.key, rows[0].id);
            counts.departmentsCreated++;
          },
          (e) => fail(`department:${d.name}`, e),
        );
    for (const d of plan.departments.update)
      await this.ds
        .query(
          `UPDATE departments SET name = $2, "parentId" = $3 WHERE id = $1`,
          [d.id, d.name, resolve(d.parent)],
        )
        .then(
          () => counts.departmentsUpdated++,
          (e) => fail(`department:${d.name}`, e),
        );

    // Users.
    const defaultRole = await this.ds.getRepository(RoleEntity).findOneBy({
      name: this.config.get('sso.defaultRole', { infer: true }) ?? 'employee',
    });
    const created: number[] = [];
    for (const u of plan.users.create) {
      try {
        const id = await this.ds.transaction(async (m) => {
          const saved = await m.save(
            User,
            m.create(User, {
              email: u.email,
              firstName: u.firstName,
              lastName: u.lastName,
              directorySource: 'ad',
              directoryId: u.directoryId,
              directoryDn: u.directoryDn,
              directoryLogins: u.directoryLogins,
              department: this.deptRef(resolve(u.department)),
              organization: organization ?? undefined,
              roles: defaultRole ? [defaultRole] : [],
              status: {
                id: u.disabled ? StatusEnum.inactive : StatusEnum.active,
              },
              disabledByDirectory: u.disabled,
            }),
          );
          await this.audit.record(m, {
            actor: DIRECTORY_ACTOR,
            action: 'user.created_from_directory',
            subjectType: 'user',
            subjectId: userRef(saved.id),
            details: {
              email: u.email,
              department: resolve(u.department),
              disabled: u.disabled,
            },
          });
          return saved.id;
        });
        counts.created++;
        if (!u.disabled) created.push(id);
      } catch (e) {
        fail(u.directoryDn, e);
      }
    }
    for (const u of plan.users.link) {
      try {
        await this.ds.transaction(async (m) => {
          await this.writeUser(m, u.id, u, resolve(u.department));
          await this.audit.record(m, {
            actor: DIRECTORY_ACTOR,
            action: 'user.linked_to_directory',
            subjectType: 'user',
            subjectId: userRef(u.id),
            details: { email: u.email, directoryId: u.directoryId },
          });
        });
        counts.linked++;
      } catch (e) {
        fail(u.directoryDn, e);
      }
    }
    for (const u of plan.users.update) {
      try {
        await this.writeUser(this.ds.manager, u.id, u, resolve(u.department));
        counts.updated++;
        if (u.moved) counts.moved++;
      } catch (e) {
        fail(u.directoryDn, e);
      }
    }
    for (const u of plan.users.disable) {
      try {
        await this.shutdown.disableUser(
          u.id,
          DIRECTORY_ACTOR,
          u.reason === 'missing'
            ? 'missing from the directory'
            : 'disabled in the directory',
        );
        await this.ds.query(
          'UPDATE "user" SET "disabledByDirectory" = true WHERE id = $1',
          [u.id],
        );
        counts.disabled++;
      } catch (e) {
        fail(u.email, e);
      }
    }
    for (const u of plan.users.enable) {
      try {
        await this.shutdown.enableUser(
          u.id,
          DIRECTORY_ACTOR,
          'enabled in the directory',
        );
        await this.ds.query(
          'UPDATE "user" SET "disabledByDirectory" = false WHERE id = $1',
          [u.id],
        );
        counts.enabled++;
      } catch (e) {
        fail(u.email, e);
      }
    }

    // Archiving runs after moving users: archived department roles are preserved.
    for (const d of plan.departments.archive)
      await this.ds
        .query(`UPDATE departments SET "archivedAt" = now() WHERE id = $1`, [
          d.id,
        ])
        .then(
          () => counts.departmentsArchived++,
          (e) => fail(`department:${d.name}`, e),
        );

    const afterUsers = (await this.ds.query(
      `SELECT u.id, COALESCE(d.ancestors, '{}'::int[]) AS ancestors
       FROM "user" u
       LEFT JOIN departments d ON d.id = u."departmentId"
       WHERE u."deletedAt" IS NULL AND u.id = ANY($1::int[])`,
      [everyone],
    )) as Array<{ id: number; ancestors: number[] | null }>;
    const deptChangedUserIds = afterUsers
      .filter((r) => {
        const afterKey = Array.isArray(r.ancestors)
          ? r.ancestors.join(',')
          : '';
        return beforeAncestors.get(r.id) !== afterKey;
      })
      .map((r) => r.id);

    await this.ds.transaction(async (m) => {
      await this.departments.notifyChanged(m, before);
      if (deptChangedUserIds.length > 0) {
        await this.departments.notifyDepartmentChanged(m, deptChangedUserIds);
      }
    });
    // Core provisions the environment for new employees, just like on first sign-in (user-provisioning).
    for (const id of created) this.provisioning.startInBackground(id);
  }

  private deptRef(id: number | null) {
    return id === null ? null : ({ id } as User['department']);
  }

  private async writeUser(
    m: EntityManager,
    id: number,
    u: {
      email: string;
      firstName: string | null;
      lastName: string | null;
      directoryId: string;
      directoryDn: string;
      directoryLogins: string[];
    },
    departmentId: number | null,
  ): Promise<void> {
    await m.query(
      `UPDATE "user" SET email = $2, "firstName" = $3, "lastName" = $4, "directorySource" = 'ad', "directoryId" = $5,
              "directoryDn" = $6, "directoryLogins" = $7, "departmentId" = $8, "updatedAt" = now() WHERE id = $1`,
      [
        id,
        u.email,
        u.firstName,
        u.lastName,
        u.directoryId,
        u.directoryDn,
        u.directoryLogins,
        departmentId,
      ],
    );
  }
}
