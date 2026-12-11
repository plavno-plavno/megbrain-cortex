import { Strategy } from 'passport-jwt';
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { UsersService } from '@usersModule/users.service';
import { SessionService } from '@modules/session/session.service';
import { KeysService } from '@modules/keys/keys.service';
import { JwtPayloadType } from './types/jwt-payload.type';
import { RequestWithSession } from './types/request-with-session.type';
import { sessionTokenOptions, userFromSessionToken } from './session-token';

/** Session token without requiring second factor (sign-out, enabling 2FA). */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    keys: KeysService,
    private userService: UsersService,
    private sessionService: SessionService,
  ) {
    super(sessionTokenOptions(keys));
  }

  validate(request: RequestWithSession, payload: JwtPayloadType) {
    return userFromSessionToken(
      request,
      payload,
      this.userService,
      this.sessionService,
    );
  }
}
