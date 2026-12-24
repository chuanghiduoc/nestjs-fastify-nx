import { defineResource } from './define-resource';

export const NOTIFICATION = defineResource({
  type: 'notification',
  actions: ['read', 'update'],
  scope: 'organization_self',
  roles: {
    member: ['read', 'update'],
    billing: ['read', 'update'],
    viewer: ['read', 'update'],
  },
});
