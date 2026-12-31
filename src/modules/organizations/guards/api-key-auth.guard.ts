import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import { OrganizationsRepository } from '../repositories/organizations.repository';

export const API_KEY_SCOPES_METADATA = 'stack_atlas_api_key_scopes';
export const API_KEY_ANY_SCOPE_METADATA = 'stack_atlas_api_key_any_scope';

export const RequireApiKeyScopes = (...scopes: string[]) =>
  SetMetadata(API_KEY_SCOPES_METADATA, scopes);

export const RequireAnyApiKeyScope = (...scopes: string[]) =>
  SetMetadata(API_KEY_ANY_SCOPE_METADATA, scopes);

export interface ApiKeyPrincipal {
  orgId: string;
  keyId: string;
  scopes: string[];
  createdBy?: string | null;
}

export interface ApiKeyAuthenticatedRequest {
  apiKeyPrincipal?: ApiKeyPrincipal;
}

async function authenticateApiKeyRequest(
  context: ExecutionContext,
  request: Request & ApiKeyAuthenticatedRequest & Partial<AuthenticatedRequest>,
  rawKey: string,
  reflector: Reflector,
  organizations?: OrganizationsRepository,
): Promise<boolean> {
  if (!organizations) {
    throw new UnauthorizedException('API key authentication is unavailable.');
  }

  const prefix = rawKey.slice(0, 16);
  const candidates = await organizations.findActiveApiKeysByPrefix(prefix);
  const incomingHashBuf = createHash('sha256').update(rawKey).digest();

  const matched = candidates.find((candidate) => {
    if (!/^[a-f0-9]{64}$/i.test(candidate.keyHash)) return false;
    const storedBuf = Buffer.from(candidate.keyHash, 'hex');
    return (
      storedBuf.length === incomingHashBuf.length &&
      timingSafeEqual(storedBuf, incomingHashBuf)
    );
  });
  if (!matched) {
    throw new UnauthorizedException('Invalid, expired, or revoked API key.');
  }

  const paramOrgId = request.params?.['orgId'];
  if (typeof paramOrgId === 'string' && paramOrgId !== matched.orgId) {
    throw new ForbiddenException(
      'API key does not belong to the requested organization.',
    );
  }

  const requiredAllScopes =
    reflector.getAllAndOverride<string[]>(API_KEY_SCOPES_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]) ?? [];
  const requiredAnyScopes =
    reflector.getAllAndOverride<string[]>(API_KEY_ANY_SCOPE_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]) ?? [];

  const hasWildcard = matched.scopes.includes('*');
  const hasAllScopes = requiredAllScopes.every(
    (scope) => matched.scopes.includes(scope) || hasWildcard,
  );
  if (!hasAllScopes) {
    throw new ForbiddenException(
      `API key lacks required scope(s): ${requiredAllScopes.join(', ')}.`,
    );
  }
  if (
    requiredAnyScopes.length > 0 &&
    !hasWildcard &&
    !requiredAnyScopes.some((scope) => matched.scopes.includes(scope))
  ) {
    throw new ForbiddenException(
      `API key requires one of scope(s): ${requiredAnyScopes.join(', ')}.`,
    );
  }

  request.apiKeyPrincipal = {
    orgId: matched.orgId,
    keyId: matched.id,
    scopes: matched.scopes,
    createdBy: matched.createdBy ?? null,
  };

  if (!request.principal && matched.createdBy) {
    request.principal = {
      accountId: matched.createdBy,
      sessionId: matched.id,
      email: `api-key+${matched.id.slice(0, 8)}@stack-atlas.internal`,
    };
  }

  void organizations
    .touchApiKeyLastUsed(matched.orgId, matched.id)
    .catch(() => undefined);
  return true;
}

/**
 * Authenticates scoped `sa_live_` organization API keys (Bearer or X-Api-Key) with
 * prefix lookup + timingSafeEqual SHA-256 digest verification, falling back cleanly
 * to SessionAuthGuard when no API key is presented.
 */
@Injectable()
export class SessionOrApiKeyGuard implements CanActivate {
  constructor(
    @Inject(SessionAuthGuard)
    private readonly sessionGuard: SessionAuthGuard,
    @Inject(Reflector)
    private readonly reflector: Reflector,
    @Optional()
    @Inject(OrganizationsRepository)
    private readonly organizations?: OrganizationsRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<
        Request & ApiKeyAuthenticatedRequest & Partial<AuthenticatedRequest>
      >();
    const rawKey = extractApiKey(request);
    if (!rawKey) {
      return this.sessionGuard.canActivate(context);
    }

    return authenticateApiKeyRequest(
      context,
      request,
      rawKey,
      this.reflector,
      this.organizations,
    );
  }
}

/**
 * Allows public/anonymous access when no `sa_live_` API key is presented, OR
 * strictly authenticates and enforces `@RequireApiKeyScopes(...)` fail-closed (401/403)
 * whenever an `sa_live_` API key is supplied.
 */
@Injectable()
export class OptionalApiKeyOrPublicGuard implements CanActivate {
  constructor(
    @Inject(Reflector)
    private readonly reflector: Reflector,
    @Optional()
    @Inject(OrganizationsRepository)
    private readonly organizations?: OrganizationsRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<
        Request & ApiKeyAuthenticatedRequest & Partial<AuthenticatedRequest>
      >();
    const rawKey = extractApiKey(request);
    if (!rawKey) {
      return true;
    }

    return authenticateApiKeyRequest(
      context,
      request,
      rawKey,
      this.reflector,
      this.organizations,
    );
  }
}

function extractApiKey(request: Request): string | null {
  const xApiKey = request.get('x-api-key')?.trim();
  if (xApiKey?.startsWith('sa_live_')) {
    return xApiKey;
  }
  const authHeader = request.get('authorization')?.trim();
  if (authHeader) {
    const match = /^Bearer\s+(sa_live_\S+)$/i.exec(authHeader);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}
