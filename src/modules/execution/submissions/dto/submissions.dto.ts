import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  EXECUTION_CONTRACT_LIMITS_V1,
  EXECUTION_GRADER_MODES,
  EXECUTION_MODES,
  EXECUTION_RUNTIMES,
  type ExecutionGraderModeV1,
  type ExecutionModeV1,
  type ExecutionRuntimeV1,
  type ExecutionTestSummaryV1,
} from '../../contracts/execution-contract-v1';
import {
  SUBMISSION_STATUSES,
  type SubmissionStatus,
} from '../types/submissions.types';

const MAX_LIST_LIMIT = 100;
const MAX_LIST_OFFSET = 10_000;

export class SubmissionFileDto {
  @ApiProperty({ maxLength: 255, example: 'solution.go' })
  @IsString()
  @MinLength(1)
  @MaxLength(EXECUTION_CONTRACT_LIMITS_V1.maxFilePathLength)
  path!: string;

  @ApiProperty({ example: 'package exercise\n' })
  @IsString()
  content!: string;
}

export class SubmissionGraderSpecDto {
  @ApiProperty({ enum: EXECUTION_GRADER_MODES, example: 'go_test' })
  @IsIn(EXECUTION_GRADER_MODES)
  mode!: ExecutionGraderModeV1;

  @ApiProperty({ maxLength: 255, example: '.' })
  @IsString()
  @MinLength(1)
  @MaxLength(EXECUTION_CONTRACT_LIMITS_V1.maxEntryPackageLength)
  entryPackage!: string;

  @ApiProperty({
    type: [SubmissionFileDto],
    minItems: EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket,
    maxItems: EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket,
  })
  @IsArray()
  @ArrayMinSize(EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket)
  @ArrayMaxSize(EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket)
  @ValidateNested({ each: true })
  @Type(() => SubmissionFileDto)
  testFiles!: SubmissionFileDto[];
}

export class SubmissionLimitsDto {
  @ApiProperty({
    minimum: EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.min,
    maximum: EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.max,
    example: 5000,
  })
  @IsInt()
  @Min(EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.min)
  @Max(EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.max)
  timeoutMs!: number;

  @ApiProperty({
    minimum: EXECUTION_CONTRACT_LIMITS_V1.memoryMb.min,
    maximum: EXECUTION_CONTRACT_LIMITS_V1.memoryMb.max,
    example: 256,
  })
  @IsInt()
  @Min(EXECUTION_CONTRACT_LIMITS_V1.memoryMb.min)
  @Max(EXECUTION_CONTRACT_LIMITS_V1.memoryMb.max)
  memoryMb!: number;

  @ApiProperty({
    minimum: EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.min,
    maximum: EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.max,
    example: 500,
  })
  @IsInt()
  @Min(EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.min)
  @Max(EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.max)
  cpuMillicores!: number;

  @ApiProperty({
    minimum: EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.min,
    maximum: EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.max,
    example: 32,
  })
  @IsInt()
  @Min(EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.min)
  @Max(EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.max)
  pidsLimit!: number;

  @ApiProperty({
    minimum: EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.min,
    maximum: EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.max,
    example: 65536,
  })
  @IsInt()
  @Min(EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.min)
  @Max(EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.max)
  maxOutputBytes!: number;
}

