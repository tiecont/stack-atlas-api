import {
  createHash,
  createPublicKey,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
  X509Certificate,
} from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

const XMLDSIG_NS = 'http://www.w3.org/2000/09/xmldsig#';
const SAML_ASSERTION_NS = 'urn:oasis:names:tc:SAML:2.0:assertion';
const SAML_PROTOCOL_NS = 'urn:oasis:names:tc:SAML:2.0:protocol';
const SAML_SUCCESS_STATUS = 'urn:oasis:names:tc:SAML:2.0:status:Success';
const ENVELOPED_SIGNATURE_TRANSFORM =
  'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const SAML_BEARER_CONFIRMATION_METHOD = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';
const ALLOWED_C14N_ALGORITHMS = new Set([
  'http://www.w3.org/2001/10/xml-exc-c14n#',
  'http://www.w3.org/2001/10/xml-exc-c14n#WithComments',
  'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
]);
const ALLOWED_TRANSFORM_ALGORITHMS = new Set([
  ENVELOPED_SIGNATURE_TRANSFORM,
  ...ALLOWED_C14N_ALGORITHMS,
]);

const MAX_SAML_XML_BYTES = 256 * 1024;
const CLOCK_SKEW_MS = 60_000;

export interface SamlVerificationOptions {
  idpX509CertPem: string;
  expectedIssuer?: string | null;
  expectedAudience: string;
  expectedRecipient: string;
  now?: Date;
}

export interface VerifiedSamlAssertion {
  assertionId: string;
  issuer: string | null;
  email: string;
  nameId: string;
  notOnOrAfter: Date;
  sessionIndex: string | null;
  attributes: Record<string, string[]>;
}

export class SamlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SamlValidationError';
  }
}

interface XmlAttr {
  name: string;
  prefix: string;
  localName: string;
  value: string;
  nsUri: string;
}

interface XmlElement {
  kind: 'element';
  name: string;
  prefix: string;
  localName: string;
  nsUri: string;
  nsDecls: Map<string, string>; // prefix ('' for default) -> uri
  attrs: XmlAttr[];
  children: XmlNode[];
  parent: XmlElement | null;
}

interface XmlText {
  kind: 'text';
  value: string;
}

type XmlNode = XmlElement | XmlText;

export function buildSamlSpMetadataXml(input: {
  entityId: string;
  acsUrl: string;
  nameIdFormat?: string;
}): string {
  const entityId = escapeXmlAttr(input.entityId);
  const acsUrl = escapeXmlAttr(input.acsUrl);
  const nameIdFormat = escapeXmlText(
    input.nameIdFormat ||
      'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  );
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">\n` +
    `  <md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="${SAML_PROTOCOL_NS}">\n` +
    `    <md:NameIDFormat>${nameIdFormat}</md:NameIDFormat>\n` +
    `    <md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${acsUrl}" index="0" isDefault="true"/>\n` +
    `  </md:SPSSODescriptor>\n` +
    `</md:EntityDescriptor>\n`
  );
}

export function buildSamlRedirectAuthorizeUrl(input: {
  idpSsoUrl: string;
  spEntityId: string;
  acsUrl: string;
  requestId: string;
  relayState: string;
  nameIdFormat?: string;
}): string {
  const issueInstant = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const format =
    input.nameIdFormat ||
    'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';
  const authnRequest =
    `<samlp:AuthnRequest xmlns:samlp="${SAML_PROTOCOL_NS}" xmlns:saml="${SAML_ASSERTION_NS}" ` +
    `ID="_${escapeXmlAttr(input.requestId)}" Version="2.0" IssueInstant="${issueInstant}" ` +
    `ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" ` +
    `AssertionConsumerServiceURL="${escapeXmlAttr(input.acsUrl)}" ` +
    `Destination="${escapeXmlAttr(input.idpSsoUrl)}">` +
    `<saml:Issuer>${escapeXmlText(input.spEntityId)}</saml:Issuer>` +
    `<samlp:NameIDPolicy Format="${escapeXmlAttr(format)}" AllowCreate="true"/>` +
    `</samlp:AuthnRequest>`;

  const deflated = deflateRawSync(Buffer.from(authnRequest, 'utf8'));
  const url = new URL(input.idpSsoUrl);
  url.searchParams.set('SAMLRequest', deflated.toString('base64'));
  url.searchParams.set('RelayState', input.relayState);
  return url.toString();
}

/**
 * Verifies a Base64-encoded SAML 2.0 HTTP-POST Response with strict XMLDSig verification
 * pinned exclusively to the configured IdP X.509 certificate, resistant to XXE and XSW attacks.
 */
