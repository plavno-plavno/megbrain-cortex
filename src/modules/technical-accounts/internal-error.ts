import { HttpException } from '@nestjs/common';
import type { CortexErrorCode } from '@megabrain/contracts/cortex';

/** Ошибка внутреннего API в контрактном виде `{ code, message }`. */
export class InternalError extends HttpException {
  constructor(status: number, code: CortexErrorCode, message: string = code) {
    super({ code, message }, status);
  }
}
