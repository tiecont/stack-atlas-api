import { SERVER_EXERCISE_CATALOG } from '../../execution/exercises/data/exercises.catalog';
import { KNOWN_LAB_DEFINITIONS } from '../../learning/helpers/checkpoint-bank';
import type {
  CertificateEligibilityItem,
  CertificateRubricRequirement,
  CredentialType,
  ServerVerifiedEvidenceRow,
  ServerVerifiedEvidenceSummary,
} from '../types/credentials.types';

export const AUTHORITATIVE_SUBJECT_TITLES: Readonly<Record<string, string>> =
  Object.freeze({
    // 19 Core Domains
    golang: 'Go Systems Engineering',
    postgresql: 'PostgreSQL Internals & Operations',
    redis: 'Redis & Caching Architecture',
    kafka: 'Apache Kafka & Event Streaming',
    messaging: 'Distributed Messaging Systems',
    architecture: 'Software & Distributed Architecture',
    'distributed-systems': 'Distributed Systems Engineering',
    kubernetes: 'Kubernetes & Container Orchestration',
    networking: 'Production Networking & Protocols',
    security: 'Application & Infrastructure Security',
    observability: 'Production Observability & SRE',
    reliability: 'Site Reliability & Resilience Engineering',
    performance: 'Systems Performance & Profiling',
    'system-design': 'System Design & Scalability',
    elasticsearch: 'Elasticsearch & Search Internals',
    grpc: 'gRPC & High-Throughput RPC Systems',
    linux: 'Linux Systems & Kernel Internals',
    devops: 'DevOps & Platform Engineering',
    nestjs: 'NestJS & TypeScript API Architecture',

    // 8 Flagship Career Paths
    'golang-backend': 'Go Backend Systems Engineer Path',
    'kubernetes-engineer': 'Kubernetes & Cloud-Native SRE Path',
    'distributed-systems-architect':
      'Distributed Systems & Consensus Architect Path',
    'database-caching-internals': 'Database, Caching & Search Internals Path',
    'event-driven-grpc-microservices': 'Event-Driven & gRPC Microservices Path',
    'linux-devops-platform': 'Linux & DevOps Platform Foundations Path',
    'security-observability-engineer':
      'Production Security & Observability Path',
    'nestjs-typescript-architecture':
      'TypeScript, NestJS & API Architecture Path',

    // 7 Practice Tracks + Legacy Aliases
    go: 'Go Practice Track',
    'go-fundamentals': 'Go Fundamentals Practice Track',
    'go-concurrency': 'Go Concurrency Practice Track',
    'go-systems': 'Go Production Systems Practice Track',
    python: 'Python Backend Engineering',
    'python-backend': 'Python Backend Practice Track',
    javascript: 'JavaScript & Node.js Engineering',
    'javascript-node': 'JavaScript & Node.js Practice Track',
    typescript: 'TypeScript Systems Engineering',
    sql: 'SQL & Data Engineering Practice Track',
    'sql-data': 'SQL & Data Engineering Practice Track',
    'distributed-patterns': 'Distributed Patterns Practice Track',
    databases: 'Databases & SQL Engineering',
    'backend-engineer': 'Backend Systems Engineer Path',
    docker: 'Containers & Docker Engineering',
    testing: 'Testing & Verification Engineering',
    'ai-engineering': 'AI Systems & Governance Engineering',
  });

export interface PathCurriculumDefinition {
  pathId: string;
  domains: readonly string[];
  labs: readonly string[];
}

export const PATH_CURRICULUM_DEFINITIONS: Readonly<
  Record<string, PathCurriculumDefinition>