export function verifySamlPostResponse(
  samlResponseBase64: string,
  options: SamlVerificationOptions,
): VerifiedSamlAssertion {
  if (!samlResponseBase64 || typeof samlResponseBase64 !== 'string') {
    throw new SamlValidationError('Missing SAMLResponse payload.');
  }
  const cleanedB64 = samlResponseBase64.replace(/\s+/g, '');
  if (cleanedB64.length === 0 || cleanedB64.length > MAX_SAML_XML_BYTES * 2) {
    throw new SamlValidationError('Invalid or oversized SAMLResponse payload.');
  }
  const xmlBuf = Buffer.from(cleanedB64, 'base64');
  if (xmlBuf.byteLength === 0 || xmlBuf.byteLength > MAX_SAML_XML_BYTES) {
    throw new SamlValidationError('Decoded SAML XML exceeds size bounds.');
  }
  // Normalize XML 1.0 §2.11 line endings (\r\n and \r -> \n) prior to parsing & C14N
  const xml = xmlBuf.toString('utf8').replace(/\r\n?/g, '\n');

  // Strict XXE / DTD / ENTITY rejection before parsing
  if (/<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST)\b/i.test(xml)) {
    throw new SamlValidationError(
      'XML DTD/ENTITY declarations are strictly forbidden in SAML responses.',
    );
  }

  let cert: X509Certificate;
  try {
    cert = new X509Certificate(options.idpX509CertPem);
  } catch {
    throw new SamlValidationError(
      'Configured IdP X.509 certificate is invalid.',
    );
  }

  const root = parseStrictXml(xml);
  if (root.localName !== 'Response' || root.nsUri !== SAML_PROTOCOL_NS) {
    throw new SamlValidationError('SAML root element must be samlp:Response.');
  }

  // Verify Destination on Response if present
  const destination = getAttr(root, 'Destination');
  if (destination && destination !== options.expectedRecipient) {
    throw new SamlValidationError(
      'SAML Response Destination does not match ACS URL.',
    );
  }

  // Verify StatusCode == Success
  const statusEl = findDirectChild(root, 'Status', SAML_PROTOCOL_NS);
  const statusCodeEl = statusEl
    ? findDirectChild(statusEl, 'StatusCode', SAML_PROTOCOL_NS)
    : null;
  if (getAttr(statusCodeEl, 'Value') !== SAML_SUCCESS_STATUS) {
    throw new SamlValidationError('SAML Response status is not Success.');
  }

  // Index all ID attributes across document and forbid duplicate IDs (anti-XSW)
  const idIndex = new Map<string, XmlElement>();
  collectElementIds(root, idIndex);

  // Locate ds:Signature elements (either directly under Response or directly under Assertion)
  const responseSig = findDirectChild(root, 'Signature', XMLDSIG_NS);
  const directAssertions = findDirectChildren(
    root,
    'Assertion',
    SAML_ASSERTION_NS,
  );
  let verifiedSignedElement: XmlElement | null = null;
  let signedAssertion: XmlElement | null = null;

  if (responseSig) {
    verifiedSignedElement = verifyEnvelopedSignature(
      responseSig,
      root,
      idIndex,
      cert,
    );
    if (verifiedSignedElement !== root) {
      throw new SamlValidationError(
        'Response-level XMLDSig signature must sign the root Response element.',
      );
    }
    if (directAssertions.length !== 1) {
      throw new SamlValidationError(
        'Signed SAML Response must contain exactly one Assertion element.',
      );
    }
    signedAssertion = directAssertions[0]!;
  } else {
    // Assertion-level signature: find direct Assertion carrying ds:Signature
    const signedCandidates = directAssertions.filter((a) =>
      Boolean(findDirectChild(a, 'Signature', XMLDSIG_NS)),
    );
    if (signedCandidates.length !== 1) {
      throw new SamlValidationError(
        'SAML Response must contain a valid XMLDSig signature on the Response or Assertion.',
      );
    }
    const candidate = signedCandidates[0]!;
    const assertionSig = findDirectChild(candidate, 'Signature', XMLDSIG_NS)!;
    verifiedSignedElement = verifyEnvelopedSignature(
      assertionSig,
      candidate,
      idIndex,
      cert,
    );
    if (verifiedSignedElement !== candidate) {
      throw new SamlValidationError(
        'Assertion-level XMLDSig signature must reference the exact Assertion element.',
      );
    }
    signedAssertion = candidate;
  }

  // All claims are extracted EXCLUSIVELY from the cryptographically verified `signedAssertion`!
  const assertionId = getAttr(signedAssertion, 'ID');
  if (!assertionId || assertionId.trim().length < 4) {
    throw new SamlValidationError(
      'Signed SAML Assertion is missing a valid ID.',
    );
  }

  const assertionIssuerEl = findDirectChild(
    signedAssertion,
    'Issuer',
    SAML_ASSERTION_NS,
  );
  const responseIssuerEl =
    verifiedSignedElement === root
      ? findDirectChild(root, 'Issuer', SAML_ASSERTION_NS)
      : null;
  const issuer =
    textContent(assertionIssuerEl)?.trim() ||
    textContent(responseIssuerEl)?.trim() ||
    null;
  if (
    options.expectedIssuer &&
    issuer &&
    issuer.replace(/\/+$/, '') !==
      options.expectedIssuer.trim().replace(/\/+$/, '')
  ) {
    throw new SamlValidationError(
      'SAML Issuer does not match configured IdP Entity ID.',
    );
  }
  if (options.expectedIssuer && !issuer) {
    throw new SamlValidationError(
      'Signed SAML Assertion is missing required Issuer.',
    );
  }

  const nowMs = (options.now ?? new Date()).getTime();
  const conditions = findDirectChild(
    signedAssertion,
    'Conditions',
    SAML_ASSERTION_NS,
  );
  if (!conditions) {
    throw new SamlValidationError(
      'Signed SAML Assertion is missing Conditions.',
    );
  }

  const notBeforeRaw = getAttr(conditions, 'NotBefore');
  const notOnOrAfterRaw = getAttr(conditions, 'NotOnOrAfter');
  if (!notOnOrAfterRaw) {
    throw new SamlValidationError('SAML Conditions must include NotOnOrAfter.');
  }
  const notOnOrAfterMs = Date.parse(notOnOrAfterRaw);
  if (Number.isNaN(notOnOrAfterMs)) {
    throw new SamlValidationError('SAML Conditions NotOnOrAfter is invalid.');
  }
  if (nowMs >= notOnOrAfterMs + CLOCK_SKEW_MS) {
    throw new SamlValidationError('SAML Assertion has expired.');
  }
  if (notBeforeRaw) {
    const notBeforeMs = Date.parse(notBeforeRaw);
    if (Number.isNaN(notBeforeMs) || nowMs + CLOCK_SKEW_MS < notBeforeMs) {
      throw new SamlValidationError('SAML Assertion is not yet valid.');
    }
  }

  // AudienceRestriction verification
  const audienceRestrictions = findDirectChildren(
    conditions,
    'AudienceRestriction',
    SAML_ASSERTION_NS,
  );
  const audiences = audienceRestrictions.flatMap((ar) =>
    findDirectChildren(ar, 'Audience', SAML_ASSERTION_NS).map((a) =>
      textContent(a).trim(),
    ),
  );
  if (!audiences.includes(options.expectedAudience)) {
    throw new SamlValidationError(
      'SAML Assertion Audience does not match configured SP Entity ID.',
    );
  }

  // Subject / NameID / SubjectConfirmationData verification
  const subject = findDirectChild(
    signedAssertion,
    'Subject',
    SAML_ASSERTION_NS,
  );
  if (!subject) {
    throw new SamlValidationError('Signed SAML Assertion is missing Subject.');
  }
  const nameIdEl = findDirectChild(subject, 'NameID', SAML_ASSERTION_NS);
  const nameId = textContent(nameIdEl).trim();

  // SubjectConfirmationData verification (SAML 2.0 Web Browser SSO Profile §4.1.4.3 — fail-closed)
  const subjectConfirmations = findDirectChildren(
    subject,
    'SubjectConfirmation',
    SAML_ASSERTION_NS,
  );
  const bearerConfirmations = subjectConfirmations.filter(
    (sc) => getAttr(sc, 'Method') === SAML_BEARER_CONFIRMATION_METHOD,
  );
  if (bearerConfirmations.length === 0) {
    throw new SamlValidationError(
      'Signed SAML Assertion must include a bearer SubjectConfirmation.',
    );
  }
  let validBearerFound = false;
  for (const sc of bearerConfirmations) {
    const scd = findDirectChild(
      sc,
      'SubjectConfirmationData',
      SAML_ASSERTION_NS,
    );
    if (!scd) continue;
    const recipient = getAttr(scd, 'Recipient');
    if (!recipient || recipient !== options.expectedRecipient) {
      throw new SamlValidationError(
        'SAML SubjectConfirmationData Recipient is missing or does not match ACS URL.',
      );
    }
    const scdNotOnOrAfter = getAttr(scd, 'NotOnOrAfter');
    if (!scdNotOnOrAfter) {
      throw new SamlValidationError(
        'SAML SubjectConfirmationData must include NotOnOrAfter.',
      );
    }
    const scdExpMs = Date.parse(scdNotOnOrAfter);
    if (Number.isNaN(scdExpMs) || nowMs >= scdExpMs + CLOCK_SKEW_MS) {
      throw new SamlValidationError(
        'SAML SubjectConfirmationData has expired.',
      );
    }
    validBearerFound = true;
  }
  if (!validBearerFound) {
    throw new SamlValidationError(
      'Signed SAML Assertion bearer SubjectConfirmation is missing SubjectConfirmationData.',
    );
  }

  // Attributes extraction
  const attributes: Record<string, string[]> = {};
  const attrStatements = findDirectChildren(
    signedAssertion,
    'AttributeStatement',
    SAML_ASSERTION_NS,
  );
  for (const stmt of attrStatements) {
    for (const attr of findDirectChildren(
      stmt,
      'Attribute',
      SAML_ASSERTION_NS,
    )) {
      const attrName = getAttr(attr, 'Name')?.trim();
      if (!attrName) continue;
      const values = findDirectChildren(
        attr,
        'AttributeValue',
        SAML_ASSERTION_NS,
      )
        .map((v) => textContent(v).trim())
        .filter(Boolean);
      attributes[attrName] = values;
    }
  }

  const emailCandidate =
    (nameId.includes('@') ? nameId : null) ??
    attributes['email']?.[0] ??
    attributes['Email']?.[0] ??
    attributes['mail']?.[0] ??
    attributes[
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'
    ]?.[0] ??
    null;

  if (!emailCandidate || !emailCandidate.includes('@')) {
    throw new SamlValidationError(
      'Signed SAML Assertion does not contain a valid email NameID or attribute.',
    );
  }

  const authnStmt = findDirectChild(
    signedAssertion,
    'AuthnStatement',
    SAML_ASSERTION_NS,
  );
  const sessionIndex = getAttr(authnStmt, 'SessionIndex') ?? null;

  return {
    assertionId,
    issuer,
    email: emailCandidate.toLowerCase(),
    nameId,
    notOnOrAfter: new Date(notOnOrAfterMs),
    sessionIndex,
    attributes,
  };
}

