import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { getApplicationConfig } from '../../config/application-config';
import { DatabaseService } from '../../database/database.service';
import {
  hashSessionToken,
  isSessionToken,
  sessionTokenFromCookieHeader,
} from '../../modules/identity/session/helpers/session-token';

/** Protects `/api/v1/metrics` in production or whenever `METRICS_BEARER_TOKEN` is configured. */
@Injectable()
export class MetricsAuthGuard implements CanActivate {
  private readonly environment: string;
  private readonly bearerToken?: string;
  private readonly cookieName: string;

  constructor(
    configService: ConfigService,
    @Optional()
    @Inject(DatabaseService)
    private readonly database?: DatabaseService,
  ) {
    const config = getApplicationConfig(configService);
    this.environment = config.environment;
    this.bearerToken = config.observability?.metricsBearerToken;
    this.cookieName = config.session.cookieName;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.environment !== 'production' && !this.bearerToken) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const authHeader = request.get('authorization');
    if (authHeader && this.bearerToken) {
      const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
      if (match?.[1] && safeEquals(match[1], this.bearerToken)) {
        return true;
      }
      throw new UnauthorizedException();
    }

    const cookieToken = sessionTokenFromCookieHeader(
      request.headers.cookie,
      this.cookieName,
    );
    if (cookieToken && isSessionToken(cookieToken) && this.database) {
      const tokenHash = hashSessionToken(cookieToken);
      const result = await this.database.query<{ is_admin: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM stack_atlas.sessions AS s
           JOIN stack_atlas.users AS u
             ON u.id = s.user_id
           JOIN stack_atlas.user_platform_roles AS r
             ON r.user_id = s.user_id
           WHERE s.token_hash = $1
             AND s.revoked_at IS NULL
             AND s.expires_at > now()
             AND u.status = 'ACTIVE'
             AND r.role_key = 'platform-admin'
         ) AS is_admin`,
        [tokenHash],
      );
      if (result.rows[0]?.is_admin) {
        return true;
      }
      throw new ForbiddenException();
    }

    throw new UnauthorizedException();
  }
}

function safeEquals(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
}
