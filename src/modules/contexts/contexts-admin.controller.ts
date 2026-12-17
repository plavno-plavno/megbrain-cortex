import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Request,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  ContextLevel,
  ContextSensitivity,
  IndexStatus,
  InternalCreateOrgContextRequest,
  InternalCurateContextRequest,
  InternalCurateSourceRequest,
  InternalPromoteContextRequest,
} from '@megabrain/contracts';
import { Permission } from '@utils/decorators/permission.decorator';
import { User } from '@usersModule/entities/user.entity';
import { ContextsAdminService } from './contexts-admin.service';

const CreateOrgContextBody = InternalCreateOrgContextRequest.omit({
  createdBy: true,
});
const PromoteContextBody = InternalPromoteContextRequest.omit({ actor: true });

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const res = schema.safeParse(raw);
  if (!res.success) {
    throw new UnprocessableEntityException({
      code: 'invalid_request',
      message: res.error.message,
    });
  }
  return res.data;
}

/**
 * Metadata-only Context Governance Admin API (`space-context-stage-5`, Task 3.1).
 * Never serves or persists document content, chunks, snippets, or vectors.
 */
@ApiBearerAuth()
@ApiTags('Contexts')
@Controller({ path: 'admin/contexts', version: '1' })
export class ContextsAdminController {
  constructor(private readonly service: ContextsAdminService) {}

  @Get()
  @Permission({
    name: 'admin:contexts:read',
    description: 'View organizational contexts and sources metadata',
    resource: 'admin',
  })
  async list(
    @Request() req: { user: User },
    @Query('level') level?: string,
    @Query('scopeId') scopeId?: string,
    @Query('verified') verified?: string,
    @Query('includeArchived') includeArchived?: string,
    @Query('expiringBefore') expiringBefore?: string,
  ) {
    const parsedLevel = level ? parseBody(ContextLevel, level) : undefined;
    const parsedVerified =
      verified === 'true' ? true : verified === 'false' ? false : undefined;
    return this.service.listContexts(req.user, {
      ...(parsedLevel ? { level: parsedLevel } : {}),
      ...(scopeId ? { scopeId } : {}),
      ...(parsedVerified !== undefined ? { verified: parsedVerified } : {}),
      includeArchived: includeArchived === 'true',
      ...(expiringBefore ? { expiringBefore } : {}),
    });
  }

  @Post()
  @Permission({
    name: 'admin:contexts:curate',
    description: 'Create and curate organizational contexts',
    resource: 'admin',
  })
  async create(@Body() raw: unknown, @Request() req: { user: User }) {
    const body = parseBody(CreateOrgContextBody, raw);
    const context = await this.service.createOrgContext(req.user, body);
    return { context };
  }

  @Get('sources')
  @Permission({
    name: 'admin:contexts:read',
    description: 'View organizational contexts and sources metadata',
    resource: 'admin',
  })
  async listSources(
    @Request() req: { user: User },
    @Query('scope') scope?: string,
    @Query('verified') verified?: string,
    @Query('sensitivity') sensitivity?: string,
    @Query('expiringBefore') expiringBefore?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    const parsedVerified =
      verified === 'true' ? true : verified === 'false' ? false : undefined;
    const parsedSensitivity = sensitivity
      ? parseBody(ContextSensitivity, sensitivity)
      : undefined;
    const parsedStatus = status
      ? parseBody(z.union([IndexStatus, z.literal('deleted')]), status)
      : undefined;
    const parsedLimit = limit ? Number(limit) : undefined;
    return this.service.listSources(req.user, {
      ...(scope ? { scope } : {}),
      ...(parsedVerified !== undefined ? { verified: parsedVerified } : {}),
      ...(parsedSensitivity ? { sensitivity: parsedSensitivity } : {}),
      ...(expiringBefore ? { expiringBefore } : {}),
      ...(parsedStatus ? { status: parsedStatus } : {}),
      ...(parsedLimit !== undefined && Number.isFinite(parsedLimit)
        ? { limit: Math.trunc(parsedLimit) }
        : {}),
    });
  }

  @Patch('sources')
  @Permission({
    name: 'admin:contexts:curate',
    description: 'Create and curate organizational contexts',
    resource: 'admin',
  })
  async curateSource(@Body() raw: unknown, @Request() req: { user: User }) {
    const body = parseBody(InternalCurateSourceRequest, raw);
    const source = await this.service.curateSource(req.user, body);
    return { source };
  }

  @Get(':contextId')
  @Permission({
    name: 'admin:contexts:read',
    description: 'View organizational contexts and sources metadata',
    resource: 'admin',
  })
  async get(
    @Param('contextId') contextId: string,
    @Request() req: { user: User },
  ) {
    const context = await this.service.getContext(req.user, contextId);
    return { context };
  }

  @Patch(':contextId')
  @Permission({
    name: 'admin:contexts:curate',
    description: 'Create and curate organizational contexts',
    resource: 'admin',
  })
  async curate(
    @Param('contextId') contextId: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(InternalCurateContextRequest, raw);
    const context = await this.service.curateContext(req.user, contextId, body);
    return { context };
  }

  @Post(':contextId/promote')
  @Permission({
    name: 'admin:contexts:curate',
    description: 'Create and curate organizational contexts',
    resource: 'admin',
  })
  async promote(
    @Param('contextId') contextId: string,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(PromoteContextBody, raw);
    const context = await this.service.promoteToOrgContext(
      req.user,
      contextId,
      body,
    );
    return { context };
  }

  @Delete(':contextId/shares/:shareId')
  @Permission({
    name: 'admin:contexts:curate',
    description: 'Create and curate organizational contexts',
    resource: 'admin',
  })
  async revokeShare(
    @Param('contextId') contextId: string,
    @Param('shareId') shareId: string,
    @Request() req: { user: User },
  ) {
    return this.service.revokeShare(req.user, contextId, shareId);
  }
}
