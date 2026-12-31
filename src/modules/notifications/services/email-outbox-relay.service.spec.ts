import { describe, expect, it, vi } from 'vitest';
import { extractBareEmailAddress } from '../adapters/email-transport.adapter';
import { OutboxRelayRepository } from '../repositories/outbox-relay.repository';
import type {
  EmailOutboxRecord,
  IEmailTransportPort,
} from '../types/notifications.types';
import { EmailOutboxRelayService } from './email-outbox-relay.service';

function makeEmailRecord(
  overrides: Partial<EmailOutboxRecord> = {},
): EmailOutboxRecord {
  return {
    id: '55555555-5555-4555-8555-555555555555',
    orgId: null,
    accountId: '66666666-6666-4666-8666-666666666666',
    recipientEmail: 'learner@example.com',
    templateKey: 'password-reset',
    dedupeKey: 'reset:1',
    subject: 'Reset your password',
    payloadEncrypted: 'v1:encrypted-ciphertext',
    status: 'PENDING',
    attemptCount: 0,
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('EmailOutboxRelayService', () => {
  it('decrypts email payload, dispatches via transport adapter, and scrubs encrypted ciphertext', async () => {
    const email = makeEmailRecord();
    const repo = {
      claimEmailBatch: vi.fn().mockResolvedValue([email]),
      decryptEmailPayload: vi.fn().mockReturnValue({
        textBody: 'Your reset link expires in 15 minutes.',
      }),
      markEmailSentAndScrub: vi.fn().mockResolvedValue(undefined),
      recordEmailFailure: vi.fn(),
      enqueueEmail: vi.fn(),
    } as unknown as OutboxRelayRepository;

    const transport: IEmailTransportPort = {
      provider: 'console',
      send: vi.fn().mockResolvedValue({
        provider: 'console',
        messageId: 'console:msg-1',
      }),
    };

    const service = new EmailOutboxRelayService(repo, undefined, transport);
    const result = await service.relayBatch(10);

    expect(result).toEqual({
      claimed: 1,
      sent: 1,
      failed: 0,
      deadLettered: 0,
    });
    expect(repo.decryptEmailPayload).toHaveBeenCalledWith(
      email.id,
      email.payloadEncrypted,
    );
    expect(transport.send).toHaveBeenCalledWith(
      expect.objectContaining({
        id: email.id,
        to: email.recipientEmail,
        subject: email.subject,
        textBody: 'Your reset link expires in 15 minutes.',
      }),
    );
    expect(repo.markEmailSentAndScrub).toHaveBeenCalledWith(
      email.id,
      'console:msg-1',
    );
  });

  it('records failure and dead-letters when transport fails repeatedly', async () => {
    const email = makeEmailRecord({ attemptCount: 9 });
    const repo = {
      claimEmailBatch: vi.fn().mockResolvedValue([email]),
      decryptEmailPayload: vi.fn().mockReturnValue({ textBody: 'Hello' }),
      markEmailSentAndScrub: vi.fn(),
      recordEmailFailure: vi.fn().mockResolvedValue({ deadLettered: true }),
      enqueueEmail: vi.fn(),
    } as unknown as OutboxRelayRepository;

    const transport: IEmailTransportPort = {
      provider: 'smtp',
      send: vi.fn().mockRejectedValue(new Error('SMTP 421 temporary error')),
    };

    const service = new EmailOutboxRelayService(repo, undefined, transport);
    const result = await service.relayBatch(10);

    expect(result).toEqual({
      claimed: 1,
      sent: 0,
      failed: 1,
      deadLettered: 1,
    });
    expect(repo.recordEmailFailure).toHaveBeenCalledWith(
      email.id,
      9,
      'SMTP 421 temporary error',
    );
  });

  it('extracts bare RFC 5321 mailbox addresses for SMTP envelopes (P1-8) and fails closed without SSO_ENCRYPTION_KEY in production (P1-3)', async () => {
    expect(
      extractBareEmailAddress('Stack Atlas <noreply@stack-atlas.io>'),
    ).toBe('noreply@stack-atlas.io');
    expect(extractBareEmailAddress('plain@example.com')).toBe(
      'plain@example.com',
    );

    const prevEnv = process.env['NODE_ENV'];
    const prevKey = process.env['SSO_ENCRYPTION_KEY'];
    try {
      process.env['NODE_ENV'] = 'production';
      delete process.env['SSO_ENCRYPTION_KEY'];
      const prodRepo = new OutboxRelayRepository(
        {} as never,
        { runWithSystemBypass: vi.fn() } as never,
      );
      await expect(
        prodRepo.enqueueEmail({
          recipientEmail: 'user@example.com',
          templateKey: 'otp',
          subject: 'Code',
          payload: { textBody: '123456' },
        }),
      ).rejects.toThrow(/SSO_ENCRYPTION_KEY/i);
    } finally {
      process.env['NODE_ENV'] = prevEnv;
      if (prevKey !== undefined) {
        process.env['SSO_ENCRYPTION_KEY'] = prevKey;
      }
    }
  });
});
