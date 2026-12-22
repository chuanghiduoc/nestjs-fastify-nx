import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { CursorPaginationDto } from '@nestjs-fastify-nx/contracts';
import { USER_STATUS, type UserStatusValue } from '@nestjs-fastify-nx/shared';

export class ListMembersFilterDto extends CursorPaginationDto {
  @ApiPropertyOptional({ description: 'Filter by organization membership role.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  role?: string;

  @ApiPropertyOptional({ enum: USER_STATUS, description: 'Filter by account status' })
  @IsOptional()
  @IsEnum(USER_STATUS)
  status?: UserStatusValue;

  @ApiPropertyOptional({ description: 'Search by name or email (case-insensitive)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class UserListItemResponseDto {
  @ApiProperty({
    description: 'User UUID v7 identifier.',
    example: '019dd1a5-9235-70db-8d57-54ef901d8185',
    format: 'uuid',
  })
  id!: string;

  @ApiProperty({ example: 'user@example.com', format: 'email' })
  email!: string;

  @ApiProperty({ description: 'Display name.', example: 'Jane Doe' })
  name!: string;

  @ApiProperty({ description: 'Organization membership role.', example: 'member' })
  role!: string;

  @ApiProperty({ enum: USER_STATUS, example: USER_STATUS.ACTIVE })
  status!: UserStatusValue;

  @ApiProperty({ example: '2026-04-30T22:28:27.356Z', format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ example: '2026-04-30T22:28:27.356Z', format: 'date-time' })
  updatedAt!: Date;
}
