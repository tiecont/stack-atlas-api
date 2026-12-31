import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { AuditService } from '../../../audit/services/audit.service';
import { OutboxRelayRepository } from '../../../notifications/repositories/outbox-relay.repository';
import type {
  ChangePasswordDto,
  ConfirmEmailChangeDto,
  RequestEmailChangeDto,
  UpdatePreferencesDto,
  UpdateProfileDto,
} from '../dto/account-settings.dto';
import {
  AccountSettingsRepository,
  type AccountPendingInvitationRecord,
  type AccountPreferencesRecord,
  type AccountProfileRecord,
  type ActiveSessionMetadataRecord,
} from '../repositories/account-settings.repository';
import { AccountService, normalizeEmail } from './account.service';
import { PasswordHasher } from './password-hasher.service';

const ALLOWED_AVATAR_URL_PATTERN =
  /^https:\/\/(avatars\.githubusercontent\.com\/|www\.gravatar\.com\/avatar\/)/;
const ALLOWED_GITHUB_HANDLE_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const ALLOWED_LINKEDIN_URL_PATTERN = /^https:\/\/(www\.)?linkedin\.com\//;

@Injectable()
export class AccountSettingsService {
  constructor(
    @Inject(AccountSettingsRepository)
    private readonly repository: AccountSettingsRepository,
    @Inject(AccountService)
    private readonly accounts: AccountService,
    @Inject(PasswordHasher)
    private readonly passwordHasher: PasswordHasher,
    @Optional()
    @Inject(OutboxRelayRepository)
    private readonly outboxRelay?: OutboxRelayRepository,
    @Optional()
    @Inject(AuditService)
    private readonly audit?: AuditService,
  ) {}

  getProfile(accountId: string, email: string): Promise<AccountProfileRecord> {
    return this.repository.getProfile(accountId, email);
  }

