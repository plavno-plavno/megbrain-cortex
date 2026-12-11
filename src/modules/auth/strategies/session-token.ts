import { UnauthorizedException } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { ExtractJwt, StrategyOptionsWithRequest } from 'passport-jwt';
import { SESSION_TOKEN_AUDIENCE, TOKEN_ALG } from '@megabrain/contracts/cortex';
import { KeysService } from '@modules/keys/keys.service';
import { SessionService } from '@modules/session/session.service';
import { UsersService } from '@usersModule/users.service';
import { User } from '@usersModule/entities/user.entity';
import { parseUserRef } from '@utils/ids/external-id';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { JwtPayloadType } from './types/jwt-payload.type';
import { RequestWithSession } from './types/request-with-session.type';

/** passport-jwt options: signed by `session` key via `kid`, ES256, session token `aud`. */
export function sessionTokenOptions(
  keys: KeysService,
): StrategyOptionsWithRequest {
  return {
    jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
    algorithms: [TOKEN_ALG],
    audience: SESSION_TOKEN_AUDIENCE,
    passReqToCallback: true,
    secretOrKeyProvider: (_req, raw: string, done) => {
      const kid = jwt.decode(raw, { complete: true })?.header?.kid;
      if (!kid) return done(new UnauthorizedException('token without kid'));
      keys.publicKeyFor('session', kid).then(
        (k) =>
          k
            ? done(null, k.export({ format: 'pem', type: 'spki' }) as string)
            : done(new UnauthorizedException('unknown signing key')),
        (e) => done(e),
      );
    },
  };
}

/**
 * User from session token. Session is checked in the database: session revocation (sign-out, disabling
 * user, device revocation) takes effect in cortex immediately (design, decision 4).
 */
export async function userFromSessionToken(
  request: RequestWithSession,
  payload: JwtPayloadType,
  users: UsersService,
  sessions: SessionService,
  relations?: string[],
): Promise<User> {
  const id = parseUserRef(payload.sub);
  const sessionId = Number(payload.sid);
  if (id === undefined || !Number.isInteger(sessionId)) {
    throw new UnauthorizedException('malformed token');
  }
  const user = await users.findOne({ id }, relations);
  if (!user) throw new UnauthorizedException('User not found');
  if (user.status && user.status.id !== StatusEnum.active) {
    throw new UnauthorizedException('user_disabled');
  }
  const session = await sessions.findOne({ where: { id: sessionId } });
  if (!session || session.user?.id !== id) {
    throw new UnauthorizedException('Session is no longer valid');
  }
  request.sessionId = sessionId;
  if (relations?.includes('roles.permission'))
    await users.attachEffectiveRoles(user);
  return user;
}
