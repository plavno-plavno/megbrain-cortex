import { LlmService } from '@modules/llm/llm.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import {
  parseAgentSpec,
  specTools,
  type AgentSpec,
} from '@megabrain/contracts';
import type { RiskClass } from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { AuditService } from '@modules/audit/audit.service';
import { AuthzService } from '@modules/authz/authz.service';
import { agentRunPermission, hasGrant } from '@modules/authz/permission';
import { userLimits } from '@modules/authz/role-limits';
import {
  ConnectionsService,
  connectionToolKey,
  connectionUsePermission,
} from '@modules/connections/connections.service';
import {
  Connection,
  ConnectionTool,
} from '@modules/connections/connection.entity';
import { ToolsService } from '@modules/tools/tools.service';
import { PLATFORM_CLIENT_FACING_TOOL_KEY_SET } from '@modules/tools/platform-tools';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { User } from '@usersModule/entities/user.entity';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import {
  Agent,
  AgentDraft,
  AgentVersion,
  type DraftMeta,
  type DraftTexts,
} from '../agent.entity';
import { AgentsService, type SpecViolation } from '../agents.service';
import {
  assertMutableAgent,
  assertNotReservedAgentId,
} from '../platform/guards';
import { loadPageBuilderBundle } from '../platform/page-builder/manifest';
import { PAGE_BUILDER_AGENT_ID } from '@megabrain/contracts/cortex';
import {
  agentBlobRefs,
  BLOB_STORE,
  BlobStoreDisabledError,
  type BlobStore,
} from './blob-store';
import {
  jobWithinGrants,
  raisesRisk,
  riskDelta,
  type RiskChange,
} from './risk';
import {
  AGENT_ID,
  mentions,
  sectionOf,
  shortToolName,
  suggestAgentId,
  type BuilderSection,
} from './sections';

/** Models available in the builder (all platform agents run on DeepSeek). */
export const BUILDER_MODELS = [
  {
    provider: 'deepseek',
    id: 'deepseek-chat',
    label: 'DeepSeek Chat',
    hint: 'быстрая, дешёвая',
  },
  {
    provider: 'deepseek',
    id: 'deepseek-reasoner',
    label: 'DeepSeek Reasoner',
    hint: 'медленнее, точнее в расчётах',
  },
] as const;

export interface DraftView {
  agentId: string;
  spec: Record<string, unknown>;
  texts: DraftTexts;
  meta: DraftMeta;
  state: 'draft' | 'review';
  revision: number;
  baseVersion: number | null;
  submittedBy: string | null;
  note: string | null;
  reviewNote: string | null;
  updatedBy: string;
  updatedAt: Date;
}

export interface Issue extends SpecViolation {
  section: BuilderSection;
}

export interface DraftInput {
  revision: number;
  spec: Record<string, unknown>;
  texts: DraftTexts;
  meta: DraftMeta;
}

const view = (d: AgentDraft): DraftView => ({
  agentId: d.agentId,
  spec: d.spec,
  texts: d.texts,
  meta: d.meta,
  state: d.state,
  revision: d.revision,
  baseVersion: d.baseVersion,
  submittedBy: d.submittedBy,
  note: d.note,
  reviewNote: d.reviewNote,
  updatedBy: d.updatedBy,
  updatedAt: d.updatedAt,
});

const conflict = (d: AgentDraft) =>
  new ConflictException({
    code: 'draft_conflict',
    message: 'draft was changed by someone else: reload it',
    draft: view(d),
  });

/**
 * Agent builder (change agent-builder): drafts over the catalog, same validation as CI,
 * diffs with "Became riskier", publishing with second-person review, and rollback.
 */
