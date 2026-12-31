import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
  X509Certificate,
  type webcrypto,
} from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import {
  assertSafePublicHttpsUrl,
  safeOutboundHttpsFetch,
} from '../../../common/security/safe-outbound-http';
import type { ApplicationConfig } from '../../../config/application-config';
import { AuditService } from '../../audit/services/audit.service';
import {
  decryptAtRest,
  derivePurposeKey,
  encryptAtRest,
} from '../../identity/account/helpers/totp';
import { AccountService } from '../../identity/account/services/account.service';
import { AuthenticationService } from '../../identity/authentication/services/authentication.service';
import {
  buildSamlRedirectAuthorizeUrl,
  buildSamlSpMetadataXml,
  SamlValidationError,
  verifySamlPostResponse,
} from '../helpers/saml-xmldsig';
import { OrganizationsRepository } from '../repositories/organizations.repository';
import type { SsoProviderRecord } from '../types/organizations.types';
import { OrganizationsService } from './organizations.service';

interface OidcIdTokenClaims {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  email?: string;
  email_verified?: boolean;
  nonce?: string;
  exp?: number;
  iat?: number;
}

@Injectable()
export class SsoService {
  constructor(
    @Inject(OrganizationsRepository)
    private readonly repository: OrganizationsRepository,
    @Inject(OrganizationsService)
    private readonly organizations: OrganizationsService,
    @Optional()
    @Inject(AccountService)
    private readonly accounts?: AccountService,
    @Optional()
    @Inject(AuthenticationService)
    private readonly authentication?: AuthenticationService,
    @Optional() private readonly audit?: AuditService,
    @Optional()
    @Inject(ConfigService)
    private readonly config?: ConfigService<ApplicationConfig, true>,
  ) {}

  async discoverByEmail(email: string): Promise<{
    ssoEnabled: boolean;
    orgId?: string;
    organizationId?: string;
    protocol?: 'OIDC' | 'SAML';
    providerType?: 'oidc' | 'saml';
    domain?: string;
    enforced?: boolean;
    authorizeUrl?: string;
  }> {
    const domain = email.trim().toLowerCase().split('@')[1];
    if (!domain) return { ssoEnabled: false };
    const provider = await this.repository.findSsoByDomain(domain);
    if (!provider || !provider.enabled) {
      return { ssoEnabled: false };
    }
    const publicBase = this.resolvePublicApiBaseUrl();
    const path = `/api/v1/auth/sso/${provider.orgId}/authorize?mode=redirect`;
    return {
      ssoEnabled: true,
      orgId: provider.orgId,
      organizationId: provider.orgId,
      protocol: provider.protocol,
      providerType: provider.protocol.toLowerCase() as 'oidc' | 'saml',
      domain: provider.domain,
      enforced: provider.enforced,
      authorizeUrl: publicBase ? `${publicBase}${path}` : path,
    };
  }

  async getProvider(
    orgId: string,
    actorAccountId: string,
  ): Promise<SsoProviderRecord | null> {
    await this.organizations.requireAdmin(orgId, actorAccountId);
    const provider = await this.repository.findSsoByOrgId(orgId);
    if (!provider) return null;
    const safe = { ...provider };
    delete safe.clientSecretEncrypted;
    return safe;
  }

