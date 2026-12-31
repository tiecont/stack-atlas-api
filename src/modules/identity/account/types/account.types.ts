export type AccountStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED';

export interface Account {
  id: string;
  email: string;
  createdAt: string;
  status?: AccountStatus;
}

export interface AccountCredentials {
  account: Account;
  passwordHash: string;
  status?: AccountStatus;
  failedLoginCount?: number;
  lockedUntil?: Date | null;
  mfaEnabled?: boolean;
  mfaSecretEncrypted?: string | null;
  mfaLastUsedStep?: number | null;
  mfaRecoveryCodeHashes?: string[];
}

export interface AccountSecurityProfile {
  account: Account;
  status: AccountStatus;
  mfaEnabled: boolean;
  mfaSecretEncrypted: string | null;
  mfaPendingSecretEncrypted?: string | null;
  mfaLastUsedStep?: number | null;
}

export interface AccountOrganizationMembershipSummary {
  orgId: string;
  slug: string;
  name: string;
  role: string;
  status: string;
}

export interface AccountContextView {
  account: Account;
  platformRoles: string[];
  permissions: string[];
  mfaEnabled: boolean;
  organizations: AccountOrganizationMembershipSummary[];
}
