import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../../../database/database.service';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface PrincipalRlsScope {
  accountId?: string | null;
  orgId?: string | null;
  systemBypass?: boolean;
}

/**
 * Executes database transactions with fail-closed PostgreSQL Row-Level Security
 * (`FORCE ROW LEVEL SECURITY`) dual-principal context (`app.current_org_id` +
 * `app.current_account_id`), or an explicit transaction-local system bypass
 * (`app.rls_bypass = 'on'`) solely for audited cross-tenant bootstrap/relay lookups.
 */
@Injectable()
export class TenantContextService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  async runInOrgContext<T>(
    orgId: string,
    operation: (client: PoolClient) => Promise<T>,
    options?: { accountId?: string | null },
  ): Promise<T> {
    if (!UUID_PATTERN.test(orgId)) {
      throw new Error('Invalid organization UUID for tenant RLS context.');
    }
    const accountId = options?.accountId ?? null;
    if (accountId !== null && !UUID_PATTERN.test(accountId)) {
      throw new Error('Invalid account UUID for principal RLS context.');
    }
    return this.database.transaction(async (client) => {
      await client.query(`SELECT set_config('app.rls_bypass', 'off', true)`);
      await client.query(`SELECT set_config('app.current_org_id', $1, true)`, [
        orgId,
      ]);
      await client.query(
        `SELECT set_config('app.current_account_id', $1, true)`,
        [accountId ?? ''],
      );
      return operation(client);
    });
  }

  /**
   * Executes a transaction scoped to an authenticated learner account (`app.current_account_id`),
   * optionally paired with an organization (`app.current_org_id`) under fail-closed FORCE RLS.
   */
  async runInAccountContext<T>(
    accountId: string,
    operation: (client: PoolClient) => Promise<T>,
    options?: { orgId?: string | null },
  ): Promise<T> {
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error('Invalid account UUID for principal RLS context.');
    }
    const orgId = options?.orgId ?? null;
    if (orgId !== null && !UUID_PATTERN.test(orgId)) {
      throw new Error('Invalid organization UUID for tenant RLS context.');
    }
    return this.database.transaction(async (client) => {
      await client.query(`SELECT set_config('app.rls_bypass', 'off', true)`);
      await client.query(
        `SELECT set_config('app.current_account_id', $1, true)`,
        [accountId],
      );
      await client.query(`SELECT set_config('app.current_org_id', $1, true)`, [
        orgId ?? '',
      ]);
      return operation(client);
    });
  }

  /**
   * Unified Dual-Principal RLS transaction wrapper (`CRIT-02`).
   */
  async runInPrincipalContext<T>(
    scope: PrincipalRlsScope,
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (scope.systemBypass) {
      return this.runWithSystemBypass(operation);
    }
    const accountId = scope.accountId ?? null;
    const orgId = scope.orgId ?? null;
    if (accountId !== null && !UUID_PATTERN.test(accountId)) {
      throw new Error('Invalid account UUID for principal RLS context.');
    }
    if (orgId !== null && !UUID_PATTERN.test(orgId)) {
      throw new Error('Invalid organization UUID for tenant RLS context.');
    }
    return this.database.transaction(async (client) => {
      await client.query(`SELECT set_config('app.rls_bypass', 'off', true)`);
      await client.query(
        `SELECT set_config('app.current_account_id', $1, true)`,
        [accountId ?? ''],
      );
      await client.query(`SELECT set_config('app.current_org_id', $1, true)`, [
        orgId ?? '',
      ]);
      return operation(client);
    });
  }

  /**
   * Transaction-local bypass strictly for cross-tenant bootstrap operations
   * (SSO domain discovery, SCIM bearer resolution, user's own org memberships,
   * Stripe webhook lookup, outbox relay workers, personal non-org records).
   */
  async runWithSystemBypass<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    return this.database.transaction(async (client) => {
      await client.query(`SELECT set_config('app.rls_bypass', 'on', true)`);
      return operation(client);
    });
  }
}
