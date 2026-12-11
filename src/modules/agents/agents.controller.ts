import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Request,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '@utils/decorators/permission.decorator';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import {
  CurrentAccount,
  Internal,
} from '@modules/technical-accounts/internal.decorator';
import { TechnicalAccount } from '@modules/technical-accounts/technical-account.entity';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { AgentsService, InvalidSpecError } from './agents.service';
import { assertNotReservedAgentId } from './platform/guards';

const UploadBody = z.object({
  spec: z.unknown(),
  title: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
});

const body = (raw: unknown) => {
  const r = UploadBody.safeParse(raw);
  if (!r.success || r.data.spec === undefined)
    throw new InternalError(
      400,
      'invalid_request',
      'body must be { spec, title?, description? }',
    );
  return r.data as { spec: unknown; title?: string; description?: string };
};

/** CI API (task 6.4): upload a version with a technical account on behalf of the author — the owner from the spec. */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/agents', version: VERSION_NEUTRAL })
export class CiAgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Post('versions')
  @HttpCode(201)
  @Internal('internal:agents:upload')
  async upload(@Body() raw: unknown, @CurrentAccount() a: TechnicalAccount) {
    const b = body(raw);
    const rawId =
      typeof (b.spec as { id?: unknown } | null)?.id === 'string'
        ? (b.spec as { id: string }).id
        : null;
    if (rawId) {
      assertNotReservedAgentId(rawId);
      await this.agents.assertMutableById(rawId);
    }
    const author = parseUserRef(
      String(
        (b.spec as { owner?: { createdBy?: unknown } } | null)?.owner
          ?.createdBy ?? '',
      ),
    );
    if (!author)
      throw new InvalidSpecError([
        {
          path: 'owner.createdBy',
          message: 'owner must be an active user (user:{id})',
        },
      ]);
    return this.agents.upload(b, author, `technical:${a.name}`);
  }
}

/** Internal catalog API for runtime (task 6.6; contract `AgentInfo`, `AgentVersionResponse`, `AvailableAgents`). */
@ApiTags('Internal')
@Controller({ path: 'internal/v1', version: VERSION_NEUTRAL })
export class InternalAgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get('agents/:agentId')
  @Internal('internal:runtime')
  async info(@Param('agentId') agentId: string) {
    const a = await this.agents.info(agentId);
    if (!a) throw new InternalError(404, 'not_found', 'agent not found');
    return a;
  }

  /** Spec is returned as a raw string as stored: repeated reads are byte-for-byte identical. */
  @Get('agents/:agentId/versions/:version')
  @Internal('internal:runtime')
  @Header('content-type', 'application/json; charset=utf-8')
  async version(
    @Param('agentId') agentId: string,
    @Param('version', ParseIntPipe) version: number,
  ): Promise<string> {
    const spec = await this.agents.versionSpec(agentId, version);
    if (spec === null)
      throw new InternalError(404, 'version_not_found', 'version not found');
    return `{"agentId":${JSON.stringify(agentId)},"version":${version},"spec":${spec}}`;
  }

  @Get('users/:userId/agents')
  @Internal('internal:runtime')
  async available(@Param('userId') userId: string) {
    const id = parseUserRef(userId);
    if (!id) throw new InternalError(404, 'not_found', 'user not found');
    return this.agents.availableTo(id);
  }
}

/** Catalog for admin and author (tasks 6.4, 6.5). */
@ApiBearerAuth()
@ApiTags('Agents')
@Controller({ path: 'agents', version: '1' })
export class AgentsAdminController {
  constructor(private readonly agents: AgentsService) {}

  @Get()
  @Permission({
    name: 'admin:agents:read',
    description: 'View agents catalog',
    resource: 'admin',
  })
  async list() {
    return (await this.agents.list()).map((a) => ({
      id: a.id,
      title: a.title,
      description: a.description,
      owner: a.owner ? userRef(a.owner.id) : 'platform',
      origin: a.origin,
      kind: a.kind,
      source: a.source,
      status: a.status,
      currentVersion: a.currentVersion,
      createdAt: a.createdAt,
    }));
  }

  @Get(':agentId')
  @Permission({
    name: 'admin:agents:read',
    description: 'View agents catalog',
    resource: 'admin',
  })
  async get(@Param('agentId') agentId: string) {
    const a = (await this.agents.list()).find((x) => x.id === agentId);
    if (!a) throw new NotFoundException({ code: 'not_found' });
    return {
      id: a.id,
      title: a.title,
      description: a.description,
      owner: a.owner ? userRef(a.owner.id) : 'platform',
      origin: a.origin,
      kind: a.kind,
      source: a.source,
      status: a.status,
      currentVersion: a.currentVersion,
      versions: await this.agents.versions(agentId),
    };
  }

  @Get(':agentId/versions/:version')
  @Permission({
    name: 'admin:agents:read',
    description: 'View agents catalog',
    resource: 'admin',
  })
  @Header('content-type', 'application/json; charset=utf-8')
  async spec(
    @Param('agentId') agentId: string,
    @Param('version', ParseIntPipe) version: number,
  ): Promise<string> {
    const spec = await this.agents.versionSpec(agentId, version);
    if (spec === null)
      throw new NotFoundException({ code: 'version_not_found' });
    return spec;
  }

  @Post('versions')
  @Permission({
    name: 'admin:agents:upload',
    description: 'Upload agent versions',
    resource: 'admin',
  })
  upload(@Body() raw: unknown, @Request() req: { user: User }) {
    return this.agents.upload(body(raw), req.user.id, userRef(req.user.id));
  }

  /** Version is immutable: edits require a new version (and system agents return 403 system_agent_immutable). */
  @Put(':agentId/versions/:version')
  @Patch(':agentId/versions/:version')
  @Permission({
    name: 'admin:agents:upload',
    description: 'Upload agent versions',
    resource: 'admin',
  })
  async immutable(@Param('agentId') agentId: string): Promise<never> {
    await this.agents.assertMutableById(agentId);
    throw new ConflictException({
      code: 'version_immutable',
      message: 'agent versions are immutable: upload a new version',
    });
  }

  @Post(':agentId/versions/:version/publish')
  @HttpCode(200)
  @Permission({
    name: 'admin:agents:publish',
    description: 'Publish agent versions',
    resource: 'admin',
  })
  async publish(
    @Param('agentId') agentId: string,
    @Param('version', ParseIntPipe) version: number,
    @Request() req: { user: User },
  ) {
    const a = await this.agents.publish(agentId, version, req.user.id);
    return { id: a.id, currentVersion: a.currentVersion };
  }

  @Delete(':agentId')
  @Permission({
    name: 'admin:agents:delete',
    description: 'Delete agents from the catalog',
    resource: 'admin',
  })
  remove(
    @Param('agentId') agentId: string,
    @Body() body: { reason?: unknown } | undefined,
    @Request() req: { user: User },
  ) {
    const reason =
      typeof body?.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 500)
        : null;
    return this.agents.remove(agentId, userRef(req.user.id), reason);
  }
}
