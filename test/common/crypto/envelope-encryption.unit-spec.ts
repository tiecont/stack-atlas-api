import { describe, expect, it } from 'vitest';
import {
  decryptAtRest,
  decryptJsonPayload,
  derivePurposeKey,
  encryptAtRest,
  encryptJsonPayload,
} from '../../../src/common/crypto/envelope-encryption';

describe('envelope-encryption (AES-256-GCM + HKDF-SHA256)', () => {
  const masterKey = 'test-master-secret-key-32-characters-minimum!';

  it('derives distinct 32-byte keys per purpose and enforces AAD binding', () => {
    const emailKey = derivePurposeKey('email-outbox-payload-v1', masterKey);
    const ssoKey = derivePurposeKey('sso-client-secret-v1', masterKey);
    expect(emailKey.byteLength).toBe(32);
    expect(ssoKey.byteLength).toBe(32);
    expect(emailKey.equals(ssoKey)).toBe(false);

    const ciphertext = encryptAtRest('sensitive-reset-token', {
      masterKey,
      purpose: 'email-outbox-payload-v1',
      aad: 'email-row-1',
    });
    expect(ciphertext.startsWith('v2:')).toBe(true);

    expect(
      decryptAtRest(ciphertext, {
        masterKey,
        purpose: 'email-outbox-payload-v1',
        aad: 'email-row-1',
      }),
    ).toBe('sensitive-reset-token');

    // Wrong AAD fails authentication tag
    expect(() =>
      decryptAtRest(ciphertext, {
        masterKey,
        purpose: 'email-outbox-payload-v1',
        aad: 'email-row-2',
      }),
    ).toThrow();

    // Wrong purpose fails authentication tag
    expect(() =>
      decryptAtRest(ciphertext, {
        masterKey,
        purpose: 'byo-llm-key-v1',
        aad: 'email-row-1',
      }),
    ).toThrow();
  });

  it('round-trips JSON payloads cleanly', () => {
    const encrypted = encryptJsonPayload(
      { textBody: 'Welcome to Stack Atlas', variables: { code: '9912' } },
      { masterKey, purpose: 'email-outbox-payload-v1', aad: 'job-99' },
    );
    const decrypted = decryptJsonPayload<{
      textBody: string;
      variables: { code: string };
    }>(encrypted, {
      masterKey,
      purpose: 'email-outbox-payload-v1',
      aad: 'job-99',
    });
    expect(decrypted).toEqual({
      textBody: 'Welcome to Stack Atlas',
      variables: { code: '9912' },
    });
  });
});
