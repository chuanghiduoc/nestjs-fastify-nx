import { defineResource } from './define-resource';

export const INVITATION = defineResource({
  type: 'invitation',
  actions: ['read', 'cancel'],
  scope: 'organization',
  roles: {},
});
