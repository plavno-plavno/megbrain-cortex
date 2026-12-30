import { AuthzService } from '@modules/authz/authz.service';
import { agentRunPermission, hasGrant } from '@modules/authz/permission';
import { Agent } from '@modules/agents/agent.entity';
import { isSystemAgent } from '@modules/agents/platform/guards';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { z } from 'zod';
import { AllConfigType } from '@config/config.type';
import { AuditService } from '@modules/audit/audit.service';
import { AuditRecord } from '@modules/audit/audit-record.entity';
import { attachEffectiveRoles } from '@modules/departments/effective-roles';
import { RunGrant, TenantPolicy } from '@modules/runs/run.entity';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { User } from '@usersModule/entities/user.entity';
import { hasPermission } from '@utils/has-permission';
import { userRef } from '@utils/ids/external-id';
import { Space } from './entities/space.entity';
import { SpaceMember, type SpaceRole } from './entities/space-member.entity';
import { SharedStorageService } from './shared-storage.service';
import { SpacesService } from './spaces.service';
import { WorkspaceCommand, WorkspaceLookup } from './workspace-contract';

const hash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex');
const base = {
  runId: z.string().max(200),
  actor: z.string().regex(/^user:[1-9]\d{0,9}$/),
};
const request = z.discriminatedUnion('phase', [
  z.strictObject({ ...base, phase: z.literal('read'), query: WorkspaceLookup }),
  z.strictObject({
    ...base,
    phase: z.literal('preview'),
    command: WorkspaceCommand,
  }),
  z.strictObject({
    ...base,
    phase: z.literal('apply'),
    command: WorkspaceCommand,
    stamp: z.string().length(64),
    key: z.string().min(1).max(512),
  }),
]);
const refuse = (): never => {
  throw new ForbiddenException({ code: 'forbidden' });
};
const conflict = (code: string): never => {
  throw new ConflictException({ code });
};
const label = (u: User) =>
  [u.firstName, u.lastName].filter(Boolean).join(' ') ||
  u.email ||
  userRef(u.id);
const idOf = (id: string) => Number(id.slice(5));

type Change = {
  kind: 'add' | 'role' | 'remove';
  userId: string;
  role?: SpaceRole;
};
export function checkMembership(
  current: Map<string, SpaceRole>,
  changes: Change[],
) {
  const after = new Map(current);
  const seen = new Set<string>();
  for (const c of changes) {
    if (seen.has(c.userId)) conflict('duplicate_member');
    seen.add(c.userId);
    if (c.kind === 'add' && after.has(c.userId)) conflict('already_member');
    if (c.kind !== 'add' && !after.has(c.userId)) conflict('not_member');
    if (c.kind === 'remove') after.delete(c.userId);
    else if (c.role) after.set(c.userId, c.role);
  }
  if (![...after.values()].includes('owner')) conflict('last_owner');
}

