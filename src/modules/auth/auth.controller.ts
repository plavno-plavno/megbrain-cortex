import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Request,
  Post,
  UseGuards,
  Patch,
  Delete,
  SerializeOptions,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@utils/decorators/permission.decorator';
import { AuthEmailLoginDto } from './dto/auth-email-login.dto';
import { AuthForgotPasswordDto } from './dto/auth-forgot-password.dto';
import { AuthConfirmEmailDto } from './dto/auth-confirm-email.dto';
import { AuthResetPasswordDto } from './dto/auth-reset-password.dto';
import { AuthRequestOtpDto } from './dto/auth-request-otp.dto';
import { AuthLoginOtpDto } from './dto/auth-login-otp.dto';
import { AuthUpdateDto } from './dto/auth-update.dto';
import { AuthGuard } from '@nestjs/passport';
import { AuthRegisterLoginDto } from './dto/auth-register-login.dto';
import { LoginResponseType } from './types/login-response.type';
import { User } from '@usersModule/entities/user.entity';
import { NullableType } from '@utils/types/nullable.type';
import { Public } from '@utils/decorators/public-route.decorator';
import { SessionId } from '@utils/decorators/session-id.decorator';
import { Session } from '@modules/session/entities/session.entity';

@ApiTags('Auth') // Groups all controller methods under the "Auth" tag in Swagger
@Controller({
  path: 'auth', // Base path for all routes in this controller
  version: '1', // API version
})
export class AuthController {
  constructor(private readonly service: AuthService) {}

  /**
   * Authenticates a user using email and password.
   * @param loginDto - DTO containing email and password.
   * @returns An object with tokens and user data, or just the token if two-factor authentication is enabled.
   */
  @SerializeOptions({
    groups: ['me'], // Specifies which fields to serialize
  })
  @Public()
  @Post('email/login')
  @HttpCode(HttpStatus.OK) // Sets HTTP response code to 200
  public async login(
    @Body() loginDto: AuthEmailLoginDto,
  ): Promise<LoginResponseType | Pick<LoginResponseType, 'token'>> {
    const authResponse = await this.service.validateLogin(loginDto);
    if (authResponse.user.isTwoFAEnabled) {
      return { token: authResponse.token }; // Returns only the token if two-factor authentication is enabled
    }
    return authResponse; // Returns the full response if two-factor authentication is disabled
  }

  /**
   * Requests a one-time login code to be emailed to the user.
   * Always responds 200, regardless of whether the email is registered,
   * to avoid leaking which accounts exist.
   * @param requestOtpDto - DTO containing the user's email.
   * @returns Nothing (HTTP status 200).
   */
  @Public()
  @Post('request-otp')
  @HttpCode(HttpStatus.OK) // Sets HTTP response code to 200
  async requestOtp(@Body() requestOtpDto: AuthRequestOtpDto): Promise<void> {
    return this.service.requestOtp(requestOtpDto.email);
  }

  /**
   * Authenticates a user using their email and a one-time login code.
   * On success behaves like a normal email/password login.
   * @param loginOtpDto - DTO containing email and otp.
   * @returns An object with tokens and user data.
   */
  @SerializeOptions({
    groups: ['me'], // Specifies which fields to serialize
  })
  @Public()
  @Post('login-otp')
  @HttpCode(HttpStatus.OK) // Sets HTTP response code to 200
  public async loginOtp(
    @Body() loginOtpDto: AuthLoginOtpDto,
  ): Promise<LoginResponseType> {
    return this.service.validateLoginOtp(loginOtpDto);
  }

  /**
   * Initiates a password reset process.
   * @param forgotPasswordDto - DTO containing the user's email.
   * @returns Nothing (HTTP status 204).
   */
  @Public()
  @Post('forgot/password')
  @HttpCode(HttpStatus.NO_CONTENT) // Sets HTTP response code to 204
  async forgotPassword(
    @Body() forgotPasswordDto: AuthForgotPasswordDto,
  ): Promise<void> {
    return this.service.forgotPassword(forgotPasswordDto.email);
  }

