import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class UpdateUserStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] })
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status!: 'ACTIVE' | 'SUSPENDED';
}

export class AdminExerciseFileDto {
  @ApiProperty({ example: 'solution.go' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  path!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(65_536)
  content!: string;
}

export class UpsertAdminExerciseDto {
  @ApiPropertyOptional({ example: 'go-custom-queue' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$/)
  exerciseId?: string;

  @ApiPropertyOptional({ default: 'v1' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  exerciseVersion?: string;

  @ApiProperty({ example: 'Bounded Lock-Free Queue' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ example: 'Concurrency' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  track!: string;

  @ApiProperty({ enum: ['Beginner', 'Intermediate', 'Advanced'] })
  @IsIn(['Beginner', 'Intermediate', 'Advanced'])
  difficulty!: 'Beginner' | 'Intermediate' | 'Advanced';

  @ApiProperty({ minimum: 1, maximum: 240 })
  @IsInt()
  @Min(1)
  @Max(240)
  estimatedMinutes!: number;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  summary!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(8000)
  instructions!: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  hints?: string[];

  @ApiProperty({ enum: ['go', 'python', 'javascript', 'sql'] })
  @IsIn(['go', 'python', 'javascript', 'sql'])
  runtime!: 'go' | 'python' | 'javascript' | 'sql';

  @ApiPropertyOptional({
    enum: ['go_test', 'python_unittest', 'node_test', 'sql_assert'],
  })
  @IsOptional()
  @IsIn(['go_test', 'python_unittest', 'node_test', 'sql_assert'])
  graderMode?: 'go_test' | 'python_unittest' | 'node_test' | 'sql_assert';

  @ApiPropertyOptional({ default: '.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  entryPackage?: string;

  @ApiProperty({ type: [AdminExerciseFileDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => AdminExerciseFileDto)
  starterFiles!: AdminExerciseFileDto[];

  @ApiProperty({ type: [AdminExerciseFileDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => AdminExerciseFileDto)
  visibleTestFiles!: AdminExerciseFileDto[];

  @ApiPropertyOptional({ type: [AdminExerciseFileDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => AdminExerciseFileDto)
  hiddenTestFiles?: AdminExerciseFileDto[];

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  limits?: Record<string, unknown>;
}

export class DryRunExerciseDto {
  @ApiPropertyOptional({ type: [AdminExerciseFileDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => AdminExerciseFileDto)
  sourceFiles?: AdminExerciseFileDto[];

  @ApiPropertyOptional({ maxLength: 16_384 })
  @IsOptional()
  @IsString()
  @MaxLength(16_384)
  stdin?: string;
}

export class AdminPathModuleDto {
  @ApiProperty({ example: 'module-1' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  id!: string;

  @ApiProperty({ example: 'Foundations' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  articles!: string[];
}

export class UpsertAdminPathDto {
  @ApiPropertyOptional({ example: 'rust-systems-engineer' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$/)
  id?: string;

  @ApiProperty({ example: 'Systems Reliability Engineer Path' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  summary?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiPropertyOptional({ example: 'Intermediate' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  level?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 500 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(500)
  estimatedHours?: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  domains?: string[];

  @ApiPropertyOptional({ type: [AdminPathModuleDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => AdminPathModuleDto)
  modules?: AdminPathModuleDto[];
}

export class AdminCheckpointQuestionDto {
  @ApiProperty({ example: 'q1' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  prompt!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  promptVi?: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(6)
  @IsString({ each: true })
  options!: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(6)
  @IsString({ each: true })
  optionsVi?: string[];

  @ApiProperty({ minimum: 0, maximum: 5 })
  @IsInt()
  @Min(0)
  @Max(5)
  correctIndex!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  explanation?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  explanationVi?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  sectionAnchor?: string;
}

export class UpsertAdminCheckpointDto {
  @ApiProperty({ example: 'articles/golang/timeout' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  articleSlug!: string;

  @ApiProperty({ example: 'Context Propagation Mastery Check' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 70 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  passingScore?: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  orgId?: string | null;

  @ApiPropertyOptional({
    enum: ['DRAFT', 'PUBLISHED', 'ARCHIVED'],
    default: 'PUBLISHED',
  })
  @IsOptional()
  @IsIn(['DRAFT', 'PUBLISHED', 'ARCHIVED'])
  status?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

  @ApiProperty({ type: [AdminCheckpointQuestionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AdminCheckpointQuestionDto)
  questions!: AdminCheckpointQuestionDto[];
}

export class UpdateOrgPlanDto {
  @ApiProperty({ enum: ['FREE', 'PRO', 'TEAM', 'ENTERPRISE'] })
  @IsIn(['FREE', 'PRO', 'TEAM', 'ENTERPRISE'])
  planTier!: 'FREE' | 'PRO' | 'TEAM' | 'ENTERPRISE';

  @ApiPropertyOptional({ minimum: 1, maximum: 100_000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  seatLimit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000_000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  monthlyComputeCredits?: number;

  @ApiPropertyOptional({
    description:
      'Optional one-time bonus compute credits to grant into the org ledger.',
    minimum: 0,
    maximum: 1_000_000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  grantCredits?: number;
}
