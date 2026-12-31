import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { getApplicationConfig } from '../../../config/application-config';

const SAFE_FETCH_SITES = new Set(['same-origin', 'same-site']);

/** Enforces the configured exact-origin allowlist and Sec-Fetch-Site CSRF check on browser mutations. */
@Injectable()
export class OriginGuard implements CanActivate {
  private readonly allowedOrigins: string[];
  private readonly cookieName: string;

  constructor(configService: ConfigService) {
    const config = getApplicationConfig(configService);
    this.allowedOrigins = config.http.corsOrigins;
    this.cookieName = config.session.cookieName;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const origin = request.get('origin');
    if (origin) {
      if (!this.allowedOrigins.includes(origin)) {
        throw new ForbiddenException();
      }
      return true;
    }

    const secFetchSite = request.get('sec-fetch-site')?.trim().toLowerCase();
    const hasSessionCookie =
      typeof request.headers.cookie === 'string' &&
      request.headers.cookie.includes(`${this.cookieName}=`);
    if (
      hasSessionCookie &&
      secFetchSite &&
      !SAFE_FETCH_SITES.has(secFetchSite)
    ) {
      throw new ForbiddenException();
    }

    return true;
  }
}
