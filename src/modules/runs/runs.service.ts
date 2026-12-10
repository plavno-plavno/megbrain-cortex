import { Injectable } from '@nestjs/common';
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
} from '@megabrain/contracts';
import {
  CAPABILITY_TOKEN_AUDIENCE,
  toolsHash,
  type AuthorizeRunRequest,
  type CapabilityTokenClaims,
  type GrantedTool,
  type PermissionsResponse,
  type TokenResponse,
} from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { AuthzService } from '@modules/authz/authz.service';
import { grantedApproval } from '@modules/authz/approval';
import { agentRunPermission, hasGrant } from '@modules/authz/permission';
import { userLimits } from '@modules/authz/role-limits';
import { Agent, AgentVersion } from '@modules/agents/agent.entity';
import { ConnectionsService } from '@modules/connections/connections.service';
import { KeysService } from '@modules/keys/keys.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { ToolsService } from '@modules/tools/tools.service';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { SpaceAgent } from '@modules/spaces/entities/space-agent.entity';
import { SpaceConnection } from '@modules/spaces/entities/space-connection.entity';
import { SpaceMember } from '@modules/spaces/entities/space-member.entity';
import { Space } from '@modules/spaces/entities/space.entity';
import { User } from '@usersModule/entities/user.entity';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import { RunGrant, RunPermissionSet, TenantPolicy } from './run.entity';

/** Сколько после истечения токен ещё принимается для продления (runtime мог не успеть). */
const RENEW_GRACE_SEC = 3600;

export interface ComputedGrant {
  tools: GrantedTool[];
  limits: CapabilityTokenClaims['limits'];
  /** Инструменты спеки, не вошедшие в права (для отказа при переходе на новую версию). */
  dropped: string[];
}

/** Запрещён ли инструмент политикой клиента: точный ключ или `mcp:{подключение}/*`. */
export function deniedByPolicy(
  key: string,
  denied: readonly string[],
): boolean {
  if (denied.includes(key)) return true;
  const m = /^(mcp:[^/]+)\//.exec(key);
  return !!m && denied.includes(`${m[1]}/*`);
}

