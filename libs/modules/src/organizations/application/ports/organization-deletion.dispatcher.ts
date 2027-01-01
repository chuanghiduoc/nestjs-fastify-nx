export const ORGANIZATION_DELETION_DISPATCHER = Symbol('ORGANIZATION_DELETION_DISPATCHER');

export interface DeletionConfirmationMail {
  readonly recipient: { readonly name: string; readonly email: string };
  readonly locale: string;
  readonly organizationName: string;
  readonly token: string;
  readonly tokenValidHours: number;
  readonly graceDays: number;
}

export interface OrganizationDeletionDispatcher {
  dispatch(mail: DeletionConfirmationMail): Promise<void>;
}