function verifyEnvelopedSignature(
  signatureEl: XmlElement,
  expectedParent: XmlElement,
  idIndex: Map<string, XmlElement>,
  cert: X509Certificate,
): XmlElement {
  const signedInfo = findDirectChild(signatureEl, 'SignedInfo', XMLDSIG_NS);
  const signatureValueEl = findDirectChild(
    signatureEl,
    'SignatureValue',
    XMLDSIG_NS,
  );
  if (!signedInfo || !signatureValueEl) {
    throw new SamlValidationError('Malformed XMLDSig Signature element.');
  }

  const sigMethodEl = findDirectChild(
    signedInfo,
    'SignatureMethod',
    XMLDSIG_NS,
  );
  const sigAlg = getAttr(sigMethodEl, 'Algorithm') ?? '';
  const { nodeHashAlg, isEcdsa } = resolveSignatureAlgorithm(sigAlg);

  const references = findDirectChildren(signedInfo, 'Reference', XMLDSIG_NS);
  if (references.length !== 1) {
    throw new SamlValidationError(
      'XMLDSig SignedInfo must contain exactly one Reference.',
    );
  }
  const reference = references[0]!;
  const uri = getAttr(reference, 'URI');
  if (!uri || !uri.startsWith('#') || uri.length < 2) {
    throw new SamlValidationError(
      'XMLDSig Reference must specify an explicit #ID URI.',
    );
  }
  const targetId = uri.slice(1);
  const targetElement = idIndex.get(targetId);
  if (!targetElement || targetElement !== expectedParent) {
    throw new SamlValidationError(
      'XMLDSig Reference URI does not match the enclosing signed SAML element.',
    );
  }

  // Check transforms & InclusiveNamespaces
  let inclusivePrefixes = new Set<string>();
  const transformsEl = findDirectChild(reference, 'Transforms', XMLDSIG_NS);
  const transforms = transformsEl
    ? findDirectChildren(transformsEl, 'Transform', XMLDSIG_NS)
    : [];
  const hasEnveloped = transforms.some(
    (t) => getAttr(t, 'Algorithm') === ENVELOPED_SIGNATURE_TRANSFORM,
  );
  if (!hasEnveloped) {
    throw new SamlValidationError(
      'XMLDSig Reference must include the enveloped-signature transform.',
    );
  }
  for (const t of transforms) {
    const alg = getAttr(t, 'Algorithm') ?? '';
    if (!ALLOWED_TRANSFORM_ALGORITHMS.has(alg)) {
      throw new SamlValidationError(
        `Unsupported XMLDSig Transform algorithm: ${alg || '(empty)'}.`,
      );
    }
    if (alg.startsWith('http://www.w3.org/2001/10/xml-exc-c14n#')) {
      inclusivePrefixes = extractInclusivePrefixes(t);
    }
  }

  const digestMethodEl = findDirectChild(reference, 'DigestMethod', XMLDSIG_NS);
  const digestAlg = resolveDigestAlgorithm(
    getAttr(digestMethodEl, 'Algorithm') ?? '',
  );
  const digestValueEl = findDirectChild(reference, 'DigestValue', XMLDSIG_NS);
  const expectedDigestB64 = textContent(digestValueEl).replace(/\s+/g, '');
  if (!expectedDigestB64) {
    throw new SamlValidationError('XMLDSig Reference is missing DigestValue.');
  }

  // 1. Canonicalize target subtree excluding enveloped ds:Signature and check digest
  const canonicalTarget = canonicalizeExclusive(
    targetElement,
    signatureEl,
    inclusivePrefixes,
  );
  const computedDigest = createHash(digestAlg)
    .update(canonicalTarget, 'utf8')
    .digest();
  const expectedDigest = Buffer.from(expectedDigestB64, 'base64');
  if (
    computedDigest.length !== expectedDigest.length ||
    !timingSafeEqual(computedDigest, expectedDigest)
  ) {
    throw new SamlValidationError(
      'XMLDSig DigestValue mismatch (SAML payload tampered).',
    );
  }

  // 2. Canonicalize ds:SignedInfo and verify signature with pinned IdP X.509 certificate public key
  const c14nMethodEl = findDirectChild(
    signedInfo,
    'CanonicalizationMethod',
    XMLDSIG_NS,
  );
  const c14nAlg = getAttr(c14nMethodEl, 'Algorithm') ?? '';
  if (!ALLOWED_C14N_ALGORITHMS.has(c14nAlg)) {
    throw new SamlValidationError(
      `Unsupported XMLDSig CanonicalizationMethod algorithm: ${c14nAlg || '(empty)'}.`,
    );
  }
  const signedInfoPrefixes = c14nMethodEl
    ? extractInclusivePrefixes(c14nMethodEl)
    : new Set<string>();
  const canonicalSignedInfo = canonicalizeExclusive(
    signedInfo,
    null,
    signedInfoPrefixes,
  );

  const signatureBytes = Buffer.from(
    textContent(signatureValueEl).replace(/\s+/g, ''),
    'base64',
  );
  const verified = isEcdsa
    ? cryptoVerify(
        nodeHashAlg,
        Buffer.from(canonicalSignedInfo, 'utf8'),
        { key: cert.publicKey, dsaEncoding: 'ieee-p1363' },
        signatureBytes,
      )
    : cryptoVerify(
        nodeHashAlg,
        Buffer.from(canonicalSignedInfo, 'utf8'),
        cert.publicKey,
        signatureBytes,
      );

  if (!verified) {
    throw new SamlValidationError(
      'XMLDSig SignatureValue verification failed against configured IdP X.509 certificate.',
    );
  }

  return targetElement;
}

