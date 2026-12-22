import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CursorPaginationDto } from '@nestjs-fastify-nx/contracts';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateBy,
} from 'class-validator';
import { TERM_TYPES, VERSION_PATTERN } from './term.entity';

const MAX_TERM_CONTENT_JSON_BYTES = 1_000_000;
const DEFAULT_TERMS_PER_PAGE = 10;
const MAX_TERMS_PER_PAGE = 20;

export class ListTermsFilterDto extends CursorPaginationDto {
  @ApiPropertyOptional({
    type: Number,
    description:
      'Items per page (1–20). The maximum is lower than on other lists because each item carries the full document.',
    minimum: 1,
    maximum: MAX_TERMS_PER_PAGE,
    default: DEFAULT_TERMS_PER_PAGE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_TERMS_PER_PAGE)
  override limit = DEFAULT_TERMS_PER_PAGE;
}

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
  @Matches(/\S/, { message: 'content must not be blank' })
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
