import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Request,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@utils/decorators/permission.decorator';
import { hasPermission } from '@utils/has-permission';
import { User } from '@usersModule/entities/user.entity';
import { BuilderService, type DraftInput } from './builder.service';
import { BuilderAssistantService } from './builder-assistant.service';

const READ = {
  name: 'admin:agents:read',
  description: 'View agents catalog',
  resource: 'admin',
};
const EDIT = {
  name: 'admin:agents:edit',
  description: 'Create agents and edit drafts in the builder',
  resource: 'admin',
};
const PUBLISH = {
  name: 'admin:agents:publish',
  description: 'Publish agent versions',
  resource: 'admin',
};

/** Agent builder (change agent-builder): drafts, validation, diff, publish, rollback. */
@ApiBearerAuth()
@ApiTags('Agent builder')
@Controller({ path: 'admin/agents', version: '1' })
export class BuilderController {
  constructor(
    private readonly builder: BuilderService,
    private readonly assistant: BuilderAssistantService,
  ) {}

  @Get('builder/catalog')
  @Permission(READ)
  catalog(@Request() req: { user: User }) {
    return this.builder.catalog(req.user.id);
  }

  @Get('builder/suggest-id')
  @Permission(EDIT)
  suggestId(@Query('title') title = '') {
    return this.builder.suggestId(title);
  }

  @Post()
  @Permission(EDIT)
  create(
    @Body() b: { title: string; id?: string; owner?: string },
    @Request() req: { user: User },
  ) {
    return this.builder.create(b ?? { title: '' }, req.user.id);
  }

  @Get(':agentId/builder')
  @Permission(READ)
  summary(@Param('agentId') agentId: string) {
    return this.builder.summary(agentId);
  }

  @Get(':agentId/draft')
  @Permission(READ)
  async draft(@Param('agentId') agentId: string) {
    const d = await this.builder.getDraft(agentId);
    if (!d)
      throw new NotFoundException({
        code: 'draft_not_found',
        message: 'no draft',
      });
    return d;
  }

  /** Get the draft or create it from the active version; a second draft is not created. */
  @Post(':agentId/draft')
  @HttpCode(200)
  @Permission(EDIT)
  open(@Param('agentId') agentId: string, @Request() req: { user: User }) {
    return this.builder.openDraft(agentId, req.user.id);
  }

  @Put(':agentId/draft')
  @Permission(EDIT)
  save(
    @Param('agentId') agentId: string,
    @Body() b: DraftInput,
    @Request() req: { user: User },
  ) {
    return this.builder.saveDraft(agentId, b, req.user.id);
  }

  /** Builder assistant step: the model proposes form edits, the UI applies them and sends the next step. */
  @Post(':agentId/draft/assist')
  @HttpCode(200)
  @Permission(EDIT)
  assist(
    @Param('agentId') agentId: string,
    @Body() body: unknown,
    @Request() req: { user: User },
  ) {
    return this.assistant.step(agentId, body, req.user.id);
  }

  /** Assistant conversation is persisted: each admin has their own per agent. */
  @Get(':agentId/draft/assist/history')
  @Permission(EDIT)
  assistHistory(
    @Param('agentId') agentId: string,
    @Request() req: { user: User },
  ) {
    return this.assistant.history(agentId, req.user.id);
  }

  @Put(':agentId/draft/assist/history')
  @Permission(EDIT)
  saveAssistHistory(
    @Param('agentId') agentId: string,
    @Body() body: unknown,
    @Request() req: { user: User },
  ) {
    return this.assistant.saveHistory(agentId, body, req.user.id);
  }

  @Post(':agentId/draft/validate')
  @HttpCode(200)
  @Permission(EDIT)
  validate(@Param('agentId') agentId: string, @Request() req: { user: User }) {
    return this.builder.validateDraft(
      agentId,
      req.user.id,
      hasPermission(req.user, PUBLISH.name),
    );
  }

  @Get(':agentId/draft/diff')
  @Permission(READ)
  diff(@Param('agentId') agentId: string) {
    return this.builder.draftDiff(agentId);
  }

  @Get(':agentId/draft/spec')
  @Permission(READ)
  @Header('content-type', 'application/json; charset=utf-8')
  spec(@Param('agentId') agentId: string): Promise<string> {
    return this.builder.draftSpecText(agentId);
  }

  @Get(':agentId/versions/:version/diff')
  @Permission(READ)
  versionDiff(
    @Param('agentId') agentId: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.builder.versionDiff(agentId, version);
  }

  @Get(':agentId/versions/:version/content')
  @Permission(READ)
  versionContent(
    @Param('agentId') agentId: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.builder.versionContent(agentId, version);
  }

  @Post(':agentId/draft/submit-job')
  @HttpCode(200)
  @Permission(EDIT)
  submitJob(
    @Param('agentId') agentId: string,
    @Body() b: { note?: string; revision?: number },
    @Request() req: { user: User },
  ) {
    return this.builder.publish(agentId, b ?? {}, req.user.id, 'submitJob');
  }

  @Post(':agentId/draft/publish')
  @HttpCode(200)
  @Permission(PUBLISH)
  publish(
    @Param('agentId') agentId: string,
    @Body() b: { note?: string; revision?: number },
    @Request() req: { user: User },
  ) {
    return this.builder.publish(agentId, b ?? {}, req.user.id);
  }

  @Post(':agentId/draft/reject')
  @HttpCode(200)
  @Permission(PUBLISH)
  reject(
    @Param('agentId') agentId: string,
    @Body() b: { reason?: string },
    @Request() req: { user: User },
  ) {
    return this.builder.reject(agentId, b?.reason ?? '', req.user.id);
  }

  @Post(':agentId/rollback')
  @HttpCode(200)
  @Permission(PUBLISH)
  rollback(
    @Param('agentId') agentId: string,
    @Body() b: { version?: number; reason?: string },
    @Request() req: { user: User },
  ) {
    return this.builder.rollback(
      agentId,
      Number(b?.version),
      b?.reason ?? '',
      req.user.id,
    );
  }

  /** "Move to builder" for a CI-managed agent. */
  @Post(':agentId/adopt')
  @HttpCode(200)
  @Permission(EDIT)
  adopt(@Param('agentId') agentId: string, @Request() req: { user: User }) {
    return this.builder.adopt(agentId, req.user.id);
  }
}
