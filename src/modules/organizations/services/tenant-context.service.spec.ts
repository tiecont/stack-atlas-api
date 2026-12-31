import { describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../../../database/database.service';
import { TenantContextService } from './tenant-context.service';

describe('TenantContextService', () => {
  it('sets transaction-local app.current_org_id for PostgreSQL RLS and rejects invalid UUIDs', async () => {
    const client = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const database = {
      transaction: vi
        .fn()
        .mockImplementation(
          async (fn: (c: typeof client) => Promise<unknown>) => fn(client),
        ),
    } as unknown as DatabaseService;

    const service = new TenantContextService(database);
    const orgId = '11111111-2222-4333-8444-555555555555';
    const result = await service.runInOrgContext(orgId, async () => 'isolated');

    expect(result).toBe('isolated');
    expect(client.query).toHaveBeenCalledWith(
      `SELECT set_config('app.current_org_id', $1, true)`,
      [orgId],
    );

    await expect(
      service.runInOrgContext('not-a-uuid', async () => 'fail'),
    ).rejects.toThrow('Invalid organization UUID');

    const accountId = '22222222-3333-4444-8555-666666666666';
    await service.runInAccountContext(accountId, async () => 'personal');
    expect(client.query).toHaveBeenCalledWith(
      `SELECT set_config('app.current_account_id', $1, true)`,
      [accountId],
    );
    await expect(
      service.runInAccountContext('bad-uuid', async () => 'fail'),
    ).rejects.toThrow('Invalid account UUID');
  });
});
