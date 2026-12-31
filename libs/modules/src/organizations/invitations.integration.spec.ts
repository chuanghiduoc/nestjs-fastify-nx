import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthorizationModule } from '@nestjs-fastify-nx/infra/authorization';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { UsersModule } from '../users/users.module';
import { CancelInvitationCommand } from './application/commands/cancel-invitation';
import {
  ListInvitationsQuery,
  type ListInvitationsFilters,
} from './application/queries/list-invitations';
import { OrganizationsModule } from './organizations.module';
import {
  ORG,
  ORGANIZATIONS,
  OTHER_ORG,
  OWNER,
  storeOwner,
  WITHOUT_EMAIL_QUEUE,
} from './testing/organization-rows';

const MINUTE_MS = 60_000;

describe('invitations', () => {
  let harness: ModuleHarness<PrismaService>;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuthorizationModule, UsersModule, OrganizationsModule],
      prisma: PrismaService,
      overrides: [WITHOUT_EMAIL_QUEUE],
    });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    await harness.reset();
    await harness.owner.db.orm.public.Organization.createAll(ORGANIZATIONS);
    await storeOwner(harness);
  });

  interface InvitationRow {
    readonly organizationId?: string;
    readonly email?: string;
    readonly status?: string;
    readonly expiresAt?: Date;
    readonly createdAt?: Date;
  }
  async function seedInvitation(values: InvitationRow = {}): Promise<string> {
    const id = generateId();
    await harness.owner.db.orm.public.Invitation.create({
      id,
      organizationId: ORG,
      inviterId: OWNER,
      email: `${id}@test.local`,
      role: 'member',
      expiresAt: new Date(Date.now() + MINUTE_MS),
      ...values,
    });
    return id;
  }
  const list = (filters: ListInvitationsFilters = {}, limit = 10) =>
    harness.query(new ListInvitationsQuery(ORG, limit, filters));
  const cancel = (id: string) => harness.execute(new CancelInvitationCommand(ORG, id));
  const statusOf = async (id: string) =>
    (await harness.owner.db.orm.public.Invitation.where({ id }).firstOrThrow()).status;

  describe('list', () => {
    it('returns the invitations of the organization', async () => {
      const id = await seedInvitation({ email: 'guest@test.local' });
      await seedInvitation({ organizationId: OTHER_ORG });

      const { data } = await list();

      expect(data).toEqual([
        {
          id,
          email: 'guest@test.local',
          role: 'member',
          teamId: null,
          status: 'pending',
          expiresAt: expect.any(Date),
          inviterId: OWNER,
          createdAt: expect.any(Date),
        },
      ]);
    });

    it('continues after the cursor when invitations have the same time', async () => {
      const createdAt = new Date('2026-07-01');
      const ids = [
        await seedInvitation({ createdAt }),
        await seedInvitation({ createdAt }),
        await seedInvitation({ createdAt }),
      ];

      const first = await list({}, 2);
      const second = await list({ startingAfter: first.lastCursor ?? undefined }, 2);

      expect(first).toMatchObject({ hasMore: true, data: [{ id: ids[2] }, { id: ids[1] }] });
      expect(second).toMatchObject({ hasMore: false, data: [{ id: ids[0] }] });
    });

    it('shows as pending only what a person can still accept', async () => {
      const open = await seedInvitation();
      await seedInvitation({ expiresAt: new Date(Date.now() - MINUTE_MS) });
      const accepted = await seedInvitation({ status: 'accepted' });

      expect((await list({ status: 'pending' })).data).toMatchObject([{ id: open }]);
      expect((await list({ status: 'accepted' })).data).toMatchObject([{ id: accepted }]);
      expect((await list()).data).toHaveLength(3);
    });

    it('finds an email address in any case', async () => {
      const id = await seedInvitation({ email: 'guest@test.local' });
      await seedInvitation();

      expect((await list({ email: 'Guest@Test.local' })).data).toMatchObject([{ id }]);
    });

    it('rejects a malformed cursor', async () => {
      await expect(list({ startingAfter: '!!!' })).rejects.toMatchObject({
        kind: 'malformed',
        code: 'invalid_cursor',
      });
    });
  });

  describe('cancel', () => {
    it('cancels a pending invitation one time', async () => {
      const id = await seedInvitation();

      await cancel(id);

      expect(await statusOf(id)).toBe('canceled');
      await expect(cancel(id)).rejects.toMatchObject({
        kind: 'conflict',
        code: 'invitation_not_pending',
      });
    });

    it('reports who canceled it', async () => {
      const id = await seedInvitation();

      await harness.asUser(OWNER, () => cancel(id));

      expect((await harness.reportedEvents('organizations')).at(-1)).toMatchObject({
        eventType: DOMAIN_EVENTS.ORGANIZATIONS_INVITATION_CANCELED,
        payload: { invitationId: id, actorId: OWNER },
      });
    });

    it('keeps an accepted invitation', async () => {
      const id = await seedInvitation({ status: 'accepted' });

      await expect(cancel(id)).rejects.toMatchObject({ code: 'invitation_not_pending' });
      expect(await statusOf(id)).toBe('accepted');
    });

    it('answers not_found for an invitation of another organization', async () => {
      const id = await seedInvitation({ organizationId: OTHER_ORG });

      await expect(cancel(id)).rejects.toMatchObject({
        kind: 'not_found',
        code: 'invitation_not_found',
      });
      expect(await statusOf(id)).toBe('pending');
    });
  });
});
