import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { InternalDepartmentsResponse } from '@megabrain/contracts/cortex';
import { Internal } from '@modules/technical-accounts/internal.decorator';

/**
 * Internal department directory endpoint for megabrain-core (`space-context-stage-5`, Task 2.1).
 * Explicitly selects `ancestors` (marked `select: false` on the Department entity).
 */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/departments', version: VERSION_NEUTRAL })
export class InternalDepartmentsController {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  @Get()
  @Internal('internal:runtime')
  async list(): Promise<InternalDepartmentsResponse> {
    const rows = (await this.ds.query(
      `SELECT id, name, "parentId", ancestors
       FROM departments
       WHERE "archivedAt" IS NULL
       ORDER BY id ASC`,
    )) as Array<{
      id: number;
      name: string;
      parentId: number | null;
      ancestors: number[] | null;
    }>;
    return {
      departments: rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        parentId: r.parentId !== null ? Number(r.parentId) : null,
        ancestors:
          Array.isArray(r.ancestors) && r.ancestors.length > 0
            ? r.ancestors.map(Number)
            : [Number(r.id)],
      })),
    };
  }
}
