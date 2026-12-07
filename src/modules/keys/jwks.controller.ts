import { Controller, Get, Header, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '@utils/decorators/public-route.decorator';
import { KeysService } from './keys.service';

/** `GET /.well-known/jwks.json` — открытые ключи подписи (требование «Публикация открытых ключей»). */
@ApiTags('Keys')
@Controller({ path: '.well-known', version: VERSION_NEUTRAL })
export class JwksController {
  constructor(private readonly keys: KeysService) {}

  @Public()
  @Get('jwks.json')
  @Header('Cache-Control', 'public, max-age=60')
  jwks() {
    return this.keys.jwks();
  }
}
