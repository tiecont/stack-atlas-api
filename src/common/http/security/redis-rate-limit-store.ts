import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import type { RateLimitRuleConfig } from '../../../config/application-config';
import type { RateLimitDecision } from './rate-limit.service';

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now_ms = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local max_requests = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now_ms - window_ms
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
local count = redis.call('ZCARD', key)
if count >= max_requests then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldest_ms = now_ms
  if oldest[2] then oldest_ms = tonumber(oldest[2]) end
  return {0, count, oldest_ms}
end
redis.call('ZADD', key, now_ms, member)
redis.call('PEXPIRE', key, window_ms)
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local oldest_ms = now_ms
if oldest[2] then oldest_ms = tonumber(oldest[2]) end
return {1, count + 1, oldest_ms}
`;

const DEFAULT_REDIS_TIMEOUT_MS = 250;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_MS = 15_000;

interface PendingCommand {
  expectedFrames: number;
  resolve: (frames: unknown[]) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Persistent pooled/reconnecting RESP client for distributed sliding-window rate limiting
 * with circuit breaker protection (zero external runtime dependencies).
 */
export class RedisRateLimitStore {
  private readonly host: string;
  private readonly port: number;
  private readonly useTls: boolean;
  private readonly username?: string;
  private readonly password?: string;
  private readonly db?: number;
  private socket: net.Socket | tls.TLSSocket | null = null;
  private ready = false;
  private connecting: Promise<void> | null = null;
  private buffer = Buffer.alloc(0);
  private readonly queue: PendingCommand[] = [];
  private consecutiveFailures = 0;
  private circuitOpenUntilMs = 0;
  private destroyed = false;

  constructor(redisUrl: string) {
    const parsed = new URL(redisUrl);
    this.useTls = parsed.protocol === 'rediss:';
    this.host = parsed.hostname;
    this.port = parsed.port ? Number(parsed.port) : 6379;
    this.username = parsed.username
      ? decodeURIComponent(parsed.username)
      : undefined;
    this.password = parsed.password
      ? decodeURIComponent(parsed.password)
      : undefined;
    const pathDb = parsed.pathname.replace(/^\//, '');
    this.db = /^\d+$/.test(pathDb) ? Number(pathDb) : undefined;
  }

  async consume(
    key: string,
    rule: RateLimitRuleConfig,
    nowMs = Date.now(),
  ): Promise<RateLimitDecision> {
    if (this.destroyed) {
      throw new Error('RedisRateLimitStore has been destroyed.');
    }
    if (this.circuitOpenUntilMs > nowMs) {
      throw new Error('Redis rate-limit circuit breaker is open.');
    }

    const windowMs = Math.max(1, rule.windowSeconds) * 1000;
    const redisKey = `stack_atlas:rl:${key}`;
    const member = `${nowMs}:${randomUUID()}`;

    try {
      await this.ensureConnected();
      const responses = await this.sendCommands([
        [
          'EVAL',
          SLIDING_WINDOW_LUA,
          '1',
          redisKey,
          String(nowMs),
          String(windowMs),
          String(rule.maxRequests),
          member,
        ],
      ]);
      this.consecutiveFailures = 0;
      const evalResponse = responses.at(-1);
      if (!Array.isArray(evalResponse) || evalResponse.length < 3) {
        throw new Error('Unexpected Redis EVAL response for rate limit.');
      }
      const allowed = Number(evalResponse[0]) === 1;
      const count = Number(evalResponse[1]);
      const oldestMs = Number(evalResponse[2]) || nowMs;
      const resetMs = oldestMs + windowMs;
      const retryAfterSeconds = allowed
        ? 0
        : Math.max(1, Math.ceil((resetMs - nowMs) / 1000));

      return {
        allowed,
        limit: rule.maxRequests,
        remaining: allowed ? Math.max(0, rule.maxRequests - count) : 0,
        retryAfterSeconds,
        resetEpochSeconds: Math.ceil(resetMs / 1000),
      };
    } catch (error) {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
        this.circuitOpenUntilMs = nowMs + CIRCUIT_OPEN_MS;
      }
      throw error;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.resetConnection(new Error('RedisRateLimitStore closed.'));
  }

  private async ensureConnected(): Promise<void> {
    if (this.ready && this.socket && !this.socket.destroyed) {
      return;
    }
    if (this.connecting) {
      return this.connecting;
    }

    this.connecting = new Promise<void>((resolve, reject) => {
      const socket = this.useTls
        ? tls.connect({
            host: this.host,
            port: this.port,
            servername: this.host,
          })
        : net.createConnection({ host: this.host, port: this.port });
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 15_000);
      socket.unref?.();

      let handshakeDone = false;
      const timer = setTimeout(
        () => {
          if (!handshakeDone) {
            handshakeDone = true;
            socket.destroy();
            reject(new Error('Redis connection timed out.'));
          }
        },
        Math.max(0, DEFAULT_REDIS_TIMEOUT_MS),
      );
      timer.unref?.();

      const onConnect = () => {
        this.socket = socket;
        this.buffer = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => this.handleData(chunk));
        socket.on('close', () =>
          this.resetConnection(new Error('Redis socket closed unexpectedly.')),
        );
        socket.on('end', () =>
          this.resetConnection(new Error('Redis socket ended unexpectedly.')),
        );

        const initCommands: string[][] = [];
        if (this.password) {
          initCommands.push(
            this.username
              ? ['AUTH', this.username, this.password]
              : ['AUTH', this.password],
          );
        }
        if (this.db !== undefined && this.db > 0) {
          initCommands.push(['SELECT', String(this.db)]);
        }

        const completeHandshake = () => {
          if (handshakeDone) return;
          handshakeDone = true;
          clearTimeout(timer);
          this.ready = true;
          resolve();
        };

        if (initCommands.length === 0) {
          completeHandshake();
          return;
        }

        this.sendCommands(initCommands).then(
          () => completeHandshake(),
          (err: unknown) => {
            if (!handshakeDone) {
              handshakeDone = true;
              clearTimeout(timer);
              this.resetConnection(
                err instanceof Error ? err : new Error('Redis auth failed.'),
              );
              reject(err);
            }
          },
        );
      };

      socket.once(this.useTls ? 'secureConnect' : 'connect', onConnect);
      socket.on('error', (error) => {
        if (!handshakeDone) {
          handshakeDone = true;
          clearTimeout(timer);
          socket.destroy();
          reject(error);
          return;
        }
        this.resetConnection(error);
      });
    }).finally(() => {
      this.connecting = null;
    });

    return this.connecting;
  }

  private sendCommands(commands: string[][]): Promise<unknown[]> {
    const socket = this.socket;
    if (!socket || socket.destroyed) {
      return Promise.reject(new Error('Redis socket is not connected.'));
    }

    return new Promise<unknown[]>((resolve, reject) => {
      const pending: PendingCommand = {
        expectedFrames: commands.length,
        resolve,
        reject,
        timer: setTimeout(
          () => {
            this.resetConnection(
              new Error('Redis rate-limit request timed out.'),
            );
          },
          Math.max(0, DEFAULT_REDIS_TIMEOUT_MS),
        ),
      };
      pending.timer.unref?.();
      this.queue.push(pending);
      socket.write(commands.map(encodeRespCommand).join(''));
    });
  }

  private handleData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.queue.length > 0) {
      const head = this.queue[0]!;
      try {
        const parsed = parseRespFramesWithOffset(
          this.buffer,
          head.expectedFrames,
        );
        if (!parsed) return;
        this.buffer = this.buffer.subarray(parsed.nextOffset);
        this.queue.shift();
        clearTimeout(head.timer);
        head.resolve(parsed.frames);
      } catch (error) {
        this.resetConnection(
          error instanceof Error ? error : new Error('RESP parse error'),
        );
        return;
      }
    }
  }

  private resetConnection(error: Error): void {
    this.ready = false;
    const sock = this.socket;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    if (sock && !sock.destroyed) {
      sock.destroy();
    }
    while (this.queue.length > 0) {
      const pending = this.queue.shift()!;
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }
}

export function encodeRespCommand(args: string[]): string {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    out += `$${Buffer.byteLength(arg, 'utf8')}\r\n${arg}\r\n`;
  }
  return out;
}

export function parseRespFrames(
  buffer: Buffer,
  expectedCount: number,
): unknown[] | null {
  return parseRespFramesWithOffset(buffer, expectedCount)?.frames ?? null;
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

  if (prefix === '+') {
    return { value: line, nextOffset: lineEnd + 2 };
  }
  if (prefix === '-') {
    throw new Error(`Redis error: ${line}`);
  }
  if (prefix === ':') {
    return { value: Number(line), nextOffset: lineEnd + 2 };
  }
  if (prefix === '$') {
    const length = Number(line);
    if (length === -1) {
      return { value: null, nextOffset: lineEnd + 2 };
    }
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
    if (count === -1) {
      return { value: null, nextOffset: lineEnd + 2 };
    }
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