  async configureProvider(
    orgId: string,
    actorAccountId: string,
    input: {
      protocol?: 'OIDC' | 'SAML';
      providerType?: 'oidc' | 'saml';
      domain?: string;
      domains?: string[];
      issuerUrl: string;
      clientId?: string;
      clientSecret?: string;
      authorizationEndpoint?: string;
      tokenEndpoint?: string;
      enabled?: boolean;
      enforced?: boolean;
      jitProvisioning?: boolean;
      idpEntityId?: string;
      idpSsoUrl?: string;
      idpX509CertPem?: string;
      spEntityId?: string;
      samlNameIdFormat?: string;
    },
  ): Promise<SsoProviderRecord> {
    await this.organizations.requireAdmin(orgId, actorAccountId);
    assertSafePublicHttpsUrl(input.issuerUrl, 'issuerUrl');
    if (input.authorizationEndpoint) {
      assertSafePublicHttpsUrl(
        input.authorizationEndpoint,
        'authorizationEndpoint',
      );
    }
    if (input.tokenEndpoint) {
      assertSafePublicHttpsUrl(input.tokenEndpoint, 'tokenEndpoint');
    }
    if (input.idpSsoUrl) {
      assertSafePublicHttpsUrl(input.idpSsoUrl, 'idpSsoUrl');
    }
    if (input.idpX509CertPem) {
      try {
        new X509Certificate(input.idpX509CertPem);
      } catch {
        throw new BadRequestException(
          'idpX509CertPem must be a valid PEM-encoded X.509 certificate.',
        );
      }
    }

    const protocol: 'OIDC' | 'SAML' =
      input.protocol ??
      (input.providerType?.toUpperCase() === 'SAML' ? 'SAML' : 'OIDC');

    const normalizedDomains = Array.from(
      new Set(
        [...(input.domain ? [input.domain] : []), ...(input.domains ?? [])]
          .map((d) => d.trim().toLowerCase())
          .filter((d) => d.length > 0),
      ),
    );
    const primaryDomain = normalizedDomains[0];
    if (!primaryDomain) {
      throw new BadRequestException('A verified SSO domain is required.');
    }

    const configured = await this.repository.upsertSsoProvider({
      orgId,
      protocol,
      domain: primaryDomain,
      domains: normalizedDomains,
      issuerUrl: input.issuerUrl.trim(),
      clientId: input.clientId?.trim() || `stack-atlas-${orgId.slice(0, 8)}`,
      clientSecretEncrypted: input.clientSecret
        ? encryptAtRest(input.clientSecret, {
            purpose: 'sso-client-secret-v1',
            aad: orgId,
          })
        : null,
      authorizationEndpoint: input.authorizationEndpoint?.trim() ?? null,
      tokenEndpoint: input.tokenEndpoint?.trim() ?? null,
      enabled: input.enabled ?? true,
      enforced: input.enforced ?? false,
      jitProvisioning: input.jitProvisioning ?? true,
      idpEntityId: input.idpEntityId?.trim() ?? null,
      idpSsoUrl: input.idpSsoUrl?.trim() ?? null,
      idpX509CertPem: input.idpX509CertPem?.trim() ?? null,
      spEntityId: input.spEntityId?.trim() ?? null,
      samlNameIdFormat: input.samlNameIdFormat?.trim() ?? null,
    });
    await this.audit?.record({
      orgId,
      actorAccountId,
      action: 'org.sso_configured',
      resourceType: 'sso_provider',
      resourceId: configured.id,
      outcome: 'succeeded',
      metadata: {
        protocol: configured.protocol,
        domains: configured.domains,
        enabled: configured.enabled,
        enforced: configured.enforced,
      },
    });
    const safe = { ...configured };
    delete safe.clientSecretEncrypted;
    return safe;
  }

