import { defineResource } from './define-resource';

export const FEATURE_FLAG = defineResource({
  type: 'feature_flag',
  actions: ['read', 'manage'],
  scope: 'organization',
  roles: {
    member: ['read'],
    viewer: ['read'],
  },
});
