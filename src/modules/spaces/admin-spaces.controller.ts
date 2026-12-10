import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Request,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import { User } from '@usersModule/entities/user.entity';
import { Permission } from '@utils/decorators/permission.decorator';
import { SpacesService } from './spaces.service';

const TransferOwnerBody = z
  .object({
    ownerId: z.number().int().positive(),
    reason: z.string().trim().max(1000).optional(),
  })
  .strict();

const AdminArchiveBody = z
  .object({
    reason: z.string().trim().max(1000).optional(),
  })
  .strict()
  .optional();

@ApiBearerAuth()
@ApiTags('Spaces Admin')
@Controller({ path: 'admin/spaces', version: '1' })
export class AdminSpacesController {
  constructor(private readonly spaces: SpacesService) {}

  @Get()
  @ApiOperation({ summary: 'Список всех совместных пространств клиента' })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'archived'] })
  @ApiQuery({ name: 'orphaned', required: false, enum: ['true', 'false'] })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @Permission({
    name: 'admin:spaces:read',
    description: 'Read collaborative spaces',
    resource: 'admin',
  })
  list(
    @Query('q') q: string | undefined,
    @Query('status') status: string | undefined,
    @Query('orphaned') orphaned: string | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(25), ParseIntPipe) limit: number,
  ) {
    return this.spaces.adminList({
      q,
      status,
      orphaned,
      page: Math.max(1, page),
      limit: Math.min(Math.max(1, limit), 200),
    });
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Карточка совместного пространства для админ-консоли',
  })
  @ApiParam({ name: 'id', type: String })
  @Permission({
    name: 'admin:spaces:read',
    description: 'Read collaborative spaces',
    resource: 'admin',
  })
  get(@Param('id') id: string) {
    return this.spaces.adminGet(id);
  }

  @Post(':id/transfer-owner')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Передача владения пространством другому пользователю (в т.ч. orphaned)',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['ownerId'],
      properties: {
        ownerId: { type: 'number' },
        reason: { type: 'string' },
      },
    },
  })
  @Permission({
    name: 'admin:spaces:manage',
    description: 'Manage collaborative spaces',
    resource: 'admin',
  })
  transferOwner(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const parsed = TransferOwnerBody.safeParse(raw);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'ownerId: number required',
      });
    }
    return this.spaces.transferOwner(
      id,
      req.user,
      parsed.data.ownerId,
      parsed.data.reason ?? null,
    );
  }

  @Post(':id/archive')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Архивирование совместного пространства администратором',
  })
  @ApiParam({ name: 'id', type: String })
  @Permission({
    name: 'admin:spaces:manage',
    description: 'Manage collaborative spaces',
    resource: 'admin',
  })
  archive(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const parsed = AdminArchiveBody.safeParse(raw);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'invalid body',
      });
    }
    return this.spaces.archive(id, req.user, parsed.data?.reason ?? null);
  }
}
