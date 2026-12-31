import net from 'node:net';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { RedisPubSubService } from './redis-pubsub.service';

describe('RedisPubSubService', () => {
  it('falls back seamlessly to in-memory pub/sub when REDIS_URL is unset', async () => {
    const service = new RedisPubSubService();
    expect(service.isRedisConfigured()).toBe(false);

    const received: Array<{ msg: string; ch: string }> = [];
    const unsubscribe = service.subscribe(
      'stack_atlas:rt:submission:sub-1',
      (msg, ch) => {
        received.push({ msg, ch });
      },
    );

    await service.publish(
      'stack_atlas:rt:submission:sub-1',
      '{"status":"PASSED"}',
    );
    expect(received).toEqual([
      { msg: '{"status":"PASSED"}', ch: 'stack_atlas:rt:submission:sub-1' },
    ]);

    unsubscribe();
    await service.publish(
      'stack_atlas:rt:submission:sub-1',
      '{"status":"FAILED"}',
    );
    expect(received).toHaveLength(1);
    await service.onModuleDestroy();
  });

  it('publishes and subscribes across separate TCP RESP2 sockets when REDIS_URL is configured', async () => {
    const subscribers = new Map<string, Set<net.Socket>>();
    const server = net.createServer((socket) => {
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        while (buf.length > 0) {
          const parsed = parseSimpleRespArray(buf);
          if (!parsed) break;
          buf = parsed.rest;
          const cmd = (parsed.args[0] ?? '').toUpperCase();
          if (cmd === 'SUBSCRIBE') {
            for (const ch of parsed.args.slice(1)) {
              const set = subscribers.get(ch) ?? new Set<net.Socket>();
              set.add(socket);
              subscribers.set(ch, set);
              socket.write(
                `*3\r\n$9\r\nsubscribe\r\n$${Buffer.byteLength(ch)}\r\n${ch}\r\n:1\r\n`,
              );
            }
          } else if (cmd === 'PUBLISH') {
            const ch = parsed.args[1] ?? '';
            const payload = parsed.args[2] ?? '';
            const targets = subscribers.get(ch);
            let count = 0;
            if (targets) {
              for (const subSock of targets) {
                subSock.write(
                  `*3\r\n$7\r\nmessage\r\n$${Buffer.byteLength(ch)}\r\n${ch}\r\n$${Buffer.byteLength(payload)}\r\n${payload}\r\n`,
                );
                count += 1;
              }
            }
            socket.write(`:${count}\r\n`);
          } else if (cmd === 'UNSUBSCRIBE') {
            const ch = parsed.args[1] ?? '';
            subscribers.get(ch)?.delete(socket);
            socket.write(
              `*3\r\n$11\r\nunsubscribe\r\n$${Buffer.byteLength(ch)}\r\n${ch}\r\n:0\r\n`,
            );
          } else {
            socket.write('+OK\r\n');
          }
        }
      });
    });

    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address() as net.AddressInfo;

    const configService = {
      getOrThrow: vi.fn().mockReturnValue({
        rateLimit: { redisUrl: `redis://127.0.0.1:${address.port}` },
      }),
    } as unknown as ConfigService;

    const podA = new RedisPubSubService(configService);
    const podB = new RedisPubSubService(configService);

    try {
      expect(podA.isRedisConfigured()).toBe(true);
      const received = new Promise<string>((resolve) => {
        podA.subscribe('stack_atlas:rt:submission:cross-pod', (payload) => {
          resolve(payload);
        });
      });

      // Allow subscriber socket to complete SUBSCRIBE handshake
      await new Promise((r) => setTimeout(r, 40));
      await podB.publish(
        'stack_atlas:rt:submission:cross-pod',
        JSON.stringify({ status: 'PASSED', pod: 'B' }),
      );

      expect(await received).toBe(
        JSON.stringify({ status: 'PASSED', pod: 'B' }),
      );
    } finally {
      await podA.onModuleDestroy();
      await podB.onModuleDestroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

function parseSimpleRespArray(
  input: string,
): { args: string[]; rest: string } | null {
  if (!input.startsWith('*')) return null;
  const firstCr = input.indexOf('\r\n');
  if (firstCr === -1) return null;
  const count = Number(input.slice(1, firstCr));
  let pos = firstCr + 2;
  const args: string[] = [];
  for (let i = 0; i < count; i += 1) {
    if (input[pos] !== '$') return null;
    const lenEnd = input.indexOf('\r\n', pos);
    if (lenEnd === -1) return null;
    const len = Number(input.slice(pos + 1, lenEnd));
    const start = lenEnd + 2;
    const end = start + len;
    if (input.length < end + 2) return null;
    args.push(input.slice(start, end));
    pos = end + 2;
  }
  return { args, rest: input.slice(pos) };
}
