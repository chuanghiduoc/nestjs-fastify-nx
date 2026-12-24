import { defineResource } from './define-resource';

export const MEMBER = defineResource({
  type: 'member',
  actions: ['read', 'invite', 'update', 'remove'],
  scope: 'organization',
  roles: {
    member: ['read'],
    billing: ['read'],
    viewer: ['read'],
  },
});