function resolveSignatureAlgorithm(alg: string): {
  nodeHashAlg: string;
  isEcdsa: boolean;
} {
  if (alg === 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256') {
    return { nodeHashAlg: 'sha256', isEcdsa: false };
  }
  if (alg === 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512') {
    return { nodeHashAlg: 'sha512', isEcdsa: false };
  }
  if (alg === 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256') {
    return { nodeHashAlg: 'sha256', isEcdsa: true };
  }
  throw new SamlValidationError(
    `Unsupported or insecure XMLDSig SignatureMethod algorithm: ${alg || '(missing)'}`,
  );
}

function resolveDigestAlgorithm(alg: string): 'sha256' | 'sha512' {
  if (alg === 'http://www.w3.org/2001/04/xmlenc#sha256') return 'sha256';
  if (alg === 'http://www.w3.org/2001/04/xmlenc#sha512') return 'sha512';
  throw new SamlValidationError(
    `Unsupported or insecure XMLDSig DigestMethod algorithm: ${alg || '(missing)'}`,
  );
}

function extractInclusivePrefixes(el: XmlElement): Set<string> {
  const result = new Set<string>();
  for (const child of el.children) {
    if (child.kind === 'element' && child.localName === 'InclusiveNamespaces') {
      const list = getAttr(child, 'PrefixList');
      if (list) {
        for (const p of list.trim().split(/\s+/)) {
          if (p) result.add(p === '#default' ? '' : p);
        }
      }
    }
  }
  return result;
}

