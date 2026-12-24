import { defineResource } from './define-resource';

export const AUDIT_LOG = defineResource({
  type: 'audit_log',
  actions: ['read'],
  scope: 'organization',
  roles: {},
});
