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
        await this.transferOwnedSpacesOnDisable(m, id);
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

  private async transferOwnedSpacesOnDisable(
    m: EntityManager,
    disabledUserId: number,
  ): Promise<void> {
    const soloOwned: { id: string }[] = await m.query(
      `SELECT DISTINCT s."id"
         FROM "space" s
         JOIN "space_member" sm
           ON sm."space_id" = s."id"
          AND sm."subject_type" = 'user'
          AND sm."subject_id" = $1
          AND sm."role" = 'owner'
        WHERE s."status" = 'active'
          AND NOT EXISTS (
            SELECT 1
              FROM "space_member" other
              JOIN "user" u ON u."id" = other."subject_id"
             WHERE other."space_id" = s."id"
               AND other."subject_type" = 'user'
               AND other."subject_id" <> $1
               AND other."role" = 'owner'
               AND u."statusId" = $2
          )
        ORDER BY s."id" ASC`,
      [disabledUserId, StatusEnum.active],
    );
    if (soloOwned.length === 0) return;

    const successorId = await this.findSuccessorUnitHead(m, disabledUserId);
    for (const { id: spaceId } of soloOwned) {
      if (successorId !== null) {
        await m.query(
          `UPDATE "space" SET "owner_id" = $2, "orphaned" = false, "updated_at" = now() WHERE "id" = $1`,
          [spaceId, successorId],
        );
        await m.query(
          `INSERT INTO "space_member" ("space_id", "subject_type", "subject_id", "role", "added_by")
           VALUES ($1, 'user', $2, 'owner', 'system:shutdown')
           ON CONFLICT ("space_id", "subject_type", "subject_id") DO UPDATE SET "role" = 'owner'`,
          [spaceId, successorId],
        );
        const pv = await this.policy.bump(m);
        await this.audit.record(m, {
          actor: 'system:shutdown',
          action: 'space.owner_transferred',
          subjectType: 'space',
          subjectId: spaceId,
          details: {
            fromUserId: userRef(disabledUserId),
            toUserId: userRef(successorId),
            trigger: 'user.disable',
          },
        });
        await this.outbox.enqueue(m, {
          type: 'space.member_role_changed',
          pv,
          spaceId,
          userId: userRef(successorId),
          role: 'owner',
        });
      } else {
        await m.query(
          `UPDATE "space" SET "orphaned" = true, "updated_at" = now() WHERE "id" = $1`,
          [spaceId],
        );
        await this.audit.record(m, {
          actor: 'system:shutdown',
          action: 'space.orphaned',
          subjectType: 'space',
          subjectId: spaceId,
          details: { disabledOwner: userRef(disabledUserId) },
        });
      }
    }
  }

  private async findSuccessorUnitHead(
    m: EntityManager,
    disabledUserId: number,
  ): Promise<number | null> {
    const userRows: { departmentId: number | null }[] = await m.query(
      `SELECT "departmentId" FROM "user" WHERE "id" = $1`,
      [disabledUserId],
    );
    const deptId = userRows[0]?.departmentId ?? null;
    if (deptId === null) return null;

    const deptRows: { ancestors: number[] }[] = await m.query(
      `SELECT "ancestors" FROM "departments" WHERE "id" = $1`,
      [deptId],
    );
    const ancestors = deptRows[0]?.ancestors ?? [];
    for (const candidateDeptId of [...ancestors].reverse()) {
      const heads: { id: number }[] = await m.query(
        `SELECT u."id"
           FROM "user" u
           JOIN "effective_user_role" eur ON eur."userId" = u."id"
           JOIN "role" r ON r."id" = eur."roleId"
          WHERE u."departmentId" = $1
            AND u."id" <> $2
            AND u."statusId" = $3
            AND r."name" = 'unit-head'
          ORDER BY u."id" ASC
          LIMIT 1`,
        [candidateDeptId, disabledUserId, StatusEnum.active],
      );
      if (heads[0]) return heads[0].id;
    }
    return null;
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
