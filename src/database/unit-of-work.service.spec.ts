import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { TenantContextService } from '../modules/organizations/services/tenant-context.service';
import { UnitOfWorkService } from './unit-of-work.service';

describe('UnitOfWorkService', () => {
  it('runs inside dual-principal RLS context and writes atomic domain_events_outbox rows', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const mockClient = { query } as unknown as PoolClient;
    const tenantContext = {
      runInPrincipalContext: vi.fn(async (_scope, fn) => fn(mockClient)),
    } as unknown as TenantContextService;

    const uow = new UnitOfWorkService(tenantContext);
    const accountId = '20000000-0000-4000-8000-000000000001';
    const orgId = '10000000-0000-4000-8000-000000000001';

    const event = await uow.runInTransaction(
      { accountId, orgId },
      async (tx) => {
        return tx.publishDomainEvent({
          eventType: 'execution.submission_queued.v1',
          aggregateType: 'submission',
          aggregateId: 'sub-1',
          payload: { submissionId: 'sub-1', executionMode: 'graded' },
        });
      },
    );

    expect(tenantContext.runInPrincipalContext).toHaveBeenCalledWith(
      { accountId, orgId },
      expect.any(Function),
    );
    expect(event.eventType).toBe('execution.submission_queued.v1');
    expect(event.orgId).toBe(orgId);
    expect(event.actorAccountId).toBe(accountId);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO stack_atlas.domain_events_outbox'),
      expect.arrayContaining([
        event.eventId,
        'execution.submission_queued.v1',
        1,
        'submission',
        'sub-1',
        orgId,
        accountId,
      ]),
    );
  });
});
