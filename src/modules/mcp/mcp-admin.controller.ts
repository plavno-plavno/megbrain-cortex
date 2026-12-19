import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Put,
  Request,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, IsNull } from 'typeorm';
import { z } from 'zod';
import { AllConfigType } from '@config/config.type';
import { AuditService } from '@modules/audit/audit.service';
import { Session } from '@modules/session/entities/session.entity';
import { DynamicClientsService } from '@modules/sso/dynamic-clients.service';
import {
  AllowedRedirects,
  McpSettingsService,
} from '@modules/sso/mcp-settings.service';
import { MCP_CHANNEL, mcpResource } from '@modules/sso/mcp-resource';
import { User } from '@usersModule/entities/user.entity';
import { CapabilityPermission } from '@utils/decorators/capability-permission.decorator';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';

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

const Patch = z
  .object({
    enabled: z.boolean().optional(),
    allowedRedirects: AllowedRedirects.optional(),
  })
  .strict();

/**
 * "System settings → MCP access" (cortex-mcp-server, tasks 5.2, 1.2): server toggle, endpoint URL and
 * connection command, clients and their sessions, revocation. Permission `admin:mcp:use` is declared here: it
 * authorizes connecting to `/mcp`, not an individual route.
 */
@ApiBearerAuth()
@ApiTags('MCP access')
@CapabilityPermission({
  name: 'admin:mcp:use',
  description:
    'Connect to cortex from MCP clients (Claude) and act within own permissions',
  resource: 'admin',
})
@Controller({ path: 'admin/settings/mcp', version: '1' })
export class McpAdminController {
  constructor(
    private readonly config: ConfigService<AllConfigType>,
    private readonly settings: McpSettingsService,
    private readonly clients: DynamicClientsService,
    private readonly audit: AuditService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Get()
  @Permission(READ)
  async get() {
    const url = mcpResource(this.config);
    const clients = await this.clients.list();
    const sessions = clients.length
      ? await this.ds.getRepository(Session).find({
          where: {
            channel: MCP_CHANNEL,
            clientId: In(clients.map((c) => c.id)),
            deletedAt: IsNull(),
          },
          relations: { user: true },
          order: { createdAt: 'DESC' },
        })
      : [];
    return {
      enabled: await this.settings.enabled(),
      url,
      command: `claude mcp add --transport http megabrain-cortex ${url}`,
      allowedRedirects: await this.settings.allowedRedirects(),
      clients: clients.map((c) => ({
        id: c.id,
        name: c.name,
        redirectUris: c.redirectUris,
        createdAt: c.createdAt,
        lastUsedAt: c.lastUsedAt,
        revokedAt: c.revokedAt,
        sessions: sessions
          .filter((s) => s.clientId === c.id)
          .map((s) => ({
            id: s.id,
            user: { id: s.user.id, email: s.user.email },
            createdAt: s.createdAt,
            lastSeenAt: s.lastSeenAt ?? null,
          })),
      })),
    };
  }

  @Put()
  @Permission(EDIT)
  async set(@Body() body: unknown, @Request() req: { user: User }) {
    const p = Patch.safeParse(body);
    if (!p.success)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'invalid MCP settings',
        errors: p.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    const actor = userRef(req.user.id);
    if (p.data.enabled !== undefined)
      await this.settings.setEnabled(p.data.enabled, actor);
    if (p.data.allowedRedirects)
      await this.settings.setAllowedRedirects(p.data.allowedRedirects, actor);
    await this.audit.record(this.ds.manager, {
      actor,
      action: 'mcp.settings_set',
      subjectType: 'system_setting',
      subjectId: 'mcp',
      details: p.data,
    });
    return this.get();
  }

  /** Client revocation: new sign-ins and refreshes are rejected, and all client sessions are closed. */
  @Delete('clients/:id')
  @Permission(EDIT)
  async revokeClient(@Param('id') id: string, @Request() req: { user: User }) {
    const c = await this.clients.find(id);
    if (!c)
      throw new NotFoundException({
        code: 'client_not_found',
        message: `client ${id} not found`,
      });
    await this.clients.revoke(id);
    const closed = await this.ds
      .getRepository(Session)
      .softDelete({ clientId: id, channel: MCP_CHANNEL });
    await this.audit.record(this.ds.manager, {
      actor: userRef(req.user.id),
      action: 'mcp.client_revoked',
      subjectType: 'oauth_client',
      subjectId: id,
      details: { client: c.name, sessions: closed.affected ?? 0 },
    });
    return this.get();
  }

  @Delete('sessions/:id')
  @Permission(EDIT)
  async revokeSession(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
  ) {
    const s = await this.ds.getRepository(Session).findOne({
      where: { id, channel: MCP_CHANNEL },
      relations: { user: true },
    });
    if (!s)
      throw new NotFoundException({
        code: 'session_not_found',
        message: `MCP session ${id} not found`,
      });
    await this.ds.getRepository(Session).softDelete({ id });
    await this.audit.record(this.ds.manager, {
      actor: userRef(req.user.id),
      action: 'mcp.session_revoked',
      subjectType: 'oauth_client',
      subjectId: s.clientId ?? '',
      details: { session: id, user: userRef(s.user.id) },
    });
    return this.get();
  }
}