> = Object.freeze({
  'golang-backend': {
    pathId: 'golang-backend',
    domains: ['golang', 'networking', 'performance'],
    labs: ['go-pprof-goroutine-leak', 'postgres-deadlock-explain'],
  },
  'kubernetes-engineer': {
    pathId: 'kubernetes-engineer',
    domains: [
      'kubernetes',
      'observability',
      'reliability',
      'devops',
      'security',
      'architecture',
    ],
    labs: [
      'kubernetes-cluster',
      'kubernetes-foundations',
      'k8s-crashloop-oom-probes',
      'k8s-networkpolicy-dns',
      'otel-slo-burnrate',
    ],
  },
  'distributed-systems-architect': {
    pathId: 'distributed-systems-architect',
    domains: [
      'distributed-systems',
      'architecture',
      'system-design',
      'reliability',
    ],
    labs: ['kafka-lag-rebalance', 'redis-stampede-eviction'],
  },
  'database-caching-internals': {
    pathId: 'database-caching-internals',
    domains: ['postgresql', 'databases', 'redis', 'elasticsearch'],
    labs: ['postgres-deadlock-explain', 'redis-stampede-eviction'],
  },
  'event-driven-grpc-microservices': {
    pathId: 'event-driven-grpc-microservices',
    domains: ['kafka', 'messaging', 'grpc', 'architecture'],
    labs: ['kafka-lag-rebalance'],
  },
  'linux-devops-platform': {
    pathId: 'linux-devops-platform',
    domains: ['linux', 'devops', 'networking', 'kubernetes'],
    labs: [
      'linux-cgroups-tcpdump',
      'kubernetes-cluster',
      'kubernetes-foundations',
    ],
  },
  'security-observability-engineer': {
    pathId: 'security-observability-engineer',
    domains: ['security', 'observability', 'reliability', 'networking'],
    labs: ['otel-slo-burnrate', 'k8s-networkpolicy-dns'],
  },
  'nestjs-typescript-architecture': {
    pathId: 'nestjs-typescript-architecture',
    domains: [
      'nestjs',
      'javascript',
      'typescript',
      'architecture',
      'postgresql',
      'redis',
      'security',
    ],
    labs: ['postgres-deadlock-explain'],
  },
});

export const PRACTICE_TRACK_SLUGS: Readonly<
  Record<
    string,
    (ex: { exerciseId: string; runtime: string; track: string }) => boolean
  >
> = {
  go: (ex) => ex.runtime === 'go',
  golang: (ex) => ex.runtime === 'go',
  'go-fundamentals': (ex) =>
    ex.runtime === 'go' && ex.track.toLowerCase().includes('fundamental'),
  'go-concurrency': (ex) =>
    ex.runtime === 'go' && ex.track.toLowerCase().includes('concurren'),
  'go-systems': (ex) =>
    ex.runtime === 'go' &&
    (ex.track.toLowerCase().includes('system') ||
      ex.track.toLowerCase().includes('http') ||
      ex.track.toLowerCase().includes('distributed') ||
      ex.track.toLowerCase().includes('production')),
  python: (ex) => ex.runtime === 'python',
  'python-backend': (ex) => ex.runtime === 'python',
  javascript: (ex) => ex.runtime === 'javascript',
  'javascript-node': (ex) => ex.runtime === 'javascript',
  sql: (ex) => ex.runtime === 'sql',
  'sql-data': (ex) => ex.runtime === 'sql',
  'distributed-patterns': (ex) =>
    ex.track.toLowerCase().includes('distributed') ||
    ex.exerciseId.includes('circuit') ||
    ex.exerciseId.includes('retry') ||
    ex.exerciseId.includes('rate') ||
    ex.exerciseId.includes('outbox') ||
    ex.exerciseId.includes('worker') ||
    ex.exerciseId.includes('consistent') ||
    ex.exerciseId.includes('singleflight') ||
    ex.exerciseId.includes('idempotency') ||
    ex.exerciseId.includes('token-bucket'),
};

export interface CatalogRubricContext {
  domainArticleCounts: ReadonlyMap<string, number>;
  pathArticleSlugs: ReadonlyMap<string, ReadonlySet<string>>;
  pathModules: ReadonlyMap<
    string,
    ReadonlyArray<{ id: string; articleSlugs: ReadonlySet<string> }>
  >;
}