/**
 * Exclusive XML Canonicalization (http://www.w3.org/2001/10/xml-exc-c14n#).
 * Computes visibly utilized namespace declarations, sorts attributes per C14N spec,
 * excludes enveloped signature subtree when requested, and strips XML comments.
 */
function canonicalizeExclusive(
  root: XmlElement,
  excludeElement: XmlElement | null,
  inclusivePrefixes: Set<string>,
): string {
  const render = (el: XmlElement, renderedNs: Map<string, string>): string => {
    if (excludeElement && el === excludeElement) return '';

    const inScope = collectInScopeNamespaces(el);
    const visiblyUtilized = new Set<string>();
    visiblyUtilized.add(el.prefix);
    for (const attr of el.attrs) {
      if (attr.prefix) visiblyUtilized.add(attr.prefix);
    }
    for (const p of inclusivePrefixes) {
      if (inScope.has(p)) visiblyUtilized.add(p);
    }

    const nextRendered = new Map(renderedNs);
    const nsAttrs: Array<{ prefix: string; uri: string }> = [];
    for (const prefix of visiblyUtilized) {
      const uri = inScope.get(prefix);
      if (uri === undefined) continue;
      if (renderedNs.get(prefix) !== uri) {
        if (prefix === '' && uri === '' && !renderedNs.has('')) continue;
        nsAttrs.push({ prefix, uri });
        nextRendered.set(prefix, uri);
      }
    }
    nsAttrs.sort((a, b) =>
      a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : 0,
    );

    const sortedAttrs = [...el.attrs].sort((a, b) => {
      if (a.nsUri !== b.nsUri) return a.nsUri < b.nsUri ? -1 : 1;
      return a.localName < b.localName ? -1 : a.localName > b.localName ? 1 : 0;
    });

    let out = `<${el.name}`;
    for (const ns of nsAttrs) {
      const attrName = ns.prefix === '' ? 'xmlns' : `xmlns:${ns.prefix}`;
      out += ` ${attrName}="${escapeC14nAttr(ns.uri)}"`;
    }
    for (const attr of sortedAttrs) {
      out += ` ${attr.name}="${escapeC14nAttr(attr.value)}"`;
    }
    out += '>';

    for (const child of el.children) {
      if (child.kind === 'text') {
        out += escapeC14nText(child.value);
      } else {
        out += render(child, nextRendered);
      }
    }
    out += `</${el.name}>`;
    return out;
  };

  return render(root, new Map());
}

