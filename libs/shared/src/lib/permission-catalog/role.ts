import { defineResource } from './define-resource';

export const ROLE = defineResource({
  type: 'role',
  actions: ['read', 'create', 'update', 'delete'],
  scope: 'organization',
  roles: {},
});
