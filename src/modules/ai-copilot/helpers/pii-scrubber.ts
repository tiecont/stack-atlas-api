export interface ScrubResult {
  text: string;
  redactionCount: number;
}

const SCRUB_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    '[REDACTED_PRIVATE_KEY]',
  ],
  [/\b(?:Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, '[REDACTED_AUTH_HEADER]'],
  [/\bX-Api-Key\s*:\s*[^\s,'"]+/gi, 'X-Api-Key: [REDACTED_API_KEY]'],
  [
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    '[REDACTED_JWT]',
  ],
  [
    /\b(?:sa_live|sa_scim|sk_live|sk_test|sk-proj|sk-ant|github_pat|ghp|gho|xoxb|AIza)[A-Za-z0-9_-]{8,}\b/g,
    '[REDACTED_SECRET_KEY]',
  ],
  [/\bsk-[A-Za-z0-9]{20,}\b/g, '[REDACTED_SECRET_KEY]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]'],
  [
    /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s'"]+/gi,
    '[REDACTED_DB_URL]',
  ],
  [
    /\b(password|passwd|secret|api_key|apikey|access_token)\s*[:=]\s*['"]?[^\s'",;]{4,}['"]?/gi,
    '$1=[REDACTED]',
  ],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]'],
  [/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED_SSN]'],
];

const CANDIDATE_PAN_PATTERN = /\b(?:\d[ -]*?){13,19}\b/g;

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/** Scrubs PII, credentials, connection strings, API keys, and payment card numbers before AI analysis or audit persistence. */
export function scrubPiiAndSecrets(input: string): ScrubResult {
  let text = input;
  let redactionCount = 0;

  for (const [pattern, replacement] of SCRUB_PATTERNS) {
    text = text.replace(pattern, (...args: unknown[]) => {
      redactionCount += 1;
      if (replacement.includes('$1') && typeof args[1] === 'string') {
        return replacement.replace('$1', args[1]);
      }
      return replacement;
    });
  }

  text = text.replace(CANDIDATE_PAN_PATTERN, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      redactionCount += 1;
      return '[REDACTED_PAN]';
    }
    return match;
  });

  return { text, redactionCount };
}
