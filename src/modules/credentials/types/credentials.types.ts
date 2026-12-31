import type { webcrypto } from 'node:crypto';

export type PublicJsonWebKey = webcrypto.JsonWebKey & {
  kid: string;
  use: 'sig';
  alg: 'EdDSA';
};

export const CREDENTIAL_TYPES = [
  'PATH_MASTERY',
  'DOMAIN_COMPETENCY',
  'EXERCISE_TRACK',
] as const;

export type CredentialType = (typeof CREDENTIAL_TYPES)[number];

export interface IssuerSigningKeyRecord {
  keyId: string;
  algorithm: 'Ed25519';
  publicJwk: PublicJsonWebKey;
  privateKeyEncrypted: string;
  active: boolean;
  createdAt: Date;
}

export interface ServerVerifiedEvidenceSummary {
  totalVerifiedCount: number;
  checkpointPassedCount: number;
  practicedCount: number;
  appliedCount?: number;
  verifiedLaterCount: number;
  distinctTopicsCount: number;
  evidenceIds: string[];
}

export interface ServerVerifiedEvidenceRow {
  id: string;
  topicKey: string;
  tier: 'CHECKPOINT_PASSED' | 'PRACTICED' | 'APPLIED' | 'VERIFIED_LATER';
  metadata: Record<string, unknown>;
}

export interface CertificateRubricRequirement {
  metric:
    | 'CHECKPOINT_PASSED'
    | 'PRACTICED'
    | 'APPLIED'
    | 'VERIFIED_LATER'
    | 'MODULES_COMPLETED';
  label: string;
  current: number;
  required: number;
  met: boolean;
}

export interface CertificateEligibilityItem {
  credentialType: CredentialType;
  subjectSlug: string;
  subjectTitle: string;
  eligible: boolean;
  alreadyIssued: boolean;
  revoked: boolean;
  certificateId: string | null;
  progressPercent: number;
  requirements: CertificateRubricRequirement[];
  summary: ServerVerifiedEvidenceSummary;
}

export interface SkillCertificateRecord {
  id: string;
  orgId: string | null;
  accountId: string;
  credentialType: CredentialType;
  subjectSlug: string;
  subjectTitle: string;
  recipientLabel: string;
  evidenceSnapshot: Record<string, unknown>;
  credentialJsonLd: Record<string, unknown>;
  proofSignature: string;
  keyId: string;
  issuedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  revocationReason: string | null;
}

export interface CertificateVerificationResult {
  valid: boolean;
  revoked: boolean;
  status: 'VALID' | 'REVOKED' | 'EXPIRED' | 'INVALID';
  certificateId: string;
  credentialType: CredentialType;
  subjectSlug: string;
  title: string;
  subjectTitle: string;
  recipientLabel: string;
  issuerDid: string;
  issuedAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  keyId: string;
  signatureValid: boolean;
  evidenceSummary: Record<string, unknown>;
  credential: Record<string, unknown>;
  credentialJsonLd: Record<string, unknown>;
}
