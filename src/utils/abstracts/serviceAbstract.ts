import { DeepPartial, ObjectLiteral, Repository } from 'typeorm';
import { NovaLogger } from '@logger/nova-logger.service';
import { type EntityCondition } from '@utils/types/entity-condition.type';
import { NullableType } from '@utils/types';
import { IPaginationOptions } from '@utils/types/pagination-options';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FindOptionsRelations } from 'typeorm/find-options/FindOptionsRelations';
import { FindManyOptions } from 'typeorm/find-options/FindManyOptions';
import { FindOptionsWhere } from 'typeorm/find-options/FindOptionsWhere';

@Injectable()
export abstract class ServiceAbstract<T extends ObjectLiteral> {
  public repository: Repository<T>;
  public logger: NovaLogger;
  protected defaultRelations?: any;

  /**
   * Creates an instance of ServiceAbstract.
   *
   * @param moduleRef - NestJS ModuleRef for dependency injection.
   */
  constructor(protected moduleRef: ModuleRef) {
    this.logger = this.moduleRef.get(NovaLogger, { strict: false });
  }

  /**
   * Creates and saves a new entity.
   *
   * @param dto - Partial data for the new entity.
   * @returns A promise resolving to the created entity.
   */
  public async create(dto: DeepPartial<T>): Promise<T> {
    const prepared = this.repository.create(dto);
    return await this.repository.save(prepared);
  }
  /**
   * Finds a single entity matching the provided condition.
   *
   * @param fields - Condition to match the entity.
   * @param relations - Optional relations to load.
   * @returns A promise resolving to the entity or null if not found.
   */
  public async findOne(
    fields: EntityCondition<T>,
    relations?: any,
  ): Promise<T | null> {
    return await this.repository.findOne({
      where: fields,
      relations: relations ?? this.defaultRelations,
    });
  }

  /**
   * Finds multiple entities matching the provided condition.
   *
   * @param fields - Condition to match the entities.
   * @param relations - Optional relations to load.
   * @returns A promise resolving to an array of entities or null.
   */
  public async findMany(
    fields: EntityCondition<T>,
    relations?: any,
  ): Promise<NullableType<T[]>> {
    return await this.repository.find({ where: fields, relations });
  }

  /**
   * Performs a soft delete on an entity by its ID.
   *
   * @param id - The identifier of the entity.
   * @returns A promise that resolves when the operation is complete.
   */
  public async softDelete(id: T['id']): Promise<void> {
    await this.repository.softDelete(id);
  }

  /**
   * Deletes entities based on the provided condition.
   *
   * @param condition - The condition used to find entities to delete.
   * @returns A promise resolving to the removed entities.
   * @throws NotFoundException if no entities are found to delete.
   */
  public async deleteByCondition(condition: EntityCondition<T>): Promise<T[]> {
    const items = await this.findMany(condition);
    if (items && items.length > 0) {
      return await this.repository.remove(items);
    }
    throw new NotFoundException(
      `No entities found matching condition: ${JSON.stringify(condition)}`,
    );
  }

  async deleteBy(dto: EntityCondition<T>) {
    const item = await this.findMany(dto);
    if (item) {
      return await this.repository.remove(item);
    }
    throw new NotFoundException('item not found when tried to delete');
  }

  /**
   * Deletes an entity by its ID.
   *
   * @param id - The identifier of the entity.
   * @returns A promise resolving to the removed entity.
   * @throws NotFoundException if the entity is not found.
   */
  public async delete(id: T['id']): Promise<T> {
    const item = await this.findOne({ id } as EntityCondition<T>);
    if (item) {
      return await this.repository.remove(item);
    }
    throw new NotFoundException(`Entity with id ${id} not found`);
  }

  /**
   * Finds an entity by its ID.
   *
   * @param id - The identifier of the entity.
   * @param relations - Optional relations to load with the entity.
   * @returns A promise resolving to the found entity.
   * @throws NotFoundException if the entity is not found.
   */
  public async findById(
    id: T['id'],
    relations?: FindOptionsRelations<T>,
  ): Promise<T> {
    const entity = await this.repository.findOne({
      where: { id } as FindOptionsWhere<T>,
      relations: relations ?? this.defaultRelations,
    });
    if (!entity) {
      throw new NotFoundException(`Entity with id ${id} not found`);
    }
    return entity;
  }

  findManyWithPagination(
    paginationOptions: IPaginationOptions,
    order: object = { createdAt: 'DESC' },
    where?: FindOptionsWhere<T>[] | FindOptionsWhere<T>,
    relations?: FindOptionsRelations<T>,
  ): Promise<[T[], number]> {
    const paginationSkip =
      (paginationOptions.page - 1) * paginationOptions.limit;
    const params: FindManyOptions<T> = {
      skip: paginationSkip,
      take: paginationOptions.limit,
      order: order,
    };

    if (relations) {
      params.relations = relations;
    }
    if (where) {
      params.where = where;
    }

    return this.repository.findAndCount(params);
  }
  update(id: T['id'], payload: DeepPartial<T>): Promise<T> {
    return this.repository.save(
      this.repository.create({
        id,
        ...payload,
      }),
    );
  }
}
