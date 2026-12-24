export type ResourceScope = 'organization' | 'organization_self' | 'self' | 'global';

export type CatalogRole = 'member' | 'billing' | 'viewer';

export interface ResourceDefinition<
  TType extends string = string,
  TAction extends string = string,
> {
  // DO NOT rename — role definitions persisted in `organization_roles.permission` carry these exact
  // strings and outlive any deploy, so a rename is a data migration, not a refactor.
  readonly type: TType;
  readonly actions: readonly TAction[];
  readonly scope: ResourceScope;
  readonly roles: Readonly<Partial<Record<CatalogRole, readonly NoInfer<TAction>[]>>>;
  readonly resourceOwner?: readonly NoInfer<TAction>[];
  readonly nonMember?: readonly NoInfer<TAction>[];
}

export function defineResource<const TType extends string, const TAction extends string>(
  definition: ResourceDefinition<TType, TAction>,
): ResourceDefinition<TType, TAction> {
  return definition;
}
