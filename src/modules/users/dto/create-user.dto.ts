import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDate,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  Validate,
  ValidateNested,
} from 'class-validator';
import { Status } from 'src/modules/statuses/entities/status.entity';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';
import { IsExist } from '@utils/validators/is-exists.validator';
import { lowerCaseTransformer } from '@utils/transformers/lower-case.transformer';
import { Organization } from '../../organizations/entities/organization.entity';
import { IdDto } from '@utils/dto/IdDto';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { Department } from '@departmentsModule/entities/department.entity';
export class CreateUserDto {
  @ApiProperty({ example: 'test1@example.com' })
  @Transform(lowerCaseTransformer)
  @IsNotEmpty()
  @Validate(IsNotExist, ['User'], {
    message: 'emailAlreadyExists',
  })
  @IsEmail()
  email: string;

  provider?: string;

  @IsOptional()
  @ApiProperty()
  socialId?: string | null;

  @ApiProperty({ example: 'John' })
  @IsNotEmpty()
  firstName: string | null;

  @IsOptional()
  @ApiProperty({
    example: '2023-11-29 00:00:00',
    description: 'User date of birth',
  })
  @Type(() => Date)
  @IsDate()
  dateBirth?: Date | null;

  @ApiProperty({ example: 'Doe' })
  @IsNotEmpty()
  lastName: string | null;

  @ApiProperty({ type: () => Department })
  @IsOptional()
  @Validate(IsExist, ['Department', 'id'], {
    message: 'department not exists',
  })
  department?: Department | null;

  // Optional, as the type says. Without @IsOptional an absent field reaches
  // IsExist as undefined and fails as a blank id, so the create is rejected
  // with roleNotExists even though no role was named.
  @ApiPropertyOptional({ type: RoleEntity })
  @IsOptional()
  @Validate(IsExist, ['RoleEntity', 'id'], {
    message: 'roleNotExists',
  })
  role?: RoleEntity;

  @ApiProperty({ type: Status })
  @Validate(IsExist, ['Status', 'id'], {
    message: 'statusNotExists',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => IdDto)
  status?: Status;

  // Optional for the same reason as role above.
  @ApiPropertyOptional({ type: Organization })
  @IsOptional()
  @Validate(IsExist, ['Organization', 'id'], {
    message: 'organizationNotExists',
  })
  organization?: Organization;

  hash?: string | null;

  @ApiProperty({ example: 'sample-password' })
  @IsOptional()
  password?: string | undefined;
}
