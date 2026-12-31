import type {
  ApplicationConfig,
  EmailConfig,
  EmailProvider,
  KafkaSaslConfig,
  KafkaSaslMechanism,
  KafkaTlsConfig,
  LogLevelSetting,
  NodeEnvironment,
} from './application-config';
import { API_PREFIX } from '../common/http/http.constants';

const MAX_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_WEB_ORIGIN = 'http://localhost:3001';
const VALID_LOG_LEVELS = new Set<LogLevelSetting>([
  'debug',
  'verbose',
  'info',
  'warn',
  'error',
]);
const VALID_EMAIL_PROVIDERS = new Set<EmailProvider>([
  'disabled',
  'console',
  'smtp',
  'ses',
]);
const DEFAULT_EMAIL_FROM = 'noreply@stack-atlas.local';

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

function parseOrigins(
  value: unknown,
  environment: NodeEnvironment,
  allowInsecureLocalOrigins: boolean,
): string[] {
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

    const isLocalLoopback =
      parsedOrigin.hostname === 'localhost' ||
      parsedOrigin.hostname === '127.0.0.1';
    const insecureDisallowed =
      environment === 'production' &&
      parsedOrigin.protocol !== 'https:' &&
      !(allowInsecureLocalOrigins && isLocalLoopback);

    if (
      !['http:', 'https:'].includes(parsedOrigin.protocol) ||
      parsedOrigin.origin !== origin ||
      insecureDisallowed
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

function parseTrustProxy(value: unknown): boolean | number | string {
  if (value === undefined) return false;
  const raw = String(value).trim();
  if (raw.length === 0 || raw.toLowerCase() === 'false') return false;
  if (raw.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (hops >= 0 && hops <= 10) return hops;
  }
  if (raw.length <= 128 && !/[\u0000-\u001f\u007f]/.test(raw)) {
    return raw;
  }
  throw new Error(
    'TRUST_PROXY must be a boolean, hop count (0-10), or subnet specifier.',
  );
}

function parseOptionalRedisUrl(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const raw = String(value).trim();
  if (raw.length === 0) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('REDIS_URL must be a valid redis:// or rediss:// URL.');
  }
  if (!['redis:', 'rediss:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('REDIS_URL must be a valid redis:// or rediss:// URL.');
  }
  return raw;
}

function parseLogLevel(value: unknown): LogLevelSetting {
  if (value === undefined) return 'info';
  const normalized = String(value).trim().toLowerCase() as LogLevelSetting;
  if (!VALID_LOG_LEVELS.has(normalized)) {
    throw new Error('LOG_LEVEL must be debug, verbose, info, warn, or error.');
  }
  return normalized;
}

function parseKafkaSasl(
  values: Record<string, unknown>,
): KafkaSaslConfig | undefined {
  const rawMechanism = values['KAFKA_SASL_MECHANISM'];
  if (rawMechanism === undefined || String(rawMechanism).trim().length === 0) {
    return undefined;
  }
  const normalized = String(rawMechanism)
    .trim()
    .toLowerCase() as KafkaSaslMechanism;
  if (
    normalized !== 'plain' &&
    normalized !== 'scram-sha-256' &&
    normalized !== 'scram-sha-512'
  ) {
    throw new Error(
      'KAFKA_SASL_MECHANISM must be plain, scram-sha-256, or scram-sha-512.',
    );
  }
  const username = String(values['KAFKA_SASL_USERNAME'] ?? '').trim();
  const password = String(values['KAFKA_SASL_PASSWORD'] ?? '');
  if (!username || !password) {
    throw new Error(
      'KAFKA_SASL_USERNAME and KAFKA_SASL_PASSWORD are required when KAFKA_SASL_MECHANISM is set.',
    );
  }
  return { mechanism: normalized, username, password };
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

function optionalTrimmed(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseEmailProvider(value: unknown): EmailProvider {
  const trimmed = optionalTrimmed(value);
  if (!trimmed) return 'console';
  const normalized = trimmed.toLowerCase() as EmailProvider;
  if (!VALID_EMAIL_PROVIDERS.has(normalized)) {
    throw new Error('EMAIL_PROVIDER must be disabled, console, smtp, or ses.');
  }
  return normalized;
}

function parseEmailFrom(value: unknown): string {
  const trimmed = optionalTrimmed(value) ?? DEFAULT_EMAIL_FROM;
  if (
    trimmed.length > 254 ||
    /[\u0000-\u0020\u007f]/.test(trimmed) ||
    !trimmed.includes('@')
  ) {
    throw new Error('EMAIL_FROM must be a valid email address.');
  }
  return trimmed;
}

function parseOptionalEmailConfig(
  values: Record<string, unknown>,
): EmailConfig {
  const provider = parseEmailProvider(values['EMAIL_PROVIDER']);
  const from = parseEmailFrom(values['EMAIL_FROM']);
  const smtpHost = optionalTrimmed(values['SMTP_HOST']);
  if (
    smtpHost &&
    (smtpHost.length > 255 || /[\u0000-\u0020\u007f]/.test(smtpHost))
  ) {
    throw new Error('SMTP_HOST must be a valid hostname without whitespace.');
  }
  const rawSmtpPort = optionalTrimmed(values['SMTP_PORT']);
  const smtpPort =
    rawSmtpPort !== undefined
      ? parseInteger(rawSmtpPort, 'SMTP_PORT', 587, 1, 65_535)
      : smtpHost
        ? 587
        : undefined;
  const sesRegion = optionalTrimmed(values['SES_REGION']);
  if (sesRegion && !/^[a-z]{2}-[a-z0-9-]+-\d$/.test(sesRegion)) {
    throw new Error(
      'SES_REGION must be a valid AWS region identifier (e.g. us-east-1).',
    );
  }
  return {
    provider,
    from,
    ...(smtpHost ? { smtpHost } : {}),
    ...(smtpPort !== undefined ? { smtpPort } : {}),
    ...(sesRegion ? { sesRegion } : {}),
  };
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
  const sessionCookieSecure =
    values['SESSION_COOKIE_SECURE'] === undefined
      ? nodeEnvironment === 'production'
      : parseBoolean(
          values['SESSION_COOKIE_SECURE'],
          'SESSION_COOKIE_SECURE',
          nodeEnvironment === 'production',
        );
  if (
    (cookieName.startsWith('__Host-') || cookieName.startsWith('__Secure-')) &&
    !sessionCookieSecure
  ) {
    throw new Error(
      'SESSION_COOKIE_NAME with __Host- or __Secure- prefix requires SESSION_COOKIE_SECURE=true.',
    );
  }
  const cookiePath = cookieName.startsWith('__Host-') ? '/' : `/${API_PREFIX}`;

  const ssoEncryptionKey = optionalTrimmed(values['SSO_ENCRYPTION_KEY']);
  if (nodeEnvironment === 'production') {
    if (!ssoEncryptionKey || ssoEncryptionKey.length < 32) {
      throw new Error(
        'SSO_ENCRYPTION_KEY must be configured with at least 32 characters in production.',
      );
    }
  }
  const publicApiBaseUrl = optionalTrimmed(values['PUBLIC_API_BASE_URL']);
  if (publicApiBaseUrl) {
    let parsedPublicUrl: URL;
    try {
      parsedPublicUrl = new URL(publicApiBaseUrl);
    } catch {
      throw new Error('PUBLIC_API_BASE_URL must be a valid HTTP or HTTPS URL.');
    }
    if (!['http:', 'https:'].includes(parsedPublicUrl.protocol)) {
      throw new Error('PUBLIC_API_BASE_URL must use http or https.');
    }
  }

  const allowInsecureLocalOrigins = parseBoolean(
    values['ALLOW_INSECURE_LOCAL_ORIGINS'],
    'ALLOW_INSECURE_LOCAL_ORIGINS',
    false,
  );
  const trustProxy = parseTrustProxy(values['TRUST_PROXY']);
  const openApiDocsEnabled = parseBoolean(
    values['OPENAPI_DOCS_ENABLED'],
    'OPENAPI_DOCS_ENABLED',
    nodeEnvironment !== 'production',
  );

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
  const outboxRelayEnabled = parseBoolean(
    values['OUTBOX_RELAY_ENABLED'],
    'OUTBOX_RELAY_ENABLED',
    true,
  );
  const outboxRelayOnly = parseBoolean(
    values['OUTBOX_RELAY_ONLY'],
    'OUTBOX_RELAY_ONLY',
    false,
  );
  const kafkaTlsEnabled = parseBoolean(
    values['KAFKA_TLS_ENABLED'],
    'KAFKA_TLS_ENABLED',
    false,
  );
  const kafkaTls: KafkaTlsConfig | undefined = kafkaTlsEnabled
    ? {
        enabled: true,
        ...(optionalTrimmed(values['KAFKA_TLS_CA_FILE'])
          ? { caFile: optionalTrimmed(values['KAFKA_TLS_CA_FILE']) }
          : {}),
        rejectUnauthorized: parseBoolean(
          values['KAFKA_TLS_REJECT_UNAUTHORIZED'],
          'KAFKA_TLS_REJECT_UNAUTHORIZED',
          true,
        ),
      }
    : undefined;
  const kafkaSasl = parseKafkaSasl(values);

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
  const publicSearchConfigured =
    values['RATE_LIMIT_PUBLIC_SEARCH_MAX'] !== undefined ||
    values['RATE_LIMIT_PUBLIC_SEARCH_WINDOW_SECONDS'] !== undefined;
  const publicCatalogConfigured =
    values['RATE_LIMIT_PUBLIC_CATALOG_MAX'] !== undefined ||
    values['RATE_LIMIT_PUBLIC_CATALOG_WINDOW_SECONDS'] !== undefined;
  const redisUrl = parseOptionalRedisUrl(values['REDIS_URL']);
  const logLevel = parseLogLevel(values['LOG_LEVEL']);
  const metricsBearerToken = optionalTrimmed(values['METRICS_BEARER_TOKEN']);
  const emailConfig = parseOptionalEmailConfig(values);

  const application: ApplicationConfig = {
    environment: nodeEnvironment,
    port,
    database: {
      url: databaseUrl,
      poolMax,
    },
    http: {
      apiPrefix: API_PREFIX,
      corsOrigins: parseOrigins(
        values['CORS_ORIGINS'],
        nodeEnvironment,
        allowInsecureLocalOrigins,
      ),
      trustProxy,
      openApiDocsEnabled,
    },
    session: {
      cookieName,
      cookiePath,
      ttlSeconds,
      secure: sessionCookieSecure,
    },
    kafka: {
      brokers: kafkaBrokers,
      clientId: kafkaClientId,
      consumerGroupId: kafkaConsumerGroupId,
      outboxPollIntervalMs: kafkaOutboxPollIntervalMs,
      outboxBatchSize: kafkaOutboxBatchSize,
      ...(values['OUTBOX_RELAY_ENABLED'] !== undefined
        ? { outboxRelayEnabled }
        : {}),
      ...(values['OUTBOX_RELAY_ONLY'] !== undefined ? { outboxRelayOnly } : {}),
      ...(kafkaTls ? { tls: kafkaTls } : {}),
      ...(kafkaSasl ? { sasl: kafkaSasl } : {}),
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
      ...(publicSearchConfigured
        ? {
            publicSearch: {
              maxRequests: parseInteger(
                values['RATE_LIMIT_PUBLIC_SEARCH_MAX'],
                'RATE_LIMIT_PUBLIC_SEARCH_MAX',
                nodeEnvironment === 'test' ? 500 : 60,
                1,
                10_000,
              ),
              windowSeconds: parseInteger(
                values['RATE_LIMIT_PUBLIC_SEARCH_WINDOW_SECONDS'],
                'RATE_LIMIT_PUBLIC_SEARCH_WINDOW_SECONDS',
                60,
                1,
                86_400,
              ),
            },
          }
        : {}),
      ...(publicCatalogConfigured
        ? {
            publicCatalog: {
              maxRequests: parseInteger(
                values['RATE_LIMIT_PUBLIC_CATALOG_MAX'],
                'RATE_LIMIT_PUBLIC_CATALOG_MAX',
                nodeEnvironment === 'test' ? 500 : 120,
                1,
                10_000,
              ),
              windowSeconds: parseInteger(
                values['RATE_LIMIT_PUBLIC_CATALOG_WINDOW_SECONDS'],
                'RATE_LIMIT_PUBLIC_CATALOG_WINDOW_SECONDS',
                60,
                1,
                86_400,
              ),
            },
          }
        : {}),
      ...(redisUrl ? { redisUrl } : {}),
    },
    observability: {
      logLevel,
      ...(metricsBearerToken ? { metricsBearerToken } : {}),
    },
    enterprise: {
      ...(optionalTrimmed(values['STRIPE_WEBHOOK_SECRET'])
        ? {
            stripeWebhookSecret: optionalTrimmed(
              values['STRIPE_WEBHOOK_SECRET'],
            ),
          }
        : {}),
      ...(ssoEncryptionKey ? { ssoEncryptionKey } : {}),
      ...(publicApiBaseUrl ? { publicApiBaseUrl } : {}),
      ...(optionalTrimmed(values['AI_COPILOT_ENDPOINT'])
        ? { aiCopilotEndpoint: optionalTrimmed(values['AI_COPILOT_ENDPOINT']) }
        : {}),
      ...(optionalTrimmed(values['AI_COPILOT_API_KEY'])
        ? { aiCopilotApiKey: optionalTrimmed(values['AI_COPILOT_API_KEY']) }
        : {}),
    },
    email: emailConfig,
  };

  return { ...values, application };
}