function collectInScopeNamespaces(el: XmlElement): Map<string, string> {
  const chain: XmlElement[] = [];
  let cursor: XmlElement | null = el;
  while (cursor) {
    chain.push(cursor);
    cursor = cursor.parent;
  }
  const map = new Map<string, string>();
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    for (const [prefix, uri] of chain[i]!.nsDecls.entries()) {
      map.set(prefix, uri);
    }
  }
  return map;
}

function collectElementIds(
  el: XmlElement,
  index: Map<string, XmlElement>,
): void {
  for (const attr of el.attrs) {
    if (
      attr.localName === 'ID' ||
      attr.localName === 'Id' ||
      attr.localName === 'id'
    ) {
      if (index.has(attr.value)) {
        throw new SamlValidationError(
          `Duplicate XML ID attribute '${attr.value}' detected (potential XML Signature Wrapping).`,
        );
      }
      index.set(attr.value, el);
    }
  }
  for (const child of el.children) {
    if (child.kind === 'element') {
      collectElementIds(child, index);
    }
  }
}

function parseStrictXml(rawXml: string): XmlElement {
  const xml = rawXml.replace(/\r\n?/g, '\n');
  let pos = 0;
  const len = xml.length;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const skipIgnorable = () => {
    while (pos < len) {
      if (/\s/.test(xml[pos]!)) {
        pos += 1;
      } else if (xml.startsWith('<?', pos)) {
        const end = xml.indexOf('?>', pos + 2);
        if (end === -1)
          throw new SamlValidationError(
            'Unterminated XML processing instruction.',
          );
        pos = end + 2;
      } else if (xml.startsWith('<!--', pos)) {
        const end = xml.indexOf('-->', pos + 4);
        if (end === -1)
          throw new SamlValidationError('Unterminated XML comment.');
        pos = end + 3;
      } else {
        break;
      }
    }
  };

  skipIgnorable();

  while (pos < len) {
    if (xml.startsWith('<!--', pos)) {
      const end = xml.indexOf('-->', pos + 4);
      if (end === -1)
        throw new SamlValidationError('Unterminated XML comment.');
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', pos)) {
      const end = xml.indexOf(']]>', pos + 9);
      if (end === -1)
        throw new SamlValidationError('Unterminated CDATA section.');
      const text = xml.slice(pos + 9, end);
      if (stack.length > 0) {
        stack[stack.length - 1]!.children.push({ kind: 'text', value: text });
      }
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('</', pos)) {
      const end = xml.indexOf('>', pos + 2);
      if (end === -1)
        throw new SamlValidationError('Unterminated closing XML tag.');
      const tagName = xml.slice(pos + 2, end).trim();
      const top = stack.pop();
      if (!top || top.name !== tagName) {
        throw new SamlValidationError(
          `Mismatched closing XML tag </${tagName}>.`,
        );
      }
      pos = end + 1;
      if (stack.length === 0) {
        skipIgnorable();
        if (pos < len) {
          throw new SamlValidationError(
            'Unexpected trailing content after root XML element.',
          );
        }
        break;
      }
      continue;
    }
    if (xml[pos] === '<') {
      if (xml[pos + 1] === '!' || xml[pos + 1] === '?') {
        throw new SamlValidationError(
          'Unsupported XML directive in SAML response.',
        );
      }
      pos += 1;
      const nameStart = pos;
      while (pos < len && !/[\s/>]/.test(xml[pos]!)) pos += 1;
      const tagName = xml.slice(nameStart, pos);
      if (!tagName) throw new SamlValidationError('Empty XML tag name.');

      const rawAttrs: Array<{ name: string; value: string }> = [];
      let selfClosing = false;

      while (pos < len) {
        while (pos < len && /\s/.test(xml[pos]!)) pos += 1;
        if (xml.startsWith('/>', pos)) {
          selfClosing = true;
          pos += 2;
          break;
        }
        if (xml[pos] === '>') {
          pos += 1;
          break;
        }
        const attrStart = pos;
        while (pos < len && !/[\s=/>]/.test(xml[pos]!)) pos += 1;
        const attrName = xml.slice(attrStart, pos);
        while (pos < len && /\s/.test(xml[pos]!)) pos += 1;
        if (xml[pos] !== '=') {
          throw new SamlValidationError(
            `Malformed XML attribute '${attrName}'.`,
          );
        }
        pos += 1;
        while (pos < len && /\s/.test(xml[pos]!)) pos += 1;
        const quote = xml[pos];
        if (quote !== '"' && quote !== "'") {
          throw new SamlValidationError(
            `Unquoted XML attribute '${attrName}'.`,
          );
        }
        pos += 1;
        const valStart = pos;
        const valEnd = xml.indexOf(quote, pos);
        if (valEnd === -1) {
          throw new SamlValidationError(
            `Unterminated XML attribute '${attrName}'.`,
          );
        }
        const attrVal = decodeXmlEntities(xml.slice(valStart, valEnd));
        pos = valEnd + 1;
        rawAttrs.push({ name: attrName, value: attrVal });
      }

      const parent = stack.length > 0 ? stack[stack.length - 1]! : null;
      const inheritedNs = parent
        ? collectInScopeNamespaces(parent)
        : new Map<string, string>();
      const nsDecls = new Map<string, string>();
      const regularRawAttrs: Array<{ name: string; value: string }> = [];

      for (const attr of rawAttrs) {
        if (attr.name === 'xmlns') {
          nsDecls.set('', attr.value);
          inheritedNs.set('', attr.value);
        } else if (attr.name.startsWith('xmlns:')) {
          const p = attr.name.slice(6);
          nsDecls.set(p, attr.value);
          inheritedNs.set(p, attr.value);
        } else {
          regularRawAttrs.push(attr);
        }
      }

      const [elPrefix, elLocal] = splitQName(tagName);
      const elNsUri = inheritedNs.get(elPrefix) ?? '';
      const attrs: XmlAttr[] = regularRawAttrs.map((a) => {
        const [aPrefix, aLocal] = splitQName(a.name);
        return {
          name: a.name,
          prefix: aPrefix,
          localName: aLocal,
          value: a.value,
          nsUri: aPrefix ? (inheritedNs.get(aPrefix) ?? '') : '',
        };
      });

      const el: XmlElement = {
        kind: 'element',
        name: tagName,
        prefix: elPrefix,
        localName: elLocal,
        nsUri: elNsUri,
        nsDecls,
        attrs,
        children: [],
        parent,
      };

      if (parent) {
        parent.children.push(el);
      } else {
        if (root) {
          throw new SamlValidationError(
            'SAML XML must have a single root element.',
          );
        }
        root = el;
      }

      if (!selfClosing) {
        stack.push(el);
      } else if (stack.length === 0) {
        skipIgnorable();
        break;
      }
      continue;
    }

    const nextTag = xml.indexOf('<', pos);
    const rawText = nextTag === -1 ? xml.slice(pos) : xml.slice(pos, nextTag);
    pos = nextTag === -1 ? len : nextTag;
    if (stack.length > 0 && rawText.length > 0) {
      stack[stack.length - 1]!.children.push({
        kind: 'text',
        value: decodeXmlEntities(rawText),
      });
    }
  }

  if (!root || stack.length > 0) {
    throw new SamlValidationError('Incomplete or malformed SAML XML document.');
  }
  return root;
}

