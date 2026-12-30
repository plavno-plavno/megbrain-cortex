import {
  ScheduleNotFoundError,
  WorkflowNotFoundError,
} from '@temporalio/client';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Post,
  Query,
  Request,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AllConfigType } from '@config/config.type';
import { AuditService } from '@modules/audit/audit.service';
import { TemporalService } from '@modules/temporal/temporal.service';
import { UserScopeService } from '@departmentsModule/user-scope.service';
import { User } from '@usersModule/entities/user.entity';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import { Permission } from '@utils/decorators/permission.decorator';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { hasPermission } from '@utils/has-permission';

const key = z.string().min(1).max(200);
const count = z.number().int().nonnegative();
const owner = z.string().regex(/^user:[1-9]\d{0,9}$/);
const source = z.object({ name: key, object: key });
// Only operational metadata is persisted. Never accept prompts, source values or drafts.
const steps = z
  .array(
    z.strictObject({
      kind: z.enum(['read', 'analyze']),
      name: key,
      version: count.positive().optional(),
      status: z.enum(['completed', 'failed', 'skipped']),
      tokens: count.optional(),
      durationMs: count.optional(),
    }),
  )
  .max(4)
  .optional();
const report = z.strictObject({
  steps,
  id: key,
  tenant: key,
  owner,
  agentId: key,
  title: key,
  context: z.enum(['none', 'dialog', 'thread', 'space']),
  contextId: key.optional(),
  spaceId: key.optional(),
  threadId: key.optional(),
  executorVersion: count.positive().optional(),
  routing: z
    .strictObject({
      ownership: z.enum(['personal', 'space']),
      destination: z.enum(['owner', 'thread']),
      notifications: z.enum(['profile', 'in_app', 'attention_only', 'email']),
    })
    .optional(),
  aggregate: z.enum(['sum', 'count', 'min', 'max']).optional(),
  predicate: z
    .enum(['changed', 'always', 'present', 'equals', 'above', 'below'])
    .optional(),
  mode: z.enum(['code', 'agent', 'hybrid']),
  trigger: z.object({
    kind: z.enum(['at', 'daily', 'interval', 'event', 'cron']),
    expression: key.optional(),
    at: key.optional(),
    hour: count.optional(),
    minute: count.optional(),
    timeZone: key.optional(),
    everyMinutes: count.optional(),
    fallbackMinutes: count.optional(),
  }),
  source: source.optional(),
  action: z.enum(['notify', 'transfer', 'analyze']),
  expiresAt: z.iso.datetime({ offset: true }),
  revision: count.positive(),
  checks: count,
  skipped: count,
  calls: count,
  tokens: count,
  maxCalls: count,
  matches: count,
  status: z.enum([
    'running',
    'waiting',
    'waiting_approval',
    'paused',
    'failed',
    'completed',
    'cancelled',
    'expired',
  ]),
  nextAt: count.optional(),
  lastAt: count.optional(),
  fault: z
    .enum([
      'access',
      'source',
      'conflict',
      'verify',
      'budget',
      'model',
      'delivery',
      'runtime',
      'schedule',
    ])
    .optional(),
  approval: z.object({ hash: key, value: key, destination: key }).optional(),
});
type Report = z.infer<typeof report>;
interface Row {
  report: Report;
  history: unknown[];
  updated_at: Date;
  space_role?: string;
}
const command = z.object({
  id: key,
  command: z.enum([
    'pause',
    'resume',
    'restart',
    'approve',
    'cancel',
    'delete',
    'reschedule',
  ]),
  everyMinutes: z.number().int().min(5).max(43200).optional(),
  revision: count.optional(),
});
const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) throw new BadRequestException({ code: 'invalid_request' });
  return r.data;
};
const terminal = ['completed', 'cancelled', 'expired'];

// The creator remains the execution principal. Space visibility is always
// derived from current membership, never from a cached list of users.
const shared = "COALESCE(t.report#>>'{routing,ownership}', 'personal')='space'";
function membership(actor: string) {
  return `LEFT JOIN "space" s ON ${shared} AND s.id=t.report->>'spaceId'
    AND s.tenant=t.tenant AND s.status='active'
    LEFT JOIN space_member sm ON sm.space_id=s.id AND sm.subject_type='user'
    AND sm.subject_id=${actor}`;
}

