export const ORG_ROLES = [
  'ORG_OWNER',
  'ORG_ADMIN',
  'TEAM_MANAGER',
  'MEMBER',
] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const ORG_MEMBER_STATUSES = ['ACTIVE', 'INVITED', 'SUSPENDED'] as const;
export type OrgMemberStatus = (typeof ORG_MEMBER_STATUSES)[number];

export interface OrganizationRecord {
  id: string;
  slug: string;
  name: string;
  primaryDomain: string | null;
  aiEnabled: boolean;
  zeroDataRetention: boolean;
  byoLlmEndpoint: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkspaceRecord {
  id: string;
  orgId: string;
  slug: string;
  name: string;
  createdAt: Date;
}

export interface TeamRecord {
  id: string;
  orgId: string;
  workspaceId: string | null;
  name: string;
  externalId: string | null;
  memberCount: number;
  createdAt: Date;
}

export interface OrgMemberRecord {
  id: string;
  orgId: string;
  userId: string;
  email: string;
  teamId: string | null;
  role: OrgRole;
  status: OrgMemberStatus;
  createdAt: Date;
}

export interface SsoProviderRecord {
  id: string;
  orgId: string;
  protocol: 'OIDC' | 'SAML';
  domain: string;
  domains: string[];
  issuerUrl: string;
  clientId: string;
  clientSecretEncrypted?: string | null;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  enabled: boolean;
  enforced: boolean;
  jitProvisioning: boolean;
  idpEntityId?: string | null;
  idpSsoUrl?: string | null;
  idpX509CertPem?: string | null;
  spEntityId?: string | null;
  samlNameIdFormat?: string | null;
  updatedAt: Date;
}

export interface SsoAuthStateRecord {
  stateHash: string;
  orgId: string;
  codeVerifier: string;
  nonce: string;
  redirectUri: string;
  expiresAt: Date;
}

export interface ApiKeySummaryRecord {
  id: string;
  orgId: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export interface ApiKeyAuthRecord extends ApiKeySummaryRecord {
  keyHash: string;
  createdBy?: string | null;
}

export interface ScimTokenSummaryRecord {
  id: string;
  orgId: string;
  name: string;
  tokenPrefix: string;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export interface ScimTokenAuthRecord extends ScimTokenSummaryRecord {
  tokenHash: string;
}

export interface OrgAnalyticsSkillRow {
  domain: string;
  learnersStarted: number;
  learnersPracticed: number;
  learnersVerified: number;
  avgScore: number;
}

export interface OrgAnalyticsTeamRow {
  teamId: string;
  teamName: string;
  memberCount: number;
  passedSubmissions: number;
  totalSubmissions: number;
  passRatePercent: number;
  completionRatePercent: number;
}

export interface OrgAnalyticsOverview {
  orgId: string;
  totalMembers: number;
  activeLearners: number;
  totalSubmissions: number;
  passedSubmissions: number;
  passRatePercent: number;
  avgMasteryRate: number;
  dueReviewsCount: number;
  evidenceByTier: Record<string, number>;
  skillMatrix: OrgAnalyticsSkillRow[];
  teamBreakdown: OrgAnalyticsTeamRow[];
}
