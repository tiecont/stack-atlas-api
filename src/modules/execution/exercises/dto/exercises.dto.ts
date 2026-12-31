import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  EXECUTION_RUNTIMES,
  type ExecutionRuntimeV1,
} from '../../contracts/execution-contract-v1';

export class ListExercisesQueryDto {
  @ApiPropertyOptional({ enum: EXECUTION_RUNTIMES })
  @IsOptional()
  @IsIn(EXECUTION_RUNTIMES)
  runtime?: ExecutionRuntimeV1;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  track?: string;

  @ApiPropertyOptional({ enum: ['Beginner', 'Intermediate', 'Advanced'] })
  @IsOptional()
  @IsIn(['Beginner', 'Intermediate', 'Advanced'])
  difficulty?: 'Beginner' | 'Intermediate' | 'Advanced';
}

export class ExerciseListResponseDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  items!: Record<string, unknown>[];

  @ApiProperty()
  total!: number;
}
