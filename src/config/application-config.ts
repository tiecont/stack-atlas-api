import type { ConfigService } from '@nestjs/config';

export type NodeEnvironment = 'development' | 'test' | 'production';
export type LogLevelSetting = 'debug' | 'verbose' | 'info' | 'warn' | 'error';
export type KafkaSaslMechanism = 'plain' | 'scram-sha-256' | 'scram-sha-512';
export type EmailProvider = 'disabled' | 'console' | 'smtp' | 'ses';

export interface EmailConfig {
  provider: EmailProvider;
  from: string;
  smtpHost?: string;
  smtpPort?: number;
  sesRegion?: string;
}

export interface KafkaTlsConfig {
  enabled: boolean;
  caFile?: string;
  rejectUnauthorized: boolean;
}

export interface KafkaSaslConfig {
  mechanism: KafkaSaslMechanism;
  username: string;
  password: string;
}

export interface KafkaExecutionConfig {
  brokers: string[];
  clientId: string;
  consumerGroupId: string;
  outboxPollIntervalMs: number;
  outboxBatchSize: number;
  outboxRelayEnabled?: boolean;
  outboxRelayOnly?: boolean;
  tls?: KafkaTlsConfig;
  sasl?: KafkaSaslConfig;
}

export interface RateLimitRuleConfig {
  maxRequests: number;
  windowSeconds: number;
}

export interface RateLimitConfig {
  enabled: boolean;
  maxTrackedKeys: number;
  accountCreate: RateLimitRuleConfig;
  authLogin: RateLimitRuleConfig;
  submissionCreate: RateLimitRuleConfig;
  publicSearch?: RateLimitRuleConfig;
  publicCatalog?: RateLimitRuleConfig;
  redisUrl?: string;
}

export interface ApplicationConfig {
  environment: NodeEnvironment;
  port: number;
  database: {
    url: string;
    poolMax: number;
  };
  http: {
    apiPrefix: string;
    corsOrigins: string[];
    trustProxy?: boolean | number | string;
    openApiDocsEnabled?: boolean;
  };
  session: {
    cookieName: string;
    cookiePath: string;
    ttlSeconds: number;
    secure: boolean;
  };
  kafka: KafkaExecutionConfig;
  rateLimit?: RateLimitConfig;
  observability?: {
    logLevel: LogLevelSetting;
    metricsBearerToken?: string;
  };
  enterprise?: {
    stripeWebhookSecret?: string;
    ssoEncryptionKey?: string;
    publicApiBaseUrl?: string;
    aiCopilotEndpoint?: string;
    aiCopilotApiKey?: string;
  };
  email?: EmailConfig;
}

export const DEFAULT_PUBLIC_SEARCH_RATE_LIMIT: RateLimitRuleConfig = {
  maxRequests: 60,
  windowSeconds: 60,
};

export const DEFAULT_PUBLIC_CATALOG_RATE_LIMIT: RateLimitRuleConfig = {
  maxRequests: 120,
  windowSeconds: 60,
};

export const DEFAULT_RATE_LIMIT_CONFIG: RateLimitConfig = {
  enabled: true,
  maxTrackedKeys: 10_000,
  accountCreate: { maxRequests: 10, windowSeconds: 60 },
  authLogin: { maxRequests: 10, windowSeconds: 60 },
  submissionCreate: { maxRequests: 30, windowSeconds: 60 },
};

export function getApplicationConfig(config: ConfigService): ApplicationConfig {
  return config.getOrThrow<ApplicationConfig>('application');
}

export function getRateLimitConfig(config: ConfigService): RateLimitConfig {
  return getApplicationConfig(config).rateLimit ?? DEFAULT_RATE_LIMIT_CONFIG;
}