  async buildAuthorizeUrl(
    orgId: string,
    redirectUri?: string,
  ): Promise<{
    authorizeUrl: string;
    state: string;
    nonce: string;
    protocol: 'OIDC' | 'SAML';
  }> {
    const provider = await this.repository.findSsoByOrgId(orgId);
    if (!provider || !provider.enabled) {
      throw new NotFoundException(
        'Enabled SSO provider not found for organization.',
      );
    }

    const safeRedirectUri = this.validateRedirectUri(orgId, redirectUri);
    const state = randomBytes(32).toString('base64url');
    const stateHash = sha256Hex(state);
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    const nonce = randomBytes(16).toString('base64url');

    await this.repository.createSsoAuthState({
      stateHash,
      orgId,
      codeVerifier,
      nonce,
      redirectUri: safeRedirectUri,
      ttlSeconds: 600,
    });

    if (provider.protocol === 'SAML') {
      const idpSsoUrl =
        provider.idpSsoUrl ??
        provider.authorizationEndpoint ??
        provider.issuerUrl;
      assertSafePublicHttpsUrl(idpSsoUrl, 'idpSsoUrl');
      const spEntityId = this.resolveSamlSpEntityId(orgId, provider);
      const acsUrl = this.resolveSamlAcsUrl(orgId);
      const authorizeUrl = buildSamlRedirectAuthorizeUrl({
        idpSsoUrl,
        spEntityId,
        acsUrl,
        requestId: nonce,
        relayState: state,
        nameIdFormat: provider.samlNameIdFormat ?? undefined,
      });
      return {
        authorizeUrl,
        state,
        nonce,
        protocol: 'SAML',
      };
    }

    const base =
      provider.authorizationEndpoint ??
      `${provider.issuerUrl.replace(/\/+$/, '')}/authorize`;
    assertSafePublicHttpsUrl(base, 'authorizationEndpoint');
    const url = new URL(base);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', provider.clientId);
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('redirect_uri', safeRedirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    return {
      authorizeUrl: url.toString(),
      state,
      nonce,
      protocol: provider.protocol,
    };
  }

  async handleCallback(
    orgId: string,
    input: { state: string; code?: string; idToken?: string },
    response: Response,
  ) {
    if (!input.state || input.state.trim().length < 16) {
      throw new UnauthorizedException('Invalid or missing SSO state token.');
    }
    const stateHash = sha256Hex(input.state.trim());
    const storedState = await this.repository.consumeSsoAuthState(
      orgId,
      stateHash,
    );
    if (!storedState) {
      throw new UnauthorizedException(
        'Invalid, expired, or already-used SSO state token.',
      );
    }

    const provider = await this.repository.findSsoByOrgId(orgId);
    if (!provider || !provider.enabled) {
      throw new NotFoundException('SSO provider is not enabled.');
    }

    const clientSecret = provider.clientSecretEncrypted
      ? decryptAtRest(provider.clientSecretEncrypted, {
          purpose: 'sso-client-secret-v1',
          aad: orgId,
        })
      : null;

    let rawIdToken = input.idToken?.trim();
    if (!rawIdToken) {
      if (!input.code?.trim()) {
        throw new BadRequestException(
          'SSO callback requires either an authorization code or a signed OIDC idToken.',
        );
      }
      rawIdToken = await this.exchangeAuthorizationCode({
        provider,
        code: input.code.trim(),
        codeVerifier: storedState.codeVerifier,
        redirectUri: storedState.redirectUri,
        clientSecret,
      });
    }

    const claims = await verifyOidcIdToken({
      idToken: rawIdToken,
      provider,
      expectedNonce: storedState.nonce,
      clientSecret,
    });

    const normalizedEmail = claims.email!.trim().toLowerCase();
    const emailDomain = normalizedEmail.split('@')[1] ?? '';
    const allowedDomains = new Set(
      [provider.domain, ...provider.domains].map((d) => d.trim().toLowerCase()),
    );
    if (!emailDomain || !allowedDomains.has(emailDomain)) {
      throw new UnauthorizedException(
        `Verified SSO email domain '${emailDomain}' is not allowed for this organization.`,
      );
    }

    if (!this.accounts || !this.authentication) {
      throw new Error('Account and authentication services are unavailable.');
    }

    const existingAuth =
      await this.accounts.findForAuthentication(normalizedEmail);
    let account = existingAuth?.account;
    if (existingAuth && existingAuth.status !== 'ACTIVE') {
      throw new UnauthorizedException(
        'Account is suspended or inactive and cannot sign in via SSO.',
      );
    }
    if (!account) {
      if (!provider.jitProvisioning) {
        throw new UnauthorizedException(
          'JIT provisioning is disabled for this organization.',
        );
      }
      account = await this.accounts.create({
        email: normalizedEmail,
        password: `sso-${randomBytes(24).toString('hex')}`,
      });
    }

    const membership = await this.repository.ensureMemberPreservingRole(
      orgId,
      account.id,
      'MEMBER',
    );
    if (membership.status !== 'ACTIVE') {
      throw new UnauthorizedException(
        'Organization membership is suspended or inactive and cannot sign in via SSO.',
      );
    }
    const session = await this.authentication.createSessionForAccount(
      account.id,
      response,
    );
    await this.audit?.record({
      orgId,
      actorAccountId: account.id,
      actorSessionId: session.sessionId,
      action: 'auth.sso_login',
      resourceType: 'session',
      resourceId: session.sessionId,
      outcome: 'succeeded',
      metadata: {
        protocol: provider.protocol,
        domain: emailDomain,
        subject: claims.sub ?? null,
      },
    });

    return {
      account,
      orgId,
      authenticatedVia: provider.protocol,
    };
  }

  async getSamlMetadata(orgId: string): Promise<string> {
    const provider = await this.repository.findSsoByOrgId(orgId);
    const spEntityId = this.resolveSamlSpEntityId(orgId, provider);
    const acsUrl = this.resolveSamlAcsUrl(orgId);
    return buildSamlSpMetadataXml({
      entityId: spEntityId,
      acsUrl,
      nameIdFormat: provider?.samlNameIdFormat ?? undefined,
    });
  }

  async handleSamlAcs(
    orgId: string,
    input: { SAMLResponse?: string; RelayState?: string },
    response: Response,
  ) {
    const provider = await this.repository.findSsoByOrgId(orgId);
    if (!provider || !provider.enabled || provider.protocol !== 'SAML') {
      throw new NotFoundException('Enabled SAML 2.0 SSO provider not found.');
    }
    if (!provider.idpX509CertPem) {
      throw new UnauthorizedException(
        'SAML IdP X.509 certificate is not configured for this organization.',
      );
    }

    const spEntityId = this.resolveSamlSpEntityId(orgId, provider);
    const acsUrl = this.resolveSamlAcsUrl(orgId);

    let assertion;
    try {
      assertion = verifySamlPostResponse(input.SAMLResponse ?? '', {
        idpX509CertPem: provider.idpX509CertPem,
        expectedIssuer: provider.idpEntityId ?? provider.issuerUrl,
        expectedAudience: spEntityId,
        expectedRecipient: acsUrl,
      });
    } catch (error) {
      if (error instanceof SamlValidationError) {
        throw new UnauthorizedException(error.message);
      }
      throw new UnauthorizedException('SAML assertion verification failed.');
    }

    // Atomic replay protection via stack_atlas.saml_consumed_assertions (FORCE RLS)
    const assertionIdHash = sha256Hex(`${orgId}:${assertion.assertionId}`);
    const freshAssertion = await this.repository.consumeSamlAssertion(
      orgId,
      assertionIdHash,
      assertion.notOnOrAfter,
    );
    if (!freshAssertion) {
      throw new UnauthorizedException(
        'SAML assertion has already been consumed (replay blocked).',
      );
    }

    // Optional SP-initiated RelayState single-use consumption when provided
    if (input.RelayState && input.RelayState.trim().length >= 16) {
      await this.repository
        .consumeSsoAuthState(orgId, sha256Hex(input.RelayState.trim()))
        .catch(() => null);
    }

    const normalizedEmail = assertion.email.trim().toLowerCase();
    const emailDomain = normalizedEmail.split('@')[1] ?? '';
    const allowedDomains = new Set(
      [provider.domain, ...provider.domains].map((d) => d.trim().toLowerCase()),
    );
    if (!emailDomain || !allowedDomains.has(emailDomain)) {
      throw new UnauthorizedException(
        `Verified SAML email domain '${emailDomain}' is not allowed for this organization.`,
      );
    }

    if (!this.accounts || !this.authentication) {
      throw new Error('Account and authentication services are unavailable.');
    }

    const existingAuth =
      await this.accounts.findForAuthentication(normalizedEmail);
    let account = existingAuth?.account;
    if (existingAuth && existingAuth.status !== 'ACTIVE') {
      throw new UnauthorizedException(
        'Account is suspended or inactive and cannot sign in via SAML SSO.',
      );
    }
    if (!account) {
      if (!provider.jitProvisioning) {
        throw new UnauthorizedException(
          'JIT provisioning is disabled for this organization.',
        );
      }
      account = await this.accounts.create({
        email: normalizedEmail,
        password: `saml-${randomBytes(24).toString('hex')}`,
      });
    }

    const membership = await this.repository.ensureMemberPreservingRole(
      orgId,
      account.id,
      'MEMBER',
    );
    if (membership.status !== 'ACTIVE') {
      throw new UnauthorizedException(
        'Organization membership is suspended or inactive and cannot sign in via SSO.',
      );
    }
    const session = await this.authentication.createSessionForAccount(
      account.id,
      response,
    );
    await this.audit?.record({
      orgId,
      actorAccountId: account.id,
      actorSessionId: session.sessionId,
      action: 'auth.saml_login',
      resourceType: 'session',
      resourceId: session.sessionId,
      outcome: 'succeeded',
      metadata: {
        protocol: 'SAML',
        domain: emailDomain,
        assertionIdHash,
        issuer: assertion.issuer,
      },
    });

    return {
      account,
      orgId,
      authenticatedVia: 'SAML' as const,
    };
  }

  private resolveSamlSpEntityId(
    orgId: string,
    provider?: SsoProviderRecord | null,
  ): string {
    if (provider?.spEntityId?.trim()) {
      return provider.spEntityId.trim();
    }
    const base = this.resolvePublicApiBaseUrl() || 'https://stack-atlas.local';
    return `${base}/api/v1/auth/sso/${orgId}/saml/metadata`;
  }

  private resolveSamlAcsUrl(orgId: string): string {
    const base = this.resolvePublicApiBaseUrl() || 'https://stack-atlas.local';
    return `${base}/api/v1/auth/sso/${orgId}/saml/acs`;
  }

  private async exchangeAuthorizationCode(input: {
    provider: SsoProviderRecord;
    code: string;
    codeVerifier: string;
    redirectUri: string;
    clientSecret: string | null;
  }): Promise<string> {
    const tokenEndpoint =
      input.provider.tokenEndpoint ??
      `${input.provider.issuerUrl.replace(/\/+$/, '')}/oauth/token`;
    assertSafePublicHttpsUrl(tokenEndpoint, 'tokenEndpoint');

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.provider.clientId,
      code_verifier: input.codeVerifier,
    });
    if (input.clientSecret) {
      body.set('client_secret', input.clientSecret);
    }

