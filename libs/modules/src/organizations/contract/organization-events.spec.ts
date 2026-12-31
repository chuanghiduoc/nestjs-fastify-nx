import { describe, expect, it } from 'vitest';
import { generateId } from '@nestjs-fastify-nx/shared';
import {
  organizationCreatedPayloadSchema,
  organizationDeletedPayloadSchema,
  organizationInvitationCanceledPayloadSchema,
  organizationMemberAddedPayloadSchema,
  organizationMemberRemovedPayloadSchema,
  organizationMemberRoleUpdatedPayloadSchema,
  organizationRoleChangedPayloadSchema,
  organizationTeamCreatedPayloadSchema,
  organizationTeamDeletedPayloadSchema,
  organizationTeamRenamedPayloadSchema,
} from './index';

const USER = generateId();
const TEAM = generateId();

describe('organization event payload schemas', () => {
  it.each([
    ['organizations.created', organizationCreatedPayloadSchema],
    ['organizations.deleted', organizationDeletedPayloadSchema],
  ])('%s accepts the name and slug its trigger emits', (_event, schema) => {
    expect(schema.safeParse({ name: 'Acme', slug: 'acme' }).success).toBe(true);
    expect(schema.safeParse({ name: 'Acme' }).success).toBe(false);
    expect(schema.safeParse({ slug: 'acme' }).success).toBe(false);
  });

  it.each([
    ['created', organizationCreatedPayloadSchema, { name: 'Acme', slug: 'acme' }],
    ['deleted', organizationDeletedPayloadSchema, { name: 'Acme', slug: 'acme' }],
    ['member_added', organizationMemberAddedPayloadSchema, { userId: USER, role: 'member' }],
    ['member_removed', organizationMemberRemovedPayloadSchema, { userId: USER, role: 'member' }],
    [
      'member_role_updated',
      organizationMemberRoleUpdatedPayloadSchema,
      { userId: USER, role: 'admin', oldRole: 'member' },
    ],
    ['role_changed', organizationRoleChangedPayloadSchema, { role: 'auditor', action: 'INSERT' }],
    ['team_created', organizationTeamCreatedPayloadSchema, { teamId: TEAM, name: 'Platform' }],
    [
      'team_renamed',
      organizationTeamRenamedPayloadSchema,
      { teamId: TEAM, name: 'Core', oldName: 'Platform' },
    ],
    ['team_deleted', organizationTeamDeletedPayloadSchema, { teamId: TEAM, name: 'Core' }],
    [
      'invitation_canceled',
      organizationInvitationCanceledPayloadSchema,
      { invitationId: TEAM, email: 'invitee@example.com', role: null },
    ],
  ])('organizations.%s keeps the actor and accepts an event without one', (_, schema, payload) => {
    expect(schema.parse(payload)).toEqual(payload);
    expect(schema.parse({ ...payload, actorId: USER })).toEqual({ ...payload, actorId: USER });
    expect(schema.safeParse({ ...payload, actorId: 'not-a-uuid' }).success).toBe(false);
  });

  it.each([
    ['organizations.member_added', organizationMemberAddedPayloadSchema],
    ['organizations.member_removed', organizationMemberRemovedPayloadSchema],
  ])('%s accepts the member id and role its trigger emits', (_event, schema) => {
    const userId = generateId();
    expect(schema.safeParse({ userId, role: 'member' }).success).toBe(true);
    expect(schema.safeParse({ userId }).success).toBe(false);
    expect(schema.safeParse({ role: 'member' }).success).toBe(false);
    expect(schema.safeParse({ userId: 'not-a-uuid', role: 'member' }).success).toBe(false);
  });

  it('organizations.member_role_updated requires the previous and the new role', () => {
    const userId = generateId();
    expect(
      organizationMemberRoleUpdatedPayloadSchema.safeParse({
        userId,
        oldRole: 'member',
        role: 'admin',
      }).success,
    ).toBe(true);
    expect(
      organizationMemberRoleUpdatedPayloadSchema.safeParse({ userId, role: 'admin' }).success,
    ).toBe(false);
  });

  it.each(['INSERT', 'UPDATE', 'DELETE'])(
    'organizations.role_changed accepts the %s action its trigger emits',
    (action) => {
      expect(
        organizationRoleChangedPayloadSchema.safeParse({ role: 'auditor', action }).success,
      ).toBe(true);
    },
  );

  it.each([
    ['organizations.team_created', organizationTeamCreatedPayloadSchema],
    ['organizations.team_deleted', organizationTeamDeletedPayloadSchema],
  ])('%s accepts the team id and name its trigger emits', (_event, schema) => {
    const teamId = generateId();
    expect(schema.safeParse({ teamId, name: 'Platform' }).success).toBe(true);
    expect(schema.safeParse({ teamId }).success).toBe(false);
  });

  it('organizations.team_renamed requires the previous and the new name', () => {
    const teamId = generateId();
    expect(
      organizationTeamRenamedPayloadSchema.safeParse({ teamId, oldName: 'Platform', name: 'Core' })
        .success,
    ).toBe(true);
    expect(organizationTeamRenamedPayloadSchema.safeParse({ teamId, name: 'Core' }).success).toBe(
      false,
    );
  });

  it('organizations.invitation_canceled accepts an invitation without a role', () => {
    const payload = { invitationId: generateId(), email: 'invitee@example.com' };
    expect(
      organizationInvitationCanceledPayloadSchema.safeParse({ ...payload, role: null }).success,
    ).toBe(true);
    expect(organizationInvitationCanceledPayloadSchema.safeParse(payload).success).toBe(false);
  });

  it('organizations.role_changed rejects a missing or unknown action', () => {
    expect(organizationRoleChangedPayloadSchema.safeParse({ role: 'auditor' }).success).toBe(false);
    expect(
      organizationRoleChangedPayloadSchema.safeParse({ role: 'auditor', action: 'TRUNCATE' })
        .success,
    ).toBe(false);
  });
});
