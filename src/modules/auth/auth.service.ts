import {
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import ms from 'ms';
import { JwtService } from '@nestjs/jwt';
import { User } from '@usersModule/entities/user.entity';
import bcrypt from 'bcryptjs';
import { AuthEmailLoginDto } from './dto/auth-email-login.dto';
import { AuthUpdateDto } from './dto/auth-update.dto';
import { randomStringGenerator } from '@nestjs/common/utils/random-string-generator.util';
import { StatusEnum } from 'src/modules/statuses/statuses.enum';
import crypto from 'crypto';
import { plainToClass } from 'class-transformer';
import { Status } from 'src/modules/statuses/entities/status.entity';
import { AuthProvidersEnum } from './auth-providers.enum';
import { AuthRegisterLoginDto } from './dto/auth-register-login.dto';
import { UsersService } from 'src/modules/users/users.service';
import { ForgotService } from '@forgotModule/forgot.service';
import { MailService } from 'src/modules/mail/mail.service';
import { NullableType } from '@utils/types/nullable.type';
import { LoginResponseType } from './types/login-response.type';
import { ConfigService } from '@nestjs/config';
import { AllConfigType } from 'src/config/config.type';
import { SessionService } from 'src/modules/session/session.service';
import { JwtRefreshPayloadType } from './strategies/types/jwt-refresh-payload.type';
import { Session } from 'src/modules/session/entities/session.entity';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { RoleEnum } from '@modules/role/roles.enum';
import { RedisRepository } from '@infraRedis/repository/redis.repository';
import { AuthLoginOtpDto } from './dto/auth-login-otp.dto';

const LOGIN_OTP_PREFIX = 'login-otp';
const DEFAULT_OTP_EXPIRES_IN_SECONDS = 1200;

@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly usersService: UsersService,
    private readonly forgotService: ForgotService,
    private readonly sessionService: SessionService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService<AllConfigType>,
    private readonly redisRepository: RedisRepository,
  ) {}

  /**
   * Validates user login credentials and returns a login response.
   * @param loginDto - The login DTO containing email and password.
   * @returns A LoginResponseType object containing tokens and user data.
   * @throws HttpException if validation fails.
   */
  async validateLogin(loginDto: AuthEmailLoginDto): Promise<LoginResponseType> {
    const user = await this.usersService.findOne({ email: loginDto.email });

    if (!user) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { email: 'incorrectPassword or not found' },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (user.provider !== AuthProvidersEnum.email) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { email: `needLoginViaProvider:${user.provider}` },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const isValidPassword = await bcrypt.compare(
      loginDto.password,
      user.password,
    );
    if (!isValidPassword) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { email: 'incorrectPassword or not found' },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (user.status && user.status.id !== StatusEnum.active) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { email: 'User disabled, please contact your administrator' },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const session = await this.sessionService.create({ user });
    const { token, refreshToken, tokenExpires } = await this.getTokensData({
      id: user.id,
      role: user.role,
      sessionId: session.id,
    });

    return { refreshToken, token, tokenExpires, user };
  }

  /**
   * Initiates the forgot password process by sending a reset email.
   * @param email - The user's email address.
   * @throws HttpException if the email does not exist.
   */
  async forgotPassword(email: string): Promise<void> {
    const user = await this.usersService.findOne({ email });

    if (!user) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { email: 'emailNotExists' },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const hash = crypto
      .createHash('sha256')
      .update(randomStringGenerator())
      .digest('hex');
    await this.forgotService.create({ hash, user });
    await this.mailService.forgotPassword({ to: email, data: { hash } });
  }

  /**
   * Resets a user's password using the provided hash and new password.
   * @param hash - The hash string for password reset.
   * @param password - The new password.
   * @throws HttpException if the hash is invalid or expired.
   */
  async resetPassword(hash: string, password: string): Promise<void> {
    const forgot = await this.forgotService.findOne({ hash });
    const expiration =
      this.configService.get('auth.setPasswordExpiresIn', { infer: true }) ||
      '86400000';

    if (!forgot) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { hash: 'notFound' },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const timeDifference = new Date().getTime() - forgot.createdAt.getTime();
    if (timeDifference > +expiration) {
      throw new UnprocessableEntityException(
        'This invitation is expired, request a new one',
      );
    }

    const user = forgot.user;
    user.password = password;

    await this.sessionService.softDelete({ user: { id: user.id } });
    await user.save();
    await this.forgotService.softDelete(forgot.id);
  }

  /**
   * Generates a one-time login code, stores it in Redis with a TTL and emails
   * it to the user. Returns silently when the email is unknown so callers
   * cannot enumerate registered accounts.
   * @param email - The user's email address.
   */
  async requestOtp(email: string): Promise<void> {
    const user = await this.usersService.findOne({ email });

    // No account enumeration: always return 200, only send when the user exists.
    if (!user) {
      return;
    }

    const otp = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    const expiresIn =
      Number(this.configService.get('auth.otpExpiresIn', { infer: true })) ||
      DEFAULT_OTP_EXPIRES_IN_SECONDS;

    await this.redisRepository.setWithExpiry(
      LOGIN_OTP_PREFIX,
      email,
      otp,
      expiresIn,
    );
    await this.mailService.loginOtp({ to: email, data: { otp } });
  }

  /**
   * Validates an email + one-time code pair and logs the user in, mirroring the
   * email/password login response. The code is single-use and expires via the
   * Redis TTL set in {@link requestOtp}.
   * @param dto - The login DTO containing email and otp.
   * @returns A LoginResponseType object containing tokens and user data.
   * @throws HttpException if the code is invalid/expired or the user can't log in.
   */
  async validateLoginOtp(dto: AuthLoginOtpDto): Promise<LoginResponseType> {
    const storedOtp = await this.redisRepository.get(
      LOGIN_OTP_PREFIX,
      dto.email,
    );

    if (!storedOtp || storedOtp !== dto.otp) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { otp: 'invalidOrExpired' },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const user = await this.usersService.findOne({ email: dto.email });

    if (!user) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { otp: 'invalidOrExpired' },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (user.provider !== AuthProvidersEnum.email) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { email: `needLoginViaProvider:${user.provider}` },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (user.status && user.status.id !== StatusEnum.active) {
      throw new HttpException(
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          errors: { email: 'User disabled, please contact your administrator' },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    // Single-use: consume the code so it can't be replayed.
    await this.redisRepository.delete(LOGIN_OTP_PREFIX, dto.email);

    const session = await this.sessionService.create({ user });
    const { token, refreshToken, tokenExpires } = await this.getTokensData({
      id: user.id,
      role: user.role,
      sessionId: session.id,
    });

    return { refreshToken, token, tokenExpires, user };
  }

  /**
   * Retrieves the current authenticated user.
   *
   * Annotated JwtPayloadType and handed the User the strategy resolves, like
   * update below. Only `id` is read, so nothing was ever wrong here beyond the
   * type saying something untrue about its argument.
   *
   * @param user - The authenticated user, as the strategy resolved it.
   * @returns The user object.
   */
  async me(user: User): Promise<NullableType<User>> {
    return this.usersService.findOne({ id: user.id });
  }

  /**
   * Updates the authenticated user, and — when the password changes — ends
   * every session of theirs except the one making the change.
   *
   * The first parameter was annotated JwtPayloadType and has always been
   * handed the User the strategy resolves; the two types agree on `id`, which
   * is why it compiled and worked. They disagree on `sessionId`, which is the
   * one this method actually needed: `excludeId` was undefined on every call,
   * and the eviction reached no session at all. The session id is now passed
   * in explicitly by the controller, from the token rather than from the user.
   *
   * @param user - The authenticated user, as the strategy resolved it.
   * @param userDto - The DTO containing updated user details.
   * @param sessionId - The session making the change, kept alive while the
   *   others are ended. Required for a password change.
   * @returns The updated user object.
   * @throws HttpException if validation fails.
   */
  async update(
    user: User,
    userDto: AuthUpdateDto,
    sessionId?: Session['id'],
  ): Promise<NullableType<User>> {
    if (userDto.password) {
      if (!userDto.oldPassword) {
        throw new HttpException(
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            errors: { oldPassword: 'missingOldPassword' },
          },
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }

      const currentUser = await this.usersService.findOne({
        id: user.id,
      });
      if (!currentUser) {
        throw new HttpException(
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            errors: { user: 'userNotFound' },
          },
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }

      const isValidOldPassword = await bcrypt.compare(
        userDto.oldPassword,
        currentUser.password,
      );
      if (!isValidOldPassword) {
        throw new HttpException(
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            errors: { oldPassword: 'incorrectOldPassword' },
          },
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }

      // A password change that cannot say which session is asking would have
      // to end all of them or none. Neither is what the caller asked for, so
      // it is refused instead of guessed.
      if (sessionId === undefined) {
        throw new UnauthorizedException();
      }

      await this.sessionService.softDelete({
        user: { id: currentUser.id },
        excludeId: sessionId,
      });
    }

    await this.usersService.update(user.id, userDto);
    return this.usersService.findOne({ id: user.id });
  }

  /**
   * Refreshes the access token using the refresh token.
   * @param data - The JWT refresh payload containing the session ID.
   * @returns An object containing the new tokens and expiration time.
   * @throws UnauthorizedException if the session is invalid.
   */
  async refreshToken(
    data: Pick<JwtRefreshPayloadType, 'sessionId'>,
  ): Promise<Omit<LoginResponseType, 'user'>> {
    const session = await this.sessionService.findOne({
      where: { id: data.sessionId },
    });

    if (!session) {
      throw new UnauthorizedException();
    }

    const { token, refreshToken, tokenExpires } = await this.getTokensData({
      id: session.user.id,
      role: session.user.role,
      sessionId: session.id,
    });

    return { token, refreshToken, tokenExpires };
  }

  /**
   * Soft deletes a user.
   * @param user - The user object to delete.
   */
  async softDelete(user: User): Promise<void> {
    await this.usersService.softDelete(user.id);
  }

  /**
   * Logs out a user by soft deleting their session.
   * @param data - The JWT refresh payload containing the session ID.
   */
  async logout(data: Pick<JwtRefreshPayloadType, 'sessionId'>): Promise<void> {
    await this.sessionService.softDelete({ id: data.sessionId });
  }

  /**
   * Generates JWT tokens and their expiration time.
   * @param data - The data to include in the tokens.
   * @returns An object containing the tokens and expiration time.
   */
  async getTokensData(data: {
    id: User['id'];
    role: User['role'];
    sessionId: Session['id'];
    isTwoFAAuthenticated?: boolean;
  }): Promise<{ token: string; refreshToken: string; tokenExpires: number }> {
    const tokenExpiresIn = this.configService.getOrThrow('auth.expires', {
      infer: true,
    }) as string;
    const tokenExpires = Date.now() + (ms as any)(tokenExpiresIn);

    const [token, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        {
          id: data.id,
          role: data.role,
          sessionId: data.sessionId,
          isTwoFAAuthenticated: data.isTwoFAAuthenticated ?? false,
        },
        {
          secret: this.configService.getOrThrow('auth.secret', { infer: true }),
          expiresIn: tokenExpiresIn,
        },
      ),
      this.jwtService.signAsync(
        { sessionId: data.sessionId },
        {
          secret: this.configService.getOrThrow('auth.refreshSecret', {
            infer: true,
          }),
          expiresIn: this.configService.getOrThrow('auth.refreshExpires', {
            infer: true,
          }),
        },
      ),
    ]);

    return { token, refreshToken, tokenExpires };
  }

  /**
   * Enables or disables two-factor authentication for a user.
   * @param user - The user object.
   * @param isTwoFAEnabled - Whether to enable or disable 2FA.
   * @param qrDataUri - The QR code data URI for 2FA setup.
   * @returns The updated user object.
   */
  async turnOnTwoFactorAuthentication(
    user: User,
    isTwoFAEnabled = true,
    qrDataUri: string,
  ): Promise<User> {
    if (isTwoFAEnabled && user.email) {
      await this.mailService.toggleTwoFA({
        to: user.email,
        data: {
          attachments: {
            filename: '2fa-qrcode.png',
            path: qrDataUri,
            cid: '2fa-qrcode',
          },
        },
      });
    }
    return this.usersService.update(user.id, { isTwoFAEnabled });
  }

  /**
   * Sets the two-factor authentication secret for a user.
   * @param secret - The 2FA secret.
   * @param userId - The user ID.
   */
  async setTwoFactorAuthenticationSecret(
    secret: string,
    userId: number,
  ): Promise<void> {
    const twoFAThrottleTime = new Date();
    twoFAThrottleTime.setSeconds(twoFAThrottleTime.getSeconds() + 60);
    await this.usersService.update(userId, {
      twoFASecret: secret,
      twoFAThrottleTime,
    });
  }
}