    const res = await safeOutboundHttpsFetch(tokenEndpoint, {
      method: 'POST',
      fieldLabel: 'tokenEndpoint',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: body.toString(),
      timeoutMs: 10_000,
      redirect: 'error',
    });
    if (!res.ok) {
      throw new UnauthorizedException(
        `OIDC token exchange failed with HTTP ${res.status}.`,
      );
    }
    const data = (await res.json()) as { id_token?: unknown };
    if (typeof data.id_token !== 'string' || !data.id_token.trim()) {
      throw new UnauthorizedException(
        'OIDC token response did not include an id_token.',
      );
    }
    return data.id_token.trim();
  }

  private resolvePublicApiBaseUrl(): string {
    const configured =
      this.config?.get('enterprise', { infer: true })?.publicApiBaseUrl ??
      process.env['PUBLIC_API_BASE_URL']?.trim() ??
      '';
    return configured.replace(/\/+$/, '');
  }

  private validateRedirectUri(orgId: string, redirectUri?: string): string {
    const publicBase = this.resolvePublicApiBaseUrl();
    const fallback = publicBase
      ? `${publicBase}/api/v1/auth/sso/${orgId}/callback`
      : `/api/v1/auth/sso/${orgId}/callback`;
    if (!redirectUri || !redirectUri.trim()) {
      return fallback;
    }
    const trimmed = redirectUri.trim();
    if (trimmed.startsWith('/')) {
      if (trimmed.startsWith('//') || trimmed.includes('\\')) {
        throw new BadRequestException('Invalid relative redirectUri.');
      }
      return trimmed;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException(
        'redirectUri must be a valid URL or relative path.',
      );
    }
    const allowedOrigins = new Set<string>(
      this.config?.get('http', { infer: true })?.corsOrigins ?? [],
    );
    if (publicBase) {
      try {
        allowedOrigins.add(new URL(publicBase).origin);
      } catch {
        // ignore
      }
    }
    if (!allowedOrigins.has(parsed.origin)) {
      throw new BadRequestException(
        'redirectUri origin is not in the configured allowed origins list.',
      );
    }
    return parsed.toString();
  }
}

