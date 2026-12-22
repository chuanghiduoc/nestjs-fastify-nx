import type { SelectSubset } from '../internal/prismaNamespace';
import type { FeatureFlagWhereInput } from './FeatureFlag';
import type { MemberFindManyArgs } from './Member';

export type OrganizationWhereInput = {
  id?: string;
  featureFlags?: { some?: FeatureFlagWhereInput; none?: FeatureFlagWhereInput };
};

export type OrganizationCountOutputTypeSelect = {
  members?: boolean;
  featureFlags?: boolean;
};

export type OrganizationSelect = {
  id?: boolean;
  members?: boolean | MemberFindManyArgs;
  featureFlags?: boolean | { select?: { id?: boolean } };
};

export type OrganizationInclude = {
  members?: boolean | MemberFindManyArgs;
  featureFlags?: boolean | { select?: { id?: boolean } };
  _count?: boolean | { select?: OrganizationCountOutputTypeSelect };
};

export type OrganizationFindManyArgs = {
  where?: OrganizationWhereInput;
  select?: OrganizationSelect;
  include?: OrganizationInclude;
};

export type OrganizationUpdateInput = {
  name?: string;
  featureFlags?: { deleteMany?: FeatureFlagWhereInput };
};

export type OrganizationUpdateArgs = {
  where: OrganizationWhereInput;
  data: OrganizationUpdateInput;
};

export interface OrganizationDelegate {
  findMany<T extends OrganizationFindManyArgs>(
    args?: SelectSubset<T, OrganizationFindManyArgs>,
  ): Promise<unknown[]>;
  update<T extends OrganizationUpdateArgs>(
    args: SelectSubset<T, OrganizationUpdateArgs>,
  ): Promise<unknown>;
}
