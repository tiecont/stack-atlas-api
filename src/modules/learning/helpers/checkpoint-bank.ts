import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { derivePurposeKey } from '../../../common/crypto/envelope-encryption';
import type {
  CheckpointDefinition,
  CheckpointQuestion,
  LabChallengeResponse,
} from '../types/learning.types';

export interface KnownLabDefinition {
  labId: string;
  domain: string;
  title: string;
  requiredChecks: readonly string[];
  /** Deterministic 16-hex digest emitted by `web/labs/<lab>/scripts/verify.sh` as `ATLAS_LAB_VERIFIED:<labId>:<digest>`. */
  offlineDigest: string;
  verifyScriptRelPath: string;
}

export const KNOWN_LAB_DEFINITIONS: Readonly<
  Record<string, KnownLabDefinition>
> = Object.freeze({
  'kubernetes-cluster': {
    labId: 'kubernetes-cluster',
    domain: 'kubernetes',
    title: 'Kubernetes Cluster Setup & Workload Operations',
    requiredChecks: ['cluster-ready', 'workload-healthy'],
    offlineDigest: '2322196e554dc68b',
    verifyScriptRelPath: 'labs/kubernetes/00-cluster/scripts/verify.sh',
  },
  'kubernetes-foundations': {
    labId: 'kubernetes-foundations',
    domain: 'kubernetes',
    title: 'Kubernetes Foundations & Desired State',
    requiredChecks: ['deployment-reconciled', 'service-reachable'],
    offlineDigest: 'e2bd81141b524208',
    verifyScriptRelPath: 'labs/kubernetes/01-foundations/scripts/verify.sh',
  },
  'k8s-crashloop-oom-probes': {
    labId: 'k8s-crashloop-oom-probes',
    domain: 'kubernetes',
    title: 'Diagnose CrashLoopBackOff, OOMKilled & Probes',
    requiredChecks: ['oom-resolved', 'probes-passing'],
    offlineDigest: 'f5c619862dfb3780',
    verifyScriptRelPath: 'labs/k8s-crashloop-oom-probes/scripts/verify.sh',
  },
  'k8s-networkpolicy-dns': {
    labId: 'k8s-networkpolicy-dns',
    domain: 'kubernetes',
    title: 'Zero-Trust NetworkPolicy & CoreDNS Troubleshooting',
    requiredChecks: ['dns-allowed', 'egress-restricted'],
    offlineDigest: '358bf615a97cab03',
    verifyScriptRelPath: 'labs/k8s-networkpolicy-dns/scripts/verify.sh',
  },
  'postgres-deadlock-explain': {
    labId: 'postgres-deadlock-explain',
    domain: 'postgresql',
    title: 'PostgreSQL Deadlock & EXPLAIN ANALYZE Tuning',
    requiredChecks: ['lock-order-fixed', 'index-scan-verified'],
    offlineDigest: '0842e0dec529a0f1',
    verifyScriptRelPath: 'labs/postgres-deadlock-explain/scripts/verify.sh',
  },
  'redis-stampede-eviction': {
    labId: 'redis-stampede-eviction',
    domain: 'redis',
    title: 'Redis Cache Stampede & Eviction Recovery',
    requiredChecks: ['singleflight-verified', 'eviction-bounded'],
    offlineDigest: '699e3b97f8c78121',
    verifyScriptRelPath: 'labs/redis-stampede-eviction/scripts/verify.sh',
  },
  'kafka-lag-rebalance': {
    labId: 'kafka-lag-rebalance',
    domain: 'kafka',
    title: 'Kafka Consumer Lag & Rebalance Storm Remediation',
    requiredChecks: ['lag-drained', 'cooperative-rebalance'],
    offlineDigest: 'ad8f1cc0a07ab304',
    verifyScriptRelPath: 'labs/kafka-lag-rebalance/scripts/verify.sh',
  },
  'go-pprof-goroutine-leak': {
    labId: 'go-pprof-goroutine-leak',
    domain: 'golang',
    title: 'Go pprof Heap & Goroutine Leak Investigation',
    requiredChecks: ['goroutines-bounded', 'pprof-verified'],
    offlineDigest: '07768726af285af1',
    verifyScriptRelPath: 'labs/go-pprof-goroutine-leak/scripts/verify.sh',
  },
  'linux-cgroups-tcpdump': {
    labId: 'linux-cgroups-tcpdump',
    domain: 'linux',
    title: 'Linux Cgroups v2 & tcpdump Packet Diagnosis',
    requiredChecks: ['cgroup-limits-verified', 'packet-drop-resolved'],
    offlineDigest: '18f0bac9aaf1e4f3',
    verifyScriptRelPath: 'labs/linux-cgroups-tcpdump/scripts/verify.sh',
  },
  'otel-slo-burnrate': {
    labId: 'otel-slo-burnrate',
    domain: 'observability',
    title: 'OpenTelemetry Traces & Multi-Window SLO Burn Rate',
    requiredChecks: ['traces-correlated', 'burnrate-alert-verified'],
    offlineDigest: '4e015c380c4842e1',
    verifyScriptRelPath: 'labs/otel-slo-burnrate/scripts/verify.sh',
  },
});

