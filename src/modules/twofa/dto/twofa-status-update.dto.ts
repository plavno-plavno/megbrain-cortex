import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class TwoFaStatusUpdateDto {
  @ApiProperty()
  @IsBoolean()
  isTwoFAEnabled: boolean;
}
