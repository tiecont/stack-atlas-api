import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

const HKDF_SALT = Buffer.from('stack-atlas-hkdf-salt-v1', 'utf8');

export type CryptoKeyPurpose =
  | 'totp-secret-v1'
  | 'sso-client-secret-v1'
  | 'sso-state-hmac-v1'
  | 'issuer-signing-key-v1'
  | 'email-outbox-payload-v1'
  | 'byo-llm-key-v1'
  | 'lab-verification-v1';

export interface EnvelopeCryptoOptions {
  purpose?: CryptoKeyPurpose;
  aad?: string;
  masterKey?: string;
}

function resolveMasterKeyMaterial(explicitKey?: string): string {
  const configured = explicitKey ?? process.env['SSO_ENCRYPTION_KEY'];
  if (configured && configured.trim().length > 0) {
    return configured.trim();
  }
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'SSO_ENCRYPTION_KEY is required in production and will never fall back to DATABASE_URL.',
    );
  }
  // Ephemeral non-production dev/test fallback — never derived from DATABASE_URL.
  return 'stack-atlas-nonprod-local-encryption-key-v2-32b';
}

/** Derives a domain-separated 32-byte key via HKDF-SHA256 for a specific cryptographic purpose. */
export function derivePurposeKey(
  purpose: CryptoKeyPurpose,
  explicitMasterKey?: string,
): Buffer {
  const master = resolveMasterKeyMaterial(explicitMasterKey);
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(master, 'utf8'),
      HKDF_SALT,
      Buffer.from(purpose, 'utf8'),
      32,
    ),
  );
}

/** Encrypts plaintext using AES-256-GCM with an HKDF-SHA256 purpose key and optional AAD binding. */
export function encryptAtRest(
  plaintext: string,
  options?: string | EnvelopeCryptoOptions,
): string {
  const normalized =
    typeof options === 'string' ? { masterKey: options } : (options ?? {});
  const purpose: CryptoKeyPurpose = normalized.purpose ?? 'totp-secret-v1';
  const key = derivePurposeKey(purpose, normalized.masterKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (normalized.aad) {
    cipher.setAAD(Buffer.from(normalized.aad, 'utf8'));
  }
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v2:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/** Decrypts v2 (HKDF+AAD) or legacy v1 AES-256-GCM payloads. */
export function decryptAtRest(
  encoded: string,
  options?: string | EnvelopeCryptoOptions,
): string {
  const normalized =
    typeof options === 'string' ? { masterKey: options } : (options ?? {});
  const parts = encoded.split(':');
  if (parts.length !== 4 || (parts[0] !== 'v2' && parts[0] !== 'v1')) {
    throw new Error('Unsupported encrypted payload format.');
  }
  const version = parts[0];
  const iv = Buffer.from(parts[1]!, 'base64');
  const tag = Buffer.from(parts[2]!, 'base64');
  const ciphertext = Buffer.from(parts[3]!, 'base64');

  const key =
    version === 'v2'
      ? derivePurposeKey(
          normalized.purpose ?? 'totp-secret-v1',
          normalized.masterKey,
        )
      : createHash('sha256')
          .update(resolveMasterKeyMaterial(normalized.masterKey))
          .digest();

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  if (version === 'v2' && normalized.aad) {
    decipher.setAAD(Buffer.from(normalized.aad, 'utf8'));
  }
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

export function encryptJsonPayload(
  payload: unknown,
  options: EnvelopeCryptoOptions,
): string {
  return encryptAtRest(JSON.stringify(payload), options);
}

export function decryptJsonPayload<T = Record<string, unknown>>(
  encoded: string,
  options: EnvelopeCryptoOptions,
): T {
  return JSON.parse(decryptAtRest(encoded, options)) as T;
}
