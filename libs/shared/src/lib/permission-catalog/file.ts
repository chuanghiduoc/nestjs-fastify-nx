import { defineResource } from './define-resource';

export const FILE = defineResource({
  type: 'file',
  actions: ['read', 'create', 'delete'],
  scope: 'organization',
  roles: {
    member: ['read', 'create', 'delete'],
    viewer: ['read'],
  },
  resourceOwner: ['read', 'delete'],
});
