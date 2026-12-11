import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Request,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import { ShutdownService } from './shutdown.service';

const reasonOf = (b: { reason?: unknown } | undefined): string | null =>
  typeof b?.reason === 'string' && b.reason.trim()
    ? b.reason.trim().slice(0, 1000)
    : null;
type Req = { user: User };

/** Emergency shutdown (emergency-shutdown; tasks 9.2–9.3a). Re-enabled by whoever has permission to disable. */
@ApiBearerAuth()
@ApiTags('Emergency shutdown')
@Controller({ version: '1' })
export class ShutdownController {
  constructor(private readonly shutdown: ShutdownService) {}

  @Post('users/:id/disable')
  @HttpCode(200)
  @Permission({
    name: 'admin:users:disable',
    description: 'Disable and enable users',
    resource: 'admin',
  })
  disableUser(
    @Param('id', ParseIntPipe) id: number,
    @Body() b: { reason?: unknown },
    @Request() r: Req,
  ) {
    return this.shutdown.disableUser(id, userRef(r.user.id), reasonOf(b));
  }

  @Post('users/:id/enable')
  @HttpCode(200)
  @Permission({
    name: 'admin:users:disable',
    description: 'Disable and enable users',
    resource: 'admin',
  })
  enableUser(
    @Param('id', ParseIntPipe) id: number,
    @Body() b: { reason?: unknown },
    @Request() r: Req,
  ) {
    return this.shutdown.enableUser(id, userRef(r.user.id), reasonOf(b));
  }

  @Post('agents/:agentId/stop')
  @HttpCode(200)
  @Permission({
    name: 'admin:agents:stop',
    description: 'Stop and resume agents',
    resource: 'admin',
  })
  stopAgent(
    @Param('agentId') agentId: string,
    @Body() b: { reason?: unknown },
    @Request() r: Req,
  ) {
    return this.shutdown.setAgentStatus(
      agentId,
      true,
      userRef(r.user.id),
      reasonOf(b),
    );
  }

  @Post('agents/:agentId/resume')
  @HttpCode(200)
  @Permission({
    name: 'admin:agents:stop',
    description: 'Stop and resume agents',
    resource: 'admin',
  })
  resumeAgent(
    @Param('agentId') agentId: string,
    @Body() b: { reason?: unknown },
    @Request() r: Req,
  ) {
    return this.shutdown.setAgentStatus(
      agentId,
      false,
      userRef(r.user.id),
      reasonOf(b),
    );
  }

  @Post('connections/:id/close')
  @HttpCode(200)
  @Permission({
    name: 'admin:connections:close',
    description: 'Close and reopen MCP connections',
    resource: 'admin',
  })
  closeConnection(
    @Param('id') id: string,
    @Body() b: { reason?: unknown },
    @Request() r: Req,
  ) {
    return this.shutdown.setConnectionStatus(
      id,
      true,
      userRef(r.user.id),
      reasonOf(b),
    );
  }

  @Post('connections/:id/open')
  @HttpCode(200)
  @Permission({
    name: 'admin:connections:close',
    description: 'Close and reopen MCP connections',
    resource: 'admin',
  })
  openConnection(
    @Param('id') id: string,
    @Body() b: { reason?: unknown },
    @Request() r: Req,
  ) {
    return this.shutdown.setConnectionStatus(
      id,
      false,
      userRef(r.user.id),
      reasonOf(b),
    );
  }
}