const LAB_CHALLENGE_TTL_MS = 15 * 60 * 1_000;

export function signLabVerificationProof(
  accountId: string,
  labId: string,
  passedChecks: readonly string[],
): string {
  const normalizedChecks = [...new Set(passedChecks.map((c) => c.trim()))]
    .filter(Boolean)
    .sort()
    .join(',');
  return createHmac('sha256', derivePurposeKey('lab-verification-v1'))
    .update(`${accountId}:${labId}:${normalizedChecks}`)
    .digest('hex');
}

export function verifyLabVerificationProof(
  accountId: string,
  labId: string,
  passedChecks: readonly string[],
  candidateSignature: string,
): boolean {
  const trimmed = candidateSignature.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(trimmed)) return false;
  const expected = signLabVerificationProof(accountId, labId, passedChecks);
  const a = Buffer.from(trimmed, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Issues a signed 15-minute lab challenge nonce bound to `(accountId, labId)` so
 * `ATLAS_LAB_NONCE=<nonce> bash <verify.sh>` emits an account-bound proof line
 * `ATLAS_LAB_CHALLENGE:<labId>:<sha256(labId + ":" + nonce)>`.
 */
export function issueLabChallengeToken(
  accountId: string,
  labId: string,
  nowMs = Date.now(),
): LabChallengeResponse | null {
  const normalizedLabId = labId.trim().toLowerCase();
  const lab = KNOWN_LAB_DEFINITIONS[normalizedLabId];
  if (!lab) return null;

  const nonce = randomBytes(16).toString('hex');
  const expMs = nowMs + LAB_CHALLENGE_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ a: accountId, l: normalizedLabId, n: nonce, e: expMs }),
    'utf8',
  ).toString('base64url');
  const sig = createHmac('sha256', derivePurposeKey('lab-verification-v1'))
    .update(`lab-challenge:${payload}`)
    .digest('base64url');

  return {
    labId: normalizedLabId,
    domain: lab.domain,
    title: lab.title,
    nonce,
    expiresAt: new Date(expMs).toISOString(),
    challengeToken: `${payload}.${sig}`,
    commandHint: `ATLAS_LAB_NONCE=${nonce} bash ${lab.verifyScriptRelPath}`,
  };
}

/**
 * Verifies a learner-submitted `ATLAS_LAB_CHALLENGE:<labId>:<64-hex>` proof line
 * against a server-issued signed `challengeToken` bound to `accountId` & `labId`.
 */