@Injectable()
export class BuilderService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly agents: AgentsService,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly tools: ToolsService,
    private readonly connections: ConnectionsService,
    private readonly policy: PolicyVersionService,
    private readonly config: ConfigService<AllConfigType>,
    @Inject(BLOB_STORE) private readonly blobs: BlobStore,
    private readonly llm: LlmService,
  ) {}

  private get tenant(): string {
    return this.config.getOrThrow('cortex', { infer: true }).tenant;
  }

  // ---------- creation and draft ----------

  suggestId(title: string): { id: string } {
    return { id: suggestAgentId(title) };
  }

  /** New agent from console: no versions, with a draft; owner is the author unless another is specified. */
  async create(
    input: { title: string; id?: string; owner?: string },
    userId: number,
  ): Promise<{ agent: { id: string }; draft: DraftView }> {
    const title = input.title?.trim();
    if (!title)
      throw new BadRequestException({
        code: 'invalid_request',
        message: 'title is required',
      });
    const id = input.id?.trim() || suggestAgentId(title);
    if (!AGENT_ID.test(id))
      throw new UnprocessableEntityException({
        code: 'invalid_agent_id',
        message: "id: lowercase a-z, 0-9, '.', '_', '-'",
      });
    assertNotReservedAgentId(id);
    const ownerId = input.owner ? parseUserRef(input.owner) : userId;
    return this.ds.transaction(async (m) => {
      const owner = ownerId
        ? await m
            .getRepository(User)
            .findOne({ where: { id: ownerId }, relations: { status: true } })
        : null;
      if (!owner || owner.status?.id !== StatusEnum.active)
        throw new UnprocessableEntityException({
          code: 'invalid_owner',
          message: 'owner must be an active user (user:{id})',
        });
      const models = await this.builderModels();
      const firstModel = models.find((x) => x.isDefault) ?? models[0];
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `agent:${id}`,
      ]);
      if (await m.getRepository(Agent).existsBy({ id }))
        throw new ConflictException({
          code: 'agent_exists',
          message: `agent id ${id} is taken`,
          id,
        });
      await m.getRepository(Agent).insert({
        id,
        title,
        description: '',
        owner: { id: owner.id },
        origin: 'tenant',
        kind: 'custom',
        status: 'active',
        currentVersion: null,
        source: 'builder',
      });
      const lim = await userLimits(m, owner.id);
      const spec = {
        id,
        owner: { tenant: this.tenant, createdBy: userRef(owner.id) },
        model: {
          provider: firstModel.provider,
          id: firstModel.id,
        },
        skills: [],
        tools: [],
        subagents: [],
        capabilities: { canCreateWatch: false, canRunAgents: [] },
        limits: {
          maxSteps: Math.min(50, lim?.maxSteps ?? 50),
          maxTokens: Math.min(1_000_000, lim?.maxTokens ?? 1_000_000),
          timeout: '15m',
        },
      };
      const draft = await m.getRepository(AgentDraft).save(
        m.getRepository(AgentDraft).create({
          agentId: id,
          spec,
          texts: { instructions: '', skills: {} },
          meta: { title, description: '', starters: [], run: [] },
          state: 'draft',
          revision: 1,
          baseVersion: null,
          updatedBy: userRef(userId),
        }),
      );
      await this.audit.record(m, {
        actor: userRef(userId),
        action: 'agent.created_in_builder',
        subjectType: 'agent',
        subjectId: id,
        details: { owner: userRef(owner.id) },
      });
      return { agent: { id }, draft: view(draft) };
    });
  }

  async getDraft(agentId: string): Promise<DraftView | null> {
    const d = await this.ds.getRepository(AgentDraft).findOneBy({ agentId });
    return d ? view(d) : null;
  }

  /** Agent draft: existing one or a new one from the active version (texts fetched from object storage). */
  async openDraft(agentId: string, userId: number): Promise<DraftView> {
    const agent = await this.agentOr404(agentId);
    assertMutableAgent(agent);
    if (agent.source !== 'builder')
      throw new ConflictException({
        code: 'agent_managed_by_ci',
        message: 'agent versions come from CI: adopt it into the builder first',
      });
    const existing = await this.getDraft(agentId);
    if (existing) return existing;
    const seed = await this.fromCurrent(agent);
    return this.ds.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `draft:${agentId}`,
      ]);
      const again = await m.getRepository(AgentDraft).findOneBy({ agentId });
      if (again) return view(again);
      const d = await m.getRepository(AgentDraft).save(
        m.getRepository(AgentDraft).create({
          agentId,
          ...seed,
          state: 'draft',
          revision: 1,
          updatedBy: userRef(userId),
        }),
      );
      return view(d);
    });
  }

  /** Save draft on top of `revision`; otherwise 409 `draft_conflict` with the current draft. */
  async saveDraft(
    agentId: string,
    input: DraftInput,
    userId: number,
  ): Promise<DraftView> {
    const agent = await this.ds.getRepository(Agent).findOneBy({ id: agentId });
    assertMutableAgent(agent);
    if (
      !Number.isInteger(input?.revision) ||
      !input.spec ||
      !input.texts ||
      !input.meta
    )
      throw new BadRequestException({
        code: 'invalid_request',
        message: 'body must be { revision, spec, texts, meta }',
      });
    if (input.spec.id !== undefined && input.spec.id !== agentId)
      throw new ConflictException({
        code: 'agent_id_immutable',
        message: 'agent id cannot be changed',
      });
    const spec = { ...input.spec, id: agentId };
    const r = await this.ds
      .createQueryBuilder()
      .update(AgentDraft)
      .set({
        spec,
        texts: {
          instructions: String(input.texts.instructions ?? ''),
          skills: { ...(input.texts.skills ?? {}) },
        },
        meta: {
          title: String(input.meta.title ?? ''),
          description: String(input.meta.description ?? ''),
          starters: Array.isArray(input.meta.starters)
            ? input.meta.starters.map(String)
            : [],
          run: Array.isArray(input.meta.run) ? input.meta.run.map(String) : [],
        },
        // Editing during review returns the draft to the author: resubmission is required.
        state: 'draft',
        submittedBy: null,
        revision: () => '"revision" + 1',
        updatedBy: userRef(userId),
      })
      .where('"agentId" = :agentId AND "revision" = :rev', {
        agentId,
        rev: input.revision,
      })
      .execute();
    const d = await this.ds.getRepository(AgentDraft).findOneBy({ agentId });
    if (!d)
      throw new NotFoundException({
        code: 'draft_not_found',
        message: 'no draft',
      });
    if (!r.affected) throw conflict(d);
    return view(d);
  }

  // ---------- validation ----------

  /** Candidate spec: draft spec with version number, text references, and installation client. */
  private candidate(
    agentId: string,
    draft: Pick<AgentDraft, 'spec'>,
    version: number,
  ): Record<string, unknown> {
    const refs = agentBlobRefs(this.tenant, agentId, version);
    const s = draft.spec as {
      owner?: { createdBy?: unknown };
      skills?: { name?: unknown; description?: unknown }[];
    };
    return {
      ...draft.spec,
      id: agentId,
      version,
      owner: { tenant: this.tenant, createdBy: s.owner?.createdBy },
      instructions: refs.instructions,
      skills: (Array.isArray(s.skills) ? s.skills : []).map((k) => ({
        name: k?.name,
        description: k?.description,
        ref: typeof k?.name === 'string' ? refs.skill(k.name) : undefined,
      })),
    };
  }

  private async nextVersion(
    agentId: string,
    m: EntityManager = this.ds.manager,
  ): Promise<number> {
    const [{ max }] = (await m.query(
      `SELECT COALESCE(MAX(version), 0) AS max FROM agent_version WHERE "agentId" = $1`,
      [agentId],
    )) as { max: number }[];
    return Number(max) + 1;
  }

  /**
   * Draft validation: same validation as CI (author is the responsible owner from the spec),
   * plus texts, examples, and warnings for mentioned but unconnected tools.
   */
  async check(
    agentId: string,
    draft: Pick<AgentDraft, 'spec' | 'texts' | 'meta'>,
    m: EntityManager = this.ds.manager,
    version?: number,
  ): Promise<{ spec: AgentSpec | null; errors: Issue[]; warnings: Issue[] }> {
    const raw = this.candidate(
      agentId,
      draft,
      version ?? (await this.nextVersion(agentId, m)),
    );
    const owner = parseUserRef(
      String((raw.owner as { createdBy?: unknown }).createdBy ?? ''),
    );
    const { spec, errors } = owner
      ? await this.agents.validate(raw, owner, m)
      : {
          spec: null,
          errors: [
            {
              path: 'owner.createdBy',
              message: 'owner must be an active user (user:{id})',
            },
          ],
        };
    const out: SpecViolation[] = [...errors];
    if (!draft.texts.instructions.trim())
      out.push({ path: 'instructions', message: 'instructions are empty' });
    for (const s of (raw.skills as { name?: unknown }[]) ?? [])
      if (typeof s.name === 'string' && !draft.texts.skills[s.name]?.trim())
        out.push({ path: 'skills', message: `skill ${s.name} has no text` });
    if (!draft.meta.title.trim())
      out.push({ path: 'title', message: 'title is required' });
    if (draft.meta.starters.length > 6)
      out.push({ path: 'starters', message: 'at most 6 starters' });
    const roles = new Set(
      (await m.getRepository(RoleEntity).find({ select: { name: true } })).map(
        (r) => r.name,
      ),
    );
    for (const r of draft.meta.run)
      if (!roles.has(r))
        out.push({ path: 'access.run', message: `unknown role ${r}` });
    // Runnable agents (builder concept 5.5): existing ones and not the agent itself.
    const runs = ((raw.capabilities as { canRunAgents?: unknown })
      ?.canRunAgents ?? []) as unknown[];
    const ids = runs.filter((x): x is string => typeof x === 'string');
    const known = new Set(
      ids.length
        ? (
            await m.getRepository(Agent).find({
              select: { id: true },
              where: ids.map((id) => ({ id })),
            })
          ).map((a) => a.id)
        : [],
    );
    for (const id of ids)
      if (id === agentId)
        out.push({
          path: 'capabilities.canRunAgents',
          message: 'an agent cannot run itself',
        });
      else if (!known.has(id))
        out.push({
          path: 'capabilities.canRunAgents',
          message: `unknown agent ${id}`,
        });

    const warnings: SpecViolation[] = [];
    const tools = spec ? specTools(spec).map((t) => shortToolName(t.key)) : [];
    for (const name of mentions(draft.texts.instructions))
      if (!tools.includes(name))
        warnings.push({
          path: 'instructions',
          message: `/${name} is mentioned but not connected`,
        });
    const tag = (v: SpecViolation): Issue => ({
      ...v,
      section: sectionOf(v.path),
    });
    return { spec, errors: out.map(tag), warnings: warnings.map(tag) };
  }

  async validateDraft(agentId: string, userId: number, canPublish: boolean) {
    const d = await this.draftOr404(agentId);
    const r = await this.check(agentId, d);
    const job = r.spec?.capabilities.canCreateWatch;
    const decision =
      job && canPublish && r.spec && !r.errors.length
        ? await this.publicationDecision(
            await this.agentOr404(agentId),
            d,
            r.spec,
            userId,
            this.ds.manager,
          )
        : null;
    return {
      ...(job
        ? {
            requiresReview: decision?.requiresReview ?? true,
            revision: d.revision,
          }
        : {}),
      valid: r.errors.length === 0,
      errors: r.errors,
      warnings: r.warnings,
    };
  }

  // ---------- selectable tools ----------

  /**
   * Tools the author can select: built-in registry tools and tools from open connections
   * for which the author has `connection:use`. Risk class comes from the registry; without a class, shown but not selectable.
   */
  async catalog(userId: number) {
    const granted = await this.authz.permissionsOfUser(userId);
    const builtin = (await this.tools.list())
      .filter((t) => !t.systemOnly)
      .map((t) => {
        const key = `${t.name}@${t.version}`;
        const locked = t.autoAttach === 'client-facing';
        return {
          key: `registry:${key}`,
          name: t.name,
          description: t.description,
          riskClass: t.riskClass,
          autoAttach: t.autoAttach,
          managedByPlatform: t.managedByPlatform,
          ...(locked ? { locked: true } : {}),
        };
      });
    const conns = await this.ds
      .getRepository(Connection)
      .find({ where: { status: 'open' }, order: { id: 'ASC' } });
    const ctools = await this.ds.getRepository(ConnectionTool).find({
      relations: { connection: true },
      where: { missing: false },
      order: { name: 'ASC' },
    });
    const groups = conns
      .map((c) => ({
        ref: `mcp:${c.id}`,
        title: c.title || c.id,
        subtitle: c.url ? new URL(c.url).host : undefined,
        tools: ctools
          .filter(
            (t) =>
              t.connection.id === c.id &&
              hasGrant(granted, connectionUsePermission(c.id, t.name)),
          )
          .map((t) => ({
            key: connectionToolKey(c.id, t.name),
            name: t.name,
            description: t.description,
            riskClass: t.riskClass,
          })),
      }))
      .filter((g) => g.tools.length > 0);
    const roles = await this.ds
      .getRepository(RoleEntity)
      .find({ order: { name: 'ASC' } });
    const agents = await this.ds.getRepository(Agent).find({
      where: { status: 'active' },
      order: { id: 'ASC' },
    });
    return {
      groups: [
        { ref: 'registry', title: 'Встроенные', tools: builtin },
        ...groups,
      ],
      agents: agents
        .filter((a) => a.currentVersion !== null && a.kind !== 'system')
        .map((a) => ({
          id: a.id,
          title: a.title,
          description: a.description,
        })),
      models: await this.builderModels(),
      roles: roles.map((r) => ({ id: r.name, label: r.description || r.name })),
    };
  }

  // ---------- diff ----------

  /** Current risk classes of the spec's tools. */
  private async classes(
    spec: AgentSpec | null,
    m: EntityManager = this.ds.manager,
  ) {
    const keys = spec ? specTools(spec) : [];
    const reg = await this.tools.check(
      keys.filter((k) => k.source === 'registry').map((k) => k.key),
      m,
    );
    const mcp = await this.connections.check(
      keys.filter((k) => k.source === 'mcp').map((k) => k.key),
      m,
    );
    const map = new Map<string, RiskClass | null>();
    for (const c of reg)
      map.set(c.ref, c.status === 'ok' ? (c.riskClass ?? null) : null);
    for (const c of mcp)
      map.set(c.ref, c.status === 'ok' ? (c.riskClass ?? null) : null);
    return (key: string) => map.get(key) ?? null;
  }

  /** Active version: spec, texts, and run roles. */
  private async current(agent: Agent, m: EntityManager = this.ds.manager) {
    if (agent.currentVersion === null) return null;
    const v = await m
      .getRepository(AgentVersion)
      .findOneBy({ agent: { id: agent.id }, version: agent.currentVersion });
    if (!v) return null;
    const parsed = parseAgentSpec(JSON.parse(v.spec));
    if (!parsed.ok) return null;
    return {
      version: v.version,
      spec: parsed.spec,
      run: await this.runRoles(agent.id, m),
    };
  }

  private async currentTexts(spec: AgentSpec): Promise<DraftTexts> {
    const read = async (ref: string) => {
      try {
        return (await this.blobs.getText(ref)) ?? '';
      } catch (e) {
        if (e instanceof BlobStoreDisabledError) return '';
        throw e;
      }
    };
    const skills: Record<string, string> = {};
    for (const s of spec.skills) skills[s.name] = await read(s.ref);
    return { instructions: await read(spec.instructions), skills };
  }

  /** Roles that have permission to run this specific agent. */
  private async runRoles(
    agentId: string,
    m: EntityManager = this.ds.manager,
  ): Promise<string[]> {
    const rows: { name: string }[] = await m.query(
      `SELECT DISTINCT r.name FROM authz_grant g JOIN role r ON r.id = g."roleId"
        WHERE g.permission = $1 ORDER BY r.name`,
      [agentRunPermission(agentId)],
    );
    return rows.map((r) => r.name);
  }

  /** Active `autoAttach = 'client-facing'` keys skipped in `riskDelta`. */
  private async autoAttachKeys(
    m: EntityManager = this.ds.manager,
  ): Promise<ReadonlySet<string>> {
    const active = await this.tools.listAutoAttach('client-facing', m);
    return new Set([
      ...PLATFORM_CLIENT_FACING_TOOL_KEY_SET,
      ...active.map((t) => t.ref),
    ]);
  }

  /** Differences between draft and active version: "Became riskier" and both sides in full (console compares fields and texts). */
  async draftDiff(agentId: string) {
    const agent = await this.agentOr404(agentId);
    const d = await this.draftOr404(agentId);
    const cur = await this.current(agent);
    const checked = await this.check(agentId, d);
    const next = checked.spec;
    const classOf = await this.classes(next);
    const lockedTools = await this.autoAttachKeys();
    const risks = next
      ? riskDelta(
          cur ? { spec: cur.spec, run: cur.run } : null,
          { spec: next, run: d.meta.run },
          classOf,
          lockedTools,
        )
      : [];
    return {
      baseVersion: cur?.version ?? null,
      risks,
      raisesRisk: raisesRisk(risks),
      current: cur
        ? {
            spec: cur.spec,
            texts: await this.currentTexts(cur.spec),
            run: cur.run,
          }
        : null,
      draft: { spec: next ?? d.spec, texts: d.texts, run: d.meta.run },
    };
  }

  /** Differences between version `version` and the active version. */
  async versionDiff(agentId: string, version: number) {
    const agent = await this.agentOr404(agentId);
    const v = await this.ds
      .getRepository(AgentVersion)
      .findOneBy({ agent: { id: agentId }, version });
    if (!v)
      throw new NotFoundException({
        code: 'version_not_found',
        message: 'version not found',
      });
    const parsed = parseAgentSpec(JSON.parse(v.spec));
    if (!parsed.ok)
      throw new UnprocessableEntityException({
        code: 'invalid_spec',
        message: 'stored spec does not parse',
      });
    const cur = await this.current(agent);
    const run = await this.runRoles(agentId);
    const risks = riskDelta(
      cur ? { spec: cur.spec, run: cur.run } : null,
      { spec: parsed.spec, run },
      await this.classes(parsed.spec),
      await this.autoAttachKeys(),
    );
    return {
      baseVersion: cur?.version ?? null,
      risks,
      raisesRisk: raisesRisk(risks),
      current: cur
        ? { spec: cur.spec, texts: await this.currentTexts(cur.spec) }
        : null,
      version: {
        version,
        spec: parsed.spec,
        texts: await this.currentTexts(parsed.spec),
      },
    };
  }

  /** Draft spec as text — exactly as runtime will receive it after publishing as the next version. */
  async draftSpecText(agentId: string): Promise<string> {
    const d = await this.draftOr404(agentId);
    const version = await this.nextVersion(agentId);
    const { spec } = await this.check(agentId, d, this.ds.manager, version);
    return JSON.stringify(
      spec ? { ...spec, version } : this.candidate(agentId, d, version),
    );
  }

  // ---------- publish, review, rollback ----------

  /** Preview and commit share one rule. Never trust a preview at publish time. */
  private async publicationDecision(
    agent: Agent,
    d: AgentDraft,
    spec: AgentSpec,
    userId: number,
    m: EntityManager,
  ) {
    const cur = await this.current(agent, m);
    const next = { spec, run: d.meta.run };
    const classOf = await this.classes(spec, m);
    const risks = riskDelta(
      cur ? { spec: cur.spec, run: cur.run } : null,
      next,
      classOf,
      await this.autoAttachKeys(m),
    );
    const me = userRef(userId);
    // A draft in review remains with its reviewer until the author revises it.
    if (d.state === 'review') return { risks, requiresReview: true };
    if (!spec.capabilities.canCreateWatch)
      return { risks, requiresReview: raisesRisk(risks) };
    const ownJob =
      agent.origin === 'tenant' &&
      agent.kind === 'custom' &&
      d.updatedBy === me &&
      spec.owner.createdBy === me &&
      (await m
        .getRepository(Agent)
        .existsBy({ id: agent.id, owner: { id: userId } }));
    const withinGrants =
      ownJob &&
      jobWithinGrants(
        next,
        cur?.run ?? (await this.runRoles(agent.id, m)),
        risks,
        await this.authz.permissionsOfUser(userId, m),
        classOf,
      );
    return { risks, requiresReview: !withinGrants };
  }

  async publish(
    agentId: string,
    input: { note?: string; revision?: number },
    userId: number,
    mode: 'publish' | 'submitJob' = 'publish',
  ): Promise<
    | { state: 'published'; version: number; reviewedBy: string | null }
    | { state: 'review'; risks: RiskChange[] }
  > {
    const me = userRef(userId);
    return this.ds.transaction(async (m) => {
      const agent = await m
        .getRepository(Agent)
        .createQueryBuilder('a')
        .setLock('pessimistic_write')
        .where('a.id = :agentId', { agentId })
        .getOne();
      if (!agent)
        throw new NotFoundException({
          code: 'not_found',
          message: 'agent not found',
        });
      assertMutableAgent(agent);
      const d = await m
        .getRepository(AgentDraft)
        .findOne({ where: { agentId }, lock: { mode: 'pessimistic_write' } });
      if (!d)
        throw new NotFoundException({
          code: 'draft_not_found',
          message: 'no draft',
        });
      if (input.revision !== undefined && input.revision !== d.revision)
        throw conflict(d);
      const note =
        input.note?.trim() ||
        (d.state === 'review' ? d.note?.trim() : '') ||
        '';
      if (!note)
        throw new BadRequestException({
          code: 'note_required',
          message: 'a change note is required',
        });

      const version = await this.nextVersion(agentId, m);
      const { spec, errors } = await this.check(agentId, d, m, version);
      if (!spec || errors.length)
        throw new UnprocessableEntityException({
          code: 'invalid_draft',
          message: 'draft has errors',
          errors,
        });

      const submitOnly = mode === 'submitJob';
      if (
        submitOnly &&
        (!spec.capabilities.canCreateWatch ||
          d.updatedBy !== me ||
          d.state !== 'draft')
      )
        throw new ForbiddenException({
          code: 'job_draft_required',
          message: 'only the author may submit a Job draft',
        });
      const { risks, requiresReview } = await this.publicationDecision(
        agent,
        d,
        spec,
        userId,
        m,
      );
      const authors = new Set([d.updatedBy, d.submittedBy].filter(Boolean));
      const reviewer = d.state === 'review' && !authors.has(me) ? me : null;
      if (submitOnly || (requiresReview && !reviewer)) {
        await m
          .getRepository(AgentDraft)
          .update(
            { agentId },
            { state: 'review', submittedBy: me, note, reviewNote: null },
          );
        await this.audit.record(m, {
          actor: me,
          action: 'agent.draft_submitted',
          subjectType: 'agent',
          subjectId: agentId,
          details: {
            risks: risks.filter((r) => r.raises).map((r) => r.code),
            revision: d.revision,
          },
        });
        return { state: 'review' as const, risks };
      }

      const refs = agentBlobRefs(this.tenant, agentId, version);
      try {
        await this.blobs.putText(refs.instructions, d.texts.instructions);
        for (const s of spec.skills)
          await this.blobs.putText(s.ref, d.texts.skills[s.name] ?? '');
      } catch (e) {
        if (e instanceof BlobStoreDisabledError)
          throw new ServiceUnavailableException({
            code: 'storage_disabled',
            message: e.message,
          });
        throw new ServiceUnavailableException({
          code: 'storage_failed',
          message: 'object storage write failed',
        });
      }

      await m.getRepository(AgentVersion).insert({
        agent: { id: agentId },
        version,
        spec: JSON.stringify({ ...spec, version }),
        uploadedBy: me,
      });
      await m.getRepository(Agent).update(
        { id: agentId },
        {
          currentVersion: version,
          source: 'builder',
          title: d.meta.title.trim() || agentId,
          description: d.meta.description,
          starters: d.meta.starters.slice(0, 6),
        },
      );
      // Never re-create a grant revoked while the version was being stored.
      const ownJob = spec.capabilities.canCreateWatch && !requiresReview;
      const grantsChanged =
        !ownJob && (await this.syncRunRoles(agentId, d.meta.run, m));
      if (grantsChanged) await this.policy.bump(m);
      await m.getRepository(AgentDraft).delete({ agentId });
      await this.audit.record(m, {
        actor: me,
        action: 'agent.published_from_builder',
        subjectType: 'agent',
        subjectId: agentId,
        details: {
          from: agent.currentVersion,
          to: version,
          note,
          author: d.submittedBy ?? d.updatedBy,
          reviewer,
          ...(ownJob ? { jobWithinGrants: true } : {}),
          risks: risks.filter((r) => r.raises).map((r) => r.code),
          instructionsBytes: Buffer.byteLength(d.texts.instructions),
        },
      });
      return { state: 'published' as const, version, reviewedBy: reviewer };
    });
  }

  /** Reviewer rejects an "in review" draft with a reason: the draft is returned to the author. */
  async reject(
    agentId: string,
    reason: string,
    userId: number,
  ): Promise<DraftView> {
    const me = userRef(userId);
    const target = await this.ds
      .getRepository(Agent)
      .findOneBy({ id: agentId });
    assertMutableAgent(target);
    if (!reason?.trim())
      throw new BadRequestException({
        code: 'reason_required',
        message: 'a reason is required',
      });
    return this.ds.transaction(async (m) => {
      const d = await m.getRepository(AgentDraft).findOneBy({ agentId });
      if (!d)
        throw new NotFoundException({
          code: 'draft_not_found',
          message: 'no draft',
        });
      if (d.state !== 'review')
        throw new ConflictException({
          code: 'not_in_review',
          message: 'draft is not in review',
        });
      if (d.submittedBy === me || d.updatedBy === me)
        throw new ForbiddenException({
          code: 'own_draft',
          message: 'the author cannot review own draft',
        });
      await m.getRepository(AgentDraft).update(
        { agentId },
        {
          state: 'draft',
          reviewNote: reason.trim(),
          revision: () => '"revision" + 1',
        },
      );
      await this.audit.record(m, {
        actor: me,
        action: 'agent.draft_rejected',
        subjectType: 'agent',
        subjectId: agentId,
        details: { author: d.submittedBy, reason: reason.trim() },
      });
      return view(
        (await m
          .getRepository(AgentDraft)
          .findOneBy({ agentId })) as AgentDraft,
      );
    });
  }

  /** Rollback: the previous version becomes active. Versions remain unchanged; in-flight runs stay on theirs. */
  async rollback(
    agentId: string,
    version: number,
    reason: string,
    userId: number,
  ) {
    const target = await this.ds
      .getRepository(Agent)
      .findOneBy({ id: agentId });
    assertMutableAgent(target);
    if (!reason?.trim())
      throw new BadRequestException({
        code: 'reason_required',
        message: 'a reason is required',
      });
    return this.ds.transaction(async (m) => {
      const agent = await m.getRepository(Agent).findOneBy({ id: agentId });
      if (!agent)
        throw new NotFoundException({
          code: 'not_found',
          message: 'agent not found',
        });
      assertMutableAgent(agent);
      if (
        !(await m
          .getRepository(AgentVersion)
          .existsBy({ agent: { id: agentId }, version }))
      )
        throw new NotFoundException({
          code: 'version_not_found',
          message: 'version not found',
        });
      await m
        .getRepository(Agent)
        .update({ id: agentId }, { currentVersion: version });
      await this.audit.record(m, {
        actor: userRef(userId),
        action: 'agent.rolled_back',
        subjectType: 'agent',
        subjectId: agentId,
        details: {
          from: agent.currentVersion,
          to: version,
          reason: reason.trim(),
        },
      });
      return { id: agentId, currentVersion: version };
    });
  }

  /** "Move to builder": a CI agent starts being edited in console, with the draft initialized from the active version. */
  async adopt(agentId: string, userId: number): Promise<DraftView> {
    const agent = await this.agentOr404(agentId);
    assertMutableAgent(agent);
    if (agent.source === 'builder') return this.openDraft(agentId, userId);
    const seed = await this.fromCurrent(agent);
    return this.ds.transaction(async (m) => {
      await m
        .getRepository(Agent)
        .update({ id: agentId }, { source: 'builder' });
      const d = await m.getRepository(AgentDraft).save(
        m.getRepository(AgentDraft).create({
          agentId,
          ...seed,
          state: 'draft',
          revision: 1,
          updatedBy: userRef(userId),
        }),
      );
      await this.audit.record(m, {
        actor: userRef(userId),
        action: 'agent.adopted_into_builder',
        subjectType: 'agent',
        subjectId: agentId,
        details: { baseVersion: agent.currentVersion },
      });
      return view(d);
    });
  }

  /**
   * Models for the builder: from open LLM connections in system settings. While no `deepseek` connection
   * is configured in settings, its models are still offered: runtime serves them via fallback DeepSeek from worker env.
   */
  private async builderModels() {
    const fromSettings = await this.llm.models();
    const hasDeepseek = fromSettings.some((m) => m.provider === 'deepseek');
    const fallback = hasDeepseek
      ? []
      : BUILDER_MODELS.map((x) => ({ ...x, isDefault: false }));
    return [...fromSettings, ...fallback];
  }

  /** Agent summary for the builder screen: version source, active version, version list. */
  async summary(agentId: string) {
    const a = await this.ds
      .getRepository(Agent)
      .findOne({ where: { id: agentId }, relations: { owner: true } });
    if (!a)
      throw new NotFoundException({
        code: 'not_found',
        message: 'agent not found',
      });
    const versions = await this.ds.getRepository(AgentVersion).find({
      where: { agent: { id: agentId } },
      select: { version: true, uploadedBy: true, createdAt: true },
      order: { version: 'DESC' },
    });
    return {
      id: a.id,
      title: a.title,
      description: a.description,
      owner: a.owner ? userRef(a.owner.id) : 'platform',
      origin: a.origin,
      kind: a.kind,
      status: a.status,
      source: a.source,
      currentVersion: a.currentVersion,
      starters: a.starters,
      versions: versions.map((v) => ({
        version: v.version,
        uploadedBy: v.uploadedBy,
        createdAt: v.createdAt,
      })),
    };
  }

  /** Read-only content (spec, instructions, skills texts) of a stored version for console/platform viewing. */
  async versionContent(agentId: string, version: number) {
    const a = await this.agentOr404(agentId);
    const v = await this.ds
      .getRepository(AgentVersion)
      .findOneBy({ agent: { id: agentId }, version });
    if (!v)
      throw new NotFoundException({
        code: 'version_not_found',
        message: 'version not found',
      });
    const parsed = parseAgentSpec(JSON.parse(v.spec));
    if (!parsed.ok)
      throw new UnprocessableEntityException({
        code: 'invalid_spec',
        message: 'stored spec does not parse',
      });
    const texts = await this.currentTexts(parsed.spec);
    // Fallback to the bundled platform markdown when BlobStore is disabled or objects are absent.
    if (a.id === PAGE_BUILDER_AGENT_ID && a.kind === 'system') {
      const bundle = loadPageBuilderBundle();
      if (!texts.instructions) texts.instructions = bundle.instructions;
      for (const s of bundle.skills) {
        if (!texts.skills[s.name]) texts.skills[s.name] = s.text;
      }
    }
    return {
      agentId: a.id,
      version: v.version,
      uploadedBy: v.uploadedBy,
      createdAt: v.createdAt,
      spec: parsed.spec,
      texts,
    };
  }

  // ---------- internal helpers ----------

  /** Content of a new draft from the active version (or empty if no versions exist). */
  private async fromCurrent(agent: Agent) {
    const cur = await this.current(agent);
    if (!cur)
      throw new ConflictException({
        code: 'no_current_version',
        message: 'agent has no published version',
      });
    const { version: _v, instructions: _i, ...spec } = cur.spec;
    void _v;
    void _i;
    return {
      spec: {
        ...spec,
        skills: cur.spec.skills.map((s) => ({
          name: s.name,
          description: s.description,
        })),
      } as Record<string, unknown>,
      texts: await this.currentTexts(cur.spec),
      meta: {
        title: agent.title,
        description: agent.description,
        starters: agent.starters ?? [],
        run: cur.run,
      },
      baseVersion: cur.version,
    };
  }

  /** Sets `agent:run:{id}` permission to exactly `roles`. Returns whether the set changed. */
  private async syncRunRoles(
    agentId: string,
    roles: readonly string[],
    m: EntityManager,
  ): Promise<boolean> {
    const perm = agentRunPermission(agentId);
    const all = await m
      .getRepository(RoleEntity)
      .find({ select: { id: true, name: true } });
    const want = new Set(
      all.filter((r) => roles.includes(r.name)).map((r) => r.id),
    );
    const rows: { roleId: number }[] = await m.query(
      `SELECT "roleId" FROM authz_grant WHERE permission = $1`,
      [perm],
    );
    const have = new Set(rows.map((r) => r.roleId));
    const add = [...want].filter((id) => !have.has(id));
    const del = [...have].filter((id) => !want.has(id));
    for (const id of add)
      await m.query(
        `INSERT INTO authz_grant ("roleId", permission) VALUES ($1, $2)`,
        [id, perm],
      );
    if (del.length)
      await m.query(
        `DELETE FROM authz_grant WHERE permission = $1 AND "roleId" = ANY($2)`,
        [perm, del],
      );
    return add.length + del.length > 0;
  }

  private async agentOr404(agentId: string): Promise<Agent> {
    const a = await this.ds.getRepository(Agent).findOneBy({ id: agentId });
    if (!a)
      throw new NotFoundException({
        code: 'not_found',
        message: 'agent not found',
      });
    return a;
  }

  private async draftOr404(agentId: string): Promise<AgentDraft> {
    const d = await this.ds.getRepository(AgentDraft).findOneBy({ agentId });
    if (!d)
      throw new NotFoundException({
        code: 'draft_not_found',
        message: 'no draft',
      });
    return d;
  }
}
