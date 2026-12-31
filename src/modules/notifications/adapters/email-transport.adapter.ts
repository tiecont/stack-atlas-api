import { createHash, createHmac, randomUUID } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { Logger } from '@nestjs/common';
import { safeOutboundHttpsFetch } from '../../../common/security/safe-outbound-http';
import type { EmailConfig } from '../../../config/application-config';
import type {
  EmailSendRequest,
  EmailSendResult,
  IEmailTransportPort,
} from '../types/notifications.types';

const SMTP_TIMEOUT_MS = 10_000;

/**
 * Extracts the bare RFC 5321 addr-spec from either a bare email or an RFC 5322
 * display-name mailbox (`"Stack Atlas <noreply@stack-atlas.local>"`).
 */
export function extractBareEmailAddress(raw: string): string {
  const sanitized = sanitizeHeaderValue(raw);
  const angleMatch = /<([^<>\s]+@[^<>\s]+)>/.exec(sanitized);
  const candidate = (angleMatch?.[1] ?? sanitized).trim();
  if (
    !candidate ||
    candidate.length > 254 ||
    /[\s<>()[\]\\,;:]/.test(candidate) ||
    !candidate.includes('@')
  ) {
    throw new Error(`Invalid SMTP envelope email address: "${sanitized}".`);
  }
  return candidate;
}

export class DisabledEmailTransportAdapter implements IEmailTransportPort {
  readonly provider = 'disabled' as const;

  async send(request: EmailSendRequest): Promise<EmailSendResult> {
    return {
      provider: 'disabled',
      messageId: `disabled:${request.id}`,
    };
  }
}

export class ConsoleEmailTransportAdapter implements IEmailTransportPort {
  readonly provider = 'console' as const;
  private readonly logger = new Logger(ConsoleEmailTransportAdapter.name);

  async send(request: EmailSendRequest): Promise<EmailSendResult> {
    // Log metadata only — never dump secret tokens or reset links to stdout logs.
    this.logger.log(
      JSON.stringify({
        event: 'email_dispatched_console',
        emailId: request.id,
        templateKey: request.templateKey,
        from: sanitizeHeaderValue(request.from),
        recipientDomain: request.to.includes('@')
          ? request.to.split('@').at(-1)
          : 'unknown',
        subjectLength: request.subject.length,
      }),
    );
    return {
      provider: 'console',
      messageId: `console:${request.id}`,
    };
  }
}

/**
 * Zero-dependency RFC 5321 SMTP transport over Node `net`/`tls`.
 * Supports implicit TLS (port 465), RFC 3207 STARTTLS upgrade (mandatory on port 587
 * and whenever credentials are configured), AUTH PLAIN / AUTH LOGIN, and RFC 5322
 * display-name envelope extraction.
 */
