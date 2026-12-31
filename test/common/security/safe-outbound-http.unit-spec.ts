import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  assertSafePublicHttpsUrl,
  createPinnedDnsLookup,
  isPrivateOrReservedIp,
  resolveAndValidatePublicAddresses,
  safeOutboundHttpsFetch,
} from '../../../src/common/security/safe-outbound-http';

describe('safe-outbound-http SSRF protection', () => {
  it('blocks non-HTTPS, embedded credentials, internal hostnames, loopback, RFC1918, ULA, link-local, and IMDS', () => {
    const blockedUrls = [
      'http://idp.acme.example/token',
      'https://user:pass@idp.acme.example/token',
      'https://localhost/token',
      'https://api.internal/token',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://127.0.0.1/token',
      'https://10.0.0.5/token',
      'https://172.16.0.1/token',
      'https://192.168.1.1/token',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.0.1/cgnat',
      'https://[::1]/token',
      'https://[fd00::1]/token',
      'https://[fe80::1]/token',
      'https://[::ffff:169.254.169.254]/latest/meta-data',
      'https://singlelabel/token',
    ];

    for (const url of blockedUrls) {
      expect(() => assertSafePublicHttpsUrl(url, 'testUrl')).toThrow(
        BadRequestException,
      );
    }

    expect(
      assertSafePublicHttpsUrl('https://idp.acme.example/jwks', 'jwks')
        .hostname,
    ).toBe('idp.acme.example');
  });

  it('classifies IPv4 and IPv6 private/reserved ranges accurately', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('10.24.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    // Non-canonical / transitional IPv6 encodings (P0-1)
    expect(isPrivateOrReservedIp('0::1')).toBe(true);
    expect(isPrivateOrReservedIp('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isPrivateOrReservedIp('0:0:0:0:0:ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('64:ff9b::127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('2002:7f00:0001::1')).toBe(true);
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(
      false,
    );
  });

  it('supports both single-address and Node >= 20 autoSelectFamily { all: true } lookup callbacks (P0-1)', async () => {
    const pinned = { address: '93.184.216.34', family: 4 as const };
    const lookup = createPinnedDnsLookup(pinned);

    const allResult = await new Promise<unknown>((resolve, reject) => {
      lookup!('idp.acme.example', { all: true }, (err, result) => {
        if (err) reject(err);
        else resolve(result);
      });
    });
    expect(allResult).toEqual([{ address: '93.184.216.34', family: 4 }]);

    const singleResult = await new Promise<[string, number]>(
      (resolve, reject) => {
        lookup!('idp.acme.example', { all: false }, (err, address, family) => {
          if (err) reject(err);
          else resolve([address as string, family as number]);
        });
      },
    );
    expect(singleResult).toEqual(['93.184.216.34', 4]);
  });

  it('blocks DNS-rebinding responses resolving public hostnames to private/IMDS IPs before connecting', async () => {
    await expect(
      resolveAndValidatePublicAddresses(
        'rebind.attacker.example',
        'oidcToken',
        async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ],
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      safeOutboundHttpsFetch('https://rebind.attacker.example/jwks', {
        fieldLabel: 'jwksUrl',
        lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      safeOutboundHttpsFetch('https://rebind-v6.attacker.example/jwks', {
        fieldLabel: 'jwksUrl',
        lookupFn: async () => [{ address: '::ffff:10.0.0.1', family: 6 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const allowed = await resolveAndValidatePublicAddresses(
      'idp.acme.example',
      'jwksUrl',
      async () => [{ address: '93.184.216.34', family: 4 }],
    );
    expect(allowed).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });
});
