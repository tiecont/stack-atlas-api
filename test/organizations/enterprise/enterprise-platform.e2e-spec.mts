import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../scripts/migrations/runner.mjs';
import { configureHttp } from '../../../src/app.config.js';
import { AppModule } from '../../../src/app.module.js';
import { DATABASE_POOL } from '../../../src/database/database.constants.js';
import { BillingService } from '../../../src/modules/billing/services/billing.service.js';
import { generateTotpCode } from '../../../src/modules/identity/account/helpers/totp.js';
import {
  KNOWN_LAB_DEFINITIONS,
  signLabVerificationProof,
} from '../../../src/modules/learning/helpers/checkpoint-bank.js';
import { buildSignedSamlResponseForTest } from '../../../src/modules/organizations/helpers/saml-xmldsig.js';
import { TenantContextService } from '../../../src/modules/organizations/services/tenant-context.service.js';
import { generateTestSelfSignedX509 } from '../saml/saml-test-cert.js';
import { requirePostgresTestDatabaseUrl } from '../../postgres-test-safety.js';

const databaseUrl = requirePostgresTestDatabaseUrl();
const allowedOrigin = 'https://learn.example';
const stripeWebhookSecret = 'whsec_test_enterprise_wave2_secret_32chars';

function responseCookies(headers: Record<string, unknown>): string[] {
  const value = headers['set-cookie'];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return typeof value === 'string' ? [value] : [];
}

function extractSessionCookie(headers: Record<string, unknown>): string {
  const cookie = responseCookies(headers).find((item) =>
    item.startsWith('stack_atlas_session='),
  );
  if (!cookie) {
    throw new Error('Response did not include a stack_atlas_session cookie.');
  }
  return cookie.split(';', 1)[0]!;
}

function makeHs256Jwt(
  payload: Record<string, unknown>,
  secret: string,
  header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' },
): string {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret)
    .update(`${h}.${p}`)
    .digest('base64url');
  return `${h}.${p}.${sig}`;
}

function signStripeWebhook(rawPayload: string, secret: string): string {
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret)
    .update(`${ts}.${rawPayload}`)
    .digest('hex');
  return `t=${ts},v1=${sig}`;
}

async function createAccountAndLogin(
  app: INestApplication,
  email: string,
  password = 'enterprise-strong-password-123!',
): Promise<{ accountId: string; email: string; cookie: string }> {
  const created = await request(app.getHttpServer())
    .post('/api/v1/account')
    .set('Origin', allowedOrigin)
    .send({ email, password })
    .expect(201);
  const login = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .set('Origin', allowedOrigin)
    .send({ email, password })
    .expect(200);
  return {
    accountId: created.body.id as string,
    email: created.body.email as string,
    cookie: extractSessionCookie(login.headers),
  };
}

