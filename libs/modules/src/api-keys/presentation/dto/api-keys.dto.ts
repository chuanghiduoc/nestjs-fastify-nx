import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { CursorPaginationDto, IsStorableTime, QueryBoolean } from '@nestjs-fastify-nx/contracts';
import { ALL_PERMISSIONS } from '@nestjs-fastify-nx/shared';
import { API_KEY_SCOPES } from '../../domain/api-key-scopes';

export class CreateApiKeyDto {
  @ApiProperty({ description: 'Human-readable label for the key.', example: 'CI deploy bot' })
  @IsString()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiProperty({
    description:
      'Permissions the key may exercise. Each scope must be one that an API key route accepts, and the caller must hold it — a key can never exceed its issuer.',
    isArray: true,
    enum: API_KEY_SCOPES,
    example: ['feature_flag:read'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ALL_PERMISSIONS.length)
  @IsString({ each: true })
  scopes!: string[];

  @ApiPropertyOptional({
    description: 'Optional expiry. Omit for a key that never expires.',
    type: String,
    format: 'date-time',
  })
  @IsOptional()
  @Type(() => Date)
  @IsStorableTime()
  expiresAt?: Date;
}

export class ListApiKeysFilterDto extends CursorPaginationDto {
  @ApiPropertyOptional({
    description: 'Include revoked keys in the listing. Defaults to false.',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeRevoked?: boolean;
}

export class ApiKeyResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'CI deploy bot' })
  name!: string;

  @ApiProperty({
    description: 'Non-secret leading fragment of the key, for telling keys apart in a list.',
    example: 'sk_A1b2C3d4',
  })
  prefix!: string;

  @ApiProperty({ isArray: true, enum: ALL_PERMISSIONS })
  scopes!: readonly string[];

  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  createdById!: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  lastUsedAt!: Date | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  expiresAt!: Date | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  revokedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class IssuedApiKeyResponseDto extends ApiKeyResponseDto {
  @ApiProperty({
    description:
      'The raw key. Returned exactly once, here, and never retrievable again — store it now.',
    example: 'sk_A1b2C3d4e5F6...',
  })
  key!: string;
}
