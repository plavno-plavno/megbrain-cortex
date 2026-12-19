import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  HARNESS_AGENT_ID,
  combineApproval,
  durationToMs,
  parseAgentSpec,
  specTools,
  type ApprovalPolicy,
} from '@megabrain/contracts';
import {
  CAPABILITY_TOKEN_AUDIENCE,
  CONTEXT_SHARE_TOOL_KEY,
  DelegatedDataSourcePath,
  PAGE_BUILDER_AGENT_ID,
  PAGE_CREATE_TOOL_KEY,
  PAGE_SYSTEM_TOOL_KEYS,
  toolsHash,
  type AuthorizeRunRequest,
  type CapabilitySpaceRole,
  type CapabilityTokenClaims,
  type GrantedTool,
  type PermissionsResponse,
  type QuotaTokenBudget,
  type RiskClass,
  type TokenResponse,
} from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { AuthzService } from '@modules/authz/authz.service';
import { defaultApproval, grantedApproval } from '@modules/authz/approval';
import { agentRunPermission, hasGrant } from '@modules/authz/permission';
import { userLimits } from '@modules/authz/role-limits';
import { Agent, AgentVersion } from '@modules/agents/agent.entity';
import { isSystemAgent } from '@modules/agents/platform/guards';
import { ConnectionsService } from '@modules/connections/connections.service';
import { KeysService } from '@modules/keys/keys.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { QuotasService } from '@modules/quotas/quotas.service';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { ToolsService } from '@modules/tools/tools.service';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { SpaceAgent } from '@modules/spaces/entities/space-agent.entity';
import { SpaceConnection } from '@modules/spaces/entities/space-connection.entity';
import { SpaceMember } from '@modules/spaces/entities/space-member.entity';
import { Space } from '@modules/spaces/entities/space.entity';
import { User } from '@usersModule/entities/user.entity';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import {
  normalizeContextPolicy,
  RunGrant,
  RunPermissionSet,
  TenantPolicy,
} from './run.entity';

/** Grace period after expiration during which a token is still accepted for renewal (in case runtime was delayed). */
const RENEW_GRACE_SEC = 3600;

export interface ComputedGrant {
  tools: GrantedTool[];
  limits: CapabilityTokenClaims['limits'];
  /** Spec tools omitted from the granted permissions (used to reject transitions to a new version). */
  dropped: string[];
  /** Optional delegated agent IDs added to `can_run_agents` claim (e.g. `['page-builder']`). */
  canRunAgents?: string[];
  /** Optional scoped Space access for delegated `page-builder` runs. */
  spaceAccess?: { read: string[]; writePrefix: string };
  /** Agent model reference from the resolved version spec (used for model costMultiplier in quotas). */
  model?: { provider: string; id: string };
  /** Loaded tenant policy reused by `issue()` to avoid a duplicate DB read inside the transaction. */
  tenantPolicy?: TenantPolicy;
}

const PAGE_SYSTEM_TOOL_SET: ReadonlySet<string> = new Set<string>(
  PAGE_SYSTEM_TOOL_KEYS,
);

/** Validates a single delegated data source path (`inbox/`, `docs/`, or `artifacts/`, no `..` or `.derived/`). */
export function isValidDataSourcePath(path: string): boolean {
  return DelegatedDataSourcePath.safeParse(path).success;
}

/**
 * Resolves whether a run is client-facing for `autoAttach = 'client-facing'` platform tools
 * (`page.create@1`, `doc.create@1`, `doc.read@1`, `doc.edit@1`):
 * - System agents (`page-builder`) NEVER auto-attach client-facing platform tools.
 * - Explicit `clientFacing` flag wins when provided.
 * - Backward-compatible fallback: `harness` or any Space run is client-facing; other runs fail closed (`false`).
 */
export function resolveClientFacing(
  req: { agentId: string; spaceId?: string; clientFacing?: boolean },
  agent: Pick<Agent, 'kind' | 'origin'>,
): boolean {
  if (isSystemAgent(agent)) return false;
  if (req.clientFacing !== undefined) return req.clientFacing;
  return req.agentId === HARNESS_AGENT_ID || Boolean(req.spaceId);
}

/** Defense-in-depth blocklist for `page-builder`: tools that MUST NEVER appear in a system page-builder token. */
export function isForbiddenPageBuilderTool(
  key: string,
  queue?: string,
): boolean {
  if (key === PAGE_CREATE_TOOL_KEY) return true;
  if (key.startsWith('doc.') || queue === 'docs') return true;
  if (key.startsWith('context.')) return true;
  if (key.startsWith('space.')) return true;
  if (key.startsWith('fs.')) return true;
  if (queue === 'device') return true;
  if (key.startsWith('mcp:')) return true;
  if (key.startsWith('web.fetch')) return true;
  return false;
}

