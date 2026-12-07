import { ExtractJwt, Strategy } from 'passport-jwt';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { AllConfigType } from 'src/config/config.type';
import { JwtPayloadType } from './types/jwt-payload.type';
import { UsersService } from '@usersModule/users.service';
import { SessionService } from '@modules/session/session.service';
import { RequestWithSession } from './types/request-with-session.type';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private configService: ConfigService<AllConfigType>,
    private userService: UsersService,
    private sessionService: SessionService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: configService.getOrThrow('auth.secret', { infer: true }),
      // The payload is needed on the request, not only the user it names — see
      // validate.
      passReqToCallback: true,
    });
  }

  /**
   * Answers with the user the token names, and puts the session id the token
   * carries on the request.
   *
   * This strategy used to answer with the User alone and drop the rest of the
   * payload. Handlers still read `request.user.sessionId`, which a User does
   * not have, so logging out and changing a password both worked on undefined
   * — that is PN-86. The id is put on the request rather than on the user, so
   * the shape of `req.user` is unchanged everywhere else in the application
   * and nothing that serialises a user starts carrying a session id.
   *
   * The session is also verified here, which is what makes revocation mean
   * anything for an access token: deleting the row is the only revocation
   * mechanism this application has, and without this check a token issued
   * before a logout would keep working until it expired — three hours by
   * configuration. It costs one indexed lookup per authenticated request.
   */
  public async validate(request: RequestWithSession, payload: JwtPayloadType) {
    const { id, sessionId } = payload;
    const user = await this.userService.findOne({ id });
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Never look a session up by an undefined id: that is the mistake this
    // ticket exists for, and on the find path it answers with the first row of
    // the table rather than with nothing.
    if (sessionId === undefined) {
      throw new UnauthorizedException('Token carries no session');
    }
    const session = await this.sessionService.findOne({
      where: { id: sessionId },
    });
    if (!session) {
      throw new UnauthorizedException('Session is no longer valid');
    }

    request.sessionId = sessionId;
    return user;
  }
}
