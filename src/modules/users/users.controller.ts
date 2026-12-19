import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  HttpStatus,
  HttpCode,
  SerializeOptions,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common';
import { UsersService } from '@usersModule/users.service';
import { CreateUserDto } from '@usersModule/dto/create-user.dto';
import { UpdateUserDto } from '@usersModule/dto/update-user.dto';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { User } from '@usersModule/entities/user.entity';
import { NullableType } from '@utils/types/nullable.type';
import { ControllerBase } from '@utils/controllerBase';
import { FixedPaginationResultType } from '@utils/types/fixed-pagination-result.type';
import { InjectUserRequestInterceptor } from '@utils/interceptors/request.interceptor';
import { StripRequestContextPipe } from '@utils/pipes/request.strip.context.pipe';
import { DeepPartial } from 'typeorm';
import { type Filter, transformToWhere } from '@utils/api-filter-helper';
import { FilterPipe } from '@utils/pipes/query.filter.pipe';
import { randomUUID } from 'crypto';
import { Public } from '@utils/decorators/public-route.decorator';
import { Permission } from '@utils/decorators/permission.decorator';

@ApiBearerAuth()
@ApiTags('Users')
@Controller({
  path: 'users',
  version: '1',
})
export class UsersController extends ControllerBase<UsersService> {
  constructor(private readonly usersService: UsersService) {
    super(usersService);
  }

  @SerializeOptions({
    groups: ['admin'],
  })
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Permission({
    name: 'admin:users:create',
    description: 'Create a new user account',
    resource: 'user',
  })
  async create(@Body() createProfileDto: CreateUserDto): Promise<User> {
    if (!createProfileDto.password) {
      createProfileDto.password = randomUUID();
    }
    const user = await this.usersService.create(createProfileDto);
    await this.usersService.createSetPassword(user);
    return user;
  }

  @SerializeOptions({
    groups: ['admin'],
  })
  @Get()
  @HttpCode(HttpStatus.OK)
  @UsePipes(new FilterPipe())
  @ApiQuery({ name: 'filter', required: false })
  @ApiQuery({ name: 'page' })
  @ApiQuery({ name: 'limit', example: 10 })
  @ApiQuery({ name: 'order', required: false })
  @Permission({
    name: 'admin:users:read',
    description: 'View paginated list of all users',
    resource: 'user',
  })
  async findAll(
    @Query() filter: Filter,
  ): Promise<FixedPaginationResultType<User>> {
    const { page, limit, filterData, orderData } = filter;
    const where = transformToWhere(filterData as unknown as Filter, User);
    return await this.findAllHelper(page, limit, orderData, where, {
      status: true,
      department: true,
      organization: true,
      roles: true,
    });
  }

  @SerializeOptions({
    groups: ['admin'],
  })
  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @Permission({
    name: 'admin:users:read-one',
    description: 'Retrieve user information by ID',
    resource: 'user',
  })
  findOne(@Param('id') id: number): Promise<NullableType<User>> {
    return this.usersService.findOne({ id: Number(id) }, [
      'status',
      'department',
      'organization',
      'roles',
    ]);
  }

  @SerializeOptions({
    groups: ['admin'],
  })
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(new InjectUserRequestInterceptor())
  @UsePipes(StripRequestContextPipe)
  @Permission({
    name: 'admin:users:update',
    description: 'Update user account information',
    resource: 'user',
  })
  update(
    @Param('id') id: number,
    @Body() updateProfileDto: UpdateUserDto,
  ): Promise<User> {
    return this.usersService.update(id, updateProfileDto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permission({
    name: 'admin:users:delete',
    description: 'Remove user account from system',
    resource: 'user',
  })
  remove(@Param('id') id: number): Promise<void> {
    return this.usersService.softDelete(id);
  }
}
