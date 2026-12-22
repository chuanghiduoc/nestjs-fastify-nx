import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CursorPaginationDto, IsStorableTime } from '@nestjs-fastify-nx/contracts';

export class ListAuditLogsCursorFilterDto extends CursorPaginationDto {
  @ApiPropertyOptional({
    description: 'Exact domain event name to filter by, e.g. `organizations.member_added`.',
    example: 'organizations.member_added',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  action?: string;

  @ApiPropertyOptional({
    description: 'Exact resource label to filter by, e.g. `organization` or `api_key`.',
    example: 'organization',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  resource?: string;

  @ApiPropertyOptional({
    description: 'Restrict to entries recorded for a single acting user (UUID v7).',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('7')
  userId?: string;

  @ApiPropertyOptional({
    description: 'Inclusive lower bound on when the entry was recorded (ISO 8601).',
    type: String,
    format: 'date-time',
    example: '2026-08-01T00:00:00.000Z',
  })
  @IsOptional()
  @Type(() => Date)
  @IsStorableTime()
  occurredFrom?: Date;

  @ApiPropertyOptional({
    description: 'Inclusive upper bound on when the entry was recorded (ISO 8601).',
    type: String,
    format: 'date-time',
    example: '2026-08-31T23:59:59.999Z',
  })
  @IsOptional()
  @Type(() => Date)
  @IsStorableTime()
  occurredUntil?: Date;
}