export function taskView(row: Row, admin: boolean, viewer?: number) {
  const teammate =
    !admin && viewer !== undefined && viewer !== parseUserRef(row.report.owner);
  const { title, approval, source, contextId, threadId, ...meta } = row.report;
  const stale =
    meta.status === 'running'
      ? Date.now() - row.updated_at.getTime() > 300000
      : meta.status === 'waiting' &&
        Date.now() >
          Math.min(Date.parse(meta.expiresAt), meta.nextAt ?? Infinity) +
            300000;
  return {
    ...meta,
    stale,
    updatedAt: row.updated_at,
    history: row.history,
    ...(admin
      ? { sourceName: source?.name }
      : teammate
        ? {
            title,
            access: row.space_role === 'owner' ? 'supervise' : 'view',
            ...(meta.routing?.destination === 'thread' ? { threadId } : {}),
          }
        : {
            threadId,
            title,
            contextId,
            source,
            approval: approval && {
              value: approval.value,
              destination: approval.destination,
            },
          }),
  };
}

@Injectable()
export class RecurringService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly config: ConfigService<AllConfigType>,
    private readonly temporal: TemporalService,
    private readonly audit: AuditService,
    private readonly scope: UserScopeService,
  ) {}
  private get tenant() {
    return this.config.getOrThrow('cortex', { infer: true }).tenant;
  }
  async record(raw: unknown) {
    const r = parse(report, raw);
    if (
      r.tenant !== this.tenant ||
      ((r.routing?.ownership === 'space' ||
        r.routing?.destination === 'thread') &&
        (!r.spaceId || !r.threadId || r.context === 'dialog')) ||
      !r.id.startsWith('task/' + this.tenant + '/') ||
      !/^[a-f0-9]{32}$/.test(r.id.split('/')[2] ?? '') ||
      r.id.split('/').length !== 3
    )
      throw new BadRequestException();
    const entry = {
      at: Date.now(),
      check: r.checks,
      status: r.status,
      fault: r.fault,
      calls: r.calls,
      tokens: r.tokens,
      matches: r.matches,
      steps: r.steps,
      everyMinutes: r.trigger.everyMinutes,
    };
    // Monotonic snapshot and the last twenty transitions in one atomic write. Never append approval values to history.
    await this.db.query(
      `INSERT INTO recurring_task AS t (tenant,id,owner_id,revision,report,history)
      VALUES ($1,$2,$3,$4,$5::jsonb,jsonb_build_array($6::jsonb))
      ON CONFLICT (tenant,id) DO UPDATE SET revision=EXCLUDED.revision,report=EXCLUDED.report,updated_at=now(),
        history=(CASE WHEN jsonb_array_length(t.history)>=20 THEN t.history-0 ELSE t.history END) || EXCLUDED.history
      WHERE t.owner_id=EXCLUDED.owner_id AND t.revision<EXCLUDED.revision
        AND t.report->>'status' <> 'deleted'`,
      [
        this.tenant,
        r.id,
        parseUserRef(r.owner),
        r.revision,
        JSON.stringify(r),
        JSON.stringify(entry),
      ],
    );
    return { ok: true };
  }

  async list(
    id: number | undefined,
    admin?: User,
    page = 0,
    includeSpace = false,
  ) {
    const args: unknown[] = [this.tenant];
    let where = "t.tenant=$1 AND t.report->>'status' <> 'deleted'";
    const scoped = includeSpace && !admin && id !== undefined;
    if (id !== undefined) {
      args.push(id);
      where += scoped
        ? ` AND ((NOT (${shared}) AND t.owner_id=$2) OR sm.subject_id IS NOT NULL)`
        : ' AND t.owner_id=$' + args.length;
    }
    if (admin) {
      const access = await this.scope.resolveScope(admin);
      if (access.kind === 'departments') {
        args.push(access.departmentIds);
        where +=
          ' AND t.owner_id IN (SELECT id FROM "user" WHERE "departmentId"=ANY($' +
          args.length +
          '::int[]))';
      }
    } else if (!id) throw new ForbiddenException();
    args.push(page * 100);
    const rows: Row[] = await this.db.query(
      `SELECT t.report,t.updated_at,t.history${scoped ? ',sm.role AS space_role' : ''} FROM recurring_task t ${scoped ? membership('$2') : ''} WHERE ${where}
      ORDER BY CASE WHEN report->>'status'='failed' THEN 0 WHEN report->>'status' IN ('completed','expired','cancelled') THEN 2 ELSE 1 END,
      t.updated_at DESC,t.id LIMIT 100 OFFSET $${args.length}`,
      args,
    );
    return rows.map((row) => taskView(row, !!admin, scoped ? id : undefined));
  }

  // The owner and revision are checked under the same lock as the tombstone.
  // A late worker report (including the final cancellation) must not recreate a job.
  private async remove(id: string, actor: number, revision: number) {
    return this.db.transaction(async (m) => {
      const rows: Row[] = await m.query(
        `SELECT t.report FROM recurring_task t ${membership('$3')}
         WHERE t.tenant=$1 AND t.id=$2 AND t.owner_id=$3
         AND (NOT (${shared}) OR sm.subject_id IS NOT NULL)
         FOR UPDATE OF t`,
        [this.tenant, id, actor],
      );
      const r = rows[0]?.report;
      if (!r) throw new NotFoundException();
      if (String(r.status) === 'deleted') return { ok: true };
      if (r.revision !== revision) throw new ConflictException();

      await m.query(
        `UPDATE recurring_task SET report='{"status":"deleted"}'::jsonb,
         history='[]'::jsonb, updated_at=now()
         WHERE tenant=$1 AND id=$2 AND owner_id=$3`,
        [this.tenant, id, actor],
      );
      await this.audit.record(m, {
        actor: userRef(actor),
        action: 'task.delete',
        subjectType: 'task',
        subjectId: id,
        details: { revision, status: r.status },
      });

      const calendar = r.trigger.kind === 'daily' || r.trigger.kind === 'cron';
      if (calendar || !terminal.includes(r.status)) {
        const client = await this.temporal.getClient();
        if (!terminal.includes(r.status)) {
          // Unlike taskControl, cancel remains effective if the workflow has
          // advanced while its latest report is waiting for our row lock.
          try {
            await client.workflow
              .getHandle(id)
              .signal('cancel', { reason: 'job_deleted' });
          } catch (error) {
            if (!(error instanceof WorkflowNotFoundError)) throw error;
          }
        }
        if (calendar) {
          // Also clean up schedules orphaned by a previously closed workflow.
          try {
            await client.schedule
              .getHandle('daily-' + id.replaceAll('/', '-'))
              .delete();
          } catch (error) {
            if (!(error instanceof ScheduleNotFoundError)) throw error;
          }
        }
      }
      return { ok: true };
    });
  }

  async control(raw: unknown, actor: number, admin?: User, fromChat = false) {
    const c = parse(command, raw);
    if ((c.command === 'reschedule') !== (c.everyMinutes !== undefined))
      throw new BadRequestException();
    if (c.command === 'delete') {
      if (admin || fromChat) throw new ForbiddenException();
      if (!c.revision) throw new BadRequestException();
      return this.remove(c.id, actor, c.revision);
    }
    if (c.command === 'reschedule') {
      if (admin) throw new ForbiddenException();
      if (c.revision === undefined) throw new BadRequestException();
    }
    if ((admin || fromChat) && c.command === 'approve')
      throw new ForbiddenException();
    if (!fromChat && c.revision === undefined) throw new BadRequestException();
    if (
      admin &&
      ['restart', 'resume'].includes(c.command) &&
      !hasPermission(admin, 'admin:agents:publish')
    )
      throw new ForbiddenException();
    const rows: Row[] = await this.db.query(
      admin
        ? 'SELECT report FROM recurring_task WHERE tenant=$1 AND id=$2 AND ($3::int IS NULL OR owner_id=$3)'
        : `SELECT t.report,sm.role AS space_role FROM recurring_task t ${membership('$3')}
        WHERE t.tenant=$1 AND t.id=$2 AND
        ((NOT (${shared}) AND t.owner_id=$3) OR sm.subject_id IS NOT NULL)`,
      [this.tenant, c.id, admin ? null : actor],
    );
    const r = rows[0]?.report;
    if (!r || String(r.status) === 'deleted') throw new NotFoundException();
    if (
      !admin &&
      actor !== parseUserRef(r.owner) &&
      (fromChat ||
        r.routing?.ownership !== 'space' ||
        rows[0].space_role !== 'owner' ||
        !['pause', 'cancel'].includes(c.command))
    )
      throw new ForbiddenException();
    if (
      c.command === 'reschedule' &&
      (r.trigger.kind !== 'interval' ||
        !['waiting', 'paused'].includes(r.status) ||
        Date.now() + c.everyMinutes! * 60000 >= Date.parse(r.expiresAt))
    )
      throw new ConflictException();
    if (admin)
      await this.scope.assertUserInScope(admin, parseUserRef(r.owner)!);
    const allowed = {
      pause: 'waiting',
      resume: 'paused',
      restart: 'failed',
      approve: 'waiting_approval',
      cancel: r.status,
      reschedule: r.status,
    };
    if (
      terminal.includes(r.status) ||
      allowed[c.command] !== r.status ||
      (c.revision !== undefined && c.revision !== r.revision)
    )
      throw new ConflictException();
    const client = await this.temporal.getClient();
    await this.db.transaction((m) =>
      this.audit.record(m, {
        actor: userRef(actor),
        action: 'task.' + c.command + '.requested',
        subjectType: 'task',
        subjectId: r.id,
        details: {
          revision: r.revision,
          owner: r.owner,
          ...(c.command === 'reschedule'
            ? {
                previousMinutes: r.trigger.everyMinutes,
                everyMinutes: c.everyMinutes,
              }
            : {}),
        },
      }),
    );
    await client.workflow
      .getHandle(r.id)
      .signal(
        'taskControl',
        c.command,
        r.revision,
        ...(c.everyMinutes === undefined ? [] : [c.everyMinutes]),
      );
    return { ok: true };
  }

  async event(raw: unknown) {
    const e = parse(source.extend({ eventId: key }).strict(), raw);
    const rows: { id: string }[] = await this.db.query(
      `SELECT id FROM recurring_task WHERE tenant=$1 AND report#>>'{source,name}'=$2 AND report#>>'{source,object}'=$3
      AND report#>>'{trigger,kind}'='event' AND report->>'status' IN ('waiting','running') AND (report->>'expiresAt')::timestamptz > now()`,
      [this.tenant, e.name, e.object],
    );
    const client = await this.temporal.getClient();
    let matched = 0;
    for (const row of rows) {
      try {
        await client.workflow.getHandle(row.id).signal('taskEvent', e.eventId);
        matched++;
      } catch (error) {
        // A closed execution must not block the Kafka partition for other tasks.
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
    }
    return { matched };
  }
}