export class SmtpEmailTransportAdapter implements IEmailTransportPort {
  readonly provider = 'smtp' as const;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly auth?: { username: string; password: string },
  ) {}

  async send(request: EmailSendRequest): Promise<EmailSendResult> {
    const fromHeader = sanitizeHeaderValue(request.from);
    const toHeader = sanitizeHeaderValue(request.to);
    const envelopeFrom = extractBareEmailAddress(fromHeader);
    const envelopeTo = extractBareEmailAddress(toHeader);
    const subject = sanitizeHeaderValue(request.subject);
    const messageId = `<${request.id}@stack-atlas.local>`;
    const body = [
      `From: ${fromHeader}`,
      `To: ${toHeader}`,
      `Subject: ${subject}`,
      `Message-ID: ${messageId}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      request.textBody.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..'),
      '',
    ].join('\r\n');

    const envUser = process.env['SMTP_USER']?.trim();
    const envPass = process.env['SMTP_PASS']?.trim();
    const resolvedAuth =
      this.auth ??
      (envUser && envPass
        ? { username: envUser, password: envPass }
        : undefined);

    await sendSmtpMessage({
      host: this.host,
      port: this.port,
      useImplicitTls: this.port === 465,
      requireStartTls: this.port === 587 || Boolean(resolvedAuth),
      auth: resolvedAuth,
      from: envelopeFrom,
      to: envelopeTo,
      data: body,
    });

    return {
      provider: 'smtp',
      messageId,
    };
  }
}

/**
 * Zero-dependency AWS SES v2 transport signing requests with AWS Signature Version 4
 * using Node `node:crypto` and SSRF-checked HTTPS fetch.
 */
export class AwsSesV2EmailAdapter implements IEmailTransportPort {
  readonly provider = 'ses' as const;

  constructor(
    private readonly region: string,
    private readonly credentialsProvider: () => {
      accessKeyId?: string;
      secretAccessKey?: string;
      sessionToken?: string;
    } = () => ({
      accessKeyId: process.env['AWS_ACCESS_KEY_ID'],
      secretAccessKey: process.env['AWS_SECRET_ACCESS_KEY'],
      sessionToken: process.env['AWS_SESSION_TOKEN'],
    }),
  ) {}

  async send(request: EmailSendRequest): Promise<EmailSendResult> {
    const creds = this.credentialsProvider();
    if (!creds.accessKeyId || !creds.secretAccessKey) {
      throw new Error(
        'AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required when EMAIL_PROVIDER=ses.',
      );
    }

    const host = `email.${this.region}.amazonaws.com`;
    const path = '/v2/email/outbound-emails';
    const url = `https://${host}${path}`;
    const payload = JSON.stringify({
      FromEmailAddress: sanitizeHeaderValue(request.from),
      Destination: {
        ToAddresses: [sanitizeHeaderValue(request.to)],
      },
      Content: {
        Simple: {
          Subject: {
            Data: sanitizeHeaderValue(request.subject),
            Charset: 'UTF-8',
          },
          Body: {
            Text: { Data: request.textBody, Charset: 'UTF-8' },
            ...(request.htmlBody
              ? { Html: { Data: request.htmlBody, Charset: 'UTF-8' } }
              : {}),
          },
        },
      },
    });

    const headers = signAwsSigV4Headers({
      method: 'POST',
      host,
      path,
      region: this.region,
      service: 'ses',
      body: payload,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      sessionToken: creds.sessionToken,
    });

    const response = await safeOutboundHttpsFetch(url, {
      method: 'POST',
      headers,
      body: payload,
      timeoutMs: 10_000,
    });

    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `AWS SES v2 delivery failed with HTTP ${response.status}.`,
      );
    }

    let messageId = `ses:${randomUUID()}`;
    try {
      const parsed = await response.json<{ MessageId?: string }>();
      if (parsed.MessageId) {
        messageId = parsed.MessageId;
      }
    } catch {
      // Fallback to generated message ID if response body is empty.
    }

    return {
      provider: 'ses',
      messageId,
    };
  }
}

export function createEmailTransportAdapter(
  config: EmailConfig,
): IEmailTransportPort {
  switch (config.provider) {
    case 'disabled':
      return new DisabledEmailTransportAdapter();
    case 'smtp': {
      const host = config.smtpHost?.trim();
      if (!host) {
        throw new Error('SMTP_HOST is required when EMAIL_PROVIDER=smtp.');
      }
      return new SmtpEmailTransportAdapter(host, config.smtpPort ?? 587);
    }
    case 'ses': {
      const region = config.sesRegion?.trim() || 'us-east-1';
      return new AwsSesV2EmailAdapter(region);
    }
    case 'console':
    default:
      return new ConsoleEmailTransportAdapter();
  }
}

