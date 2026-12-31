import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import {
  KNOWN_LAB_DEFINITIONS,
  signLabVerificationProof,
} from '../helpers/checkpoint-bank';
import { computeNextFsrsReview, computeRetrievability } from '../helpers/fsrs';
import type { LearningRepository } from '../repositories/learning.repository';
import { deriveDomainFromTopicKey, LearningService } from './learning.service';

const OUTBOX_CHECKPOINT_YAML = `schema_version: 1
article_slug: articles/distributed-systems/transactional-outbox
title: "Transactional Outbox Checkpoint"
passing_score: 70
questions:
  - id: q1
    section_anchor: outbox-mechanics
    prompt: "How does the Transactional Outbox pattern eliminate Dual-Write anomalies?"
    prompt_vi: "Mẫu Transactional Outbox giải quyết dị thường Dual-Write bằng cách nào?"
    options: ["XA 2PC", "Single ACID tx + relay + idempotent consumer", "Kafka first", "Open tx during publish"]
    options_vi: ["XA 2PC", "1 local ACID tx + relay + idempotent consumer", "Kafka trước", "Giữ mở tx khi gửi"]
    correct_index: 1
    explanation: "Write business rows and outbox rows atomically in one local transaction."
  - id: q2
    section_anchor: failure-modes
    prompt: "How should outbox table bloat and poison rows be mitigated?"
    prompt_vi: "Khắc phục table bloat và dòng lỗi vĩnh viễn trong outbox bằng cách nào?"
    options: ["acks=0", "Drop SKIP LOCKED", "Partition by created_at + partial index + backoff/DLQ", "50 uncoordinated pollers"]
    options_vi: ["acks=0", "Bỏ SKIP LOCKED", "Phân vùng theo created_at + partial index + backoff/DLQ", "50 poller không đồng bộ"]
    correct_index: 2
    explanation: "Partitioning avoids massive deletes and backoff + DLQ prevents HoL blocking."
  - id: q3
    section_anchor: relay-comparison
    prompt: "When should you prefer Polling Relay versus CDC WAL tailing?"
    prompt_vi: "Khi nào nên chọn Polling Relay so với CDC đọc WAL?"
    options: ["Always CDC", "Parallel relays without lease", "Count all rows", "Polling + SKIP LOCKED for <5k/s, CDC for >5k/s"]
    options_vi: ["Luôn dùng CDC", "Relay song song không lease", "Đếm mọi dòng", "Polling + SKIP LOCKED dưới 5k/s, CDC trên 5k/s"]
    correct_index: 3
    explanation: "Start simple with SKIP LOCKED + leases and switch to CDC at high throughput."
`;

const TIMEOUT_CHECKPOINT_YAML = `schema_version: 1
article_slug: articles/golang/timeout
title: "Timeout Checkpoint"
passing_score: 70
questions:
  - id: q1
    section_anchor: s4
    prompt: "How should layered timeouts be allocated across HTTP, downstream service, and PostgreSQL?"
    prompt_vi: "Trong backend có ngân sách 2 giây gọi downstream và PostgreSQL, layered timeout nên phân bổ ra sao?"
    options: ["3s everywhere", "Tighter inner budgets under parent deadline", "Ingress timeout only", "Independent 2s timeouts"]
    options_vi: ["3 giây mọi nơi", "Cấp ngân sách tầng con nhỏ hơn hạn tầng cha", "Chỉ đặt ở ingress", "Đặt 2 giây độc lập"]
    correct_index: 1
    explanation: "Child timeouts must be strictly smaller than parent deadlines."
  - id: q2
    section_anchor: s5
    prompt: "How do you avoid timer allocation churn in a 50k msg/s select loop?"
    prompt_vi: "Tránh cấp phát timer trong vòng lặp select 50k msg/s bằng cách nào?"
    options: ["Spawn goroutine", "Use sync.Mutex", "Raise GOMAXPROCS", "Reuse a single time.NewTimer with Stop/Reset"]
    options_vi: ["Tạo goroutine", "Dùng sync.Mutex", "Tăng GOMAXPROCS", "Tái sử dụng một time.NewTimer với Stop/Reset"]
    correct_index: 3
    explanation: "Reusing one time.NewTimer removes per-iteration allocation pressure."
  - id: q3
    section_anchor: s2
    prompt: "Why is http.DefaultClient hazardous in production services?"
    prompt_vi: "Vì sao http.DefaultClient nguy hiểm trên production?"
    options: ["Retries POST 10x", "Disables keep-alive", "Zero Timeout waits indefinitely", "Ignores request context"]
    options_vi: ["Retry POST 10 lần", "Tắt keep-alive", "Timeout bằng 0 chờ vô hạn", "Bỏ qua request context"]
    correct_index: 2
    explanation: "Always configure explicit http.Client timeouts and propagate context deadlines."
`;

