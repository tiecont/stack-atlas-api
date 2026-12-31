import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../../../audit/services/audit.service';
import type { OutboxRelayRepository } from '../../../notifications/repositories/outbox-relay.repository';
import type { AccountSettingsRepository } from '../repositories/account-settings.repository';
import type { AccountService } from './account.service';
import { AccountSettingsService, hashOtp } from './account-settings.service';
import type { PasswordHasher } from './password-hasher.service';

describe('AccountSettingsService', () => {
  it('blocks unsafe avatar URLs and allows GitHub/Gravatar URLs on profile update', async () => {
    const repo = {
      upsertProfile: vi.fn().mockResolvedValue({
        accountId: 'acc-1',
        email: 'a@example.com',
        displayName: 'Ada',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1',
      }),
    } as unknown as AccountSettingsRepository;
    const service = new AccountSettingsService(
      repo,
      {} as AccountService,
      {} as PasswordHasher,
    );

    await expect(
      service.updateProfile('acc-1', 'a@example.com', {
        avatarUrl: 'javascript:alert(1)',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.updateProfile('acc-1', 'a@example.com', {
        avatarUrl: 'https://evil.example/pic.png',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const updated = await service.updateProfile('acc-1', 'a@example.com', {
      displayName: 'Ada',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    });
    expect(updated.displayName).toBe('Ada');
  });

  it('verifies current password, revokes sibling sessions, and enqueues alert email on password change', async () => {
    const repo = {
      updatePasswordAndRevokeOtherSessions: vi
        .fn()
        .mockResolvedValue({ revokedOtherSessions: 2 }),
    } as unknown as AccountSettingsRepository;
    const accounts = {
      findForAuthentication: vi.fn().mockResolvedValue({
        account: { id: 'acc-1', email: 'a@example.com', createdAt: '' },
        passwordHash: 'hashed-old',
      }),
    } as unknown as AccountService;
    const hasher = {
      verify: vi.fn().mockResolvedValue(true),
      hash: vi.fn().mockResolvedValue('hashed-new'),
    } as unknown as PasswordHasher;
    const outbox = {
      enqueueEmail: vi.fn().mockResolvedValue({ id: 'em-1', enqueued: true }),
    } as unknown as OutboxRelayRepository;
    const audit = {
      record: vi.fn().mockResolvedValue(null),
    } as unknown as AuditService;

    const service = new AccountSettingsService(
      repo,
      accounts,
      hasher,
      outbox,
      audit,
    );
    const res = await service.changePassword(
      'acc-1',
      'a@example.com',
      'sess-1',
      {
        currentPassword: 'old-password-1234',
        newPassword: 'new-strong-password-5678',
      },
    );
    expect(res).toEqual({ updated: true, revokedOtherSessions: 2 });
    expect(outbox.enqueueEmail).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'account.password_changed' }),
    );
  });

  it('validates 6-digit OTP in constant time before committing email change', async () => {
    const repo = {
      getPendingEmailChange: vi.fn().mockResolvedValue({
        pendingEmail: 'new@example.com',
        otpHash: hashOtp('654321'),
        expiresAt: new Date(Date.now() + 60_000),
      }),
      isEmailTaken: vi.fn().mockResolvedValue(false),
      commitPendingEmailChange: vi.fn().mockResolvedValue(undefined),
    } as unknown as AccountSettingsRepository;

    const service = new AccountSettingsService(
      repo,
      {} as AccountService,
      {} as PasswordHasher,
    );

    await expect(
      service.confirmEmailChange('acc-1', { otp: '000000' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(
      service.confirmEmailChange('acc-1', { otp: '654321' }),
    ).resolves.toEqual({ updated: true, email: 'new@example.com' });
  });

  it('requires verified currentPassword on requestEmailChange for password-authenticated accounts (R2-P2-3)', async () => {
    const repo = {
      isEmailTaken: vi.fn().mockResolvedValue(false),
      storePendingEmailChange: vi.fn().mockResolvedValue(undefined),
    } as unknown as AccountSettingsRepository;
    const accounts = {
      findForAuthentication: vi.fn().mockResolvedValue({
        account: { id: 'acc-1', email: 'old@example.com', createdAt: '' },
        passwordHash: 'scrypt$valid-hash',
      }),
    } as unknown as AccountService;
    const hasher = {
      verify: vi.fn(async (pw: string) => pw === 'correct-password-1234'),
    } as unknown as PasswordHasher;

    const service = new AccountSettingsService(repo, accounts, hasher);

    // Missing currentPassword -> 401
    await expect(
      service.requestEmailChange('acc-1', 'old@example.com', {
        newEmail: 'new@example.com',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Wrong currentPassword -> 401
    await expect(
      service.requestEmailChange('acc-1', 'old@example.com', {
        newEmail: 'new@example.com',
        currentPassword: 'wrong-password',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Valid currentPassword -> succeeds
    const res = await service.requestEmailChange('acc-1', 'old@example.com', {
      newEmail: 'new@example.com',
      currentPassword: 'correct-password-1234',
    });
    expect(res.requested).toBe(true);
    expect(res.pendingEmail).toBe('new@example.com');
  });
});
