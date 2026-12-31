import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  EXECUTION_RUNTIMES,
  type ExecutionRuntimeV1,
} from '../../execution/contracts/execution-contract-v1';

export class AiSourceFileDto {
  @ApiProperty({ maxLength: 255 })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  path!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(100_000)
  content!: string;
}

export class RequestAiHintDto {
  @ApiProperty({ example: 'go-basics-sum' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  exerciseId!: string;

  @ApiPropertyOptional({ enum: EXECUTION_RUNTIMES })
  @IsOptional()
  @IsIn(EXECUTION_RUNTIMES)
  runtime?: ExecutionRuntimeV1;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  submissionId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiProperty({ minimum: 1, maximum: 3, default: 1 })
  @IsInt()
  @Min(1)
  @Max(3)
  tier!: 1 | 2 | 3;

  @ApiPropertyOptional({ type: [AiSourceFileDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => AiSourceFileDto)
  sourceFiles?: AiSourceFileDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  sourceCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32_000)
  stdout?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32_000)
  lastStdout?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32_000)
  stderr?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32_000)
  lastStderr?: string;
}

export class RequestAiReviewDto {
  @ApiProperty({ example: 'go-basics-sum' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  exerciseId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  submissionId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiProperty({ enum: EXECUTION_RUNTIMES })
  @IsIn(EXECUTION_RUNTIMES)
  runtime!: ExecutionRuntimeV1;

  @ApiPropertyOptional({ type: [AiSourceFileDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => AiSourceFileDto)
  sourceFiles?: AiSourceFileDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  sourceCode?: string;
}
