export const LEARNING_EVIDENCE_TIERS = [
  'READ',
  'CHECKPOINT_PASSED',
  'PRACTICED',
  'APPLIED',
  'VERIFIED_LATER',
] as const;

export type LearningEvidenceTier = (typeof LEARNING_EVIDENCE_TIERS)[number];

export const ENROLLMENT_STATUSES = ['ACTIVE', 'COMPLETED', 'PAUSED'] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

export const EVIDENCE_TIER_RANK: Readonly<
  Record<LearningEvidenceTier, number>
> = {
  READ: 1,
  CHECKPOINT_PASSED: 2,
  PRACTICED: 3,
  APPLIED: 4,
  VERIFIED_LATER: 5,
};

export interface EnrollmentRecord {
  id: string;
  accountId: string;
  pathId: string;
  status: EnrollmentStatus;
  enrolledAt: Date;
  completedAt: Date | null;
  updatedAt: Date;
}

export interface LearningEvidenceRecord {
  id: string;
  accountId: string;
  topicKey: string;
  tier: LearningEvidenceTier;
  sourceType: string;
  sourceId: string;
  score: number | null;
  metadata: Record<string, unknown>;
  recordedAt: Date;
}

export interface CheckpointQuestion {
  id: string;
  sectionAnchor?: string;
  prompt: string;
  promptVi?: string;
  options: string[];
  optionsVi?: string[];
  correctIndex: number;
  explanation: string;
  explanationVi?: string;
}

export interface PublicCheckpointQuestion {
  id: string;
  sectionAnchor?: string;
  prompt: string;
  options: string[];
}

export interface CheckpointDefinition {
  articleSlug: string;
  title: string;
  passingScore: number;
  questions: CheckpointQuestion[];
}

export interface LabChallengeResponse {
  labId: string;
  domain: string;
  title: string;
  nonce: string;
  expiresAt: string;
  challengeToken: string;
  commandHint: string;
}

export interface ReviewScheduleRecord {
  id: string;
  accountId: string;
  topicKey: string;
  stabilityDays: number;
  difficulty: number;
  reps: number;
  lapses: number;
  lastReviewedAt: Date | null;
  dueAt: Date;
  createdAt?: Date;
}

export interface ReviewScheduleWithRecallRecord extends ReviewScheduleRecord {
  recallQuestions: PublicCheckpointQuestion[];
}

export interface CompleteReviewResult extends ReviewScheduleRecord {
  recallPassed: boolean;
  verifiedLaterAwarded: boolean;
  elapsedDays: number;
  retrievability: number;
}

export interface CompetencyAssessmentRecord {
  id: string;
  accountId: string;
  domain: string;
  masteryScore: number;
  highestTier: LearningEvidenceTier;
  evidenceCount: number;
  assessedAt: Date;
}

export interface LearningProgressSummary {
  enrollments: EnrollmentRecord[];
  evidence: LearningEvidenceRecord[];
  competencies: CompetencyAssessmentRecord[];
  dueReviewCount: number;
  tierCounts: Record<LearningEvidenceTier, number>;
}
