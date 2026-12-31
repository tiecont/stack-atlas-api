import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { OriginGuard } from '../../../../common/http/security/origin.guard';
import { RateLimit } from '../../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../../common/http/security/rate-limit.guard';
import { ProblemDetailsDto } from '../../../../common/openapi/problem-details.dto';
import {
  ChangePasswordDto,
  ConfirmEmailChangeDto,
  RequestEmailChangeDto,
  UpdatePreferencesDto,
  UpdateProfileDto,
} from '../../account/dto/account-settings.dto';
import { AccountSettingsService } from '../../account/services/account-settings.service';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../guards/session-auth.guard';

@ApiTags('account')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(ProblemDetailsDto)
@Controller('account')
export class AccountSettingsController {
  constructor(
    @Inject(AccountSettingsService)
    private readonly settings: AccountSettingsService,
  ) {}

  @Get('profile')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get authenticated learner profile settings (RLS-scoped)',
  })
  getProfile(@Req() request: Request & AuthenticatedRequest) {
    return this.settings.getProfile(
      request.principal.accountId,
      request.account.email,
    );
  }

  @Patch('profile')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Update authenticated learner profile and onboarding completion state',
  })
  updateProfile(
    @Body() input: UpdateProfileDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.settings.updateProfile(
      request.principal.accountId,
      request.account.email,
      input,
    );
  }

  @Get('preferences')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Get authenticated account theme, locale, editor, and digest preferences',
  })
  getPreferences(@Req() request: Request & AuthenticatedRequest) {
    return this.settings.getPreferences(request.principal.accountId);
  }

  @Patch('preferences')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Update authenticated account theme, locale, editor, and digest preferences',
  })
  updatePreferences(
    @Body() input: UpdatePreferencesDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.settings.updatePreferences(request.principal.accountId, input);
  }

  @Post('password')
  @UseGuards(SessionAuthGuard, OriginGuard, RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Change account password in-session and revoke all other active sessions',
  })
  changePassword(
    @Body() input: ChangePasswordDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.settings.changePassword(
      request.principal.accountId,
      request.account.email,
      request.principal.sessionId,
      input,
    );
  }

  @Post('email/request')
  @UseGuards(SessionAuthGuard, OriginGuard, RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Request an email change by dispatching a 6-digit OTP to the new email',
  })
  requestEmailChange(
    @Body() input: RequestEmailChangeDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.settings.requestEmailChange(
      request.principal.accountId,
      request.account.email,
      input,
    );
  }

  @Post('email/confirm')
  @UseGuards(SessionAuthGuard, OriginGuard, RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Confirm a pending email change using the 6-digit OTP',
  })
  confirmEmailChange(
    @Body() input: ConfirmEmailChangeDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.settings.confirmEmailChange(request.principal.accountId, input);
  }

  @Get('sessions')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'List active sessions and device metadata for the authenticated account',
  })
  async listSessions(@Req() request: Request & AuthenticatedRequest) {
    const items = await this.settings.listSessions(
      request.principal.accountId,
      request.principal.sessionId,
    );
    return { items };
  }

  @Delete('sessions/:sessionId')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Revoke a specific active session owned by the authenticated account',
  })
  revokeSession(
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.settings.revokeSession(
      request.principal.accountId,
      sessionId,
      request.principal.sessionId,
    );
  }

  @Get('security-events')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'List the last 20 personal security audit events for the authenticated account',
  })
  listSecurityEvents(
    @Req() request: Request & AuthenticatedRequest,
    @Query('limit') limit?: string,
  ) {
    const parsed = limit ? Number.parseInt(limit, 10) : 20;
    return this.settings.listSecurityEvents(
      request.principal.accountId,
      Number.isFinite(parsed) ? parsed : 20,
    );
  }

  @Get('invitations')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'List pending organization invitations for the authenticated account',
  })
  async listPendingInvitations(@Req() request: Request & AuthenticatedRequest) {
    const items = await this.settings.listPendingInvitations(
      request.principal.accountId,
      request.account.email,
    );
    return { items };
  }

  @Post('invitations/:invitationId/accept')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Accept a pending organization invitation' })
  acceptInvitation(
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.settings.acceptInvitation(
      invitationId,
      request.principal.accountId,
      request.account.email,
    );
  }

  @Post('invitations/:invitationId/decline')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Decline a pending organization invitation' })
  declineInvitation(
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.settings.declineInvitation(
      invitationId,
      request.principal.accountId,
      request.account.email,
    );
  }
}
