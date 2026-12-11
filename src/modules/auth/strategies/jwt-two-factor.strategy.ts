import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-jwt';
import { User } from '@modules/users/entities/user.entity';
import { UsersService } from '@modules/users/users.service';
import { SessionService } from '@modules/session/session.service';
import { KeysService } from '@modules/keys/keys.service';
import { JwtPayloadType } from './types/jwt-payload.type';
import { RequestWithSession } from './types/request-with-session.type';
import { sessionTokenOptions, userFromSessionToken } from './session-token';

/**
 * Global route guard: session token, active session, second factor when 2FA is enabled.
 * Roles are loaded with nova permissions: `@Permission` checks the union of role permissions (design, decision 1b).
 */
@Injectable()
export class JwtTwoFactorStrategy extends PassportStrategy(
  Strategy,
  'jwt-two-factor',
) {
  constructor(
    keys: KeysService,
    private userService: UsersService,
    private sessionService: SessionService,
  ) {
    super(sessionTokenOptions(keys));
  }

  async validate(
    request: RequestWithSession,
    payload: JwtPayloadType,
  ): Promise<User> {
    const user = await userFromSessionToken(
      request,
      payload,
      this.userService,
      this.sessionService,
      ['roles', 'roles.permission'],
    );
    if (!user.isTwoFAEnabled || payload.twofa) return user;
    throw new HttpException('otpRequired', HttpStatus.FORBIDDEN);
  }
}