export interface RubricEvaluationResult {
  credentialType: CredentialType;
  subjectSlug: string;
  subjectTitle: string;
  eligible: boolean;
  progressPercent: number;
  requirements: CertificateRubricRequirement[];
  summary: ServerVerifiedEvidenceSummary;
  missingSummary: string;
}

export function resolveAuthoritativeSubjectTitle(slug: string): string {
  const normalized = slug.trim().toLowerCase();
  return (
    AUTHORITATIVE_SUBJECT_TITLES[normalized] ?? formatSubjectTitle(normalized)
  );
}

/**
 * Explicit exercise-to-domain mapping (Blueprint 4.4: sql-* -> postgresql, js-* -> nestjs, etc.)
 * replacing brittle SQL LIKE pattern matching.
 */
export function resolveExerciseDomains(exerciseId: string): string[] {
  const id = exerciseId.trim().toLowerCase();
  const domains = new Set<string>();
  if (id.startsWith('go-') || id.startsWith('golang-')) {
    domains.add('golang');
    domains.add('go');
    if (id.includes('http') || id.includes('net') || id.includes('tcp')) {
      domains.add('networking');
    }
    if (
      id.includes('tcp') ||
      id.includes('context') ||
      id.includes('retry') ||
      id.includes('http-middleware')
    ) {
      domains.add('grpc');
    }
    if (
      id.includes('rate') ||
      id.includes('circuit') ||
      id.includes('retry') ||
      id.includes('timeout') ||
      id.includes('probe')
    ) {
      domains.add('reliability');
      domains.add('kubernetes');
    }
    if (
      id.includes('worker') ||
      id.includes('outbox') ||
      id.includes('cache') ||
      id.includes('lru') ||
      id.includes('consistent') ||
      id.includes('singleflight')
    ) {
      domains.add('distributed-systems');
      domains.add('architecture');
      domains.add('system-design');
    }
    if (
      id.includes('cache') ||
      id.includes('lru') ||
      id.includes('singleflight') ||
      id.includes('consistent')
    ) {
      domains.add('redis');
    }
    if (id.includes('worker') || id.includes('ring-buffer')) {
      domains.add('kafka');
      domains.add('messaging');
    }
    if (
      id.includes('singleflight') ||
      id.includes('ring-buffer') ||
      id.includes('tcp')
    ) {
      domains.add('performance');
    }
    if (id.includes('jwt') || id.includes('audit') || id.includes('redactor')) {
      domains.add('security');
    }
    if (id.includes('audit') || id.includes('health')) {
      domains.add('observability');
    }
    if (id.includes('json-schema')) {
      domains.add('elasticsearch');
    }
    if (id.includes('config-env') || id.includes('tcp')) {
      domains.add('linux');
      domains.add('devops');
    }
    if (id.includes('k8s') || id.includes('kube') || id.includes('probe')) {
      domains.add('kubernetes');
      domains.add('devops');
    }
  } else if (id.startsWith('sql-')) {
    domains.add('postgresql');
    domains.add('databases');
    domains.add('sql');
    if (id.includes('jsonb')) {
      domains.add('elasticsearch');
    }
  } else if (
    id.startsWith('js-') ||
    id.startsWith('ts-') ||
    id.startsWith('nestjs-')
  ) {
    domains.add('javascript');
    domains.add('nestjs');
    domains.add('typescript');
    if (id.includes('lru') || id.includes('cache')) {
      domains.add('redis');
      domains.add('performance');
      domains.add('system-design');
    }
    if (id.includes('async-pool') || id.includes('stream')) {
      domains.add('performance');
    }
    if (id.includes('event-emitter') || id.includes('stream')) {
      domains.add('kafka');
      domains.add('messaging');
    }
    if (
      id.includes('idempotency') ||
      id.includes('circuit') ||
      id.includes('retry')
    ) {
      domains.add('distributed-systems');
      domains.add('architecture');
      domains.add('reliability');
    }
    if (id.includes('token-bucket')) {
      domains.add('reliability');
      domains.add('networking');
      domains.add('system-design');
    }
    if (id.includes('rbac') || id.includes('deep-merge')) {
      domains.add('security');
      domains.add('architecture');
    }
  } else if (id.startsWith('py-') || id.startsWith('python-')) {
    domains.add('python');
    domains.add('devops');
    domains.add('observability');
    if (id.includes('cgroups')) {
      domains.add('linux');
      domains.add('performance');
    }
    if (
      id.includes('burn-rate') ||
      id.includes('circuit') ||
      id.includes('token-bucket') ||
      id.includes('rate')
    ) {
      domains.add('reliability');
    }
    if (id.includes('token-bucket') || id.includes('rate')) {
      domains.add('networking');
    }
    if (id.includes('consistent') || id.includes('circuit')) {
      domains.add('distributed-systems');
      domains.add('system-design');
    }
    if (id.includes('consistent') || id.includes('log-aggregator')) {
      domains.add('elasticsearch');
    }
    if (id.includes('k8s') || id.includes('pod-binpack')) {
      domains.add('kubernetes');
      domains.add('system-design');
    }
  } else if (id.startsWith('k8s-') || id.startsWith('kube-')) {
    domains.add('kubernetes');
    domains.add('devops');
  } else if (id.startsWith('linux-')) {
    domains.add('linux');
    domains.add('devops');
  } else if (id.startsWith('redis-')) {
    domains.add('redis');
  } else if (id.startsWith('kafka-')) {
    domains.add('kafka');
    domains.add('messaging');
  } else {
    const prefix = id.split('-')[0];
    if (prefix) domains.add(prefix);
  }
  return [...domains];
}

