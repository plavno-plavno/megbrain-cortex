import { HttpException } from '@nestjs/common';
import type { CortexErrorCode } from '@megabrain/contracts/cortex';

/** Internal API error in contract format `{ code, message }`. */
export class InternalError extends HttpException {
  constructor(status: number, code: CortexErrorCode, message: string = code) {
    super({ code, message }, status);
  }
}
