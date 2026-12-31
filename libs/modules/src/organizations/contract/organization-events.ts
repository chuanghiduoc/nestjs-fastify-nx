import { z } from 'zod';

const actedPayloadSchema = z.object({
  actorId: z.uuid().optional(),
});

const organizationIdentityPayloadSchema = actedPayloadSchema.extend({
  name: z.string(),
  slug: z.string(),
});

const membershipPayloadSchema = actedPayloadSchema.extend({
  userId: z.uuid(),
  role: z.string(),
});

export const organizationCreatedPayloadSchema = organizationIdentityPayloadSchema;
export type OrganizationCreatedPayload = z.infer<typeof organizationCreatedPayloadSchema>;

export const organizationDeletedPayloadSchema = organizationIdentityPayloadSchema;
export type OrganizationDeletedPayload = z.infer<typeof organizationDeletedPayloadSchema>;

export const organizationMemberAddedPayloadSchema = membershipPayloadSchema;
export type OrganizationMemberAddedPayload = z.infer<typeof organizationMemberAddedPayloadSchema>;

export const organizationMemberRemovedPayloadSchema = membershipPayloadSchema;
export type OrganizationMemberRemovedPayload = z.infer<
  typeof organizationMemberRemovedPayloadSchema
>;

export const organizationMemberRoleUpdatedPayloadSchema = membershipPayloadSchema.extend({
  oldRole: z.string(),
});
export type OrganizationMemberRoleUpdatedPayload = z.infer<
  typeof organizationMemberRoleUpdatedPayloadSchema
>;

export const organizationRoleChangedPayloadSchema = actedPayloadSchema.extend({
  role: z.string(),
  action: z.enum(['INSERT', 'UPDATE', 'DELETE']),
  previousRole: z.string().optional(),
  permissions: z.string().optional(),
  previousPermissions: z.string().optional(),
});
export type OrganizationRoleChangedPayload = z.infer<typeof organizationRoleChangedPayloadSchema>;

const teamPayloadSchema = actedPayloadSchema.extend({
  teamId: z.uuid(),
  name: z.string(),
});

export const organizationTeamCreatedPayloadSchema = teamPayloadSchema;
export type OrganizationTeamCreatedPayload = z.infer<typeof organizationTeamCreatedPayloadSchema>;

export const organizationTeamRenamedPayloadSchema = teamPayloadSchema.extend({
  oldName: z.string(),
});
export type OrganizationTeamRenamedPayload = z.infer<typeof organizationTeamRenamedPayloadSchema>;

export const organizationTeamDeletedPayloadSchema = teamPayloadSchema;
export type OrganizationTeamDeletedPayload = z.infer<typeof organizationTeamDeletedPayloadSchema>;

export const organizationDeletionScheduledPayloadSchema = actedPayloadSchema.extend({
  deleteAfter: z.iso.datetime(),
});
export type OrganizationDeletionScheduledPayload = z.infer<
  typeof organizationDeletionScheduledPayloadSchema
>;

export const organizationDeletionCanceledPayloadSchema = z.object({
  actorId: z.uuid(),
  deleteAfter: z.iso.datetime(),
});
export type OrganizationDeletionCanceledPayload = z.infer<
  typeof organizationDeletionCanceledPayloadSchema
>;

export const organizationInvitationCanceledPayloadSchema = actedPayloadSchema.extend({
  invitationId: z.uuid(),
  email: z.string(),
  role: z.string().nullable(),
});
export type OrganizationInvitationCanceledPayload = z.infer<
  typeof organizationInvitationCanceledPayloadSchema
>;
