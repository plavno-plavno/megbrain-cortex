import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import {
  RiskClass,
  type ToolRegistration,
  type ToolRegistrationResult,
} from '@megabrain/contracts/cortex';
import { AuditService } from '@modules/audit/audit.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { hasGrant } from '@modules/authz/permission';
import { InternalError } from '@modules/technical-accounts/internal-error';
import {
  BuiltinTool,
  toolKey,
  type ToolAutoAttach,
} from './builtin-tool.entity';

/** Built-in tool permission: `tool:use:{name}` applies to all versions of the tool (tool-registry, task 4.3). */
export const toolUsePermission = (name: string) => `tool:use:${name}`;

/** Result of checking spec references against the registry: for spec validation (agent-catalog, task 6.3). */
export interface ToolRefCheck {
  ref: string;
  status: 'ok' | 'unknown' | 'no_risk_class';
  riskClass?: RiskClass;
  queue?: BuiltinTool['queue'];
  systemOnly?: boolean;
  autoAttach?: ToolAutoAttach;
  managedByPlatform?: boolean;
}

/** Active auto-attached built-in tool entry returned by `ToolsService.listAutoAttach`. */
export interface AutoAttachTool {
  ref: string;
  riskClass: RiskClass;
  queue: BuiltinTool['queue'];
  managedByPlatform: boolean;
}

/** Built-in tool registry (tool-registry). */
@Injectable()
export class ToolsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly audit: AuditService,
    private readonly policy: PolicyVersionService,
  ) {}

  /**
   * Registration by worker release: new pairs are added, matching ones are skipped, a pair with a different
   * queue class is a conflict and nothing changes (the entire registration runs in a single transaction).
   */
  async register(
    r: ToolRegistration,
    actor: string,
  ): Promise<ToolRegistrationResult> {
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(BuiltinTool);
      let registered = 0;
      let unchanged = 0;
      for (const t of r.tools) {
        await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `builtin_tool:${t.name}@${t.version}`,
        ]);
        const prev = await repo.findOneBy({ name: t.name, version: t.version });
        if (prev) {
          if (prev.queue !== t.queue)
            throw new InternalError(
              409,
              'tool_conflict',
              `${toolKey(prev)} is registered with queue ${prev.queue}`,
            );
          unchanged += 1;
          continue;
        }
        await repo.insert({
          name: t.name,
          version: t.version,
          queue: t.queue,
          description: t.description ?? '',
          riskClass: null,
          systemOnly: Boolean(t.systemOnly),
          autoAttach: 'none',
          managedByPlatform: false,
          inputSchema: null,
          outputSchema: null,
          release: r.release,
        });
        registered += 1;
      }
      if (registered > 0)
        await this.audit.record(m, {
          actor,
          action: 'tools.registered',
          subjectType: 'release',
          subjectId: r.release,
          details: {
            tools: r.tools.map((t) => `${t.name}@${t.version}`),
            registered,
          },
        });
      return { registered, unchanged };
    });
  }

  list(): Promise<BuiltinTool[]> {
    return this.ds
      .getRepository(BuiltinTool)
      .find({ order: { name: 'ASC', version: 'ASC' } });
  }

  /** Active non-system built-in tools configured for automatic inclusion (`autoAttach = 'client-facing'`). */
  async listAutoAttach(
    mode: Exclude<ToolAutoAttach, 'none'> = 'client-facing',
    m: EntityManager = this.ds.manager,
  ): Promise<AutoAttachTool[]> {
    const rows = await m.getRepository(BuiltinTool).find({
      where: { autoAttach: mode, systemOnly: false },
      order: { name: 'ASC', version: 'ASC' },
    });
    return rows
      .filter(
        (t): t is BuiltinTool & { riskClass: RiskClass } =>
          t.autoAttach === mode && !t.systemOnly && t.riskClass !== null,
      )
      .sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : a.version - b.version,
      )
      .map((t) => ({
        ref: toolKey(t),
        riskClass: t.riskClass,
        queue: t.queue,
        managedByPlatform: t.managedByPlatform,
      }));
  }

  /** Risk class is assigned by an administrator; policy version increments and run permissions are recomputed. */
  async setRiskClass(
    name: string,
    version: number,
    raw: unknown,
    actor: string,
  ): Promise<BuiltinTool | null> {
    const riskClass = RiskClass.parse(raw);
    return this.ds.transaction(async (m: EntityManager) => {
      const repo = m.getRepository(BuiltinTool);
      const t = await repo.findOneBy({ name, version });
      if (!t) return null;
      if (t.managedByPlatform) {
        throw new ForbiddenException({
          code: 'platform_tool_immutable',
          message: `${toolKey(t)} is managed by the platform and its risk class cannot be changed`,
        });
      }
      if (t.riskClass === riskClass) return t;
      const before = t.riskClass;
      t.riskClass = riskClass;
      await repo.save(t);
      await this.policy.bump(m);
      await this.audit.record(m, {
        actor,
        action: 'tool.risk_class_changed',
        subjectType: 'tool',
        subjectId: toolKey(t),
        details: { from: before, to: riskClass },
      });
      return t;
    });
  }

  /** Spec references `name@version`: whether they exist in the registry and are allowed (risk class assigned). */
  async check(
    refs: readonly string[],
    m: EntityManager = this.ds.manager,
  ): Promise<ToolRefCheck[]> {
    if (refs.length === 0) return [];
    const tools = await m.getRepository(BuiltinTool).find();
    const byKey = new Map(tools.map((t) => [toolKey(t), t]));
    return refs.map((ref) => {
      const t = byKey.get(ref);
      if (!t) return { ref, status: 'unknown' };
      if (!t.riskClass)
        return {
          ref,
          status: 'no_risk_class',
          ...(t.systemOnly ? { systemOnly: true } : {}),
        };
      return {
        ref,
        status: 'ok',
        riskClass: t.riskClass,
        queue: t.queue,
        systemOnly: t.systemOnly,
        autoAttach: t.autoAttach,
        managedByPlatform: t.managedByPlatform,
      };
    });
  }

  /**
   * Built-in tools available to a user with `granted` permissions: allowed (risk class assigned) and
   * `tool:use:{name}` permission is granted. Used by run authorization calculation (run-authorization, task 7.1).
   */
  async availableTo(
    granted: readonly string[],
    refs: readonly string[],
    m: EntityManager = this.ds.manager,
  ): Promise<{ ref: string; riskClass: RiskClass }[]> {
    const allowed = await this.availableWithQueueTo(granted, refs, m);
    return allowed.map(({ ref, riskClass }) => ({ ref, riskClass }));
  }

  /** Same as `availableTo`, including the execution queue (`device` / server queue) and `systemOnly` flag. */
  async availableWithQueueTo(
    granted: readonly string[],
    refs: readonly string[],
    m: EntityManager = this.ds.manager,
  ): Promise<
    {
      ref: string;
      riskClass: RiskClass;
      queue?: BuiltinTool['queue'];
      systemOnly?: boolean;
    }[]
  > {
    const checks = await this.check(refs, m);
    return checks
      .filter(
        (c): c is ToolRefCheck & { riskClass: RiskClass } =>
          c.status === 'ok' &&
          !c.systemOnly &&
          hasGrant(granted, toolUsePermission(c.ref.split('@')[0])),
      )
      .map((c) => ({
        ref: c.ref,
        riskClass: c.riskClass,
        queue: c.queue,
        systemOnly: c.systemOnly,
      }));
  }
}
