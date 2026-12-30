import {
  Body,
  Controller,
  Header,
  HttpCode,
  Post,
  Request,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { DirectService } from './direct.service';

const peer = z
  .string()
  .regex(/^user:[1-9]\d{0,9}$/)
  .transform((s) => Number(s.slice(5)))
  .pipe(z.number().max(2147483647));
const seq = z.number().int().nonnegative().max(2147483647);
export const directCommand = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), directory: z.boolean() }).strict(),
  z
    .object({
      op: z.literal('history'),
      peer,
      before: seq.optional(),
      after: seq.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('send'),
      peer,
      clientId: z.string().uuid(),
      text: z
        .string()
        .trim()
        .min(1)
        .max(8000)
        .refine((s) => !s.includes('\0')),
    })
    .strict(),
  z.object({ op: z.literal('read'), peer, seq }).strict(),
]);

@Controller({ path: 'direct', version: '1' })
export class DirectController {
  constructor(private readonly direct: DirectService) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  execute(@Request() req: { user: { id: number } }, @Body() body: unknown) {
    const parsed = directCommand.safeParse(body);
    if (!parsed.success)
      throw new UnprocessableEntityException({ code: 'invalid_request' });
    return this.direct.execute(req.user.id, parsed.data);
  }
}
