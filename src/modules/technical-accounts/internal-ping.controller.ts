import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAccount, Internal } from './internal.decorator';
import { TechnicalAccount } from './technical-account.entity';

/** Internal API service account check: who I am and what permissions I have. */
@ApiTags('Internal')
@Controller({ path: 'internal/v1', version: VERSION_NEUTRAL })
export class InternalPingController {
  @Get('whoami')
  @Internal('internal:ping')
  whoami(@CurrentAccount() a: TechnicalAccount) {
    return { name: a.name, permissions: a.permissions };
  }
}
