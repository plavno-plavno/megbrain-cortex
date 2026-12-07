import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CreatePermissionDto } from './dto/create-permission.dto';
import { UpdatePermissionDto } from './dto/update-permission.dto';
import { PermissionsService } from './permissions.service';
import { PermissionEntity } from './entities/permission.entity';
import { ControllerBase } from '@utils/controllerBase';
import { DeleteRecordResponseDto } from '@utils/dto/delete-record-response.dto';
import { FixedPaginationResultType } from '@utils/types/fixed-pagination-result.type';
import { FixedResultType } from '@utils/types/fixed-result.type';
import { Permission } from '@utils/decorators/permission.decorator';

@ApiTags('Permissions')
@Controller({
  path: 'permissions',
  version: '1',
})
@ApiBearerAuth()
export class PermissionsController extends ControllerBase<PermissionsService> {
  constructor(private readonly permissionsService: PermissionsService) {
    super(permissionsService);
  }

  @Permission({
    name: 'admin:permissions:create',
    description: 'Create new permissions in the system',
    resource: 'permission',
  })
  @ApiOperation({ description: 'Create Permission' })
  @Post()
  create(
    @Body()
    createPermissionDto: CreatePermissionDto,
  ): Promise<PermissionEntity> {
    return this.permissionsService.create(createPermissionDto);
  }

  @Permission({
    name: 'admin:permissions:read',
    description: 'View paginated list of all permissions',
    resource: 'permission',
  })
  @Get()
  async findAll(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ): Promise<FixedPaginationResultType<PermissionEntity>> {
    return await this.findAllHelper(page, limit, { id: 'DESC' });
  }

  @Permission({
    name: 'admin:permissions:resources',
    description: 'admin:permissions:resources',
    resource: 'permission',
  })
  @Get('/resources')
  async findAllResources(): Promise<FixedResultType<string>> {
    return {
      data: await this.permissionsService.findResources(),
    };
  }

  @Permission({
    name: 'admin:permissions:read-one',
    description: 'Retrieve specific permission by ID',
    resource: 'permission',
  })
  @Get(':id')
  async findOne(
    @Param('id', ParseIntPipe)
    id: number,
  ): Promise<PermissionEntity> {
    return this.permissionsService.findById(id);
  }

  @Permission({
    name: 'admin:permissions:update',
    description: 'Update existing permission information',
    resource: 'permission',
  })
  @Put(':id')
  update(
    @Param('id', ParseIntPipe)
    id: number,
    @Body()
    updatePermissionDto: UpdatePermissionDto,
  ): Promise<PermissionEntity> {
    return this.permissionsService.update(id, updatePermissionDto);
  }

  @Permission({
    name: 'admin:permissions:delete',
    description: 'Remove permission from the system',
    resource: 'permission',
  })
  @Delete(':id')
  remove(
    @Param('id', ParseIntPipe)
    id: number,
  ): Promise<DeleteRecordResponseDto> {
    return this.permissionsService.remove(id);
  }
}
