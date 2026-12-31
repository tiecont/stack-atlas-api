import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
import { OriginGuard } from '../../../common/http/security/origin.guard';
import { RateLimit } from '../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../common/http/security/rate-limit.guard';
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import {
  ClaimCertificateDto,
  RevokeCertificateDto,
} from '../dto/credentials.dto';
import { CredentialsService } from '../services/credentials.service';
import {
  CREDENTIAL_TYPES,
  type CredentialType,
} from '../types/credentials.types';

@ApiTags('credentials')
@ApiExtraModels(ProblemDetailsDto)
@Controller()
export class CredentialsController {
  constructor(private readonly credentials: CredentialsService) {}

  @Post('learning/certificates/claim')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @ApiCookieAuth('sessionCookie')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Claim a cryptographically signed Open Badges 3.0 Ed25519 skill certificate from server-verified learning evidence',
  })
  async claimCertificate(
    @Body() input: ClaimCertificateDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const cert = await this.credentials.claimCertificate(
      request.principal.accountId,
      input,
    );
    return serializeCertificate(cert);
  }

  @Get('learning/certificates')
  @UseGuards(SessionAuthGuard)
  @ApiCookieAuth('sessionCookie')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'List Open Badges 3.0 skill certificates issued to the current learner',
  })
  async listMyCertificates(@Req() request: Request & AuthenticatedRequest) {
    const items = await this.credentials.listMyCertificates(
      request.principal.accountId,
    );
    return { items: items.map(serializeCertificate) };
  }

  @Get('credentials/eligibility')
  @UseGuards(SessionAuthGuard)
  @ApiCookieAuth('sessionCookie')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Evaluate 3-tier Open Badges 3.0 certificate rubric eligibility across paths, domains, and exercise tracks',
  })
  getEligibility(
    @Req() request: Request & AuthenticatedRequest,
    @Query('credentialType') credentialType?: string,
    @Query('subjectSlug') subjectSlug?: string,
  ) {
    let parsedType: CredentialType | undefined;
    if (credentialType !== undefined && credentialType.trim() !== '') {
      if (!CREDENTIAL_TYPES.includes(credentialType as CredentialType)) {
        throw new BadRequestException(
          `credentialType must be one of ${CREDENTIAL_TYPES.join(', ')}.`,
        );
      }
      parsedType = credentialType as CredentialType;
    }
    return this.credentials.getEligibility(request.principal.accountId, {
      ...(parsedType ? { credentialType: parsedType } : {}),
      ...(subjectSlug?.trim() ? { subjectSlug: subjectSlug.trim() } : {}),
    });
  }

  @Get('credentials/jwks.json')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    summary:
      'Public RFC 8037 Ed25519 JWK Set for verifying Stack Atlas Open Badges 3.0 certificates',
  })
  getJwks() {
    return this.credentials.getJwks();
  }

  @Get('credentials/:certificateId/verify')
  @UseGuards(RateLimitGuard)
  @RateLimit('public_catalog')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Publicly verify an Open Badges 3.0 Ed25519 skill certificate signature and revocation status',
  })
  verifyCertificate(
    @Param('certificateId', new ParseUUIDPipe()) certificateId: string,
  ) {
    return this.credentials.verifyCertificate(certificateId);
  }

  @Post('organizations/:orgId/credentials/:certificateId/revoke')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @ApiCookieAuth('sessionCookie')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Revoke an organization-scoped verifiable skill certificate',
  })
  async revokeCertificate(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('certificateId', new ParseUUIDPipe()) certificateId: string,
    @Body() input: RevokeCertificateDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const cert = await this.credentials.revokeCertificate(
      orgId,
      certificateId,
      request.principal.accountId,
      input.reason,
    );
    return serializeCertificate(cert);
  }
}

function serializeCertificate(cert: {
  id: string;
  orgId: string | null;
  credentialType: string;
  subjectSlug: string;
  subjectTitle: string;
  recipientLabel: string;
  evidenceSnapshot: Record<string, unknown>;
  credentialJsonLd: Record<string, unknown>;
  proofSignature: string;
  keyId: string;
  issuedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  revocationReason: string | null;
}) {
  const issuerObj = cert.credentialJsonLd['issuer'] as
    { id?: string } | undefined;
  return {
    id: cert.id,
    orgId: cert.orgId,
    credentialType: cert.credentialType,
    subjectSlug: cert.subjectSlug,
    title: cert.subjectTitle,
    subjectTitle: cert.subjectTitle,
    recipientLabel: cert.recipientLabel,
    issuerDid: issuerObj?.id ?? '/api/v1/credentials/jwks.json',
    verifyPath: `/api/v1/credentials/${cert.id}/verify`,
    verificationUrl: `/verify/${cert.id}/`,
    evidenceSummary: cert.evidenceSnapshot,
    credential: cert.credentialJsonLd,
    credentialJsonLd: cert.credentialJsonLd,
    proofSignature: cert.proofSignature,
    keyId: cert.keyId,
    issuedAt: cert.issuedAt.toISOString(),
    expiresAt: cert.expiresAt?.toISOString() ?? null,
    revokedAt: cert.revokedAt?.toISOString() ?? null,
    revocationReason: cert.revocationReason,
  };
}
