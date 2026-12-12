import { SetMetadata } from '@nestjs/common';

export type RateLimitScope =
  'account_create' | 'auth_login' | 'submission_create';

export const RATE_LIMIT_SCOPE_METADATA = 'stack_atlas:rate_limit_scope';

/** Attaches a configured rate-limit policy scope to a controller route. */
export const RateLimit = (scope: RateLimitScope): MethodDecorator =>
  SetMetadata(RATE_LIMIT_SCOPE_METADATA, scope);
