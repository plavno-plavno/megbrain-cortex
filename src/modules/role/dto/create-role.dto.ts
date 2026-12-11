import { UniqueValidatorPipe } from '@utils/pipes/unique-validator.pipe';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  Validate,
} from 'class-validator';
import { RoleEntity } from '@rolesModule/entities/role.entity';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PermissionEntity } from '@modules/permission/entities/permission.entity';
import { IsExist } from '@utils/validators/is-exists.validator';

export class CreateRoleDto {
  @IsNotEmpty()
  @IsString()
  @ApiProperty()
  @MinLength(2, {
    message: 'minLength-{"ln":2,"count":2}',
  })
  @MaxLength(100, {
    message: 'maxLength-{"ln":100,"count":100}',
  })
  @Validate(UniqueValidatorPipe, [RoleEntity], {
    message: 'already taken',
  })
  name: string;

  @IsString()
  @ApiProperty()
  description: string;

  // Optional: a role with no permissions is ordinary — every role starts that
  // way. Without this, an absent field reaches IsExist as undefined, which is
  // not an array and so fails as a blank id, rejecting the create with
  // permissionsNotExist even though no permission was named.
  @ApiPropertyOptional({ type: [PermissionEntity], example: [{ id: 1 }] })
  @IsOptional()
  @Validate(IsExist, ['PermissionEntity', 'id'], {
    message: 'permissionsNotExist',
  })
  permission?: PermissionEntity[];

  /** Device policy (device-registry): allow opening folders. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowRoots?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowWrite?: boolean;

  /** Allowed file extensions for upload (`pdf`, `docx`; `*` for any). */
  @ApiPropertyOptional({ type: [String], example: ['pdf', 'docx'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  uploadFileTypes?: string[];
}
