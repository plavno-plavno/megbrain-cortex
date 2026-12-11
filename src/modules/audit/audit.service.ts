import { auditChannel } from './audit-channel';
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditRecord } from './audit-record.entity';

export interface AuditEntry {
  actor: string;
  action: string;
  subjectType: string;
  subjectId: string;
  reason?: string | null;
  details?: Record<string, unknown>;
}

function parseDateFilter(
  raw: string | undefined,
  bound: 'from' | 'to',
): Date | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const d = new Date(
      bound === 'from'
        ? `${trimmed}T00:00:00.000Z`
        : `${trimmed}T23:59:59.999Z`,
    );
    if (Number.isNaN(d.getTime())) {
      throw new BadRequestException({
        code: 'invalid_date',
        message: `invalid ${bound} date`,
      });
    }
    return d;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestException({
      code: 'invalid_date',
      message: `invalid ${bound} date`,
    });
  }
  return d;
}

@Injectable()
export class AuditService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** Record the action in the same transaction as the change itself. */
  async record(m: EntityManager, e: AuditEntry): Promise<void> {
    await m.insert(AuditRecord, {
      actor: e.actor,
      action: e.action,
      subjectType: e.subjectType,
      subjectId: e.subjectId,
      reason: e.reason ?? null,
      // Actions via MCP are tagged with the channel and client name.
      details: {
        ...(e.details ?? {}),
        ...(auditChannel.getStore() ?? {}),
      } as never,
    });
  }

  async list(filter: {
    actor?: string;
    action?: string;
    subjectType?: string;
    subjectId?: string;
    from?: string;
    to?: string;
    page: number;
    limit: number;
  }): Promise<{ data: AuditRecord[]; total: number }> {
    const fromDate = parseDateFilter(filter.from, 'from');
    const toDate = parseDateFilter(filter.to, 'to');

    const qb = this.ds.getRepository(AuditRecord).createQueryBuilder('r');

    if (filter.actor) {
      qb.andWhere('r.actor = :actor', { actor: filter.actor });
    }
    if (filter.action) {
      qb.andWhere('r.action = :action', { action: filter.action });
    }
    if (filter.subjectType) {
      qb.andWhere('r.subjectType = :subjectType', {
        subjectType: filter.subjectType,
      });
    }
    if (filter.subjectId) {
      qb.andWhere('r.subjectId = :subjectId', { subjectId: filter.subjectId });
    }
    if (fromDate) {
      qb.andWhere('r.at >= :fromDate', { fromDate });
    }
    if (toDate) {
      qb.andWhere('r.at <= :toDate', { toDate });
    }

    const [data, total] = await qb
      .orderBy('r.at', 'DESC')
      .addOrderBy('r.id', 'DESC')
      .skip((filter.page - 1) * filter.limit)
      .take(filter.limit)
      .getManyAndCount();
    return { data, total };
  }
}
