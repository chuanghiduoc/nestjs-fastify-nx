import { z } from 'zod';

const organizationIdentityPayloadSchema = z.object({
  name: z.string(),
  slug: z.string(),
});

const membershipPayloadSchema = z.object({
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

export const organizationRoleChangedPayloadSchema = z.object({
  role: z.string(),
  action: z.enum(['INSERT', 'UPDATE', 'DELETE']),
});
export type OrganizationRoleChangedPayload = z.infer<typeof organizationRoleChangedPayloadSchema>;

const teamPayloadSchema = z.object({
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

export const organizationInvitationCanceledPayloadSchema = z.object({
  invitationId: z.uuid(),
  email: z.string(),
  role: z.string().nullable(),
});
export type OrganizationInvitationCanceledPayload = z.infer<
  typeof organizationInvitationCanceledPayloadSchema
>;