async function verifyOidcIdToken(input: {
  idToken: string;
  provider: SsoProviderRecord;
  expectedNonce: string;
  clientSecret: string | null;
}): Promise<OidcIdTokenClaims> {
  const parts = input.idToken.split('.');
  if (parts.length !== 3) {
    throw new UnauthorizedException('Malformed OIDC id_token.');
  }
  const [headerB64, payloadB64, signatureB64] = parts as [
    string,
    string,
    string,
  ];
  let header: { alg?: string; kid?: string };
  let claims: OidcIdTokenClaims;
  try {
    header = JSON.parse(
      Buffer.from(headerB64, 'base64url').toString('utf8'),
    ) as { alg?: string; kid?: string };
    claims = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as OidcIdTokenClaims;
  } catch {
    throw new UnauthorizedException('Unable to decode OIDC id_token payload.');
  }

  const alg = header.alg ?? '';
  if (!alg || alg.toLowerCase() === 'none') {
    throw new UnauthorizedException('Unsigned OIDC id_token is rejected.');
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = Buffer.from(signatureB64, 'base64url');

  if (alg === 'HS256') {
    if (!input.clientSecret) {
      throw new UnauthorizedException(
        'HS256 id_token verification requires a configured SSO client secret.',
      );
    }
    const expected = createHmac('sha256', input.clientSecret)
      .update(signingInput)
      .digest();
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(signature, expected)
    ) {
      throw new UnauthorizedException('Invalid OIDC id_token HS256 signature.');
    }
  } else if (alg === 'RS256' || alg === 'ES256' || alg === 'EdDSA') {
    const jwk = await fetchMatchingJwksKey(
      input.provider.issuerUrl,
      header.kid,
    );
    const keyObj = createPublicKey({ key: jwk, format: 'jwk' });
    const nodeAlg =
      alg === 'RS256' ? 'sha256' : alg === 'ES256' ? 'sha256' : null;
    const verified =
      alg === 'ES256'
        ? verifySignature(
            nodeAlg,
            signingInput,
            { key: keyObj, dsaEncoding: 'ieee-p1363' },
            signature,
          )
        : verifySignature(nodeAlg, signingInput, keyObj, signature);
    if (!verified) {
      throw new UnauthorizedException(
        `Invalid OIDC id_token ${alg} signature.`,
      );
    }
  } else {
    throw new UnauthorizedException(
      `Unsupported OIDC id_token algorithm '${alg}'.`,
    );
  }

  const expectedIssuer = input.provider.issuerUrl.trim().replace(/\/+$/, '');
  const actualIssuer = (claims.iss ?? '').trim().replace(/\/+$/, '');
  if (!actualIssuer || actualIssuer !== expectedIssuer) {
    throw new UnauthorizedException('OIDC id_token issuer mismatch.');
  }

  const audMatch = Array.isArray(claims.aud)
    ? claims.aud.includes(input.provider.clientId)
    : claims.aud === input.provider.clientId;
  if (!audMatch) {
    throw new UnauthorizedException('OIDC id_token audience mismatch.');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds - 30) {
    throw new UnauthorizedException('OIDC id_token is expired.');
  }

  if (!claims.nonce || claims.nonce !== input.expectedNonce) {
    throw new UnauthorizedException('OIDC id_token nonce mismatch.');
  }

  if (claims.email_verified !== true) {
    throw new UnauthorizedException(
      'OIDC id_token must include email_verified=true.',
    );
  }

  if (typeof claims.email !== 'string' || !claims.email.includes('@')) {
    throw new UnauthorizedException(
      'OIDC id_token does not contain a valid email claim.',
    );
  }

  return claims;
}

