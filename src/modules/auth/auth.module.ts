import { SessionTokenService } from './session-token.service';
import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PassportModule } from '@nestjs/passport';
import { JwtModule } from '@nestjs/jwt';
import { JwtStrategy } from './strategies/jwt.strategy';
import { AnonymousStrategy } from './strategies/anonymous.strategy';
import { UsersModule } from 'src/modules/users/users.module';
import { ForgotModule } from '@forgotModule/forgot.module';
import { MailModule } from 'src/modules/mail/mail.module';
import { IsExist } from '@utils/validators/is-exists.validator';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';
import { SessionModule } from 'src/modules/session/session.module';
import { JwtRefreshStrategy } from './strategies/jwt-refresh.strategy';
import { JwtTwoFactorStrategy } from './strategies/jwt-two-factor.strategy';

@Module({
  imports: [
    UsersModule,
    ForgotModule,
    SessionModule,
    PassportModule,
    MailModule,
    JwtModule.register({}),
  ],
  controllers: [AuthController],
  providers: [
    IsExist,
    IsNotExist,
    AuthService,
    JwtStrategy,
    JwtRefreshStrategy,
    AnonymousStrategy,
    JwtTwoFactorStrategy,
    SessionTokenService,
  ],
  exports: [AuthService, SessionTokenService],
})
export class AuthModule {}
