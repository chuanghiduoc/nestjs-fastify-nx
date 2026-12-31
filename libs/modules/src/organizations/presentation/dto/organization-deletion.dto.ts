import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

const TOKEN_MAX_LENGTH = 200;

export class ConfirmOrganizationDeletionDto {
  @ApiProperty({ description: 'The `token` of the link in the confirmation email.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(TOKEN_MAX_LENGTH)
  token!: string;
}

export class OrganizationDeletionResponseDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'The organization is deleted by the first daily run after this time. Null when no deletion is scheduled.',
  })
  deleteAfter!: Date | null;
}
