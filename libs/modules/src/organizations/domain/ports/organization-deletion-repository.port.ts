export const ORGANIZATION_DELETION_REPOSITORY = Symbol('ORGANIZATION_DELETION_REPOSITORY');

export interface DeletionRequest {
  readonly organizationId: string;
  readonly requesterId: string;
  readonly tokenHash: string;
  readonly tokenExpiresAt: Date;
}

export interface DeletionConfirmation {
  readonly organizationId: string;
  readonly requesterId: string;
  readonly tokenHash: string;
  readonly confirmedAt: Date;
  readonly deleteAfter: Date;
}

export interface MemberlessSchedule {
  readonly minAgeDays: number;
  readonly limit: number;
  readonly deleteAfter: Date;
}

export interface DueDeletion {
  readonly organizationId: string;
  readonly deleteAfter: Date;
}

export interface OrganizationDeletionRepositoryPort {
  requestUnlessScheduled(request: DeletionRequest): Promise<boolean>;
  confirm(confirmation: DeletionConfirmation): Promise<boolean>;
  findScheduledTime(organizationId: string): Promise<Date | null>;
  removeAndReturnScheduledTime(organizationId: string): Promise<Date | null>;
  scheduleMemberless(schedule: MemberlessSchedule): Promise<string[]>;
  findDue(limit: number, after?: DueDeletion): Promise<DueDeletion[]>;
  deleteOrganizationIfDue(organizationId: string): Promise<boolean>;
}
