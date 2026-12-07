import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty } from 'class-validator';

export class CreateDepartmentDto {
  @ApiProperty({ example: 'Department name' })
  @IsNotEmpty()
  name: string;
}
