const REDACTED_VALUE = '[REDACTED]';
const MAX_REDACTION_DEPTH = 8;

const SENSITIVE_NORMALIZED_KEYS = new Set([
  'password',
  'passwordhash',
  'currentpassword',
  'newpassword',
  'cookie',
  'setcookie',
  'authorization',
  'proxyauthorization',
  'token',
  'sessiontoken',
  'tokenhash',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'csrftoken',
  'xcsrftoken',
  'sourcefiles',
  'testfiles',
  'secret',
  'clientsecret',
  'apikey',
  'privatekey',
]);

const SENSITIVE_KEY_SUFFIXES = [
  'password',
  'passwordhash',
  'secret',
  'token',
  'tokenhash',
  'cookie',
  'authorization',
  'apikey',
  'privatekey',
  'sourcefiles',
  'testfiles',
] as const;

export function isSensitiveFieldName(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!normalized) return false;
  if (SENSITIVE_NORMALIZED_KEYS.has(normalized)) {
    return true;
  }
  return SENSITIVE_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

let configuredSessionCookieNames = new Set<string>(['stack_atlas_session']);

export function configureSessionCookieName(cookieName: string): void {
  const trimmed = cookieName.trim();
  if (trimmed.length > 0) {
    configuredSessionCookieNames = new Set(['stack_atlas_session', trimmed]);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactString(value: string): string {
  const cookieNamesPattern = [...configuredSessionCookieNames]
    .map(escapeRegExp)
    .join('|');
  const cookieRegex = new RegExp(
    `(${cookieNamesPattern}|session_token|cookie|authorization)=([^;\\s]+)`,
    'gi',
  );
  return value
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, '$1 [REDACTED]')
    .replace(/\bsa_live_[A-Za-z0-9_-]{8,}/gi, 'sa_live_[REDACTED]')
    .replace(
      /([?&](?:token|password|secret|authorization|cookie|api_key|apikey)=)[^&\s#]+/gi,
      '$1[REDACTED]',
    )
    .replace(cookieRegex, '$1=[REDACTED]')
    .replace(/(postgres(?:ql)?:\/\/)([^:@\s]+):([^@\s]+)@/gi, '$1[REDACTED]@');
}

export function sanitizeLogPath(rawUrlOrPath: string): string {
  const queryIndex = rawUrlOrPath.indexOf('?');
  const hashIndex = rawUrlOrPath.indexOf('#');
  const cutIndex =
    queryIndex === -1
      ? hashIndex
      : hashIndex === -1
        ? queryIndex
        : Math.min(queryIndex, hashIndex);
  const pathOnly =
    cutIndex === -1 ? rawUrlOrPath : rawUrlOrPath.slice(0, cutIndex);
  return pathOnly || '/';
}

export function redactSensitiveData(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return redactString(value);
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Buffer.isBuffer(value)) {
    return '[Buffer]';
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }
  if (typeof value !== 'object') {
    return String(value);
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  if (depth >= MAX_REDACTION_DEPTH) {
    return '[Truncated]';
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactSensitiveData(item, depth + 1, seen));
    }

    const sanitized: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (isSensitiveFieldName(key)) {
        sanitized[key] = REDACTED_VALUE;
      } else {
        sanitized[key] = redactSensitiveData(entryValue, depth + 1, seen);
      }
    }
    return sanitized;
  } finally {
    seen.delete(value);
  }
}
