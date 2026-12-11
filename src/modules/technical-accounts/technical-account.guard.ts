import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasGrant } from '@modules/authz/permission';
import { TechnicalAccountsService } from './technical-accounts.service';
import { InternalError } from './internal-error';

/** Verification of service account and its permission for an internal API route (task 2.5). */
@Injectable()
export class TechnicalAccountGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accounts: TechnicalAccountsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const account = token ? await this.accounts.authenticate(token) : null;
    if (!account) {
      throw new InternalError(
        401,
        'unauthorized',
        'technical account required',
      );
    }
    const required = this.reflector.getAllAndOverride<string>(
      'internalPermission',
      [context.getHandler(), context.getClass()],
    );
    if (required && !hasGrant(account.permissions, required)) {
      throw new InternalError(403, 'forbidden', `missing ${required}`);
    }
    req.technicalAccount = account;
    return true;
  }
}
