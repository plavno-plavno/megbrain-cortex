import { ApiProperty } from '@nestjs/swagger';

export class DeleteRecordResponseDto {
  @ApiProperty({ example: '1' })
  amountDeleted: number;
}
