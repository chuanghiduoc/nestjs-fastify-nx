import {
  SCAN_START,
  type ReclaimableFile,
  type ScanPosition,
} from '../domain/ports/stored-file-maintenance-repository.port';

export function positionAfter(page: readonly ReclaimableFile[], limit: number): ScanPosition {
  const last = page.at(-1);
  return last && page.length === limit ? { at: last.updatedAt, id: last.id } : SCAN_START;
}
