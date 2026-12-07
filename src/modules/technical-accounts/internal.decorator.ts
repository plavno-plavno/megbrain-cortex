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
 * Маршрут внутреннего API: пользовательский JWT-guard его пропускает (`@Public`), а техническая учётка
 * с правом `permission` обязательна. Пользовательский токен здесь не принимается.
 */
export const Internal = (permission: string) =>
  applyDecorators(
    Public(),
    SetMetadata(INTERNAL_PERMISSION_KEY, permission),
    UseGuards(TechnicalAccountGuard),
    ApiBearerAuth(),
  );

/** Учётка, предъявившая запрос внутреннего API. */
export const CurrentAccount = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): TechnicalAccount =>
    ctx.switchToHttp().getRequest().technicalAccount,
);
