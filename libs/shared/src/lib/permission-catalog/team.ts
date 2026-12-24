import { defineResource } from './define-resource';

export const TEAM = defineResource({
  type: 'team',
  actions: ['read', 'create', 'update', 'delete'],
  scope: 'organization',
  roles: {
    member: ['read'],
    viewer: ['read'],
  },
});
