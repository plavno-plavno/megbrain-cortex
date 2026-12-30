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
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Permission } from '@utils/decorators/permission.decorator';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import { AuthService } from '@modules/auth/auth.service';
import { User } from '@usersModule/entities/user.entity';
import { DevicesService, deviceView } from './devices.service';

class ReasonDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

/** Current user's devices: registration on sign-in and personal device list. */
@ApiBearerAuth()
@ApiTags('Devices')
@Controller({ path: 'me/devices', version: '1' })
export class MyDevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly auth: AuthService,
  ) {}

  /**
   * Device registration (task 10.1). The body is not validated by ValidationPipe: incomplete data
   * yields `400 invalid_request` in the client's format. Response: device session and its policy.
   */
  @Post()
  @HttpCode(200)
  async register(
    @Request() req: { user: User },
    @Body() body: Record<string, unknown>,
  ) {
    const { device, session } = await this.devices.register(
      req.user.id,
      body ?? {},
    );
    const tokens = await this.auth.getTokensData({
      user: req.user,
      sessionId: session.id,
      deviceId: device.deviceId,
      deviceRevokedAt: device.revokedAt,
    });
    return {
      device: { deviceId: device.deviceId, status: device.status },
      session: {
        access_token: tokens.token,
        refresh_token: tokens.refreshToken,
        token_type: 'Bearer',
        expires_in: Math.round((tokens.tokenExpires - Date.now()) / 1000),
      },
      policy: await this.devices.policyFor(req.user.id),
    };
  }

  /** A web session has no registered desktop and may only attach selected files. */
  @Get('upload-policy')
  async uploadPolicy(@Request() req: { user: User }) {
    const { uploadFileTypes } = await this.devices.policyFor(req.user.id);
    return { uploadFileTypes };
  }

  @Get()
  async mine(@Request() req: { user: User }) {
    const r = await this.devices.list({
      userId: req.user.id,
      page: 1,
      limit: 200,
    });
    return r;
  }
}

/** Client user devices for administrators and security officers (tasks 10.5, 10.6). */
@ApiBearerAuth()
@ApiTags('Devices')
@Controller({ path: 'devices', version: '1' })
export class DevicesAdminController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @Permission({
    name: 'admin:devices:read',
    description: 'View devices of users',
    resource: 'admin',
  })
  list(
    @Query('userId') userId: string | undefined,
    @Query('status') status: string | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ) {
    const uid = userId ? (parseUserRef(userId) ?? Number(userId)) : undefined;
    return this.devices.list({
      userId: uid,
      status,
      page,
      limit: Math.min(limit, 200),
    });
  }

  @Post(':deviceId/revoke')
  @HttpCode(200)
  @Permission({
    name: 'admin:devices:revoke',
    description: 'Revoke and restore devices',
    resource: 'admin',
  })
  revoke(
    @Param('deviceId') deviceId: string,
    @Body() dto: ReasonDto,
    @Request() req: { user: User },
  ) {
    return this.devices.revoke(deviceId, userRef(req.user.id), dto.reason);
  }

  @Post(':deviceId/restore')
  @HttpCode(200)
  @Permission({
    name: 'admin:devices:restore',
    description: 'Restore revoked devices',
    resource: 'admin',
  })
  restore(
    @Param('deviceId') deviceId: string,
    @Body() dto: ReasonDto,
    @Request() req: { user: User },
  ) {
    return this.devices.restore(deviceId, userRef(req.user.id), dto.reason);
  }
}

export { deviceView };