export function resolveTopicDomains(
  topicKey: string,
  metadata?: Record<string, unknown>,
): string[] {
  const cleaned = topicKey
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '');
  const domains = new Set<string>();
  const metaDomain =
    typeof metadata?.['domain'] === 'string'
      ? metadata['domain'].trim().toLowerCase()
      : null;
  if (metaDomain) {
    domains.add(metaDomain);
    if (metaDomain === 'databases') domains.add('postgresql');
    if (metaDomain === 'postgresql') domains.add('databases');
  }

  if (cleaned.startsWith('articles/')) {
    const seg = cleaned.split('/')[1];
    if (seg) {
      domains.add(seg);
      if (seg === 'postgresql') domains.add('databases');
    }
    return [...domains];
  }

  if (cleaned.startsWith('exercise:')) {
    const exerciseId = cleaned.slice('exercise:'.length);
    for (const d of resolveExerciseDomains(exerciseId)) {
      domains.add(d);
    }
    return [...domains];
  }

  if (cleaned.startsWith('lab:')) {
    const labId = cleaned.slice('lab:'.length);
    const known = KNOWN_LAB_DEFINITIONS[labId];
    if (known) domains.add(known.domain);
    const prefix = labId.split('-')[0];
    if (prefix === 'k8s') domains.add('kubernetes');
    else if (prefix === 'postgres') domains.add('postgresql');
    else if (prefix === 'go') domains.add('golang');
    else if (prefix === 'otel') domains.add('observability');
    else if (prefix) domains.add(prefix);
    return [...domains];
  }

  const head = cleaned.split(/[:/]/)[0];
  if (head) domains.add(head);
  return [...domains];
}

