import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  markAuthFailureRecorded,
  setRequestContextAccountId,
} from '../../../../common/http/request-context';
import { OriginGuard } from '../../../../common/http/security/origin.guard';
import { RateLimit } from '../../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../../common/http/security/rate-limit.guard';
import { MetricsService } from '../../../../common/observability/metrics.service';
import { StructuredLoggerService } from '../../../../common/observability/structured-logger.service';
import { ProblemDetailsDto } from '../../../../common/openapi/problem-details.dto';
import { problemDetailsResponse } from '../../../../common/openapi/problem-response';
import { AccountResponseDto } from '../../account/dto/account.dto';
import { AuthenticationService } from '../services/authentication.service';
import {
  LoginDto,
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
} from '../dto/authentication.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../guards/session-auth.guard';

@ApiTags('authentication')
@ApiExtraModels(ProblemDetailsDto)
@Controller('auth')
export class AuthenticationController {
  constructor(
    private readonly authentication: AuthenticationService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly logger?: StructuredLoggerService,
  ) {}

  @Post('login')
  @UseGuards(OriginGuard, RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Create a session with an account, password, and optional TOTP MFA code',
  })
  @ApiOkResponse({ type: AccountResponseDto })
  @ApiResponse(problemDetailsResponse(400, 'Invalid login data'))
  @ApiResponse(
    problemDetailsResponse(401, 'Email, password, or MFA code is incorrect'),
  )
  @ApiResponse(problemDetailsResponse(403, 'Origin is not allowed'))
  @ApiResponse(problemDetailsResponse(423, 'Account is temporarily locked'))
  @ApiResponse(problemDetailsResponse(429, 'Too many login attempts'))
  async login(
    @Body() input: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AccountResponseDto> {
    try {
      const account = await this.authentication.login(input, response, {
        userAgent: request.get('user-agent') ?? null,
        ipAddress: request.ip ?? null,
      });
      setRequestContextAccountId(account.id);
      this.logger?.logEvent(
        'info',
        'auth_login_succeeded',
        { accountId: account.id },
        AuthenticationController.name,
      );
      return account;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        this.metrics?.recordAuthFailure('invalid_credentials');
        markAuthFailureRecorded();
        this.logger?.logEvent(
          'warn',
          'auth_login_failed',
          { reason: 'invalid_credentials' },
          AuthenticationController.name,
        );
      }
      throw error;
    }
  }

  @Post('logout')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({ summary: 'Revoke the current session' })
  @ApiNoContentResponse()
  @ApiResponse(problemDetailsResponse(401, 'A valid session is required'))
  @ApiResponse(problemDetailsResponse(403, 'Origin is not allowed'))
  async logout(
    @Req() request: Request & AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authentication.logout(
      request.principal.sessionId,
      request.principal.accountId,
    );
    this.authentication.clearCookie(response);
    this.logger?.logEvent(
      'info',
      'auth_logout_succeeded',
      {
        accountId: request.principal.accountId,
        sessionId: request.principal.sessionId,
      },
      AuthenticationController.name,
    );
  }

  @Post('logout-all')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({
    summary:
      'Revoke all active sessions for the authenticated account across all devices',
  })
  async logoutAll(
    @Req() request: Request & AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ revokedSessions: number }> {
    const revokedSessions = await this.authentication.logoutAll(
      request.principal.accountId,
    );
    this.authentication.clearCookie(response);
    return { revokedSessions };
  }

  @Post('password-reset/request')
  @UseGuards(OriginGuard, RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Request a time-limited password reset token without leaking account existence',
  })
  requestPasswordReset(
    @Body() input: PasswordResetRequestDto,
  ): Promise<{ accepted: true }> {
    return this.authentication.requestPasswordReset(input.email);
  }

  @Post('password-reset/confirm')
  @UseGuards(OriginGuard, RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Confirm a password reset token, update password, and revoke existing sessions',
  })
  confirmPasswordReset(
    @Body() input: PasswordResetConfirmDto,
  ): Promise<{ updated: true }> {
    return this.authentication.confirmPasswordReset(
      input.token,
      input.newPassword,
    );
  }
}
