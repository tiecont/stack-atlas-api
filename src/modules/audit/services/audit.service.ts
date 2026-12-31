import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { getRequestContext } from '../../../common/http/request-context';
import { MetricsService } from '../../../common/observability/metrics.service';
import { redactSensitiveData } from '../../../common/observability/redaction';
import {
  AuditRepository,
  computeAuditRowHash,
} from '../repositories/audit.repository';
import type {
  AuditEventRecord,
  OcsfAuditEvent,
  RecordAuditEventInput,
} from '../types/audit.types';

/** Tamper-evident hash-chained audit logging service with OCSF v1.1 export. */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    @Inject(AuditRepository) private readonly repository: AuditRepository,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  async record(input: RecordAuditEventInput): Promise<AuditEventRecord | null> {
    const reqContext = getRequestContext();
    const sanitizedMetadata = redactSensitiveData(
      input.metadata ?? {},
    ) as Record<string, unknown>;
    try {
      return await this.repository.append({
        ...input,
        metadata: sanitizedMetadata,
        requestId: input.requestId ?? reqContext?.requestId ?? null,
      });
    } catch (error) {
      this.metrics?.recordAuditWriteFailure();
      this.logger.warn(
        `Audit event append failed for ${input.action}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return null;
    }
  }

  async listOrgAuditEvents(
    orgId: string,
    actorAccountId: string | null,
    query: {
      limit: number;
      offset: number;
      action?: string;
      format: 'default' | 'json' | 'ocsf';
    },
    options?: { apiKeyVerified?: boolean },
  ): Promise<{
    format: 'default' | 'json' | 'ocsf';
    items: Record<string, unknown>[];
    limit: number;
    offset: number;
    chainVerified: boolean;
  }> {
    if (!options?.apiKeyVerified) {
      if (!actorAccountId) {
        throw new ForbiddenException(
          'Organization admin permissions are required to view audit logs.',
        );
      }
      const allowed = await this.repository.isOrgMemberWithAuditRead(
        orgId,
        actorAccountId,
      );
      if (!allowed) {
        throw new ForbiddenException(
          'Organization admin permissions are required to view audit logs.',
        );
      }
    }

    const events = await this.repository.listByOrg(orgId, query);
    const chainVerified = this.verifyHashChain(events, !query.action);
    const items =
      query.format === 'ocsf'
        ? events.map(
            (event) => toOcsfEvent(event) as unknown as Record<string, unknown>,
          )
        : events.map((event) => ({
            id: event.id,
            seq: event.seq,
            orgSeq: event.orgSeq,
            orgId: event.orgId,
            actorAccountId: event.actorAccountId,
            actorId: event.actorAccountId,
            action: event.action,
            resourceType: event.resourceType,
            targetType: event.resourceType,
            resourceId: event.resourceId,
            targetId: event.resourceId,
            outcome: event.outcome,
            metadata: event.metadata,
            prevHash: event.prevHash,
            rowHash: event.rowHash,
            createdAt: event.createdAt.toISOString(),
          }));

    return {
      format: query.format,
      items,
      limit: query.limit,
      offset: query.offset,
      chainVerified,
    };
  }

  async listPersonalSecurityEvents(
    accountId: string,
    limit = 20,
  ): Promise<{
    items: Array<{
      id: string;
      action: string;
      resourceType: string;
      resourceId: string | null;
      outcome: string;
      ipAddress: string | null;
      metadata: Record<string, unknown>;
      createdAt: string;
    }>;
  }> {
    const rows = await this.repository.listPersonalSecurityEvents(
      accountId,
      limit,
    );
    return {
      items: rows.map((event) => ({
        id: event.id,
        action: event.action,
        resourceType: event.resourceType,
        resourceId: event.resourceId,
        outcome: event.outcome,
        ipAddress: event.ipAddress,
        metadata: event.metadata,
        createdAt: event.createdAt.toISOString(),
      })),
    };
  }

  verifyHashChain(
    eventsDesc: readonly AuditEventRecord[],
    requireContiguousLinks = true,
  ): boolean {
    if (eventsDesc.length === 0) return true;
    const ascending = [...eventsDesc].sort(
      (a, b) => a.orgSeq - b.orgSeq || a.seq - b.seq,
    );
    for (let i = 0; i < ascending.length; i += 1) {
      const current = ascending[i]!;
      const expectedHash = computeAuditRowHash({
        id: current.id,
        orgSeq: current.orgSeq,
        prevHash: current.prevHash,
        orgId: current.orgId,
        actorAccountId: current.actorAccountId,
        actorSessionId: current.actorSessionId,
        action: current.action,
        resourceType: current.resourceType,
        resourceId: current.resourceId,
        outcome: current.outcome,
        metadata: current.metadata,
        ipAddress: current.ipAddress,
        requestId: current.requestId,
        createdAtIso: current.createdAt.toISOString(),
      });
      if (expectedHash !== current.rowHash) {
        return false;
      }
      if (i > 0) {
        const previous = ascending[i - 1]!;
        if (requireContiguousLinks) {
          if (
            previous.orgSeq + 1 !== current.orgSeq ||
            current.prevHash !== previous.rowHash
          ) {
            return false;
          }
        } else if (
          previous.orgSeq + 1 === current.orgSeq &&
          current.prevHash !== previous.rowHash
        ) {
          return false;
        }
      }
    }
    return true;
  }
}

export function toOcsfEvent(event: AuditEventRecord): OcsfAuditEvent {
  return {
    class_uid: 3001,
    category_uid: 3,
    activity_name: event.action,
    time: event.createdAt.getTime(),
    status: event.outcome === 'succeeded' ? 'Success' : 'Failure',
    actor: {
      ...(event.actorAccountId ? { user: { uid: event.actorAccountId } } : {}),
      ...(event.actorSessionId
        ? { session: { uid: event.actorSessionId } }
        : {}),
    },
    resources: [
      {
        type: event.resourceType,
        ...(event.resourceId ? { uid: event.resourceId } : {}),
      },
    ],
    metadata: {
      version: '1.1.0',
      product: { name: 'Stack Atlas', vendor_name: 'Stack Atlas' },
      uid: event.id,
      ...(event.requestId ? { correlation_uid: event.requestId } : {}),
      integrity: {
        prev_hash: event.prevHash,
        row_hash: event.rowHash,
        seq: event.seq,
      },
    },
    unmapped: event.metadata,
  };
}
