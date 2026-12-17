import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Request,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { LlmConnection } from './llm-connection.entity';
import { LLM_DEFAULT_URL, LlmService } from './llm.service';

const READ = {
  name: 'admin:settings:read',
  description: 'View system settings',
  resource: 'admin',
};
const EDIT = {
  name: 'admin:settings:edit',
  description: 'Change system settings (LLM connections)',
  resource: 'admin',
};

/** Admin API view: whether a key exists is exposed, never the key itself (it is not in the database). */
const view = (c: LlmConnection) => ({
  id: c.id,
  title: c.title,
  kind: c.kind,
  baseUrl: c.baseUrl,
  hasKey: !!c.secretRef,
  models: c.models,
  defaultModel: c.defaultModel,
  isDefault: c.isDefault,
  status: c.status,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

/** System settings → LLM connections. */
@ApiBearerAuth()
@ApiTags('Settings')
@Controller({ path: 'admin/settings/llm', version: '1' })
export class LlmAdminController {
  constructor(private readonly llm: LlmService) {}

  @Get()
  @Permission(READ)
  async list() {
    return {
      items: (await this.llm.list()).map(view),
      defaults: LLM_DEFAULT_URL,
    };
  }

  @Post()
  @Permission(EDIT)
  async create(@Body() body: unknown, @Request() req: { user: User }) {
    return view(await this.llm.create(body, userRef(req.user.id)));
  }

  /** Pre-save or saved connection check: reachability and model list. */
  @Post('probe')
  @HttpCode(200)
  @Permission(EDIT)
  probe(@Body() body: unknown) {
    return this.llm.probe(body);
  }

  @Get('engines')
  @Permission(READ)
  engines() {
    return this.llm.engines();
  }

  @Put('engines')
  @Permission(EDIT)
  setEngines(@Body() body: unknown, @Request() req: { user: User }) {
    return this.llm.setEngines(body, userRef(req.user.id));
  }

  /** Built-in cortex assistant model (agent builder). */
  @Get('harness')
  @Permission(READ)
  harness() {
    return this.llm.harnessModel();
  }

  @Put('harness')
  @Permission(EDIT)
  setHarness(@Body() body: unknown, @Request() req: { user: User }) {
    return this.llm.setHarnessModel(body, userRef(req.user.id));
  }

  /** Embedding model settings for Space Context hybrid search (`embedding-model-settings`). */
  @Get('embedding')
  @Permission(READ)
  embedding() {
    return this.llm.getEmbeddingModel();
  }

  @Put('embedding')
  @Permission(EDIT)
  setEmbedding(@Body() body: unknown, @Request() req: { user: User }) {
    return this.llm.setEmbeddingModel(body, userRef(req.user.id));
  }

  @Post('embedding/probe')
  @HttpCode(200)
  @Permission(EDIT)
  probeEmbedding(@Body() body: unknown) {
    return this.llm.probeEmbedding(body);
  }

  /** Cross-encoder reranker model settings (`reranker-model-settings`, Stage 5). */
  @Get('reranker')
  @Permission(READ)
  reranker() {
    return this.llm.getRerankerModel();
  }

  @Put('reranker')
  @Permission(EDIT)
  setReranker(@Body() body: unknown, @Request() req: { user: User }) {
    return this.llm.setRerankerModel(body, userRef(req.user.id));
  }

  @Post('reranker/probe')
  @HttpCode(200)
  @Permission(EDIT)
  probeReranker(@Body() body: unknown) {
    return this.llm.probeReranker(body);
  }

  @Patch(':id')
  @Permission(EDIT)
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Request() req: { user: User },
  ) {
    return view(await this.llm.update(id, body, userRef(req.user.id)));
  }

  @Delete(':id')
  @HttpCode(204)
  @Permission(EDIT)
  async remove(@Param('id') id: string, @Request() req: { user: User }) {
    await this.llm.remove(id, userRef(req.user.id));
  }
}

/** LLM connections for runtime (`LlmConnections`): vault key references only, no secret values. */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/llm-connections', version: VERSION_NEUTRAL })
export class InternalLlmController {
  constructor(private readonly llm: LlmService) {}

  @Get('engines')
  @Internal('internal:runtime')
  engines() {
    return this.llm.engines();
  }

  @Get('embedding')
  @Internal('internal:runtime')
  embedding() {
    return this.llm.getInternalEmbeddingConfig();
  }

  @Get('reranker')
  @Internal('internal:runtime')
  reranker() {
    return this.llm.getInternalRerankerConfig();
  }

  @Get()
  @Internal('internal:runtime')
  async list() {
    return {
      connections: (await this.llm.list()).map((c) => this.llm.info(c)),
    };
  }
}
