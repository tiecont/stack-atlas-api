import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
  type webcrypto,
} from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import type { ApplicationConfig } from '../../../config/application-config';
import { AuditService } from '../../audit/services/audit.service';
import {
  decryptAtRest,
  encryptAtRest,
} from '../../identity/account/helpers/totp';
import { OrganizationsService } from '../../organizations/services/organizations.service';
import {
  buildDefaultEligibilityTargets,
  evaluateCertificateRubric,
  resolveAuthoritativeSubjectTitle,
  toEligibilityItem,
} from '../helpers/certificate-rubric';
import { CredentialsRepository } from '../repositories/credentials.repository';
import type {
  CertificateEligibilityItem,
  CertificateVerificationResult,
  CredentialType,
  IssuerSigningKeyRecord,
  PublicJsonWebKey,
  SkillCertificateRecord,
} from '../types/credentials.types';

export { resolveAuthoritativeSubjectTitle };

const CANONICAL_SUBJECT_SLUG_PATTERN = /^[a-z0-9]+(?:[/-][a-z0-9]+)*$/;

/**
 * Deterministic RFC-8785-style canonical JSON serialization so Ed25519 signatures
 * remain 100% verifiable across PostgreSQL jsonb key reordering.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

/**
 * Issues and verifies cryptographically signed Open Badges 3.0 / W3C Verifiable
 * Credentials (Ed25519 / EdDSA) backed strictly by server-verified learning evidence.
 */
@Injectable()
export class CredentialsService {
  constructor(
    @Inject(CredentialsRepository)
    private readonly repository: CredentialsRepository,
    @Optional()
    @Inject(OrganizationsService)
    private readonly organizations?: OrganizationsService,
    @Optional() private readonly audit?: AuditService,
    @Optional()
    @Inject(ConfigService)
    private readonly config?: ConfigService<ApplicationConfig, true>,
  ) {}

  async ensureActiveSigningKey(): Promise<IssuerSigningKeyRecord> {
    const existing = await this.repository.findActiveSigningKey();
    if (existing) {
      return existing;
    }

    const keyId = `sa-ed25519-${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString('hex')}`;
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const rawJwk = publicKey.export({ format: 'jwk' }) as webcrypto.JsonWebKey;
    const publicJwk = {
      ...rawJwk,
      kid: keyId,
      use: 'sig' as const,
      alg: 'EdDSA' as const,
    };
    const privatePem = privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const privateKeyEncrypted = encryptAtRest(privatePem, {
      purpose: 'issuer-signing-key-v1',
      aad: keyId,
    });

    await this.repository.insertSigningKey({
      keyId,
      publicJwk,
      privateKeyEncrypted,
    });

    const active = await this.repository.findActiveSigningKey();
    if (!active) {
      throw new Error('Failed to initialize Ed25519 issuer signing key.');
    }
    return active;
  }

  async getJwks(): Promise<{
    keys: PublicJsonWebKey[];
  }> {
    await this.ensureActiveSigningKey();
    const keys = await this.repository.listPublicJwks();
    return { keys };
  }

