import { auditChannel } from './audit-channel';
import { Injectable } from '@nestjs/common';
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

@Injectable()
export class AuditService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** Записать действие в той же транзакции, что и само изменение. */
  async record(m: EntityManager, e: AuditEntry): Promise<void> {
    await m.insert(AuditRecord, {
      actor: e.actor,
      action: e.action,
      subjectType: e.subjectType,
      subjectId: e.subjectId,
      reason: e.reason ?? null,
      // Действие через MCP помечается каналом и именем клиента.
      details: {
        ...(e.details ?? {}),
        ...(auditChannel.getStore() ?? {}),
      } as never,
    });
  }

  async list(filter: {
    subjectType?: string;
    subjectId?: string;
    page: number;
    limit: number;
  }): Promise<{ data: AuditRecord[]; total: number }> {
    const where = {
      ...(filter.subjectType ? { subjectType: filter.subjectType } : {}),
      ...(filter.subjectId ? { subjectId: filter.subjectId } : {}),
    };
    const [data, total] = await this.ds
      .getRepository(AuditRecord)
      .findAndCount({
        where,
        order: { at: 'DESC', id: 'DESC' },
        skip: (filter.page - 1) * filter.limit,
        take: filter.limit,
      });
    return { data, total };
  }
}
