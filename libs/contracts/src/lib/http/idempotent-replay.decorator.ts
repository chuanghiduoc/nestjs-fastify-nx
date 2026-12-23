import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_REPLAY = {
  WITHHELD: 'withheld',
  DISABLED: 'disabled',
  FILE_BODY: 'file_body',
} as const;

export type IdempotentReplayPolicy = (typeof IDEMPOTENT_REPLAY)[keyof typeof IDEMPOTENT_REPLAY];

export const IDEMPOTENT_REPLAY_KEY = 'idempotent_replay';

export const IdempotentReplay = (policy: IdempotentReplayPolicy) =>
  SetMetadata(IDEMPOTENT_REPLAY_KEY, policy);
