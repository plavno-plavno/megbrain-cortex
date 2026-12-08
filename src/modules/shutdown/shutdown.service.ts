import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '@modules/audit/audit.service';
import { Agent } from '@modules/agents/agent.entity';
import { Connection } from '@modules/connections/connection.entity';
import { DevicesService } from '@modules/devices/devices.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { Session } from '@modules/session/entities/session.entity';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { User } from '@usersModule/entities/user.entity';
import { userRef } from '@utils/ids/external-id';

/**
 * Экстренное отключение (emergency-shutdown): одна операция — одна транзакция со сменой статуса,
 * ростом версии политики, событием в outbox (доставится и при недоступной шине) и записью аудита.
 */
@Injectable()
export class ShutdownService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly devices: DevicesService,
    private readonly outbox: OutboxService,
    private readonly policy: PolicyVersionService,
    private readonly audit: AuditService,
  ) {}

  private async user(m: EntityManager, id: number): Promise<User> {
    const u = await m.getRepository(User).findOne({
      where: { id },
      relations: { status: true },
      lock: { mode: 'pessimistic_write', tables: ['user'] },
    });
    if (!u)
      throw new NotFoundException({
        code: 'not_found',
        message: 'user not found',
      });
    return u;
  }

  /** Отключение пользователя (задача 9.2): статус, сессии, все устройства, `user.disabled`. */
  async disableUser(id: number, actor: string, reason: string | null) {
    return this.ds.transaction(async (m) => {
      const u = await this.user(m, id);
      if (actor === userRef(id))
        throw new ConflictException({
          code: 'conflict',
          message: 'cannot disable yourself',
        });
      const already = u.status?.id === StatusEnum.inactive;
      let devices = 0;
      if (!already) {
        await m
          .getRepository(User)
          .update({ id }, { status: { id: StatusEnum.inactive } });
        await m.softDelete(Session, { user: { id } });
        devices = await this.devices.revokeAllOfUser(m, id);
        const pv = await this.policy.bump(m);
        await this.outbox.enqueue(m, {
          type: 'user.disabled',
          pv,
          userId: userRef(id),
        });
      }
      await this.audit.record(m, {
        actor,
        action: 'user.disable',
        subjectType: 'user',
        subjectId: userRef(id),
        reason,
        details: { devicesRevoked: devices, alreadyDisabled: already },
      });
      return {
        id: userRef(id),
        status: 'disabled' as const,
        devicesRevoked: devices,
      };
    });
  }

  /** Обратное включение пользователя: может снова войти, `user.enabled`. Устройства остаются отозванными. */
  async enableUser(id: number, actor: string, reason: string | null) {
    return this.ds.transaction(async (m) => {
      const u = await this.user(m, id);
      if (u.status?.id !== StatusEnum.active) {
        await m
          .getRepository(User)
          .update({ id }, { status: { id: StatusEnum.active } });
        const pv = await this.policy.bump(m);
        await this.outbox.enqueue(m, {
          type: 'user.enabled',
          pv,
          userId: userRef(id),
        });
      }
      await this.audit.record(m, {
        actor,
        action: 'user.enable',
        subjectType: 'user',
        subjectId: userRef(id),
        reason,
      });
      return { id: userRef(id), status: 'active' as const };
    });
  }

  /** Остановка и включение агента (задача 9.3): версии и указатель «текущая» не трогаются. */
  async setAgentStatus(
    agentId: string,
    stop: boolean,
    actor: string,
    reason: string | null,
  ) {
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(Agent);
      const a = await repo.findOne({
        where: { id: agentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!a)
        throw new NotFoundException({
          code: 'not_found',
          message: 'agent not found',
        });
      const next = stop ? 'stopped' : 'active';
      if (a.status !== next) {
        await repo.update({ id: agentId }, { status: next });
        const pv = await this.policy.bump(m);
        await this.outbox.enqueue(
          m,
          stop
            ? { type: 'agent.stopped', pv, agentId }
            : { type: 'agent.resumed', pv, agentId },
        );
      }
      await this.audit.record(m, {
        actor,
        action: stop ? 'agent.stop' : 'agent.resume',
        subjectType: 'agent',
        subjectId: agentId,
        reason,
      });
      return { id: agentId, status: next, currentVersion: a.currentVersion };
    });
  }

  /** Закрытие и открытие подключения (задача 9.3a): запись, классы и права ролей сохраняются. */
  async setConnectionStatus(
    id: string,
    close: boolean,
    actor: string,
    reason: string | null,
  ) {
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(Connection);
      const c = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!c)
        throw new NotFoundException({
          code: 'not_found',
          message: 'connection not found',
        });
      const next = close ? 'closed' : 'open';
      if (c.status !== next) {
        await repo.update({ id }, { status: next });
        const pv = await this.policy.bump(m);
        const connectionId = `mcp:${id}`;
        await this.outbox.enqueue(
          m,
          close
            ? { type: 'connection.closed', pv, connectionId }
            : { type: 'connection.opened', pv, connectionId },
        );
      }
      await this.audit.record(m, {
        actor,
        action: close ? 'connection.close' : 'connection.open',
        subjectType: 'connection',
        subjectId: `mcp:${id}`,
        reason,
      });
      return { id, status: next };
    });
  }
}
