import { describe, expect, it } from 'vitest';
import { validateEnvironment } from '../../../src/config/environment';

const validValues = {
  DATABASE_URL: 'postgresql://atlas:secret@localhost:5432/atlas',
};

describe('validateEnvironment Kafka execution options', () => {
  it('defaults Kafka execution transport to inactive and validates optional KAFKA_* settings', () => {
    expect(validateEnvironment(validValues).application).toMatchObject({
      kafka: {
        brokers: [],
        clientId: 'stack-atlas-api',
        consumerGroupId: 'stack-atlas-api-execution-results',
        outboxPollIntervalMs: 1_000,
        outboxBatchSize: 20,
      },
    });

    expect(
      validateEnvironment({
        ...validValues,
        KAFKA_BROKERS: 'localhost:9092, kafka-2:9092, localhost:9092',
        KAFKA_CLIENT_ID: 'custom-api',
        KAFKA_CONSUMER_GROUP_ID: 'custom-group',
        KAFKA_OUTBOX_POLL_INTERVAL_MS: '500',
        KAFKA_OUTBOX_BATCH_SIZE: '10',
      }).application,
    ).toMatchObject({
      kafka: {
        brokers: ['localhost:9092', 'kafka-2:9092'],
        clientId: 'custom-api',
        consumerGroupId: 'custom-group',
        outboxPollIntervalMs: 500,
        outboxBatchSize: 10,
      },
    });

    expect(() =>
      validateEnvironment({ ...validValues, KAFKA_BROKERS: 'bad broker' }),
    ).toThrow('KAFKA_BROKERS');
    expect(() =>
      validateEnvironment({
        ...validValues,
        KAFKA_OUTBOX_POLL_INTERVAL_MS: '50',
      }),
    ).toThrow('KAFKA_OUTBOX_POLL_INTERVAL_MS');
  });
});
