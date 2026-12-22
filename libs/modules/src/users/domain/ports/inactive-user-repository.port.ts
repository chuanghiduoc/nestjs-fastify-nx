export const INACTIVE_USER_REPOSITORY = Symbol('INACTIVE_USER_REPOSITORY');

export interface InactiveUsersQuery {
  readonly changedBefore: Date;
  readonly afterId?: string;
  readonly limit: number;
}

export type InactiveUserDeletion =
  { readonly outcome: 'deleted'; readonly count: number } | { readonly outcome: 'refused' };

export interface InactiveUserRepositoryPort {
  findInactiveIds(query: InactiveUsersQuery): Promise<string[]>;
  deleteInactive(ids: readonly string[], changedBefore: Date): Promise<InactiveUserDeletion>;
}
