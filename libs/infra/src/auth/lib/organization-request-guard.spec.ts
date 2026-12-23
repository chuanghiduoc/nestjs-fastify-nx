import { organization } from 'better-auth/plugins';
import { describe, expect, it } from 'vitest';
import { ORGANIZATION_READS } from './organization-request-guard';

interface PluginEndpoint {
  readonly path?: string;
  readonly options: { readonly method?: string | readonly string[] };
}

const READS_THAT_THE_PLUGIN_LIMITS = {
  '/organization/get-active-member': 'the membership of the caller',
  '/organization/get-invitation': 'an invitation to the address of the caller',
  '/organization/get-role': 'ac:read',
  '/organization/list': 'the organizations of the caller',
  '/organization/list-invitations': 'invitation:create',
  '/organization/list-roles': 'ac:read',
  '/organization/list-team-members': 'a team of the caller',
  '/organization/list-user-invitations': 'invitations to the address of the caller',
  '/organization/list-user-teams': 'the teams of the caller',
};

describe('ORGANIZATION_READS', () => {
  it('names each read of the plugin that a member could use without the permission', () => {
    const { endpoints } = organization({
      teams: { enabled: true },
      dynamicAccessControl: { enabled: true },
    });
    const reads = (Object.values(endpoints) as PluginEndpoint[])
      .filter(({ options }) => [options.method].flat().includes('GET'))
      .map(({ path }) => path);

    expect(reads.sort()).toEqual(
      [...Object.keys(ORGANIZATION_READS), ...Object.keys(READS_THAT_THE_PLUGIN_LIMITS)].sort(),
    );
  });
});
