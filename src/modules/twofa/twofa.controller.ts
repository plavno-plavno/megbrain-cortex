import { AuthService } from '@modules/auth/auth.service';
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Request,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { TwofaCodeDto } from './dto/twofa-code.dto';
import { TwoFaStatusUpdateDto } from './dto/twofa-status-update.dto';
import { TwofaService } from './twofa.service';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import { Public } from '@utils/decorators/public-route.decorator';
import { UsersService } from '@modules/users/users.service';
import { LoginResponseType } from '@modules/auth/types/login-response.type';
import { SessionService } from '@modules/session/session.service';

/**
 * Controller handling two-factor authentication (2FA) related endpoints.
 */
@ApiTags('Twofa')
@Controller({
  path: 'twofa',
  version: '1',
})
export class TwofaController {
  /**
   * Creates an instance of TwofaController.
   *
   * @param twofaService - Service for handling 2FA logic.
   * @param authService - Service for authentication-related operations.
   * @param usersService - Service to manage user data.
   * @param sessionService - Service for session management.
   */
  constructor(
    private readonly twofaService: TwofaService,
    private readonly authService: AuthService,
    private readonly usersService: UsersService,
    private readonly sessionService: SessionService,
  ) {}

  /**
   * Authenticates a user with two-factor authentication.
   *
   * This endpoint validates the provided 2FA code. If valid, it creates a session
   * and returns authentication tokens along with user details.
   *
   * @param request - The request object containing the user data.
   * @param twofaCodeDto - DTO containing the 2FA code.
   * @returns A promise resolving to login response tokens and user data.
   * @throws UnauthorizedException if the provided 2FA code is invalid.
   */
  // Public for the global guards: this is the step that upgrades a
  // password-only token to a 2FA-authenticated one, so it must accept a
  // plain JWT that JwtTwoFactorGuard would reject.
  @Public()
  @Post('authenticate')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  public async authenticate(
    @Request() request: any,
    @Body() twofaCodeDto: TwofaCodeDto,
  ): Promise<LoginResponseType | undefined> {
    const user = await this.usersService.findOne({ id: request.user.id });
    if (user) {
      const isCodeValid = this.twofaService.isTwoFACodeValid(
        twofaCodeDto.code,
        user.twoFASecret ?? '',
      );

      if (!isCodeValid) {
        throw new UnauthorizedException('invalidOTP');
      }

      const session = await this.sessionService.create({
        user,
        isTwoFAAuthenticated: true,
      });
      const { token, refreshToken, tokenExpires } =
        await this.authService.getTokensData({
          id: request.user.id,
          role: user.role,
          sessionId: session.id,
          isTwoFAAuthenticated: true,
        });

      return {
        refreshToken,
        token,
        tokenExpires,
        user: user,
      };
    }
  }

  /**
   * Toggles two-factor authentication status for a user.
   *
   * When enabling 2FA, this endpoint generates a new 2FA secret and returns
   * a QR data URI to be used in 2FA setup.
   *
   * @param twofaStatusUpdateDto - DTO containing the new 2FA status.
   * @param request - The request object containing the user data.
   * @returns A promise that resolves when 2FA status is updated.
   */
  @Patch()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  public async toggleTwoFa(
    @Body() twofaStatusUpdateDto: TwoFaStatusUpdateDto,
    @Request() request: any,
  ): Promise<void> {
    const user = await this.usersService.findOne({ id: request.user.id }, [
      'role',
      'role.permission',
    ]);
    if (user) {
      let qrDataUri: string | undefined;
      if (twofaStatusUpdateDto.isTwoFAEnabled) {
        const { otpauthUrl } =
          await this.twofaService.generateTwoFASecret(user);
        qrDataUri = await this.twofaService.qrDataToUrl(otpauthUrl);
      }

      await this.authService.turnOnTwoFactorAuthentication(
        user,
        twofaStatusUpdateDto.isTwoFAEnabled,
        // Ensure a string is passed by defaulting to an empty string if qrDataUri is undefined
        qrDataUri ?? '',
      );
    }
  }
}
