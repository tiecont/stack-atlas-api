import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import { BadRequestException } from '@nestjs/common';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type DnsLookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

export interface SafeOutboundFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fieldLabel?: string;
  redirect?: 'error';
  lookupFn?: DnsLookupFn;
}

export interface SafeOutboundResponse {
  ok: boolean;
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function isBlockedInternalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  return (
    lower === 'localhost' ||
    lower === 'metadata' ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata.goog' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localdomain') ||
    lower.endsWith('.home.arpa') ||
    lower.endsWith('.svc.cluster.local')
  );
}

export function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = ip.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b, c] = octets as [number, number, number, number];
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8 RFC1918
    a === 127 || // 127.0.0.0/8 loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local & cloud IMDS
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 RFC1918
    (a === 192 && b === 168) || // 192.168.0.0/16 RFC1918
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast & reserved
  );
}

function parseIpv6ToHextets(ip: string): number[] | null {
  const withoutZone = ip.toLowerCase().split('%')[0] ?? '';
  if (!withoutZone || withoutZone.includes(':::')) return null;

  const doubleColonParts = withoutZone.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes('.')) {
        if (i !== tokens.length - 1 || isIP(token) !== 4) return null;
        const octets = token.split('.').map(Number);
        if (
          octets.length !== 4 ||
          octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
        ) {
          return null;
        }
        out.push(((octets[0]! << 8) | octets[1]!) & 0xffff);
        out.push(((octets[2]! << 8) | octets[3]!) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegment(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const head = parseSegment(doubleColonParts[0]!);
  const tail = parseSegment(doubleColonParts[1]!);
  if (!head || !tail) return null;
  const missing = 8 - (head.length + tail.length);
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function hextetsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateOrReservedIpv6(ip: string): boolean {
  const h = parseIpv6ToHextets(ip);
  if (!h) return true;

  const firstFiveZero =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  const firstSixZero = firstFiveZero && h[5] === 0;

  // :: (unspecified) and ::1 (loopback)
  if (firstSixZero && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (firstFiveZero && h[5] === 0xffff) {
    return isPrivateOrReservedIpv4(hextetsToIpv4(h[6]!, h[7]!));
  }
  // ::/96 (deprecated IPv4-compatible IPv6, e.g., ::127.0.0.1)
  if (firstSixZero) {
    return isPrivateOrReservedIpv4(hextetsToIpv4(h[6]!, h[7]!));
  }
  // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64)
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    return true;
  }
  // 2002::/16 (6to4 embedding an IPv4 address in h[1..2])
  if (h[0] === 0x2002) {
    return isPrivateOrReservedIpv4(hextetsToIpv4(h[1]!, h[2]!));
  }
  // 2001::/32 (Teredo) and 2001:db8::/32 (documentation)
  if (h[0] === 0x2001 && (h[1] === 0x0000 || h[1] === 0x0db8)) {
    return true;
  }
  // 0100::/64 (discard), fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
  if (
    h[0] === 0x0100 ||
    (h[0]! & 0xfe00) === 0xfc00 ||
    (h[0]! & 0xffc0) === 0xfe80 ||
    (h[0]! & 0xffc0) === 0xfec0 ||
    (h[0]! & 0xff00) === 0xff00
  ) {
    return true;
  }
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateOrReservedIpv4(ip);
  if (version === 6) return isPrivateOrReservedIpv6(ip);
  return true;
}

/**
 * Validates that an outbound HTTPS endpoint URL does not target loopback, RFC1918,
 * ULA, link-local/cloud metadata, CGNAT, or internal hostnames (static SSRF gate).
 */
export function assertSafePublicHttpsUrl(
  rawUrl: string,
  fieldLabel: string,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BadRequestException(`${fieldLabel} must be a valid HTTPS URL.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new BadRequestException(
      `${fieldLabel} must use the https:// scheme.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException(
      `${fieldLabel} must not contain embedded credentials.`,
    );
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new BadRequestException(
      `${fieldLabel} must include a valid hostname.`,
    );
  }
  if (isBlockedInternalHostname(hostname)) {
    throw new BadRequestException(
      `${fieldLabel} cannot target loopback, private, link-local, or internal hosts.`,
    );
  }
  const ipVersion = isIP(hostname);
  if (ipVersion === 4 && isPrivateOrReservedIpv4(hostname)) {
    throw new BadRequestException(
      `${fieldLabel} cannot target private, loopback, or link-local IPv4 addresses.`,
    );
  }
  if (ipVersion === 6 && isPrivateOrReservedIpv6(hostname)) {
    throw new BadRequestException(
      `${fieldLabel} cannot target private, loopback, or link-local IPv6 addresses.`,
    );
  }
  if (ipVersion === 0 && !hostname.includes('.')) {
    throw new BadRequestException(
      `${fieldLabel} must target a fully-qualified public domain name.`,
    );
  }
  return parsed;
}

/**
 * Resolves DNS pre-connect and verifies every returned IPv4/IPv6 address is publicly routable
 * (blocking DNS-rebinding / split-horizon SSRF to loopback, RFC1918, ULA, link-local, or IMDS).
 */
export async function resolveAndValidatePublicAddresses(
  hostname: string,
  fieldLabel: string,
  lookupFn: DnsLookupFn = defaultDnsLookup,
): Promise<ResolvedAddress[]> {
  const cleanHost = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const ipVersion = isIP(cleanHost);
  if (ipVersion === 4 || ipVersion === 6) {
    if (isPrivateOrReservedIp(cleanHost)) {
      throw new BadRequestException(
        `${fieldLabel} resolved to a blocked private, loopback, or link-local address.`,
      );
    }
    return [{ address: cleanHost, family: ipVersion }];
  }

  let resolved: ResolvedAddress[];
  try {
    resolved = await lookupFn(cleanHost);
  } catch {
    throw new BadRequestException(
      `${fieldLabel} hostname could not be resolved via DNS.`,
    );
  }

  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new BadRequestException(
      `${fieldLabel} hostname resolved to zero IP addresses.`,
    );
  }

  for (const entry of resolved) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new BadRequestException(
        `${fieldLabel} resolved to a blocked private, loopback, ULA, or link-local IP address.`,
      );
    }
  }
  return resolved;
}

