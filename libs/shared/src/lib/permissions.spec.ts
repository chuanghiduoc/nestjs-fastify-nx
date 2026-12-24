import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, PERMISSIONS, SYSTEM_ROLES, SYSTEM_ROLE_PERMISSIONS } from './permissions';

describe('permission catalog', () => {
  it('gives each permission of each resource a key of its own', () => {
    expect(Object.keys(PERMISSIONS)).toHaveLength(ALL_PERMISSIONS.length);
  });

  it('withholds only the deletion of the organization from an admin', () => {
    const admin = new Set(SYSTEM_ROLE_PERMISSIONS[SYSTEM_ROLES.ADMIN]);

    expect(ALL_PERMISSIONS.filter((permission) => !admin.has(permission))).toEqual([
      PERMISSIONS.ORGANIZATION_DELETE,
    ]);
  });
});
