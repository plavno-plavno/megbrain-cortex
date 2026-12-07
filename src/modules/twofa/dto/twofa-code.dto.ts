import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty } from 'class-validator';

export class TwofaCodeDto {
  @ApiProperty()
  @IsNotEmpty()
  code: string;
}
