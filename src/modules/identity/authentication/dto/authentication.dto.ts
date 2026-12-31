import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class LoginDto {
  @ApiProperty({ maxLength: 254, example: 'reader@example.test' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(254)
  email!: string;

  @ApiProperty({ minLength: 12, maxLength: 128, writeOnly: true })
  @MinLength(12)
  @MaxLength(128)
  password!: string;

  @ApiPropertyOptional({
    description:
      'Optional 6-digit RFC 6238 TOTP MFA code or single-use recovery code (XXXX-XXXX) when MFA is enabled',
    example: '123456',
  })
  @IsOptional()
  @IsString()
  @Matches(/^(?:\d{6}|[A-Za-z0-9]{4}-[A-Za-z0-9]{4})$/)
  mfaCode?: string;

  @ApiPropertyOptional({
    description: 'Optional single-use MFA recovery code (XXXX-XXXX)',
    example: 'A1B2-C3D4',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/)
  recoveryCode?: string;
}

export class PasswordResetRequestDto {
  @ApiProperty({ maxLength: 254, example: 'reader@example.test' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(254)
  email!: string;
}

export class PasswordResetConfirmDto {
  @ApiProperty({ minLength: 16, maxLength: 256 })
  @IsString()
  @MinLength(16)
  @MaxLength(256)
  token!: string;

  @ApiProperty({ minLength: 12, maxLength: 128, writeOnly: true })
  @IsString()
  @MinLength(12)
  @MaxLength(128)
  newPassword!: string;
}

export class MfaVerifyDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\d{6}$/)
  code!: string;
}

export class MfaDisableDto {
  @ApiPropertyOptional({ example: '123456' })
  @IsOptional()
  @IsString()
  @Matches(/^(?:\d{6}|[A-Za-z0-9]{4}-[A-Za-z0-9]{4})$/)
  code?: string;

  @ApiPropertyOptional({ example: 'A1B2-C3D4' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/)
  recoveryCode?: string;

  @ApiPropertyOptional({ minLength: 12, maxLength: 128, writeOnly: true })
  @IsOptional()
  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password?: string;
}

export class EraseAccountDto {
  @ApiProperty({ maxLength: 64, example: 'ERASE MY ACCOUNT' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  confirmation!: string;
}