export function signAwsSigV4Headers(params: {
  method: string;
  host: string;
  path: string;
  region: string;
  service: string;
  body: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  now?: Date;
}): Record<string, string> {
  const now = params.now ?? new Date();
  const amzDate = now
    .toISOString()
    .replace(/[:-]|\.\d{3}/g, '')
    .slice(0, 16);
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(params.body);

  const canonicalHeadersList: Array<[string, string]> = [
    ['content-type', 'application/json'],
    ['host', params.host],
    ['x-amz-content-sha256', payloadHash],
    ['x-amz-date', amzDate],
  ];
  if (params.sessionToken) {
    canonicalHeadersList.push(['x-amz-security-token', params.sessionToken]);
  }
  canonicalHeadersList.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = canonicalHeadersList
    .map(([k, v]) => `${k}:${v}\n`)
    .join('');
  const signedHeaders = canonicalHeadersList.map(([k]) => k).join(';');

  const canonicalRequest = [
    params.method.toUpperCase(),
    params.path,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${params.service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, params.service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    'content-type': 'application/json',
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    ...(params.sessionToken
      ? { 'x-amz-security-token': params.sessionToken }
      : {}),
    authorization,
  };
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\u0000]/g, ' ').trim();
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function sendSmtpMessage(params: {
  host: string;
  port: number;
  useImplicitTls: boolean;
  requireStartTls: boolean;
  auth?: { username: string; password: string };
  from: string;
  to: string;
  data: string;
}): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let activeSocket: net.Socket | tls.TLSSocket = params.useImplicitTls
      ? tls.connect({
          host: params.host,
          port: params.port,
          servername: params.host,
          rejectUnauthorized: true,
        })
      : net.createConnection({ host: params.host, port: params.port });

    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!activeSocket.destroyed) activeSocket.destroy();
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(() => {
      finish(new Error('SMTP connection timed out.'));
    }, SMTP_TIMEOUT_MS);
    timer.unref?.();

    let buffer = '';
    let currentLines: string[] = [];
    let pendingWaiter:
      ((resp: { code: number; lines: string[] }) => void) | null = null;

    const attachSocketListeners = (sock: net.Socket | tls.TLSSocket) => {
      sock.on('error', (err) => finish(err));
      sock.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        while (buffer.includes('\r\n')) {
          const lineEnd = buffer.indexOf('\r\n');
          const line = buffer.slice(0, lineEnd);
          buffer = buffer.slice(lineEnd + 2);
          currentLines.push(line);
          if (/^\d{3}-/.test(line)) {
            continue;
          }
          const code = Number(line.slice(0, 3));
          const lines = currentLines;
          currentLines = [];
          const waiter = pendingWaiter;
          pendingWaiter = null;
          waiter?.({ code, lines });
        }
      });
    };

    const readResponse = (): Promise<{ code: number; lines: string[] }> =>
      new Promise((res) => {
        pendingWaiter = res;
      });

    const command = async (
      line: string,
      expectedCodes: number[],
    ): Promise<{ code: number; lines: string[] }> => {
      const respPromise = readResponse();
      activeSocket.write(`${line}\r\n`);
      const resp = await respPromise;
      if (!expectedCodes.includes(resp.code)) {
        throw new Error(
          `SMTP unexpected response ${resp.code} (expected ${expectedCodes.join('/')}): ${resp.lines.at(-1) ?? ''}`,
        );
      }
      return resp;
    };

    attachSocketListeners(activeSocket);

    void (async () => {
      try {
        const greeting = await readResponse();
        if (greeting.code !== 220) {
          throw new Error(
            `SMTP unexpected greeting ${greeting.code}: ${greeting.lines.at(-1) ?? ''}`,
          );
        }

        let ehlo = await command('EHLO stack-atlas.local', [250]);
        let isTls = params.useImplicitTls;
        const advertisesStartTls = () =>
          ehlo.lines.some((l) => /\bSTARTTLS\b/i.test(l));

        if (!isTls && advertisesStartTls()) {
          await command('STARTTLS', [220]);
          const plainSocket = activeSocket as net.Socket;
          plainSocket.removeAllListeners('data');
          plainSocket.removeAllListeners('error');
          buffer = '';
          currentLines = [];
          activeSocket = await new Promise<tls.TLSSocket>((tlsRes, tlsRej) => {
            const tlsSock = tls.connect(
              {
                socket: plainSocket,
                servername: params.host,
                rejectUnauthorized: true,
              },
              () => tlsRes(tlsSock),
            );
            tlsSock.once('error', tlsRej);
          });
          attachSocketListeners(activeSocket);
          isTls = true;
          ehlo = await command('EHLO stack-atlas.local', [250]);
        }

        if (params.requireStartTls && !isTls) {
          throw new Error(
            `SMTP server ${params.host}:${params.port} does not advertise STARTTLS; refusing cleartext submission/auth.`,
          );
        }

        if (params.auth) {
          if (!isTls) {
            throw new Error('Refusing SMTP authentication over plaintext.');
          }
          const authCaps = ehlo.lines
            .filter((l) => /\bAUTH\b/i.test(l))
            .join(' ')
            .toUpperCase();
          if (authCaps.includes('LOGIN') && !authCaps.includes('PLAIN')) {
            await command('AUTH LOGIN', [334]);
            await command(
              Buffer.from(params.auth.username, 'utf8').toString('base64'),
              [334],
            );
            await command(
              Buffer.from(params.auth.password, 'utf8').toString('base64'),
              [235],
            );
          } else {
            const plainToken = Buffer.from(
              `\u0000${params.auth.username}\u0000${params.auth.password}`,
              'utf8',
            ).toString('base64');
            await command(`AUTH PLAIN ${plainToken}`, [235]);
          }
        }

        await command(`MAIL FROM:<${params.from}>`, [250]);
        await command(`RCPT TO:<${params.to}>`, [250, 251]);
        await command('DATA', [354]);
        await command(`${params.data}\r\n.`, [250]);
        await command('QUIT', [221]).catch(() => undefined);
        finish();
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  });
}
