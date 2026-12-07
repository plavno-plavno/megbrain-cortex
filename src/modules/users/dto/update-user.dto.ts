import { PartialType } from '@nestjs/swagger';
import { CreateUserDto } from './create-user.dto';

import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDate,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  MinLength,
  Validate,
  IsArray,
} from 'class-validator';
import { Status } from 'src/modules/statuses/entities/status.entity';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';
import { IsExist } from '@utils/validators/is-exists.validator';
import { lowerCaseTransformer } from '@utils/transformers/lower-case.transformer';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { Department } from '@departmentsModule/entities/department.entity';

export class UpdateUserDto extends PartialType(CreateUserDto) {
  @ApiProperty({ example: 'test1@example.com' })
  @Transform(lowerCaseTransformer)
  @IsNotEmpty()
  @Validate(IsNotExist, ['User'], {
    message: 'emailAlreadyExists',
  })
  @IsEmail()
  email: string;

  @ApiProperty()
  @IsOptional()
  @MinLength(6)
  password?: string;

  @ApiProperty()
  @IsOptional()
  provider?: string;

  @ApiProperty()
  @IsOptional()
  socialId?: string | null;

  @IsOptional()
  @ApiProperty({ example: '2023-11-29', description: 'User date of birth' })
  @Type(() => Date)
  @IsDate()
  dateBirth?: Date | null;

  @ApiProperty({ example: 'John' })
  @IsOptional()
  firstName?: string | null;

  @ApiProperty({ example: 'Doe' })
  @IsOptional()
  lastName?: string | null;

  @ApiProperty({ type: () => Department })
  @IsOptional()
  @Validate(IsExist, ['Department', 'id'], {
    message: 'department not exists',
  })
  department?: Department | null;

  /** Роли пользователя (несколько, design, решение 1б). */
  @ApiPropertyOptional({ type: [RoleEntity] })
  @IsOptional()
  @IsArray()
  @Validate(IsExist, ['RoleEntity', 'id'], {
    each: true,
    message: 'roleNotExists',
  })
  roles?: RoleEntity[];

  @ApiProperty({ type: Status })
  @IsOptional()
  @Validate(IsExist, ['Status', 'id'], {
    message: 'statusNotExists',
  })
  status?: Status;


  hash?: string | null;

  @IsOptional()
  requestData?: null;
}
