import type { ApplicationConfig, NodeEnvironment } from './application-config';
import { API_PREFIX } from '../common/http/http.constants';

const MAX_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_WEB_ORIGIN = 'http://localhost:3001';

function isNodeEnvironment(value: string): value is NodeEnvironment {
  return value === 'development' || value === 'test' || value === 'production';
}

function parseInteger(
  value: unknown,
  name: string,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number {
  const raw = value === undefined ? String(defaultValue) : String(value);
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }
  return parsed;
}

function parseOrigins(value: unknown, environment: NodeEnvironment): string[] {
  const raw = value === undefined ? DEFAULT_WEB_ORIGIN : String(value);
  const origins = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of origins) {
    if (origin === '*') {
      throw new Error(
        'CORS_ORIGINS must contain exact HTTP or HTTPS origins, using HTTPS in production.',
      );
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new Error('CORS_ORIGINS must contain valid origin URLs.');
    }

    if (
      !['http:', 'https:'].includes(parsedOrigin.protocol) ||
      parsedOrigin.origin !== origin ||
      (environment === 'production' && parsedOrigin.protocol !== 'https:')
    ) {
      throw new Error(
        'CORS_ORIGINS must contain exact HTTP or HTTPS origins, using HTTPS in production.',
      );
    }
  }

  return [...new Set(origins)];
}

function parseKafkaBrokers(value: unknown): string[] {
  if (value === undefined) return [];
  const raw = String(value).trim();
  if (raw.length === 0) return [];
  const brokers = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const broker of brokers) {
    if (broker.length > 255 || /[\u0000-\u0020\u007f]/.test(broker)) {
      throw new Error(
        'KAFKA_BROKERS must be a comma-separated list of host:port broker addresses.',
      );
    }
  }
  return [...new Set(brokers)];
}

function parseBoolean(
  value: unknown,
  name: string,
  defaultValue: boolean,
): boolean {
  if (value === undefined) return defaultValue;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`${name} must be true or false.`);
}

function parseBoundedSetting(
  value: unknown,
  name: string,
  defaultValue: string,
  maxLength: number,
): string {
  const raw = value === undefined ? defaultValue : String(value).trim();
  if (
    raw.length === 0 ||
    raw.length > maxLength ||
    /[\u0000-\u0020\u007f]/.test(raw)
  ) {
    throw new Error(
      `${name} must be a non-empty string of at most ${maxLength} characters without whitespace.`,
    );
  }
  return raw;
}