  async claimCertificate(
    accountId: string,
    input: {
      credentialType?: CredentialType;
      subjectSlug: string;
      subjectTitle?: string;
      recipientLabel?: string;
      displayName?: string;
      organizationId?: string;
    },
  ): Promise<SkillCertificateRecord> {
    const credentialType: CredentialType =
      input.credentialType ?? 'DOMAIN_COMPETENCY';
    const subjectSlug = input.subjectSlug.trim().toLowerCase();
    if (!CANONICAL_SUBJECT_SLUG_PATTERN.test(subjectSlug)) {
      throw new BadRequestException(
        'subjectSlug must contain lowercase letters, digits, hyphens, or slash-separated segments (wildcards _, %, \\ are forbidden).',
      );
    }

    let orgId: string | null = input.organizationId ?? null;
    if (orgId && this.organizations) {
      await this.organizations.getOrganization(orgId, accountId);
    } else if (!orgId && this.organizations) {
      const primaryOrg =
        await this.organizations.findPrimaryOrgForUser(accountId);
      orgId = primaryOrg?.id ?? null;
    }

    const existing = await this.repository.findCertificateByNaturalKey(
      accountId,
      credentialType,
      subjectSlug,
    );
    if (existing) {
      if (existing.revokedAt) {
        throw new StructuredProblemException(
          409,
          'certificate_revoked',
          'This skill certificate has been revoked by an administrator and cannot be self-reissued.',
        );
      }
      return existing;
    }

    const [evidenceRows, catalogContext] = await Promise.all([
      this.repository.listServerVerifiedEvidence(accountId),
      this.repository.loadCatalogRubricContext?.() ??
        Promise.resolve(undefined),
    ]);
    const evaluation = evaluateCertificateRubric({
      credentialType,
      subjectSlug,
      evidenceRows,
      catalog: catalogContext,
    });
    if (!evaluation.eligible) {
      throw new StructuredProblemException(
        409,
        'certificate_ineligible',
        evaluation.missingSummary,
      );
    }
    const summary = evaluation.summary;

    const signingKey = await this.ensureActiveSigningKey();
    const certificateId = randomUUID();
    const issuedAt = new Date();
    const issuerBase = this.resolveIssuerBaseUrl();
    const pseudonymousSubject = createHash('sha256')
      .update(`stack-atlas-learner:${accountId}`)
      .digest('hex')
      .slice(0, 24);
    const recipientLabel =
      input.recipientLabel?.trim() ||
      input.displayName?.trim() ||
      `Learner ${pseudonymousSubject.slice(0, 8)}`;
    // SECURITY INVARIANT: Always derive official achievement titles server-side
    // from canonical subjectSlug; never sign untrusted caller-supplied subjectTitle.
    const subjectTitle = resolveAuthoritativeSubjectTitle(subjectSlug);

    const evidenceSnapshot: Record<string, unknown> = {
      totalVerifiedCount: summary.totalVerifiedCount,
      checkpointCount: summary.checkpointPassedCount,
      checkpointPassedCount: summary.checkpointPassedCount,
      practicedCount: summary.practicedCount,
      appliedCount: summary.appliedCount ?? 0,
      verifiedLaterCount: summary.verifiedLaterCount,
      distinctTopicsCount: summary.distinctTopicsCount,
      rubricRequirements: evaluation.requirements,
      tiers: {
        CHECKPOINT_PASSED: summary.checkpointPassedCount,
        PRACTICED: summary.practicedCount,
        APPLIED: summary.appliedCount ?? 0,
        VERIFIED_LATER: summary.verifiedLaterCount,
      },
    };

    const unsignedCredential: Record<string, unknown> = {
      '@context': [
        'https://www.w3.org/ns/credentials/v2',
        'https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json',
      ],
      id: `${issuerBase}/api/v1/credentials/${certificateId}/verify`,
      type: ['VerifiableCredential', 'OpenBadgeCredential'],
      issuer: {
        id: `${issuerBase}/api/v1/credentials/jwks.json`,
        type: ['Profile'],
        name: 'Stack Atlas Engineering Platform',
      },
      validFrom: issuedAt.toISOString(),
      credentialSubject: {
        id: `urn:stack-atlas:learner:${pseudonymousSubject}`,
        type: ['AchievementSubject'],
        name: recipientLabel,
        achievement: {
          id: `urn:stack-atlas:achievement:${credentialType.toLowerCase()}:${subjectSlug}`,
          type: ['Achievement'],
          name: subjectTitle,
          achievementType: credentialType,
          criteria: {
            narrative:
              'Awarded exclusively upon server-verified comprehension checkpoints, isolated sandbox exercise passes, or FSRS retention verifications.',
          },
        },
      },
      evidence: [
        {
          type: ['Evidence'],
          name: 'Server-Verified Learning Evidence Summary',
          ...evidenceSnapshot,
        },
      ],
    };

    const privatePem = decryptAtRest(signingKey.privateKeyEncrypted, {
      purpose: 'issuer-signing-key-v1',
      aad: signingKey.keyId,
    });
    const privateKeyObj = createPrivateKey(privatePem);
    const canonicalPayload = Buffer.from(
      canonicalJson(unsignedCredential),
      'utf8',
    );
    const proofSignature = cryptoSign(
      null,
      canonicalPayload,
      privateKeyObj,
    ).toString('base64url');

    const credentialJsonLd: Record<string, unknown> = {
      ...unsignedCredential,
      proof: {
        type: 'DataIntegrityProof',
        cryptosuite: 'eddsa-jcs-2022',
        created: issuedAt.toISOString(),
        verificationMethod: `${issuerBase}/api/v1/credentials/jwks.json#${signingKey.keyId}`,
        proofPurpose: 'assertionMethod',
        proofValue: proofSignature,
      },
    };

    const saved = await this.repository.insertCertificate({
      id: certificateId,
      orgId,
      accountId,
      credentialType,
      subjectSlug,
      subjectTitle,
      recipientLabel,
      evidenceSnapshot,
      credentialJsonLd,
      proofSignature,
      keyId: signingKey.keyId,
      issuedAt,
      expiresAt: null,
    });

    await this.audit?.record({
      orgId,
      actorAccountId: accountId,
      action: 'credential.issued',
      resourceType: 'skill_certificate',
      resourceId: saved.id,
      outcome: 'succeeded',
      metadata: {
        credentialType,
        subjectSlug,
        keyId: signingKey.keyId,
        verifiedEvidenceCount: summary.totalVerifiedCount,
      },
    });

    return saved;
  }

  listMyCertificates(accountId: string): Promise<SkillCertificateRecord[]> {
    return this.repository.listCertificatesForAccount(accountId);
  }

