import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import { TenantContextService } from '../../organizations/services/tenant-context.service';
import type {
  CredentialType,
  IssuerSigningKeyRecord,
  PublicJsonWebKey,
  ServerVerifiedEvidenceRow,
  ServerVerifiedEvidenceSummary,
  SkillCertificateRecord,
} from '../types/credentials.types';
import type { CatalogRubricContext } from '../helpers/certificate-rubric';

interface SigningKeyRow extends QueryResultRow {
  key_id: string;
  algorithm: 'Ed25519';
  public_jwk_json: PublicJsonWebKey;
  private_key_encrypted: string;
  active: boolean;
  created_at: Date | string;
}

interface CertificateRow extends QueryResultRow {
  id: string;
  org_id: string | null;
  account_id: string;
  credential_type: CredentialType;
  subject_slug: string;
  subject_title: string;
  recipient_label: string;
  evidence_snapshot_json: Record<string, unknown>;
  credential_jsonld: Record<string, unknown>;
  proof_signature: string;
  key_id: string;
  issued_at: Date | string;
  expires_at: Date | string | null;
  revoked_at: Date | string | null;
  revocation_reason: string | null;
}

@Injectable()
export class CredentialsRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
  ) {}

  async findActiveSigningKey(): Promise<IssuerSigningKeyRecord | null> {
    const res = await this.database.query<SigningKeyRow>(
      `SELECT key_id, algorithm, public_jwk_json, private_key_encrypted, active, created_at
       FROM stack_atlas.issuer_signing_keys
       WHERE active = true
       ORDER BY created_at DESC
       LIMIT 1`,
    );
    return res.rows[0] ? mapSigningKey(res.rows[0]) : null;
  }

  async findSigningKeyById(
    keyId: string,
  ): Promise<IssuerSigningKeyRecord | null> {
    const res = await this.database.query<SigningKeyRow>(
      `SELECT key_id, algorithm, public_jwk_json, private_key_encrypted, active, created_at
       FROM stack_atlas.issuer_signing_keys
       WHERE key_id = $1`,
      [keyId],
    );
    return res.rows[0] ? mapSigningKey(res.rows[0]) : null;
  }

  async listPublicJwks(): Promise<PublicJsonWebKey[]> {
    const res = await this.database.query<{
      public_jwk_json: PublicJsonWebKey;
    }>(
      `SELECT public_jwk_json
       FROM stack_atlas.issuer_signing_keys
       ORDER BY created_at DESC`,
    );
    return res.rows.map((r) => r.public_jwk_json);
  }

  async insertSigningKey(input: {
    keyId: string;
    publicJwk: PublicJsonWebKey;
    privateKeyEncrypted: string;
  }): Promise<void> {
    await this.database.query(
      `INSERT INTO stack_atlas.issuer_signing_keys (
         key_id, algorithm, public_jwk_json, private_key_encrypted, active
       )
       VALUES ($1, 'Ed25519', $2::jsonb, $3, true)
       ON CONFLICT DO NOTHING`,
      [input.keyId, JSON.stringify(input.publicJwk), input.privateKeyEncrypted],
    );
  }

  /**
   * Loads all server-verified learning evidence rows for an account
   * (CHECKPOINT_PASSED, PRACTICED, APPLIED, VERIFIED_LATER) so the 3-Tier
   * Certificate Rubric Evaluator resolves paths/domains/tracks without SQL LIKE heuristics.
   */
  async listServerVerifiedEvidence(
    accountId: string,
  ): Promise<ServerVerifiedEvidenceRow[]> {
    const res = await this.database.query<{
      id: string;
      topic_key: string;
      tier: 'CHECKPOINT_PASSED' | 'PRACTICED' | 'APPLIED' | 'VERIFIED_LATER';
      metadata_json: Record<string, unknown> | null;
    }>(
      `SELECT id, topic_key, tier, metadata_json
       FROM stack_atlas.learning_evidence
       WHERE account_id = $1
         AND tier IN ('CHECKPOINT_PASSED', 'PRACTICED', 'APPLIED', 'VERIFIED_LATER')
       ORDER BY recorded_at DESC
       LIMIT 2000`,
      [accountId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      topicKey: r.topic_key,
      tier: r.tier,
      metadata: r.metadata_json ?? {},
    }));
  }

  /**
   * Loads active catalog path/domain topology if a published Git catalog snapshot exists.
   * Returns undefined cleanly when no snapshot is loaded (e.g. fresh test databases).
   */
  async loadCatalogRubricContext(): Promise<CatalogRubricContext | undefined> {
    try {
      const res = await this.database.query<{
        catalog: {
          articles?: Array<{
            sourceId?: string;
            domain?: string;
            contentKey?: string;
          }>;
          paths?: Array<{
            id?: string;
            modules?: Array<{ id?: string; articleIds?: string[] }>;
          }>;
        };
      }>(
        `SELECT snap.catalog
         FROM stack_atlas.content_catalog_active_snapshot AS active
         JOIN stack_atlas.content_catalog_snapshots AS snap
           ON snap.id = active.snapshot_id
         WHERE active.slot = 1`,
      );
      const catalog = res.rows[0]?.catalog;
      if (!catalog) return undefined;

      const publishedRows = await this.database.query<{
        content_key: string;
        slug: string;
      }>(
        `SELECT content_key, slug
         FROM stack_atlas.content_items
         WHERE status = 'PUBLISHED' AND archived_at IS NULL`,
      );
      const slugByKey = new Map(
        publishedRows.rows.map((r) => [r.content_key, r.slug.toLowerCase()]),
      );

      const domainArticleCounts = new Map<string, number>();
      const slugBySourceId = new Map<string, string>();
      for (const art of catalog.articles ?? []) {
        if (!art.sourceId || !art.domain) continue;
        const slug = art.contentKey ? slugByKey.get(art.contentKey) : undefined;
        if (!slug) continue;
        slugBySourceId.set(art.sourceId, slug);
        const d = art.domain.toLowerCase();
        domainArticleCounts.set(d, (domainArticleCounts.get(d) ?? 0) + 1);
      }

      const pathArticleSlugs = new Map<string, Set<string>>();
      const pathModules = new Map<
        string,
        Array<{ id: string; articleSlugs: Set<string> }>
      >();
      for (const p of catalog.paths ?? []) {
        if (!p.id) continue;
        const pathId = p.id.toLowerCase();
        const allSlugs = new Set<string>();
        const mods: Array<{ id: string; articleSlugs: Set<string> }> = [];
        for (const m of p.modules ?? []) {
          const modSlugs = new Set<string>();
          for (const aid of m.articleIds ?? []) {
            const s = slugBySourceId.get(aid);
            if (s) {
              modSlugs.add(s);
              allSlugs.add(s);
            }
          }
          if (modSlugs.size > 0) {
            mods.push({ id: m.id ?? 'module', articleSlugs: modSlugs });
          }
        }
        if (allSlugs.size > 0) {
          pathArticleSlugs.set(pathId, allSlugs);
          pathModules.set(pathId, mods);
        }
      }

      return { domainArticleCounts, pathArticleSlugs, pathModules };
    } catch {
      return undefined;
    }
  }

  /**
   * Computes eligibility strictly from server-verified learning evidence tiers
   * (CHECKPOINT_PASSED, PRACTICED, VERIFIED_LATER). Self-attested READ/APPLIED
   * events are never sufficient to mint a cryptographic certificate.
   */
  async getServerVerifiedEvidenceSummary(
    accountId: string,
    subjectSlug: string,
  ): Promise<ServerVerifiedEvidenceSummary> {
    const normalized = subjectSlug.trim().toLowerCase();
    const escapedSlug = escapeSqlLikePattern(normalized);
    const exercisePrefix = mapDomainToExercisePrefix(normalized);
    const escapedExercisePrefix = exercisePrefix
      ? escapeSqlLikePattern(exercisePrefix)
      : null;
    const res = await this.database.query<{
      id: string;
      topic_key: string;
      tier: 'CHECKPOINT_PASSED' | 'PRACTICED' | 'VERIFIED_LATER';
    }>(
      `SELECT id, topic_key, tier
       FROM stack_atlas.learning_evidence
       WHERE account_id = $1
         AND tier IN ('CHECKPOINT_PASSED', 'PRACTICED', 'VERIFIED_LATER')
         AND (
           lower(topic_key) = $2
           OR lower(topic_key) LIKE 'articles/' || $3 || '/%' ESCAPE '\\'
           OR lower(topic_key) LIKE 'exercise:' || $3 || '%' ESCAPE '\\'
           OR ($4::text IS NOT NULL AND lower(topic_key) LIKE 'exercise:' || $4 || '-%' ESCAPE '\\')
           OR lower(topic_key) LIKE $3 || '/%' ESCAPE '\\'
         )
       ORDER BY recorded_at DESC
       LIMIT 200`,
      [accountId, normalized, escapedSlug, escapedExercisePrefix],
    );

    let checkpointPassedCount = 0;
    let practicedCount = 0;
    let verifiedLaterCount = 0;
    const topics = new Set<string>();
    const evidenceIds: string[] = [];

    for (const row of res.rows) {
      evidenceIds.push(row.id);
      topics.add(row.topic_key);
      if (row.tier === 'CHECKPOINT_PASSED') checkpointPassedCount += 1;
      else if (row.tier === 'PRACTICED') practicedCount += 1;
      else if (row.tier === 'VERIFIED_LATER') verifiedLaterCount += 1;
    }

    return {
      totalVerifiedCount: res.rows.length,
      checkpointPassedCount,
      practicedCount,
      verifiedLaterCount,
      distinctTopicsCount: topics.size,
      evidenceIds: evidenceIds.slice(0, 50),
    };
  }

  findCertificateByNaturalKey(
    accountId: string,
    credentialType: CredentialType,
    subjectSlug: string,
  ): Promise<SkillCertificateRecord | null> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const res = await client.query<CertificateRow>(
        `SELECT id, org_id, account_id, credential_type, subject_slug, subject_title,
                recipient_label, evidence_snapshot_json, credential_jsonld, proof_signature,
                key_id, issued_at, expires_at, revoked_at, revocation_reason
         FROM stack_atlas.skill_certificates
         WHERE account_id = $1 AND credential_type = $2 AND subject_slug = $3`,
        [accountId, credentialType, subjectSlug],
      );
      return res.rows[0] ? mapCertificate(res.rows[0]) : null;
    });
  }

  insertCertificate(input: {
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
  }): Promise<SkillCertificateRecord> {
    const run = async (client: { query: DatabaseService['query'] }) => {
      const res = await client.query<CertificateRow>(
        `INSERT INTO stack_atlas.skill_certificates (
           id, org_id, account_id, credential_type, subject_slug, subject_title,
           recipient_label, evidence_snapshot_json, credential_jsonld, proof_signature,
           key_id, issued_at, expires_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13)
         RETURNING id, org_id, account_id, credential_type, subject_slug, subject_title,
                   recipient_label, evidence_snapshot_json, credential_jsonld, proof_signature,
                   key_id, issued_at, expires_at, revoked_at, revocation_reason`,
        [
          input.id,
          input.orgId,
          input.accountId,
          input.credentialType,
          input.subjectSlug,
          input.subjectTitle,
          input.recipientLabel,
          JSON.stringify(input.evidenceSnapshot),
          JSON.stringify(input.credentialJsonLd),
          input.proofSignature,
          input.keyId,
          input.issuedAt,
          input.expiresAt,
        ],
      );
      return mapCertificate(res.rows[0]!);
    };

    return input.orgId
      ? this.tenantContext.runInOrgContext(input.orgId, run)
      : this.tenantContext.runWithSystemBypass(run);
  }

  listCertificatesForAccount(
    accountId: string,
  ): Promise<SkillCertificateRecord[]> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const res = await client.query<CertificateRow>(
        `SELECT id, org_id, account_id, credential_type, subject_slug, subject_title,
                recipient_label, evidence_snapshot_json, credential_jsonld, proof_signature,
                key_id, issued_at, expires_at, revoked_at, revocation_reason
         FROM stack_atlas.skill_certificates
         WHERE account_id = $1
         ORDER BY issued_at DESC`,
        [accountId],
      );
      return res.rows.map(mapCertificate);
    });
  }

  findCertificateByIdForVerification(
    certificateId: string,
  ): Promise<SkillCertificateRecord | null> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const res = await client.query<CertificateRow>(
        `SELECT id, org_id, account_id, credential_type, subject_slug, subject_title,
                recipient_label, evidence_snapshot_json, credential_jsonld, proof_signature,
                key_id, issued_at, expires_at, revoked_at, revocation_reason
         FROM stack_atlas.skill_certificates
         WHERE id = $1`,
        [certificateId],
      );
      return res.rows[0] ? mapCertificate(res.rows[0]) : null;
    });
  }

  revokeCertificateForOrg(
    orgId: string,
    certificateId: string,
    reason: string,
  ): Promise<SkillCertificateRecord | null> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const res = await client.query<CertificateRow>(
        `UPDATE stack_atlas.skill_certificates
         SET revoked_at = COALESCE(revoked_at, now()),
             revocation_reason = $3
         WHERE id = $1 AND org_id = $2
         RETURNING id, org_id, account_id, credential_type, subject_slug, subject_title,
                   recipient_label, evidence_snapshot_json, credential_jsonld, proof_signature,
                   key_id, issued_at, expires_at, revoked_at, revocation_reason`,
        [certificateId, orgId, reason],
      );
      return res.rows[0] ? mapCertificate(res.rows[0]) : null;
    });
  }
}