describe('Enterprise platform end-to-end security & feature contracts', () => {
  let app: INestApplication;
  let pool: Pool;
  let contentFixtureRoot: string;
  const originalEnv = new Map<string, string | undefined>();
  const setEnv = (key: string, value: string) => {
    originalEnv.set(key, process.env[key]);
    process.env[key] = value;
  };

  beforeAll(async () => {
    contentFixtureRoot = mkdtempSync(
      path.join(tmpdir(), 'stack-atlas-e2e-checkpoints-'),
    );
    const timeoutDir = path.join(
      contentFixtureRoot,
      'content',
      'articles',
      'golang',
      'timeout',
    );
    mkdirSync(timeoutDir, { recursive: true });
    writeFileSync(
      path.join(timeoutDir, 'checkpoint.yaml'),
      `schema_version: 1
article_slug: articles/golang/timeout
title: "Timeout Checkpoint"
passing_score: 70
questions:
  - id: q1
    section_anchor: s4
    prompt: "How should layered timeouts be allocated across HTTP, downstream service, and PostgreSQL?"
    prompt_vi: "Trong backend có ngân sách 2 giây gọi downstream và PostgreSQL, layered timeout nên phân bổ ra sao?"
    options: ["3s everywhere", "Tighter inner budgets under parent deadline", "Ingress timeout only", "Independent 2s timeouts"]
    options_vi: ["3 giây mọi nơi", "Cấp ngân sách tầng con nhỏ hơn hạn tầng cha", "Chỉ đặt ở ingress", "Đặt 2 giây độc lập"]
    correct_index: 1
    explanation: "Child timeouts must be strictly smaller than parent deadlines."
  - id: q2
    section_anchor: s5
    prompt: "How do you avoid timer allocation churn in a 50k msg/s select loop?"
    prompt_vi: "Tránh cấp phát timer trong vòng lặp select 50k msg/s bằng cách nào?"
    options: ["Spawn goroutine", "Use sync.Mutex", "Raise GOMAXPROCS", "Reuse a single time.NewTimer with Stop/Reset"]
    options_vi: ["Tạo goroutine", "Dùng sync.Mutex", "Tăng GOMAXPROCS", "Tái sử dụng một time.NewTimer với Stop/Reset"]
    correct_index: 3
    explanation: "Reusing one time.NewTimer removes per-iteration allocation pressure."
  - id: q3
    section_anchor: s2
    prompt: "Why is http.DefaultClient hazardous in production services?"
    prompt_vi: "Vì sao http.DefaultClient nguy hiểm trên production?"
    options: ["Retries POST 10x", "Disables keep-alive", "Zero Timeout waits indefinitely", "Ignores request context"]
    options_vi: ["Retry POST 10 lần", "Tắt keep-alive", "Timeout bằng 0 chờ vô hạn", "Bỏ qua request context"]
    correct_index: 2
    explanation: "Always configure explicit http.Client timeouts and propagate context deadlines."
`,
      'utf8',
    );
    setEnv('CONTENT_GIT_ROOT', contentFixtureRoot);
    setEnv('NODE_ENV', 'test');
    setEnv('DATABASE_URL', databaseUrl);
    setEnv('CORS_ORIGINS', allowedOrigin);
    setEnv('RATE_LIMIT_ENABLED', 'false');
    setEnv('SSO_ENCRYPTION_KEY', 'test-enterprise-master-encryption-key-32+');
    setEnv('STRIPE_WEBHOOK_SECRET', stripeWebhookSecret);
    setEnv('KAFKA_BROKERS', '');
    setEnv('REDIS_URL', '');

    await migrate('up', databaseUrl);
    await migrate('data-up', databaseUrl);
    pool = new Pool({ connectionString: databaseUrl });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_POOL)
      .useValue(pool)
      .compile();

    // Production parity: disable default bodyParser so configureHttp registers
    // express.json with rawBody verification and application/scim+json support.
    app = moduleRef.createNestApplication({ bodyParser: false });
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (contentFixtureRoot) {
      rmSync(contentFixtureRoot, { recursive: true, force: true });
    }
  });

  it('enforces MFA replay/single-use recovery codes, GDPR erase confirmation, and DSAR export', async () => {
    const suffix = randomUUID().slice(0, 8);
    const email = `mfa-owner-${suffix}@acme-${suffix}.example`;
    const password = 'enterprise-strong-password-123!';
    const user = await createAccountAndLogin(app, email, password);

    // 1. Setup MFA (stored in pending column until verified)
    const setup = await request(app.getHttpServer())
      .post('/api/v1/account/mfa/setup')
      .set('Origin', allowedOrigin)
      .set('Cookie', user.cookie)
      .expect(200);
    expect(setup.body.secret).toMatch(/^[A-Z2-7]+$/);
    expect(setup.body.recoveryCodes).toHaveLength(8);

    const totpCode = generateTotpCode(setup.body.secret as string);
    const verifiedMfa = await request(app.getHttpServer())
      .post('/api/v1/account/mfa/verify')
      .set('Origin', allowedOrigin)
      .set('Cookie', user.cookie)
      .send({ code: totpCode })
      .expect(200);
    expect(verifiedMfa.body).toEqual({ enabled: true, mfaEnabled: true });

    // 2. Attempting to re-run setup while already enabled returns 409 Conflict
    await request(app.getHttpServer())
      .post('/api/v1/account/mfa/setup')
      .set('Origin', allowedOrigin)
      .set('Cookie', user.cookie)
      .expect(409);

    // 3. Replaying the exact same TOTP code on login is rejected (401)
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', allowedOrigin)
      .send({ email, password, mfaCode: totpCode })
      .expect(401);

    // 4. Recovery code works ONCE and replay is rejected (401)
    const recoveryCode = setup.body.recoveryCodes[0] as string;
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', allowedOrigin)
      .send({ email, password, mfaCode: recoveryCode })
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', allowedOrigin)
      .send({ email, password, mfaCode: recoveryCode })
      .expect(401);

    // 5. DSAR export succeeds
    const dsar = await request(app.getHttpServer())
      .get('/api/v1/account/dsar-export')
      .set('Cookie', user.cookie)
      .expect(200);
    expect(dsar.body.account.email).toBe(email);

    // 6. GDPR erase requires explicit confirmation phrase
    const disposable = await createAccountAndLogin(
      app,
      `erase-${suffix}@acme-${suffix}.example`,
    );
    await request(app.getHttpServer())
      .post('/api/v1/account/erase')
      .set('Origin', allowedOrigin)
      .set('Cookie', disposable.cookie)
      .send({ confirmation: 'wrong phrase' })
      .expect(400);

    const erased = await request(app.getHttpServer())
      .post('/api/v1/account/erase')
      .set('Origin', allowedOrigin)
      .set('Cookie', disposable.cookie)
      .send({ confirmation: 'ERASE MY ACCOUNT' })
      .expect(200);
    expect(erased.body).toEqual({ erased: true });

    await request(app.getHttpServer())
      .get('/api/v1/account/me')
      .set('Cookie', disposable.cookie)
      .expect(401);
  });

  it('exercises Organizations RBAC, SSRF block, scoped API keys, OIDC SSO crypto callback, SCIM 2.0, Billing Stripe HMAC replay, Learning, Open Badges 3.0 Ed25519, and AI Copilot governance', async () => {
    const suffix = randomUUID().slice(0, 8);
    const domainA = `acme-${suffix}.example`;
    const domainB = `beta-${suffix}.example`;

    const ownerA = await createAccountAndLogin(app, `owner@${domainA}`);
    const adminUser = await createAccountAndLogin(app, `admin@${domainA}`);
    const ownerB = await createAccountAndLogin(app, `owner@${domainB}`);

    // 1. Create Org A and Org B
    const orgARes = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        slug: `acme-${suffix}`,
        name: `Acme ${suffix}`,
        primaryDomain: domainA,
      })
      .expect(201);
    const orgAId = orgARes.body.id as string;

    const orgBRes = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerB.cookie)
      .send({
        slug: `beta-${suffix}`,
        name: `Beta ${suffix}`,
        primaryDomain: domainB,
      })
      .expect(201);
    const orgBId = orgBRes.body.id as string;

    // 2. SSRF protection on byoLlmEndpoint
    await request(app.getHttpServer())
      .patch(`/api/v1/organizations/${orgAId}/governance`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ byoLlmEndpoint: 'https://169.254.169.254/latest/meta-data' })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/api/v1/organizations/${orgAId}/governance`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        aiEnabled: true,
        zeroDataRetention: true,
        byoLlmEndpoint: 'https://llm.acme.example/v1',
      })
      .expect(200);

    // 3. RBAC: Add adminUser as ORG_ADMIN -> cannot remove ORG_OWNER; last owner cannot remove self
    await request(app.getHttpServer())
      .post(`/api/v1/organizations/${orgAId}/members`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ email: adminUser.email, role: 'ORG_ADMIN' })
      .expect(201);

    await request(app.getHttpServer())
      .delete(`/api/v1/organizations/${orgAId}/members/${ownerA.accountId}`)
      .set('Origin', allowedOrigin)
      .set('Cookie', adminUser.cookie)
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/organizations/${orgAId}/members/${ownerA.accountId}`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .expect(409);

    // 4. Scoped sa_live_ API Key works on analytics & audit (OCSF), blocked cross-org, blocked after revoke
    const keyRes = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${orgAId}/api-keys`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ name: 'SIEM Key', scopes: ['analytics:read', 'audit:read'] })
      .expect(201);
    const rawApiKey = keyRes.body.rawKey as string;
    const apiKeyId = keyRes.body.id as string;
    expect(rawApiKey.startsWith('sa_live_')).toBe(true);

    const analyticsByKey = await request(app.getHttpServer())
      .get(`/api/v1/organizations/${orgAId}/analytics/overview`)
      .set('Authorization', `Bearer ${rawApiKey}`)
      .expect(200);
    expect(analyticsByKey.body.organizationId).toBe(orgAId);
    expect(typeof analyticsByKey.body.dueReviewsCount).toBe('number');

    const auditByKey = await request(app.getHttpServer())
      .get(`/api/v1/organizations/${orgAId}/audit-events?format=ocsf`)
      .set('Authorization', `Bearer ${rawApiKey}`)
      .expect(200);
    expect(auditByKey.body.chainVerified).toBe(true);
    expect(auditByKey.body.items.length).toBeGreaterThan(0);

    await request(app.getHttpServer())
      .get(`/api/v1/organizations/${orgBId}/audit-events`)
      .set('Authorization', `Bearer ${rawApiKey}`)
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/organizations/${orgAId}/api-keys/${apiKeyId}`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .expect(204);

    await request(app.getHttpServer())
      .get(`/api/v1/organizations/${orgAId}/audit-events`)
      .set('Authorization', `Bearer ${rawApiKey}`)
      .expect(401);

    // 5. OIDC SSO cryptographic callback + single-use state + owner role preservation
    const oidcSecret = 'oidc-e2e-hs256-client-secret-32chars!';
    const issuerUrl = `https://idp.${domainA}`;
    await request(app.getHttpServer())
      .put(`/api/v1/organizations/${orgAId}/sso`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        protocol: 'OIDC',
        domain: domainA,
        domains: [domainA],
        issuerUrl,
        clientId: 'stack-atlas-e2e',
        clientSecret: oidcSecret,
        enabled: true,
        enforced: false,
      })
      .expect(200);

    const discover = await request(app.getHttpServer())
      .post('/api/v1/auth/sso/discover')
      .send({ email: ownerA.email })
      .expect(200);
    expect(discover.body.ssoEnabled).toBe(true);
    expect(discover.body.authorizeUrl).toContain('mode=redirect');

    const redirectRes = await request(app.getHttpServer())
      .get(`/api/v1/auth/sso/${orgAId}/authorize?mode=redirect`)
      .expect(302);
    expect(redirectRes.headers['location']).toContain(
      'code_challenge_method=S256',
    );

    const authz = await request(app.getHttpServer())
      .get(`/api/v1/auth/sso/${orgAId}/authorize`)
      .expect(200);

    // Forged raw email rejected (400 validation / missing token)
    await request(app.getHttpServer())
      .post(`/api/v1/auth/sso/${orgAId}/callback`)
      .send({ state: authz.body.state, email: ownerA.email })
      .expect(400);

    // Cryptographically signed HS256 id_token succeeds & preserves ORG_OWNER
    const validIdToken = makeHs256Jwt(
      {
        iss: issuerUrl,
        aud: 'stack-atlas-e2e',
        sub: 'oidc-sub-owner-a',
        email: ownerA.email,
        email_verified: true,
        nonce: authz.body.nonce,
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      oidcSecret,
    );
    const ssoLogin = await request(app.getHttpServer())
      .post(`/api/v1/auth/sso/${orgAId}/callback`)
      .send({ state: authz.body.state, idToken: validIdToken })
      .expect(200);
    expect(ssoLogin.body.account.email).toBe(ownerA.email);
    expect(extractSessionCookie(ssoLogin.headers)).toContain(
      'stack_atlas_session=',
    );

    // State replay rejected (401)
    await request(app.getHttpServer())
      .post(`/api/v1/auth/sso/${orgAId}/callback`)
      .send({ state: authz.body.state, idToken: validIdToken })
      .expect(401);

    // Confirm ownerA is STILL ORG_OWNER (not demoted to MEMBER!)
    const membersAfterSso = await request(app.getHttpServer())
      .get(`/api/v1/organizations/${orgAId}/members`)
      .set('Cookie', ownerA.cookie)
      .expect(200);
    const ownerEntry = (
      membersAfterSso.body.items as Array<{ userId: string; role: string }>
    ).find((m) => m.userId === ownerA.accountId);
    expect(ownerEntry?.role).toBe('ORG_OWNER');

    // 6. SCIM 2.0 application/scim+json + verified domain check + deactivation
    const scimTokenRes = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${orgAId}/scim-tokens`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ name: 'Okta E2E' })
      .expect(201);
    const scimBearer = scimTokenRes.body.bearerToken as string;

    // Cross-domain provisioning blocked (403)
    await request(app.getHttpServer())
      .post('/api/v1/scim/v2/Users')
      .set('Authorization', `Bearer ${scimBearer}`)
      .set('Content-Type', 'application/scim+json')
      .send(JSON.stringify({ userName: `outsider@${domainB}` }))
      .expect(403);

    // Verified domain provisioning succeeds with application/scim+json
    const scimUser = await request(app.getHttpServer())
      .post('/api/v1/scim/v2/Users')
      .set('Authorization', `Bearer ${scimBearer}`)
      .set('Content-Type', 'application/scim+json')
      .send(JSON.stringify({ userName: `carol@${domainA}`, active: true }))
      .expect(201);
    const carolId = scimUser.body.id as string;
    expect(scimUser.body.schemas).toContain(
      'urn:ietf:params:scim:schemas:core:2.0:User',
    );

    const scimFetched = await request(app.getHttpServer())
      .get(`/api/v1/scim/v2/Users/${carolId}`)
      .set('Authorization', `Bearer ${scimBearer}`)
      .expect(200);
    expect(scimFetched.body.userName).toBe(`carol@${domainA}`);

    const scimDeactivated = await request(app.getHttpServer())
      .patch(`/api/v1/scim/v2/Users/${carolId}`)
      .set('Authorization', `Bearer ${scimBearer}`)
      .set('Content-Type', 'application/scim+json')
      .send(
        JSON.stringify({
          Operations: [{ op: 'replace', path: 'active', value: false }],
        }),
      )
      .expect(200);
    expect(scimDeactivated.body.active).toBe(false);
    expect(scimDeactivated.body.schemas).toContain(
      'urn:ietf:params:scim:schemas:core:2.0:User',
    );

    // 7. Billing self-upgrade blocked (403) + Stripe rawBody HMAC & replay dedupe
    await request(app.getHttpServer())
      .put(`/api/v1/organizations/${orgAId}/billing`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ planTier: 'ENTERPRISE', monthlyComputeCredits: 999_999 })
      .expect(403);

    const stripeEventId = `evt_e2e_${suffix}`;
    const stripeBody = JSON.stringify({
      id: stripeEventId,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: `sub_e2e_${suffix}`,
          status: 'active',
          customer: `cus_e2e_${suffix}`,
          metadata: { orgId: orgAId, planTier: 'TEAM' },
        },
      },
    });
    await request(app.getHttpServer())
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=deadbeef')
      .send(stripeBody)
      .expect(401);

    const firstWebhook = await request(app.getHttpServer())
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set(
        'stripe-signature',
        signStripeWebhook(stripeBody, stripeWebhookSecret),
      )
      .send(stripeBody)
      .expect(200);
    expect(firstWebhook.body).toEqual({
      received: true,
      eventType: 'customer.subscription.updated',
    });

    const billingAfterWebhook = await request(app.getHttpServer())
      .get(`/api/v1/organizations/${orgAId}/billing`)
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(billingAfterWebhook.body.plan).toBe('TEAM');
    expect(billingAfterWebhook.body.status).toBe('ACTIVE');

    const replayWebhook = await request(app.getHttpServer())
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set(
        'stripe-signature',
        signStripeWebhook(stripeBody, stripeWebhookSecret),
      )
      .send(stripeBody)
      .expect(200);
    expect(replayWebhook.body).toEqual({
      received: true,
      eventType: 'customer.subscription.updated',
      duplicate: true,
    });

    // 8. Learning evidence server-only guard (including APPLIED!) + lab verify + slashed checkpoint + 3-tier Open Badges 3.0 Ed25519
    for (const forbiddenTier of ['PRACTICED', 'APPLIED', 'VERIFIED_LATER']) {
      await request(app.getHttpServer())
        .post('/api/v1/learning/evidence')
        .set('Origin', allowedOrigin)
        .set('Cookie', ownerA.cookie)
        .send({
          topicKey: 'articles/golang/timeout',
          tier: forbiddenTier,
        })
        .expect(403);
    }

    await request(app.getHttpServer())
      .post('/api/v1/learning/evidence')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        topicKey: 'articles/golang/timeout',
        tier: 'READ',
      })
      .expect(201);

    // Server-verified lab completion endpoint awards APPLIED only with valid HMAC proof
    const labId = 'go-pprof-goroutine-leak';
    const labChecks = [...KNOWN_LAB_DEFINITIONS[labId]!.requiredChecks];
    await request(app.getHttpServer())
      .post(`/api/v1/learning/labs/${labId}/verify`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        passedChecks: labChecks,
        proofSignature: '0'.repeat(64),
      })
      .expect(403);

    const labVerified = await request(app.getHttpServer())
      .post(`/api/v1/learning/labs/${labId}/verify`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        passedChecks: labChecks,
        proofSignature: signLabVerificationProof(
          ownerA.accountId,
          labId,
          labChecks,
        ),
        outputSummary: 'All pprof goroutine leak assertions passed',
      })
      .expect(200);
    expect(labVerified.body.verified).toBe(true);
    expect(labVerified.body.evidence.tier).toBe('APPLIED');

    // Ineligible before passing a server-verified checkpoint/exercise
    await request(app.getHttpServer())
      .post('/api/v1/learning/certificates/claim')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ subjectSlug: 'golang', organizationId: orgAId })
      .expect(409);

    // Fetch & pass checkpoint using slashed query/body routes (real authored bilingual checkpoint.yaml)
    const checkpoint = await request(app.getHttpServer())
      .get(
        '/api/v1/learning/checkpoints?slug=articles/golang/timeout&locale=vi',
      )
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(checkpoint.body.questions.length).toBe(3);
    expect(checkpoint.body.questions[0].prompt).toMatch(
      /PostgreSQL|ngân sách/i,
    );

    const attempt = await request(app.getHttpServer())
      .post('/api/v1/learning/checkpoints/attempt')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        slug: 'articles/golang/timeout',
        locale: 'vi',
        answers: [
          { questionId: 'q1', selectedIndex: 1 },
          { questionId: 'q2', selectedIndex: 3 },
          { questionId: 'q3', selectedIndex: 2 },
        ],
      })
      .expect(200);
    expect(attempt.body.passed).toBe(true);
    expect(attempt.body.evidenceRecorded).toBe('CHECKPOINT_PASSED');

    // 1-checkpoint shortcut is BLOCKED by 3-tier rubric (409 certificate_ineligible)
    const shortcutBlocked = await request(app.getHttpServer())
      .post('/api/v1/learning/certificates/claim')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ subjectSlug: 'golang', organizationId: orgAId })
      .expect(409);
    expect(shortcutBlocked.body.code).toBe('certificate_ineligible');

    // Seed remaining verified rubric evidence (4 more golang checkpoints, 4 go-* exercises, 3 VERIFIED_LATER reviews)
    const rubricEvidenceRows: Array<[string, string, string]> = [
      [
        'articles/golang/concurrency-patterns',
        'CHECKPOINT_PASSED',
        'checkpoint',
      ],
      ['articles/golang/memory-model', 'CHECKPOINT_PASSED', 'checkpoint'],
      ['articles/golang/scheduler', 'CHECKPOINT_PASSED', 'checkpoint'],
      ['articles/golang/gc-internals', 'CHECKPOINT_PASSED', 'checkpoint'],
      ['exercise:go-basics-sum', 'PRACTICED', 'submission'],
      ['exercise:go-basics-word-count', 'PRACTICED', 'submission'],
      ['exercise:go-http-retry-client', 'PRACTICED', 'submission'],
      ['exercise:go-worker-pool', 'PRACTICED', 'submission'],
      ['articles/golang/timeout', 'VERIFIED_LATER', 'fsrs_review'],
      ['articles/golang/scheduler', 'VERIFIED_LATER', 'fsrs_review'],
      ['articles/golang/memory-model', 'VERIFIED_LATER', 'fsrs_review'],
    ];
    for (const [topicKey, tier, sourceType] of rubricEvidenceRows) {
      await pool.query(
        `INSERT INTO stack_atlas.learning_evidence (
           id, account_id, topic_key, tier, source_type, source_id, score, metadata_json
         )
         VALUES ($1, $2, $3, $4, $5, $3, 1.0, '{}'::jsonb)`,
        [randomUUID(), ownerA.accountId, topicKey, tier, sourceType],
      );
    }

    // Verify GET /api/v1/credentials/eligibility reports DOMAIN_COMPETENCY + PATH_MASTERY unlocked
    const eligibilityRes = await request(app.getHttpServer())
      .get('/api/v1/credentials/eligibility')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    const goDomainElig = (
      eligibilityRes.body.items as Array<{
        credentialType: string;
        subjectSlug: string;
        eligible: boolean;
      }>
    ).find(
      (item) =>
        item.credentialType === 'DOMAIN_COMPETENCY' &&
        item.subjectSlug === 'golang',
    );
    const goPathElig = (
      eligibilityRes.body.items as Array<{
        credentialType: string;
        subjectSlug: string;
        eligible: boolean;
      }>
    ).find(
      (item) =>
        item.credentialType === 'PATH_MASTERY' &&
        item.subjectSlug === 'golang-backend',
    );
    expect(goDomainElig?.eligible).toBe(true);
    expect(goPathElig?.eligible).toBe(true);

    // Wildcard subjectSlug ('_' SQL LIKE metacharacter) rejected with 400
    await request(app.getHttpServer())
      .post('/api/v1/learning/certificates/claim')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        subjectSlug: 'g_____',
        organizationId: orgAId,
      })
      .expect(400);

    // Claim PATH_MASTERY for golang-backend (previously permanently blocked by broken SQL LIKE)
    const pathClaimed = await request(app.getHttpServer())
      .post('/api/v1/learning/certificates/claim')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        credentialType: 'PATH_MASTERY',
        subjectSlug: 'golang-backend',
        organizationId: orgAId,
      })
      .expect(201);
    expect(pathClaimed.body.credentialType).toBe('PATH_MASTERY');
    expect(pathClaimed.body.subjectTitle).toBe(
      'Go Backend Systems Engineer Path',
    );

    // Claim, fetch JWKS, verify publicly, and revoke Open Badges 3.0 Ed25519 certificate
    // Forged caller subjectTitle is ignored in favor of server-authoritative title
    const claimed = await request(app.getHttpServer())
      .post('/api/v1/learning/certificates/claim')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        subjectSlug: 'golang',
        subjectTitle: 'Certified Principal Forged Architect — Honors',
        recipientLabel: 'Alice Systems',
        organizationId: orgAId,
      })
      .expect(201);
    const certId = claimed.body.id as string;
    expect(claimed.body.subjectTitle).toBe('Go Systems Engineering');
    expect(JSON.stringify(claimed.body.credentialJsonLd)).not.toContain(
      'Forged',
    );

    const jwks = await request(app.getHttpServer())
      .get('/api/v1/credentials/jwks.json')
      .expect(200);
    expect(jwks.body.keys.length).toBeGreaterThanOrEqual(1);
    expect(jwks.body.keys[0].crv).toBe('Ed25519');
    expect(jwks.body.keys[0].d).toBeUndefined();

    const verified = await request(app.getHttpServer())
      .get(`/api/v1/credentials/${certId}/verify`)
      .expect(200);
    expect(verified.body.valid).toBe(true);
    expect(verified.body.status).toBe('VALID');
    expect(verified.body.signatureValid).toBe(true);
    expect(verified.body.subjectTitle).toBe('Go Systems Engineering');
    expect(JSON.stringify(verified.body)).not.toContain(ownerA.email);
    expect(JSON.stringify(verified.body)).not.toContain('Forged');

    await request(app.getHttpServer())
      .post(`/api/v1/organizations/${orgAId}/credentials/${certId}/revoke`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ reason: 'E2E revocation verification' })
      .expect(200);

    const revokedVerify = await request(app.getHttpServer())
      .get(`/api/v1/credentials/${certId}/verify`)
      .expect(200);
    expect(revokedVerify.body.valid).toBe(false);
    expect(revokedVerify.body.status).toBe('REVOKED');

    // Re-claiming a revoked certificate returns 409 certificate_revoked (never 500)
    const reclaimRevoked = await request(app.getHttpServer())
      .post('/api/v1/learning/certificates/claim')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        subjectSlug: 'golang',
        organizationId: orgAId,
      })
      .expect(409);
    expect(reclaimRevoked.body.code).toBe('certificate_revoked');

    // 9. Governed AI Copilot + Exercise catalog & forbidden SQL filename check
    const exercises = await request(app.getHttpServer())
      .get('/api/v1/exercises')
      .expect(200);
    expect(exercises.body.items.length).toBe(52);
    expect(exercises.body.items[0].hiddenTestFiles).toBeUndefined();

    await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        exerciseId: 'sql-cohort-retention',
        exerciseVersion: 'v1',
        runtime: 'sql',
        sourceFiles: [
          { path: 'schema.sql', content: 'DROP TABLE users;' },
          { path: 'query.sql', content: 'SELECT 1;' },
        ],
      })
      .expect(400);

    // 9b. Cold-org FREE 500-credit metering: 1 credit total for <5s run, 0 on idempotent replay, 402 at cap
    const coldSubmissionPayload = {
      exerciseId: 'go-basics-sum',
      exerciseVersion: '1.0.0',
      runtime: 'go',
      sourceFiles: [
        {
          path: 'solution.go',
          content: 'package practice\nfunc Sum(v []int) int { return 0 }',
        },
      ],
    };
    const coldIdemKey = `idem-cold-${suffix}`;
    const firstColdSub = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerB.cookie)
      .set('Idempotency-Key', coldIdemKey)
      .send(coldSubmissionPayload)
      .expect(201);

    // Idempotent replay burns 0 additional credits
    const replayColdSub = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerB.cookie)
      .set('Idempotency-Key', coldIdemKey)
      .send(coldSubmissionPayload)
      .expect(200);
    expect(replayColdSub.body.id).toBe(firstColdSub.body.id);

    // Post-execution completion of a <5s run reconciles against reservation -> still 1 credit total
    const billingService = app.get(BillingService);
    await billingService.recordExecutionComputeUsage({
      accountId: ownerB.accountId,
      submissionId: firstColdSub.body.id as string,
      durationMs: 420,
      runtime: 'go',
    });

    const coldBilling = await request(app.getHttpServer())
      .get(`/api/v1/organizations/${orgBId}/billing`)
      .set('Cookie', ownerB.cookie)
      .expect(200);
    expect(coldBilling.body.plan).toBe('FREE');
    expect(coldBilling.body.computeCreditsTotal).toBe(500);
    expect(coldBilling.body.computeCreditsUsed).toBe(1);
    expect(coldBilling.body.computeCreditsRemaining).toBe(499);

    // Exhaust remaining 499 FREE credits -> next submission blocked with 402 compute_credits_exhausted
    const tenantContext = app.get(TenantContextService);
    await tenantContext.runInOrgContext(orgBId, (client) =>
      client.query(
        `INSERT INTO stack_atlas.compute_credit_ledger (
           id, org_id, account_id, delta_credits, reason
         )
         VALUES ($1, $2, $3, -499, 'quota_cap_test')`,
        [randomUUID(), orgBId, ownerB.accountId],
      ),
    );
    const overCapRes = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerB.cookie)
      .send(coldSubmissionPayload)
      .expect(402);
    expect(overCapRes.body.code).toBe('compute_credits_exhausted');

    // Verify single-TX rollback on 402 left 0 dangling submission rows and 0 leaked credits
    const ownerBSubsAfter402 = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM stack_atlas.submissions WHERE account_id = $1`,
      [ownerB.accountId],
    );
    expect(ownerBSubsAfter402.rows[0]?.count).toBe(1);

    // 9c. Scratchpad playground run works even when graded credits are exhausted and accepts optional exerciseVersion (P0-3)
    const playgroundRes = await request(app.getHttpServer())
      .post('/api/v1/playground/run')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerB.cookie)
      .send({
        runtime: 'sql',
        exerciseId: 'sql-cohort-retention',
        exerciseVersion: 'v1',
        sourceFiles: [{ path: 'query.sql', content: 'SELECT 1;' }],
        stdin: 'scratch-stdin',
      })
      .expect(201);
    expect(playgroundRes.body.executionMode).toBe('scratchpad');
    expect(playgroundRes.body.exerciseId).toBe('sql-cohort-retention');

    // 9d. All 5/5 API key scopes wired (content:read, exercises:read, submissions:write)
    const scopedAllKeyRes = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${orgAId}/api-keys`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        name: 'Developer Automation Key',
        scopes: ['content:read', 'exercises:read', 'submissions:write'],
      })
      .expect(201);
    const devApiKey = scopedAllKeyRes.body.rawKey as string;

    const auditOnlyKeyRes = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${orgAId}/api-keys`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ name: 'Audit Only Key', scopes: ['audit:read'] })
      .expect(201);
    const auditOnlyKey = auditOnlyKeyRes.body.rawKey as string;

    await request(app.getHttpServer())
      .get('/api/v1/exercises')
      .set('Authorization', `Bearer ${devApiKey}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/exercises')
      .set('Authorization', `Bearer ${auditOnlyKey}`)
      .expect(403);

    await request(app.getHttpServer())
      .get('/api/v1/content/search?q=go')
      .set('Authorization', `Bearer ${devApiKey}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/content/search?q=go')
      .set('Authorization', `Bearer ${auditOnlyKey}`)
      .expect(403);

    await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Authorization', `Bearer ${devApiKey}`)
      .send(coldSubmissionPayload)
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Authorization', `Bearer ${auditOnlyKey}`)
      .send(coldSubmissionPayload)
      .expect(403);

    // 9e. SAML 2.0 SP Metadata XML + XMLDSig HTTP-POST ACS + saml_consumed_assertions replay block
    const samlCert = generateTestSelfSignedX509(`idp.${domainB}`);
    const samlIssuer = `https://idp.${domainB}/saml/metadata`;
    const samlSpEntityId = `https://stack-atlas.local/api/v1/auth/sso/${orgBId}/saml/metadata`;
    const samlAcsUrl = `https://stack-atlas.local/api/v1/auth/sso/${orgBId}/saml/acs`;

    await request(app.getHttpServer())
      .put(`/api/v1/organizations/${orgBId}/sso`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerB.cookie)
      .send({
        protocol: 'SAML',
        domain: domainB,
        domains: [domainB],
        issuerUrl: samlIssuer,
        idpEntityId: samlIssuer,
        idpSsoUrl: `https://idp.${domainB}/saml/sso`,
        idpX509CertPem: samlCert.certificatePem,
        spEntityId: samlSpEntityId,
        enabled: true,
        enforced: false,
      })
      .expect(200);

    const metadataRes = await request(app.getHttpServer())
      .get(`/api/v1/auth/sso/${orgBId}/saml/metadata`)
      .expect(200);
    expect(metadataRes.text).toContain('WantAssertionsSigned="true"');
    expect(metadataRes.text).toContain(samlAcsUrl);

    const signedSamlB64 = buildSignedSamlResponseForTest({
      assertionId: `_e2e_saml_${suffix}`,
      issuer: samlIssuer,
      audience: samlSpEntityId,
      recipient: samlAcsUrl,
      email: ownerB.email,
      privateKeyPem: samlCert.privateKeyPem,
    });

    const samlLogin = await request(app.getHttpServer())
      .post(`/api/v1/auth/sso/${orgBId}/saml/acs`)
      .type('form')
      .send({ SAMLResponse: signedSamlB64 })
      .expect(200);
    expect(samlLogin.body.account.email).toBe(ownerB.email);
    expect(extractSessionCookie(samlLogin.headers)).toContain(
      'stack_atlas_session=',
    );

    // Replaying the same SAML Assertion ID is blocked (401)
    await request(app.getHttpServer())
      .post(`/api/v1/auth/sso/${orgBId}/saml/acs`)
      .type('form')
      .send({ SAMLResponse: signedSamlB64 })
      .expect(401);

    const hintRes = await request(app.getHttpServer())
      .post('/api/v1/ai/hint')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        exerciseId: 'go-basics-sum',
        tier: 1,
        organizationId: orgAId,
        sourceFiles: [
          {
            path: 'solution.go',
            content:
              '// contact owner@secret.example sk-proj-abcdefghijklmnopqrstuvwxyz123456\npackage practice\nfunc Sum(v []int) int { return 0 }',
          },
        ],
      })
      .expect(200);
    expect(hintRes.body.zeroDataRetention).toBe(true);
    expect(hintRes.body.piiRedactedCount).toBeGreaterThanOrEqual(2);

    // Disable AI in Org A -> 403 ai_copilot_disabled
    await request(app.getHttpServer())
      .patch(`/api/v1/organizations/${orgAId}/governance`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ aiEnabled: false })
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/ai/hint')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        exerciseId: 'go-basics-sum',
        tier: 1,
        organizationId: orgAId,
        sourceFiles: [{ path: 'solution.go', content: 'package practice' }],
      })
      .expect(403);

    // 10. Wave C1 E2E: Triple-mode Lab Challenge, Settings, Org Invitations, Learner Workspace, Notifications & CQRS Projections
    const labChallengeRes = await request(app.getHttpServer())
      .get('/api/v1/learning/labs/go-pprof-goroutine-leak/challenge')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(labChallengeRes.body.challengeToken).toBeTruthy();

    const offlineLabVerify = await request(app.getHttpServer())
      .post('/api/v1/learning/labs/go-pprof-goroutine-leak/verify')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        proofLine:
          'ATLAS_LAB_VERIFIED:go-pprof-goroutine-leak:07768726af285af1',
      })
      .expect(200);
    expect(offlineLabVerify.body.verified).toBe(true);

    // Account profile & preferences + session metadata + security events
    const profilePatched = await request(app.getHttpServer())
      .patch('/api/v1/account/profile')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        displayName: 'Alice Staff Engineer',
        targetRole: 'Staff Backend Engineer',
        onboardingCompleted: true,
      })
      .expect(200);
    expect(profilePatched.body.displayName).toBe('Alice Staff Engineer');
    expect(profilePatched.body.onboardingCompletedAt).toBeTruthy();

    const prefsPatched = await request(app.getHttpServer())
      .patch('/api/v1/account/preferences')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ theme: 'dark', locale: 'vi', weeklyGoalDays: 6 })
      .expect(200);
    expect(prefsPatched.body.theme).toBe('dark');
    expect(prefsPatched.body.locale).toBe('vi');

    const sessionsRes = await request(app.getHttpServer())
      .get('/api/v1/account/sessions')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(sessionsRes.body.items.length).toBeGreaterThanOrEqual(1);
    expect(
      (sessionsRes.body.items as Array<{ isCurrent: boolean }>).some(
        (s) => s.isCurrent,
      ),
    ).toBe(true);

    const secEventsRes = await request(app.getHttpServer())
      .get('/api/v1/account/security-events')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(secEventsRes.body.items.length).toBeGreaterThanOrEqual(1);

    // Org invitation workflow: Org A invites ownerB -> ownerB sees and accepts invitation
    const inviteRes = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${orgAId}/invitations`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({ email: ownerB.email, role: 'MEMBER' })
      .expect(201);
    const inviteId = inviteRes.body.id as string;

    const ownerBInvites = await request(app.getHttpServer())
      .get('/api/v1/account/invitations')
      .set('Cookie', ownerB.cookie)
      .expect(200);
    expect(
      (ownerBInvites.body.items as Array<{ id: string }>).some(
        (i) => i.id === inviteId,
      ),
    ).toBe(true);

    const acceptRes = await request(app.getHttpServer())
      .post(`/api/v1/account/invitations/${inviteId}/accept`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerB.cookie)
      .expect(200);
    expect(acceptRes.body.accepted).toBe(true);

    // Learner Workspace: bookmarks, study notes with 409 optimistic version check, dashboard, heatmap
    const bookmark = await request(app.getHttpServer())
      .put('/api/v1/learner/bookmarks')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        targetType: 'ARTICLE',
        targetSlug: 'articles/golang/timeout',
        titleSnapshot: 'Go Context Timeout',
        folderTag: 'backend',
      })
      .expect(200);
    expect(bookmark.body.targetSlug).toBe('articles/golang/timeout');

    const noteV1 = await request(app.getHttpServer())
      .put('/api/v1/learner/notes')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        targetType: 'ARTICLE',
        targetSlug: 'articles/golang/timeout',
        markdownBody: 'Always pass context deadlines down to DB queries.',
        pinned: true,
      })
      .expect(200);
    expect(noteV1.body.version).toBe(1);

    const noteV2 = await request(app.getHttpServer())
      .put('/api/v1/learner/notes')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        targetType: 'ARTICLE',
        targetSlug: 'articles/golang/timeout',
        markdownBody: 'Updated note v2.',
        expectedVersion: 1,
      })
      .expect(200);
    expect(noteV2.body.version).toBe(2);

    // Stale expectedVersion=1 returns 409 note_version_conflict
    const noteConflict = await request(app.getHttpServer())
      .put('/api/v1/learner/notes')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        targetType: 'ARTICLE',
        targetSlug: 'articles/golang/timeout',
        markdownBody: 'Conflicting stale edit',
        expectedVersion: 1,
      })
      .expect(409);
    expect(noteConflict.body.code).toBe('note_version_conflict');

    const dashboardRes = await request(app.getHttpServer())
      .get('/api/v1/learner/dashboard')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(dashboardRes.body.bookmarksCount).toBeGreaterThanOrEqual(1);
    expect(dashboardRes.body.notesCount).toBeGreaterThanOrEqual(1);

    const heatmapRes = await request(app.getHttpServer())
      .get('/api/v1/learner/activity-heatmap')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(Array.isArray(heatmapRes.body.days)).toBe(true);

    const notificationsRes = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Cookie', ownerB.cookie)
      .expect(200);
    expect(typeof notificationsRes.body.unreadCount).toBe('number');

    // 11. Wave D1 E2E: 6-Section Platform Admin Ops API + Last-Admin 409 Guard
    await pool.query(
      `INSERT INTO stack_atlas.user_platform_roles (user_id, role_key)
       VALUES ($1, 'platform-admin')
       ON CONFLICT (user_id, role_key) DO NOTHING`,
      [ownerA.accountId],
    );

    const adminUsers = await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(adminUsers.body.total).toBeGreaterThanOrEqual(2);

    // Non-admin receives 403
    await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .set('Cookie', ownerB.cookie)
      .expect(403);

    // Grant & revoke content-editor on ownerB
    await request(app.getHttpServer())
      .put(`/api/v1/admin/users/${ownerB.accountId}/roles/content-editor`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .expect(200);
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/users/${ownerB.accountId}/roles/content-editor`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .expect(200);

    // Last active platform-admin protection: cannot suspend or revoke sole admin
    const activeAdminsRes = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM stack_atlas.user_platform_roles r
       JOIN stack_atlas.users u ON u.id = r.user_id
       WHERE r.role_key = 'platform-admin' AND u.status = 'ACTIVE'`,
    );
    if ((activeAdminsRes.rows[0]?.count ?? 0) === 1) {
      const lastAdminBlock = await request(app.getHttpServer())
        .delete(`/api/v1/admin/users/${ownerA.accountId}/roles/platform-admin`)
        .set('Origin', allowedOrigin)
        .set('Cookie', ownerA.cookie)
        .expect(409);
      expect(lastAdminBlock.body.code).toBe('last_platform_admin_protected');
    }

    // Admin exercises + paths + checkpoints + org plan override + execution queue/dlq
    const adminExercises = await request(app.getHttpServer())
      .get('/api/v1/admin/exercises')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(adminExercises.body.items.length).toBe(52);

    const createdPath = await request(app.getHttpServer())
      .post('/api/v1/admin/paths')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        id: `e2e-path-${suffix}`,
        title: 'E2E Custom SRE Path',
        domains: ['kubernetes', 'observability'],
      })
      .expect(201);
    expect(createdPath.body.id).toBe(`e2e-path-${suffix}`);

    const createdCp = await request(app.getHttpServer())
      .post('/api/v1/admin/checkpoints')
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        articleSlug: `articles/golang/e2e-cp-${suffix}`,
        title: 'E2E Authored Checkpoint',
        status: 'PUBLISHED',
        questions: [
          {
            id: 'q1',
            prompt: 'Which primitive cancels goroutine trees?',
            options: ['context.Context', 'sync.Once'],
            correctIndex: 0,
          },
        ],
      })
      .expect(201);
    expect(createdCp.body.source).toBe('cms');

    const orgPlanUpdated = await request(app.getHttpServer())
      .patch(`/api/v1/admin/organizations/${orgBId}/plan`)
      .set('Origin', allowedOrigin)
      .set('Cookie', ownerA.cookie)
      .send({
        planTier: 'TEAM',
        seatLimit: 50,
        monthlyComputeCredits: 25000,
        grantCredits: 1000,
      })
      .expect(200);
    expect(orgPlanUpdated.body.planTier).toBe('TEAM');
    expect(orgPlanUpdated.body.seatLimit).toBe(50);

    const queueSnapshot = await request(app.getHttpServer())
      .get('/api/v1/admin/execution/queue')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(queueSnapshot.body.domainOutbox).toBeDefined();

    const dlqList = await request(app.getHttpServer())
      .get('/api/v1/admin/execution/dlq')
      .set('Cookie', ownerA.cookie)
      .expect(200);
    expect(Array.isArray(dlqList.body.items)).toBe(true);
  });
});