describe('LearningService', () => {
  let fixtureRoot: string;
  let previousContentGitRoot: string | undefined;

  beforeAll(() => {
    previousContentGitRoot = process.env['CONTENT_GIT_ROOT'];
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'stack-atlas-checkpoints-'));
    const outboxDir = path.join(
      fixtureRoot,
      'content',
      'articles',
      'distributed-systems',
      'transactional-outbox',
    );
    const timeoutDir = path.join(
      fixtureRoot,
      'content',
      'articles',
      'golang',
      'timeout',
    );
    mkdirSync(outboxDir, { recursive: true });
    mkdirSync(timeoutDir, { recursive: true });
    writeFileSync(
      path.join(outboxDir, 'checkpoint.yaml'),
      OUTBOX_CHECKPOINT_YAML,
      'utf8',
    );
    writeFileSync(
      path.join(timeoutDir, 'checkpoint.yaml'),
      TIMEOUT_CHECKPOINT_YAML,
      'utf8',
    );
    process.env['CONTENT_GIT_ROOT'] = fixtureRoot;
  });

  afterAll(() => {
    if (previousContentGitRoot === undefined) {
      delete process.env['CONTENT_GIT_ROOT'];
    } else {
      process.env['CONTENT_GIT_ROOT'] = previousContentGitRoot;
    }
    rmSync(fixtureRoot, { recursive: true, force: true });
  });
  it('blocks client self-assertion of ALL server-only tiers (including APPLIED) and allows only READ', async () => {
    const repo = {
      recordEvidenceAndUpdateCompetency: vi.fn().mockResolvedValue({
        id: 'ev-read',
        accountId: 'acc-1',
        topicKey: 'articles/golang/timeout',
        tier: 'READ',
        sourceType: 'article',
        sourceId: 'articles/golang/timeout',
        score: null,
        metadata: {},
        recordedAt: new Date(),
      }),
    } as unknown as LearningRepository;

    const service = new LearningService(repo);
    for (const forbiddenTier of [
      'CHECKPOINT_PASSED',
      'PRACTICED',
      'APPLIED',
      'VERIFIED_LATER',
    ] as const) {
      await expect(
        service.recordEvidence('acc-1', {
          topicKey: 'articles/golang/timeout',
          tier: forbiddenTier,
        }),
      ).rejects.toBeInstanceOf(StructuredProblemException);
    }

    const recorded = await service.recordEvidence('acc-1', {
      topicKey: 'articles/golang/timeout',
      tier: 'READ',
    });
    expect(recorded.tier).toBe('READ');
  });

  it('awards server-verified APPLIED evidence only via verifyLabCompletion with valid HMAC proof and all required checks', async () => {
    const labId = 'go-pprof-goroutine-leak';
    const requiredChecks = [...KNOWN_LAB_DEFINITIONS[labId]!.requiredChecks];
    const validProof = signLabVerificationProof('acc-1', labId, requiredChecks);

    const repo = {
      recordEvidenceAndUpdateCompetency: vi.fn().mockResolvedValue({
        id: 'ev-applied',
        accountId: 'acc-1',
        topicKey: `lab:${labId}`,
        tier: 'APPLIED',
        sourceType: 'lab_verification',
        sourceId: labId,
        score: 1,
        metadata: { labId, domain: 'golang' },
        recordedAt: new Date(),
      }),
    } as unknown as LearningRepository;

    const service = new LearningService(repo);

    // Unknown lab -> 404
    await expect(
      service.verifyLabCompletion('acc-1', 'nonexistent-lab', {
        passedChecks: ['a'],
        proofSignature: validProof,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Missing required checks -> 403
    await expect(
      service.verifyLabCompletion('acc-1', labId, {
        passedChecks: [requiredChecks[0]!],
        proofSignature: validProof,
      }),
    ).rejects.toBeInstanceOf(StructuredProblemException);

    // Tampered HMAC signature -> 403
    await expect(
      service.verifyLabCompletion('acc-1', labId, {
        passedChecks: requiredChecks,
        proofSignature: '0'.repeat(64),
      }),
    ).rejects.toBeInstanceOf(StructuredProblemException);

    // Valid proof + all checks -> records server-verified APPLIED
    const verified = await service.verifyLabCompletion('acc-1', labId, {
      passedChecks: requiredChecks,
      proofSignature: validProof,
      outputSummary: '3/3 pprof checks passed',
    });
    expect(verified.verified).toBe(true);
    expect(verified.domain).toBe('golang');

    // Mode 1 (Online Per-Account Nonce Challenge) + Mode 2 (Offline Deterministic Digest)
    const challenge = service.issueLabChallenge('acc-1', labId);
    expect(challenge.commandHint).toContain(
      `ATLAS_LAB_NONCE=${challenge.nonce}`,
    );
    const { createHash } = await import('node:crypto');
    const expectedChallengeDigest = createHash('sha256')
      .update(`${labId}:${challenge.nonce}`)
      .digest('hex');
    const onlineVerified = await service.verifyLabCompletion('acc-1', labId, {
      challengeToken: challenge.challengeToken,
      proofLine: `ATLAS_LAB_CHALLENGE:${labId}:${expectedChallengeDigest}`,
    });
    expect(onlineVerified.verified).toBe(true);

    // Offline digest passes for every known lab and fails when tampered
    for (const [knownId, def] of Object.entries(KNOWN_LAB_DEFINITIONS)) {
      const offlineOk = await service.verifyLabCompletion('acc-1', knownId, {
        proofLine: `ATLAS_LAB_VERIFIED:${knownId}:${def.offlineDigest}`,
      });
      expect(offlineOk.verified).toBe(true);
    }
    await expect(
      service.verifyLabCompletion('acc-1', labId, {
        proofLine: `ATLAS_LAB_VERIFIED:${labId}:0000000000000000`,
      }),
    ).rejects.toBeInstanceOf(StructuredProblemException);
    expect(repo.recordEvidenceAndUpdateCompetency).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        topicKey: `lab:${labId}`,
        tier: 'APPLIED',
        domain: 'golang',
      }),
    );
  });

  it('grades real authored bilingual checkpoints from checkpoint.yaml, validates answer shapes strictly, awards CHECKPOINT_PASSED, and never leaks correctIndex on GET', async () => {
    const repo = {
      findCheckpointBySlug: vi.fn().mockResolvedValue(null),
      findPrimaryOrgIdForAccount: vi.fn().mockResolvedValue(null),
      recordEvidenceAndUpdateCompetency: vi.fn().mockResolvedValue({
        id: 'ev-1',
        accountId: 'acc-1',
        topicKey: 'articles/distributed-systems/transactional-outbox',
        tier: 'CHECKPOINT_PASSED',
        sourceType: 'checkpoint',
        sourceId: 'articles/distributed-systems/transactional-outbox',
        score: 1,
        metadata: {},
        recordedAt: new Date(),
      }),
    } as unknown as LearningRepository;

    const service = new LearningService(repo);
    const checkpoint = await service.getCheckpoint(
      'articles/distributed-systems/transactional-outbox',
    );
    expect(checkpoint.questions).toHaveLength(3);
    expect('correctIndex' in checkpoint.questions[0]!).toBe(false);

    const checkpointVi = await service.getCheckpoint(
      'articles/golang/timeout',
      { locale: 'vi' },
    );
    expect(checkpointVi.questions).toHaveLength(3);
    expect(checkpointVi.questions[0]!.prompt).toMatch(/PostgreSQL|ngân sách/i);
    expect(checkpointVi.questions[0]!.sectionAnchor).toBe('s4');
    expect('correctIndex' in checkpointVi.questions[0]!).toBe(false);

    // Rejects malformed answer shapes & out-of-range indices
    await expect(
      service.attemptCheckpoint(
        'acc-1',
        'articles/distributed-systems/transactional-outbox',
        [{ questionId: 'q1', selectedIndex: 99 }],
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    const attempt = await service.attemptCheckpoint(
      'acc-1',
      'articles/distributed-systems/transactional-outbox',
      [
        { questionId: 'q1', selectedIndex: 1 },
        { questionId: 'q2', selectedIndex: 2 },
        { questionId: 'q3', selectedIndex: 3 },
      ],
    );
    expect(attempt.passed).toBe(true);
    expect(attempt.scorePercent).toBe(100);
    expect(repo.recordEvidenceAndUpdateCompetency).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        tier: 'CHECKPOINT_PASSED',
        domain: 'distributed-systems',
      }),
    );
  });

  it('computes FSRS v4.5 R(t, S) decay and requires active-recall answers + >=1d elapsed before granting VERIFIED_LATER', async () => {
    // FSRS v4.5 retrievability R(t, S) = (1 + t / (9 * S))^-1
    expect(computeRetrievability(0, 5)).toBeCloseTo(1, 5);
    expect(computeRetrievability(9, 1)).toBeCloseTo(0.5, 5);

    const fsrsGood = computeNextFsrsReview(
      {
        stabilityDays: 3,
        difficulty: 5,
        reps: 1,
        lapses: 0,
        lastReviewedAt: new Date('2026-12-27T00:00:00.000Z'),
      },
      3,
      new Date('2026-12-30T00:00:00.000Z'),
    );
    expect(fsrsGood.intervalDays).toBeGreaterThanOrEqual(3);
    expect(fsrsGood.reps).toBe(2);
    expect(fsrsGood.elapsedDays).toBeCloseTo(3, 2);
    expect(fsrsGood.retrievability).toBeLessThan(1);

    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const existing = {
      id: 'rev-1',
      accountId: 'acc-1',
      topicKey: 'articles/golang/timeout',
      stabilityDays: 1,
      difficulty: 5,
      reps: 1,
      lapses: 0,
      lastReviewedAt: twoDaysAgo,
      createdAt: twoDaysAgo,
      dueAt: new Date(Date.now() - 60_000),
    };
    const sameDay = {
      ...existing,
      id: 'rev-same-day',
      lastReviewedAt: new Date(Date.now() - 30 * 60 * 1000),
      createdAt: new Date(Date.now() - 30 * 60 * 1000),
    };

    const repo = {
      findCheckpointBySlug: vi.fn().mockResolvedValue(null),
      listDueReviews: vi.fn().mockResolvedValue([existing]),
      findReviewOwnedById: vi
        .fn()
        .mockResolvedValueOnce(existing) // no answers -> rejected VERIFIED_LATER
        .mockResolvedValueOnce(sameDay) // <1d elapsed -> rejected VERIFIED_LATER
        .mockResolvedValueOnce(existing) // valid answers + >=1d -> VERIFIED_LATER awarded
        .mockResolvedValueOnce(null),
      updateReviewSchedule: vi.fn().mockResolvedValue({ ...existing, reps: 2 }),
      recordEvidenceAndUpdateCompetency: vi.fn().mockResolvedValue({}),
    } as unknown as LearningRepository;

    const service = new LearningService(repo);

    // Due reviews include up to 2 active-recall questions without leaking correctIndex
    const due = await service.listDueReviews('acc-1');
    expect(due).toHaveLength(1);
    expect(due[0]!.recallQuestions).toHaveLength(2);
    expect('correctIndex' in due[0]!.recallQuestions[0]!).toBe(false);

    // 1. Self-rating 4 WITHOUT active-recall answers does NOT award VERIFIED_LATER
    const withoutAnswers = await service.completeReview('acc-1', 'rev-1', 4);
    expect(withoutAnswers.recallPassed).toBe(false);
    expect(withoutAnswers.verifiedLaterAwarded).toBe(false);
    expect(repo.recordEvidenceAndUpdateCompetency).not.toHaveBeenCalled();

    // 2. Correct answers with <1 day elapsed does NOT award VERIFIED_LATER
    const tooEarly = await service.completeReview('acc-1', 'rev-same-day', 4, [
      { questionId: 'q1', selectedIndex: 1 },
      { questionId: 'q2', selectedIndex: 3 },
      { questionId: 'q3', selectedIndex: 2 },
    ]);
    expect(tooEarly.recallPassed).toBe(true);
    expect(tooEarly.verifiedLaterAwarded).toBe(false);
    expect(repo.recordEvidenceAndUpdateCompetency).not.toHaveBeenCalled();

    // 3. Correct answers + rating >= 3 + elapsedDays >= 1 awards VERIFIED_LATER
    const verified = await service.completeReview('acc-1', 'rev-1', 4, [
      { questionId: 'q1', selectedIndex: 1 },
      { questionId: 'q2', selectedIndex: 3 },
      { questionId: 'q3', selectedIndex: 2 },
    ]);
    expect(verified.reps).toBe(2);
    expect(verified.recallPassed).toBe(true);
    expect(verified.verifiedLaterAwarded).toBe(true);
    expect(repo.recordEvidenceAndUpdateCompetency).toHaveBeenCalledWith(
      expect.objectContaining({
        tier: 'VERIFIED_LATER',
        domain: 'golang',
      }),
    );

    await expect(
      service.completeReview('acc-1', 'missing', 3),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(deriveDomainFromTopicKey('exercise:py-rate-window')).toBe('python');
    expect(deriveDomainFromTopicKey('exercise:sql-cohort-retention')).toBe(
      'databases',
    );
  });
});
