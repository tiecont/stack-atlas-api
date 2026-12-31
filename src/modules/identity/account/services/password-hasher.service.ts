import { Injectable } from '@nestjs/common';
import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import type { ScryptOptions } from 'node:crypto';

const KEY_LENGTH = 64;
const DEFAULT_N = 32_768;
const DEFAULT_R = 8;
const DEFAULT_P = 3;
const MAX_CONCURRENT_DERIVATIONS = 4;
const MIN_SCRYPT_N = 16_384;
const MAX_SCRYPT_N = 131_072;
const MIN_SCRYPT_R = 1;
const MAX_SCRYPT_R = 16;
const MIN_SCRYPT_P = 1;
const MAX_SCRYPT_P = 8;

const DEFAULT_SCRYPT_OPTIONS: ScryptOptions = {
  N: DEFAULT_N,
  r: DEFAULT_R,
  p: DEFAULT_P,
  maxmem: 64 * 1024 * 1024,
};
const DEFAULT_SCRYPT_PREFIX = `scrypt$${DEFAULT_N}$${DEFAULT_R}$${DEFAULT_P}`;
const DUMMY_SALT = Buffer.from('4f53cda18c2baa0c0354bb5f9a3ecbe5', 'hex');

class ConcurrencySemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      next?.();
    }
  }
}

const scryptSemaphore = new ConcurrencySemaphore(MAX_CONCURRENT_DERIVATIONS);

function derive(
  password: string,
  salt: Buffer,
  options: ScryptOptions = DEFAULT_SCRYPT_OPTIONS,
): Promise<Buffer> {
  return scryptSemaphore.run(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        scryptCallback(password, salt, KEY_LENGTH, options, (error, key) => {
          if (error) reject(error);
          else resolve(Buffer.from(key));
        });
      }),
  );
}

function parseScryptParams(
  nRaw: string | undefined,
  rRaw: string | undefined,
  pRaw: string | undefined,
): ScryptOptions | null {
  if (!nRaw || !rRaw || !pRaw) return null;
  if (!/^\d+$/.test(nRaw) || !/^\d+$/.test(rRaw) || !/^\d+$/.test(pRaw)) {
    return null;
  }
  const N = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  const isPowerOfTwo = N > 0 && (N & (N - 1)) === 0;
  if (
    !isPowerOfTwo ||
    N < MIN_SCRYPT_N ||
    N > MAX_SCRYPT_N ||
    r < MIN_SCRYPT_R ||
    r > MAX_SCRYPT_R ||
    p < MIN_SCRYPT_P ||
    p > MAX_SCRYPT_P
  ) {
    return null;
  }
  const estimatedMem = 128 * N * r;
  return {
    N,
    r,
    p,
    maxmem: Math.max(64 * 1024 * 1024, estimatedMem * 2),
  };
}

@Injectable()
export class PasswordHasher {
  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await derive(password, salt, DEFAULT_SCRYPT_OPTIONS);
    return `${DEFAULT_SCRYPT_PREFIX}$${salt.toString('hex')}$${key.toString('hex')}`;
  }

  async verify(password: string, encodedHash: string | null): Promise<boolean> {
    if (encodedHash === null) {
      const derived = await derive(
        password,
        DUMMY_SALT,
        DEFAULT_SCRYPT_OPTIONS,
      );
      timingSafeEqual(derived, Buffer.alloc(KEY_LENGTH));
      return false;
    }

    const parts = encodedHash.split('$');
    const algorithm = parts[0];
    const parsedParams = parseScryptParams(parts[1], parts[2], parts[3]);
    const saltHex = parts[4];
    const keyHex = parts[5];
    if (
      parts.length !== 6 ||
      algorithm !== 'scrypt' ||
      !parsedParams ||
      !saltHex ||
      !/^[a-f0-9]{32}$/.test(saltHex) ||
      !keyHex ||
      !/^[a-f0-9]{128}$/.test(keyHex)
    ) {
      const derived = await derive(
        password,
        DUMMY_SALT,
        DEFAULT_SCRYPT_OPTIONS,
      );
      timingSafeEqual(derived, Buffer.alloc(KEY_LENGTH));
      return false;
    }

    const expected = Buffer.from(keyHex, 'hex');
    const actual = await derive(
      password,
      Buffer.from(saltHex, 'hex'),
      parsedParams,
    );
    return timingSafeEqual(actual, expected);
  }
}
