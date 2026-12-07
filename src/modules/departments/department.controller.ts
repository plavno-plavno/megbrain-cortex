import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  HttpStatus,
  HttpCode,
  ParseIntPipe,
} from '@nestjs/common';
import { DepartmentService } from '@departmentsModule/department.service';
import { CreateDepartmentDto } from '@departmentsModule/dto/create-department.dto';
import { UpdateDepartmentDto } from '@departmentsModule/dto/update-department.dto';
import { ApiBearerAuth, ApiCreatedResponse, ApiTags } from '@nestjs/swagger';
import { NullableType } from '@utils/types/nullable.type';
import { Department } from '@departmentsModule/entities/department.entity';
import { ControllerBase } from '@utils/controllerBase';
import { Permission } from '@utils/decorators/permission.decorator';

@ApiBearerAuth()
@ApiTags('Departments')
@Controller({
  path: 'departments',
  version: '1',
})
export class DepartmentsController extends ControllerBase<DepartmentService> {
  constructor(private readonly departmentsService: DepartmentService) {
    super(departmentsService);
  }

  @Permission({
    name: 'Post new department to organization',
    description: 'Create a new department',
    resource: 'departments',
    isDefault: true,
  })
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: Department })
  create(
    @Body() createDepartmentDto: CreateDepartmentDto,
  ): Promise<Department> {
    return this.departmentsService.create(createDepartmentDto);
  }

  @Permission({
    name: 'Get departments by organization id',
    description: 'Retrieve departments by organization ID',
    resource: 'departments',
    isDefault: true,
  })
  @Get('byOrganization/:id')
  @HttpCode(HttpStatus.OK)
  async find(@Param('id') id: number): Promise<NullableType<Department[]>> {
    return await this.departmentsService.findMany({ organization: { id } });
  }

  @Permission({
    name: 'Get particular department by id',
    description: 'Retrieve specific department by ID',
    resource: 'departments',
    isDefault: true,
  })
  @Get(':id')
  @ApiCreatedResponse({ type: Department })
  @HttpCode(HttpStatus.OK)
  findOne(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<NullableType<Department>> {
    return this.departmentsService.findOne({ id });
  }

  @Permission({
    name: 'Update particular department',
    description: 'Update existing department information',
    resource: 'departments',
    isDefault: true,
  })
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  update(
    @Param('id') id: number,
    @Body() createDepartmentDto: UpdateDepartmentDto,
  ): Promise<Department> {
    return this.departmentsService.update(id, createDepartmentDto);
  }

  @Permission({
    name: 'Delete particular department',
    description: 'Remove department from the system',
    resource: 'departments',
    isDefault: true,
  })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id') id: number): Promise<Department> {
    return this.departmentsService.delete(id);
  }
}
