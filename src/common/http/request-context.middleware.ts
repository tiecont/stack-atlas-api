import type { NextFunction, Request, Response } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { getObservabilitySink } from '../observability/observability-sink';
import { sanitizeLogPath } from '../observability/redaction';
import { CORRELATION_ID_HEADER, REQUEST_ID_HEADER } from './http.constants';
import {
  runWithRequestContext,
  type RequestContextStore,
} from './request-context';

const CORRELATION_ID_PATTERN = /^[^\u0000-\u0020\u007f]{1,128}$/;
const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;
const UUID_SEGMENT_PATTERN =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export interface RequestWithContext extends Request {
  requestId?: string;
  correlationId?: string;
  traceparent?: string;
  principal?: {
    accountId?: string;
    sessionId?: string;
  };
}

export function requestContextMiddleware(
  request: RequestWithContext,
  response: Response,
  next: NextFunction,
): void {
  const startedAtNs = process.hrtime.bigint();
  const requestId =
    extractRequestId(request.headers['x-request-id']) ?? randomUUID();
  const correlationId =
    extractCorrelationId(request.headers['x-correlation-id']) ?? requestId;
  const traceparent =
    extractTraceparent(request.headers['traceparent']) ?? generateTraceparent();

  request.requestId = requestId;
  request.correlationId = correlationId;
  request.traceparent = traceparent;

  response.setHeader(REQUEST_ID_HEADER, requestId);
  response.setHeader(CORRELATION_ID_HEADER, correlationId);
  response.setHeader('traceparent', traceparent);

  const contextStore: RequestContextStore = {
    requestId,
    correlationId,
    traceparent,
  };

  response.once('finish', () => {
    const sink = getObservabilitySink();
    if (!sink) {
      return;
    }

    const durationMs = roundDurationMs(
      Number(process.hrtime.bigint() - startedAtNs) / 1_000_000,
    );
    const path = sanitizeLogPath(request.path || request.url || '/');
    const route = resolveNormalizedRoute(request, response.statusCode, path);
    const accountId = request.principal?.accountId ?? contextStore.accountId;

    sink.recordHttpCompletion({
      requestId,
      correlationId,
      ...(traceparent !== undefined ? { traceparent } : {}),
      method: request.method.toUpperCase(),
      path,
      route,
      statusCode: response.statusCode,
      durationMs,
      ...(accountId ? { accountId } : {}),
      ...(contextStore.authFailureRecorded
        ? { authFailureAlreadyRecorded: true }
        : {}),
    });
  });

  runWithRequestContext(contextStore, () => {
    next();
  });
}

function extractRequestId(
  headerValue: string | string[] | undefined,
): string | undefined {
  if (typeof headerValue !== 'string') {
    return undefined;
  }
  const trimmed = headerValue.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    trimmed,
  )
    ? trimmed
    : undefined;
}

function generateTraceparent(): string {
  const traceId = randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  return `00-${traceId}-${spanId}-01`;
}

function extractCorrelationId(
  headerValue: string | string[] | undefined,
): string | undefined {
  if (typeof headerValue !== 'string') {
    return undefined;
  }
  const trimmed = headerValue.trim();
  return CORRELATION_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

function extractTraceparent(
  headerValue: string | string[] | undefined,
): string | undefined {
  if (typeof headerValue !== 'string') {
    return undefined;
  }
  const match = TRACEPARENT_PATTERN.exec(headerValue.trim());
  if (
    !match ||
    match[1] === '00000000000000000000000000000000' ||
    match[2] === '0000000000000000'
  ) {
    return undefined;
  }
  return headerValue.trim();
}

function resolveNormalizedRoute(
  request: RequestWithContext,
  statusCode: number,
  fallbackPath: string,
): string {
  const matchedRoute = request.route as { path?: unknown } | undefined;
  if (matchedRoute && typeof matchedRoute.path === 'string') {
    const base = request.baseUrl || '';
    const joined = `${base}${matchedRoute.path}`;
    return joined.length > 1 && joined.endsWith('/')
      ? joined.slice(0, -1)
      : joined || '/';
  }

  if (statusCode === 404) {
    return 'unmatched';
  }

  return fallbackPath.replace(UUID_SEGMENT_PATTERN, ':id');
}

function roundDurationMs(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value * 1000) / 1000;
}