@Injectable()
export class WorkspaceActions {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly spaces: SpacesService,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AllConfigType>,
    private readonly storage: SharedStorageService,
  ) {}

  async run(raw: unknown) {
    const parsed = request.safeParse(raw);
    if (!parsed.success)
      throw new BadRequestException({ code: 'invalid_request' });
    const req = parsed.data;
    const tenant = this.config.getOrThrow('cortex', { infer: true }).tenant;
    if (req.runId !== 'harness/' + tenant + '/' + req.actor) refuse();
    const result = await this.ds.transaction(async (m) => {
      const run = await m.findOneBy(RunGrant, { runId: req.runId });
      if (
        !run ||
        run.agentId !== 'harness' ||
        !run.clientFacing ||
        run.spaceId ||
        run.threadId ||
        run.parentRunId ||
        userRef(run.userId) !== req.actor
      )
        return refuse();
      const policy = await m.findOneBy(TenantPolicy, { id: 1 });
      const key = req.phase === 'read' ? 'workspace_lookup' : 'workspace_apply';
      if (policy?.deniedTools.some((k) => k === key || k === key + '@1'))
        refuse();
      const account = await m.findOne(User, {
        where: { id: run.userId },
        relations: { status: true },
      });
      if (!account || account.status?.id !== StatusEnum.active) return refuse();
      const actor = await attachEffectiveRoles(m, account);
      const agent = await m.findOneBy(Agent, { id: run.agentId });
      if (
        !agent ||
        agent.status === 'stopped' ||
        (!isSystemAgent(agent) &&
          !hasGrant(
            await this.authz.permissionsOfUser(actor.id, m),
            agentRunPermission(run.agentId),
          ))
      )
        refuse();
      if (req.phase === 'read') return this.lookup(actor, req.query);
      const cmd = req.command;
      const operation = hash([
        tenant,
        req.actor,
        req.phase === 'apply' ? req.key : 'preview',
      ]);
      if (req.phase === 'apply') {
        await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          operation,
        ]);
        const old = await m.findOneBy(AuditRecord, {
          subjectType: 'workspace_action',
          subjectId: operation,
        });
        if (old) {
          const stored = old.details as { digest: string; spaceId: string };
          if (stored.digest !== hash([cmd, req.stamp]))
            conflict('idempotency_conflict');
          return { spaceId: stored.spaceId, replayed: true };
        }
      }
      const plan = await this.plan(m, tenant, actor, cmd);
      if (req.phase === 'preview') return plan;
      if (req.stamp !== plan.stamp) conflict('workspace_changed');
      const spaceId = await this.execute(m, actor, cmd);
      // This receipt covers the Cortex transaction. Thread effects are verified separately by Core.
      await this.audit.record(m, {
        actor: req.actor,
        action: 'workspace.authorized',
        subjectType: 'workspace_action',
        subjectId: operation,
        details: { spaceId, op: cmd.op, digest: hash([cmd, req.stamp]) },
      });
      return { spaceId, replayed: false };
    });
    if (
      req.phase === 'apply' &&
      req.command.op === 'create_space' &&
      'replayed' in result
    ) {
      await this.storage.ensure(result.spaceId);
    }
    return result;
  }

  private async lookup(actor: User, q: WorkspaceLookup) {
    if (q.op === 'people') {
      if (/[%_\\]/.test(q.query))
        throw new BadRequestException({ code: 'invalid_query' });
      const { users } = await this.spaces.getDirectory({ q: q.query });
      return {
        users: users.slice(0, 20).map(({ userId, name, departmentName }) => ({
          userId,
          name,
          departmentName,
        })),
        more: users.length > 20,
      };
    }
    if (q.op === 'spaces') {
      const { data } = await this.spaces.listForUser(actor.id);
      return {
        canCreate:
          hasPermission(actor, 'space:create') ||
          hasPermission(actor, 'admin:spaces:manage'),
        spaces: data.map(({ id, title, role }) => ({
          spaceId: id,
          title,
          role,
        })),
      };
    }
    const card = await this.spaces.getForUser(q.spaceId, actor);
    if (!card.role || card.status !== 'active') refuse();
    return {
      spaceId: q.spaceId,
      title: card.title,
      role: card.role,
      ...(q.op === 'members'
        ? {
            members: card.members.map(({ ref, name, role }) => ({
              userId: ref,
              name,
              role,
            })),
          }
        : {}),
    };
  }

  private async plan(
    m: EntityManager,
    tenant: string,
    actor: User,
    cmd: WorkspaceCommand,
  ) {
    const self = userRef(actor.id);
    let existing: Space | null = null;
    let roster = new Map<string, SpaceRole>([[self, 'owner']]);
    if (cmd.op === 'create_space') {
      if (
        !hasPermission(actor, 'space:create') &&
        !hasPermission(actor, 'admin:spaces:manage')
      )
        refuse();
      if (cmd.threads && new Set(cmd.threads).size !== cmd.threads.length)
        conflict('duplicate_thread');
    } else {
      existing = await m.findOne(Space, {
        where: { tenant, id: cmd.spaceId, status: 'active' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!existing) return refuse();
      const members = await m.find(SpaceMember, {
        where: { spaceId: cmd.spaceId, subjectType: 'user' },
        order: { subjectId: 'ASC' },
      });
      roster = new Map(members.map((x) => [userRef(x.subjectId), x.role]));
      const role = roster.get(self);
      if (!role) refuse();
      if (
        cmd.op === 'edit_space' &&
        !cmd.title &&
        cmd.description === undefined
      )
        conflict('empty_change');
      if (
        cmd.op === 'archive_space' ||
        cmd.op === 'edit_space' ||
        cmd.op === 'members'
      ) {
        if (role !== 'owner' && !hasPermission(actor, 'admin:spaces:manage'))
          refuse();
      } else if (role === 'viewer') refuse();
    }
    const changes: Change[] =
      cmd.op === 'members'
        ? cmd.changes
        : cmd.op === 'create_space'
          ? cmd.members.map((x) => ({ ...x, kind: 'add' }))
          : [];
    checkMembership(roster, changes);
    const targets = changes.length
      ? await m.find(User, {
          where: { id: In(changes.map((c) => idOf(c.userId))) },
          relations: { status: true },
        })
      : [];
    const members = changes.map((c) => {
      const u = targets.find((u) => userRef(u.id) === c.userId);
      if (!u || (c.kind !== 'remove' && u.status?.id !== StatusEnum.active))
        return conflict('user_unavailable');
      return {
        userId: c.userId,
        name: label(u),
        before: roster.get(c.userId) ?? null,
        after: c.role ?? null,
      };
    });
    const preview = {
      actor: { userId: self, name: label(actor) },
      space: existing ? { title: existing.title, spaceId: existing.id } : null,
      members,
    };
    return {
      preview,
      stamp: hash([cmd, preview, existing?.description, [...roster]]),
    };
  }

  private async execute(m: EntityManager, actor: User, cmd: WorkspaceCommand) {
    if (cmd.op === 'create_space') {
      const card = await this.spaces.create(
        actor,
        { title: cmd.title, description: cmd.description },
        m,
      );
      for (const { userId, role } of cmd.members)
        await this.spaces.addMember(
          card.id,
          actor,
          { userId: idOf(userId), role },
          m,
        );
      return card.id;
    }
    const id = cmd.spaceId;
    if (cmd.op === 'edit_space')
      await this.spaces.update(
        id,
        actor,
        { title: cmd.title, description: cmd.description },
        m,
      );
    if (cmd.op === 'archive_space')
      await this.spaces.archive(id, actor, undefined, m);
    if (cmd.op === 'members') {
      // New owners first. Keep the caller's authority through the last operation in this transaction.
      const rank = (c: Change) =>
        c.userId === userRef(actor.id) ? 2 : c.role === 'owner' ? 0 : 1;
      for (const c of [...cmd.changes].sort((a, b) => rank(a) - rank(b))) {
        const uid = idOf(c.userId);
        if (c.kind === 'add')
          await this.spaces.addMember(
            id,
            actor,
            { userId: uid, role: c.role },
            m,
          );
        if (c.kind === 'role')
          await this.spaces.updateMemberRole(id, actor, uid, c.role, m);
        if (c.kind === 'remove')
          await this.spaces.removeMember(id, actor, uid, m);
      }
    }
    return id;
  }
}
