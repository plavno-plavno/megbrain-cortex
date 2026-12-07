import { FixedPaginationResultType } from './types/fixed-pagination-result.type';
import {
  Body,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse } from '@nestjs/swagger';
import {
  ControllerBase,
  ControllerBaseExtentionInterfaceCRUD,
} from '@utils/controllerBase';
import { NullableType } from '@utils/types';

export class ControllerBaseCRUD<
  T extends ControllerBaseExtentionInterfaceCRUD,
  E,
  D,
> extends ControllerBase<T> {
  protected readonly EntityClass: { new (...args: any[]): E };
  protected readonly DtoClass: { new (...args: any[]): D };

  constructor(
    service: T,
    entityClass: { new (...args: any[]): E },
    dtoClass: { new (...args: any[]): D },
  ) {
    super(service);
    this.EntityClass = entityClass;
    this.DtoClass = dtoClass;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: Object }) // Placeholder – must be overridden!
  create(@Body() dto: D): Promise<E> {
    return this.service.create(dto);
  }

  @Get('')
  async findAll(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ): Promise<FixedPaginationResultType<E>> {
    return await this.findAllHelper(page, limit, { createdDate: 'ASC' });
  }

  @Get(':id')
  @ApiCreatedResponse({ type: Object }) // Placeholder – must be overridden!
  @HttpCode(HttpStatus.OK)
  findOne(@Param('id', ParseIntPipe) id: number): Promise<NullableType<E>> {
    return this.service.findOne({ id });
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  update(@Param('id') id: number, @Body() dto: D): Promise<E> {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id') id: number): Promise<E> {
    return this.service.delete(id);
  }
}
