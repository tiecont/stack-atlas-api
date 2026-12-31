import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ListAuditEventsQueryDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit = 50;

  @ApiPropertyOptional({ default: 0, minimum: 0, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  offset = 0;

  @ApiPropertyOptional({ maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  action?: string;

  @ApiPropertyOptional({
    enum: ['default', 'json', 'ocsf'],
    default: 'default',
  })
  @IsOptional()
  @IsIn(['default', 'json', 'ocsf'])
  format: 'default' | 'json' | 'ocsf' = 'default';
}

export class AuditEventResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  seq!: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  orgId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  actorAccountId!: string | null;

  @ApiProperty()
  action!: string;

  @ApiProperty()
  resourceType!: string;

  @ApiPropertyOptional({ nullable: true })
  resourceId!: string | null;

  @ApiProperty({ enum: ['succeeded', 'failed'] })
  outcome!: 'succeeded' | 'failed';

  @ApiProperty({ type: 'object', additionalProperties: true })
  metadata!: Record<string, unknown>;

  @ApiProperty()
  prevHash!: string;

  @ApiProperty()
  rowHash!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class AuditEventsListResponseDto {
  @ApiProperty({ enum: ['default', 'json', 'ocsf'] })
  format!: 'default' | 'json' | 'ocsf';

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  items!: Record<string, unknown>[];

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;

  @ApiProperty()
  chainVerified!: boolean;
}
