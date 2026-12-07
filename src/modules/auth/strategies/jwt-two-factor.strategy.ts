import { User } from '@modules/users/entities/user.entity';
import {
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { UsersService } from '@modules/users/users.service';
import { ConfigService } from '@nestjs/config';
import { AllConfigType } from '@config/config.type';
import { JwtPayloadType } from './types/jwt-payload.type';
import { SessionService } from '@modules/session/session.service';
import { RequestWithSession } from './types/request-with-session.type';

@Injectable()
export class JwtTwoFactorStrategy extends PassportStrategy(
  Strategy,
  'jwt-two-factor',
) {
  constructor(
    private userService: UsersService,
    private configService: ConfigService<AllConfigType>,
    private sessionService: SessionService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: configService.getOrThrow('auth.secret', { infer: true }),
      passReqToCallback: true,
    });
  }

  /**
   * The guard behind almost every route in the application, so it carries the
   * same two additions as JwtStrategy and for the same reasons: the session id
   * is put on the request for the handlers that need it, and a token whose
   * session has been deleted is refused. Without the second one, revoking a
   * session would leave every access token issued for it working until it
   * expired. See jwt.strategy.ts for the longer note.
   */
  async validate(
    request: RequestWithSession,
    payload: JwtPayloadType,
  ): Promise<User | null> {
    const user = await this.userService.findOne(
      {
        id: payload.id,
      },
      ['role', 'role.permission'],
    );

    if (!user) {
      throw new UnauthorizedException('User not found or incorrect jwt');
    }

    if (payload.sessionId === undefined) {
      throw new UnauthorizedException('Token carries no session');
    }
    const session = await this.sessionService.findOne({
      where: { id: payload.sessionId },
    });
    if (!session) {
      throw new UnauthorizedException('Session is no longer valid');
    }
    request.sessionId = payload.sessionId;

    if (!user?.isTwoFAEnabled) {
      return user;
    }
    if (payload.isTwoFAAuthenticated) {
      return user;
    }
    throw new HttpException('otpRequired', HttpStatus.FORBIDDEN);
  }
}
