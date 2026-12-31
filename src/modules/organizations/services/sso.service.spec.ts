import { createHash, createHmac } from 'node:crypto';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { generateTestSelfSignedX509 } from '../../../../test/organizations/saml/saml-test-cert';
import { encryptAtRest } from '../../identity/account/helpers/totp';
import type { AccountService } from '../../identity/account/services/account.service';
import type { AuthenticationService } from '../../identity/authentication/services/authentication.service';
import { buildSignedSamlResponseForTest } from '../helpers/saml-xmldsig';
import type { OrganizationsRepository } from '../repositories/organizations.repository';
import type { OrganizationsService } from './organizations.service';
import { signSsoState, SsoService, verifySsoState } from './sso.service';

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

describe('SsoService', () => {
  const orgId = '11111111-2222-4333-8444-555555555555';
  const clientSecret = 'super-secret-oidc-client-secret-32chars';

  it('discovers SSO providers, generates PKCE + single-use state, and rejects open redirectUri', async () => {
    const provider = {
      id: 'sso-1',
      orgId,
      protocol: 'OIDC' as const,
      domain: 'acme.example',
      domains: ['acme.example', 'subsidiary.example'],
      issuerUrl: 'https://idp.acme.example',
      clientId: 'client-1',
      clientSecretEncrypted: encryptAtRest(clientSecret, {
        purpose: 'sso-client-secret-v1',
        aad: orgId,
      }),
      authorizationEndpoint: null,
      tokenEndpoint: null,
      enabled: true,
      enforced: true,
      jitProvisioning: true,
      updatedAt: new Date(),
    };

    const repo = {
      findSsoByDomain: vi.fn().mockResolvedValue(provider),
      findSsoByOrgId: vi.fn().mockResolvedValue(provider),
      createSsoAuthState: vi.fn().mockResolvedValue(undefined),
    } as unknown as OrganizationsRepository;

    const service = new SsoService(repo, {} as OrganizationsService);
    const discovery = await service.discoverByEmail('alice@acme.example');
    expect(discovery).toEqual({
      ssoEnabled: true,
      orgId,
      organizationId: orgId,
      protocol: 'OIDC',
      providerType: 'oidc',
      domain: 'acme.example',
      enforced: true,
      authorizeUrl: `/api/v1/auth/sso/${orgId}/authorize?mode=redirect`,
    });

    const authz = await service.buildAuthorizeUrl(orgId);
    expect(authz.authorizeUrl).toContain('https://idp.acme.example/authorize');
    expect(authz.authorizeUrl).toContain('code_challenge_method=S256');
    expect(authz.authorizeUrl).toContain(`nonce=${authz.nonce}`);
    expect(repo.createSsoAuthState).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId,
        nonce: authz.nonce,
        stateHash: createHash('sha256').update(authz.state).digest('hex'),
      }),
    );

    await expect(
      service.buildAuthorizeUrl(orgId, 'https://evil.attacker.example/steal'),
    ).rejects.toBeInstanceOf(BadRequestException);

    const legacyState = signSsoState(orgId);
    expect(verifySsoState(orgId, legacyState)).toBe(true);
    expect(verifySsoState('other-org', legacyState)).toBe(false);
    const staleState = signSsoState(orgId, Math.floor(Date.now() / 1000) - 900);
    expect(verifySsoState(orgId, staleState)).toBe(false);
  });

  it('verifies signed OIDC id_token, enforces single-use state + nonce + domain, and preserves ORG_OWNER role', async () => {
    const provider = {
      id: 'sso-1',
      orgId,
      protocol: 'OIDC' as const,
      domain: 'acme.example',
      domains: ['acme.example'],
      issuerUrl: 'https://idp.acme.example',
      clientId: 'client-1',
      clientSecretEncrypted: encryptAtRest(clientSecret, {
        purpose: 'sso-client-secret-v1',
        aad: orgId,
      }),
      authorizationEndpoint: null,
      tokenEndpoint: null,
      enabled: true,
      enforced: false,
      jitProvisioning: true,
      updatedAt: new Date(),
    };

    const storedState = {
      stateHash: 'hash',
      orgId,
      codeVerifier: 'verifier',
      nonce: 'nonce-abc-123',
      redirectUri: `/api/v1/auth/sso/${orgId}/callback`,
      expiresAt: new Date(Date.now() + 60_000),
    };

    const repo = {
      consumeSsoAuthState: vi.fn(),
      findSsoByOrgId: vi.fn().mockResolvedValue(provider),
      ensureMemberPreservingRole: vi.fn().mockResolvedValue({
        id: 'mem-1',
        orgId,
        userId: 'acc-1',
        email: 'owner@acme.example',
        teamId: null,
        role: 'ORG_OWNER',
        status: 'ACTIVE',
        createdAt: new Date(),
      }),
    } as unknown as OrganizationsRepository;

    const accounts = {
      findForAuthentication: vi.fn().mockResolvedValue({
        account: {
          id: 'acc-1',
          email: 'owner@acme.example',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        status: 'ACTIVE',
      }),
    } as unknown as AccountService;

    const authentication = {
      createSessionForAccount: vi.fn().mockResolvedValue({
        sessionId: 'sess-1',
      }),
    } as unknown as AuthenticationService;

    const service = new SsoService(
      repo,
      {} as OrganizationsService,
      accounts,
      authentication,
    );
    const res = {} as Response;
    const validState = 'a'.repeat(32);

    // 1. Rejects alg=none unsigned token
    vi.mocked(repo.consumeSsoAuthState).mockResolvedValueOnce(storedState);
    const unsignedToken = makeHs256Jwt(
      {
        iss: 'https://idp.acme.example',
        aud: 'client-1',
        sub: 'sub-1',
        email: 'owner@acme.example',
        email_verified: true,
        nonce: 'nonce-abc-123',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      'irrelevant',
      { alg: 'none' },
    );
    await expect(
      service.handleCallback(
        orgId,
        { state: validState, idToken: unsignedToken },
        res,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // 2. Rejects tampered signature
    vi.mocked(repo.consumeSsoAuthState).mockResolvedValueOnce(storedState);
    const wrongSigToken = makeHs256Jwt(
      {
        iss: 'https://idp.acme.example',
        aud: 'client-1',
        sub: 'sub-1',
        email: 'owner@acme.example',
        email_verified: true,
        nonce: 'nonce-abc-123',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      'wrong-secret',
    );
    await expect(
      service.handleCallback(
        orgId,
        { state: validState, idToken: wrongSigToken },
        res,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // 3. Succeeds with cryptographically valid id_token and preserves role
    vi.mocked(repo.consumeSsoAuthState)
      .mockResolvedValueOnce(storedState)
      .mockResolvedValueOnce(null); // replay fails
    const validToken = makeHs256Jwt(
      {
        iss: 'https://idp.acme.example',
        aud: 'client-1',
        sub: 'sub-1',
        email: 'owner@acme.example',
        email_verified: true,
        nonce: 'nonce-abc-123',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      clientSecret,
    );
    const login = await service.handleCallback(
      orgId,
      { state: validState, idToken: validToken },
      res,
    );
    expect(login.account.email).toBe('owner@acme.example');
    expect(repo.ensureMemberPreservingRole).toHaveBeenCalledWith(
      orgId,
      'acc-1',
      'MEMBER',
    );

    // 4. Replay of same state is rejected
    await expect(
      service.handleCallback(
        orgId,
        { state: validState, idToken: validToken },
        res,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('serves SAML 2.0 SP metadata XML, verifies XMLDSig HTTP-POST ACS assertions, blocks replay, and preserves owner role', async () => {
    const { privateKeyPem, certificatePem } =
      generateTestSelfSignedX509('idp.acme.example');
    const spEntityId = `https://stack-atlas.local/api/v1/auth/sso/${orgId}/saml/metadata`;
    const acsUrl = `https://stack-atlas.local/api/v1/auth/sso/${orgId}/saml/acs`;
    const idpEntityId = 'https://idp.acme.example/saml/metadata';

    const samlProvider = {
      id: 'sso-saml-1',
      orgId,
      protocol: 'SAML' as const,
      domain: 'acme.example',
      domains: ['acme.example'],
      issuerUrl: idpEntityId,
      clientId: spEntityId,
      clientSecretEncrypted: null,
      authorizationEndpoint: null,
      tokenEndpoint: null,
      idpEntityId,
      idpSsoUrl: 'https://idp.acme.example/saml/sso',
      idpX509CertPem: certificatePem,
      spEntityId,
      samlNameIdFormat:
        'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      enabled: true,
      enforced: false,
      jitProvisioning: true,
      updatedAt: new Date(),
    };

    const consumed = new Set<string>();
    const repo = {
      findSsoByOrgId: vi.fn().mockResolvedValue(samlProvider),
      consumeSamlAssertion: vi.fn(async (_o: string, hash: string) => {
        if (consumed.has(hash)) return false;
        consumed.add(hash);
        return true;
      }),
      ensureMemberPreservingRole: vi.fn().mockResolvedValue({
        id: 'mem-saml-1',
        orgId,
        userId: 'acc-saml-1',
        email: 'owner@acme.example',
        teamId: null,
        role: 'ORG_OWNER',
        status: 'ACTIVE',
        createdAt: new Date(),
      }),
    } as unknown as OrganizationsRepository;

    const accounts = {
      findForAuthentication: vi.fn().mockResolvedValue({
        account: {
          id: 'acc-saml-1',
          email: 'owner@acme.example',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        status: 'ACTIVE',
      }),
    } as unknown as AccountService;

    const authentication = {
      createSessionForAccount: vi.fn().mockResolvedValue({
        sessionId: 'sess-saml-1',
      }),
    } as unknown as AuthenticationService;

    const service = new SsoService(
      repo,
      {} as OrganizationsService,
      accounts,
      authentication,
    );

    const metadataXml = await service.getSamlMetadata(orgId);
    expect(metadataXml).toContain('WantAssertionsSigned="true"');
    expect(metadataXml).toContain(acsUrl);

    const samlResponse = buildSignedSamlResponseForTest({
      assertionId: '_saml_unit_assert_1',
      issuer: idpEntityId,
      audience: spEntityId,
      recipient: acsUrl,
      email: 'owner@acme.example',
      privateKeyPem,
    });

    const login = await service.handleSamlAcs(
      orgId,
      { SAMLResponse: samlResponse },
      {} as Response,
    );
    expect(login.account.email).toBe('owner@acme.example');
    expect(repo.ensureMemberPreservingRole).toHaveBeenCalledWith(
      orgId,
      'acc-saml-1',
      'MEMBER',
    );

    // Replay of the exact same Assertion ID is blocked (401)
    await expect(
      service.handleSamlAcs(
        orgId,
        { SAMLResponse: samlResponse },
        {} as Response,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // P1-1: SUSPENDED org membership is blocked on SAML ACS even when users.status === 'ACTIVE'
    (
      repo.ensureMemberPreservingRole as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce({
      id: 'mem-saml-suspended',
      orgId,
      userId: 'acc-saml-1',
      email: 'owner@acme.example',
      teamId: null,
      role: 'MEMBER',
      status: 'SUSPENDED',
      createdAt: new Date(),
    });
    const freshSamlResponse = buildSignedSamlResponseForTest({
      assertionId: '_saml_unit_suspended_2',
      issuer: idpEntityId,
      audience: spEntityId,
      recipient: acsUrl,
      email: 'owner@acme.example',
      privateKeyPem,
    });
    await expect(
      service.handleSamlAcs(
        orgId,
        { SAMLResponse: freshSamlResponse },
        {} as Response,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
