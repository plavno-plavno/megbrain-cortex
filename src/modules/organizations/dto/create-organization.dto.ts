import { ApiProperty } from '@nestjs/swagger';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';
import { IsNotEmpty, IsOptional, Validate } from 'class-validator';
import { IsExist } from '@utils/validators/is-exists.validator';
import { CreateDepartmentDto } from '@departmentsModule/dto/create-department.dto';

export class CreateOrganizationDto {
  @ApiProperty({ example: 'Organization name' })
  @IsNotEmpty()
  @Validate(IsNotExist, ['Organization'], {
    message: 'An organization with this name already exists.',
  })
  name: string;

  @ApiProperty({ example: 'domain.com' })
  @IsNotEmpty()
  @Validate(IsNotExist, ['Organization'], {
    message: 'The domain already exists.',
  })
  domain: string;

  @ApiProperty({ type: () => [CreateDepartmentDto] })
  @IsOptional()
  departments: CreateDepartmentDto[] | null;

  @IsOptional()
  requestData?: null;
}
