const OWNER_RETAINED_CONSTRAINT = 'members_owner_retained';

type ConstraintRejection = {
  meta?: { driverAdapterError?: { cause?: { constraint?: { index?: string } } } };
};

export function isOwnerRetainedViolation(error: unknown): boolean {
  const rejection = error as ConstraintRejection | null;
  return (
    rejection?.meta?.driverAdapterError?.cause?.constraint?.index === OWNER_RETAINED_CONSTRAINT
  );
}
