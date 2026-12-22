import { decodeCursor, type DecodedCursor } from '@nestjs-fastify-nx/shared';
import { DomainException, type DomainExceptionOptions } from '../errors/domain.exception';

export function decodeStartingAfter(
  raw: string | undefined,
  refusal: DomainExceptionOptions,
): DecodedCursor | undefined {
  if (!raw) return undefined;
  const decoded = decodeCursor(raw);
  if (!decoded) throw new DomainException(refusal);
  return decoded;
}
