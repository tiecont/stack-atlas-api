import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import type { AuthenticatedRequest } from '../../identity/authentication/guards/session-auth.guard';
import {
  RequireApiKeyScopes,
  SessionOrApiKeyGuard,
  type ApiKeyAuthenticatedRequest,
} from '../../organizations/guards/api-key-auth.guard';
import {
  AuditEventResponseDto,
  AuditEventsListResponseDto,
  ListAuditEventsQueryDto,
} from '../dto/audit.dto';
import { AuditService } from '../services/audit.service';

@ApiTags('audit')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(
  ProblemDetailsDto,
  AuditEventResponseDto,
  AuditEventsListResponseDto,
)
@Controller('organizations/:orgId/audit-events')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @UseGuards(SessionOrApiKeyGuard)
  @RequireApiKeyScopes('audit:read')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'List tamper-evident hash-chained organization audit events (default or OCSF; supports session or scoped API key)',
  })
  @ApiOkResponse({ type: AuditEventsListResponseDto })
  list(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Query() query: ListAuditEventsQueryDto,
    @Req()
    request: Request &
      Partial<AuthenticatedRequest> &
      ApiKeyAuthenticatedRequest,
  ): Promise<AuditEventsListResponseDto> {
    return this.audit.listOrgAuditEvents(
      orgId,
      request.principal?.accountId ?? null,
      query,
      { apiKeyVerified: Boolean(request.apiKeyPrincipal) },
    );
  }
}