/**
 * Builds a Node.js `net.Socket` / `https.request` custom `lookup` function pinned
 * to a pre-validated IP address. Handles BOTH single-address calls AND Node >= 20
 * `autoSelectFamily: true` `{ all: true }` invocations (`P0-1`).
 */
export function createPinnedDnsLookup(
  pinned: ResolvedAddress,
): https.RequestOptions['lookup'] {
  return (_host, opts, callback) => {
    if (typeof opts === 'function') {
      (
        opts as (
          err: NodeJS.ErrnoException | null,
          address: string,
          family: number,
        ) => void
      )(null, pinned.address, pinned.family);
      return;
    }
    const wantsAll =
      typeof opts === 'object' && opts !== null && Boolean(opts.all);
    if (wantsAll) {
      (
        callback as unknown as (
          err: NodeJS.ErrnoException | null,
          addresses: Array<{ address: string; family: number }>,
        ) => void
      )(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}

/**
 * Executes an SSRF-hardened HTTPS request:
 * 1. Validates URL syntax, HTTPS scheme, and non-internal hostname.
 * 2. Performs pre-connect DNS lookup blocking private/loopback/ULA/link-local/IMDS IPs.
 * 3. Pins the validated IP directly on the TCP socket while keeping TLS SNI/cert verification.
 * 4. Enforces `redirect: 'error'` (rejects any 3xx redirect without following it).
 */
export async function safeOutboundHttpsFetch(
  rawUrl: string,
  options: SafeOutboundFetchOptions = {},
): Promise<SafeOutboundResponse> {
  const fieldLabel = options.fieldLabel ?? 'outboundUrl';
  const parsed = assertSafePublicHttpsUrl(rawUrl, fieldLabel);
  const addresses = await resolveAndValidatePublicAddresses(
    parsed.hostname,
    fieldLabel,
    options.lookupFn,
  );
  const pinned = addresses[0]!;
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');
  const sniServername = isIP(cleanHost) === 0 ? cleanHost : undefined;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const method = options.method ?? 'GET';

  return new Promise<SafeOutboundResponse>((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: {
          host: parsed.host,
          ...(options.headers ?? {}),
        },
        ...(sniServername ? { servername: sniServername } : {}),
        rejectUnauthorized: true,
        lookup: createPinnedDnsLookup(pinned),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          reject(
            new BadRequestException(
              `${fieldLabel} attempted an HTTP ${status} redirect, which is forbidden (redirect: 'error').`,
            ),
          );
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) {
            req.destroy(
              new BadRequestException(
                `${fieldLabel} response exceeded maximum allowed size (${maxBytes} bytes).`,
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const bodyBuffer = Buffer.concat(chunks);
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: res.headers,
            text: async () => bodyBuffer.toString('utf8'),
            json: async <T = unknown>() =>
              JSON.parse(bodyBuffer.toString('utf8')) as T,
          });
        });
        res.on('error', reject);
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(
        new Error(`${fieldLabel} request timed out after ${timeoutMs}ms.`),
      );
    });
    req.on('error', reject);

    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

async function defaultDnsLookup(hostname: string): Promise<ResolvedAddress[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }));
}
