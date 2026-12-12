import type { ConfigService } from '@nestjs/config';

export type NodeEnvironment = 'development' | 'test' | 'production';

export interface KafkaExecutionConfig {
  brokers: string[];
  clientId: string;
  consumerGroupId: string;
  outboxPollIntervalMs: number;
  outboxBatchSize: number;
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
  };
  session: {
    cookieName: string;
    cookiePath: string;
    ttlSeconds: number;
    secure: boolean;
  };
  kafka: KafkaExecutionConfig;
  rateLimit?: RateLimitConfig;
}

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
