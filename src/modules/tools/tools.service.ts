import { Injectable } from '@nestjs/common';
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
import { BuiltinTool, toolKey } from './builtin-tool.entity';

/** Право на встроенный инструмент: `tool:use:{имя}` — на все версии инструмента (tool-registry, задача 4.3). */
export const toolUsePermission = (name: string) => `tool:use:${name}`;

/** Результат проверки ссылок спеки на реестр: для валидации спеки (agent-catalog, задача 6.3). */
export interface ToolRefCheck {
  ref: string;
  status: 'ok' | 'unknown' | 'no_risk_class';
  riskClass?: RiskClass;
  queue?: BuiltinTool['queue'];
}

/** Реестр встроенных инструментов (tool-registry). */
@Injectable()
export class ToolsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly audit: AuditService,
    private readonly policy: PolicyVersionService,
  ) {}

  /**
   * Регистрация релизом воркеров: новые пары добавляются, совпадающие пропускаются, пара с другим классом
   * очереди — конфликт, и тогда не меняется ничего (вся регистрация в одной транзакции).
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

  /** Класс риска назначает администратор; версия политики растёт — права запуска пересчитываются. */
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

  /** Ссылки спеки `name@version`: есть ли в реестре и допущены ли (присвоен класс риска). */
  async check(
    refs: readonly string[],
    m: EntityManager = this.ds.manager,
  ): Promise<ToolRefCheck[]> {
    const tools = await m.getRepository(BuiltinTool).find();
    const byKey = new Map(tools.map((t) => [toolKey(t), t]));
    return refs.map((ref) => {
      const t = byKey.get(ref);
      if (!t) return { ref, status: 'unknown' };
      if (!t.riskClass) return { ref, status: 'no_risk_class' };
      return { ref, status: 'ok', riskClass: t.riskClass, queue: t.queue };
    });
  }

  /**
   * Встроенные инструменты, доступные пользователю с правами `granted`: допущены (класс риска есть) и
   * есть право `tool:use:{имя}`. Используется расчётом прав запуска (run-authorization, задача 7.1).
   */
  async availableTo(
    granted: readonly string[],
    refs: readonly string[],
    m: EntityManager = this.ds.manager,
  ): Promise<{ ref: string; riskClass: RiskClass }[]> {
    const allowed = await this.availableWithQueueTo(granted, refs, m);
    return allowed.map(({ ref, riskClass }) => ({ ref, riskClass }));
  }

  /** То же, что `availableTo`, с очередью выполнения (`device` / серверная очередь) для Space-запусков. */
  async availableWithQueueTo(
    granted: readonly string[],
    refs: readonly string[],
    m: EntityManager = this.ds.manager,
  ): Promise<
    { ref: string; riskClass: RiskClass; queue?: BuiltinTool['queue'] }[]
  > {
    const checks = await this.check(refs, m);
    return checks
      .filter(
        (c): c is ToolRefCheck & { riskClass: RiskClass } =>
          c.status === 'ok' &&
          hasGrant(granted, toolUsePermission(c.ref.split('@')[0])),
      )
      .map((c) => ({ ref: c.ref, riskClass: c.riskClass, queue: c.queue }));
  }
}
