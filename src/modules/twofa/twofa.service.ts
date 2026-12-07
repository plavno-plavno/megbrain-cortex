import { AllConfigType } from '@config/config.type';
import { AuthService } from '@modules/auth/auth.service';
import { User } from '@modules/users/entities/user.entity';
import { UsersService } from '@modules/users/users.service';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { authenticator } from 'otplib';
import { toDataURL } from 'qrcode';

@Injectable()
export class TwofaService {
  constructor(
    private readonly usersService: AuthService,
    private readonly userService: UsersService,
    private readonly configService: ConfigService<AllConfigType>,
  ) {}
  authenticationAppName =
    this.configService.get('app.name', { infer: true }) || 'app';
  async generateTwoFASecret(user: User) {
    if (user.twoFAThrottleTime && user.twoFAThrottleTime > new Date()) {
      throw new HttpException(
        `tooManyRequest-{"second":"${this.differentBetweenDatesInSec(
          user.twoFAThrottleTime,
          new Date(),
        )}"}`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const secret = authenticator.generateSecret();
    let otpauthUrl;
    if (user.email) {
      otpauthUrl = authenticator.keyuri(
        user.email,
        this.authenticationAppName,
        secret,
      );
    }
    await this.usersService.setTwoFactorAuthenticationSecret(secret, user.id);
    return {
      secret,
      otpauthUrl,
    };
  }

  isTwoFACodeValid(twoFACode: string, userTwoFASecret: string) {
    return authenticator.verify({
      token: twoFACode,
      secret: userTwoFASecret,
    });
  }

  qrDataToUrl(otpauthUrl: string): Promise<string> {
    return toDataURL(otpauthUrl);
  }

  differentBetweenDatesInSec(initialDate: Date, endDate: Date): number {
    const diffInSeconds = Math.abs(initialDate.getTime() - endDate.getTime());
    return Math.round(diffInSeconds / 1000);
  }
}
