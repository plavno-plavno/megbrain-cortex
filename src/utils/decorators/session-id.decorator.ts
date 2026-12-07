import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { RequestWithSession } from '@modules/auth/strategies/types/request-with-session.type';

/**
 * The id of the session the caller's access token was issued for.
 *
 * Put on the request by JwtStrategy and JwtTwoFactorStrategy, which read it
 * from the token payload. Handlers used to reach for `request.user.sessionId`,
 * and a User has no such property — so logout and the password change both
 * acted on undefined and revoked nothing (PN-86).
 *
 * Undefined only on a route reached through another strategy or none at all,
 * which is why the two callers that need it treat its absence as a refusal
 * rather than as "no filter".
 */
export const SessionId = createParamDecorator(
  (_data: unknown, context: ExecutionContext) => {
    const request = context.switchToHttp().getRequest<RequestWithSession>();
    return request.sessionId;
  },
);
