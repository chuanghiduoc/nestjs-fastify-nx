import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MALWARE_SCAN_OUTCOME, type MalwareScanOutcome } from '../../domain/malware-scan-outcome';
import { STORED_FILE_STATUS, type StoredFileStatus } from '../../domain/stored-file-status';
import type { StoredFileResult } from '../../application/dto/stored-file-result';

export class StoredFileDto implements StoredFileResult {
  @ApiProperty({ description: 'Stored-file identifier used by delete operations.' })
  id!: string;

  @ApiProperty({
    enum: Object.values(STORED_FILE_STATUS),
    description: 'READY files can be downloaded; VERIFYING files are awaiting malware scanning.',
  })
  status!: StoredFileStatus;

  @ApiProperty({
    description: 'Storage key under which the file was persisted.',
    example: 'files/019dd1a5-9235-70db-8d57-54ef901d8185/019dd1a6-102a-7b25-a5a3-54b298b81864.png',
  })
  key!: string;

  @ApiPropertyOptional({
    description:
      'Signed download URL that expires. Present when the file is READY, except in the response of `POST /upload` and `POST /upload/batch`: read it from `GET /upload/{id}`.',
    example:
      'https://cdn.example.com/files/019dd1a5-9235-70db-8d57-54ef901d8185/019dd1a6-102a-7b25-a5a3-54b298b81864.png',
    format: 'uri',
  })
  url?: string;

  @ApiProperty({ description: 'Storage bucket the file landed in.', example: 'app-uploads' })
  bucket!: string;

  @ApiProperty({ description: 'Size in bytes.', example: 12345 })
  size!: number;

  @ApiPropertyOptional({
    enum: Object.values(MALWARE_SCAN_OUTCOME),
    description:
      'Present once verification has run. CLEAN means the scanner accepted the file; SKIPPED_TOO_LARGE means it was published without inspection because it exceeds the scanner size limit.',
  })
  scanOutcome?: MalwareScanOutcome;
}
