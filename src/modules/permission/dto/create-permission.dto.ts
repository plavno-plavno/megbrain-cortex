import {
  IsIn,
  IsNotEmpty,
  IsString,
  MaxLength,
  Validate,
} from 'class-validator';
import { MethodList } from '@utils/enum/methods';
import { ApiProperty } from '@nestjs/swagger';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';

const methodListArray = Object.values(MethodList);

export class CreatePermissionDto {
  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  @MaxLength(50, {
    message: 'maxLength-{"ln":50,"count":50}',
  })
  resource: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  @Validate(IsNotExist, ['PermissionEntity'], {
    message: 'descriptionAlreadyExists',
  })
  description: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  @MaxLength(50, {
    message: 'maxLength-{"ln":50,"count":50}',
  })
  path: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsIn(methodListArray, {
    message: `isIn-{"items":"${methodListArray.join(',')}"}`,
  })
  method: MethodList;
}
