import { SetMetadata } from '@nestjs/common';

export const ANY_SIGNED_IN_CALLER_KEY = 'anySignedInCaller';
export const AnySignedInCaller = () => SetMetadata(ANY_SIGNED_IN_CALLER_KEY, true);
