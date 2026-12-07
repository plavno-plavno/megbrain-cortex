import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  DefaultValuePipe,
  ParseIntPipe,
  HttpStatus,
  HttpCode,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common';
import { OrganizationsService } from './organizations.service';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { ApiBearerAuth, ApiCreatedResponse, ApiTags } from '@nestjs/swagger';
import { NullableType } from '@utils/types/nullable.type';
import { Organization } from './entities/organization.entity';
import { FixedPaginationResultType } from '@utils/types/fixed-pagination-result.type';
import { ControllerBase } from '@utils/controllerBase';
import { InjectUserRequestInterceptor } from '@utils/interceptors/request.interceptor';
import { StripRequestContextPipe } from '@utils/pipes/request.strip.context.pipe';
import { Permission } from '@utils/decorators/permission.decorator';

@ApiBearerAuth()
@ApiTags('Organizations')
@Controller({
  path: 'organizations',
  version: '1',
})
export class OrganizationController extends ControllerBase<OrganizationsService> {
  constructor(private readonly organizationsService: OrganizationsService) {
    super(organizationsService);
  }

  @Permission({
    name: 'Store new organizations',
    description: 'Create new organizations',
    resource: 'organizations',
  })
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: Organization })
  create(
    @Body() createOrganizationDto: CreateOrganizationDto,
  ): Promise<Organization> {
    return this.organizationsService.create(createOrganizationDto);
  }

  @Permission({
    name: 'View all organizations',
    description: 'View paginated list of all organizations',
    resource: 'organizations',
  })
  @Get()
  @HttpCode(HttpStatus.OK)
  async findAll(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ): Promise<FixedPaginationResultType<Organization>> {
    return await this.findAllHelper(page, limit, { createdAt: 'DESC' });
  }

  @Permission({
    name: 'Get organizations by id',
    description: 'Retrieve specific organization by ID',
    resource: 'organizations',
  })
  @Get(':id')
  @ApiCreatedResponse({ type: Organization })
  @HttpCode(HttpStatus.OK)
  findOne(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<NullableType<Organization>> {
    return this.organizationsService.findOne({ id });
  }

  @Permission({
    name: 'Update organizations by id',
    description: 'Update existing organization information',
    resource: 'organizations',
  })
  @Patch(':id')
  @UseInterceptors(new InjectUserRequestInterceptor())
  @UsePipes(StripRequestContextPipe)
  @HttpCode(HttpStatus.OK)
  update(
    @Param('id') id: number,
    @Body() createOrganizationDto: UpdateOrganizationDto,
  ): Promise<Organization> {
    return this.organizationsService.update(id, createOrganizationDto);
  }

  @Permission({
    name: 'Delete organizations by id',
    description: 'Remove organization from the system',
    resource: 'organizations',
  })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id') id: number): Promise<Organization> {
    return this.organizationsService.delete(id);
  }
}
