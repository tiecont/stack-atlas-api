import {
  Inject,
  Injectable,
  type LoggerService,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  getApplicationConfig,
  type LogLevelSetting,
} from '../../config/application-config';
import { getRequestContext } from '../http/request-context';
import { MetricsService } from './metrics.service';
import { redactSensitiveData, redactString } from './redaction';

const LOG_LEVEL_WEIGHT: Readonly<Record<LogLevelSetting, number>> = {
  verbose: 0,
  debug: 1,
  info: 2,
  warn: 3,
  error: 4,
};

export type StructuredLogLevel =
  'info' | 'warn' | 'error' | 'debug' | 'verbose';
export type LogWriter = (level: StructuredLogLevel, line: string) => void;

export const LOG_WRITER = Symbol('LOG_WRITER');

export interface AccessLogEntry {
  requestId: string;
  correlationId: string;
  traceparent?: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  accountId?: string;
}

export interface AuditLogEntry {
  action: string;
  outcome: 'succeeded' | 'failed';
  actorAccountId: string;
  actorSessionId?: string;
  target: Record<string, unknown>;
  errorCode?: string;
}

export const DEFAULT_LOG_WRITER: LogWriter = (level, line) => {
  const stream =
    level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
};

/** Emits single-line JSON logs with correlation metadata and strict secret redaction. */
@Injectable()
export class StructuredLoggerService implements LoggerService {
  private readonly writer: LogWriter;
  private readonly minLevelWeight: number;

  constructor(
    @Optional()
    @Inject(MetricsService)
    private readonly metrics?: MetricsService,
    @Optional()
    @Inject(LOG_WRITER)
    writer?: LogWriter,
    @Optional()
    configService?: ConfigService,
  ) {
    this.writer = writer ?? DEFAULT_LOG_WRITER;
    const configuredLevel = resolveConfiguredLogLevel(configService);
    this.minLevelWeight = LOG_LEVEL_WEIGHT[configuredLevel];
  }

  log(message: unknown, context?: string): void {
    this.emitFromNest('info', message, context);
  }

  warn(message: unknown, context?: string): void {
    this.emitFromNest('warn', message, context);
  }

  error(message: unknown, stackOrContext?: string, context?: string): void {
    const resolvedContext = context ?? stackOrContext;
    const extra: Record<string, unknown> =
      context && stackOrContext ? { errorDetail: stackOrContext } : {};
    this.emitFromNest('error', message, resolvedContext, extra);
  }

  debug(message: unknown, context?: string): void {
    this.emitFromNest('debug', message, context);
  }

  verbose(message: unknown, context?: string): void {
    this.emitFromNest('verbose', message, context);
  }

  logAccess(entry: AccessLogEntry): void {
    this.writeRecord('info', {
      category: 'http_access',
      event: 'http_request_completed',
      requestId: entry.requestId,
      correlationId: entry.correlationId,
      ...(entry.traceparent !== undefined
        ? { traceparent: entry.traceparent }
        : {}),
      method: entry.method,
      path: entry.path,
      statusCode: entry.statusCode,
      durationMs: entry.durationMs,
      ...(entry.accountId !== undefined ? { accountId: entry.accountId } : {}),
    });
  }

  logAudit(entry: AuditLogEntry, context = 'AdminAudit'): void {
    const reqContext = getRequestContext();
    this.writeRecord('info', {
      category: 'admin_audit',
      event: 'admin_content_mutation',
      context,
      action: entry.action,
      outcome: entry.outcome,
      actorAccountId: entry.actorAccountId,
      ...(entry.actorSessionId !== undefined
        ? { actorSessionId: entry.actorSessionId }
        : {}),
      target: entry.target,
      ...(entry.errorCode !== undefined ? { errorCode: entry.errorCode } : {}),
      ...(reqContext
        ? {
            requestId: reqContext.requestId,
            correlationId: reqContext.correlationId,
          }
        : {}),
      ...(reqContext?.traceparent !== undefined
        ? { traceparent: reqContext.traceparent }
        : {}),
    });
  }

  logEvent(
    level: StructuredLogLevel,
    event: string,
    payload: Record<string, unknown> = {},
    context?: string,
  ): void {
    const reqContext = getRequestContext();
    this.writeRecord(level, {
      ...(context ? { context } : {}),
      event,
      ...(reqContext
        ? {
            requestId: reqContext.requestId,
            correlationId: reqContext.correlationId,
            ...(reqContext.traceparent !== undefined
              ? { traceparent: reqContext.traceparent }
              : {}),
            ...(reqContext.accountId !== undefined
              ? { accountId: reqContext.accountId }
              : {}),
          }
        : {}),
      ...payload,
    });
  }

  private emitFromNest(
    level: StructuredLogLevel,
    message: unknown,
    context?: string,
    extra: Record<string, unknown> = {},
  ): void {
    const reqContext = getRequestContext();
    const parsed = tryParseStructuredPayload(message);

    if (parsed) {
      if (parsed['event'] === 'execution_result_dlq') {
        const classification =
          typeof parsed['classification'] === 'string'
            ? parsed['classification']
            : 'unknown';
        this.metrics?.recordResultConsumerFailure(classification);
      }

      this.writeRecord(level, {
        ...(context ? { context } : {}),
        ...(reqContext
          ? {
              requestId: reqContext.requestId,
              correlationId: reqContext.correlationId,
              ...(reqContext.traceparent !== undefined
                ? { traceparent: reqContext.traceparent }
                : {}),
              ...(reqContext.accountId !== undefined
                ? { accountId: reqContext.accountId }
                : {}),
            }
          : {}),
        ...parsed,
        ...extra,
      });
      return;
    }

    const messageValue =
      typeof message === 'string' ? redactString(message) : message;

    this.writeRecord(level, {
      ...(context ? { context } : {}),
      ...(reqContext
        ? {
            requestId: reqContext.requestId,
            correlationId: reqContext.correlationId,
            ...(reqContext.traceparent !== undefined
              ? { traceparent: reqContext.traceparent }
              : {}),
            ...(reqContext.accountId !== undefined
              ? { accountId: reqContext.accountId }
              : {}),
          }
        : {}),
      message: messageValue,
      ...extra,
    });
  }

  private writeRecord(
    level: StructuredLogLevel,
    record: Record<string, unknown>,
  ): void {
    if (LOG_LEVEL_WEIGHT[level] < this.minLevelWeight) {
      return;
    }
    const payload = redactSensitiveData({
      timestamp: new Date().toISOString(),
      level,
      ...record,
    });
    this.writer(level, JSON.stringify(payload));
  }
}

function resolveConfiguredLogLevel(
  configService?: ConfigService,
): LogLevelSetting {
  if (configService) {
    try {
      const configured =
        getApplicationConfig(configService).observability?.logLevel;
      if (configured) return configured;
    } catch {
      // Fallback to env when ConfigService is a minimal mock in unit tests.
    }
  }
  const raw = process.env['LOG_LEVEL']?.trim().toLowerCase();
  if (
    raw === 'debug' ||
    raw === 'verbose' ||
    raw === 'info' ||
    raw === 'warn' ||
    raw === 'error'
  ) {
    return raw;
  }
  return 'info';
}

function tryParseStructuredPayload(
  message: unknown,
): Record<string, unknown> | null {
  if (
    typeof message === 'object' &&
    message !== null &&
    !Array.isArray(message)
  ) {
    return message as Record<string, unknown>;
  }
  if (typeof message !== 'string') {
    return null;
  }
  const trimmed = message.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}
