const OWNER_RETAINED_CONSTRAINT = 'members_owner_retained';

type DriverConstraintRejection = {
  kind?: string;
  originalCode?: string;
  constraint?: { index?: string };
};

type ConstraintRejection = {
  cause?: DriverConstraintRejection;
  meta?: { driverAdapterError?: { cause?: DriverConstraintRejection } };
};

export function isOwnerRetainedViolation(error: unknown): boolean {
  const rejection = error as ConstraintRejection | null;
  if (rejection?.meta?.driverAdapterError?.cause?.constraint?.index === OWNER_RETAINED_CONSTRAINT) {
    return true;
  }
  const direct = rejection?.cause;
  return (
    error instanceof Error &&
    error.name === 'DriverAdapterError' &&
    direct?.kind === 'RestrictViolation' &&
    direct.originalCode === '23001' &&
    direct.constraint?.index === OWNER_RETAINED_CONSTRAINT
  );
}
