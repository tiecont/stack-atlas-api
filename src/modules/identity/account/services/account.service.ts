import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { CreateAccountDto } from '../dto/account.dto';
import {
  buildOtpAuthUrl,
  decryptAtRest,
  encryptAtRest,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCodeWithStep,
} from '../helpers/totp';
import { AccountRepository } from '../repositories/account.repository';
import type {
  Account,
  AccountCredentials,
  AccountOrganizationMembershipSummary,
  AccountSecurityProfile,
} from '../types/account.types';
import { PasswordHasher } from './password-hasher.service';

/** Applies registration, MFA, password reset, and GDPR policies on accounts. */
@Injectable()
export class AccountService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  async create(input: CreateAccountDto): Promise<Account> {
    const email = normalizeEmail(input.email);
    const passwordHash = await this.passwordHasher.hash(input.password);
    try {
      return await this.accounts.create(randomUUID(), email, passwordHash);
    } catch (error) {
      if (isEmailUniqueViolation(error)) {
        throw new ConflictException(
          'An account with this email already exists.',
        );
      }
      throw error;
    }
  }

  findById(accountId: string): Promise<Account | null> {
    return this.accounts.findById(accountId);
  }

  findForAuthentication(email: string): Promise<AccountCredentials | null> {
    return this.accounts.findCredentialsByEmail(normalizeEmail(email));
  }

  findSecurityProfile(
    accountId: string,
  ): Promise<AccountSecurityProfile | null> {
    return this.accounts.findSecurityProfile(accountId);
  }

  recordFailedLogin(accountId: string) {
    return this.accounts.recordFailedLogin(accountId);
  }

  clearFailedLogins(accountId: string): Promise<void> {
    return this.accounts.clearFailedLogins(accountId);
  }

  listPlatformRoles(accountId: string): Promise<string[]> {
    return this.accounts.listPlatformRoles(accountId);
  }

  async getAccountContext(accountId: string, sessionId: string) {
    const [profile, platformRoles, permissions, organizations] =
      await Promise.all([
        this.accounts.findSecurityProfile(accountId),
        this.accounts.listPlatformRoles(accountId),
        this.accounts.listPlatformPermissions(accountId, sessionId),
        this.accounts.listOrganizationMemberships(accountId),
      ]);
    if (!profile) {
      throw new NotFoundException('Account not found.');
    }
    return {
      account: profile.account,
      platformRoles,
      permissions,
      mfaEnabled: profile.mfaEnabled,
      organizations: organizations.map((org) => ({
        ...org,
        organizationId: org.orgId,
      })),
    };
  }

  listOrganizationMemberships(
    accountId: string,
  ): Promise<AccountOrganizationMembershipSummary[]> {
    return this.accounts.listOrganizationMemberships(accountId);
  }

  async setupMfa(accountId: string): Promise<{
    secret: string;
    otpauthUrl: string;
    recoveryCodes: string[];
  }> {
    const profile = await this.accounts.findSecurityProfile(accountId);
    if (!profile) throw new NotFoundException('Account not found.');
    if (profile.mfaEnabled) {
      throw new ConflictException(
        'MFA is already enabled. Disable MFA before enrolling a new authenticator.',
      );
    }
    const secret = generateTotpSecret();
    const recoveryCodes = generateRecoveryCodes(8);
    const hashedCodes = recoveryCodes.map((code) =>
      hashRecoveryCode(code, accountId),
    );
    await this.accounts.storePendingMfaSecret(
      accountId,
      encryptAtRest(secret, { purpose: 'totp-secret-v1', aad: accountId }),
      hashedCodes,
    );
    return {
      secret,
      otpauthUrl: buildOtpAuthUrl(profile.account.email, secret),
      recoveryCodes,
    };
  }

  async verifyAndEnableMfa(
    accountId: string,
    code: string,
  ): Promise<{ enabled: true; mfaEnabled: true }> {
    const profile = await this.accounts.findSecurityProfile(accountId);
    const pendingEncrypted = profile?.mfaPendingSecretEncrypted;
    if (!profile || !pendingEncrypted) {
      throw new BadRequestException('MFA setup has not been initiated.');
    }
    const secret = decryptAtRest(pendingEncrypted, {
      purpose: 'totp-secret-v1',
      aad: accountId,
    });
    const verification = verifyTotpCodeWithStep(secret, code);
    if (!verification.valid || verification.matchedStep === null) {
      throw new UnauthorizedException('Invalid MFA verification code.');
    }
    await this.accounts.activatePendingMfa(accountId, verification.matchedStep);
    return { enabled: true, mfaEnabled: true };
  }

  async disableMfa(
    accountId: string,
    input: { code?: string; recoveryCode?: string; password?: string },
  ): Promise<{ enabled: false; mfaEnabled: false }> {
    const profile = await this.accounts.findSecurityProfile(accountId);
    if (!profile) throw new NotFoundException('Account not found.');
    if (profile.mfaEnabled && profile.mfaSecretEncrypted) {
      let verified = false;
      const totpOrRecovery = input.code?.trim();
      if (totpOrRecovery && /^\d{6}$/.test(totpOrRecovery)) {
        const secret = decryptAtRest(profile.mfaSecretEncrypted, {
          purpose: 'totp-secret-v1',
          aad: accountId,
        });
        const check = verifyTotpCodeWithStep(secret, totpOrRecovery);
        if (check.valid && check.matchedStep !== null) {
          verified = await this.accounts.claimMfaTotpStep(
            accountId,
            check.matchedStep,
          );
        }
      }
      const candidateRecovery =
        input.recoveryCode?.trim() ||
        (totpOrRecovery && !/^\d{6}$/.test(totpOrRecovery)
          ? totpOrRecovery
          : undefined);
      if (!verified && candidateRecovery) {
        verified = await this.consumeRecoveryCode(accountId, candidateRecovery);
      }
      if (!verified && input.password) {
        const creds = await this.accounts.findCredentialsByEmail(
          profile.account.email,
        );
        if (creds) {
          verified = await this.passwordHasher.verify(
            input.password,
            creds.passwordHash,
          );
        }
      }
      if (!verified) {
        throw new UnauthorizedException(
          'A valid MFA code, recovery code, or current password is required to disable MFA.',
        );
      }
    }
    await this.accounts.setMfaEnabled(accountId, false);
    return { enabled: false, mfaEnabled: false };
  }

  claimMfaTotpStep(accountId: string, step: number): Promise<boolean> {
    return this.accounts.claimMfaTotpStep(accountId, step);
  }

  consumeRecoveryCode(accountId: string, code: string): Promise<boolean> {
    const candidates = [
      hashRecoveryCode(code, accountId),
      hashRecoveryCode(code),
    ];
    return this.accounts.consumeRecoveryCode(accountId, candidates);
  }

  isEnforcedSsoDomain(
    email: string,
    accountId: string,
  ): Promise<{ enforced: boolean; orgId?: string }> {
    return this.accounts.isEnforcedSsoDomain(normalizeEmail(email), accountId);
  }

  async issuePasswordReset(
    email: string,
  ): Promise<{ issued: boolean; resetToken?: string; accountId?: string }> {
    const creds = await this.accounts.findCredentialsByEmail(
      normalizeEmail(email),
    );
    if (!creds || creds.status !== 'ACTIVE') {
      return { issued: false };
    }
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    await this.accounts.createPasswordResetToken(creds.account.id, tokenHash);
    return { issued: true, resetToken: rawToken, accountId: creds.account.id };
  }

  async confirmPasswordReset(
    token: string,
    newPassword: string,
  ): Promise<string> {
    const tokenHash = createHash('sha256').update(token.trim()).digest('hex');
    const newPasswordHash = await this.passwordHasher.hash(newPassword);
    const userId = await this.accounts.consumePasswordResetAndUpdatePassword(
      tokenHash,
      newPasswordHash,
    );
    if (!userId) {
      throw new BadRequestException(
        'Password reset token is invalid or expired.',
      );
    }
    return userId;
  }

  exportDsarData(accountId: string): Promise<Record<string, unknown>> {
    return this.accounts.exportDsarData(accountId);
  }

  async eraseAccount(accountId: string): Promise<void> {
    const randomReplacement = await this.passwordHasher.hash(
      randomBytes(32).toString('hex'),
    );
    await this.accounts.eraseAccountTombstone(accountId, randomReplacement);
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isEmailUniqueViolation(
  error: unknown,
): error is { code: string; constraint: string } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === 'users_email_key'
  );
}
