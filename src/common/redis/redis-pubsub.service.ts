import { EventEmitter } from 'node:events';
import net from 'node:net';
import tls from 'node:tls';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { encodeRespCommand } from '../http/security/redis-rate-limit-store';
import { MetricsService } from '../observability/metrics.service';
import { getApplicationConfig } from '../../config/application-config';

type MessageListener = (message: string, channel: string) => void;

interface PendingCommand {
  expectedFrames: number;
  resolve: (frames: unknown[]) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 1_500;
const RECONNECT_DELAY_MS = 2_000;

/**
 * Zero-dependency RESP2 TCP/TLS Redis Pub/Sub & slot coordinator with automatic
 * in-memory fallback when `REDIS_URL` is unset or temporarily unavailable.
 * Maintains separate Publish/Command and Subscribe connections per Redis protocol spec.
 */
@Injectable()
export class RedisPubSubService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisPubSubService.name);
  private readonly localEmitter = new EventEmitter();
  private readonly channelSubscribers = new Map<string, Set<MessageListener>>();
  private readonly redisConfig: {
    host: string;
    port: number;
    useTls: boolean;
    username?: string;
    password?: string;
    db?: number;
  } | null;

  private pubSocket: net.Socket | tls.TLSSocket | null = null;
  private pubReady = false;
  private pubConnecting: Promise<void> | null = null;
  private pubBuffer = Buffer.alloc(0);
  private readonly pubQueue: PendingCommand[] = [];

  private subSocket: net.Socket | tls.TLSSocket | null = null;
  private subReady = false;
  private subConnecting: Promise<void> | null = null;
  private subBuffer = Buffer.alloc(0);
  private subReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly subscribedChannels = new Set<string>();
  private readonly subRequestedChannels = new Set<string>();
  private readonly pendingSubAckWaiters = new Map<string, Array<() => void>>();
  private destroyed = false;

  constructor(
    @Optional()
    @Inject(ConfigService)
    configService?: ConfigService,
    @Optional()
    @Inject(MetricsService)
    private readonly metrics?: MetricsService,
  ) {
    this.localEmitter.setMaxListeners(1_000);
    let redisUrl: string | undefined;
    if (configService) {
      try {
        redisUrl = getApplicationConfig(configService).rateLimit?.redisUrl;
      } catch {
        redisUrl = undefined;
      }
    }
    this.redisConfig = redisUrl ? parseRedisUrl(redisUrl) : null;
  }

  isRedisConfigured(): boolean {
    return this.redisConfig !== null;
  }

  /**
   * Publishes a payload to a channel across all API pods via Redis Pub/Sub,
   * or locally via EventEmitter when `REDIS_URL` is unset.
   */
  async publish(channel: string, payload: string): Promise<void> {
    if (!this.redisConfig) {
      this.dispatchToLocalListeners(channel, payload);
      return;
    }

    try {
      await this.sendPubCommand(['PUBLISH', channel, payload]);
    } catch (error) {
      this.metrics?.recordSseRedisFanoutFailure();
      this.logger.warn(
        `Redis PUBLISH failed on channel ${channel}; falling back to local pod dispatch: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      this.dispatchToLocalListeners(channel, payload);
    }
  }

  /**
   * Subscribes a listener to a channel. Returns an idempotent unsubscribe callback.
   * When Redis is configured, issues `SUBSCRIBE` on the dedicated subscriber socket.
   */
  subscribe(channel: string, listener: MessageListener): () => void {
    let listeners = this.channelSubscribers.get(channel);
    const isFirstForChannel = !listeners || listeners.size === 0;
    if (!listeners) {
      listeners = new Set<MessageListener>();
      this.channelSubscribers.set(channel, listeners);
    }
    listeners.add(listener);

    if (this.redisConfig && isFirstForChannel) {
      void this.ensureSubscribed(channel).catch((error: unknown) => {
        this.metrics?.recordSseRedisFanoutFailure();
        this.logger.warn(
          `Redis SUBSCRIBE failed on channel ${channel}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      });
    }

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      const set = this.channelSubscribers.get(channel);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) {
        this.channelSubscribers.delete(channel);
        this.subscribedChannels.delete(channel);
        this.subRequestedChannels.delete(channel);
        this.resolveSubAckWaiters(channel);
        if (
          this.redisConfig &&
          this.subReady &&
          this.subSocket &&
          !this.subSocket.destroyed
        ) {
          this.subSocket.write(encodeRespCommand(['UNSUBSCRIBE', channel]));
        }
      }
    };
  }

  /**
   * Subscribes to `channel` and awaits the Redis `SUBSCRIBE` ACK frame before
   * resolving (eliminating cold-pod race between DB snapshot and live SSE events, `P2-2`).
   * Resolves immediately when `REDIS_URL` is unset (in-memory mode).
   */
  async subscribeReady(
    channel: string,
    listener: MessageListener,
    timeoutMs = 1_000,
  ): Promise<() => void> {
    const unsubscribe = this.subscribe(channel, listener);
    if (!this.redisConfig || this.subscribedChannels.has(channel)) {
      return unsubscribe;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      timer.unref?.();

      const waiters = this.pendingSubAckWaiters.get(channel) ?? [];
      waiters.push(done);
      this.pendingSubAckWaiters.set(channel, waiters);

      if (this.subscribedChannels.has(channel)) {
        done();
      }
    });

    return unsubscribe;
  }

  /**
   * Distributed SSE slot reservation via Redis ZSET with automatic TTL pruning
   * (`stack_atlas:sse:slots:<accountId>`). Returns `null` when Redis is unconfigured
   * or unavailable so callers seamlessly fall back to local slot tracking.
   */
  async acquireDistributedSlot(
    key: string,
    slotId: string,
    maxConcurrent: number,
    ttlMs = 150_000,
  ): Promise<boolean | null> {
    if (!this.redisConfig) return null;
    const nowMs = Date.now();
    const cutoff = nowMs - ttlMs;
    try {
      const lua = `
        local key = KEYS[1]
        local cutoff = tonumber(ARGV[1])
        local now_ms = tonumber(ARGV[2])
        local max_slots = tonumber(ARGV[3])
        local member = ARGV[4]
        local ttl_ms = tonumber(ARGV[5])
        redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
        local count = redis.call('ZCARD', key)
        if count >= max_slots then
          return 0
        end
        redis.call('ZADD', key, now_ms, member)
        redis.call('PEXPIRE', key, ttl_ms)
        return 1
      `;
      const res = await this.sendPubCommand([
        'EVAL',
        lua,
        '1',
        key,
        String(cutoff),
        String(nowMs),
        String(maxConcurrent),
        slotId,
        String(ttlMs),
      ]);
      return Number(res) === 1;
    } catch {
      this.metrics?.recordSseRedisFanoutFailure();
      return null;
    }
  }

  async releaseDistributedSlot(key: string, slotId: string): Promise<void> {
    if (!this.redisConfig) return;
    try {
      await this.sendPubCommand(['ZREM', key, slotId]);
    } catch {
      // Best-effort cleanup; TTL expires stale slots automatically.
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.subReconnectTimer) {
      clearTimeout(this.subReconnectTimer);
      this.subReconnectTimer = null;
    }
    this.resetPubConnection(new Error('RedisPubSubService shutting down.'));
    this.resetSubConnection(false);
    this.channelSubscribers.clear();
    for (const channel of [...this.pendingSubAckWaiters.keys()]) {
      this.resolveSubAckWaiters(channel);
    }
  }

  private resolveSubAckWaiters(channel: string): void {
    const waiters = this.pendingSubAckWaiters.get(channel);
    if (!waiters) return;
    this.pendingSubAckWaiters.delete(channel);
    for (const done of waiters) {
      done();
    }
  }

  private dispatchToLocalListeners(channel: string, payload: string): void {
    const listeners = this.channelSubscribers.get(channel);
    if (!listeners || listeners.size === 0) return;
    for (const listener of [...listeners]) {
      try {
        listener(payload, channel);
      } catch (error) {
        this.logger.warn(
          `SSE listener error on ${channel}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
  }

  private async ensureSubscribed(channel: string): Promise<void> {
    await this.ensureSubConnected();
    if (
      this.subSocket &&
      !this.subSocket.destroyed &&
      this.channelSubscribers.has(channel) &&
      !this.subRequestedChannels.has(channel)
    ) {
      this.subRequestedChannels.add(channel);
      this.subSocket.write(encodeRespCommand(['SUBSCRIBE', channel]));
    }
  }

  private async sendPubCommand(command: string[]): Promise<unknown> {
    await this.ensurePubConnected();
    const frames = await this.sendPubCommands([command]);
    return frames[0];
  }

  private ensurePubConnected(): Promise<void> {
    if (this.pubReady && this.pubSocket && !this.pubSocket.destroyed) {
      return Promise.resolve();
    }
    if (this.pubConnecting) return this.pubConnecting;
    const cfg = this.redisConfig;
    if (!cfg) return Promise.reject(new Error('REDIS_URL is not configured.'));

    this.pubConnecting = new Promise<void>((resolve, reject) => {
      const socket = openRedisSocket(cfg);
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(new Error('Redis publish socket timed out.'));
        }
      }, DEFAULT_COMMAND_TIMEOUT_MS);
      timer.unref?.();

      const onConnect = () => {
        this.pubSocket = socket;
        this.pubBuffer = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => this.handlePubData(chunk));
        socket.on('close', () =>
          this.resetPubConnection(new Error('Redis publish socket closed.')),
        );
        socket.on('end', () =>
          this.resetPubConnection(new Error('Redis publish socket ended.')),
        );

        const initCmds = buildAuthSelectCommands(cfg);
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.pubReady = true;
          resolve();
        };
        if (initCmds.length === 0) {
          finish();
          return;
        }
        this.sendPubCommands(initCmds).then(
          () => finish(),
          (err: unknown) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              this.resetPubConnection(
                err instanceof Error
                  ? err
                  : new Error('Redis publish auth failed.'),
              );
              reject(err);
            }
          },
        );
      };

      socket.once(cfg.useTls ? 'secureConnect' : 'connect', onConnect);
      socket.on('error', (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          reject(error);
          return;
        }
        this.resetPubConnection(error);
      });
    }).finally(() => {
      this.pubConnecting = null;
    });

    return this.pubConnecting;
  }

  private sendPubCommands(commands: string[][]): Promise<unknown[]> {
    const socket = this.pubSocket;
    if (!socket || socket.destroyed) {
      return Promise.reject(
        new Error('Redis publish socket is not connected.'),
      );
    }
    return new Promise<unknown[]>((resolve, reject) => {
      const pending: PendingCommand = {
        expectedFrames: commands.length,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.resetPubConnection(
            new Error('Redis publish command timed out.'),
          );
        }, DEFAULT_COMMAND_TIMEOUT_MS),
      };
      pending.timer.unref?.();
      this.pubQueue.push(pending);
      socket.write(commands.map(encodeRespCommand).join(''));
    });
  }

  private handlePubData(chunk: Buffer): void {
    this.pubBuffer = Buffer.concat([this.pubBuffer, chunk]);
    while (this.pubQueue.length > 0) {
      const head = this.pubQueue[0]!;
      try {
        const parsed = parseRespFramesWithOffset(
          this.pubBuffer,
          head.expectedFrames,
        );
        if (!parsed) return;
        this.pubBuffer = this.pubBuffer.subarray(parsed.nextOffset);
        this.pubQueue.shift();
        clearTimeout(head.timer);
        head.resolve(parsed.frames);
      } catch (error) {
        this.resetPubConnection(
          error instanceof Error ? error : new Error('Redis RESP parse error'),
        );
        return;
      }
    }
  }

  private resetPubConnection(error: Error): void {
    this.pubReady = false;
    const sock = this.pubSocket;
    this.pubSocket = null;
    this.pubBuffer = Buffer.alloc(0);
    if (sock && !sock.destroyed) sock.destroy();
    while (this.pubQueue.length > 0) {
      const pending = this.pubQueue.shift()!;
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  private ensureSubConnected(): Promise<void> {
    if (this.subReady && this.subSocket && !this.subSocket.destroyed) {
      return Promise.resolve();
    }
    if (this.subConnecting) return this.subConnecting;
    const cfg = this.redisConfig;
    if (!cfg) return Promise.reject(new Error('REDIS_URL is not configured.'));

    this.subConnecting = new Promise<void>((resolve, reject) => {
      const socket = openRedisSocket(cfg);
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(new Error('Redis subscriber socket timed out.'));
        }
      }, DEFAULT_COMMAND_TIMEOUT_MS);
      timer.unref?.();

      const onConnect = () => {
        this.subSocket = socket;
        this.subBuffer = Buffer.alloc(0);
        const initCmds = buildAuthSelectCommands(cfg);
        let pendingInitReplies = initCmds.length;

        const onReady = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.subReady = true;
          this.subscribedChannels.clear();
          this.subRequestedChannels.clear();
          // Re-subscribe all currently active channels after (re)connect without duplicate frames.
          const activeChannels = [...this.channelSubscribers.keys()];
          if (activeChannels.length > 0 && !socket.destroyed) {
            for (const ch of activeChannels) {
              this.subRequestedChannels.add(ch);
            }
            socket.write(encodeRespCommand(['SUBSCRIBE', ...activeChannels]));
          }
          resolve();
        };

        socket.on('data', (chunk: Buffer) => {
          this.subBuffer = Buffer.concat([this.subBuffer, chunk]);
          while (this.subBuffer.length > 0) {
            let parsed: { value: unknown; nextOffset: number } | null;
            try {
              parsed = parseRespValue(this.subBuffer, 0);
            } catch (err) {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                reject(err);
              }
              this.resetSubConnection(!this.destroyed);
              return;
            }
            if (!parsed) return;
            this.subBuffer = this.subBuffer.subarray(parsed.nextOffset);

            if (pendingInitReplies > 0) {
              pendingInitReplies -= 1;
              if (pendingInitReplies === 0) {
                onReady();
              }
              continue;
            }

            if (
              Array.isArray(parsed.value) &&
              parsed.value[0] === 'subscribe' &&
              typeof parsed.value[1] === 'string'
            ) {
              this.subscribedChannels.add(parsed.value[1]);
              this.resolveSubAckWaiters(parsed.value[1]);
            } else if (
              Array.isArray(parsed.value) &&
              parsed.value[0] === 'message' &&
              typeof parsed.value[1] === 'string' &&
              typeof parsed.value[2] === 'string'
            ) {
              this.dispatchToLocalListeners(parsed.value[1], parsed.value[2]);
            }
          }
        });

        socket.on('close', () => this.resetSubConnection(!this.destroyed));
        socket.on('end', () => this.resetSubConnection(!this.destroyed));

        if (initCmds.length === 0) {
          onReady();
        } else {
          socket.write(initCmds.map(encodeRespCommand).join(''));
        }
      };

      socket.once(cfg.useTls ? 'secureConnect' : 'connect', onConnect);
      socket.on('error', (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          reject(error);
          return;
        }
        this.resetSubConnection(!this.destroyed);
      });
    }).finally(() => {
      this.subConnecting = null;
    });

    return this.subConnecting;
  }

  private resetSubConnection(scheduleReconnect: boolean): void {
    this.subReady = false;
    this.subscribedChannels.clear();
    this.subRequestedChannels.clear();
    const sock = this.subSocket;
    this.subSocket = null;
    this.subBuffer = Buffer.alloc(0);
    if (sock && !sock.destroyed) sock.destroy();

    if (
      scheduleReconnect &&
      !this.destroyed &&
      this.channelSubscribers.size > 0 &&
      !this.subReconnectTimer
    ) {
      this.subReconnectTimer = setTimeout(() => {
        this.subReconnectTimer = null;
        if (!this.destroyed && this.channelSubscribers.size > 0) {
          void this.ensureSubConnected().catch(() => {
            this.metrics?.recordSseRedisFanoutFailure();
            this.resetSubConnection(!this.destroyed);
          });
        }
      }, RECONNECT_DELAY_MS);
      this.subReconnectTimer.unref?.();
    }
  }
}

function parseRedisUrl(redisUrl: string) {
  const parsed = new URL(redisUrl);
  const pathDb = parsed.pathname.replace(/^\//, '');
  return {
    useTls: parsed.protocol === 'rediss:',
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: /^\d+$/.test(pathDb) ? Number(pathDb) : undefined,
  };
}

function openRedisSocket(cfg: {
  host: string;
  port: number;
  useTls: boolean;
}): net.Socket | tls.TLSSocket {
  const socket = cfg.useTls
    ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
    : net.createConnection({ host: cfg.host, port: cfg.port });
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 15_000);
  socket.unref?.();
  return socket;
}

function buildAuthSelectCommands(cfg: {
  username?: string;
  password?: string;
  db?: number;
}): string[][] {
  const cmds: string[][] = [];
  if (cfg.password) {
    cmds.push(
      cfg.username
        ? ['AUTH', cfg.username, cfg.password]
        : ['AUTH', cfg.password],
    );
  }
  if (cfg.db !== undefined && cfg.db > 0) {
    cmds.push(['SELECT', String(cfg.db)]);
  }
  return cmds;
}

function parseRespFramesWithOffset(
  buffer: Buffer,
  expectedCount: number,
): { frames: unknown[]; nextOffset: number } | null {
  const frames: unknown[] = [];
  let offset = 0;
  while (frames.length < expectedCount) {
    const next = parseRespValue(buffer, offset);
    if (!next) return null;
    frames.push(next.value);
    offset = next.nextOffset;
  }
  return { frames, nextOffset: offset };
}

function parseRespValue(
  buffer: Buffer,
  offset: number,
): { value: unknown; nextOffset: number } | null {
  if (offset >= buffer.length) return null;
  const prefix = String.fromCharCode(buffer[offset]!);
  const lineEnd = buffer.indexOf('\r\n', offset);
  if (lineEnd === -1) return null;
  const line = buffer.subarray(offset + 1, lineEnd).toString('utf8');

  if (prefix === '+') return { value: line, nextOffset: lineEnd + 2 };
  if (prefix === '-') throw new Error(`Redis error: ${line}`);
  if (prefix === ':') return { value: Number(line), nextOffset: lineEnd + 2 };
  if (prefix === '$') {
    const length = Number(line);
    if (length === -1) return { value: null, nextOffset: lineEnd + 2 };
    const start = lineEnd + 2;
    const end = start + length;
    if (buffer.length < end + 2) return null;
    return {
      value: buffer.subarray(start, end).toString('utf8'),
      nextOffset: end + 2,
    };
  }
  if (prefix === '*') {
    const count = Number(line);
    if (count === -1) return { value: null, nextOffset: lineEnd + 2 };
    const items: unknown[] = [];
    let cursor = lineEnd + 2;
    for (let i = 0; i < count; i += 1) {
      const item = parseRespValue(buffer, cursor);
      if (!item) return null;
      items.push(item.value);
      cursor = item.nextOffset;
    }
    return { value: items, nextOffset: cursor };
  }
  throw new Error(`Unsupported RESP prefix: ${prefix}`);
}
