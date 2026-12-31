import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  getApplicationConfig,
  type EmailConfig,
} from '../../../config/application-config';
import { createEmailTransportAdapter } from '../adapters/email-transport.adapter';
import { OutboxRelayRepository } from '../repositories/outbox-relay.repository';
import {
  EMAIL_TRANSPORT_PORT,
  type EnqueueEmailInput,
  type IEmailTransportPort,
} from '../types/notifications.types';

const DEFAULT_EMAIL_POLL_INTERVAL_MS = 2_000;
const DEFAULT_EMAIL_BATCH_SIZE = 25;

/**
 * Multi-pod safe encrypted email outbox dispatcher.
 * - Honors `OUTBOX_RELAY_ENABLED` / `OUTBOX_RELAY_ONLY` parity (`CRIT-07`).
 * - Decrypts `payload_encrypted` (AES-256-GCM + HKDF), dispatches via configured
 *   `EMAIL_PROVIDER` (`console|smtp|ses|disabled`), and scrubs `payload_encrypted = NULL`
 *   immediately on delivery.
 */
@Injectable()
export class EmailOutboxRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailOutboxRelayService.name);
  private readonly transport: IEmailTransportPort;
  private readonly emailFrom: string;
  private readonly relayEnabled: boolean;
  private readonly pollIntervalMs: number;
  private readonly isTestEnvironment: boolean;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private inFlightRelay: Promise<{
    claimed: number;
    sent: number;
    failed: number;
    deadLettered: number;
  }> | null = null;

  constructor(
    @Inject(OutboxRelayRepository)
    private readonly repository: OutboxRelayRepository,
    @Optional()
    @Inject(ConfigService)
    configService?: ConfigService,
    @Optional()
    @Inject(EMAIL_TRANSPORT_PORT)
    transport?: IEmailTransportPort,
  ) {
    let emailConfig: EmailConfig = {
      provider: 'console',
      from: 'noreply@stack-atlas.local',
    };
    let relayEnabled = true;
    let pollIntervalMs = DEFAULT_EMAIL_POLL_INTERVAL_MS;
    let isTestEnv = process.env['NODE_ENV'] === 'test';

    if (configService) {
      try {
        const appConfig = getApplicationConfig(configService);
        emailConfig = appConfig.email ?? emailConfig;
        relayEnabled =
          appConfig.kafka.outboxRelayOnly === true ||
          appConfig.kafka.outboxRelayEnabled !== false;
        pollIntervalMs = Math.max(
          500,
          appConfig.kafka.outboxPollIntervalMs * 2,
        );
        isTestEnv = appConfig.environment === 'test';
      } catch {
        // Standalone unit test defaults.
      }
    }

    this.emailFrom = emailConfig.from;
    this.transport = transport ?? createEmailTransportAdapter(emailConfig);
    this.relayEnabled = relayEnabled;
    this.pollIntervalMs = pollIntervalMs;
    this.isTestEnvironment = isTestEnv;
  }

  isRelayEnabled(): boolean {
    return this.relayEnabled;
  }

  getProviderName(): string {
    return this.transport.provider;
  }

  enqueueEmail(
    input: EnqueueEmailInput,
  ): Promise<{ id: string; enqueued: boolean }> {
    return this.repository.enqueueEmail(input);
  }

  onModuleInit(): void {
    if (!this.relayEnabled || this.isTestEnvironment) {
      return;
    }
    this.startPolling();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.inFlightRelay) {
      await this.inFlightRelay.catch(() => undefined);
    }
  }

  startPolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.relayBatch().catch((error: unknown) => {
        this.logger.warn(
          `Email outbox relay cycle failed: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      });
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  async relayBatch(batchSize = DEFAULT_EMAIL_BATCH_SIZE): Promise<{
    claimed: number;
    sent: number;
    failed: number;
    deadLettered: number;
  }> {
    if (!this.relayEnabled || this.inFlightRelay) {
      return { claimed: 0, sent: 0, failed: 0, deadLettered: 0 };
    }

    const run = this.executeBatch(batchSize).finally(() => {
      this.inFlightRelay = null;
    });
    this.inFlightRelay = run;
    return run;
  }

  private async executeBatch(batchSize: number): Promise<{
    claimed: number;
    sent: number;
    failed: number;
    deadLettered: number;
  }> {
    const claimed = await this.repository.claimEmailBatch(batchSize);
    let sent = 0;
    let failed = 0;
    let deadLettered = 0;

    for (const email of claimed) {
      try {
        if (!email.payloadEncrypted) {
          throw new Error('Encrypted email payload is missing.');
        }
        const payload = this.repository.decryptEmailPayload(
          email.id,
          email.payloadEncrypted,
        );
        const result = await this.transport.send({
          id: email.id,
          from: this.emailFrom,
          to: email.recipientEmail,
          subject: email.subject,
          textBody: payload.textBody,
          htmlBody: payload.htmlBody,
          templateKey: email.templateKey,
        });
        await this.repository.markEmailSentAndScrub(email.id, result.messageId);
        sent += 1;
      } catch (error) {
        const message =
          error instanceof Error && error.message.trim().length > 0
            ? error.message.trim()
            : 'Email transport delivery failed.';
        const failure = await this.repository.recordEmailFailure(
          email.id,
          email.attemptCount,
          message,
        );
        failed += 1;
        if (failure.deadLettered) {
          deadLettered += 1;
          this.logger.error(
            JSON.stringify({
              event: 'email_outbox_dead_lettered',
              emailId: email.id,
              templateKey: email.templateKey,
              error: message,
            }),
          );
        }
      }
    }

    return {
      claimed: claimed.length,
      sent,
      failed,
      deadLettered,
    };
  }
}