export class CreateSubmissionDto {
  @ApiProperty({
    maxLength: EXECUTION_CONTRACT_LIMITS_V1.maxExerciseIdLength,
    example: 'go-two-sum',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(EXECUTION_CONTRACT_LIMITS_V1.maxExerciseIdLength)
  exerciseId!: string;

  @ApiProperty({
    maxLength: EXECUTION_CONTRACT_LIMITS_V1.maxExerciseVersionLength,
    example: '1.0.0',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(EXECUTION_CONTRACT_LIMITS_V1.maxExerciseVersionLength)
  exerciseVersion!: string;

  @ApiProperty({ enum: EXECUTION_RUNTIMES, example: 'go' })
  @IsIn(EXECUTION_RUNTIMES)
  runtime!: ExecutionRuntimeV1;

  @ApiProperty({
    type: [SubmissionFileDto],
    minItems: EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket,
    maxItems: EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket,
  })
  @IsArray()
  @ArrayMinSize(EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket)
  @ArrayMaxSize(EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket)
  @ValidateNested({ each: true })
  @Type(() => SubmissionFileDto)
  sourceFiles!: SubmissionFileDto[];

  @ApiPropertyOptional({ type: SubmissionGraderSpecDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SubmissionGraderSpecDto)
  graderSpec?: SubmissionGraderSpecDto;

  @ApiPropertyOptional({ type: SubmissionLimitsDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SubmissionLimitsDto)
  limits?: SubmissionLimitsDto;
}

export class RunPlaygroundDto {
  @ApiProperty({ enum: EXECUTION_RUNTIMES, example: 'go' })
  @IsIn(EXECUTION_RUNTIMES)
  runtime!: ExecutionRuntimeV1;

  @ApiProperty({
    type: [SubmissionFileDto],
    minItems: EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket,
    maxItems: EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket,
  })
  @IsArray()
  @ArrayMinSize(EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket)
  @ArrayMaxSize(EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket)
  @ValidateNested({ each: true })
  @Type(() => SubmissionFileDto)
  sourceFiles!: SubmissionFileDto[];

  @ApiPropertyOptional({
    maxLength: EXECUTION_CONTRACT_LIMITS_V1.maxStdinBytes,
    description: 'Optional stdin input (<= 16384 UTF-8 bytes)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(EXECUTION_CONTRACT_LIMITS_V1.maxStdinBytes)
  stdin?: string;

  @ApiPropertyOptional({
    maxLength: EXECUTION_CONTRACT_LIMITS_V1.maxExerciseIdLength,
    description:
      'Optional catalog exercise ID (for SQL scratchpad runs, injects only the visible schema.sql server-side)',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(EXECUTION_CONTRACT_LIMITS_V1.maxExerciseIdLength)
  exerciseId?: string;

  @ApiPropertyOptional({
    maxLength: EXECUTION_CONTRACT_LIMITS_V1.maxExerciseVersionLength,
    description:
      'Optional exercise version hint accepted for client backwards compatibility',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(EXECUTION_CONTRACT_LIMITS_V1.maxExerciseVersionLength)
  exerciseVersion?: string;
}

export class ListSubmissionsQueryDto {
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: MAX_LIST_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LIST_LIMIT)
  limit = 20;

  @ApiPropertyOptional({ default: 0, minimum: 0, maximum: MAX_LIST_OFFSET })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_LIST_OFFSET)
  offset = 0;

  @ApiPropertyOptional({ enum: SUBMISSION_STATUSES })
  @IsOptional()
  @IsIn(SUBMISSION_STATUSES)
  status?: SubmissionStatus;

  @ApiPropertyOptional({
    maxLength: EXECUTION_CONTRACT_LIMITS_V1.maxExerciseIdLength,
  })
  @IsOptional()
  @IsString()
  @MaxLength(EXECUTION_CONTRACT_LIMITS_V1.maxExerciseIdLength)
  exerciseId?: string;

  @ApiPropertyOptional({ maxLength: 512 })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export class SubmissionTestSummaryResponseDto {
  @ApiProperty({ minimum: 0 })
  total!: number;

  @ApiProperty({ minimum: 0 })
  passed!: number;

  @ApiProperty({ minimum: 0 })
  failed!: number;
}

export class SubmissionSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  executionId!: string;

  @ApiProperty({ maxLength: EXECUTION_CONTRACT_LIMITS_V1.maxExerciseIdLength })
  exerciseId!: string;

  @ApiProperty({
    maxLength: EXECUTION_CONTRACT_LIMITS_V1.maxExerciseVersionLength,
  })
  exerciseVersion!: string;

  @ApiProperty({ enum: EXECUTION_RUNTIMES })
  runtime!: ExecutionRuntimeV1;

  @ApiPropertyOptional({ enum: EXECUTION_MODES, default: 'graded' })
  executionMode?: ExecutionModeV1;

  @ApiProperty({ enum: SUBMISSION_STATUSES })
  status!: SubmissionStatus;

  @ApiPropertyOptional({ nullable: true, type: 'integer' })
  exitCode!: number | null;

  @ApiProperty()
  stdoutTruncated!: boolean;

  @ApiProperty()
  stderrTruncated!: boolean;

  @ApiPropertyOptional({ nullable: true, type: 'integer', minimum: 0 })
  durationMs!: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: SubmissionTestSummaryResponseDto,
  })
  testSummary!: ExecutionTestSummaryV1 | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  completedAt!: string | null;
}

export class SubmissionResponseDto extends SubmissionSummaryResponseDto {
  @ApiProperty({ type: [SubmissionFileDto] })
  sourceFiles!: SubmissionFileDto[];

  @ApiProperty({ type: SubmissionLimitsDto })
  limits!: SubmissionLimitsDto;

  @ApiProperty()
  stdout!: string;

  @ApiProperty()
  stderr!: string;
}

export class SubmissionListResponseDto {
  @ApiProperty({ type: [SubmissionSummaryResponseDto] })
  items!: SubmissionSummaryResponseDto[];

  @ApiProperty({ minimum: 1, maximum: MAX_LIST_LIMIT })
  limit!: number;

  @ApiProperty({ minimum: 0, maximum: MAX_LIST_OFFSET })
  offset!: number;

  @ApiPropertyOptional({ nullable: true, type: 'string' })
  nextCursor?: string | null;
}
