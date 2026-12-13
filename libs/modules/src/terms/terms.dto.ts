import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, Matches, ValidateBy } from 'class-validator';
import { TERM_TYPES, VERSION_PATTERN } from './term.entity';

// Keep valid content, including JSON escaping and the small request envelope, within
// the default 1 MiB HTTP body limit. Operators can still configure a lower raw limit.
const MAX_TERM_CONTENT_JSON_BYTES = 1_000_000;

export class CreateTermDto {
  @ApiProperty({ enum: TERM_TYPES, description: 'Which legal document this is.' })
  @IsIn(TERM_TYPES)
  type!: (typeof TERM_TYPES)[number];

  @ApiProperty({ description: 'Version label, unique per type.', example: '2026-08-01' })
  @IsString()
  @Matches(VERSION_PATTERN)
  version!: string;

  @ApiProperty({
    description:
      'Document body. Up to 1,000,000 UTF-8 bytes after JSON escaping, excluding the surrounding quotes. The whole request is also subject to the configured HTTP body limit.',
    maxLength: MAX_TERM_CONTENT_JSON_BYTES,
  })
  @IsString()
  @ValidateBy(
    {
      name: 'maxTermContentJsonBytes',
      validator: {
        validate: (value: unknown) =>
          typeof value !== 'string' ||
          Buffer.byteLength(JSON.stringify(value), 'utf8') - 2 <= MAX_TERM_CONTENT_JSON_BYTES,
        defaultMessage: () => 'content must be at most 1,000,000 bytes after JSON escaping',
      },
    },
    { context: { max: MAX_TERM_CONTENT_JSON_BYTES, unit: 'json_utf8_bytes' } },
  )
  content!: string;

  @ApiPropertyOptional({
    description: 'Publish immediately. An unpublished version cannot be accepted.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  publish?: boolean;
}

export class TermResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: TERM_TYPES })
  type!: string;

  @ApiProperty({ example: '2026-08-01' })
  version!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  publishedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class TermAcceptanceResponseDto {
  @ApiProperty({ format: 'uuid' })
  termId!: string;

  @ApiProperty({ enum: TERM_TYPES })
  type!: string;

  @ApiProperty({ example: '2026-08-01' })
  version!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  acceptedAt!: Date;
}