export function validateEnvironment(
  values: Record<string, unknown>,
): Record<string, unknown> {
  const environment = String(values['NODE_ENV'] ?? 'development');
  if (!isNodeEnvironment(environment)) {
    throw new Error('NODE_ENV must be development, test, or production.');
  }
  const nodeEnvironment = environment;

  const databaseUrl = String(values['DATABASE_URL'] ?? '');
  let parsedDatabaseUrl: URL;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (
    !['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol) ||
    !parsedDatabaseUrl.hostname ||
    parsedDatabaseUrl.pathname.length < 2
  ) {
    throw new Error(
      'DATABASE_URL must be a PostgreSQL URL with a host and database name.',
    );
  }

  const port = parseInteger(values['PORT'], 'PORT', 3000, 1, 65_535);
  const poolMax = parseInteger(
    values['DB_POOL_MAX'],
    'DB_POOL_MAX',
    10,
    1,
    100,
  );
  const ttlSeconds = parseInteger(
    values['SESSION_TTL_SECONDS'],
    'SESSION_TTL_SECONDS',
    7 * 24 * 60 * 60,
    1,
    MAX_SESSION_TTL_SECONDS,
  );
  const cookieName = String(
    values['SESSION_COOKIE_NAME'] ?? 'stack_atlas_session',
  );
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(cookieName)) {
    throw new Error('SESSION_COOKIE_NAME must be a valid cookie name.');
  }

  const kafkaBrokers = parseKafkaBrokers(values['KAFKA_BROKERS']);
  const kafkaClientId = parseBoundedSetting(
    values['KAFKA_CLIENT_ID'],
    'KAFKA_CLIENT_ID',
    'stack-atlas-api',
    128,
  );
  const kafkaConsumerGroupId = parseBoundedSetting(
    values['KAFKA_CONSUMER_GROUP_ID'],
    'KAFKA_CONSUMER_GROUP_ID',
    'stack-atlas-api-execution-results',
    128,
  );
  const kafkaOutboxPollIntervalMs = parseInteger(
    values['KAFKA_OUTBOX_POLL_INTERVAL_MS'],
    'KAFKA_OUTBOX_POLL_INTERVAL_MS',
    1_000,
    100,
    60_000,
  );
  const kafkaOutboxBatchSize = parseInteger(
    values['KAFKA_OUTBOX_BATCH_SIZE'],
    'KAFKA_OUTBOX_BATCH_SIZE',
    20,
    1,
    100,
  );

  const defaultRateLimitMax = nodeEnvironment === 'test' ? 200 : 10;
  const defaultSubmissionRateLimitMax = nodeEnvironment === 'test' ? 200 : 30;
  const rateLimitEnabled = parseBoolean(
    values['RATE_LIMIT_ENABLED'],
    'RATE_LIMIT_ENABLED',
    true,
  );
  const rateLimitMaxTrackedKeys = parseInteger(
    values['RATE_LIMIT_MAX_KEYS'],
    'RATE_LIMIT_MAX_KEYS',
    10_000,
    10,
    1_000_000,
  );
  const accountCreateMaxRequests = parseInteger(
    values['RATE_LIMIT_ACCOUNT_CREATE_MAX'],
    'RATE_LIMIT_ACCOUNT_CREATE_MAX',
    defaultRateLimitMax,
    1,
    10_000,
  );
  const accountCreateWindowSeconds = parseInteger(
    values['RATE_LIMIT_ACCOUNT_CREATE_WINDOW_SECONDS'],
    'RATE_LIMIT_ACCOUNT_CREATE_WINDOW_SECONDS',
    60,
    1,
    86_400,
  );
  const authLoginMaxRequests = parseInteger(
    values['RATE_LIMIT_AUTH_LOGIN_MAX'],
    'RATE_LIMIT_AUTH_LOGIN_MAX',
    defaultRateLimitMax,
    1,
    10_000,
  );
  const authLoginWindowSeconds = parseInteger(
    values['RATE_LIMIT_AUTH_LOGIN_WINDOW_SECONDS'],
    'RATE_LIMIT_AUTH_LOGIN_WINDOW_SECONDS',
    60,
    1,
    86_400,
  );
  const submissionCreateMaxRequests = parseInteger(
    values['RATE_LIMIT_SUBMISSION_CREATE_MAX'],
    'RATE_LIMIT_SUBMISSION_CREATE_MAX',
    defaultSubmissionRateLimitMax,
    1,
    10_000,
  );
  const submissionCreateWindowSeconds = parseInteger(
    values['RATE_LIMIT_SUBMISSION_CREATE_WINDOW_SECONDS'],
    'RATE_LIMIT_SUBMISSION_CREATE_WINDOW_SECONDS',
    60,
    1,
    86_400,
  );

  const application: ApplicationConfig = {
    environment: nodeEnvironment,
    port,
    database: {
      url: databaseUrl,
      poolMax,
    },
    http: {
      apiPrefix: API_PREFIX,
      corsOrigins: parseOrigins(values['CORS_ORIGINS'], nodeEnvironment),
    },
    session: {
      cookieName,
      cookiePath: `/${API_PREFIX}`,
      ttlSeconds,
      secure: nodeEnvironment === 'production',
    },
    kafka: {
      brokers: kafkaBrokers,
      clientId: kafkaClientId,
      consumerGroupId: kafkaConsumerGroupId,
      outboxPollIntervalMs: kafkaOutboxPollIntervalMs,
      outboxBatchSize: kafkaOutboxBatchSize,
    },
    rateLimit: {
      enabled: rateLimitEnabled,
      maxTrackedKeys: rateLimitMaxTrackedKeys,
      accountCreate: {
        maxRequests: accountCreateMaxRequests,
        windowSeconds: accountCreateWindowSeconds,
      },
      authLogin: {
        maxRequests: authLoginMaxRequests,
        windowSeconds: authLoginWindowSeconds,
      },
      submissionCreate: {
        maxRequests: submissionCreateMaxRequests,
        windowSeconds: submissionCreateWindowSeconds,
      },
    },
  };

  return { ...values, application };
}
