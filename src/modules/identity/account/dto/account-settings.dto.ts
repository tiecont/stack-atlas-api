import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class UpdateProfileDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @ApiPropertyOptional({
    nullable: true,
    example: 'ada-lovelace',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9](?:[a-z0-9_-]{1,30}[a-z0-9])?$/, {
    message:
      'username must be 3-32 lowercase letters, digits, hyphens, or underscores.',
  })
  username?: string | null;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  jobTitle?: string;

  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  targetRole?: string;

  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  headline?: string;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  bio?: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Safe HTTPS avatar URL from avatars.githubusercontent.com or www.gravatar.com/avatar/',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  avatarUrl?: string | null;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 39 })
  @IsOptional()
  @IsString()
  @MaxLength(39)
  githubHandle?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  linkedinUrl?: string | null;

  @ApiPropertyOptional({ example: 'UTC' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  publicProfileEnabled?: boolean;

  @ApiPropertyOptional({
    description: 'Set to true when completing the onboarding wizard.',
  })
  @IsOptional()
  @IsBoolean()
  onboardingCompleted?: boolean;
}

export class UpdatePreferencesDto {
  @ApiPropertyOptional({ enum: ['system', 'light', 'dark'] })
  @IsOptional()
  @IsIn(['system', 'light', 'dark'])
  theme?: 'system' | 'light' | 'dark';

  @ApiPropertyOptional({ enum: ['en', 'vi'] })
  @IsOptional()
  @IsIn(['en', 'vi'])
  locale?: 'en' | 'vi';

  @ApiPropertyOptional({ minimum: 1, maximum: 7 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  weeklyGoalDays?: number;

  @ApiPropertyOptional({ minimum: 5, maximum: 240 })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(240)
  dailyGoalMinutes?: number;

  @ApiPropertyOptional({ enum: ['go', 'python', 'javascript', 'sql'] })
  @IsOptional()
  @IsIn(['go', 'python', 'javascript', 'sql'])
  preferredRuntime?: 'go' | 'python' | 'javascript' | 'sql';

  @ApiPropertyOptional({ minimum: 11, maximum: 24 })
  @IsOptional()
  @IsInt()
  @Min(11)
  @Max(24)
  editorFontSize?: number;

  @ApiPropertyOptional({ enum: [2, 4] })
  @IsOptional()
  @IsIn([2, 4])
  editorTabSize?: 2 | 4;

  @ApiPropertyOptional({ enum: ['default', 'vim', 'emacs'] })
  @IsOptional()
  @IsIn(['default', 'vim', 'emacs'])
  editorKeybindings?: 'default' | 'vim' | 'emacs';

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  emailNotificationsEnabled?: boolean;

  @ApiPropertyOptional({ enum: ['never', 'daily', 'weekly'] })
  @IsOptional()
  @IsIn(['never', 'daily', 'weekly'])
  emailDigestFrequency?: 'never' | 'daily' | 'weekly';

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  inAppNotificationsEnabled?: boolean;

  @ApiPropertyOptional({ enum: ['system', 'reduce', 'no-preference'] })
  @IsOptional()
  @IsIn(['system', 'reduce', 'no-preference'])
  reducedMotionOverride?: 'system' | 'reduce' | 'no-preference';
}

export class ChangePasswordDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  currentPassword!: string;

  @ApiProperty({ minLength: 12, maxLength: 128 })
  @IsString()
  @MinLength(12)
  @MaxLength(128)
  newPassword!: string;
}

export class RequestEmailChangeDto {
  @ApiProperty({ example: 'new-email@example.com' })
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(254)
  newEmail!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  currentPassword?: string;
}

export class ConfirmEmailChangeDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'otp must be a 6-digit numeric code.' })
  otp!: string;
}