@Controller({ path: 'internal/v1/tasks', version: VERSION_NEUTRAL })
export class InternalTasksController {
  constructor(private readonly service: RecurringService) {}
  @Post('report')
  @Internal('internal:runtime')
  record(@Body() body: unknown) {
    return this.service.record(body);
  }
  @Post('list')
  @Internal('internal:runtime')
  list(@Body() body: unknown) {
    return this.service.list(
      parseUserRef(parse(z.object({ owner }), body).owner),
    );
  }
  @Post('control')
  @Internal('internal:runtime')
  control(@Body() body: unknown) {
    return this.service.control(
      body,
      parseUserRef(parse(z.object({ owner }), body).owner)!,
      undefined,
      true,
    );
  }
  @Post('event')
  @Internal('internal:runtime')
  event(@Body() body: unknown) {
    return this.service.event(body);
  }
}
const pageNumber = z.coerce.number().int().min(0).max(100000).default(0);
@Controller({ path: 'me/tasks', version: '1' })
export class MyTasksController {
  constructor(private readonly service: RecurringService) {}
  @Get() list(@Request() req: { user: User }, @Query('page') page?: string) {
    return this.service.list(
      req.user.id,
      undefined,
      parse(pageNumber, page),
      true,
    );
  }
  @Post('control') control(
    @Request() req: { user: User },
    @Body() body: unknown,
  ) {
    return this.service.control(body, req.user.id);
  }
}
@Controller({ path: 'admin/tasks', version: '1' })
export class AdminTasksController {
  constructor(private readonly service: RecurringService) {}
  @Get()
  @Permission({
    name: 'admin:users:read',
    description: 'View users',
    resource: 'admin',
  })
  list(
    @Request() req: { user: User },
    @Query('owner') id?: string,
    @Query('page') page?: string,
  ) {
    return this.service.list(
      id ? parse(z.coerce.number().int().positive(), id) : undefined,
      req.user,
      parse(pageNumber, page),
    );
  }
  @Post('control')
  @Permission({
    name: 'admin:runs:stop',
    description: 'Cancel running agent runs',
    resource: 'admin',
  })
  control(@Request() req: { user: User }, @Body() body: unknown) {
    return this.service.control(body, req.user.id, req.user);
  }
}
