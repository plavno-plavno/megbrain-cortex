import { Session } from '@modules/session/entities/session.entity';
import type { ActiveSessionMeta } from '@modules/session/session.service';

/**
 * The request as the access-token strategies leave it: the session id the
 * token carried, put there by JwtStrategy and JwtTwoFactorStrategy.
 *
 * It lives beside `req.user` rather than inside it, so the user object handed
 * to every service and serialised into a good many responses keeps exactly the
 * shape it had. Read it with the @SessionId() decorator.
 */
export type RequestWithSession = {
  sessionId?: Session['id'];
  sessionMeta?: ActiveSessionMeta;
};
