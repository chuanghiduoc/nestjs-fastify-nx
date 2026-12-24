import { defineResource } from './define-resource';

export const TERM = defineResource({
  type: 'term',
  actions: ['read', 'accept'],
  scope: 'global',
  roles: {
    member: ['read', 'accept'],
    billing: ['read', 'accept'],
    viewer: ['read', 'accept'],
  },
  nonMember: ['read', 'accept'],
});