function splitQName(name: string): [string, string] {
  const idx = name.indexOf(':');
  if (idx === -1) return ['', name];
  return [name.slice(0, idx), name.slice(idx + 1)];
}

function findDirectChild(
  el: XmlElement,
  localName: string,
  nsUri?: string,
): XmlElement | null {
  for (const child of el.children) {
    if (
      child.kind === 'element' &&
      child.localName === localName &&
      (nsUri === undefined || child.nsUri === nsUri)
    ) {
      return child;
    }
  }
  return null;
}

function findDirectChildren(
  el: XmlElement,
  localName: string,
  nsUri?: string,
): XmlElement[] {
  return el.children.filter(
    (child): child is XmlElement =>
      child.kind === 'element' &&
      child.localName === localName &&
      (nsUri === undefined || child.nsUri === nsUri),
  );
}

function getAttr(el: XmlElement | null, localName: string): string | null {
  if (!el) return null;
  const found = el.attrs.find((a) => a.localName === localName);
  return found ? found.value : null;
}

function textContent(el: XmlElement | null): string {
  if (!el) return '';
  let out = '';
  for (const child of el.children) {
    if (child.kind === 'text') out += child.value;
    else out += textContent(child);
  }
  return out;
}

function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(lt|gt|amp|quot|apos|#(\d+)|#x([0-9a-fA-F]+));/g,
    (_m, named: string, dec?: string, hex?: string) => {
      if (named === 'lt') return '<';
      if (named === 'gt') return '>';
      if (named === 'amp') return '&';
      if (named === 'quot') return '"';
      if (named === 'apos') return "'";
      if (dec) return String.fromCodePoint(Number.parseInt(dec, 10));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
      return '';
    },
  );
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeC14nAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\t', '&#x9;')
    .replaceAll('\n', '&#xA;')
    .replaceAll('\r', '&#xD;');
}

