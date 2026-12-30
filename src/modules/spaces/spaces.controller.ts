import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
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
import { CapabilityPermission } from '@utils/decorators/capability-permission.decorator';
import { SpacesService } from './spaces.service';

const CreateSpaceBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,99}$/)
      .optional(),
    description: z.string().max(2000).optional(),
    quotaBytes: z.number().int().positive().optional(),
  })
  .strict();

const UpdateSpaceBody = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).optional(),
    quotaBytes: z.number().int().positive().optional(),
  })
  .strict();

const AddMemberBody = z
  .object({
    userId: z.number().int().positive(),
    role: z.enum(['owner', 'editor', 'viewer']),
  })
  .strict();

const UpdateRoleBody = z
  .object({
    role: z.enum(['owner', 'editor', 'viewer']),
  })
  .strict();

const UpsertConnectionBody = z
  .object({
    allowedTools: z
      .array(z.string().trim().min(1).max(300))
      .max(500)
      .nullable()
      .optional(),
  })
  .strict();

const ArchiveBody = z
  .object({
    reason: z.string().trim().max(1000).optional(),
  })
  .strict()
  .optional();

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new UnprocessableEntityException({
      code: 'invalid_request',
      message: r.error.issues.map((i) => i.message).join('; '),
    });
  }
  return r.data;
}

@ApiBearerAuth()
@ApiTags('Spaces')
@CapabilityPermission({
  name: 'space:create',
  description: 'Create collaborative spaces',
  resource: 'space',
})
@Controller({ path: 'spaces', version: '1' })
export class SpacesController {
  constructor(private readonly spaces: SpacesService) {}

  @Get()
  @ApiOperation({
    summary: 'Список активных совместных пространств пользователя',
  })
  list(@Request() req: { user: User }) {
    return this.spaces.listForUser(req.user.id);
  }

  @Post()
  @ApiOperation({
    summary: 'Создать совместное пространство (требуется space:create)',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' },
        slug: { type: 'string' },
        description: { type: 'string' },
        quotaBytes: { type: 'number' },
      },
    },
  })
  create(@Body() raw: unknown, @Request() req: { user: User }) {
    return this.spaces.create(req.user, parseBody(CreateSpaceBody, raw));
  }

  @Get('directory')
  @ApiOperation({ summary: 'Каталог отделов и сотрудников для приглашения' })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'departmentId', required: false, type: Number })
  directory(@Query('q') q?: string, @Query('departmentId') depRaw?: string) {
    const query = typeof q === 'string' ? q.trim().slice(0, 100) : undefined;
    let departmentId: number | undefined;
    if (depRaw !== undefined && depRaw !== '') {
      const n = Number(depRaw);
      if (!Number.isSafeInteger(n) || n <= 0) {
        throw new UnprocessableEntityException({
          code: 'invalid_request',
          message: 'departmentId must be a positive integer',
        });
      }
      departmentId = n;
    }
    return this.spaces.getDirectory({
      ...(query ? { q: query } : {}),
      ...(departmentId !== undefined ? { departmentId } : {}),
    });
  }

  @Get('invitation-reviews')
  reviews(@Request() req: { user: User }) {
    return this.spaces.invitationReviews(req.user);
  }

  @Post(':id/invitation-reviews')
  propose(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(
      z
        .object({
          userId: z.number().int().positive(),
          role: z.enum(['editor', 'viewer']),
        })
        .strict(),
      raw,
    );
    return this.spaces.proposeInvitation(id, req.user, body.userId, body.role);
  }

  @Post(':id/invitation-reviews/decision')
  decide(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(
      z
        .object({
          requestId: z.string().uuid(),
          decision: z.enum(['approve', 'reject', 'withdraw']),
        })
        .strict(),
      raw,
    );
    return this.spaces.reviewInvitation(
      id,
      req.user,
      body.requestId,
      body.decision,
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'Карточка пространства, участники и ростер' })
  @ApiParam({ name: 'id', type: String })
  get(@Param('id') id: string, @Request() req: { user: User }) {
    return this.spaces.getForUser(id, req.user);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Обновить метаданные пространства (owner)' })
  update(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    return this.spaces.update(id, req.user, parseBody(UpdateSpaceBody, raw));
  }

  @Post(':id/archive')
  @HttpCode(200)
  @ApiOperation({ summary: 'Архивировать пространство (owner)' })
  archive(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const parsed = raw === undefined ? undefined : parseBody(ArchiveBody, raw);
    return this.spaces.archive(id, req.user, parsed?.reason ?? null);
  }

  @Post(':id/members')
  @ApiOperation({ summary: 'Пригласить участника в пространство (owner)' })
  addMember(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    return this.spaces.addMember(id, req.user, parseBody(AddMemberBody, raw));
  }

  @Patch(':id/members/:userId')
  @ApiOperation({ summary: 'Изменить роль участника пространства (owner)' })
  updateMemberRole(
    @Param('id') id: string,
    @Param('userId', ParseIntPipe) userId: number,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const { role } = parseBody(UpdateRoleBody, raw);
    return this.spaces.updateMemberRole(id, req.user, userId, role);
  }

  @Delete(':id/members/:userId')
  @ApiOperation({ summary: 'Удалить участника из пространства (owner)' })
  removeMember(
    @Param('id') id: string,
    @Param('userId', ParseIntPipe) userId: number,
    @Request() req: { user: User },
  ) {
    return this.spaces.removeMember(id, req.user, userId);
  }

  @Put(':id/agents/:agentId')
  @ApiOperation({
    summary: 'Добавить опубликованного активного агента в пространство (owner)',
  })
  addAgent(
    @Param('id') id: string,
    @Param('agentId') agentId: string,
    @Request() req: { user: User },
  ) {
    return this.spaces.addAgent(id, req.user, agentId);
  }

  @Delete(':id/agents/:agentId')
  @ApiOperation({ summary: 'Убрать агента из ростера пространства (owner)' })
  removeAgent(
    @Param('id') id: string,
    @Param('agentId') agentId: string,
    @Request() req: { user: User },
  ) {
    return this.spaces.removeAgent(id, req.user, agentId);
  }

  @Put(':id/connections/:connectionId')
  @ApiOperation({
    summary: 'Прикрепить подключение (и allowedTools) к пространству (owner)',
  })
  upsertConnection(
    @Param('id') id: string,
    @Param('connectionId') connectionId: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = raw === undefined ? {} : parseBody(UpsertConnectionBody, raw);
    return this.spaces.upsertConnection(
      id,
      req.user,
      connectionId,
      body.allowedTools,
    );
  }

  @Delete(':id/connections/:connectionId')
  @ApiOperation({ summary: 'Открепить подключение от пространства (owner)' })
  removeConnection(
    @Param('id') id: string,
    @Param('connectionId') connectionId: string,
    @Request() req: { user: User },
  ) {
    return this.spaces.removeConnection(id, req.user, connectionId);
  }
}