async function fetchMatchingJwksKey(
  issuerUrl: string,
  kid?: string,
): Promise<webcrypto.JsonWebKey> {
  const baseIssuer = issuerUrl.trim().replace(/\/+$/, '');
  const discoveryUrl = `${baseIssuer}/.well-known/openid-configuration`;
  assertSafePublicHttpsUrl(discoveryUrl, 'issuerUrl');

  let jwksUri = `${baseIssuer}/.well-known/jwks.json`;
  try {
    const discRes = await safeOutboundHttpsFetch(discoveryUrl, {
      method: 'GET',
      fieldLabel: 'issuerUrl',
      headers: { accept: 'application/json' },
      timeoutMs: 5_000,
      redirect: 'error',
    });
    if (discRes.ok) {
      const disc = (await discRes.json()) as { jwks_uri?: unknown };
      if (typeof disc.jwks_uri === 'string' && disc.jwks_uri.trim()) {
        jwksUri = disc.jwks_uri.trim();
      }
    }
  } catch {
    // Fall back to standard .well-known/jwks.json
  }

  assertSafePublicHttpsUrl(jwksUri, 'jwks_uri');
  const jwksRes = await safeOutboundHttpsFetch(jwksUri, {
    method: 'GET',
    fieldLabel: 'jwks_uri',
    headers: { accept: 'application/json' },
    timeoutMs: 5_000,
    redirect: 'error',
  });
  if (!jwksRes.ok) {
    throw new UnauthorizedException('Failed to fetch IdP JWKS keys.');
  }
  const jwks = (await jwksRes.json()) as { keys?: webcrypto.JsonWebKey[] };
  const keys = Array.isArray(jwks.keys) ? jwks.keys : [];
  const matched = kid
    ? keys.find((k) => (k as { kid?: string }).kid === kid)
    : keys[0];
  if (!matched) {
    throw new UnauthorizedException(
      'No matching signing key found in IdP JWKS.',
    );
  }
  return matched;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function signSsoState(
  orgId: string,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
): string {
  const nonce = randomBytes(8).toString('hex');
  const payload = `${orgId}.${nowEpochSeconds}.${nonce}`;
  const sig = createHmac('sha256', derivePurposeKey('sso-state-hmac-v1'))
    .update(payload)
    .digest('hex');
  return Buffer.from(`${payload}.${sig}`, 'utf8').toString('base64url');
}

export function verifySsoState(
  orgId: string,
  encodedState: string,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
): boolean {
  try {
    const decoded = Buffer.from(encodedState, 'base64url').toString('utf8');
    const parts = decoded.split('.');
    if (parts.length !== 4) return false;
    const [stateOrgId, tsRaw, nonce, sig] = parts;
    if (stateOrgId !== orgId || !tsRaw || !nonce || !sig) return false;
    const ts = Number(tsRaw);
    if (!Number.isFinite(ts) || Math.abs(nowEpochSeconds - ts) > 600) {
      return false;
    }
    const expected = createHmac('sha256', derivePurposeKey('sso-state-hmac-v1'))
      .update(`${stateOrgId}.${tsRaw}.${nonce}`)
      .digest('hex');
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expected, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
