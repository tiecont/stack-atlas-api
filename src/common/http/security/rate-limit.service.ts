import {
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DEFAULT_RATE_LIMIT_CONFIG,
  getRateLimitConfig,
  type RateLimitRuleConfig,
} from '../../../config/application-config';
import { MetricsService } from '../../observability/metrics.service';
import { RedisRateLimitStore } from './redis-rate-limit-store';

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetEpochSeconds: number;
}

interface RateLimitBucket {
  timestamps: number[];
  expiresAtMs: number;
}

const INCREMENTAL_SWEEP_BUDGET = 8;

/** Sliding-window rate limiter with optional Redis distributed backend and bounded-LRU fallback. */
@Injectable()
export class RateLimitService implements OnModuleDestroy {
  private readonly logger = new Logger(RateLimitService.name);
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly maxTrackedKeys: number;
  private readonly redisStore: RedisRateLimitStore | null;

  constructor(
    @Optional() configService?: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    const config = configService
      ? getRateLimitConfig(configService)
      : DEFAULT_RATE_LIMIT_CONFIG;
    this.maxTrackedKeys = config.maxTrackedKeys;
    this.redisStore = config.redisUrl
      ? new RedisRateLimitStore(config.redisUrl)
      : null;
  }

  onModuleDestroy(): void {
    this.redisStore?.destroy();
  }

  isDistributed(): boolean {
    return this.redisStore !== null;
  }

  async consumeAsync(
    key: string,
    rule: RateLimitRuleConfig,
    nowMs = Date.now(),
  ): Promise<RateLimitDecision> {
    if (this.redisStore) {
      try {
        return await this.redisStore.consume(key, rule, nowMs);
      } catch (error) {
        this.metrics?.recordRateLimitFallback();
        this.logger.warn(
          `Redis rate limiter unavailable, falling back to local LRU: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
    return this.consume(key, rule, nowMs);
  }

  consume(
    key: string,
    rule: RateLimitRuleConfig,
    nowMs = Date.now(),
  ): RateLimitDecision {
    this.sweepExpiredPrefix(nowMs);

    const windowMs = Math.max(1, rule.windowSeconds) * 1000;
    const cutoffMs = nowMs - windowMs;
    const existing = this.buckets.get(key);
    const bucket: RateLimitBucket = existing ?? {
      timestamps: [],
      expiresAtMs: nowMs + windowMs,
    };

    if (existing) {
      // Refresh insertion order for LRU tracking.
      this.buckets.delete(key);
    } else if (this.buckets.size >= this.maxTrackedKeys) {
      this.evictForCapacity(nowMs);
    }

    while (bucket.timestamps.length > 0 && bucket.timestamps[0]! <= cutoffMs) {
      bucket.timestamps.shift();
    }

    if (bucket.timestamps.length >= rule.maxRequests) {
      const oldestTimestampMs = bucket.timestamps[0] ?? nowMs;
      const newestTimestampMs =
        bucket.timestamps[bucket.timestamps.length - 1] ?? nowMs;
      const resetMs = oldestTimestampMs + windowMs;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((resetMs - nowMs) / 1000),
      );
      bucket.expiresAtMs = newestTimestampMs + windowMs;
      this.buckets.set(key, bucket);

      return {
        allowed: false,
        limit: rule.maxRequests,
        remaining: 0,
        retryAfterSeconds,
        resetEpochSeconds: Math.ceil(resetMs / 1000),
      };
    }

    bucket.timestamps.push(nowMs);
    const oldestTimestampMs = bucket.timestamps[0] ?? nowMs;
    const resetMs = oldestTimestampMs + windowMs;
    bucket.expiresAtMs = nowMs + windowMs;
    this.buckets.set(key, bucket);

    return {
      allowed: true,
      limit: rule.maxRequests,
      remaining: Math.max(0, rule.maxRequests - bucket.timestamps.length),
      retryAfterSeconds: 0,
      resetEpochSeconds: Math.ceil(resetMs / 1000),
    };
  }

  trackedKeyCount(): number {
    return this.buckets.size;
  }

  reset(): void {
    this.buckets.clear();
  }

  private sweepExpiredPrefix(nowMs: number): void {
    let inspected = 0;
    for (const [key, bucket] of this.buckets.entries()) {
      if (inspected >= INCREMENTAL_SWEEP_BUDGET) {
        break;
      }
      inspected += 1;
      if (bucket.expiresAtMs <= nowMs) {
        this.buckets.delete(key);
      }
    }
  }

  private evictForCapacity(nowMs: number): void {
    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.expiresAtMs <= nowMs) {
        this.buckets.delete(key);
      }
    }
    while (this.buckets.size >= this.maxTrackedKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }
  }
}
