import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const WORKSPACE_TARGET_TYPES = [
  'ARTICLE',
  'PATH',
  'EXERCISE',
  'LAB',
  'EXAMPLE',
] as const;

export type WorkspaceTargetType = (typeof WORKSPACE_TARGET_TYPES)[number];

export class UpsertBookmarkDto {
  @ApiProperty({ enum: WORKSPACE_TARGET_TYPES })
  @IsIn(WORKSPACE_TARGET_TYPES)
  targetType!: WorkspaceTargetType;

  @ApiProperty({ example: 'articles/golang/timeout' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  targetSlug!: string;

  @ApiProperty({ example: 'Go Context & Timeout Propagation' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  titleSnapshot!: string;

  @ApiPropertyOptional({ default: 'saved', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  folderTag?: string;
}

export class UpsertStudyNoteDto {
  @ApiProperty({ enum: WORKSPACE_TARGET_TYPES })
  @IsIn(WORKSPACE_TARGET_TYPES)
  targetType!: WorkspaceTargetType;

  @ApiProperty({ example: 'articles/golang/timeout' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  targetSlug!: string;

  @ApiProperty({ maxLength: 65_536 })
  @IsString()
  @MaxLength(65_536)
  markdownBody!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    description:
      'Optimistic concurrency control version. Returns 409 note_version_conflict if the stored version differs.',
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}
