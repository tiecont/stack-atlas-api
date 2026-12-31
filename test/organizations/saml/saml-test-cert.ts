import {
  generateKeyPairSync,
  sign as cryptoSign,
  X509Certificate,
} from 'node:crypto';

function encodeDerLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let rem = len;
  while (rem > 0) {
    bytes.unshift(rem & 0xff);
    rem >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([tag]),
    encodeDerLength(content.length),
    content,
  ]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(bytes: Buffer): Buffer {
  const positive =
    bytes[0]! & 0x80 ? Buffer.concat([Buffer.from([0x00]), bytes]) : bytes;
  return derTag(0x02, positive);
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), bytes]));
}

function derOid(encodedBytes: number[]): Buffer {
  return derTag(0x06, Buffer.from(encodedBytes));
}

function derUtf8(value: string): Buffer {
  return derTag(0x0c, Buffer.from(value, 'utf8'));
}

function derUtcTime(date: Date): Buffer {
  const yy = String(date.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

/**
 * Generates an ephemeral self-signed RSA-2048 X.509 v3 certificate in pure Node.js
 * (`node:crypto`) with zero external dependencies or OpenSSL subprocesses.
 */
export function generateTestSelfSignedX509(commonName = 'idp.acme.example'): {
  privateKeyPem: string;
  certificatePem: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const privateKeyPem = privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;

  // sha256WithRSAEncryption OID: 1.2.840.113549.1.1.11
  const sha256WithRsaAlg = derSeq(
    derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    Buffer.from([0x05, 0x00]),
  );

  // CN = commonName (OID 2.5.4.3)
  const name = derSeq(
    derSet(derSeq(derOid([0x55, 0x04, 0x03]), derUtf8(commonName))),
  );

  const notBefore = new Date(Date.now() - 60_000);
  const notAfter = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const validity = derSeq(derUtcTime(notBefore), derUtcTime(notAfter));

  const version = derTag(0xa0, derInteger(Buffer.from([0x02]))); // v3
  const serial = derInteger(Buffer.from([0x01, 0x02, 0x03, 0x04]));

  const tbsCertificate = derSeq(
    version,
    serial,
    sha256WithRsaAlg,
    name,
    validity,
    name,
    spkiDer,
  );

  const signature = cryptoSign('sha256', tbsCertificate, privateKey);
  const certDer = derSeq(
    tbsCertificate,
    sha256WithRsaAlg,
    derBitString(signature),
  );
  const b64 = certDer
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n');
  const certificatePem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;

  // Sanity-check via Node's native X509Certificate parser.
  const parsed = new X509Certificate(certificatePem);
  if (!parsed.subject.includes(commonName)) {
    throw new Error('Failed to construct valid test X.509 certificate.');
  }

  return { privateKeyPem, certificatePem };
}
