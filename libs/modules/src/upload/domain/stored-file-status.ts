export const STORED_FILE_STATUS = {
  FINALIZING: 'FINALIZING',
  VERIFYING: 'VERIFYING',
  READY: 'READY',
  REJECTED: 'REJECTED',
} as const;

export type StoredFileStatus = (typeof STORED_FILE_STATUS)[keyof typeof STORED_FILE_STATUS];

export const STORED_FILE_TRANSITIONS = {
  FINALIZING: ['FINALIZING', 'VERIFYING', 'READY', 'REJECTED'],
  VERIFYING: ['READY', 'REJECTED'],
  READY: [],
  REJECTED: [],
} as const satisfies Record<StoredFileStatus, readonly StoredFileStatus[]>;

export type NextStoredFileStatus<From extends StoredFileStatus> =
  (typeof STORED_FILE_TRANSITIONS)[From][number];
