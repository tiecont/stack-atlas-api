import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ORG_MEMBER_STATUSES,
  ORG_ROLES,
  type OrgMemberStatus,
  type OrgRole,
} from '../types/organizations.types';

export class CreateOrganizationDto {
  @ApiProperty({ example: 'acme-engineering' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/)
  slug!: string;

  @ApiProperty({ example: 'Acme Engineering' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: 'acme.example' })
  @IsOptional()
  @IsString()
  @MaxLength(253)
  primaryDomain?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  aiEnabled?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  zeroDataRetention?: boolean;
}

export class UpdateOrganizationGovernanceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  aiEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  zeroDataRetention?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_tld: false, protocols: ['https'] })
  @MaxLength(512)
  byoLlmEndpoint?: string | null;
}

export class CreateWorkspaceDto {
  @ApiProperty({ example: 'platform-core' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?$/)
  slug!: string;

  @ApiProperty({ example: 'Platform Core' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;
}

export class CreateTeamDto {
  @ApiProperty({ example: 'SRE & Runtime' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: 'sre-runtime' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  slug?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  workspaceId?: string;
}

export class AddOrgMemberDto {
  @ApiProperty({ example: 'engineer@acme.example' })
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({ enum: ORG_ROLES, default: 'MEMBER' })
  @IsOptional()
  @IsIn(ORG_ROLES)
  role?: OrgRole;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  teamId?: string;
}

export class UpdateOrgMemberDto {
  @ApiPropertyOptional({ enum: ORG_ROLES })
  @IsOptional()
  @IsIn(ORG_ROLES)
  role?: OrgRole;

  @ApiPropertyOptional({ enum: ORG_MEMBER_STATUSES })
  @IsOptional()
  @IsIn(ORG_MEMBER_STATUSES)
  status?: OrgMemberStatus;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  teamId?: string | null;
}

export class CreateApiKeyDto {
  @ApiProperty({ example: 'CI Telemetry Key' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  name!: string;

  @ApiProperty({
    type: [String],
    example: ['analytics:read', 'content:read'],
  })
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  scopes!: string[];

  @ApiPropertyOptional({ minimum: 1, maximum: 365 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  expiresInDays?: number;
}

export class CreateScimTokenDto {
  @ApiProperty({ example: 'Okta SCIM Connector' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  name!: string;
}

export class SsoDiscoverDto {
  @ApiProperty({ example: 'alice@acme.example' })
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(254)
  email!: string;
}

export class ConfigureSsoProviderDto {
  @ApiPropertyOptional({ enum: ['OIDC', 'SAML'], default: 'OIDC' })
  @IsOptional()
  @IsIn(['OIDC', 'SAML'])
  protocol?: 'OIDC' | 'SAML';

  @ApiPropertyOptional({ enum: ['oidc', 'saml'] })
  @IsOptional()
  @IsIn(['oidc', 'saml'])
  providerType?: 'oidc' | 'saml';

  @ApiPropertyOptional({ example: 'acme.example' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(253)
  domain?: string;

  @ApiPropertyOptional({ type: [String], example: ['acme.example'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  domains?: string[];

  @ApiProperty({ example: 'https://idp.acme.example' })
  @IsUrl({ require_tld: false, protocols: ['https'] })
  @MaxLength(512)
  issuerUrl!: string;

  @ApiPropertyOptional({ example: 'stack-atlas-client' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  clientId?: string;

  @ApiPropertyOptional({ writeOnly: true })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  clientSecret?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_tld: false, protocols: ['https'] })
  @MaxLength(512)
  authorizationEndpoint?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_tld: false, protocols: ['https'] })
  @MaxLength(512)
  tokenEndpoint?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  enforced?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  jitProvisioning?: boolean;

  @ApiPropertyOptional({ example: 'https://idp.acme.example/saml/metadata' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  idpEntityId?: string;

  @ApiPropertyOptional({ example: 'https://idp.acme.example/saml/sso' })
  @IsOptional()
  @IsUrl({ require_tld: false, protocols: ['https'] })
  @MaxLength(512)
  idpSsoUrl?: string;

  @ApiPropertyOptional({
    description:
      'PEM-encoded X.509 certificate of the SAML 2.0 Identity Provider',
  })
  @IsOptional()
  @IsString()
  @MaxLength(8192)
  idpX509CertPem?: string;

  @ApiPropertyOptional({
    example:
      'https://api.stack-atlas.example/api/v1/auth/sso/org/saml/metadata',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  spEntityId?: string;

  @ApiPropertyOptional({
    example: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  samlNameIdFormat?: string;
}

export class SamlAcsDto {
  @ApiProperty({ description: 'Base64-encoded SAML 2.0 Response XML' })
  @IsString()
  @MinLength(16)
  @MaxLength(524_288)
  SAMLResponse!: string;

  @ApiPropertyOptional({ description: 'Optional SAML RelayState value' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  RelayState?: string;
}

export class SsoCallbackDto {
  @ApiProperty({
    description: 'One-time state token generated by /auth/sso/:orgId/authorize',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(512)
  state!: string;

  @ApiPropertyOptional({
    description:
      'OIDC authorization code to exchange at the IdP token endpoint',
  })
  @IsOptional()
  @IsString()
  @MinLength(4)
  @MaxLength(2048)
  code?: string;

  @ApiPropertyOptional({
    description:
      'Signed OIDC ID token (JWT) verified against client secret or IdP JWKS',
  })
  @IsOptional()
  @IsString()
  @MinLength(16)
  @MaxLength(16_384)
  idToken?: string;
}

export class CreateOrgInvitationDto {
  @ApiProperty({ example: 'invitee@acme.example' })
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({ enum: ORG_ROLES, default: 'MEMBER' })
  @IsOptional()
  @IsIn(ORG_ROLES)
  role?: OrgRole;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  teamId?: string;
}
