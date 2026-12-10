import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Request,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CreateRoleDto } from '@rolesModule/dto/create-role.dto';
import { UpdateRoleDto } from '@rolesModule/dto/update-role.dto';
import { RolesService } from '@rolesModule/roles.service';
import { FixedPaginationResultType } from '@utils/types/fixed-pagination-result.type';
import { ControllerBase } from '@utils/controllerBase';
import { RoleEntity } from '@rolesModule/entities/role.entity';
import { DeleteRecordResponseDto } from '@utils/dto/delete-record-response.dto';
import { Permission } from '@utils/decorators/permission.decorator';
import { User } from '@usersModule/entities/user.entity';
import { userRef } from '@utils/ids/external-id';

@ApiTags('Roles')
@ApiBearerAuth()
@Controller({
  path: 'roles',
  version: '1',
})
export class RolesController extends ControllerBase<RolesService> {
  constructor(private readonly rolesService: RolesService) {
    super(rolesService);
  }

  @Permission({
    name: 'admin:roles:create',
    description: 'Create new roles in the system',
    resource: 'role',
  })
  @Post()
  create(
    @Body()
    createRoleDto: CreateRoleDto,
  ): Promise<RoleEntity> {
    return this.rolesService.create(createRoleDto);
  }

  @Permission({
    name: 'admin:roles:list',
    description: 'View paginated list of all roles',
    resource: 'role',
  })
  @Get()
  async findAll(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ): Promise<FixedPaginationResultType<RoleEntity>> {
    return await this.findAllHelper(page, limit, { id: 'ASC' });
  }

  @Permission({
    name: 'admin:roles:read-one',
    description: 'Retrieve specific role by ID',
    resource: 'role',
  })
  @Get(':id')
  async findOne(@Param('id', ParseIntPipe) id: number): Promise<RoleEntity> {
    const role = await this.rolesService._findOne(id);
    if (!role) {
      throw new NotFoundException();
    }
    return role;
  }

  @Permission({
    name: 'admin:roles:update',
    description: 'Update existing role information',
    resource: 'role',
  })
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    updateRoleDto: UpdateRoleDto,
  ): Promise<RoleEntity> {
    return this.rolesService.update(id, updateRoleDto);
  }

  @Permission({
    name: 'admin:roles:delete',
    description: 'Remove role from the system',
    resource: 'role',
  })
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    description: '',
  })
  @ApiResponse({
    status: 200,
    description: '',
    type: DeleteRecordResponseDto,
  })
  remove(
    @Param('id', ParseIntPipe) id: number,
    @Body() body?: { reason?: unknown },
    @Request() req?: { user?: User },
  ): Promise<DeleteRecordResponseDto> {
    const reason =
      typeof body?.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 500)
        : null;
    const actor = req?.user?.id ? userRef(req.user.id) : 'system';
    return this.rolesService.remove(id, actor, reason);
  }
}
