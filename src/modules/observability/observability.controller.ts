import {
  BadRequestException,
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
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { User } from '@usersModule/entities/user.entity';
import { Permission } from '@utils/decorators/permission.decorator';
import { ObservabilityService } from './observability.service';

function parseOptionalVersion(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) {
    throw new BadRequestException({
      code: 'invalid_version',
      message: 'invalid version',
    });
  }
  return Number(trimmed);
}

@ApiBearerAuth()
@ApiTags('Observability')
@Controller({ path: 'admin', version: '1' })
export class ObservabilityController {
  constructor(private readonly obs: ObservabilityService) {}

  @Get('users/:id/runs')
  @ApiOperation({ summary: 'Запуски агентов пользователя (Tier 1 метаданные)' })
  @ApiParam({ name: 'id', type: Number })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'agentId', required: false })
  @ApiQuery({ name: 'kind', required: false })
  @ApiQuery({ name: 'spaceId', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @Permission({
    name: 'admin:users:read',
    description: 'View users',
    resource: 'admin',
  })
  userRuns(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
    @Query('status') status: string | undefined,
    @Query('agentId') agentId: string | undefined,
    @Query('kind') kind: string | undefined,
    @Query('spaceId') spaceId: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(25), ParseIntPipe) limit: number,
  ) {
    return this.obs.userRuns(req.user, id, {
      status,
      agentId,
      kind,
      spaceId,
      from,
      to,
      page: Math.max(1, page),
      limit: Math.min(Math.max(1, limit), 200),
    });
  }

  @Get('users/:id/usage')
  @ApiOperation({ summary: 'Сводка расхода токенов и вызовов пользователя' })
  @ApiParam({ name: 'id', type: Number })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'agentId', required: false })
  @ApiQuery({ name: 'spaceId', required: false })
  @Permission({
    name: 'admin:users:read',
    description: 'View users',
    resource: 'admin',
  })
  userUsage(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('agentId') agentId: string | undefined,
    @Query('spaceId') spaceId: string | undefined,
  ) {
    return this.obs.userUsage(req.user, id, { from, to, agentId, spaceId });
  }

  @Get('users/:id/watches')
  @ApiOperation({ summary: 'Наблюдения (watches) пользователя' })
  @ApiParam({ name: 'id', type: Number })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @Permission({
    name: 'admin:users:read',
    description: 'View users',
    resource: 'admin',
  })
  userWatches(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
    @Query('status') status: string | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(25), ParseIntPipe) limit: number,
  ) {
    return this.obs.userWatches(req.user, id, {
      status,
      page: Math.max(1, page),
      limit: Math.min(Math.max(1, limit), 200),
    });
  }

  @Get('users/:id/space-summary')
  @ApiOperation({
    summary:
      'Агрегатная сводка личного пространства пользователя (без имён файлов)',
  })
  @ApiParam({ name: 'id', type: Number })
  @Permission({
    name: 'admin:users:read',
    description: 'View users',
    resource: 'admin',
  })
  userSpaceSummary(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
  ) {
    return this.obs.userSpaceSummary(req.user, id);
  }

  @Get('runs')
  @ApiOperation({
    summary:
      'Глобальная лента активности и запусков (сверка живых workflow Temporal)',
  })
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({ name: 'agentId', required: false })
  @ApiQuery({ name: 'spaceId', required: false })
  @ApiQuery({ name: 'kind', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @Permission({
    name: 'admin:runs:read',
    description: 'View global agent runs',
    resource: 'admin',
  })
  listRuns(
    @Query('userId') userId: string | undefined,
    @Query('agentId') agentId: string | undefined,
    @Query('spaceId') spaceId: string | undefined,
    @Query('kind') kind: string | undefined,
    @Query('status') status: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(25), ParseIntPipe) limit: number,
  ) {
    return this.obs.listRuns({
      userId,
      agentId,
      spaceId,
      kind,
      status,
      from,
      to,
      page: Math.max(1, page),
      limit: Math.min(Math.max(1, limit), 200),
    });
  }

  @Get('runs/:runId')
  @ApiOperation({
    summary:
      'Детали запуска: заголовок, лента хода, дочерние запуски и выданные инструменты',
  })
  @ApiParam({ name: 'runId', type: String })
  runDetail(@Param('runId') runId: string, @Request() req: { user: User }) {
    return this.obs.runDetail(req.user, runId);
  }

  @Post('runs/:runId/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Аудируемая остановка запуска через Temporal (требуется reason)',
  })
  @ApiParam({ name: 'runId', type: String })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['reason'],
      properties: { reason: { type: 'string', minLength: 1 } },
    },
  })
  @Permission({
    name: 'admin:runs:stop',
    description: 'Cancel running agent runs',
    resource: 'admin',
  })
  cancelRun(
    @Param('runId') runId: string,
    @Body() body: unknown,
    @Request() req: { user: User },
  ) {
    return this.obs.cancelRun(req.user, runId, body);
  }

  @Get('agents/:id/runs')
  @ApiOperation({
    summary:
      'Сессии и запуски агента со сверкой Temporal и фильтрами (Tier 1)',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({ name: 'user', required: false })
  @ApiQuery({ name: 'spaceId', required: false })
  @ApiQuery({ name: 'kind', required: false })
  @ApiQuery({ name: 'version', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @Permission({
    name: 'admin:agents:read',
    description: 'Read agents',
    resource: 'admin',
  })
  agentRuns(
    @Param('id') agentId: string,
    @Query('userId') userId: string | undefined,
    @Query('user') user: string | undefined,
    @Query('spaceId') spaceId: string | undefined,
    @Query('kind') kind: string | undefined,
    @Query('version') version: string | undefined,
    @Query('status') status: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(25), ParseIntPipe) limit: number,
  ) {
    return this.obs.agentRuns(agentId, {
      userId,
      user,
      spaceId,
      kind,
      version: parseOptionalVersion(version),
      status,
      from,
      to,
      page: Math.max(1, page),
      limit: Math.min(Math.max(1, limit), 200),
    });
  }

  @Get('agents/:id/usage')
  @ApiOperation({
    summary:
      'Агрегированная телеметрия агента (KPI, модели, пользователи, динамика; Tier 1)',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({ name: 'user', required: false })
  @ApiQuery({ name: 'spaceId', required: false })
  @ApiQuery({ name: 'kind', required: false })
  @ApiQuery({ name: 'version', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @Permission({
    name: 'admin:agents:read',
    description: 'Read agents',
    resource: 'admin',
  })
  agentUsage(
    @Param('id') agentId: string,
    @Query('userId') userId: string | undefined,
    @Query('user') user: string | undefined,
    @Query('spaceId') spaceId: string | undefined,
    @Query('kind') kind: string | undefined,
    @Query('version') version: string | undefined,
    @Query('status') status: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
  ) {
    return this.obs.agentUsage(agentId, {
      userId,
      user,
      spaceId,
      kind,
      version: parseOptionalVersion(version),
      status,
      from,
      to,
    });
  }
}
