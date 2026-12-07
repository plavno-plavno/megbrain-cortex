import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';

export class UpdateLikesCounterDto {
  // A count of likes: whole and not negative. @IsNumber alone let -5 be stored
  // as a like count, and sent 1.5 to an integer column, which came back as a
  // 500 naming no field. The panel's own input has said min=0 all along.
  @ApiProperty({ example: 100, minimum: 0 })
  @IsInt()
  @Min(0)
  likes: number;
}
