import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDefined,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ENROLLMENT_STATUSES,
  LEARNING_EVIDENCE_TIERS,
  type EnrollmentStatus,
  type LearningEvidenceTier,
} from '../types/learning.types';

export class RecordLearningEvidenceDto {
  @ApiPropertyOptional({
    maxLength: 255,
    example: 'articles/golang/concurrency-patterns',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  topicKey?: string;

  @ApiPropertyOptional({
    maxLength: 255,
    example: 'articles/golang/concurrency-patterns',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  articleSlug?: string;

  @ApiPropertyOptional({ enum: LEARNING_EVIDENCE_TIERS })
  @IsOptional()
  @IsIn(LEARNING_EVIDENCE_TIERS)
  tier?: LearningEvidenceTier;

  @ApiPropertyOptional({ enum: LEARNING_EVIDENCE_TIERS })
  @IsOptional()
  @IsIn(LEARNING_EVIDENCE_TIERS)
  evidenceType?: LearningEvidenceTier;

  @ApiPropertyOptional({ maxLength: 64, example: 'article' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sourceType?: string;

  @ApiPropertyOptional({
    maxLength: 255,
    example: 'articles/golang/concurrency-patterns',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  sourceId?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 1 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  score?: number;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class CheckpointAnswerDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  questionId!: string;

  @ApiProperty({ minimum: 0, maximum: 10 })
  @IsInt()
  @Min(0)
  @Max(10)
  selectedIndex!: number;
}

export class AttemptCheckpointDto {
  @ApiProperty({
    description:
      'Either an array of { questionId, selectedIndex } or a map of { [questionId]: selectedIndex }',
  })
  @IsDefined()
  answers!: CheckpointAnswerDto[] | Record<string, number>;

  @ApiPropertyOptional({ enum: ['en', 'vi'], default: 'en' })
  @IsOptional()
  @IsIn(['en', 'vi'])
  locale?: 'en' | 'vi';
}

export class AttemptCheckpointBySlugDto extends AttemptCheckpointDto {
  @ApiProperty({
    maxLength: 255,
    example: 'articles/golang/concurrency-patterns',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  slug!: string;
}

export class CompleteReviewDto {
  @ApiProperty({
    minimum: 1,
    maximum: 4,
    description: 'FSRS rating: 1=Again, 2=Hard, 3=Good, 4=Easy',
  })
  @IsInt()
  @Min(1)
  @Max(4)
  rating!: 1 | 2 | 3 | 4;

  @ApiPropertyOptional({
    description:
      'Active-recall answers required to award VERIFIED_LATER retention evidence (array of { questionId, selectedIndex } or map { [questionId]: selectedIndex })',
  })
  @IsOptional()
  answers?: CheckpointAnswerDto[] | Record<string, number>;
}

export class VerifyLabDto {
  @ApiPropertyOptional({
    type: [String],
    example: ['cluster-ready', 'workload-healthy'],
    description:
      'Sorted list of verification check IDs confirmed by labs/<labId>/scripts/verify.sh',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25)
  @IsString({ each: true })
  passedChecks?: string[];

  @ApiPropertyOptional({
    description:
      'Server-verifiable HMAC-SHA256 hex proof signature bound to accountId, labId, and passedChecks',
    example: '0'.repeat(64),
  })
  @IsOptional()
  @IsString()
  @MinLength(64)
  @MaxLength(64)
  proofSignature?: string;

  @ApiPropertyOptional({
    description:
      'Proof line emitted by verify.sh (either ATLAS_LAB_VERIFIED:<labId>:<16-hex> or ATLAS_LAB_CHALLENGE:<labId>:<64-hex>)',
    example: 'ATLAS_LAB_VERIFIED:go-pprof-goroutine-leak:07768726af285af1',
    maxLength: 512,
  })
  @IsOptional()
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  proofLine?: string;

  @ApiPropertyOptional({
    description:
      'Signed challenge token from GET /api/v1/learning/labs/:labId/challenge when submitting ATLAS_LAB_CHALLENGE proofLine',
    maxLength: 512,
  })
  @IsOptional()
  @IsString()
  @MinLength(16)
  @MaxLength(512)
  challengeToken?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  outputSummary?: string;
}

export class UpsertEnrollmentDto {
  @ApiProperty({ maxLength: 128, example: 'golang-backend' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  pathId!: string;

  @ApiPropertyOptional({ enum: ENROLLMENT_STATUSES, default: 'ACTIVE' })
  @IsOptional()
  @IsIn(ENROLLMENT_STATUSES)
  status?: EnrollmentStatus;
}
