import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { KEY_PATTERN } from '../../domain/entities/feature-flag.entity';

export class CreateFeatureFlagDto {
  @ApiProperty({
    description: 'Stable key the client checks. Unique within the organization.',
    example: 'checkout.new-flow',
  })
  @IsString()
  @Matches(KEY_PATTERN)
  key!: string;

  @ApiPropertyOptional({ type: String, description: 'What the flag controls.', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({ description: 'Master switch. Defaults to false.', default: false })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    type: 'integer',
    description:
      'Share of subjects the flag is on for, 0–100. Bucketing is deterministic per subject, so a subject does not flip between requests. Defaults to 100.',
    minimum: 0,
    maximum: 100,
    default: 100,
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(100)
  rolloutPercentage?: number;
}

export class UpdateFeatureFlagDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional()
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(100)
  rolloutPercentage?: number;
}

export class FeatureFlagResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'checkout.new-flow' })
  key!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty()
  enabled!: boolean;

  @ApiProperty({ minimum: 0, maximum: 100, example: 25 })
  rolloutPercentage!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class EvaluatedFlagsResponseDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'boolean' },
    description: 'Every flag in the organization, resolved for the calling subject.',
    example: { 'checkout.new-flow': true },
  })
  flags!: Record<string, boolean>;
}
