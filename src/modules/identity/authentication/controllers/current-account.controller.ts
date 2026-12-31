import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { OriginGuard } from '../../../../common/http/security/origin.guard';
import { RateLimit } from '../../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../../common/http/security/rate-limit.guard';
import { ProblemDetailsDto } from '../../../../common/openapi/problem-details.dto';
import { problemDetailsResponse } from '../../../../common/openapi/problem-response';
import { AuditService } from '../../../audit/services/audit.service';
import { AccountResponseDto } from '../../account/dto/account.dto';
import { AccountService } from '../../account/services/account.service';
import {
  EraseAccountDto,
  MfaDisableDto,
  MfaVerifyDto,
} from '../dto/authentication.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../guards/session-auth.guard';
import { AuthenticationService } from '../services/authentication.service';

/** Exposes authenticated account identity, RBAC context, TOTP MFA, and GDPR DSAR/erasure endpoints. */
@ApiTags('account')
@ApiExtraModels(ProblemDetailsDto)
@Controller('account')
export class CurrentAccountController {
  constructor(
    private readonly accounts: AccountService,
    private readonly authentication: AuthenticationService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  @Get('me')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({ summary: 'Get the account for the current session' })
  @ApiOkResponse({ type: AccountResponseDto })
  @ApiResponse(problemDetailsResponse(401, 'A valid session is required'))
  current(@Req() request: Request & AuthenticatedRequest): AccountResponseDto {
    return {
      id: request.account.id,
      email: request.account.email,
      createdAt: request.account.createdAt,
    };
  }

  @Get('context')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({
    summary:
      'Get authenticated account, platform roles, permissions, MFA status, and organizations',
  })
  getContext(@Req() request: Request & AuthenticatedRequest) {
    return this.accounts.getAccountContext(
      request.principal.accountId,
      request.principal.sessionId,
    );
  }

  @Post('mfa/setup')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({
    summary: 'Generate a new RFC 6238 TOTP MFA secret and recovery codes',
  })
  setupMfa(@Req() request: Request & AuthenticatedRequest) {
    return this.accounts.setupMfa(request.principal.accountId);
  }

  @Post('mfa/verify')
  @UseGuards(SessionAuthGuard, OriginGuard, RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({ summary: 'Verify a TOTP code and enable MFA on the account' })
  async verifyMfa(
    @Body() input: MfaVerifyDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const result = await this.accounts.verifyAndEnableMfa(
      request.principal.accountId,
      input.code,
    );
    await this.audit?.record({
      actorAccountId: request.principal.accountId,
      actorSessionId: request.principal.sessionId,
      action: 'account.mfa_enabled',
      resourceType: 'account',
      resourceId: request.principal.accountId,
      outcome: 'succeeded',
    });
    return result;
  }

  @Post('mfa/disable')
  @UseGuards(SessionAuthGuard, OriginGuard, RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({
    summary:
      'Disable TOTP MFA on the account after verifying TOTP code or password',
  })
  async disableMfa(
    @Body() input: MfaDisableDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const result = await this.accounts.disableMfa(
      request.principal.accountId,
      input,
    );
    await this.audit?.record({
      actorAccountId: request.principal.accountId,
      actorSessionId: request.principal.sessionId,
      action: 'account.mfa_disabled',
      resourceType: 'account',
      resourceId: request.principal.accountId,
      outcome: 'succeeded',
    });
    return result;
  }

  @Get('dsar-export')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({
    summary:
      'Export structured GDPR Data Subject Access Request (DSAR) JSON for current account',
  })
  dsarExport(@Req() request: Request & AuthenticatedRequest) {
    return this.accounts.exportDsarData(request.principal.accountId);
  }

  @Post('erase')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({
    summary:
      'Perform GDPR tombstone anonymization preserving immutable revision FK integrity and revoking sessions',
  })
  async erase(
    @Req() request: Request & AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
    @Body() body: EraseAccountDto,
  ): Promise<{ erased: true }> {
    if (body.confirmation?.trim() !== 'ERASE MY ACCOUNT') {
      throw new BadRequestException(
        'Exact confirmation phrase "ERASE MY ACCOUNT" is required.',
      );
    }
    await this.accounts.eraseAccount(request.principal.accountId);
    this.authentication.clearCookie(response);
    await this.audit?.record({
      actorAccountId: request.principal.accountId,
      actorSessionId: request.principal.sessionId,
      action: 'account.gdpr_erased',
      resourceType: 'account',
      resourceId: request.principal.accountId,
      outcome: 'succeeded',
      metadata: { confirmed: true },
    });
    return { erased: true };
  }
}
