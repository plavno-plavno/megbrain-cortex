import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Request,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@utils/decorators/permission.decorator';
import { User } from '@usersModule/entities/user.entity';
import { DepartmentsAdminService } from './departments-admin.service';

/** Дерево департаментов и роли департамента для консоли и MCP (org-structure; задачи 1.3, 1.4). */
@ApiBearerAuth()
@ApiTags('Departments')
@Controller({ path: 'admin/departments', version: '1' })
export class DepartmentsAdminController {
  constructor(private readonly departments: DepartmentsAdminService) {}

  @Get('tree')
  @Permission({
    name: 'admin:departments:read',
    description: 'View departments',
    resource: 'admin',
  })
  async tree(@Query('archived') archived?: string) {
    return {
      data: await this.departments.tree({ archived: archived === 'true' }),
    };
  }

  @Get(':id')
  @Permission({
    name: 'admin:departments:read',
    description: 'View departments',
    resource: 'admin',
  })
  card(@Param('id', ParseIntPipe) id: number) {
    return this.departments.card(id);
  }

  @Post()
  @Permission({
    name: 'admin:departments:create',
    description: 'Create departments',
    resource: 'admin',
  })
  async create(
    @Body() b: { name?: unknown; parentId?: unknown },
    @Request() req: { user: User },
  ) {
    const d = await this.departments.create(b ?? {}, req.user.id);
    return this.departments.card(d.id);
  }

  @Patch(':id')
  @Permission({
    name: 'admin:departments:update',
    description: 'Rename and move departments',
    resource: 'admin',
  })
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() b: { name?: unknown; parentId?: unknown },
    @Request() req: { user: User },
  ) {
    await this.departments.update(id, b ?? {}, req.user.id);
    return this.departments.card(id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permission({
    name: 'admin:departments:delete',
    description: 'Delete departments',
    resource: 'admin',
  })
  async remove(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
  ) {
    await this.departments.remove(id, req.user.id);
  }

  /** Роли департамента: действуют для всех его сотрудников и сотрудников вложенных департаментов. */
  @Put(':id/roles')
  @Permission({
    name: 'admin:roles:write',
    description: 'Change role grants',
    resource: 'admin',
  })
  async setRoles(
    @Param('id', ParseIntPipe) id: number,
    @Body() b: { roleIds?: unknown },
    @Request() req: { user: User },
  ) {
    await this.departments.setRoles(id, b?.roleIds, req.user.id);
    return this.departments.card(id);
  }
}
