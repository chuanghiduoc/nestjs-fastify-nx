import { defineResource } from './define-resource';

export const ORGANIZATION = defineResource({
  type: 'organization',
  actions: ['read', 'update', 'delete'],
  scope: 'organization',
  roles: {
    member: ['read'],
    billing: ['read'],
    viewer: ['read'],
  },
});
