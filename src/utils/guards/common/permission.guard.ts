import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { User } from '@usersModule/entities/user.entity';
import {
  PERMISSION_KEY,
  PermissionMetadata,
} from '@utils/decorators/permission.decorator';
import { IS_PUBLIC_KEY } from '@utils/decorators/public-route.decorator';
import { hasPermission } from '@utils/has-permission';

/**
 * Enforces the permissions declared with the @Permission() decorator.
 *
 * Resolution order:
 * 1. Routes marked @Public() (method or class level) are allowed through.
 * 2. Routes without @Permission metadata require authentication only
 *    (enforced by JwtTwoFactorGuard) — no permission check is applied.
 * 3. Routes with @Permission metadata require the authenticated user's role
 *    to hold a permission whose description matches the declared permission
 *    name (descriptions are unique and seeded from @Permission metadata by
 *    PermissionSeedService).
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Permissions only apply to HTTP routes; microservice handlers reached
    // over the internal transport carry no user.
    if (context.getType() !== 'http') {
      return true;
    }
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const permission = this.reflector.getAllAndOverride<PermissionMetadata>(
      PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!permission || permission.isPublic) {
      return true;
    }

    const user: User | undefined = context.switchToHttp().getRequest().user;
    return this.checkIfUserHavePermission(user, permission);
  }

  /**
   * Verifies whether the authenticated user's role holds the declared permission.
   *
   * Delegates to the shared hasPermission helper so that route permissions and
   * the capability permissions checked inside services answer the same way.
   *
   * @param user - The authenticated user entity, with role and permission relations loaded.
   * @param permission - The @Permission metadata declared on the route handler.
   * @returns True if the user has the required permission; otherwise, false.
   */
  checkIfUserHavePermission(
    user: User | undefined,
    permission: PermissionMetadata,
  ): boolean {
    return hasPermission(user, permission.name);
  }
}
