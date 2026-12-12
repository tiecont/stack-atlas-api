import { describe, expect, it, vi } from 'vitest';
import { runWithRequestContext } from '../http/request-context';
import type { MetricsService } from './metrics.service';
import {
  StructuredLoggerService,
  type StructuredLogLevel,
} from './structured-logger.service';

describe('StructuredLoggerService', () => {
  it('emits structured JSON with request correlation context and strict field redaction', () => {
    const lines: Array<{
      level: StructuredLogLevel;
      payload: Record<string, unknown>;
    }> = [];
    const logger = new StructuredLoggerService(undefined, (level, line) => {
      lines.push({
        level,
        payload: JSON.parse(line) as Record<string, unknown>,
      });
    });

    runWithRequestContext(
      {
        requestId: 'req-123',
        correlationId: 'corr-456',
        accountId: 'acc-789',
      },
      () => {
        logger.logEvent(
          'info',
          'security_test',
          {
            password: 'plain-password',
            passwordHash: 'hash-value',
            cookie: 'stack_atlas_session=raw-session-cookie',
            authorization: 'Bearer secret-jwt',
            token: 'raw-token',
            sourceFiles: [{ path: 'main.go', content: 'package main' }],
            testFiles: [{ path: 'main_test.go', content: 'package main' }],
            secret: 'top-secret',
            safeField: 'visible',
          },
          'TestContext',
        );
      },
    );

    expect(lines).toHaveLength(1);
    const entry = lines[0]!.payload;
    expect(entry).toMatchObject({
      level: 'info',
      context: 'TestContext',
      event: 'security_test',
      requestId: 'req-123',
      correlationId: 'corr-456',
      accountId: 'acc-789',
      password: '[REDACTED]',
      passwordHash: '[REDACTED]',
      cookie: '[REDACTED]',
      authorization: '[REDACTED]',
      token: '[REDACTED]',
      sourceFiles: '[REDACTED]',
      testFiles: '[REDACTED]',
      secret: '[REDACTED]',
      safeField: 'visible',
    });
  });

  it('records execution_result_dlq consumer failures into metrics', () => {
    const recordResultConsumerFailure = vi.fn();
    const metrics = {
      recordResultConsumerFailure,
    } as unknown as MetricsService;

    const lines: string[] = [];
    const logger = new StructuredLoggerService(metrics, (_level, line) => {
      lines.push(line);
    });

    logger.warn(
      JSON.stringify({
        event: 'execution_result_dlq',
        classification: 'invalid_contract',
        submissionId: 'sub-1',
      }),
      'ExecutionKafkaService',
    );

    expect(recordResultConsumerFailure).toHaveBeenCalledWith(
      'invalid_contract',
    );
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      level: 'warn',
      event: 'execution_result_dlq',
      classification: 'invalid_contract',
      submissionId: 'sub-1',
    });
  });
});