function escapeSqlLikePattern(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_');
}

function mapDomainToExercisePrefix(slug: string): string | null {
  if (slug === 'golang' || slug === 'go') return 'go';
  if (slug === 'python' || slug === 'py') return 'py';
  if (slug === 'javascript' || slug === 'js') return 'js';
  if (slug === 'databases' || slug === 'sql') return 'sql';
  return null;
}

function mapSigningKey(row: SigningKeyRow): IssuerSigningKeyRecord {
  return {
    keyId: row.key_id,
    algorithm: row.algorithm,
    publicJwk: row.public_jwk_json,
    privateKeyEncrypted: row.private_key_encrypted,
    active: row.active,
    createdAt: new Date(row.created_at),
  };
}

function mapCertificate(row: CertificateRow): SkillCertificateRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    accountId: row.account_id,
    credentialType: row.credential_type,
    subjectSlug: row.subject_slug,
    subjectTitle: row.subject_title,
    recipientLabel: row.recipient_label,
    evidenceSnapshot: row.evidence_snapshot_json ?? {},
    credentialJsonLd: row.credential_jsonld ?? {},
    proofSignature: row.proof_signature,
    keyId: row.key_id,
    issuedAt: new Date(row.issued_at),
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
    revocationReason: row.revocation_reason,
  };
}
