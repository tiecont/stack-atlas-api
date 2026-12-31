import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { OriginGuard } from '../../../common/http/security/origin.guard';
import { RateLimit } from '../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../common/http/security/rate-limit.guard';
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import {
  ConfigureSsoProviderDto,
  SamlAcsDto,
  SsoCallbackDto,
  SsoDiscoverDto,
} from '../dto/organizations.dto';
import { SsoService } from '../services/sso.service';

@ApiTags('sso')
@ApiExtraModels(ProblemDetailsDto)
@Controller()
export class SsoController {
  constructor(private readonly sso: SsoService) {}

  @Post('auth/sso/discover')
  @UseGuards(RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Email-first enterprise SSO domain discovery' })
  discover(@Body() input: SsoDiscoverDto) {
    return this.sso.discoverByEmail(input.email);
  }

  @Get('organizations/:orgId/sso')
  @UseGuards(SessionAuthGuard)
  @ApiCookieAuth('sessionCookie')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get organization SSO (OIDC/SAML) provider configuration',
  })
  async getProvider(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const provider = await this.sso.getProvider(
      orgId,
      request.principal.accountId,
    );
    return provider
      ? {
          ...provider,
          organizationId: provider.orgId,
          providerType: provider.protocol.toLowerCase(),
          domains: provider.domains,
          enforced: provider.enforced,
          updatedAt: provider.updatedAt.toISOString(),
        }
      : null;
  }

  @Put('organizations/:orgId/sso')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @ApiCookieAuth('sessionCookie')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Configure or update enterprise OIDC/SAML SSO for an organization',
  })
  async configureProvider(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: ConfigureSsoProviderDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const provider = await this.sso.configureProvider(
      orgId,
      request.principal.accountId,
      input,
    );
    return {
      ...provider,
      organizationId: provider.orgId,
      providerType: provider.protocol.toLowerCase(),
      domains: provider.domains,
      enforced: provider.enforced,
      updatedAt: provider.updatedAt.toISOString(),
    };
  }

  @Get('auth/sso/:orgId/authorize')
  @UseGuards(RateLimitGuard)
  @RateLimit('auth_login')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Generate OIDC/SAML PKCE authorization URL with single-use state (pass ?mode=redirect for HTTP 302 redirect)',
  })
  async authorize(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Res({ passthrough: true }) response: Response,
    @Query('redirectUri') redirectUri?: string,
    @Query('mode') mode?: string,
  ) {
    const result = await this.sso.buildAuthorizeUrl(orgId, redirectUri);
    if (mode === 'redirect') {
      response.redirect(HttpStatus.FOUND, result.authorizeUrl);
      return;
    }
    return result;
  }

  @Post('auth/sso/:orgId/callback')
  @UseGuards(RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Complete SSO callback verifying PKCE/OIDC id_token signature, single-use state, nonce, and verified domain',
  })
  callback(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: SsoCallbackDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.sso.handleCallback(orgId, input, response);
  }

  @Get('auth/sso/:orgId/saml/metadata')
  @Header('Content-Type', 'application/samlmetadata+xml; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Generate SAML 2.0 Service Provider (SP) XML Metadata for an organization',
  })
  async samlMetadata(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Res() response: Response,
  ): Promise<void> {
    const xml = await this.sso.getSamlMetadata(orgId);
    response.type('application/samlmetadata+xml; charset=utf-8').send(xml);
  }

  @Post('auth/sso/:orgId/saml/acs')
  @UseGuards(RateLimitGuard)
  @RateLimit('auth_login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'SAML 2.0 HTTP-POST Assertion Consumer Service (ACS) verifying XMLDSig X.509 signature, replay protection, audience, and verified domain',
  })
  samlAcs(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: SamlAcsDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.sso.handleSamlAcs(orgId, input, response);
  }
}