  /**
   * Resets a user's password.
   * @param resetPasswordDto - DTO containing the reset hash and new password.
   * @returns Nothing (HTTP status 204).
   */
  @Public()
  @Post('reset/password')
  @HttpCode(HttpStatus.NO_CONTENT) // Sets HTTP response code to 204
  resetPassword(@Body() resetPasswordDto: AuthResetPasswordDto): Promise<void> {
    return this.service.resetPassword(
      resetPasswordDto.hash,
      resetPasswordDto.password,
    );
  }

  /**
   * Retrieves the current authenticated user's data.
   * @param request - The request object containing user data.
   * @returns The user's data.
   */
  @Permission({
    name: 'View user profile',
    description: "Allows viewing the current user's profile information",
    resource: 'auth',
    isDefault: true,
  })
  @ApiBearerAuth() // Indicates that the method requires authentication
  @SerializeOptions({
    groups: ['me'], // Specifies which fields to serialize
  })
  @Get('me')
  @HttpCode(HttpStatus.OK) // Sets HTTP response code to 200
  public me(@Request() request): Promise<NullableType<User>> {
    return this.service.me(request.user);
  }

  /**
   * Refreshes the access token using a refresh token.
   * @param request - The request object containing user data.
   * @returns New access tokens and their expiration time.
   */
  @Permission({
    name: 'Refresh user',
    description: "Allows refreshing the user's authentication token",
    resource: 'auth',
    isDefault: true,
  })
  @ApiBearerAuth() // Indicates that the method requires authentication
  @SerializeOptions({
    groups: ['me'], // Specifies which fields to serialize
  })
  @Public()
  @Post('refresh')
  @UseGuards(AuthGuard('jwt-refresh')) // Protects the route using a JWT refresh token
  @HttpCode(HttpStatus.OK) // Sets HTTP response code to 200
  public refresh(@Request() request): Promise<Omit<LoginResponseType, 'user'>> {
    return this.service.refreshToken({
      sessionId: request.user.sessionId,
    });
  }

  /**
   * Logs out the current authenticated user.
   * @param sessionId - The session the caller's token was issued for, put on
   *   the request by the strategy.
   * @returns Nothing (HTTP status 204).
   */
  @Permission({
    name: 'Logout user',
    description: 'Allows the user to log out and invalidate their session',
    resource: 'auth',
    isDefault: true,
  })
  @ApiBearerAuth() // Indicates that the method requires authentication
  @Public()
  @Post('logout')
  @UseGuards(AuthGuard('jwt')) // Protects the route using JWT
  @HttpCode(HttpStatus.NO_CONTENT) // Sets HTTP response code to 204
  // The session id comes from the token payload by way of the strategy, not
  // from request.user: a User has no sessionId, so this used to log out
  // undefined and end nothing at all.
  public async logout(@SessionId() sessionId?: Session['id']): Promise<void> {
    if (sessionId === undefined) {
      throw new UnauthorizedException();
    }
    await this.service.logout({ sessionId });
  }

  /**
   * Updates the current authenticated user's data.
   * @param request - The request object containing user data.
   * @param userDto - DTO containing updated user data.
   * @param sessionId - The session the caller's token was issued for, kept
   *   alive when a password change ends the others.
   * @returns The updated user data.
   */
  @Permission({
    name: 'Update user profile',
    description: "Allows updating the current user's profile information",
    resource: 'auth',
    isDefault: true,
  })
  @ApiBearerAuth() // Indicates that the method requires authentication
  @SerializeOptions({
    groups: ['me'], // Specifies which fields to serialize
  })
  @Patch('me')
  @HttpCode(HttpStatus.OK) // Sets HTTP response code to 200
  public update(
    @Request() request,
    @Body() userDto: AuthUpdateDto,
    @SessionId() sessionId?: Session['id'],
  ): Promise<NullableType<User>> {
    // The session id is what a password change keeps alive while it ends the
    // others. It used to be read off request.user, was undefined, and the
    // eviction reached no session at all.
    return this.service.update(request.user, userDto, sessionId);
  }

  /**
   * Deletes the current authenticated user.
   * @param request - The request object containing user data.
   * @returns Nothing (HTTP status 204).
   */
  @Permission({
    name: 'Delete user profile',
    description: 'Allows the user to delete their own profile',
    resource: 'auth',
    isDefault: true,
  })
  @ApiBearerAuth() // Indicates that the method requires authentication
  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT) // Sets HTTP response code to 204
  public async delete(@Request() request): Promise<void> {
    return this.service.softDelete(request.user);
  }
}