function matchesExerciseTrack(exerciseId: string, trackSlug: string): boolean {
  const normalizedTrack = trackSlug.trim().toLowerCase();
  const normalizedId = exerciseId.trim().toLowerCase();
  const catalogEntry = SERVER_EXERCISE_CATALOG.find(
    (e) => e.exerciseId.toLowerCase() === normalizedId,
  );
  const matcher = PRACTICE_TRACK_SLUGS[normalizedTrack];
  if (catalogEntry && matcher) {
    return matcher(catalogEntry);
  }
  // Fallback for synthetic/non-catalog exercise IDs in tests
  if (
    normalizedTrack === 'go' ||
    normalizedTrack === 'golang' ||
    normalizedTrack.startsWith('go-')
  ) {
    return normalizedId.startsWith('go-');
  }
  if (normalizedTrack === 'python' || normalizedTrack === 'python-backend') {
    return normalizedId.startsWith('py-');
  }
  if (
    normalizedTrack === 'javascript' ||
    normalizedTrack === 'javascript-node'
  ) {
    return normalizedId.startsWith('js-');
  }
  if (normalizedTrack === 'sql' || normalizedTrack === 'sql-data') {
    return normalizedId.startsWith('sql-');
  }
  return resolveExerciseDomains(normalizedId).includes(normalizedTrack);
}

