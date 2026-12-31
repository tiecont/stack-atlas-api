import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../../database/database.service';
import type {
  ActiveSession,
  SessionClientMetadata,
} from '../types/session.types';

interface ActiveSessionRow extends QueryResultRow {
  session_id: string;
  account_id: string;
}

export function parseUserAgentSummary(rawUserAgent?: string | null): {
  browserFamily: string;
  osFamily: string;
  deviceLabel: string;
} {
  const ua = (rawUserAgent ?? '').trim();
  if (!ua) {
    return {
      browserFamily: 'Unknown',
      osFamily: 'Unknown',
      deviceLabel: 'Unknown Device',
    };
  }
  const browserFamily = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
          ? 'Safari'
          : /curl\//i.test(ua)
            ? 'curl'
            : /Playwright/i.test(ua)
              ? 'Playwright'
              : 'Other';
  const osFamily = /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/i.test(ua)
      ? 'macOS'
      : /Android/i.test(ua)
        ? 'Android'
        : /iPhone|iPad|iOS/i.test(ua)
          ? 'iOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Unknown';
  const deviceLabel = `${browserFamily} on ${osFamily}`.slice(0, 128);
  return { browserFamily, osFamily, deviceLabel };
}

function normalizeClientIp(rawIp?: string | null): {
  ipAddress: string | null;
  ipHash: string | null;
} {
  if (!rawIp) return { ipAddress: null, ipHash: null };
  const cleaned = rawIp.trim().replace(/^::ffff:/i, '');
  if (!cleaned || isIP(cleaned) === 0) {
    return { ipAddress: null, ipHash: null };
  }
  return {
    ipAddress: cleaned,
    ipHash: createHash('sha256').update(cleaned).digest('hex'),
  };
}

/** Owns session SQL and maps rows to the session feature contract. */
@Injectable()
export class SessionRepository {
  constructor(private readonly database: DatabaseService) {}

  async create(
    sessionId: string,
    accountId: string,
    tokenHash: string,
    ttlSeconds: number,
    clientMeta?: SessionClientMetadata,
  ): Promise<string> {
    const parsedUa = parseUserAgentSummary(clientMeta?.userAgent);
    const { ipAddress, ipHash } = normalizeClientIp(clientMeta?.ipAddress);
    const userAgent = (clientMeta?.userAgent ?? '').trim().slice(0, 512);

    return this.database.transaction(async (client) => {
      await client.query(
        `SELECT set_config('app.current_account_id', $1, true)`,
        [accountId],
      );
      const result = await client.query<{ expires_at: Date | string }>(
        `INSERT INTO stack_atlas.sessions (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, now() + ($4 * interval '1 second'))
         RETURNING expires_at`,
        [sessionId, accountId, tokenHash, ttlSeconds],
      );
      const row = result.rows[0];
      if (!row) throw new Error('Session insert did not return its expiry.');

      await client.query(
        `INSERT INTO stack_atlas.session_metadata (
           session_id, account_id, device_label, user_agent,
           browser_family, os_family, ip_address, ip_hash, last_seen_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::inet, $8, now())
         ON CONFLICT (session_id) DO UPDATE SET
           last_seen_at = now()`,
        [
          sessionId,
          accountId,
          parsedUa.deviceLabel,
          userAgent,
          parsedUa.browserFamily,
          parsedUa.osFamily,
          ipAddress,
          ipHash,
        ],
      );

      return new Date(row.expires_at).toISOString();
    });
  }

  async findActiveByTokenHash(
    tokenHash: string,
  ): Promise<ActiveSession | null> {
    const result = await this.database.query<ActiveSessionRow>(
      `SELECT id AS session_id, user_id AS account_id
       FROM stack_atlas.sessions
       WHERE token_hash = $1
         AND revoked_at IS NULL
         AND expires_at > now()`,
      [tokenHash],
    );
    const row = result.rows[0];
    return row
      ? { sessionId: row.session_id, accountId: row.account_id }
      : null;
  }

  async revoke(sessionId: string, accountId: string): Promise<void> {
    await this.database.transaction(async (client) => {
      await client.query(
        `SELECT set_config('app.current_account_id', $1, true)`,
        [accountId],
      );
      await client.query(
        `UPDATE stack_atlas.sessions
         SET revoked_at = now()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [sessionId, accountId],
      );
      await client.query(
        `UPDATE stack_atlas.session_metadata
         SET revoked_at = now()
         WHERE session_id = $1 AND account_id = $2 AND revoked_at IS NULL`,
        [sessionId, accountId],
      );
    });
  }

  async revokeAllForAccount(accountId: string): Promise<number> {
    return this.database.transaction(async (client) => {
      await client.query(
        `SELECT set_config('app.current_account_id', $1, true)`,
        [accountId],
      );
      const result = await client.query(
        `UPDATE stack_atlas.sessions
         SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [accountId],
      );
      await client.query(
        `UPDATE stack_atlas.session_metadata
         SET revoked_at = now()
         WHERE account_id = $1 AND revoked_at IS NULL`,
        [accountId],
      );
      return result.rowCount ?? 0;
    });
  }
}
