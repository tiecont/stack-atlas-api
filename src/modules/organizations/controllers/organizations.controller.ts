import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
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
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import {
  RequireApiKeyScopes,
  SessionOrApiKeyGuard,
  type ApiKeyAuthenticatedRequest,
} from '../guards/api-key-auth.guard';
import {
  AddOrgMemberDto,
  CreateApiKeyDto,
  CreateOrgInvitationDto,
  CreateOrganizationDto,
  CreateScimTokenDto,
  CreateTeamDto,
  CreateWorkspaceDto,
  UpdateOrgMemberDto,
  UpdateOrganizationGovernanceDto,
} from '../dto/organizations.dto';
import { OrganizationsService } from '../services/organizations.service';
import { ScimService } from '../services/scim.service';

@ApiTags('organizations')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(ProblemDetailsDto)
@Controller('organizations')
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    private readonly scim: ScimService,
  ) {}

  @Get()
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List organizations the authenticated user belongs to',
  })
  async list(@Req() request: Request & AuthenticatedRequest) {
    const items = await this.organizations.listForUser(
      request.principal.accountId,
    );
    return {
      items: items.map((org) => ({
        ...org,
        createdAt: org.createdAt.toISOString(),
        updatedAt: org.updatedAt.toISOString(),
      })),
    };
  }

  @Post()
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Create a new organization with default workspace and owner membership',
  })
  async create(
    @Body() input: CreateOrganizationDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const org = await this.organizations.createOrganization(
      request.principal.accountId,
      input,
    );
    return {
      ...org,
      createdAt: org.createdAt.toISOString(),
      updatedAt: org.updatedAt.toISOString(),
    };
  }

  @Get(':orgId')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get organization details' })
  async get(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const org = await this.organizations.getOrganization(
      orgId,
      request.principal.accountId,
    );
    return {
      ...org,
      createdAt: org.createdAt.toISOString(),
      updatedAt: org.updatedAt.toISOString(),
    };
  }

  @Patch(':orgId/governance')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Update organization AI copilot governance, ZDR, and BYO-LLM settings',
  })
  async updateGovernance(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: UpdateOrganizationGovernanceDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const org = await this.organizations.updateGovernance(
      orgId,
      request.principal.accountId,
      input,
    );
    return {
      ...org,
      createdAt: org.createdAt.toISOString(),
      updatedAt: org.updatedAt.toISOString(),
    };
  }

  @Get(':orgId/workspaces')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List workspaces within an organization (RLS-scoped)',
  })
  async listWorkspaces(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const items = await this.organizations.listWorkspaces(
      orgId,
      request.principal.accountId,
    );
    return {
      items: items.map((w) => ({
        ...w,
        organizationId: w.orgId,
        createdAt: w.createdAt.toISOString(),
      })),
    };
  }

  @Post(':orgId/workspaces')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create a workspace inside an organization' })
  async createWorkspace(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: CreateWorkspaceDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const w = await this.organizations.createWorkspace(
      orgId,
      request.principal.accountId,
      input,
    );
    return {
      ...w,
      organizationId: w.orgId,
      createdAt: w.createdAt.toISOString(),
    };
  }

  @Get(':orgId/teams')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List teams within an organization' })
  async listTeams(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const items = await this.organizations.listTeams(
      orgId,
      request.principal.accountId,
    );
    return {
      items: items.map((t) => ({
        ...t,
        organizationId: t.orgId,
        slug: t.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, ''),
        createdAt: t.createdAt.toISOString(),
      })),
    };
  }

  @Post(':orgId/teams')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create a team inside an organization' })
  async createTeam(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: CreateTeamDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const t = await this.organizations.createTeam(
      orgId,
      request.principal.accountId,
      input,
    );
    return {
      ...t,
      organizationId: t.orgId,
      slug:
        input.slug ??
        t.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, ''),
      createdAt: t.createdAt.toISOString(),
    };
  }

  @Get(':orgId/members')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List organization members and RBAC roles' })
  async listMembers(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const items = await this.organizations.listMembers(
      orgId,
      request.principal.accountId,
    );
    return {
      items: items.map((m) => ({
        ...m,
        accountId: m.userId,
        joinedAt: m.createdAt.toISOString(),
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  @Post(':orgId/members')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Add or update an organization member by email' })
  async addMember(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: AddOrgMemberDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const m = await this.organizations.addMemberByEmail(
      orgId,
      request.principal.accountId,
      input,
    );
    return {
      ...m,
      accountId: m.userId,
      joinedAt: m.createdAt.toISOString(),
      createdAt: m.createdAt.toISOString(),
    };
  }

  @Patch(':orgId/members/:userId')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Update a member RBAC role, status, or team assignment',
  })
  async updateMember(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() input: UpdateOrgMemberDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const m = await this.organizations.updateMember(
      orgId,
      userId,
      request.principal.accountId,
      input,
    );
    return {
      ...m,
      accountId: m.userId,
      joinedAt: m.createdAt.toISOString(),
      createdAt: m.createdAt.toISOString(),
    };
  }

  @Put(':orgId/members/:userId')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Update a member RBAC role, status, or team assignment (PUT)',
  })
  putMember(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() input: UpdateOrgMemberDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.updateMember(orgId, userId, input, request);
  }

  @Delete(':orgId/members/:userId')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Remove a member from an organization' })
  removeMember(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Req() request: Request & AuthenticatedRequest,
  ): Promise<void> {
    return this.organizations.removeMember(
      orgId,
      userId,
      request.principal.accountId,
    );
  }

  @Get(':orgId/api-keys')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List scoped organization API keys (hashes never returned)',
  })
  async listApiKeys(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const items = await this.organizations.listApiKeys(
      orgId,
      request.principal.accountId,
    );
    return {
      items: items.map((k) => ({
        ...k,
        prefix: k.keyPrefix,
        expiresAt: k.expiresAt?.toISOString() ?? null,
        revokedAt: k.revokedAt?.toISOString() ?? null,
        lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
        createdAt: k.createdAt.toISOString(),
      })),
    };
  }

  @Post(':orgId/api-keys')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Create a scoped sa_live_ organization API key (raw key shown once)',
  })
  async createApiKey(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: CreateApiKeyDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const result = await this.organizations.createApiKey(
      orgId,
      request.principal.accountId,
      input,
    );
    const serialized = {
      ...result.apiKey,
      prefix: result.apiKey.keyPrefix,
      expiresAt: result.apiKey.expiresAt?.toISOString() ?? null,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: result.apiKey.createdAt.toISOString(),
    };
    return {
      ...serialized,
      key: result.rawKey,
      rawKey: result.rawKey,
      apiKey: serialized,
    };
  }

  @Delete(':orgId/api-keys/:keyId')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Revoke a scoped organization API key' })
  revokeApiKey(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('keyId', new ParseUUIDPipe()) keyId: string,
    @Req() request: Request & AuthenticatedRequest,
  ): Promise<void> {
    return this.organizations.revokeApiKey(
      orgId,
      keyId,
      request.principal.accountId,
    );
  }

  @Get(':orgId/scim-tokens')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List SCIM 2.0 provisioning tokens for the organization',
  })
  async listScimTokens(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const items = await this.scim.listScimTokens(
      orgId,
      request.principal.accountId,
    );
    return {
      items: items.map((t) => ({
        ...t,
        prefix: t.tokenPrefix,
        revokedAt: t.revokedAt?.toISOString() ?? null,
        lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
        createdAt: t.createdAt.toISOString(),
      })),
    };
  }

  @Post(':orgId/scim-tokens')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Generate a SCIM 2.0 Bearer provisioning token for the organization',
  })
  async createScimTokenCanonical(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: CreateScimTokenDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const result = await this.scim.createScimToken(
      orgId,
      request.principal.accountId,
      input.name,
    );
    const serialized = {
      ...result.tokenRecord,
      prefix: result.tokenRecord.tokenPrefix,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: result.tokenRecord.createdAt.toISOString(),
    };
    return {
      ...serialized,
      token: result.bearerToken,
      bearerToken: result.bearerToken,
    };
  }

  @Delete(':orgId/scim-tokens/:tokenId')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Revoke a SCIM 2.0 provisioning token' })
  revokeScimToken(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('tokenId', new ParseUUIDPipe()) tokenId: string,
    @Req() request: Request & AuthenticatedRequest,
  ): Promise<void> {
    return this.scim.revokeScimToken(
      orgId,
      tokenId,
      request.principal.accountId,
    );
  }

  @Post(':orgId/scim/tokens')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Generate a SCIM 2.0 Bearer provisioning token (alias)',
  })
  createScimToken(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: CreateScimTokenDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.createScimTokenCanonical(orgId, input, request);
  }

  @Get(':orgId/invitations')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List organization invitations (admin only)' })
  async listInvitations(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const items = await this.organizations.listInvitations(
      orgId,
      request.principal.accountId,
    );
    return {
      items: items.map((inv) => ({
        ...inv,
        expiresAt: inv.expiresAt.toISOString(),
        respondedAt: inv.respondedAt ? inv.respondedAt.toISOString() : null,
        createdAt: inv.createdAt.toISOString(),
      })),
    };
  }

  @Post(':orgId/invitations')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Create a pending organization invitation and enqueue encrypted invite email',
  })
  async createInvitation(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: CreateOrgInvitationDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const inv = await this.organizations.createInvitation(
      orgId,
      request.principal.accountId,
      input,
    );
    return {
      ...inv,
      expiresAt: inv.expiresAt.toISOString(),
      createdAt: inv.createdAt.toISOString(),
    };
  }

  @Delete(':orgId/invitations/:invitationId')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Revoke a pending organization invitation' })
  revokeInvitation(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
    @Req() request: Request & AuthenticatedRequest,
  ): Promise<void> {
    return this.organizations.revokeInvitation(
      orgId,
      invitationId,
      request.principal.accountId,
    );
  }

  @Get(':orgId/analytics/overview')
  @UseGuards(SessionOrApiKeyGuard)
  @RequireApiKeyScopes('analytics:read')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Manager cohort analytics overview across teams, evidence tiers, and submissions',
  })
  async getAnalyticsOverview(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req()
    request: Request &
      Partial<AuthenticatedRequest> &
      ApiKeyAuthenticatedRequest,
  ) {
    const overview = await this.organizations.getAnalyticsOverview(
      orgId,
      request.principal?.accountId ?? null,
      { apiKeyVerified: Boolean(request.apiKeyPrincipal) },
    );
    return {
      ...overview,
      organizationId: overview.orgId,
      avgMasteryRate: overview.avgMasteryRate,
      submissionsPassed: overview.passedSubmissions,
      submissionsTotal: overview.totalSubmissions,
      dueReviewsCount: overview.dueReviewsCount,
      skillMatrix: overview.skillMatrix,
      cohorts: overview.teamBreakdown.map((team) => ({
        teamId: team.teamId,
        teamName: team.teamName,
        members: team.memberCount,
        completionRate: team.completionRatePercent,
        passRate: team.passRatePercent,
      })),
    };
  }
}