export function evaluateCertificateRubric(input: {
  credentialType: CredentialType;
  subjectSlug: string;
  evidenceRows: readonly ServerVerifiedEvidenceRow[];
  catalog?: CatalogRubricContext;
}): RubricEvaluationResult {
  const normalizedSlug = input.subjectSlug.trim().toLowerCase();
  const subjectTitle = resolveAuthoritativeSubjectTitle(normalizedSlug);

  const matchedIds: string[] = [];
  const checkpointTopics = new Set<string>();
  const practicedTopics = new Set<string>();
  const appliedTopics = new Set<string>();
  const verifiedLaterTopics = new Set<string>();
  const allTopics = new Set<string>();

  const pathDef = PATH_CURRICULUM_DEFINITIONS[normalizedSlug];
  const pathSlugsFromCatalog =
    input.catalog?.pathArticleSlugs.get(normalizedSlug);
  const pathDomainSet = new Set<string>(
    pathDef ? pathDef.domains : [normalizedSlug],
  );
  const pathLabSet = new Set<string>(pathDef ? pathDef.labs : []);

  for (const row of input.evidenceRows) {
    const key = row.topicKey
      .trim()
      .toLowerCase()
      .replace(/^\/+|\/+$/g, '');
    const domains = resolveTopicDomains(key, row.metadata);
    let matches = false;

    if (input.credentialType === 'EXERCISE_TRACK') {
      if (key.startsWith('exercise:')) {
        const exId = key.slice('exercise:'.length);
        matches = matchesExerciseTrack(exId, normalizedSlug);
      } else if (domains.includes(normalizedSlug)) {
        matches = row.tier === 'PRACTICED';
      }
    } else if (input.credentialType === 'DOMAIN_COMPETENCY') {
      matches =
        key === normalizedSlug ||
        key.startsWith(`articles/${normalizedSlug}/`) ||
        key.startsWith(`${normalizedSlug}/`) ||
        domains.includes(normalizedSlug);
    } else {
      // PATH_MASTERY: match path articles (catalog OR path domains), exercises in path domains, labs in path, or explicit path:*
      if (key === normalizedSlug || key === `path:${normalizedSlug}`) {
        matches = true;
      } else if (pathSlugsFromCatalog && pathSlugsFromCatalog.has(key)) {
        matches = true;
      } else if (key.startsWith('lab:')) {
        const labId = key.slice('lab:'.length);
        matches =
          pathLabSet.has(labId) || domains.some((d) => pathDomainSet.has(d));
      } else if (key.startsWith('exercise:')) {
        matches = domains.some((d) => pathDomainSet.has(d));
      } else {
        matches = domains.some((d) => pathDomainSet.has(d));
      }
    }

    if (!matches) continue;

    matchedIds.push(row.id);
    allTopics.add(key);
    if (row.tier === 'CHECKPOINT_PASSED') checkpointTopics.add(key);
    else if (row.tier === 'PRACTICED') practicedTopics.add(key);
    else if (row.tier === 'APPLIED') appliedTopics.add(key);
    else if (row.tier === 'VERIFIED_LATER') verifiedLaterTopics.add(key);
  }

  const summary: ServerVerifiedEvidenceSummary = {
    totalVerifiedCount: matchedIds.length,
    checkpointPassedCount: checkpointTopics.size,
    practicedCount: practicedTopics.size,
    appliedCount: appliedTopics.size,
    verifiedLaterCount: verifiedLaterTopics.size,
    distinctTopicsCount: allTopics.size,
    evidenceIds: matchedIds.slice(0, 50),
  };

  const requirements: CertificateRubricRequirement[] = [];

  if (input.credentialType === 'EXERCISE_TRACK') {
    const matcher = PRACTICE_TRACK_SLUGS[normalizedSlug];
    const catalogTrackCount = matcher
      ? SERVER_EXERCISE_CATALOG.filter(matcher).length
      : 0;
    const requiredPracticed =
      catalogTrackCount > 0
        ? Math.min(
            catalogTrackCount,
            Math.max(2, Math.ceil(catalogTrackCount * 0.8)),
          )
        : 4;
    requirements.push({
      metric: 'PRACTICED',
      label: 'Distinct graded exercises passed (with hidden tests)',
      current: practicedTopics.size,
      required: requiredPracticed,
      met: practicedTopics.size >= requiredPracticed,
    });
  } else if (input.credentialType === 'DOMAIN_COMPETENCY') {
    const catalogArticles =
      input.catalog?.domainArticleCounts.get(normalizedSlug) ?? 0;
    const requiredCheckpoints =
      catalogArticles > 0 ? Math.max(5, Math.ceil(catalogArticles * 0.6)) : 5;
    const availableDomainExercises = SERVER_EXERCISE_CATALOG.filter((ex) =>
      resolveExerciseDomains(ex.exerciseId).includes(normalizedSlug),
    ).length;
    const requiredPracticed =
      availableDomainExercises > 0 ? Math.min(2, availableDomainExercises) : 2;
    requirements.push(
      {
        metric: 'CHECKPOINT_PASSED',
        label: 'Distinct domain checkpoints passed',
        current: checkpointTopics.size,
        required: requiredCheckpoints,
        met: checkpointTopics.size >= requiredCheckpoints,
      },
      {
        metric: 'PRACTICED',
        label: 'Distinct domain coding exercises passed',
        current: practicedTopics.size,
        required: requiredPracticed,
        met: practicedTopics.size >= requiredPracticed,
      },
      {
        metric: 'VERIFIED_LATER',
        label: 'Distinct active-recall FSRS reviews verified later',
        current: verifiedLaterTopics.size,
        required: 2,
        met: verifiedLaterTopics.size >= 2,
      },
    );
  } else {
    // PATH_MASTERY
    const catalogPathArticles = pathSlugsFromCatalog?.size ?? 0;
    const requiredCheckpoints =
      catalogPathArticles > 0
        ? Math.max(5, Math.ceil(catalogPathArticles * 0.7))
        : 5;
    requirements.push({
      metric: 'CHECKPOINT_PASSED',
      label: 'Distinct path article checkpoints passed',
      current: checkpointTopics.size,
      required: requiredCheckpoints,
      met: checkpointTopics.size >= requiredCheckpoints,
    });

    const modules = input.catalog?.pathModules.get(normalizedSlug);
    if (modules && modules.length > 0) {
      const completedModules = modules.filter((mod) => {
        if (mod.articleSlugs.size === 0) return false;
        let passedInMod = 0;
        for (const slug of mod.articleSlugs) {
          if (checkpointTopics.has(slug)) passedInMod += 1;
        }
        return passedInMod >= Math.ceil(mod.articleSlugs.size * 0.7);
      }).length;
      const requiredModules = Math.max(1, Math.ceil(modules.length * 0.75));
      requirements.push({
        metric: 'MODULES_COMPLETED',
        label: 'Path modules completed (>= 70% checkpoints per module)',
        current: completedModules,
        required: requiredModules,
        met: completedModules >= requiredModules,
      });
    }

    const availablePathExercises = SERVER_EXERCISE_CATALOG.filter((ex) =>
      resolveExerciseDomains(ex.exerciseId).some((d) => pathDomainSet.has(d)),
    ).length;
    const requiredPathPracticed =
      availablePathExercises > 0 ? Math.min(4, availablePathExercises) : 4;

    requirements.push(
      {
        metric: 'PRACTICED',
        label: 'Distinct path exercises passed (with hidden tests)',
        current: practicedTopics.size,
        required: requiredPathPracticed,
        met: practicedTopics.size >= requiredPathPracticed,
      },
      {
        metric: 'APPLIED',
        label: 'Server-verified hands-on lab or capstone completed',
        current: appliedTopics.size,
        required: 1,
        met: appliedTopics.size >= 1,
      },
      {
        metric: 'VERIFIED_LATER',
        label: 'Distinct active-recall FSRS reviews verified later',
        current: verifiedLaterTopics.size,
        required: 3,
        met: verifiedLaterTopics.size >= 3,
      },
    );
  }

  const eligible = requirements.every((r) => r.met);
  const progressPercent =
    requirements.length === 0
      ? 0
      : Math.round(
          (requirements.reduce(
            (sum, r) => sum + Math.min(1, r.current / Math.max(1, r.required)),
            0,
          ) /
            requirements.length) *
            100,
        );

  const missingParts = requirements
    .filter((r) => !r.met)
    .map((r) => `${r.metric}: ${r.current}/${r.required}`);
  const missingSummary =
    missingParts.length === 0
      ? 'All certificate rubric requirements satisfied.'
      : `Missing rubric requirements for ${input.credentialType} '${normalizedSlug}': ${missingParts.join(', ')}.`;

  return {
    credentialType: input.credentialType,
    subjectSlug: normalizedSlug,
    subjectTitle,
    eligible,
    progressPercent,
    requirements,
    summary,
    missingSummary,
  };
}

