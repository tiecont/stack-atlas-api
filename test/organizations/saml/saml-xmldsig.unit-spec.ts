import { describe, expect, it } from 'vitest';
import {
  buildSignedSamlResponseForTest,
  buildSamlSpMetadataXml,
  SamlValidationError,
  verifySamlPostResponse,
} from '../../../src/modules/organizations/helpers/saml-xmldsig';
import { generateTestSelfSignedX509 } from './saml-test-cert';

describe('SAML 2.0 XMLDSig & SP Metadata verification', () => {
  const idpCert = generateTestSelfSignedX509('idp.acme.example');
  const attackerCert = generateTestSelfSignedX509('evil.attacker.example');
  const issuer = 'https://idp.acme.example/metadata';
  const audience =
    'https://api.stack-atlas.example/api/v1/auth/sso/org-1/saml/metadata';
  const recipient =
    'https://api.stack-atlas.example/api/v1/auth/sso/org-1/saml/acs';

  it('generates valid SP Metadata XML with WantAssertionsSigned=true and HTTP-POST ACS binding', () => {
    const xml = buildSamlSpMetadataXml({
      entityId: audience,
      acsUrl: recipient,
    });
    expect(xml).toContain('WantAssertionsSigned="true"');
    expect(xml).toContain('urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST');
    expect(xml).toContain(audience);
    expect(xml).toContain(recipient);
  });

  it('verifies a genuinely XMLDSig-signed SAML Assertion and Response', () => {
    const b64AssertionSigned = buildSignedSamlResponseForTest({
      assertionId: '_assert_valid_1',
      issuer,
      audience,
      recipient,
      email: 'alice@acme.example',
      privateKeyPem: idpCert.privateKeyPem,
      signTarget: 'assertion',
    });

    const verified = verifySamlPostResponse(b64AssertionSigned, {
      idpX509CertPem: idpCert.certificatePem,
      expectedIssuer: issuer,
      expectedAudience: audience,
      expectedRecipient: recipient,
    });
    expect(verified.assertionId).toBe('_assert_valid_1');
    expect(verified.email).toBe('alice@acme.example');
    expect(verified.issuer).toBe(issuer);

    const b64ResponseSigned = buildSignedSamlResponseForTest({
      assertionId: '_assert_valid_2',
      issuer,
      audience,
      recipient,
      email: 'bob@acme.example',
      privateKeyPem: idpCert.privateKeyPem,
      signTarget: 'response',
    });
    const verifiedResp = verifySamlPostResponse(b64ResponseSigned, {
      idpX509CertPem: idpCert.certificatePem,
      expectedIssuer: issuer,
      expectedAudience: audience,
      expectedRecipient: recipient,
    });
    expect(verifiedResp.email).toBe('bob@acme.example');
  });

  it('rejects tampered NameID, wrong IdP certificate, expired assertion, DTD/XXE, and XSW duplicate-ID attacks', () => {
    const validB64 = buildSignedSamlResponseForTest({
      assertionId: '_assert_tamper_1',
      issuer,
      audience,
      recipient,
      email: 'alice@acme.example',
      privateKeyPem: idpCert.privateKeyPem,
    });
    const rawXml = Buffer.from(validB64, 'base64').toString('utf8');

    // 1. Tampered email breaks SHA-256 Exclusive C14N digest
    const tamperedB64 = Buffer.from(
      rawXml.replace('alice@acme.example', 'admin@acme.example'),
      'utf8',
    ).toString('base64');
    expect(() =>
      verifySamlPostResponse(tamperedB64, {
        idpX509CertPem: idpCert.certificatePem,
        expectedIssuer: issuer,
        expectedAudience: audience,
        expectedRecipient: recipient,
      }),
    ).toThrow(SamlValidationError);

    // 2. Signed by untrusted attacker certificate -> fails pinned X.509 verification
    const attackerB64 = buildSignedSamlResponseForTest({
      assertionId: '_assert_wrong_cert',
      issuer,
      audience,
      recipient,
      email: 'alice@acme.example',
      privateKeyPem: attackerCert.privateKeyPem,
    });
    expect(() =>
      verifySamlPostResponse(attackerB64, {
        idpX509CertPem: idpCert.certificatePem,
        expectedIssuer: issuer,
        expectedAudience: audience,
        expectedRecipient: recipient,
      }),
    ).toThrow(SamlValidationError);

    // 3. Expired assertion (NotOnOrAfter in the past)
    const expiredB64 = buildSignedSamlResponseForTest({
      assertionId: '_assert_expired',
      issuer,
      audience,
      recipient,
      email: 'alice@acme.example',
      privateKeyPem: idpCert.privateKeyPem,
      notBefore: new Date(Date.now() - 600_000),
      notOnOrAfter: new Date(Date.now() - 120_000),
    });
    expect(() =>
      verifySamlPostResponse(expiredB64, {
        idpX509CertPem: idpCert.certificatePem,
        expectedIssuer: issuer,
        expectedAudience: audience,
        expectedRecipient: recipient,
      }),
    ).toThrow(SamlValidationError);

    // 4. DTD / XXE payload rejected
    const xxeB64 = Buffer.from(
      `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>${rawXml}`,
      'utf8',
    ).toString('base64');
    expect(() =>
      verifySamlPostResponse(xxeB64, {
        idpX509CertPem: idpCert.certificatePem,
        expectedIssuer: issuer,
        expectedAudience: audience,
        expectedRecipient: recipient,
      }),
    ).toThrow(SamlValidationError);

    // 5. XML Signature Wrapping (XSW): duplicate ID attribute injected -> rejected
    const xswXml = rawXml.replace(
      '</samlp:Response>',
      '<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_assert_tamper_1"><saml:Subject><saml:NameID>evil@acme.example</saml:NameID></saml:Subject></saml:Assertion></samlp:Response>',
    );
    expect(() =>
      verifySamlPostResponse(Buffer.from(xswXml, 'utf8').toString('base64'), {
        idpX509CertPem: idpCert.certificatePem,
        expectedIssuer: issuer,
        expectedAudience: audience,
        expectedRecipient: recipient,
      }),
    ).toThrow(SamlValidationError);
  });

  it('normalizes CRLF line endings, requires bearer SubjectConfirmation, and rejects unknown Transforms fail-closed (P1-2)', () => {
    const validB64 = buildSignedSamlResponseForTest({
      assertionId: '_assert_crlf_1',
      issuer,
      audience,
      recipient,
      email: 'alice@acme.example',
      privateKeyPem: idpCert.privateKeyPem,
    });
    const rawXml = Buffer.from(validB64, 'base64').toString('utf8');

    // 1. CRLF normalization succeeds when XML line endings are Windows-style
    const crlfXml = rawXml.replaceAll('\n', '\r\n');
    const crlfVerified = verifySamlPostResponse(
      Buffer.from(crlfXml, 'utf8').toString('base64'),
      {
        idpX509CertPem: idpCert.certificatePem,
        expectedIssuer: issuer,
        expectedAudience: audience,
        expectedRecipient: recipient,
      },
    );
    expect(crlfVerified.email).toBe('alice@acme.example');

    // 2. Missing SubjectConfirmation is rejected fail-closed
    const noSubjectConfXml = rawXml.replace(
      /<saml:SubjectConfirmation[\s\S]*?<\/saml:SubjectConfirmation>/,
      '',
    );
    expect(() =>
      verifySamlPostResponse(
        Buffer.from(noSubjectConfXml, 'utf8').toString('base64'),
        {
          idpX509CertPem: idpCert.certificatePem,
          expectedIssuer: issuer,
          expectedAudience: audience,
          expectedRecipient: recipient,
        },
      ),
    ).toThrow(SamlValidationError);

    // 3. Unknown Transform algorithm is rejected fail-closed
    const unknownTransformXml = rawXml.replace(
      'http://www.w3.org/2001/10/xml-exc-c14n#',
      'http://www.w3.org/TR/1999/REC-xslt-19991116',
    );
    expect(() =>
      verifySamlPostResponse(
        Buffer.from(unknownTransformXml, 'utf8').toString('base64'),
        {
          idpX509CertPem: idpCert.certificatePem,
          expectedIssuer: issuer,
          expectedAudience: audience,
          expectedRecipient: recipient,
        },
      ),
    ).toThrow(SamlValidationError);
  });
});
