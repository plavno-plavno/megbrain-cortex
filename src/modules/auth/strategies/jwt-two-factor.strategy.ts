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
 * Глобальный guard маршрутов: сессионный токен, действующая сессия, второй фактор при включённой 2FA.
 * Роли загружаются с правами nova: `@Permission` проверяет объединение прав ролей (design, решение 1б).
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
