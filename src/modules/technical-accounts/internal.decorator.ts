import {
  applyDecorators,
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Public } from '@utils/decorators/public-route.decorator';
import { TechnicalAccountGuard } from './technical-account.guard';
import { TechnicalAccount } from './technical-account.entity';

export const INTERNAL_PERMISSION_KEY = 'internalPermission';

/**
 * Internal API route: bypassed by user JWT guard (`@Public`), while a service account
 * with `permission` is required. User tokens are not accepted here.
 */
export const Internal = (permission: string) =>
  applyDecorators(
    Public(),
    SetMetadata(INTERNAL_PERMISSION_KEY, permission),
    UseGuards(TechnicalAccountGuard),
    ApiBearerAuth(),
  );

/** Service account presenting the internal API request. */
export const CurrentAccount = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): TechnicalAccount =>
    ctx.switchToHttp().getRequest().technicalAccount,
);
