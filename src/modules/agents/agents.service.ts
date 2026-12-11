import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import {
  durationToMs,
  McpToolRef,
  parseAgentSpec,
  specTools,
  type AgentSpec,
} from '@megabrain/contracts';
import type { AgentInfo, AvailableAgents } from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { AuditService } from '@modules/audit/audit.service';
import { AuthzService } from '@modules/authz/authz.service';
import { agentRunPermission, hasGrant } from '@modules/authz/permission';
import { userHasRoutePermission, userLimits } from '@modules/authz/role-limits';
import {
  ConnectionsService,
  connectionUsePermission,
} from '@modules/connections/connections.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { ToolsService } from '@modules/tools/tools.service';
import { User } from '@usersModule/entities/user.entity';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import { Agent, AgentVersion } from './agent.entity';
import {
  assertMutableAgent,
  assertNotReservedAgentId,
} from './platform/guards';

/** Spec violation: field path, message, and tool key if related to a tool. */
export interface SpecViolation {
  path: string;
  message: string;
  tool?: string;
}

export class InvalidSpecError extends UnprocessableEntityException {
  constructor(readonly errors: SpecViolation[]) {
    super({ code: 'invalid_spec', message: 'spec is invalid', errors });
  }
}

/** Agent publish permission (design, decision 10). */
export const agentPublishPermission = (agentId: string) =>
  `agent:publish:${agentId}`;

/** Nova route permission required for a user to author an uploaded version. */
export const UPLOAD_PERMISSION = 'admin:agents:upload';

