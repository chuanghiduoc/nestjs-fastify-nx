import type { MalwareScanOutcome } from '../../domain/malware-scan-outcome';
import type { StoredFileStatus } from '../../domain/stored-file-status';

export interface StoredFileResult {
  readonly id: string;
  readonly status: StoredFileStatus;
  readonly key: string;
  readonly bucket: string;
  readonly size: number;
  readonly url?: string;
  readonly scanOutcome?: MalwareScanOutcome;
}
