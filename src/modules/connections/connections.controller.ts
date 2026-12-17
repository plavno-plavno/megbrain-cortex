import {
  Delete,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
  Request,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { Connection } from './connection.entity';
import { ConnectionsService, CreateConnection } from './connections.service';
import { DatabaseWizardService } from './database-wizard.service';
import { McpWizardService } from './mcp-wizard.service';
import { McpCatalogService } from './catalog/mcp-catalog.service';
import { TOOLBOX_ENGINES } from './toolbox-engines';

/** Entry view for the admin API: includes the secret reference, while the value is absent and cannot exist — it is not in the database. */
const view = (c: Connection) => ({
  id: c.id,
  title: c.title,
  url: c.url,
  transport: c.transport,
  kind: c.kind,
  engine: c.engine,
  auth:
    c.authMode === 'service_account'
      ? { mode: c.authMode, secretRef: c.secretRef }
      : { mode: c.authMode },
  status: c.status,
  toolsRefreshedAt: c.toolsRefreshedAt,
  lastError: c.lastError,
  createdAt: c.createdAt,
});

/** Connection registry for the client administrator (connection-registry; tasks 5.1–5.4). */
@ApiBearerAuth()
@ApiTags('Connections')
@Controller({ path: 'connections', version: '1' })
export class ConnectionsAdminController {
  constructor(
    private readonly connections: ConnectionsService,
    private readonly wizard: DatabaseWizardService,
    private readonly mcpWizard: McpWizardService,
    private readonly catalog: McpCatalogService,
  ) {}

  /** MCP server catalog (official MCP registry): search. */
  @Get('catalog')
  @Permission({
    name: 'admin:connections:read',
    description: 'View MCP connections and their tools',
    resource: 'admin',
  })
  async catalogSearch(
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('category') category?: string,
    @Query('official') official?: string,
  ) {
    const lim = Math.min(Math.max(parseInt(limit ?? '30', 10) || 30, 1), 100);
    const off = Math.max(parseInt(offset ?? '0', 10) || 0, 0);
    const r = await this.catalog.search((q ?? '').slice(0, 200), lim, off, {
      category: /^[a-z]{2,20}$/.test(category ?? '') ? category : undefined,
      official:
        official === 'true' ? true : official === 'false' ? false : undefined,
    });
    return {
      total: r.total,
      facets: r.facets,
      data: r.data.map(({ iconUrl, ...e }) => ({ ...e, hasIcon: !!iconUrl })),
      status: await this.catalog.status(),
    };
  }

  /** Catalog server icon — proxied via cortex: the console does not access third-party sites. */
  @Get('catalog/:entry/icon')
  @Permission({
    name: 'admin:connections:read',
    description: 'View MCP connections and their tools',
    resource: 'admin',
  })
  async catalogIcon(@Param('entry') entry: string, @Res() res: FastifyReply) {
    const icon = /^\d{1,10}$/.test(entry)
      ? await this.catalog.icon(Number(entry))
      : null;
    if (!icon) return res.status(404).send({ code: 'not_found' });
    return (
      res
        .header('content-type', icon.type)
        .header('cache-control', 'private, max-age=86400')
        .header('x-content-type-options', 'nosniff')
        // SVG is rendered as an image only: embedded scripts are not executed.
        .header(
          'content-security-policy',
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        )
        .send(icon.body)
    );
  }

  /** Reload the catalog from the MCP registry (in background; progress is in `status`). */
  @Post('catalog/refresh')
  @HttpCode(202)
  @Permission({
    name: 'admin:connections:create',
    description: 'Create MCP connections',
    resource: 'admin',
  })
  async catalogRefresh(@Request() req: { user: User }) {
    void this.catalog.refresh(userRef(req.user.id));
    return this.catalog.status();
  }

  /** MCP connection wizard (from catalog or manual): key stored in vault, tools verified. */
  @Post('mcp')
  @HttpCode(201)
  @Permission({
    name: 'admin:connections:create',
    description: 'Create MCP connections',
    resource: 'admin',
  })
  createMcp(@Body() body: unknown, @Request() req: { user: User }) {
    return this.mcpWizard.create(body, userRef(req.user.id));
  }

  /** Database engines supported by the connection wizard and their fields. */
  @Get('databases/engines')
  @Permission({
    name: 'admin:connections:create',
    description: 'Create MCP connections',
    resource: 'admin',
  })
  engines() {
    return {
      engines: Object.fromEntries(
        Object.entries(TOOLBOX_ENGINES).map(([k, e]) => [
          k,
          { fields: e.fields, required: e.required, port: e.port ?? null },
        ]),
      ),
    };
  }

  /** Database connection wizard via MCP Toolbox: password stored in vault, omitted from response. */
  @Post('databases')
  @HttpCode(201)
  @Permission({
    name: 'admin:connections:create',
    description: 'Create MCP connections',
    resource: 'admin',
  })
  createDatabase(@Body() body: unknown, @Request() req: { user: User }) {
    return this.wizard.create(body, userRef(req.user.id));
  }

  /** Database connection parameters from the MCP Toolbox directory (without passwords). */
  @Get(':id/database')
  @Permission({
    name: 'admin:connections:read',
    description: 'View MCP connections and their tools',
    resource: 'admin',
  })
  database(@Param('id') id: string) {
    return this.wizard.describe(id);
  }

  /** New database connection parameters: verify in toolbox, then update file; password stored in vault. */
  @Put(':id/database')
  @Permission({
    name: 'admin:connections:update',
    description: 'Refresh tools and assign risk classes of MCP connections',
    resource: 'admin',
  })
  updateDatabase(
    @Param('id') id: string,
    @Body() body: unknown,
    @Request() req: { user: User },
  ) {
    return this.wizard.update(id, body, userRef(req.user.id));
  }

  @Post()
  @Permission({
    name: 'admin:connections:create',
    description: 'Create MCP connections',
    resource: 'admin',
  })
  async create(@Body() body: unknown, @Request() req: { user: User }) {
    const r = CreateConnection.safeParse(body);
    if (!r.success)
      // Error message without field values: the body might contain a secret.
      throw new BadRequestException({
        code: 'invalid_connection',
        message: r.error.issues
          .map((i) => `${i.path.join('.') || '(body)'}: ${i.code}`)
          .join('; '),
      });
    return view(await this.connections.create(r.data, userRef(req.user.id)));
  }

  @Get()
  @Permission({
    name: 'admin:connections:read',
    description: 'View MCP connections and their tools',
    resource: 'admin',
  })
  async list() {
    return (await this.connections.list()).map(view);
  }

  @Get(':id')
  @Permission({
    name: 'admin:connections:read',
    description: 'View MCP connections and their tools',
    resource: 'admin',
  })
  async get(@Param('id') id: string) {
    const c = await this.connections.get(id);
    return { ...view(c), tools: await this.connections.tools(id) };
  }

  @Post(':id/tools/refresh')
  @HttpCode(200)
  @Permission({
    name: 'admin:connections:update',
    description: 'Refresh tools and assign risk classes of MCP connections',
    resource: 'admin',
  })
  refresh(@Param('id') id: string, @Request() req: { user: User }) {
    return this.connections.refreshTools(id, userRef(req.user.id));
  }

  @Delete(':id')
  @Permission({
    name: 'admin:connections:delete',
    description: 'Delete MCP connections and database connections',
    resource: 'admin',
  })
  async remove(
    @Param('id') id: string,
    @Body() body: { reason?: unknown },
    @Request() req: { user: User },
  ) {
    const reason =
      typeof body?.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 500)
        : null;
    const r = await this.connections.remove(id, userRef(req.user.id), reason);
    // Wizard-created connection: remove its file from toolbox and password from vault.
    await this.wizard.cleanup(id);
    return r;
  }

  @Put(':id/risk-class')
  @Permission({
    name: 'admin:connections:update',
    description: 'Refresh tools and assign risk classes of MCP connections',
    resource: 'admin',
  })
  setRiskAll(
    @Param('id') id: string,
    @Body() body: { riskClass?: unknown },
    @Request() req: { user: User },
  ) {
    return this.connections.setRiskClassAll(
      id,
      body?.riskClass,
      userRef(req.user.id),
    );
  }

  @Put(':id/tools/:tool/risk-class')
  @Permission({
    name: 'admin:connections:update',
    description: 'Refresh tools and assign risk classes of MCP connections',
    resource: 'admin',
  })
  setRisk(
    @Param('id') id: string,
    @Param('tool') tool: string,
    @Body() body: { riskClass?: unknown },
    @Request() req: { user: User },
  ) {
    return this.connections.setRiskClass(
      id,
      tool,
      body?.riskClass,
      userRef(req.user.id),
    );
  }
}

/** Connection data for runtime (`ConnectionInfo`; task 5.5 + stage 4 DB catalog registry). */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/connections', version: VERSION_NEUTRAL })
export class InternalConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  /** Open database connections metadata for runtime semantic catalog introspection (MUST precede `:connectionId`). */
  @Get('databases')
  @Internal('internal:runtime')
  listOpenDatabases() {
    return this.connections.listOpenDatabases();
  }

  @Get(':connectionId')
  @Internal('internal:runtime')
  async get(@Param('connectionId') connectionId: string) {
    const id = connectionId.startsWith('mcp:') ? connectionId.slice(4) : null;
    const c = id ? await this.connections.get(id).catch(() => null) : null;
    if (!c) throw new InternalError(404, 'not_found', 'connection not found');
    return this.connections.info(c);
  }
}
