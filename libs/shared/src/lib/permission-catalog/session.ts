import { defineResource } from './define-resource';

export const SESSION = defineResource({
  type: 'session',
  actions: ['read', 'revoke'],
  scope: 'self',
  roles: {
    member: ['read', 'revoke'],
    billing: ['read', 'revoke'],
    viewer: ['read', 'revoke'],
  },
  nonMember: ['read', 'revoke'],
});
