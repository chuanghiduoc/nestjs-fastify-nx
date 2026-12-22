import { Prisma } from '../generated/prisma/client';

const FOREIGN_KEY_VIOLATION = 'P2003';

type ConstraintRejection = {
  driverAdapterError?: { cause?: { constraint?: { index?: string } } };
};

export function isForeignKeyViolation(error: unknown, constraints: readonly string[]): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code !== FOREIGN_KEY_VIOLATION) return false;
  const constraint = (error.meta as ConstraintRejection | undefined)?.driverAdapterError?.cause
    ?.constraint?.index;
  return constraint !== undefined && constraints.includes(constraint);
}
