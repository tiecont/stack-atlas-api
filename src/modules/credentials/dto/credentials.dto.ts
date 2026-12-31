import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  CREDENTIAL_TYPES,
  type CredentialType,
} from '../types/credentials.types';

export class ClaimCertificateDto {
  @ApiPropertyOptional({
    enum: CREDENTIAL_TYPES,
    default: 'DOMAIN_COMPETENCY',
  })
  @IsOptional()
  @IsIn(CREDENTIAL_TYPES)
  credentialType?: CredentialType;

  @ApiProperty({ maxLength: 128, example: 'golang' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  @Matches(/^[a-z0-9]+(?:[/-][a-z0-9]+)*$/, {
    message:
      'subjectSlug must contain lowercase letters, digits, hyphens, or slash-separated segments (wildcards _, %, \\ are forbidden).',
  })
  subjectSlug!: string;

  @ApiPropertyOptional({
    maxLength: 200,
    deprecated: true,
    description:
      'Ignored — official achievement titles are derived strictly server-side from canonical subjectSlug.',
    example: 'Go Systems Engineering',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  subjectTitle?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    example: 'A. Learner',
    description:
      'Optional display name printed on the public certificate (defaults to pseudonymous learner label; email is never exposed).',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  recipientLabel?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    example: 'A. Learner',
    description: 'Alias for recipientLabel accepted by the learner UI.',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  displayName?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class RevokeCertificateDto {
  @ApiPropertyOptional({
    minLength: 3,
    maxLength: 300,
    example: 'Issued in error during compliance review',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason?: string;
}
