import { Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { StructuredProblemException } from '../../../../common/errors/problem-details';
import { getApplicationConfig } from '../../../../config/application-config';
import type { ApplicationConfig } from '../../../../config/application-config';
import { AuditService } from '../../../audit/services/audit.service';
import {
  decryptAtRest,
  verifyTotpCodeWithStep,
} from '../../account/helpers/totp';
import { AccountService } from '../../account/services/account.service';
import type { Account } from '../../account/types/account.types';
import { PasswordHasher } from '../../account/services/password-hasher.service';
import { SessionService } from '../../session/services/session.service';
import type { SessionClientMetadata } from '../../session/types/session.types';
import { LoginDto } from '../dto/authentication.dto';

@Injectable()
export class AuthenticationService {
  private readonly config: ApplicationConfig;

  constructor(
    private readonly accounts: AccountService,
    private readonly passwordHasher: PasswordHasher,
    private readonly sessions: SessionService,
    configService: ConfigService,
    @Optional() private readonly audit?: AuditService,
  ) {
    this.config = getApplicationConfig(configService);
  }

  async login(
    input: LoginDto,
    response: Response,
    clientMeta?: SessionClientMetadata,
  ): Promise<Account> {
    const credentials = await this.accounts.findForAuthentication(input.email);

    if (credentials?.status && credentials.status !== 'ACTIVE') {
      await this.passwordHasher.verify(input.password, null);
      throw new UnauthorizedException();
    }

    // Verify password BEFORE inspecting lockout status to avoid account-lockout email enumeration.
    const matches = await this.passwordHasher.verify(
      input.password,
      credentials?.passwordHash ?? null,
    );
    if (!credentials || !matches) {
      if (credentials) {
        await this.accounts.recordFailedLogin?.(credentials.account.id);
      }
      throw new UnauthorizedException();
    }

    if (
      credentials.lockedUntil &&
      credentials.lockedUntil.getTime() > Date.now()
    ) {
      throw new StructuredProblemException(
        423,
        'account_locked',
        'Account is temporarily locked after repeated failed login attempts.',
        true,
      );
    }

    const ssoEnforcement = await this.accounts.isEnforcedSsoDomain?.(
      credentials.account.email,
      credentials.account.id,
    );
    if (ssoEnforcement?.enforced) {
      throw new StructuredProblemException(
        403,
        'sso_required',
        'Your organization enforces Single Sign-On (SSO). Please sign in via your identity provider.',
      );
    }

    if (credentials.mfaEnabled && credentials.mfaSecretEncrypted) {
      const mfaInput = input.mfaCode?.trim();
      const recoveryInput =
        input.recoveryCode?.trim() ||
        (mfaInput && !/^\d{6}$/.test(mfaInput) ? mfaInput : undefined);
      if (!mfaInput && !recoveryInput) {
        throw new StructuredProblemException(
          401,
          'mfa_required',
          'A valid 6-digit MFA code or recovery code is required for this account.',
        );
      }

      let mfaValid = false;
      if (mfaInput && /^\d{6}$/.test(mfaInput)) {
        const secret = decryptAtRest(credentials.mfaSecretEncrypted, {
          purpose: 'totp-secret-v1',
          aad: credentials.account.id,
        });
        const check = verifyTotpCodeWithStep(secret, mfaInput);
        if (check.valid && check.matchedStep !== null) {
          mfaValid = this.accounts.claimMfaTotpStep
            ? await this.accounts.claimMfaTotpStep(
                credentials.account.id,
                check.matchedStep,
              )
            : true;
        }
      }
      if (!mfaValid && recoveryInput && this.accounts.consumeRecoveryCode) {
        mfaValid = await this.accounts.consumeRecoveryCode(
          credentials.account.id,
          recoveryInput,
        );
      }

      if (!mfaValid) {
        await this.accounts.recordFailedLogin?.(credentials.account.id);
        throw new StructuredProblemException(
          401,
          'invalid_mfa_code',
          'The provided MFA verification code is invalid or already used.',
        );
      }
    }

    await this.accounts.clearFailedLogins?.(credentials.account.id);

    const session = clientMeta
      ? await this.sessions.create(credentials.account.id, clientMeta)
      : await this.sessions.create(credentials.account.id);
    this.setSessionCookie(response, session.token);

    await this.audit?.record({
      actorAccountId: credentials.account.id,
      actorSessionId: session.sessionId,
      action: 'auth.login',
      resourceType: 'session',
      resourceId: session.sessionId,
      outcome: 'succeeded',
      ipAddress: clientMeta?.ipAddress ?? null,
      metadata: { mfaUsed: Boolean(credentials.mfaEnabled) },
    });

    return credentials.account;
  }

  async createSessionForAccount(
    accountId: string,
    response: Response,
    clientMeta?: SessionClientMetadata,
  ): Promise<{ sessionId: string }> {
    const session = clientMeta
      ? await this.sessions.create(accountId, clientMeta)
      : await this.sessions.create(accountId);
    this.setSessionCookie(response, session.token);
    return { sessionId: session.sessionId };
  }

  logout(sessionId: string, accountId: string): Promise<void> {
    return this.sessions.revoke(sessionId, accountId);
  }

  async logoutAll(accountId: string): Promise<number> {
    const revoked = await this.sessions.revokeAll(accountId);
    await this.audit?.record({
      actorAccountId: accountId,
      action: 'auth.logout_all',
      resourceType: 'session',
      resourceId: accountId,
      outcome: 'succeeded',
      metadata: { revokedSessions: revoked },
    });
    return revoked;
  }

  async requestPasswordReset(email: string): Promise<{ accepted: true }> {
    const result = await this.accounts.issuePasswordReset(email);
    if (result.issued && result.accountId) {
      await this.audit?.record({
        actorAccountId: result.accountId,
        action: 'auth.password_reset_requested',
        resourceType: 'account',
        resourceId: result.accountId,
        outcome: 'succeeded',
      });
    }
    return { accepted: true };
  }

  async confirmPasswordReset(
    token: string,
    newPassword: string,
  ): Promise<{ updated: true }> {
    const accountId = await this.accounts.confirmPasswordReset(
      token,
      newPassword,
    );
    await this.audit?.record({
      actorAccountId: accountId,
      action: 'auth.password_reset_confirmed',
      resourceType: 'account',
      resourceId: accountId,
      outcome: 'succeeded',
    });
    return { updated: true };
  }

  setSessionCookie(response: Response, token: string): void {
    response.cookie(this.config.session.cookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: this.config.session.cookiePath,
      secure: this.config.session.secure,
      maxAge: this.config.session.ttlSeconds * 1000,
    });
  }

  clearCookie(response: Response): void {
    response.clearCookie(this.config.session.cookieName, {
      httpOnly: true,
      sameSite: 'lax',
      path: this.config.session.cookiePath,
      secure: this.config.session.secure,
    });
  }
}
