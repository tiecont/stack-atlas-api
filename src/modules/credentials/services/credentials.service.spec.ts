import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import type { OrganizationsService } from '../../organizations/services/organizations.service';
import type { CredentialsRepository } from '../repositories/credentials.repository';
import type {
  IssuerSigningKeyRecord,
  ServerVerifiedEvidenceRow,
  SkillCertificateRecord,
} from '../types/credentials.types';
import { SERVER_EXERCISE_CATALOG } from '../../execution/exercises/data/exercises.catalog';
import { KNOWN_LAB_DEFINITIONS } from '../../learning/helpers/checkpoint-bank';
import {
  buildDefaultEligibilityTargets,
  evaluateCertificateRubric,
} from '../helpers/certificate-rubric';
import {
  canonicalJson,
  CredentialsService,
  resolveAuthoritativeSubjectTitle,
} from './credentials.service';

function makeEvidenceRow(
  id: string,
  topicKey: string,
  tier: ServerVerifiedEvidenceRow['tier'],
  metadata: Record<string, unknown> = {},
): ServerVerifiedEvidenceRow {
  return {
    id,
    topicKey,
    tier,
    metadata,
  };
}

describe('CredentialsService (Open Badges 3.0 Ed25519 + 3-Tier Rubric)', () => {
  it('enforces the 3-tier rubric (closing 1-checkpoint shortcut), unblocks PATH_MASTERY, signs Ed25519, verifies tamper, and revokes', async () => {
    let storedKey: IssuerSigningKeyRecord | null = null;
    const storedCerts = new Map<string, SkillCertificateRecord>();

    const fullGolangDomainEvidence: ServerVerifiedEvidenceRow[] = [
      makeEvidenceRow('c1', 'articles/golang/timeout', 'CHECKPOINT_PASSED'),
      makeEvidenceRow(
        'c2',
        'articles/golang/concurrency-patterns',
        'CHECKPOINT_PASSED',
      ),
      makeEvidenceRow(
        'c3',
        'articles/golang/memory-model',
        'CHECKPOINT_PASSED',
      ),
      makeEvidenceRow('c4', 'articles/golang/scheduler', 'CHECKPOINT_PASSED'),
      makeEvidenceRow(
        'c5',
        'articles/golang/gc-internals',
        'CHECKPOINT_PASSED',
      ),
      makeEvidenceRow('p1', 'exercise:go-basics-sum', 'PRACTICED'),
      makeEvidenceRow('p2', 'exercise:go-basics-word-count', 'PRACTICED'),
      makeEvidenceRow('v1', 'articles/golang/timeout', 'VERIFIED_LATER'),
      makeEvidenceRow('v2', 'articles/golang/scheduler', 'VERIFIED_LATER'),
    ];

    const fullGolangPathEvidence: ServerVerifiedEvidenceRow[] = [
      ...fullGolangDomainEvidence,
      makeEvidenceRow('p3', 'exercise:go-http-retry-client', 'PRACTICED'),
      makeEvidenceRow('p4', 'exercise:go-worker-pool', 'PRACTICED'),
      makeEvidenceRow('a1', 'lab:go-pprof-goroutine-leak', 'APPLIED', {
        domain: 'golang',
      }),
      makeEvidenceRow('v3', 'articles/golang/memory-model', 'VERIFIED_LATER'),
    ];

    let currentEvidence: ServerVerifiedEvidenceRow[] = [];

    const repo = {
      findActiveSigningKey: vi.fn(async () => storedKey),
      findSigningKeyById: vi.fn(async (kid: string) =>
        storedKey?.keyId === kid ? storedKey : null,
      ),
      listPublicJwks: vi.fn(async () =>
        storedKey ? [storedKey.publicJwk] : [],
      ),
      insertSigningKey: vi.fn(async (input) => {
        storedKey = {
          keyId: input.keyId,
          algorithm: 'Ed25519',
          publicJwk: input.publicJwk,
          privateKeyEncrypted: input.privateKeyEncrypted,
          active: true,
          createdAt: new Date(),
        };
      }),
      findCertificateByNaturalKey: vi.fn(
        async (
          accountId: string,
          credentialType: string,
          subjectSlug: string,
        ) => {
          for (const cert of storedCerts.values()) {
            if (
              cert.accountId === accountId &&
              cert.credentialType === credentialType &&
              cert.subjectSlug === subjectSlug
            ) {
              return cert;
            }
          }
          return null;
        },
      ),
      listServerVerifiedEvidence: vi.fn(async () => currentEvidence),
      loadCatalogRubricContext: vi.fn(async () => undefined),
      listCertificatesForAccount: vi.fn(async (accountId: string) =>
        [...storedCerts.values()].filter((c) => c.accountId === accountId),
      ),
      insertCertificate: vi.fn(async (input) => {
        const record: SkillCertificateRecord = {
          ...input,
          revokedAt: null,
          revocationReason: null,
        };
        storedCerts.set(record.id, record);
        return record;
      }),
      findCertificateByIdForVerification: vi.fn(
        async (id: string) => storedCerts.get(id) ?? null,
      ),
      revokeCertificateForOrg: vi.fn(
        async (orgId: string, id: string, reason: string) => {
          const cert = storedCerts.get(id);
          if (!cert || cert.orgId !== orgId) return null;
          const updated: SkillCertificateRecord = {
            ...cert,
            revokedAt: new Date(),
            revocationReason: reason,
          };
          storedCerts.set(id, updated);
          return updated;
        },
      ),
    } as unknown as CredentialsRepository;

    const orgs = {
      getOrganization: vi.fn().mockResolvedValue({ id: 'org-1' }),
      findPrimaryOrgForUser: vi.fn().mockResolvedValue({ id: 'org-1' }),
      requireAdmin: vi.fn().mockResolvedValue(undefined),
    } as unknown as OrganizationsService;

    const service = new CredentialsService(repo, orgs);

    // 1. Ineligible with 0 evidence -> 409
    currentEvidence = [];
    await expect(
      service.claimCertificate('acc-1', { subjectSlug: 'golang' }),
    ).rejects.toBeInstanceOf(StructuredProblemException);

    // 1a. 1-checkpoint shortcut is BLOCKED -> 409 certificate_ineligible
    currentEvidence = [
      makeEvidenceRow('c1', 'articles/golang/timeout', 'CHECKPOINT_PASSED'),
    ];
    await expect(
      service.claimCertificate('acc-1', { subjectSlug: 'golang' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'certificate_ineligible',
    });

    // 1b. SQL LIKE wildcard characters in subjectSlug are rejected (400)
    await expect(
      service.claimCertificate('acc-1', { subjectSlug: 'g_____' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.claimCertificate('acc-1', { subjectSlug: 'go%lang' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 2. Full DOMAIN_COMPETENCY rubric met -> mints Ed25519 certificate with authoritative title
    currentEvidence = fullGolangDomainEvidence;
    const cert = await service.claimCertificate('acc-1', {
      subjectSlug: 'golang',
      subjectTitle: 'Certified Principal Forged Architect — Honors',
      recipientLabel: 'Alice Engineer',
      organizationId: 'org-1',
    });
    expect(cert.subjectTitle).toBe(resolveAuthoritativeSubjectTitle('golang'));
    expect(cert.subjectTitle).toBe('Go Systems Engineering');
    expect(JSON.stringify(cert.credentialJsonLd)).not.toContain('Forged');
    expect(cert.proofSignature.length).toBeGreaterThan(40);
    expect(JSON.stringify(cert.credentialJsonLd)).not.toMatch(
      /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,
    );

    // 2b. PATH_MASTERY for golang-backend is unblocked once path rubric is met
    currentEvidence = fullGolangPathEvidence;
    const eligibility = await service.getEligibility('acc-1');
    const pathElig = eligibility.items.find(
      (i) =>
        i.credentialType === 'PATH_MASTERY' &&
        i.subjectSlug === 'golang-backend',
    );
    expect(pathElig?.eligible).toBe(true);
    expect(pathElig?.progressPercent).toBe(100);

    const pathCert = await service.claimCertificate('acc-1', {
      credentialType: 'PATH_MASTERY',
      subjectSlug: 'golang-backend',
      organizationId: 'org-1',
    });
    expect(pathCert.credentialType).toBe('PATH_MASTERY');
    expect(pathCert.subjectTitle).toBe('Go Backend Systems Engineer Path');

    // 3. JWKS exposes only public Ed25519 key (no private 'd' parameter!)
    const jwks = await service.getJwks();
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]?.kty).toBe('OKP');
    expect(jwks.keys[0]?.crv).toBe('Ed25519');
    expect('d' in jwks.keys[0]!).toBe(false);

    // 4. Cryptographic verification passes cleanly
    const verified = await service.verifyCertificate(cert.id);
    expect(verified.valid).toBe(true);
    expect(verified.status).toBe('VALID');
    expect(verified.signatureValid).toBe(true);

    // 5. Tampering with credential JSON-LD invalidates the Ed25519 signature
    const saved = storedCerts.get(cert.id)!;
    storedCerts.set(cert.id, {
      ...saved,
      credentialJsonLd: {
        ...saved.credentialJsonLd,
        validFrom: '2099-01-01T00:00:00.000Z',
      },
    });
    const tampered = await service.verifyCertificate(cert.id);
    expect(tampered.valid).toBe(false);
    expect(tampered.status).toBe('INVALID');
    expect(tampered.signatureValid).toBe(false);

    // Restore original JSON-LD, then revoke via org admin
    storedCerts.set(cert.id, saved);
    await service.revokeCertificate(
      'org-1',
      cert.id,
      'admin-1',
      'Compliance test revocation',
    );
    const revoked = await service.verifyCertificate(cert.id);
    expect(revoked.valid).toBe(false);
    expect(revoked.status).toBe('REVOKED');
    expect(revoked.signatureValid).toBe(true);
    expect(revoked.revocationReason).toBe('Compliance test revocation');

    // 5b. Attempting to re-claim a revoked certificate returns 409 certificate_revoked (never 500)
    await expect(
      service.claimCertificate('acc-1', {
        subjectSlug: 'golang',
        organizationId: 'org-1',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'certificate_revoked',
    });

    // 6. canonicalJson produces identical serialization regardless of key insertion order
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      canonicalJson({ a: { c: 3, d: 2 }, b: 1 }),
    );
  });

  it('guarantees 100% mathematical attainability across ALL 7 tracks, 19 domains, and 8 career paths (P1-4)', () => {
    const targets = buildDefaultEligibilityTargets();
    expect(targets.length).toBe(8 + 19 + 7);

    // Build exhaustive real evidence using ONLY real catalog exercises, known labs, and domain articles
    const exhaustiveEvidence: ServerVerifiedEvidenceRow[] = [];
    let seq = 0;

    for (const ex of SERVER_EXERCISE_CATALOG) {
      exhaustiveEvidence.push(
        makeEvidenceRow(
          `ex-${++seq}`,
          `exercise:${ex.exerciseId}`,
          'PRACTICED',
        ),
      );
    }
    for (const [labId, def] of Object.entries(KNOWN_LAB_DEFINITIONS)) {
      exhaustiveEvidence.push(
        makeEvidenceRow(`lab-${++seq}`, `lab:${labId}`, 'APPLIED', {
          domain: def.domain,
        }),
      );
    }
    for (const target of targets) {
      if (target.credentialType === 'DOMAIN_COMPETENCY') {
        for (let i = 1; i <= 6; i += 1) {
          const slug = `articles/${target.subjectSlug}/topic-${i}`;
          exhaustiveEvidence.push(
            makeEvidenceRow(`cp-${++seq}`, slug, 'CHECKPOINT_PASSED'),
          );
          if (i <= 3) {
            exhaustiveEvidence.push(
              makeEvidenceRow(`vl-${++seq}`, slug, 'VERIFIED_LATER'),
            );
          }
        }
      }
    }

    for (const target of targets) {
      const result = evaluateCertificateRubric({
        credentialType: target.credentialType,
        subjectSlug: target.subjectSlug,
        evidenceRows: exhaustiveEvidence,
      });
      expect(
        result.eligible,
        `${target.credentialType}:${target.subjectSlug} not attainable -> ${result.missingSummary}`,
      ).toBe(true);
      expect(result.progressPercent).toBe(100);
    }
  });
});
