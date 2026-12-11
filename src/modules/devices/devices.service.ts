import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In } from 'typeorm';
import { Session } from '@modules/session/entities/session.entity';
import { User } from '@usersModule/entities/user.entity';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { AuditService } from '@modules/audit/audit.service';
import { userRef } from '@utils/ids/external-id';
import { Device } from './device.entity';
import { DevicePolicy, mergeDevicePolicy } from './device-policy';

export interface DeviceView {
  deviceId: string;
  userId: string;
  name: string;
  platform: string;
  status: Device['status'];
  registeredAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
}

const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export const deviceView = (d: Device): DeviceView => ({
  deviceId: d.deviceId,
  userId: userRef(d.user.id),
  name: d.name,
  platform: d.platform,
  status: d.status,
  registeredAt: d.registeredAt.toISOString(),
  lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
  revokedAt: d.revokedAt?.toISOString() ?? null,
  revokedBy: d.revokedBy ?? null,
});

/** Device registry (device-registry; tasks 10.1–10.6). */
@Injectable()
export class DevicesService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly policy: PolicyVersionService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Device registration on sign-in: binds the device to the session user and creates
   * a device session. Repeat by the same user returns the same device; another user's `deviceId` returns 409
   * without disclosing the owner; a revoked device returns 403 `device_revoked`.
   */
  async register(
    userId: number,
    input: { deviceId?: unknown; name?: unknown; platform?: unknown },
  ): Promise<{ device: Device; session: Session }> {
    const deviceId =
      typeof input.deviceId === 'string' ? input.deviceId.trim() : '';
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const platform =
      typeof input.platform === 'string' ? input.platform.trim() : '';
    if (
      !DEVICE_ID.test(deviceId) ||
      !name ||
      name.length > 200 ||
      !platform ||
      platform.length > 50
    ) {
      throw new BadRequestException({
        code: 'invalid_request',
        message: 'deviceId, name and platform are required',
      });
    }
    return this.ds.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `device:${deviceId}`,
      ]);
      let device = await m.findOne(Device, {
        where: { deviceId },
        relations: { user: true },
      });
      if (device && device.user.id !== userId) {
        throw new ConflictException({
          code: 'device_conflict',
          message: 'device is registered to another account',
        });
      }
      if (device?.status === 'revoked') {
        throw new ForbiddenException({
          code: 'device_revoked',
          message: 'device revoked',
        });
      }
      const now = new Date();
      if (!device) {
        device = m.create(Device, {
          deviceId,
          user: { id: userId } as User,
          name,
          platform,
          status: 'active',
          lastSeenAt: now,
          revokedAt: null,
        });
      } else {
        device.name = name;
        device.platform = platform;
        device.lastSeenAt = now;
      }
      device = await m.save(Device, device);
      const session = await m.save(
        Session,
        m.create(Session, { user: { id: userId } as User, device }),
      );
      return { device, session };
    });
  }

  /** User device policy derived from their roles (task 10.3). */
  async policyFor(
    userId: number,
    m: EntityManager = this.ds.manager,
  ): Promise<DevicePolicy> {
    const roles: Pick<
      RoleEntity,
      'allowRoots' | 'allowWrite' | 'uploadFileTypes'
    >[] = await m.query(
      `SELECT r."allowRoots", r."allowWrite", r."uploadFileTypes"
         FROM role r JOIN effective_user_role ur ON ur."roleId" = r.id
        WHERE ur."userId" = $1`,
      [userId],
    );
    return mergeDevicePolicy(roles);
  }

  async list(filter: {
    userId?: number;
    status?: string;
    page: number;
    limit: number;
  }) {
    const [rows, total] = await this.ds.getRepository(Device).findAndCount({
      where: {
        ...(filter.userId ? { user: { id: filter.userId } } : {}),
        ...(filter.status ? { status: filter.status as Device['status'] } : {}),
      },
      relations: { user: true },
      order: { registeredAt: 'DESC', id: 'DESC' },
      skip: (filter.page - 1) * filter.limit,
      take: filter.limit,
    });
    return {
      data: rows.map(deviceView),
      total,
      page: filter.page,
      limit: filter.limit,
    };
  }

  /**
   * Revocation (task 10.6): sets status to revoked, revokes device sessions, emits `device.revoked`
   * via outbox, and writes an audit record in a single transaction.
   */
  async revoke(
    deviceId: string,
    actor: string,
    reason?: string | null,
  ): Promise<DeviceView> {
    return this.ds.transaction(async (m) => {
      const d = await this.lockDevice(m, deviceId);
      if (d.status !== 'revoked') {
        await this.revokeLocked(m, d);
        d.revokedBy = actor;
        await m.save(Device, d);
      }
      await this.audit.record(m, {
        actor,
        action: 'device.revoke',
        subjectType: 'device',
        subjectId: d.deviceId,
        reason: reason ?? null,
        details: { userId: userRef(d.user.id) },
      });
      return deviceView(d);
    });
  }

  /** Revoke all active devices of a user (user deactivation, task 9.2). */
  async revokeAllOfUser(m: EntityManager, userId: number): Promise<number> {
    const devices = await m.find(Device, {
      where: { user: { id: userId }, status: 'active' },
      relations: { user: true },
      lock: { mode: 'pessimistic_write', tables: ['device'] },
    });
    for (const d of devices) await this.revokeLocked(m, d);
    return devices.length;
  }

  async restore(
    deviceId: string,
    actor: string,
    reason?: string | null,
  ): Promise<DeviceView> {
    return this.ds.transaction(async (m) => {
      const d = await this.lockDevice(m, deviceId);
      if (d.status === 'revoked') {
        d.status = 'active';
        // `revokedAt` is preserved: tokens after restoration are issued later than it.
        await m.save(Device, d);
      }
      await this.audit.record(m, {
        actor,
        action: 'device.restore',
        subjectType: 'device',
        subjectId: d.deviceId,
        reason: reason ?? null,
        details: { userId: userRef(d.user.id) },
      });
      return deviceView(d);
    });
  }

  private async lockDevice(
    m: EntityManager,
    deviceId: string,
  ): Promise<Device> {
    const d = await m.findOne(Device, {
      where: { deviceId },
      relations: { user: true },
      lock: { mode: 'pessimistic_write', tables: ['device'] },
    });
    if (!d)
      throw new NotFoundException({
        code: 'not_found',
        message: 'device not found',
      });
    return d;
  }

  private async revokeLocked(m: EntityManager, d: Device): Promise<void> {
    const revokedAt = new Date();
    d.status = 'revoked';
    d.revokedAt = revokedAt;
    await m.save(Device, d);
    await m.softDelete(Session, { device: { id: d.id } });
    const pv = await this.policy.bump(m);
    await this.outbox.enqueue(m, {
      type: 'device.revoked',
      pv,
      userId: userRef(d.user.id),
      deviceId: d.deviceId,
      revokedAt: revokedAt.toISOString(),
    });
  }

  /** Session device to verify on token refresh. */
  async ofSession(sessionId: number): Promise<Device | null> {
    const s = await this.ds.getRepository(Session).findOne({
      where: { id: sessionId },
      relations: { device: true },
    });
    return s?.device ?? null;
  }

  async touch(deviceIds: number[]): Promise<void> {
    if (deviceIds.length)
      await this.ds
        .getRepository(Device)
        .update({ id: In(deviceIds) }, { lastSeenAt: new Date() });
  }
}