export function buildDefaultEligibilityTargets(): Array<{
  credentialType: CredentialType;
  subjectSlug: string;
}> {
  const paths: Array<{ credentialType: CredentialType; subjectSlug: string }> =
    Object.keys(PATH_CURRICULUM_DEFINITIONS).map((subjectSlug) => ({
      credentialType: 'PATH_MASTERY',
      subjectSlug,
    }));
  const coreDomains = [
    'golang',
    'postgresql',
    'redis',
    'kafka',
    'messaging',
    'architecture',
    'distributed-systems',
    'kubernetes',
    'networking',
    'security',
    'observability',
    'reliability',
    'performance',
    'system-design',
    'elasticsearch',
    'grpc',
    'linux',
    'devops',
    'nestjs',
  ].map((subjectSlug) => ({
    credentialType: 'DOMAIN_COMPETENCY' as const,
    subjectSlug,
  }));
  const tracks = [
    'go-fundamentals',
    'go-concurrency',
    'go-systems',
    'python-backend',
    'javascript-node',
    'sql-data',
    'distributed-patterns',
  ].map((subjectSlug) => ({
    credentialType: 'EXERCISE_TRACK' as const,
    subjectSlug,
  }));
  return [...paths, ...coreDomains, ...tracks];
}

export function toEligibilityItem(
  evaluation: RubricEvaluationResult,
  existingCert?: { id: string; revokedAt: Date | null } | null,
): CertificateEligibilityItem {
  return {
    credentialType: evaluation.credentialType,
    subjectSlug: evaluation.subjectSlug,
    subjectTitle: evaluation.subjectTitle,
    eligible: evaluation.eligible && !existingCert?.revokedAt,
    alreadyIssued: Boolean(existingCert && !existingCert.revokedAt),
    revoked: Boolean(existingCert?.revokedAt),
    certificateId: existingCert?.id ?? null,
    progressPercent: evaluation.progressPercent,
    requirements: evaluation.requirements,
    summary: evaluation.summary,
  };
}

function formatSubjectTitle(slug: string): string {
  return slug
    .split(/[-/]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
