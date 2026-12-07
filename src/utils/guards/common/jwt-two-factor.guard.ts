import {
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { TokenExpiredError } from 'jsonwebtoken';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '@utils/decorators/public-route.decorator';

/**
 * JwtTwoFactorGuard extends the built-in AuthGuard for the 'jwt-two-factor' strategy.
 * It also checks for the custom "isPublic" metadata and handles token expiration errors.
 */
@Injectable()
export default class JwtTwoFactorGuard extends AuthGuard('jwt-two-factor') {
  /**
   * Constructs a new JwtTwoFactorGuard instance.
   * @param reflector - The Reflector instance used to retrieve metadata.
   */
  constructor(private readonly reflector: Reflector) {
    super();
  }

  /**
   * Determines whether the current request is allowed to proceed.
   * If the handler has the "isPublic" metadata set to true, bypass the guard.
   * Otherwise, delegate to the base AuthGuard's canActivate method.
   *
   * @param context - The execution context of the request.
   * @returns A boolean or Promise resolving to a boolean indicating if access is allowed.
   */
  canActivate(context: ExecutionContext) {
    // Registered as a global APP_GUARD, so it also runs for microservice
    // @MessagePattern handlers; those come in over the internal Redis
    // transport without HTTP credentials and are not guarded here.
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
    return super.canActivate(context);
  }

  /**
   * Processes the result of the authentication attempt.
   * Throws an UnauthorizedException if there was an error, no user was found,
   * or if the token has expired.
   *
   * @param err - An error object, if any.
   * @param user - The authenticated user object.
   * @param info - Additional authentication info (e.g., token expiration error).
   * @returns The authenticated user if successful.
   * @throws UnauthorizedException if authentication fails.
   */
  handleRequest(err: any, user: any, info: any): any {
    if (info instanceof TokenExpiredError) {
      throw new UnauthorizedException('Token has expired');
    }
    if (err || !user) {
      throw err || new UnauthorizedException();
    }
    return user;
  }
}