function escapeC14nText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#xD;');
}

/**
 * Generates a genuinely XMLDSig-signed SAML 2.0 Response (Base64) using an RSA private key.
 * Exported for deterministic cryptographic testing of SAML ACS verification.
 */
export function buildSignedSamlResponseForTest(input: {
  assertionId: string;
  issuer: string;
  audience: string;
  recipient: string;
  email: string;
  privateKeyPem: string;
  notBefore?: Date;
  notOnOrAfter?: Date;
  signTarget?: 'assertion' | 'response';
}): string {
  const now = new Date();
  const notBefore = (
    input.notBefore ?? new Date(now.getTime() - 60_000)
  ).toISOString();
  const notOnOrAfter = (
    input.notOnOrAfter ?? new Date(now.getTime() + 300_000)
  ).toISOString();
  const issueInstant = now.toISOString();
  const responseId = `_resp_${input.assertionId}`;

  const assertionXml =
    `<saml:Assertion xmlns:saml="${SAML_ASSERTION_NS}" ID="${escapeXmlAttr(input.assertionId)}" IssueInstant="${issueInstant}" Version="2.0">` +
    `<saml:Issuer>${escapeXmlText(input.issuer)}</saml:Issuer>` +
    `<saml:Subject>` +
    `<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${escapeXmlText(input.email)}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${escapeXmlAttr(input.recipient)}"/>` +
    `</saml:SubjectConfirmation>` +
    `</saml:Subject>` +
    `<saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}">` +
    `<saml:AudienceRestriction><saml:Audience>${escapeXmlText(input.audience)}</saml:Audience></saml:AudienceRestriction>` +
    `</saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${issueInstant}" SessionIndex="_sess_${escapeXmlAttr(input.assertionId)}">` +
    `<saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>` +
    `</saml:AuthnStatement>` +
    `</saml:Assertion>`;

  const unsignedResponseXml =
    `<samlp:Response xmlns:samlp="${SAML_PROTOCOL_NS}" xmlns:saml="${SAML_ASSERTION_NS}" ` +
    `ID="${escapeXmlAttr(responseId)}" Version="2.0" IssueInstant="${issueInstant}" Destination="${escapeXmlAttr(input.recipient)}">` +
    `<saml:Issuer>${escapeXmlText(input.issuer)}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="${SAML_SUCCESS_STATUS}"/></samlp:Status>` +
    assertionXml +
    `</samlp:Response>`;

  const parsedDoc = parseStrictXml(unsignedResponseXml);
  const targetKind = input.signTarget ?? 'assertion';
  const targetEl =
    targetKind === 'response'
      ? parsedDoc
      : findDirectChild(parsedDoc, 'Assertion', SAML_ASSERTION_NS)!;
  const targetId = getAttr(targetEl, 'ID')!;
  const canonicalTarget = canonicalizeExclusive(targetEl, null, new Set());
  const digestB64 = createHash('sha256')
    .update(canonicalTarget, 'utf8')
    .digest('base64');

  const signedInfoXml =
    `<ds:SignedInfo xmlns:ds="${XMLDSIG_NS}">` +
    `<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>` +
    `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>` +
    `<ds:Reference URI="#${escapeXmlAttr(targetId)}">` +
    `<ds:Transforms>` +
    `<ds:Transform Algorithm="${ENVELOPED_SIGNATURE_TRANSFORM}"/>` +
    `<ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>` +
    `</ds:Transforms>` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>` +
    `<ds:DigestValue>${digestB64}</ds:DigestValue>` +
    `</ds:Reference>` +
    `</ds:SignedInfo>`;

  const parsedSignedInfo = parseStrictXml(signedInfoXml);
  const canonicalSignedInfo = canonicalizeExclusive(
    parsedSignedInfo,
    null,
    new Set(),
  );
  const signatureB64 = cryptoSign(
    'sha256',
    Buffer.from(canonicalSignedInfo, 'utf8'),
    input.privateKeyPem,
  ).toString('base64');

  const signatureXml =
    `<ds:Signature xmlns:ds="${XMLDSIG_NS}">` +
    signedInfoXml +
    `<ds:SignatureValue>${signatureB64}</ds:SignatureValue>` +
    `</ds:Signature>`;

  const finalXml =
    targetKind === 'response'
      ? unsignedResponseXml.replace(
          `<samlp:Status>`,
          `${signatureXml}<samlp:Status>`,
        )
      : unsignedResponseXml.replace(
          `<saml:Subject>`,
          `${signatureXml}<saml:Subject>`,
        );

  return Buffer.from(finalXml, 'utf8').toString('base64');
}

export function extractPublicKeyFromX509Pem(pem: string) {
  return createPublicKey(new X509Certificate(pem).publicKey);
}