  async getEligibility(
    accountId: string,
    filters?: {
      credentialType?: CredentialType;
      subjectSlug?: string;
    },
  ): Promise<{ items: CertificateEligibilityItem[] }> {
    const [evidenceRows, existingCertificates, catalogContext] =
      await Promise.all([
        this.repository.listServerVerifiedEvidence(accountId),
        this.repository.listCertificatesForAccount(accountId),
        this.repository.loadCatalogRubricContext?.() ??
          Promise.resolve(undefined),
      ]);

    const certByNaturalKey = new Map(
      existingCertificates.map((c) => [
        `${c.credentialType}:${c.subjectSlug}`,
        c,
      ]),
    );

    let targets: Array<{ credentialType: CredentialType; subjectSlug: string }>;
    if (filters?.subjectSlug) {
      const normalizedSlug = filters.subjectSlug.trim().toLowerCase();
      if (!CANONICAL_SUBJECT_SLUG_PATTERN.test(normalizedSlug)) {
        throw new BadRequestException(
          'subjectSlug must contain lowercase letters, digits, hyphens, or slash-separated segments.',
        );
      }
      const types: CredentialType[] = filters.credentialType
        ? [filters.credentialType]
        : ['DOMAIN_COMPETENCY'];
      targets = types.map((credentialType) => ({
        credentialType,
        subjectSlug: normalizedSlug,
      }));
    } else {
      const defaults = buildDefaultEligibilityTargets();
      targets = filters?.credentialType
        ? defaults.filter((t) => t.credentialType === filters.credentialType)
        : defaults;
    }

    const items = targets.map((target) => {
      const evaluation = evaluateCertificateRubric({
        credentialType: target.credentialType,
        subjectSlug: target.subjectSlug,
        evidenceRows,
        catalog: catalogContext,
      });
      const existing =
        certByNaturalKey.get(
          `${target.credentialType}:${target.subjectSlug}`,
        ) ?? null;
      return toEligibilityItem(evaluation, existing);
    });

    return { items };
  }

  async verifyCertificate(
    certificateId: string,
  ): Promise<CertificateVerificationResult> {
    const cert =
      await this.repository.findCertificateByIdForVerification(certificateId);
    if (!cert) {
      throw new NotFoundException('Skill certificate not found.');
    }

    const signingKey = await this.repository.findSigningKeyById(cert.keyId);
    let signatureValid = false;
    if (signingKey) {
      try {
        const unsignedCredential = { ...cert.credentialJsonLd };
        delete unsignedCredential['proof'];
        const canonicalPayload = Buffer.from(
          canonicalJson(unsignedCredential),
          'utf8',
        );
        const publicKeyObj = createPublicKey({
          key: signingKey.publicJwk,
          format: 'jwk',
        });
        signatureValid = cryptoVerify(
          null,
          canonicalPayload,
          publicKeyObj,
          Buffer.from(cert.proofSignature, 'base64url'),
        );
      } catch {
        signatureValid = false;
      }
    }

    const revoked = Boolean(cert.revokedAt);
    const expired = Boolean(
      cert.expiresAt && cert.expiresAt.getTime() <= Date.now(),
    );
    const status: CertificateVerificationResult['status'] = revoked
      ? 'REVOKED'
      : expired
        ? 'EXPIRED'
        : signatureValid
          ? 'VALID'
          : 'INVALID';
    const issuerObj = cert.credentialJsonLd['issuer'] as
      { id?: string } | undefined;
    const issuerDid =
      issuerObj?.id ??
      `${this.resolveIssuerBaseUrl()}/api/v1/credentials/jwks.json`;

    return {
      valid: status === 'VALID',
      revoked,
      status,
      certificateId: cert.id,
      credentialType: cert.credentialType,
      subjectSlug: cert.subjectSlug,
      title: cert.subjectTitle,
      subjectTitle: cert.subjectTitle,
      recipientLabel: cert.recipientLabel,
      issuerDid,
      issuedAt: cert.issuedAt.toISOString(),
      expiresAt: cert.expiresAt?.toISOString() ?? null,
      revokedAt: cert.revokedAt?.toISOString() ?? null,
      revocationReason: cert.revocationReason,
      keyId: cert.keyId,
      signatureValid,
      evidenceSummary: cert.evidenceSnapshot,
      credential: cert.credentialJsonLd,
      credentialJsonLd: cert.credentialJsonLd,
    };
  }

  async revokeCertificate(
    orgId: string,
    certificateId: string,
    actorAccountId: string,
    reason?: string,
  ): Promise<SkillCertificateRecord> {
    if (this.organizations) {
      await this.organizations.requireAdmin(orgId, actorAccountId);
    }
    const normalizedReason =
      reason?.trim() || 'Revoked by organization administrator';
    const revoked = await this.repository.revokeCertificateForOrg(
      orgId,
      certificateId,
      normalizedReason,
    );
    if (!revoked) {
      throw new NotFoundException(
        'Skill certificate not found for this organization.',
      );
    }
    await this.audit?.record({
      orgId,
      actorAccountId,
      action: 'credential.revoked',
      resourceType: 'skill_certificate',
      resourceId: revoked.id,
      outcome: 'succeeded',
      metadata: { reason: revoked.revocationReason },
    });
    return revoked;
  }

  private resolveIssuerBaseUrl(): string {
    const configured =
      this.config?.get('enterprise', { infer: true })?.publicApiBaseUrl ??
      process.env['PUBLIC_API_BASE_URL']?.trim() ??
      'https://stack-atlas.example';
    return configured.replace(/\/+$/, '');
  }
}
