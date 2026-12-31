export type AuditOutcome = 'succeeded' | 'failed';

export interface RecordAuditEventInput {
  orgId?: string | null;
  actorAccountId?: string | null;
  actorSessionId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  outcome: AuditOutcome;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  requestId?: string | null;
}

export interface AuditEventRecord {
  id: string;
  seq: number;
  orgSeq: number;
  orgId: string | null;
  actorAccountId: string | null;
  actorSessionId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: AuditOutcome;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  requestId: string | null;
  prevHash: string;
  rowHash: string;
  createdAt: Date;
}

export interface OcsfAuditEvent {
  class_uid: number;
  category_uid: number;
  activity_name: string;
  time: number;
  status: 'Success' | 'Failure';
  actor: {
    user?: { uid: string };
    session?: { uid: string };
  };
  resources: Array<{ type: string; uid?: string }>;
  metadata: {
    version: '1.1.0';
    product: { name: 'Stack Atlas'; vendor_name: 'Stack Atlas' };
    uid: string;
    correlation_uid?: string;
    integrity: { prev_hash: string; row_hash: string; seq: number };
  };
  unmapped: Record<string, unknown>;
}
