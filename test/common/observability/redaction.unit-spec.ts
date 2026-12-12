import { describe, expect, it } from 'vitest';
import {
  redactSensitiveData,
  redactString,
  sanitizeLogPath,
} from '../../../src/common/observability/redaction';

describe('observability redaction', () => {
  it('redacts sensitive payload fields recursively while preserving correlation and domain IDs', () => {
    const input = {
      requestId: 'req-1',
      correlationId: 'corr-1',
      accountId: 'acc-1',
      submissionId: 'sub-1',
      executionId: 'exec-1',
      password: 'my-secret-password',
      passwordHash: '$scrypt$...',
      password_hash: '$scrypt$...',
      cookie: 'stack_atlas_session=opaque-cookie-token',
      authorization: 'Bearer header.payload.sig',
      token: 'opaque-token',
      token_hash: 'sha256-hash',
      secret: 'signing-secret',
      sourceFiles: [{ path: 'main.go', content: 'package main' }],
      testFiles: [{ path: 'main_test.go', content: 'package main' }],
      nested: {
        client_secret: 'nested-secret',
        safeSlug: 'articles/go/concurrency',
      },
    };

    expect(redactSensitiveData(input)).toEqual({
      requestId: 'req-1',
      correlationId: 'corr-1',
      accountId: 'acc-1',
      submissionId: 'sub-1',
      executionId: 'exec-1',
      password: '[REDACTED]',
      passwordHash: '[REDACTED]',
      password_hash: '[REDACTED]',
      cookie: '[REDACTED]',
      authorization: '[REDACTED]',
      token: '[REDACTED]',
      token_hash: '[REDACTED]',
      secret: '[REDACTED]',
      sourceFiles: '[REDACTED]',
      testFiles: '[REDACTED]',
      nested: {
        client_secret: '[REDACTED]',
        safeSlug: 'articles/go/concurrency',
      },
    });
  });

  it('scrubs bearer tokens, session cookies, query secrets, and database URL passwords from strings', () => {
    expect(
      redactString(
        'Authorization Bearer abc.def.ghi failed for postgresql://atlas:supersecret@db:5432/atlas?token=xyz',
      ),
    ).toBe(
      'Authorization Bearer [REDACTED] failed for postgresql://[REDACTED]@db:5432/atlas?token=[REDACTED]',
    );
    expect(
      redactString('stack_atlas_session=secret-cookie-value; Path=/'),
    ).toBe('stack_atlas_session=[REDACTED]; Path=/');
  });

  it('strips query strings and fragments from logged HTTP paths', () => {
    expect(
      sanitizeLogPath('/api/v1/articles/missing?token=should-not-leak'),
    ).toBe('/api/v1/articles/missing');
    expect(sanitizeLogPath('')).toBe('/');
  });

  it('handles circular object references without throwing', () => {
    const circular: Record<string, unknown> = { ok: true };
    circular['self'] = circular;

    expect(redactSensitiveData(circular)).toEqual({
      ok: true,
      self: '[Circular]',
    });
  });
});