export function verifyLabChallengeProof(
  accountId: string,
  labId: string,
  challengeToken: string,
  proofLine: string,
  nowMs = Date.now(),
): boolean {
  const normalizedLabId = labId.trim().toLowerCase();
  const parts = challengeToken.trim().split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts as [string, string];
  const expectedSig = createHmac(
    'sha256',
    derivePurposeKey('lab-verification-v1'),
  )
    .update(`lab-challenge:${payloadB64}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  let parsed: { a?: string; l?: string; n?: string; e?: number };
  try {
    parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as { a?: string; l?: string; n?: string; e?: number };
  } catch {
    return false;
  }

  if (
    parsed.a !== accountId ||
    parsed.l !== normalizedLabId ||
    typeof parsed.n !== 'string' ||
    typeof parsed.e !== 'number' ||
    parsed.e < nowMs
  ) {
    return false;
  }

  const expectedDigest = createHash('sha256')
    .update(`${normalizedLabId}:${parsed.n}`, 'utf8')
    .digest('hex');

  const match = /ATLAS_LAB_CHALLENGE:([a-z0-9-]+):([a-f0-9]{64})/i.exec(
    proofLine.trim(),
  );
  if (!match || match[1]!.toLowerCase() !== normalizedLabId) {
    return false;
  }
  const actualBuf = Buffer.from(match[2]!.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedDigest, 'hex');
  return (
    actualBuf.length === expectedBuf.length &&
    timingSafeEqual(actualBuf, expectedBuf)
  );
}

/**
 * Verifies a deterministic offline `ATLAS_LAB_VERIFIED:<labId>:<16-hex>` proof line
 * emitted by `web/labs/<lab>/scripts/verify.sh` across all 10 platform labs.
 */
export function verifyOfflineLabProofLine(
  labId: string,
  proofLine: string,
): boolean {
  const normalizedLabId = labId.trim().toLowerCase();
  const lab = KNOWN_LAB_DEFINITIONS[normalizedLabId];
  if (!lab) return false;

  const match = /ATLAS_LAB_VERIFIED:([a-z0-9-]+):([a-f0-9]{16})/i.exec(
    proofLine.trim(),
  );
  if (!match || match[1]!.toLowerCase() !== normalizedLabId) {
    return false;
  }
  const actualBuf = Buffer.from(match[2]!.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(lab.offlineDigest.toLowerCase(), 'hex');
  return (
    actualBuf.length === expectedBuf.length &&
    timingSafeEqual(actualBuf, expectedBuf)
  );
}

const diskCheckpointCache = new Map<string, CheckpointDefinition | null>();

function resolveContentArticlesRoot(): string | null {
  const candidates = [
    process.env['CONTENT_GIT_ROOT']
      ? path.join(process.env['CONTENT_GIT_ROOT'], 'content', 'articles')
      : null,
    process.env['CONTENT_GIT_ROOT']
      ? path.join(process.env['CONTENT_GIT_ROOT'], 'articles')
      : null,
    path.resolve(process.cwd(), '../web/content/articles'),
    path.resolve(process.cwd(), 'web/content/articles'),
    path.resolve(__dirname, '../../../../../web/content/articles'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

/**
 * Parses an authored bilingual `checkpoint.yaml` document (schema_version: 1) into a
 * normalized `CheckpointDefinition`. Shared by both live disk fallback and Git import (`P1-6`).
 */
export function parseAuthoredCheckpointYaml(
  yamlText: string,
  fallbackSlug?: string,
): CheckpointDefinition | null {
  try {
    const raw = parseYaml(yamlText) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rawSlug =
      typeof raw['article_slug'] === 'string'
        ? raw['article_slug'].trim().replace(/^\/+|\/+$/g, '')
        : fallbackSlug?.trim().replace(/^\/+|\/+$/g, '');
    const title =
      typeof raw['title'] === 'string' && raw['title'].trim().length > 0
        ? raw['title'].trim()
        : null;
    const passingScore =
      typeof raw['passing_score'] === 'number' &&
      Number.isInteger(raw['passing_score']) &&
      raw['passing_score'] >= 1 &&
      raw['passing_score'] <= 100
        ? raw['passing_score']
        : 70;
    const rawQuestions = raw['questions'];
    if (
      !rawSlug ||
      !title ||
      !Array.isArray(rawQuestions) ||
      rawQuestions.length === 0
    ) {
      return null;
    }

    const questions: CheckpointQuestion[] = [];
    for (const entry of rawQuestions) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return null;
      }
      const q = entry as Record<string, unknown>;
      const id = typeof q['id'] === 'string' ? q['id'].trim() : '';
      const prompt = typeof q['prompt'] === 'string' ? q['prompt'].trim() : '';
      const options = Array.isArray(q['options'])
        ? q['options'].filter((o): o is string => typeof o === 'string')
        : [];
      const correctIndex =
        typeof q['correct_index'] === 'number'
          ? q['correct_index']
          : typeof q['correctIndex'] === 'number'
            ? q['correctIndex']
            : -1;
      const explanation =
        typeof q['explanation'] === 'string' ? q['explanation'].trim() : '';
      if (
        !id ||
        !prompt ||
        options.length < 2 ||
        !Number.isInteger(correctIndex) ||
        correctIndex < 0 ||
        correctIndex >= options.length
      ) {
        return null;
      }

      const sectionAnchor =
        typeof q['section_anchor'] === 'string' && q['section_anchor'].trim()
          ? q['section_anchor'].trim()
          : typeof q['sectionAnchor'] === 'string' && q['sectionAnchor'].trim()
            ? q['sectionAnchor'].trim()
            : undefined;
      const promptVi =
        typeof q['prompt_vi'] === 'string' && q['prompt_vi'].trim()
          ? q['prompt_vi'].trim()
          : typeof q['promptVi'] === 'string' && q['promptVi'].trim()
            ? q['promptVi'].trim()
            : undefined;
      const rawOptionsVi = q['options_vi'] ?? q['optionsVi'];
      const optionsVi =
        Array.isArray(rawOptionsVi) &&
        rawOptionsVi.length === options.length &&
        rawOptionsVi.every((o): o is string => typeof o === 'string')
          ? rawOptionsVi
          : undefined;
      const explanationVi =
        typeof q['explanation_vi'] === 'string' && q['explanation_vi'].trim()
          ? q['explanation_vi'].trim()
          : typeof q['explanationVi'] === 'string' && q['explanationVi'].trim()
            ? q['explanationVi'].trim()
            : undefined;

      questions.push({
        id,
        ...(sectionAnchor ? { sectionAnchor } : {}),
        prompt,
        ...(promptVi ? { promptVi } : {}),
        options,
        ...(optionsVi ? { optionsVi } : {}),
        correctIndex,
        explanation,
        ...(explanationVi ? { explanationVi } : {}),
      });
    }

    return {
      articleSlug: rawSlug,
      title,
      passingScore,
      questions,
    };
  } catch {
    return null;
  }
}

/**
 * Loads an authored bilingual `checkpoint.yaml` sidecar from `CONTENT_GIT_ROOT` /
 * `web/content/articles/<domain>/<slug>/checkpoint.yaml` (strictly validated against path traversal).
 */
export function loadAuthoredCheckpointFromDisk(
  rawSlug: string,
): CheckpointDefinition | null {
  const normalized = rawSlug.trim().replace(/^\/+|\/+$/g, '');
  if (diskCheckpointCache.has(normalized)) {
    return diskCheckpointCache.get(normalized) ?? null;
  }

  const segments = normalized.split('/');
  if (
    segments.length !== 3 ||
    segments[0] !== 'articles' ||
    !/^[a-z0-9-]+$/.test(segments[1]!) ||
    !/^[a-z0-9-]+$/.test(segments[2]!)
  ) {
    return null;
  }

  const articlesRoot = resolveContentArticlesRoot();
  if (!articlesRoot) return null;

  const yamlPath = path.join(
    articlesRoot,
    segments[1]!,
    segments[2]!,
    'checkpoint.yaml',
  );
  if (!existsSync(yamlPath)) {
    diskCheckpointCache.set(normalized, null);
    return null;
  }

  try {
    const parsed = parseAuthoredCheckpointYaml(
      readFileSync(yamlPath, 'utf8'),
      normalized,
    );
    diskCheckpointCache.set(normalized, parsed);
    return parsed;
  } catch {
    diskCheckpointCache.set(normalized, null);
    return null;
  }
}

const BUILTIN_CHECKPOINTS: Record<string, CheckpointDefinition> = {
  'articles/distributed-systems/transactional-outbox': {
    articleSlug: 'articles/distributed-systems/transactional-outbox',
    title: 'Transactional Outbox Checkpoint',
    passingScore: 70,
    questions: [
      {
        id: 'q1',
        prompt:
          'Why should an outbox relay commit its lease BEFORE publishing to Kafka?',
        options: [
          'To avoid holding PostgreSQL row locks and connections across network I/O',
          'Because Kafka rejects messages produced inside a transaction',
          'To disable consumer idempotency',
        ],
        correctIndex: 0,
        explanation:
          'Holding DB transactions across broker network I/O exhausts the connection pool under broker latency.',
      },
      {
        id: 'q2',
        prompt:
          'What guarantee does the transactional outbox pattern provide with an idempotent consumer?',
        options: [
          'At-most-once delivery',
          'At-least-once delivery with deduplicated effect',
          'Zero-latency synchronous RPC',
        ],
        correctIndex: 1,
        explanation:
          'Outbox guarantees at-least-once publication; event-ID deduplication at the consumer yields effectively-once state updates.',
      },
    ],
  },
  'articles/golang/timeout': {
    articleSlug: 'articles/golang/timeout',
    title: 'Go Timeout & Concurrency Checkpoint',
    passingScore: 70,
    questions: [
      {
        id: 'q1',
        prompt:
          'Why should a timeout wrapper use a buffered channel of size 1 for the worker goroutine result?',
        options: [
          'To prevent the worker goroutine from leaking if the caller exits on ctx.Done()',
          'To allow two workers to write simultaneously',
          'To bypass the Go race detector',
        ],
        correctIndex: 0,
        explanation:
          'A buffered channel of size 1 lets the sender complete and exit even after the receiver has timed out.',
      },
      {
        id: 'q2',
        prompt: 'What happens when ranging over a nil slice in Go?',
        options: [
          'It panics with nil pointer dereference',
          'It safely executes zero iterations',
          'It allocates a 1-element slice',
        ],
        correctIndex: 1,
        explanation:
          'Go safely executes zero iterations for both nil and empty slices.',
      },
    ],
  },
};

export function resolveFallbackCheckpoint(
  rawSlug: string,
): CheckpointDefinition {
  const normalized = rawSlug.trim().replace(/^\/+|\/+$/g, '');
  const authored = loadAuthoredCheckpointFromDisk(normalized);
  if (authored) return authored;

  const exact = BUILTIN_CHECKPOINTS[normalized];
  if (exact) return exact;

  const segments = normalized.split('/').filter(Boolean);
  const domain = segments.length >= 2 ? segments[1]! : 'systems';
  const topic = segments.at(-1)?.replaceAll('-', ' ') ?? 'engineering topic';

  return {
    articleSlug: normalized,
    title: `Comprehension Checkpoint: ${topic}`,
    passingScore: 70,
    questions: [
      {
        id: 'q1',
        prompt: `When operating ${topic} (${domain}) in production, which failure-handling strategy is safest?`,
        options: [
          'Bound timeouts, enforce idempotency, and surface explicit error states',
          'Ignore transient errors and retry infinitely without backoff',
          'Trust unvalidated client payloads directly in storage',
        ],
        correctIndex: 0,
        explanation:
          'Bounded timeouts, idempotency, and explicit failure observability prevent cascading outages.',
      },
      {
        id: 'q2',
        prompt: `How should mastery of ${topic} be verified over time under LEARN-001?`,
        options: [
          'Only by counting page views once',
          'By combining comprehension checks, hands-on practice, and spaced retrieval reviews',
          'By skipping automated test validation',
        ],
        correctIndex: 1,
        explanation:
          'LEARN-001 requires layered evidence culminating in applied practice and spaced recall.',
      },
    ],
  };
}
