import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptions } from '@utils/types/find-options.type';
import { DeepPartial, FindOptionsWhere, Not, Repository } from 'typeorm';
import { Session } from './entities/session.entity';
import { NullableType } from '@utils/types/nullable.type';
import { User } from '@usersModule/entities/user.entity';

export interface ActiveSessionMeta {
  id: number;
  userId: number;
  channel: string | null;
  clientId: string | null;
  lastSeenAt: Date | null;
}

@Injectable()
export class SessionService {
  constructor(
    @InjectRepository(Session)
    private readonly sessionRepository: Repository<Session>,
  ) {}

  /**
   * Single-row lightweight session check without joining User/Device/Role graphs.
   * Immediately reflects revoked/soft-deleted sessions (`"deletedAt" IS NULL`).
   */
  async findActiveMeta(sessionId: number): Promise<ActiveSessionMeta | null> {
    const rows = (await this.sessionRepository.manager.query(
      `SELECT "id", "userId", "channel", "clientId", "lastSeenAt"
         FROM "session"
        WHERE "id" = $1 AND "deletedAt" IS NULL`,
      [sessionId],
    )) as Array<{
      id: number | string;
      userId: number | string;
      channel: string | null;
      clientId: string | null;
      lastSeenAt: Date | string | null;
    }>;
    const row = rows?.[0];
    if (!row) return null;
    return {
      id: Number(row.id),
      userId: Number(row.userId),
      channel: row.channel ?? null,
      clientId: row.clientId ?? null,
      lastSeenAt:
        row.lastSeenAt instanceof Date
          ? row.lastSeenAt
          : row.lastSeenAt
            ? new Date(row.lastSeenAt)
            : null,
    };
  }

  async findOne(options: FindOptions<Session>): Promise<NullableType<Session>> {
    return this.sessionRepository.findOne({
      where: options.where,
      ...(options.relations ? { relations: options.relations } : {}),
    });
  }

  async findMany(options: FindOptions<Session>): Promise<Session[]> {
    return this.sessionRepository.find({
      where: options.where,
      ...(options.relations ? { relations: options.relations } : {}),
    });
  }

  async create(data: DeepPartial<Session>): Promise<Session> {
    return this.sessionRepository.save(this.sessionRepository.create(data));
  }

  /**
   * Soft deletes the sessions the criterion names, and refuses a criterion
   * that names none.
   *
   * The `id` key used to be written unconditionally:
   *
   *   id: criteria.id ? criteria.id : excludeId ? Not(excludeId) : undefined
   *
   * so a call that named only the user — the password reset path — reached the
   * database as `{ user: { id }, id: undefined }`. That undefined is not
   * dropped: normalisation is skipped altogether while
   * invalidWhereValuesBehavior is unset (OrmUtils.normalizeWhereCriteria opens
   * with `if (!options) return criteria`), so the key survives into the query
   * builder and becomes a comparison against NULL, which no row satisfies.
   * Every revocation path in the application therefore deleted nothing and
   * reported success. Measured on a running stack: 130 sessions for one user,
   * none closed by a logout, a password change or a password reset.
   *
   * A key is now written only when there is a value for it, and a call that
   * would delete nothing, or everyone's, is refused rather than performed.
   */
  async softDelete({
    excludeId,
    ...criteria
  }: {
    id?: Session['id'];
    user?: Pick<User, 'id'>;
    excludeId?: Session['id'];
  }): Promise<void> {
    const where: FindOptionsWhere<Session> = {};

    if (criteria.user?.id !== undefined) {
      where.user = { id: criteria.user.id };
    }

    if (criteria.id !== undefined) {
      where.id = criteria.id;
    } else if (excludeId !== undefined) {
      // Every session of that user but the one asking — a password change
      // evicting the other devices. Without a user to scope it, the same
      // condition would end every session in the platform.
      if (where.user === undefined) {
        throw new InternalServerErrorException(
          'Refusing to delete sessions by exclusion without a user',
        );
      }
      where.id = Not(excludeId);
    }

    if (Object.keys(where).length === 0) {
      throw new InternalServerErrorException(
        'Refusing to delete sessions without a criterion',
      );
    }

    await this.sessionRepository.softDelete(where);
  }
}