  async updateProfile(
    accountId: string,
    email: string,
    input: UpdateProfileDto,
  ): Promise<AccountProfileRecord> {
    if (
      input.avatarUrl !== undefined &&
      input.avatarUrl !== null &&
      input.avatarUrl.trim() !== ''
    ) {
      if (!ALLOWED_AVATAR_URL_PATTERN.test(input.avatarUrl.trim())) {
        throw new BadRequestException(
          'avatarUrl must be an HTTPS URL from avatars.githubusercontent.com or www.gravatar.com/avatar/.',
        );
      }
    }
    if (
      input.githubHandle !== undefined &&
      input.githubHandle !== null &&
      input.githubHandle.trim() !== '' &&
      !ALLOWED_GITHUB_HANDLE_PATTERN.test(input.githubHandle.trim())
    ) {
      throw new BadRequestException('Invalid githubHandle format.');
    }
    if (
      input.linkedinUrl !== undefined &&
      input.linkedinUrl !== null &&
      input.linkedinUrl.trim() !== '' &&
      !ALLOWED_LINKEDIN_URL_PATTERN.test(input.linkedinUrl.trim())
    ) {
      throw new BadRequestException(
        'linkedinUrl must start with https://linkedin.com/ or https://www.linkedin.com/.',
      );
    }

    try {
      return await this.repository.upsertProfile(accountId, email, input);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('That username is already taken.');
      }
      throw error;
    }
  }

  getPreferences(accountId: string): Promise<AccountPreferencesRecord> {
    return this.repository.getPreferences(accountId);
  }

  updatePreferences(
    accountId: string,
    input: UpdatePreferencesDto,
  ): Promise<AccountPreferencesRecord> {
    return this.repository.upsertPreferences(accountId, input);
  }

  async changePassword(
    accountId: string,
    email: string,
    currentSessionId: string,
    input: ChangePasswordDto,
  ): Promise<{ updated: true; revokedOtherSessions: number }> {
    const creds = await this.accounts.findForAuthentication(email);
    if (!creds) {
      throw new UnauthorizedException(
        'Account credentials could not be verified.',
      );
    }
    const valid = await this.passwordHasher.verify(
      input.currentPassword,
      creds.passwordHash,
    );
    if (!valid) {
      throw new UnauthorizedException('Current password is incorrect.');
    }
    if (input.currentPassword === input.newPassword) {
      throw new BadRequestException(
        'New password must be different from your current password.',
      );
    }

    const newHash = await this.passwordHasher.hash(input.newPassword);
    const { revokedOtherSessions } =
      await this.repository.updatePasswordAndRevokeOtherSessions(
        accountId,
        currentSessionId,
        newHash,
      );

    await this.outboxRelay?.enqueueEmail({
      accountId,
      recipientEmail: email,
      templateKey: 'password_changed_alert',
      subject: 'Your Stack Atlas password was changed',
      payload: {
        textBody: `Your password was updated and ${revokedOtherSessions} other active session(s) were revoked.`,
      },
    });

    await this.audit?.record({
      actorAccountId: accountId,
      actorSessionId: currentSessionId,
      action: 'account.password_changed',
      resourceType: 'account',
      resourceId: accountId,
      outcome: 'succeeded',
      metadata: { revokedOtherSessions },
    });

    return { updated: true, revokedOtherSessions };
  }

  async requestEmailChange(
    accountId: string,
    currentEmail: string,
    input: RequestEmailChangeDto,
  ): Promise<{ requested: true; pendingEmail: string; expiresAt: string }> {
    const normalized = normalizeEmail(input.newEmail);
    if (normalized === normalizeEmail(currentEmail)) {
      throw new BadRequestException(
        'New email address must be different from your current email.',
      );
    }
    const creds = await this.accounts.findForAuthentication(currentEmail);
    if (creds?.passwordHash) {
      if (!input.currentPassword || input.currentPassword.length === 0) {
        throw new UnauthorizedException(
          'Current password is required to request an email change.',
        );
      }
      const valid = await this.passwordHasher.verify(
        input.currentPassword,
        creds.passwordHash,
      );
      if (!valid) {
        throw new UnauthorizedException('Current password is incorrect.');
      }
    }
    if (await this.repository.isEmailTaken(normalized, accountId)) {
      throw new ConflictException('That email address is already registered.');
    }

    const otp = String(randomInt(100_000, 1_000_000));
    const otpHash = hashOtp(otp);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await this.repository.storePendingEmailChange(
      accountId,
      normalized,
      otpHash,
      expiresAt,
    );

    await this.outboxRelay?.enqueueEmail({
      accountId,
      recipientEmail: normalized,
      templateKey: 'email_change_otp',
      subject: 'Verify your new Stack Atlas email address',
      payload: {
        textBody: `Your 6-digit email verification code is ${otp}. It expires in 15 minutes.`,
        variables: { otp, pendingEmail: normalized },
      },
    });

    await this.audit?.record({
      actorAccountId: accountId,
      action: 'account.email_change_requested',
      resourceType: 'account',
      resourceId: accountId,
      outcome: 'succeeded',
    });

    return {
      requested: true,
      pendingEmail: normalized,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async confirmEmailChange(
    accountId: string,
    input: ConfirmEmailChangeDto,
  ): Promise<{ updated: true; email: string }> {
    const pending = await this.repository.getPendingEmailChange(accountId);
    if (
      !pending.pendingEmail ||
      !pending.otpHash ||
      !pending.expiresAt ||
      pending.expiresAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException(
        'Email change verification code is missing or expired.',
      );
    }

    const providedHash = Buffer.from(hashOtp(input.otp.trim()), 'hex');
    const storedHash = Buffer.from(pending.otpHash, 'hex');
    if (
      providedHash.length !== storedHash.length ||
      !timingSafeEqual(providedHash, storedHash)
    ) {
      throw new UnauthorizedException('Invalid email verification code.');
    }

    if (await this.repository.isEmailTaken(pending.pendingEmail, accountId)) {
      throw new ConflictException('That email address is already registered.');
    }

    await this.repository.commitPendingEmailChange(
      accountId,
      pending.pendingEmail,
    );

    await this.audit?.record({
      actorAccountId: accountId,
      action: 'account.email_changed',
      resourceType: 'account',
      resourceId: accountId,
      outcome: 'succeeded',
    });

    return { updated: true, email: pending.pendingEmail };
  }

  listSessions(
    accountId: string,
    currentSessionId: string,
  ): Promise<ActiveSessionMetadataRecord[]> {
    return this.repository.listActiveSessions(accountId, currentSessionId);
  }

  async revokeSession(
    accountId: string,
    targetSessionId: string,
    actorSessionId: string,
  ): Promise<{ revoked: true }> {
    const revoked = await this.repository.revokeOwnedSession(
      accountId,
      targetSessionId,
      actorSessionId,
    );
    if (!revoked) {
      throw new NotFoundException('Active session not found.');
    }
    await this.audit?.record({
      actorAccountId: accountId,
      actorSessionId,
      action: 'account.session_revoked',
      resourceType: 'session',
      resourceId: targetSessionId,
      outcome: 'succeeded',
    });
    return { revoked: true };
  }

  listSecurityEvents(accountId: string, limit = 20) {
    if (!this.audit) {
      return Promise.resolve({ items: [] });
    }
    return this.audit.listPersonalSecurityEvents(accountId, limit);
  }

  listPendingInvitations(
    accountId: string,
    email: string,
  ): Promise<AccountPendingInvitationRecord[]> {
    return this.repository.listPendingInvitations(accountId, email);
  }

  async acceptInvitation(
    invitationId: string,
    accountId: string,
    email: string,
  ): Promise<{ accepted: true; orgId: string; role: string }> {
    const result = await this.repository.respondToInvitation({
      invitationId,
      accountId,
      email,
      decision: 'ACCEPTED',
    });
    if (!result.ok) {
      if (result.reason === 'seat_limit_reached') {
        throw new ConflictException(
          'Organization seat limit reached. Contact your organization admin to expand seats.',
        );
      }
      if (result.reason === 'expired') {
        throw new BadRequestException(
          'This organization invitation has expired.',
        );
      }
      throw new NotFoundException('Pending organization invitation not found.');
    }
    await this.audit?.record({
      orgId: result.orgId,
      actorAccountId: accountId,
      action: 'org.invitation_accepted',
      resourceType: 'organization_invitation',
      resourceId: invitationId,
      outcome: 'succeeded',
      metadata: { role: result.role },
    });
    return { accepted: true, orgId: result.orgId, role: result.role };
  }

  async declineInvitation(
    invitationId: string,
    accountId: string,
    email: string,
  ): Promise<{ declined: true; orgId: string }> {
    const result = await this.repository.respondToInvitation({
      invitationId,
      accountId,
      email,
      decision: 'DECLINED',
    });
    if (!result.ok) {
      if (result.reason === 'expired') {
        throw new BadRequestException(
          'This organization invitation has expired.',
        );
      }
      throw new NotFoundException('Pending organization invitation not found.');
    }
    await this.audit?.record({
      orgId: result.orgId,
      actorAccountId: accountId,
      action: 'org.invitation_declined',
      resourceType: 'organization_invitation',
      resourceId: invitationId,
      outcome: 'succeeded',
    });
    return { declined: true, orgId: result.orgId };
  }
}

export function hashOtp(otp: string): string {
  return createHash('sha256').update(otp).digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505'
  );
}