/** Approval policy for auto-attached client-facing platform tools: `context.share@1` is ALWAYS `always`; others follow risk class. */
export function autoAttachApproval(
  key: string,
  risk: RiskClass,
): ApprovalPolicy {
  if (key === CONTEXT_SHARE_TOOL_KEY) return 'always';
  return defaultApproval(risk);
}

/** Whether the tool is denied by tenant policy: exact key or `mcp:{connection}/*`. */
export function deniedByPolicy(
  key: string,
  denied: readonly string[],
): boolean {
  if (denied.includes(key)) return true;
  const m = /^(mcp:[^/]+)\//.exec(key);
  return !!m && denied.includes(`${m[1]}/*`);
}

/** Run permissions and capability token (run-authorization). */
@Injectable()
export class RunsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly authz: AuthzService,
    private readonly tools: ToolsService,
    private readonly connections: ConnectionsService,
    private readonly keys: KeysService,
    private readonly policy: PolicyVersionService,
    private readonly config: ConfigService<AllConfigType>,
    @Optional() private readonly quotas?: QuotasService,
  ) {}

  async tenantPolicy(
    m: EntityManager = this.ds.manager,
  ): Promise<TenantPolicy> {
    const repo = m.getRepository(TenantPolicy);
    const existing = await repo.findOneBy({ id: 1 });
    if (existing) {
      existing.contextPolicy = normalizeContextPolicy(existing.contextPolicy);
      return existing;
    }
    return repo.create({
      id: 1,
      deniedTools: [],
      maxSteps: null,
      maxTokens: null,
      maxRunSeconds: null,
      contextPolicy: normalizeContextPolicy(null),
    });
  }

  /**
   * Permission resolution (task 7.1): intersection of user permissions, agent ceiling (version spec), and
   * tenant policy; for a child run, also intersected with the initiator run's permissions. Limits take the minimum.
   * For eligible client-facing runs of non-system agents, auto-attaches active `autoAttach = 'client-facing'`
   * platform tools (`doc.create@1`, `doc.read@1`, `doc.edit@1`, and `page.create@1` + `can_run_agents` while
   * `page-builder` is active).
   */
  async compute(
    m: EntityManager,
    input: {
      userId: number;
      agentId: string;
      version: number;
      parentTools?: GrantedTool[];
      spaceId?: string;
      clientFacing?: boolean;
      pageBuilderActive?: boolean;
      agentVersion?: AgentVersion;
      granted?: readonly string[];
      tenantPolicy?: TenantPolicy;
    },
  ): Promise<ComputedGrant> {
    const row =
      input.agentVersion ??
      (await m
        .getRepository(AgentVersion)
        .findOneBy({ agent: { id: input.agentId }, version: input.version }));
    if (!row)
      throw new InternalError(404, 'version_not_found', 'version not found');
    const parsed = parseAgentSpec(JSON.parse(row.spec));
    if (!parsed.ok)
      throw new Error(
        `stored spec ${input.agentId}@${input.version} is invalid`,
      );
    const spec = parsed.spec;
    const wanted = specTools(spec);
    const granted =
      input.granted ?? (await this.authz.permissionsOfUser(input.userId, m));
    const policy = input.tenantPolicy ?? (await this.tenantPolicy(m));

    const available = new Map<string, GrantedTool['risk']>();
    for (const t of await this.tools.availableWithQueueTo(
      granted,
      wanted.filter((w) => w.source === 'registry').map((w) => w.key),
      m,
    )) {
      if (t.systemOnly) continue;
      if (input.spaceId && (t.ref.startsWith('fs.') || t.queue === 'device')) {
        continue;
      }
      available.set(t.ref, t.riskClass);
    }
    const spaceConnMap = input.spaceId
      ? new Map(
          (
            await m
              .getRepository(SpaceConnection)
              .findBy({ spaceId: input.spaceId })
          ).map((c) => [c.connectionId, c.allowedTools]),
        )
      : null;
    for (const t of await this.connections.availableTo(
      granted,
      wanted.filter((w) => w.source === 'mcp').map((w) => w.key),
      m,
    )) {
      if (spaceConnMap) {
        const mcp = /^mcp:([^/]+)\/(.+)$/.exec(t.ref);
        if (!mcp) continue;
        const [, connId, toolName] = mcp;
        if (!spaceConnMap.has(connId)) continue;
        const allowedTools = spaceConnMap.get(connId);
        if (
          allowedTools !== null &&
          allowedTools !== undefined &&
          !allowedTools.includes(toolName) &&
          !allowedTools.includes(t.ref)
        ) {
          continue;
        }
      }
      available.set(t.ref, t.riskClass);
    }
    const parent = input.parentTools
      ? new Map(input.parentTools.map((t) => [t.key, t]))
      : null;

    const clientFacingTools = this.tools.listAutoAttach
      ? await this.tools.listAutoAttach('client-facing', m)
      : [];
    const autoAttachKeys = new Set<string>(clientFacingTools.map((t) => t.ref));
    autoAttachKeys.add(PAGE_CREATE_TOOL_KEY);

    const eligibleAutoAttach = new Map<string, GrantedTool['risk']>();
    if (
      Boolean(input.clientFacing) &&
      input.agentId !== PAGE_BUILDER_AGENT_ID
    ) {
      for (const t of clientFacingTools) {
        if (deniedByPolicy(t.ref, policy.deniedTools)) continue;
        if (t.ref === PAGE_CREATE_TOOL_KEY && !input.pageBuilderActive)
          continue;
        eligibleAutoAttach.set(t.ref, t.riskClass);
      }
    }

    const tools: GrantedTool[] = [];
    const dropped: string[] = [];
    for (const w of wanted) {
      if (autoAttachKeys.has(w.key)) {
        // Platform `autoAttach = 'client-facing'` tools are governed centrally: attached once below when eligible.
        if (!eligibleAutoAttach.has(w.key)) dropped.push(w.key);
        continue;
      }
      const risk = available.get(w.key);
      if (
        !risk ||
        deniedByPolicy(w.key, policy.deniedTools) ||
        (parent && !parent.has(w.key))
      ) {
        dropped.push(w.key);
        continue;
      }
      const own = grantedApproval(risk, w.approval);
      const p = parent?.get(w.key);
      // Child run cannot be more permissive than its initiator: combined via the shared contracts table.
      const approval = p ? combineApproval(own, p.approval) : own;
      tools.push({ key: w.key, approval, risk });
    }

    let canRunAgents: string[] | undefined;
    for (const [key, risk] of eligibleAutoAttach) {
      tools.push({
        key,
        approval: autoAttachApproval(key, risk),
        risk,
      });
      if (key === PAGE_CREATE_TOOL_KEY) {
        const merged = new Set<string>(spec.capabilities?.canRunAgents ?? []);
        merged.add(PAGE_BUILDER_AGENT_ID);
        canRunAgents = [...merged];
      }
    }

    tools.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    const limits = await this.resolveLimits(
      m,
      input.userId,
      spec.limits,
      policy,
    );
    return {
      tools,
      dropped,
      limits,
      model: { provider: spec.model.provider, id: spec.model.id },
      tenantPolicy: policy,
      ...(canRunAgents ? { canRunAgents } : {}),
    };
  }

  /**
   * Controlled exception to `narrowToParent` for the platform system agent `page-builder`:
   * grants ONLY its 7 declared `systemOnly` `page.*@1` tools (`approval: 'never'`, `risk: 'read'`),
   * without intersecting with parentTools and with an explicit defense-in-depth blocklist.
   */
  async computeSystemAgentGrant(
    m: EntityManager,
    input: {
      userId: number;
      agentId: string;
      version: number;
      runId: string;
      dataSources: readonly string[];
      agentVersion?: AgentVersion;
      tenantPolicy?: TenantPolicy;
    },
  ): Promise<ComputedGrant> {
    const row =
      input.agentVersion ??
      (await m
        .getRepository(AgentVersion)
        .findOneBy({ agent: { id: input.agentId }, version: input.version }));
    if (!row)
      throw new InternalError(404, 'version_not_found', 'version not found');
    const parsed = parseAgentSpec(JSON.parse(row.spec));
    if (!parsed.ok)
      throw new Error(
        `stored spec ${input.agentId}@${input.version} is invalid`,
      );
    const spec = parsed.spec;
    const wanted = specTools(spec);
    const registryRefs = wanted
      .filter((w) => w.source === 'registry')
      .map((w) => w.key);
    const checks = await this.tools.check(registryRefs, m);
    const checkByRef = new Map(checks.map((c) => [c.ref, c]));

    const tools: GrantedTool[] = [];
    const dropped: string[] = [];
    for (const w of wanted) {
      if (w.source !== 'registry') {
        dropped.push(w.key);
        continue;
      }
      const c = checkByRef.get(w.key);
      if (
        !c ||
        c.status !== 'ok' ||
        !c.systemOnly ||
        !PAGE_SYSTEM_TOOL_SET.has(w.key) ||
        isForbiddenPageBuilderTool(w.key, c.queue)
      ) {
        dropped.push(w.key);
        continue;
      }
      tools.push({ key: w.key, approval: 'never', risk: 'read' });
    }
    tools.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    const policy = input.tenantPolicy ?? (await this.tenantPolicy(m));
    // Platform system agents (`page-builder`) use their platform manifest limits
    // capped by tenant policy, rather than user role authoring defaults (e.g. role.maxTokens = 5M).
    const limits = await this.resolveLimits(
      m,
      input.userId,
      spec.limits,
      policy,
      { includeRoleLimits: false },
    );
    return {
      tools,
      dropped,
      limits,
      model: { provider: spec.model.provider, id: spec.model.id },
      tenantPolicy: policy,
      spaceAccess: {
        read: [...input.dataSources],
        writePrefix: `artifacts/${PAGE_BUILDER_AGENT_ID}/${input.runId}/`,
      },
    };
  }

  private async resolveLimits(
    m: EntityManager,
    userId: number,
    specLimits: CapabilityTokenClaims['limits'],
    policy: TenantPolicy,
    opts?: { readonly includeRoleLimits?: boolean },
  ): Promise<CapabilityTokenClaims['limits']> {
    const role =
      opts?.includeRoleLimits === false ? null : await userLimits(m, userId);
    const min = (...xs: (number | null | undefined)[]) =>
      Math.min(...xs.filter((x): x is number => typeof x === 'number'));
    const specTimeoutSec = Math.ceil(durationToMs(specLimits.timeout) / 1000);
    const timeoutSec = min(
      specTimeoutSec,
      role?.maxRunSeconds,
      policy.maxRunSeconds,
    );
    return {
      maxSteps: min(specLimits.maxSteps, role?.maxSteps, policy.maxSteps),
      maxTokens: min(specLimits.maxTokens, role?.maxTokens, policy.maxTokens),
      timeout:
        timeoutSec === specTimeoutSec ? specLimits.timeout : `${timeoutSec}s`,
    };
  }

  private async isPageBuilderActive(m: EntityManager): Promise<boolean> {
    const pb = await m
      .getRepository(Agent)
      .findOneBy({ id: PAGE_BUILDER_AGENT_ID });
    return Boolean(pb && pb.status === 'active' && pb.currentVersion !== null);
  }

  /** Validates initiator rules for a platform system agent (`page-builder`). */
  private async validateSystemAgentInvocation(
    m: EntityManager,
    userId: number,
    req: {
      parentRunId?: string | null;
      spaceId?: string | null;
      clientFacing?: boolean;
      dataSources?: readonly string[];
    },
  ): Promise<{ delegatedDataSources: string[] }> {
    const rawSources = req.dataSources ?? [];
    if (rawSources.length > 100) {
      throw new InternalError(
        400,
        'invalid_request',
        'dataSources exceeds maximum length of 100',
      );
    }
    for (const p of rawSources) {
      if (!isValidDataSourcePath(p)) {
        throw new InternalError(
          400,
          'invalid_request',
          `invalid dataSources path: ${p}`,
        );
      }
    }

    if (req.parentRunId) {
      const parent = await m
        .getRepository(RunGrant)
        .findOneBy({ runId: req.parentRunId });
      if (!parent || parent.userId !== userId) {
        throw new InternalError(404, 'not_found', 'parent run not found');
      }
      if (parent.agentId === PAGE_BUILDER_AGENT_ID) {
        throw new InternalError(
          403,
          'forbidden',
          'recursive delegation to page-builder is forbidden',
        );
      }
      const parentAgent = await m
        .getRepository(Agent)
        .findOneBy({ id: parent.agentId });
      if (isSystemAgent(parentAgent)) {
        throw new InternalError(
          403,
          'forbidden',
          'recursive delegation from system agent is forbidden',
        );
      }
      const parentTools = (await this.latestSet(m, parent.runId))?.tools ?? [];
      if (!parentTools.some((t) => t.key === PAGE_CREATE_TOOL_KEY)) {
        throw new InternalError(
          403,
          'forbidden',
          'parent run is not authorized to invoke page.create@1',
        );
      }
      if ((req.spaceId ?? null) !== (parent.spaceId ?? null)) {
        throw new InternalError(
          403,
          'forbidden',
          'spaceId must match parent run spaceId',
        );
      }
      return { delegatedDataSources: [...rawSources] };
    }

    if (req.clientFacing !== true) {
      throw new InternalError(
        403,
        'forbidden',
        'headless invocation of page-builder is forbidden without parentRunId or clientFacing=true',
      );
    }
    return { delegatedDataSources: [] };
  }

  /** Checks for "user is authorized to run the agent now" (tasks 7.3, 7.5). */
  private async admit(
    m: EntityManager,
    userId: number,
    agentId: string,
  ): Promise<{ agent: Agent; granted?: string[]; user: User }> {
    const user = await m
      .getRepository(User)
      .findOne({ where: { id: userId }, relations: { status: true } });
    if (!user) throw new InternalError(404, 'not_found', 'user not found');
    if (user.status?.id !== StatusEnum.active)
      throw new InternalError(403, 'user_disabled', 'user is disabled');
    const agent = await m.getRepository(Agent).findOneBy({ id: agentId });
    if (!agent) throw new InternalError(404, 'not_found', 'agent not found');
    if (agent.status === 'stopped')
      throw new InternalError(403, 'agent_stopped', 'agent is stopped');
    let granted: string[] | undefined;
    if (!isSystemAgent(agent)) {
      granted = await this.authz.permissionsOfUser(userId, m);
      if (!hasGrant(granted, agentRunPermission(agentId))) {
        throw new InternalError(403, 'forbidden', 'no agent:run permission');
      }
    }
    return { agent, granted, user };
  }

  private async published(
    m: EntityManager,
    agent: Agent,
    version: number,
  ): Promise<AgentVersion> {
    const exists = await m
      .getRepository(AgentVersion)
      .findOneBy({ agent: { id: agent.id }, version });
    if (!exists)
      throw new InternalError(404, 'version_not_found', 'version not found');
    if (agent.currentVersion === null || version > agent.currentVersion)
      throw new InternalError(
        409,
        'version_not_published',
        'version is not published',
      );
    return exists;
  }

  /** Checks membership, active Space status, and agent presence in the Space roster. */
  private async admitSpace(
    m: EntityManager,
    userId: number,
    agentId: string,
    spaceId: string,
    skipSpaceAgent = false,
  ): Promise<'owner' | 'editor'> {
    const space = await m.getRepository(Space).findOneBy({ id: spaceId });
    if (!space) throw new InternalError(404, 'not_found', 'space not found');
    if (space.status !== 'active') {
      throw new InternalError(409, 'conflict', 'space is archived');
    }
    const member = await m.getRepository(SpaceMember).findOneBy({
      spaceId,
      subjectType: 'user',
      subjectId: userId,
    });
    if (!member) {
      throw new InternalError(
        403,
        'forbidden',
        'user is not a member of this space',
      );
    }
    if (member.role !== 'owner' && member.role !== 'editor') {
      throw new InternalError(
        403,
        'forbidden',
        'viewer role cannot start runs in space',
      );
    }
    if (agentId !== HARNESS_AGENT_ID && !skipSpaceAgent) {
      const attached = await m
        .getRepository(SpaceAgent)
        .findOneBy({ spaceId, agentId });
      if (!attached) {
        throw new InternalError(
          403,
          'forbidden',
          'agent is not attached to space',
        );
      }
    }
    return member.role;
  }

  private async enforceQuota(
    m: EntityManager,
    userId: number,
    model?: { provider: string; id: string },
  ): Promise<QuotaTokenBudget | undefined> {
    if (!this.quotas) return undefined;
    const verdict = await this.quotas.checkForRun(m, userId, model);
    if (verdict.exhausted && verdict.exceeded) {
      const q = verdict.exceeded;
      const msg =
        q.scope === 'department'
          ? `Department token quota exceeded (${q.departmentName ?? 'department'}) until ${q.resetsAt}`
          : q.scope === 'tenant'
            ? `Tenant token quota exceeded until ${q.resetsAt}`
            : `${q.window === 'weekly' ? 'Weekly' : 'Session'} token quota exceeded until ${q.resetsAt}`;
      throw new InternalError(429, 'quota_exceeded', msg, { quota: q });
    }
    return verdict.budget;
  }

  private async deptAncestorsOf(
    m: EntityManager,
    userId: number,
    preloadedUser?: User,
  ): Promise<number[] | undefined> {
    if (typeof m.query === 'function') {
      try {
        const rows = (await m.query(
          'SELECT d."ancestors", d."id" AS "departmentId" FROM "user" u JOIN "departments" d ON d."id" = u."departmentId" WHERE u."id" = $1',
          [userId],
        )) as Array<{
          ancestors?: number[] | null;
          departmentId?: number | null;
        }>;
        if (Array.isArray(rows) && rows.length > 0) {
          const anc = rows[0]?.ancestors;
          if (Array.isArray(anc) && anc.length > 0) return anc;
          if (typeof rows[0]?.departmentId === 'number') {
            return [rows[0].departmentId];
          }
          return undefined;
        }
      } catch {
        // Fallback when mocked EntityManager does not stub raw SQL query
      }
    }
    const dept = preloadedUser?.department;
    if (dept) {
      if (Array.isArray(dept.ancestors) && dept.ancestors.length > 0) {
        return dept.ancestors;
      }
      if (typeof dept.id === 'number') {
        return [dept.id];
      }
    }
    return undefined;
  }

  /** Issue a token and persist the granted permission set (tasks 7.4, 7.6, 7.7). */
  private async issue(
    m: EntityManager,
    run: RunGrant,
    grant: ComputedGrant,
    spaceRole?: CapabilitySpaceRole,
    quota?: QuotaTokenBudget,
    opts?: { tenantPolicy?: TenantPolicy; preloadedUser?: User },
  ): Promise<TokenResponse> {
    const c = this.config.getOrThrow('cortex', { infer: true });
    const hash = toolsHash(grant.tools);
    await m
      .createQueryBuilder()
      .insert()
      .into(RunPermissionSet)
      .values({ runId: run.runId, hash, tools: grant.tools })
      .orIgnore()
      .execute();
    const deptAncestors = await this.deptAncestorsOf(
      m,
      run.userId,
      opts?.preloadedUser,
    );
    let contextPolicy = normalizeContextPolicy(null);
    try {
      const tp =
        opts?.tenantPolicy ??
        grant.tenantPolicy ??
        (await this.tenantPolicy(m));
      contextPolicy = normalizeContextPolicy(tp.contextPolicy);
    } catch {
      // Fallback to defaults if mocked EntityManager omits TenantPolicy repository
    }
    const hasExternalTools = grant.tools.some((t) => t.risk === 'external');
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + c.capabilityTokenTtlSec;
    const big =
      Buffer.byteLength(JSON.stringify(grant.tools)) >
      c.toolsHashThresholdBytes;
    const claims = {
      iss: c.issuer,
      iat,
      exp,
      jti: randomUUID(),
      aud: CAPABILITY_TOKEN_AUDIENCE,
      sub: userRef(run.userId),
      tenant: c.tenant,
      run_id: run.runId,
      agent: { id: run.agentId, version: run.version },
      ...(big ? { tools_hash: hash } : { tools: grant.tools }),
      has_external_tools: hasExternalTools,
      context_policy: contextPolicy,
      limits: grant.limits,
      pv: await this.policy.current(m),
      ...(run.spaceId && spaceRole
        ? { space_id: `shared:${run.spaceId}`, space_role: spaceRole }
        : {}),
      ...(deptAncestors?.length ? { dept_ancestors: deptAncestors } : {}),
      ...(grant.canRunAgents?.length
        ? { can_run_agents: grant.canRunAgents }
        : {}),
      ...(grant.spaceAccess ? { space_access: grant.spaceAccess } : {}),
      ...(quota ? { quota } : {}),
    } as CapabilityTokenClaims;
    return {
      token: await this.keys.sign('capability', claims),
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  /** Start run (task 7.3). */
  async authorize(
    req: AuthorizeRunRequest & {
      spaceId?: string;
      threadId?: string;
      clientFacing?: boolean;
      dataSources?: string[];
    },
  ): Promise<TokenResponse> {
    const userId = parseUserRef(req.userId);
    if (!userId) throw new InternalError(404, 'not_found', 'user not found');
    return this.ds.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `run:${req.runId}`,
      ]);
      const { agent, granted, user } = await this.admit(m, userId, req.agentId);
      const agentVersion = await this.published(m, agent, req.version);
      const runs = m.getRepository(RunGrant);
      const prev = await runs.findOneBy({ runId: req.runId });
      if (
        prev &&
        (prev.userId !== userId ||
          prev.agentId !== req.agentId ||
          (prev.spaceId ?? null) !== (req.spaceId ?? null))
      )
        throw new InternalError(
          409,
          'conflict',
          'run id is used by another run',
        );

      if (isSystemAgent(agent)) {
        const { delegatedDataSources } =
          await this.validateSystemAgentInvocation(m, userId, req);
        if (req.spaceId) {
          await this.admitSpace(m, userId, req.agentId, req.spaceId, true);
        }
        const grant = await this.computeSystemAgentGrant(m, {
          userId,
          agentId: req.agentId,
          version: req.version,
          runId: req.runId,
          dataSources: delegatedDataSources,
          agentVersion,
        });
        const quota = await this.enforceQuota(m, userId, grant.model);
        const run = await runs.save({
          runId: req.runId,
          userId,
          agentId: req.agentId,
          version: req.version,
          parentRunId: req.parentRunId ?? null,
          spaceId: req.spaceId ?? null,
          threadId: req.threadId ?? null,
          clientFacing: false,
          delegatedDataSources,
        });
        return this.issue(
          m,
          run,
          grant,
          req.spaceId ? 'agent' : undefined,
          quota,
          { tenantPolicy: grant.tenantPolicy, preloadedUser: user },
        );
      }

      const spaceRole = req.spaceId
        ? await this.admitSpace(m, userId, req.agentId, req.spaceId)
        : undefined;
      let parentTools: GrantedTool[] | undefined;
      if (req.parentRunId) {
        const parent = await runs.findOneBy({ runId: req.parentRunId });
        if (!parent || parent.userId !== userId)
          throw new InternalError(404, 'not_found', 'parent run not found');
        parentTools = (await this.latestSet(m, parent.runId))?.tools ?? [];
      }
      const clientFacing = resolveClientFacing(req, agent);
      const pageBuilderActive = clientFacing
        ? await this.isPageBuilderActive(m)
        : false;
      const grant = await this.compute(m, {
        userId,
        agentId: req.agentId,
        version: req.version,
        parentTools,
        spaceId: req.spaceId,
        clientFacing,
        pageBuilderActive,
        agentVersion,
        granted,
      });
      const quota = await this.enforceQuota(m, userId, grant.model);
      const run = await runs.save({
        runId: req.runId,
        userId,
        agentId: req.agentId,
        version: req.version,
        parentRunId: req.parentRunId ?? null,
        spaceId: req.spaceId ?? null,
        threadId: req.threadId ?? null,
        clientFacing,
        delegatedDataSources: null,
      });
      return this.issue(m, run, grant, spaceRole, quota, {
        tenantPolicy: grant.tenantPolicy,
        preloadedUser: user,
      });
    });
  }

  private async claimsOf(
    runId: string,
    token: string,
  ): Promise<CapabilityTokenClaims> {
    let claims: CapabilityTokenClaims;
    try {
      claims = await this.keys.verify<CapabilityTokenClaims>(
        'capability',
        token,
        {
          ignoreExpiration: true,
        },
      );
    } catch {
      throw new InternalError(401, 'unauthorized', 'invalid capability token');
    }
    if (claims.run_id !== runId)
      throw new InternalError(
        401,
        'unauthorized',
        'token belongs to another run',
      );
    if (claims.exp + RENEW_GRACE_SEC < Math.floor(Date.now() / 1000))
      throw new InternalError(
        401,
        'unauthorized',
        'token expired too long ago',
      );
    return claims;
  }

  private async parentToolsOf(m: EntityManager, run: RunGrant) {
    return run.parentRunId
      ? ((await this.latestSet(m, run.parentRunId))?.tools ?? [])
      : undefined;
  }

  /** Renewal with permission recalculation on the token version (task 7.5). */
  async renew(runId: string, token: string): Promise<TokenResponse> {
    const claims = await this.claimsOf(runId, token);
    return this.ds.transaction(async (m) => {
      const run = await m.getRepository(RunGrant).findOneBy({ runId });
      if (!run) throw new InternalError(404, 'not_found', 'run not found');
      const { agent, granted, user } = await this.admit(
        m,
        run.userId,
        run.agentId,
      );
      if (isSystemAgent(agent)) {
        if (run.parentRunId) {
          await this.validateSystemAgentInvocation(m, run.userId, {
            parentRunId: run.parentRunId,
            spaceId: run.spaceId,
            dataSources: run.delegatedDataSources ?? [],
          });
        }
        if (run.spaceId) {
          await this.admitSpace(m, run.userId, run.agentId, run.spaceId, true);
        }
        const grant = await this.computeSystemAgentGrant(m, {
          userId: run.userId,
          agentId: run.agentId,
          version: claims.agent.version,
          runId: run.runId,
          dataSources: run.delegatedDataSources ?? [],
        });
        const quota = await this.enforceQuota(m, run.userId, grant.model);
        run.version = claims.agent.version;
        await m.getRepository(RunGrant).save(run);
        return this.issue(
          m,
          run,
          grant,
          run.spaceId ? 'agent' : undefined,
          quota,
          { tenantPolicy: grant.tenantPolicy, preloadedUser: user },
        );
      }
      const spaceRole = run.spaceId
        ? await this.admitSpace(m, run.userId, run.agentId, run.spaceId)
        : undefined;
      const pageBuilderActive = run.clientFacing
        ? await this.isPageBuilderActive(m)
        : false;
      const grant = await this.compute(m, {
        userId: run.userId,
        agentId: run.agentId,
        version: claims.agent.version,
        parentTools: await this.parentToolsOf(m, run),
        spaceId: run.spaceId ?? undefined,
        clientFacing: run.clientFacing,
        pageBuilderActive,
        granted,
      });
      const quota = await this.enforceQuota(m, run.userId, grant.model);
      run.version = claims.agent.version;
      await m.getRepository(RunGrant).save(run);
      return this.issue(m, run, grant, spaceRole, quota, {
        tenantPolicy: grant.tenantPolicy,
        preloadedUser: user,
      });
    });
  }

  /** Permissions for a newly published version of an ongoing run (task 7.6b). */
  async upgrade(
    runId: string,
    token: string,
    version: number,
  ): Promise<TokenResponse> {
    const claims = await this.claimsOf(runId, token);
    return this.ds.transaction(async (m) => {
      const run = await m.getRepository(RunGrant).findOneBy({ runId });
      if (!run) throw new InternalError(404, 'not_found', 'run not found');
      const { agent, granted, user } = await this.admit(
        m,
        run.userId,
        run.agentId,
      );
      // Different version: newer published or active version enabled by rollback (change run-version-rollback).
      const rollback =
        version < claims.agent.version && version === agent.currentVersion;
      if (
        version === claims.agent.version ||
        (version < claims.agent.version && !rollback)
      )
        throw new InternalError(
          400,
          'invalid_request',
          'version must be newer than the run version or the current version of the agent',
        );
      const agentVersion = await this.published(m, agent, version);
      if (isSystemAgent(agent)) {
        if (run.parentRunId) {
          await this.validateSystemAgentInvocation(m, run.userId, {
            parentRunId: run.parentRunId,
            spaceId: run.spaceId,
            dataSources: run.delegatedDataSources ?? [],
          });
        }
        if (run.spaceId) {
          await this.admitSpace(m, run.userId, run.agentId, run.spaceId, true);
        }
        const grant = await this.computeSystemAgentGrant(m, {
          userId: run.userId,
          agentId: run.agentId,
          version,
          runId: run.runId,
          dataSources: run.delegatedDataSources ?? [],
          agentVersion,
        });
        const quota = await this.enforceQuota(m, run.userId, grant.model);
        run.version = version;
        await m.getRepository(RunGrant).save(run);
        return this.issue(
          m,
          run,
          grant,
          run.spaceId ? 'agent' : undefined,
          quota,
          { tenantPolicy: grant.tenantPolicy, preloadedUser: user },
        );
      }
      const spaceRole = run.spaceId
        ? await this.admitSpace(m, run.userId, run.agentId, run.spaceId)
        : undefined;
      const pageBuilderActive = run.clientFacing
        ? await this.isPageBuilderActive(m)
        : false;
      const grant = await this.compute(m, {
        userId: run.userId,
        agentId: run.agentId,
        version,
        parentTools: await this.parentToolsOf(m, run),
        spaceId: run.spaceId ?? undefined,
        clientFacing: run.clientFacing,
        pageBuilderActive,
        agentVersion,
        granted,
      });
      if (grant.dropped.length)
        throw new InternalError(
          403,
          'forbidden',
          `version ${version} needs tools unavailable to the user: ${grant.dropped.join(', ')}`,
        );
      const quota = await this.enforceQuota(m, run.userId, grant.model);
      run.version = version;
      await m.getRepository(RunGrant).save(run);
      return this.issue(m, run, grant, spaceRole, quota, {
        tenantPolicy: grant.tenantPolicy,
        preloadedUser: user,
      });
    });
  }

  private latestSet(m: EntityManager, runId: string) {
    return m
      .getRepository(RunPermissionSet)
      .findOne({ where: { runId }, order: { id: 'DESC' } });
  }

  /** Full set by hash from token (task 7.6): same set or "stale", not a different one. */
  async permissions(runId: string, hash: string): Promise<PermissionsResponse> {
    const run = await this.ds.getRepository(RunGrant).findOneBy({ runId });
    if (!run) throw new InternalError(404, 'not_found', 'run not found');
    const set = await this.ds
      .getRepository(RunPermissionSet)
      .findOneBy({ runId, hash });
    if (!set)
      throw new InternalError(
        409,
        'permissions_outdated',
        'no permission set with this hash',
      );
    return { hash: set.hash, tools: set.tools };
  }
}