/** Agent catalog (agent-catalog). */
@Injectable()
export class AgentsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly tools: ToolsService,
    private readonly connections: ConnectionsService,
    private readonly policy: PolicyVersionService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<AllConfigType>,
  ) {}

  /**
   * Unified spec validation (task 6.3): contracts schema, tool registry, author connections and permissions,
   * author role limits. Returns all violations at once.
   */
  async validate(
    raw: unknown,
    authorId: number,
    m: EntityManager = this.ds.manager,
  ): Promise<{ spec: AgentSpec | null; errors: SpecViolation[] }> {
    const parsed = parseAgentSpec(raw);
    if (!parsed.ok) {
      const tools = (raw as { tools?: { ref?: unknown }[] } | null)?.tools;
      // `ToolRef` union errors apply to the whole `tools.N` item: for `mcp:`, refine with the McpToolRef schema.
      const expanded: { path: string; message: string }[] = [];
      const done = new Set<string>();
      for (const e of parsed.errors) {
        const n = /^tools\.(\d+)(?:\.|$)/.exec(e.path)?.[1];
        const item =
          n !== undefined && Array.isArray(tools)
            ? tools[Number(n)]
            : undefined;
        const r =
          item && typeof item === 'object' && 'allow' in item
            ? McpToolRef.safeParse(item)
            : null;
        if (!r || r.success) {
          expanded.push(e);
          continue;
        }
        if (done.has(n as string)) continue;
        done.add(n as string);
        for (const i of r.error.issues)
          expanded.push({
            path: ['tools', n, ...i.path].join('.'),
            message: i.message,
          });
      }
      return {
        spec: null,
        errors: expanded.map((e) => {
          const i = /^tools\.(\d+)(?:\.|$)/.exec(e.path);
          const ref =
            i && Array.isArray(tools) ? tools[Number(i[1])]?.ref : undefined;
          const allow = /^tools\.\d+\.allow\.(\d+)/.exec(e.path);
          const item =
            allow && Array.isArray(tools)
              ? (tools[Number(i?.[1])] as { allow?: unknown[] } | undefined)
                  ?.allow?.[Number(allow[1])]
              : undefined;
          const itemName =
            typeof item === 'string'
              ? item
              : (item as { name?: unknown } | undefined)?.name;
          const tool =
            typeof ref === 'string'
              ? typeof itemName === 'string'
                ? `${ref}/${itemName}`
                : ref
              : undefined;
          return tool ? { ...e, tool } : { ...e };
        }),
      };
    }
    const spec = parsed.spec;
    const errors: SpecViolation[] = [];
    const tenant = this.config.getOrThrow('cortex', { infer: true }).tenant;
    if (spec.owner.tenant !== tenant)
      errors.push({
        path: 'owner.tenant',
        message: `tenant must be ${tenant}`,
      });
    const ownerId = parseUserRef(spec.owner.createdBy);
    const owner = ownerId
      ? await m.getRepository(User).findOne({
          where: { id: ownerId },
          relations: { status: true },
        })
      : null;
    if (!owner || owner.status?.id !== StatusEnum.active)
      errors.push({
        path: 'owner.createdBy',
        message: 'owner must be an active user (user:{id})',
      });

    const keys = specTools(spec);
    const registry = await this.tools.check(
      keys.filter((k) => k.source === 'registry').map((k) => k.key),
      m,
    );
    for (const c of registry) {
      if (c.status === 'unknown')
        errors.push({
          path: 'tools',
          tool: `registry:${c.ref}`,
          message: 'tool is not in the registry',
        });
      else if (c.systemOnly)
        errors.push({
          path: 'tools',
          tool: `registry:${c.ref}`,
          message:
            'tool is system-only and can only be assigned to system agents',
        });
      else if (c.status === 'no_risk_class')
        errors.push({
          path: 'tools',
          tool: `registry:${c.ref}`,
          message: 'tool is not admitted yet: no risk class',
        });
    }
    const mcp = await this.connections.check(
      keys.filter((k) => k.source === 'mcp').map((k) => k.key),
      m,
    );
    const granted = await this.authz.permissionsOfUser(authorId, m);
    for (const c of mcp) {
      const [conn, tool] = c.ref.slice('mcp:'.length).split('/', 2);
      const reason =
        c.status === 'unknown'
          ? 'connection tool is not in the registry'
          : c.status === 'closed'
            ? 'connection is closed'
            : c.status === 'missing'
              ? 'tool is no longer offered by the MCP server'
              : c.status === 'no_risk_class'
                ? 'tool is not admitted yet: no risk class'
                : !hasGrant(granted, connectionUsePermission(conn, tool))
                  ? 'author has no connection:use permission for this tool'
                  : null;
      if (reason) errors.push({ path: 'tools', tool: c.ref, message: reason });
    }

    const lim = await userLimits(m, authorId);
    if (!lim) {
      errors.push({ path: 'limits', message: 'author has no roles' });
    } else {
      if (spec.limits.maxSteps > lim.maxSteps)
        errors.push({
          path: 'limits.maxSteps',
          message: `exceeds author role limit ${lim.maxSteps}`,
        });
      if (spec.limits.maxTokens > lim.maxTokens)
        errors.push({
          path: 'limits.maxTokens',
          message: `exceeds author role limit ${lim.maxTokens}`,
        });
      if (durationToMs(spec.limits.timeout) > lim.maxRunSeconds * 1000)
        errors.push({
          path: 'limits.timeout',
          message: `exceeds author role limit ${lim.maxRunSeconds}s`,
        });
    }
    return { spec, errors };
  }

  /**
   * Upload a version (task 6.4). `authorId` is the author on whose behalf the upload is made; must have upload
   * permission. Version number increments; the first upload creates the agent with the owner from the spec.
   */
  async upload(
    input: { spec: unknown; title?: string; description?: string },
    authorId: number,
    actor: string,
  ): Promise<{ agentId: string; version: number }> {
    return this.ds.transaction(async (m) => {
      const rawId =
        typeof (input.spec as { id?: unknown } | null)?.id === 'string'
          ? (input.spec as { id: string }).id
          : null;
      if (rawId) {
        assertNotReservedAgentId(rawId);
        const existingTarget = await m
          .getRepository(Agent)
          .findOneBy({ id: rawId });
        assertMutableAgent(existingTarget);
      }
      if (!(await userHasRoutePermission(m, authorId, UPLOAD_PERMISSION)))
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'author may not upload agents',
        });
      const { spec, errors } = await this.validate(input.spec, authorId, m);
      if (!spec || errors.length) throw new InvalidSpecError(errors);
      assertNotReservedAgentId(spec.id);
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `agent:${spec.id}`,
      ]);
      const agents = m.getRepository(Agent);
      let agent = await agents.findOneBy({ id: spec.id });
      assertMutableAgent(agent);
      // Agent is managed by the builder: a CI upload would overwrite its versions (agent-builder, design 6).
      if (agent?.source === 'builder')
        throw new ConflictException({
          code: 'agent_managed_by_builder',
          message: 'agent is edited in the builder: CI uploads are rejected',
        });
      if (!agent) {
        agent = await agents.save(
          agents.create({
            id: spec.id,
            title: input.title?.trim() || spec.id,
            description: input.description ?? '',
            owner: { id: parseUserRef(spec.owner.createdBy) },
            origin: 'tenant',
            kind: 'custom',
            status: 'active',
            source: 'ci',
            currentVersion: null,
          }),
        );
      } else if (input.title !== undefined || input.description !== undefined) {
        await agents.update(
          { id: spec.id },
          {
            ...(input.title?.trim() ? { title: input.title.trim() } : {}),
            ...(input.description !== undefined
              ? { description: input.description }
              : {}),
          },
        );
      }
      const [{ max }] = (await m.query(
        `SELECT COALESCE(MAX(v.version), 0) AS max FROM agent_version v WHERE v."agentId" = $1`,
        [spec.id],
      )) as { max: number }[];
      const version = Number(max) + 1;
      await m.getRepository(AgentVersion).insert({
        agent: { id: spec.id },
        version,
        spec: JSON.stringify({ ...spec, version }),
        uploadedBy: actor,
      });
      await this.audit.record(m, {
        actor,
        action: 'agent.version_uploaded',
        subjectType: 'agent',
        subjectId: spec.id,
        details: { version, author: userRef(authorId) },
      });
      return { agentId: spec.id, version };
    });
  }

  /** Publish (task 6.5): move the "current" pointer. Requires owner or `agent:publish:{id}`. */
  async publish(
    agentId: string,
    version: number,
    userId: number,
  ): Promise<Agent> {
    return this.ds.transaction(async (m) => {
      const agent = await m
        .getRepository(Agent)
        .findOne({ where: { id: agentId }, relations: { owner: true } });
      if (!agent)
        throw new NotFoundException({
          code: 'not_found',
          message: 'agent not found',
        });
      assertMutableAgent(agent);
      const allowed =
        agent.owner?.id === userId ||
        hasGrant(
          await this.authz.permissionsOfUser(userId, m),
          agentPublishPermission(agentId),
        );
      if (!allowed)
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'no publish permission for this agent',
        });
      const exists = await m
        .getRepository(AgentVersion)
        .findOneBy({ agent: { id: agentId }, version });
      if (!exists)
        throw new NotFoundException({
          code: 'version_not_found',
          message: 'version not found',
        });
      const before = agent.currentVersion;
      await m
        .getRepository(Agent)
        .update({ id: agentId }, { currentVersion: version });
      await this.audit.record(m, {
        actor: userRef(userId),
        action: 'agent.published',
        subjectType: 'agent',
        subjectId: agentId,
        details: { from: before, to: version },
      });
      return { ...agent, currentVersion: version };
    });
  }

  async info(agentId: string): Promise<AgentInfo | null> {
    const a = await this.ds.getRepository(Agent).findOneBy({ id: agentId });
    return a
      ? { id: a.id, status: a.status, currentVersion: a.currentVersion }
      : null;
  }

  /** Version spec as a raw string, as stored. */
  async versionSpec(agentId: string, version: number): Promise<string | null> {
    const v = await this.ds
      .getRepository(AgentVersion)
      .findOneBy({ agent: { id: agentId }, version });
    return v?.spec ?? null;
  }

  /** Published active agents that the user may run, plus active platform system agents (task 6.6, generic-page-agent). */
  async availableTo(userId: number): Promise<AvailableAgents> {
    const granted = await this.authz.permissionsOfUser(userId);
    const agents = await this.ds.getRepository(Agent).find({
      where: { status: 'active' },
      order: { id: 'ASC' },
    });
    return {
      agents: agents
        .filter(
          (a) =>
            a.currentVersion !== null &&
            (a.kind === 'system' ||
              hasGrant(granted, agentRunPermission(a.id))),
        )
        .map((a) => ({
          id: a.id,
          title: a.title,
          description: a.description,
          version: a.currentVersion as number,
          origin: a.origin,
          kind: a.kind,
        })),
    };
  }

  /** Verifies that the target agent (if present) is not a platform system agent. */
  async assertMutableById(agentId: string): Promise<void> {
    assertNotReservedAgentId(agentId);
    const agent = await this.ds.getRepository(Agent).findOneBy({ id: agentId });
    assertMutableAgent(agent);
  }

  async list(): Promise<Agent[]> {
    return this.ds
      .getRepository(Agent)
      .find({ relations: { owner: true }, order: { id: 'ASC' } });
  }

  async versions(agentId: string) {
    return this.ds.getRepository(AgentVersion).find({
      where: { agent: { id: agentId } },
      select: { version: true, uploadedBy: true, createdAt: true },
      order: { version: 'DESC' },
    });
  }

  /**
   * Hard-delete agent: record, versions (CASCADE), draft/chat (CASCADE), space bindings
   * (CASCADE), and role run/publish permissions. Forbidden if the agent is called
   * by another published agent (`agent:<id>`). Historical run logs are preserved.
   */
  async remove(agentId: string, actor: string, reason: string | null) {
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(Agent);
      const agent = await repo.findOne({
        where: { id: agentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!agent) {
        throw new NotFoundException({
          code: 'not_found',
          message: `agent ${agentId} not found`,
        });
      }
      assertMutableAgent(agent);
      const callers: { id: string }[] = await m.query(
        `SELECT a.id FROM agent a JOIN agent_version v ON v."agentId" = a.id AND v.version = a."currentVersion"
          WHERE a.id <> $1
            AND ((v.spec::jsonb -> 'capabilities' -> 'canRunAgents') @> to_jsonb($1::text)
                 OR position($2 in v.spec) > 0)
          ORDER BY a.id`,
        [agentId, `"agent:${agentId}"`],
      );
      if (callers.length) {
        throw new ConflictException({
          code: 'agent_in_use',
          message: `used by published agents: ${callers.map((u) => u.id).join(', ')}`,
          agents: callers.map((u) => u.id),
        });
      }
      const grants: { n: number }[] = await m.query(
        `WITH d AS (DELETE FROM authz_grant WHERE permission IN ($1, $2) RETURNING 1) SELECT count(*)::int AS n FROM d`,
        [agentRunPermission(agentId), agentPublishPermission(agentId)],
      );
      await repo.delete({ id: agentId });
      const pv = await this.policy.bump(m);
      await this.outbox.enqueue(m, {
        type: 'agent.stopped',
        pv,
        agentId,
      });
      await this.audit.record(m, {
        actor,
        action: 'agent.deleted',
        subjectType: 'agent',
        subjectId: agentId,
        reason,
        details: {
          title: agent.title,
          status: agent.status,
          source: agent.source,
          currentVersion: agent.currentVersion,
          revokedGrants: grants[0]?.n ?? 0,
        },
      });
      return { id: agentId, deleted: true, revokedGrants: grants[0]?.n ?? 0 };
    });
  }
}