/** Права запуска и токен полномочий (run-authorization). */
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
  ) {}

  async tenantPolicy(
    m: EntityManager = this.ds.manager,
  ): Promise<TenantPolicy> {
    const repo = m.getRepository(TenantPolicy);
    return (
      (await repo.findOneBy({ id: 1 })) ??
      repo.create({
        id: 1,
        deniedTools: [],
        maxSteps: null,
        maxTokens: null,
        maxRunSeconds: null,
      })
    );
  }

  /**
   * Расчёт прав (задача 7.1): пересечение прав пользователя, потолка агента (спека версии) и политики
   * клиента; для дочернего запуска — ещё и прав запуска-инициатора. Лимиты — наименьшие.
   */
  async compute(
    m: EntityManager,
    input: {
      userId: number;
      agentId: string;
      version: number;
      parentTools?: GrantedTool[];
      spaceId?: string;
    },
  ): Promise<ComputedGrant> {
    const row = await m
      .getRepository(AgentVersion)
      .findOneBy({ agent: { id: input.agentId }, version: input.version });
    if (!row)
      throw new InternalError(404, 'version_not_found', 'version not found');
    const parsed = parseAgentSpec(JSON.parse(row.spec));
    if (!parsed.ok)
      throw new Error(
        `stored spec ${input.agentId}@${input.version} is invalid`,
      );
    const spec = parsed.spec;
    const wanted = specTools(spec);
    const granted = await this.authz.permissionsOfUser(input.userId, m);
    const policy = await this.tenantPolicy(m);

    const available = new Map<string, GrantedTool['risk']>();
    for (const t of await this.tools.availableWithQueueTo(
      granted,
      wanted.filter((w) => w.source === 'registry').map((w) => w.key),
      m,
    )) {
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

    const tools: GrantedTool[] = [];
    const dropped: string[] = [];
    for (const w of wanted) {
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
      // Дочерний запуск не мягче инициатора: сочетание — общей таблицей contracts.
      const approval = p ? combineApproval(own, p.approval) : own;
      tools.push({ key: w.key, approval, risk });
    }
    tools.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    const role = await userLimits(m, input.userId);
    const min = (...xs: (number | null | undefined)[]) =>
      Math.min(...xs.filter((x): x is number => typeof x === 'number'));
    const specTimeoutSec = Math.ceil(durationToMs(spec.limits.timeout) / 1000);
    const timeoutSec = min(
      specTimeoutSec,
      role?.maxRunSeconds,
      policy.maxRunSeconds,
    );
    return {
      tools,
      dropped,
      limits: {
        maxSteps: min(spec.limits.maxSteps, role?.maxSteps, policy.maxSteps),
        maxTokens: min(
          spec.limits.maxTokens,
          role?.maxTokens,
          policy.maxTokens,
        ),
        timeout:
          timeoutSec === specTimeoutSec
            ? spec.limits.timeout
            : `${timeoutSec}s`,
      },
    };
  }

  /** Проверки «пользователь вправе запускать агента сейчас» (задачи 7.3, 7.5). */
  private async admit(
    m: EntityManager,
    userId: number,
    agentId: string,
  ): Promise<Agent> {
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
    if (
      !hasGrant(
        await this.authz.permissionsOfUser(userId, m),
        agentRunPermission(agentId),
      )
    )
      throw new InternalError(403, 'forbidden', 'no agent:run permission');
    return agent;
  }

  private async published(m: EntityManager, agent: Agent, version: number) {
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
  }

  /** Проверка членства, активности Space и присутствия агента в ростер Space. */
  private async admitSpace(
    m: EntityManager,
    userId: number,
    agentId: string,
    spaceId: string,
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
    if (agentId !== HARNESS_AGENT_ID) {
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

  /** Выдать токен и запомнить выданный набор (задачи 7.4, 7.6, 7.7). */
  private async issue(
    m: EntityManager,
    run: RunGrant,
    grant: ComputedGrant,
    spaceRole?: 'owner' | 'editor',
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
      limits: grant.limits,
      pv: await this.policy.current(m),
      ...(run.spaceId && spaceRole
        ? { space_id: `shared:${run.spaceId}`, space_role: spaceRole }
        : {}),
    } as CapabilityTokenClaims;
    return {
      token: await this.keys.sign('capability', claims),
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  /** Старт запуска (задача 7.3). */
  async authorize(
    req: AuthorizeRunRequest & { spaceId?: string; threadId?: string },
  ): Promise<TokenResponse> {
    const userId = parseUserRef(req.userId);
    if (!userId) throw new InternalError(404, 'not_found', 'user not found');
    return this.ds.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `run:${req.runId}`,
      ]);
      const agent = await this.admit(m, userId, req.agentId);
      await this.published(m, agent, req.version);
      const spaceRole = req.spaceId
        ? await this.admitSpace(m, userId, req.agentId, req.spaceId)
        : undefined;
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
      let parentTools: GrantedTool[] | undefined;
      if (req.parentRunId) {
        const parent = await runs.findOneBy({ runId: req.parentRunId });
        if (!parent || parent.userId !== userId)
          throw new InternalError(404, 'not_found', 'parent run not found');
        parentTools = (await this.latestSet(m, parent.runId))?.tools ?? [];
      }
      const grant = await this.compute(m, {
        userId,
        agentId: req.agentId,
        version: req.version,
        parentTools,
        spaceId: req.spaceId,
      });
      const run = await runs.save({
        runId: req.runId,
        userId,
        agentId: req.agentId,
        version: req.version,
        parentRunId: req.parentRunId ?? null,
        spaceId: req.spaceId ?? null,
        threadId: req.threadId ?? null,
      });
      return this.issue(m, run, grant, spaceRole);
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

  /** Продление с пересчётом прав на версии токена (задача 7.5). */
  async renew(runId: string, token: string): Promise<TokenResponse> {
    const claims = await this.claimsOf(runId, token);
    return this.ds.transaction(async (m) => {
      const run = await m.getRepository(RunGrant).findOneBy({ runId });
      if (!run) throw new InternalError(404, 'not_found', 'run not found');
      await this.admit(m, run.userId, run.agentId);
      const spaceRole = run.spaceId
        ? await this.admitSpace(m, run.userId, run.agentId, run.spaceId)
        : undefined;
      const grant = await this.compute(m, {
        userId: run.userId,
        agentId: run.agentId,
        version: claims.agent.version,
        parentTools: await this.parentToolsOf(m, run),
        spaceId: run.spaceId ?? undefined,
      });
      run.version = claims.agent.version;
      await m.getRepository(RunGrant).save(run);
      return this.issue(m, run, grant, spaceRole);
    });
  }

  /** Полномочия для новой опубликованной версии идущего запуска (задача 7.6b). */
  async upgrade(
    runId: string,
    token: string,
    version: number,
  ): Promise<TokenResponse> {
    const claims = await this.claimsOf(runId, token);
    return this.ds.transaction(async (m) => {
      const run = await m.getRepository(RunGrant).findOneBy({ runId });
      if (!run) throw new InternalError(404, 'not_found', 'run not found');
      const agent = await this.admit(m, run.userId, run.agentId);
      // Другая версия: более новая опубликованная или действующая, включённая откатом (change run-version-rollback).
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
      await this.published(m, agent, version);
      const spaceRole = run.spaceId
        ? await this.admitSpace(m, run.userId, run.agentId, run.spaceId)
        : undefined;
      const grant = await this.compute(m, {
        userId: run.userId,
        agentId: run.agentId,
        version,
        parentTools: await this.parentToolsOf(m, run),
        spaceId: run.spaceId ?? undefined,
      });
      if (grant.dropped.length)
        throw new InternalError(
          403,
          'forbidden',
          `version ${version} needs tools unavailable to the user: ${grant.dropped.join(', ')}`,
        );
      run.version = version;
      await m.getRepository(RunGrant).save(run);
      return this.issue(m, run, grant, spaceRole);
    });
  }

  private latestSet(m: EntityManager, runId: string) {
    return m
      .getRepository(RunPermissionSet)
      .findOne({ where: { runId }, order: { id: 'DESC' } });
  }

  /** Полный набор по хэшу из токена (задача 7.6): тот же набор или «устарел», но не другой. */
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
