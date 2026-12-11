import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsString } from 'class-validator';
import { Permission } from '@utils/decorators/permission.decorator';
import { AuthzService } from './authz.service';

class SetGrantsDto {
  @IsArray()
  @IsString({ each: true })
  permissions: string[];
}

/** Role `resource:action[:qualifier]` permissions — administrative operation. */
@ApiBearerAuth()
@ApiTags('Authz')
@Controller({ path: 'roles/:roleId/grants', version: '1' })
export class AuthzController {
  constructor(private readonly authz: AuthzService) {}

  @Get()
  @Permission({
    name: 'admin:roles:read',
    description: 'View role grants',
    resource: 'admin',
  })
  async get(@Param('roleId', ParseIntPipe) roleId: number) {
    return { permissions: await this.authz.permissionsOfRole(roleId) };
  }

  @Put()
  @Permission({
    name: 'admin:roles:write',
    description: 'Change role grants',
    resource: 'admin',
  })
  async set(
    @Param('roleId', ParseIntPipe) roleId: number,
    @Body() dto: SetGrantsDto,
  ) {
    return {
      permissions: await this.authz.setRolePermissions(roleId, dto.permissions),
    };
  }
}
