import { instanceToPlain } from 'class-transformer';
import { FixedPaginationResultType } from './types/fixed-pagination-result.type';
import {
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Query,
  UsePipes,
} from '@nestjs/common';
import { FilterPipe } from '@utils/pipes/query.filter.pipe';
import { ApiQuery } from '@nestjs/swagger';
import { type Filter } from '@utils/api-filter-helper';

export interface ControllerBaseExtentionInterface<E = any, D = any> {
  findManyWithPagination(
    pageInfo: any,
    order: any,
    where?: any,
    relations?: any,
  ): Promise<[E[], number]>;
}

export interface ControllerBaseExtentionInterfaceCRUD<E = any, D = any>
  extends ControllerBaseExtentionInterface<E, D> {
  create(dto: D): Promise<E>;
  findOne(where: any): Promise<E | null>;
  update(id: number, dto: D): Promise<E>;
  delete(id: number): Promise<E>;
}

export class ControllerBase<T extends ControllerBaseExtentionInterface> {
  static PAGINATION_DEFAULT = 50;
  protected service: T;
  constructor(service: T) {
    this.service = service;
  }

  async findAllHelper(
    page,
    limit,
    order,
    where?,
    relations?,
    service?,
  ): Promise<FixedPaginationResultType<any>> {
    // page/limit arrive as raw query strings (or undefined) from controllers
    // using the Filter pattern; without coercion TypeORM gets skip = NaN.
    page = Number(page) >= 1 ? Number(page) : 1;
    limit = Number(limit) >= 1 ? Number(limit) : 10;
    if (limit > ControllerBase.PAGINATION_DEFAULT) {
      limit = ControllerBase.PAGINATION_DEFAULT;
    }
    if (!service) {
      service = this.service;
    }
    const [result, total] = await service.findManyWithPagination(
      {
        page,
        limit,
      },
      order,
      where,
      relations,
    );

    return {
      data: result,
      total: total,
      page: page,
      limit: limit,
    };
  }

  toJSON() {
    return instanceToPlain(this);
  }
}
