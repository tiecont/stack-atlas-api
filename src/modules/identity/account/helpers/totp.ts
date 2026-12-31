import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import {
  decryptAtRest,
  derivePurposeKey,
  encryptAtRest,
  type CryptoKeyPurpose,
} from '../../../../common/crypto/envelope-encryption';

export {
  decryptAtRest,
  derivePurposeKey,
  encryptAtRest,
  type CryptoKeyPurpose,
};

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

export function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

export function decodeBase32(encoded: string): Buffer {
  const cleaned = encoded.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Invalid Base32 TOTP secret.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

export function generateRecoveryCodes(count = 8): string[] {
  return Array.from({ length: count }, () => {
    const hex = randomBytes(4).toString('hex').toUpperCase();
    return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
  });
}

export function normalizeRecoveryCode(code: string): string {
  return code.trim().toUpperCase();
}

export function hashRecoveryCode(code: string, accountId?: string): string {
  const normalized = normalizeRecoveryCode(code);
  return createHash('sha256')
    .update(accountId ? `${accountId}:${normalized}` : normalized)
    .digest('hex');
}

export function buildOtpAuthUrl(
  email: string,
  secret: string,
  issuer = 'Stack Atlas',
): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const encodedIssuer = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodedIssuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
}

/** RFC 6238 TOTP code generation using HMAC-SHA1. */
export function generateTotpCode(
  base32Secret: string,
  timestampMs = Date.now(),
  stepOffset = 0,
): string {
  const key = decodeBase32(base32Secret);
  const counter =
    Math.floor(timestampMs / 1000 / TOTP_STEP_SECONDS) + stepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(Math.max(0, counter)));

  const hmac = createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  const otp = binary % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, '0');
}

/**
 * Verifies a 6-digit RFC 6238 TOTP code within +/- windowSteps (default +/- 1 step = 30s drift),
 * returning the matched time step so callers can enforce monotonic replay protection.
 */
export function verifyTotpCodeWithStep(
  base32Secret: string,
  candidateCode: string,
  timestampMs = Date.now(),
  windowSteps = 1,
): { valid: boolean; matchedStep: number | null } {
  const normalized = candidateCode.trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false, matchedStep: null };
  }
  const baseStep = Math.floor(timestampMs / 1000 / TOTP_STEP_SECONDS);
  const candidateBuf = Buffer.from(normalized, 'utf8');
  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const expected = generateTotpCode(base32Secret, timestampMs, offset);
    if (timingSafeEqual(candidateBuf, Buffer.from(expected, 'utf8'))) {
      return { valid: true, matchedStep: baseStep + offset };
    }
  }
  return { valid: false, matchedStep: null };
}

/** Verifies a 6-digit RFC 6238 TOTP code within +/- windowSteps (default +/- 1 step = 30s drift). */
export function verifyTotpCode(
  base32Secret: string,
  candidateCode: string,
  timestampMs = Date.now(),
  windowSteps = 1,
): boolean {
  return verifyTotpCodeWithStep(
    base32Secret,
    candidateCode,
    timestampMs,
    windowSteps,
  ).valid;
}
