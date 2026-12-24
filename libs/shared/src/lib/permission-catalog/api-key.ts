import { defineResource } from './define-resource';

export const API_KEY = defineResource({
  type: 'api_key',
  actions: ['read', 'create', 'revoke'],
  scope: 'organization',
  roles: {},
});
