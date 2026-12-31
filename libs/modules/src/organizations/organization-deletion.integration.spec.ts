import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationModule } from '@nestjs-fastify-nx/infra/authorization';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { CancelOrganizationDeletionCommand } from './application/commands/cancel-organization-deletion';
import { ConfirmOrganizationDeletionCommand } from './application/commands/confirm-organization-deletion';
import { RequestOrganizationDeletionCommand } from './application/commands/request-organization-deletion';
import {
  ORGANIZATION_DELETION_DISPATCHER,
  type DeletionConfirmationMail,
} from './application/ports/organization-deletion.dispatcher';
import { GetOrganizationDeletionQuery } from './application/queries/get-organization-deletion';
import {
  organizationDeletionCanceledPayloadSchema,
  organizationDeletionScheduledPayloadSchema,
} from './contract';
import { OrganizationDeletionModule } from './organization-deletion.module';
import { ORG, ORGANIZATIONS, OTHER_ORG, OWNER, storeMember } from './testing/organization-rows';

const DAY_MS = 24 * 60 * 60 * 1000;
const SCHEDULED = 'organizations.deletion_scheduled';
const CANCELED = 'organizations.deletion_canceled';

describe('organization deletion', () => {
  const dispatch = vi.fn<(mail: DeletionConfirmationMail) => Promise<void>>();
  let harness: ModuleHarness<PrismaService>;
  let coOwner: string;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuthorizationModule, OrganizationDeletionModule],
      prisma: PrismaService,
      overrides: [{ provide: ORGANIZATION_DELETION_DISPATCHER, useValue: { dispatch } }],
    });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    dispatch.mockReset().mockResolvedValue(undefined);
    vi.stubEnv('ORGANIZATION_DELETION_GRACE_DAYS', '3');
    await harness.reset();
    await harness.owner.db.orm.public.Organization.createAll(ORGANIZATIONS);
    for (const organizationId of [ORG, OTHER_ORG])
      await storeMember(harness, { userId: OWNER, organizationId, role: SYSTEM_ROLES.OWNER });
    coOwner = (await storeMember(harness, { role: SYSTEM_ROLES.OWNER })).userId;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function request(userId = OWNER, organizationId = ORG): Promise<string> {
    const requester = { userId, name: 'Owner', email: 'owner@test.local' };
    await harness.inOrganization(organizationId, () =>
      harness.execute(new RequestOrganizationDeletionCommand(organizationId, requester, 'en')),
    );
    const mail = dispatch.mock.lastCall?.[0];
    if (!mail) throw new Error('no confirmation mail');
    return mail.token;
  }
  const confirm = (token: string, userId = OWNER, organizationId = ORG) =>
    harness.inOrganization(organizationId, () =>
      harness.execute(new ConfirmOrganizationDeletionCommand(organizationId, userId, token)),
    );
  const cancel = (userId = OWNER) =>
    harness.inOrganization(ORG, () =>
      harness.execute(new CancelOrganizationDeletionCommand(ORG, userId)),
    );
  const read = () =>
    harness.inOrganization(ORG, () => harness.query(new GetOrganizationDeletionQuery(ORG)));
  const stored = () =>
    harness.owner.db.orm.public.OrganizationDeletion.where({ organizationId: ORG }).first();
  const deletionEvents = async () =>
    (await harness.reportedEvents('organizations')).filter(({ eventType }) =>
      [SCHEDULED, CANCELED].includes(eventType),
    );

  it('mails a token, stores only its hash and schedules nothing', async () => {
    const token = await request();

    expect(dispatch.mock.calls).toEqual([
      [
        {
          recipient: { name: 'Owner', email: 'owner@test.local' },
          locale: 'en',
          organizationName: 'First',
          token,
          tokenValidHours: 24,
          graceDays: 3,
        },
      ],
    ]);
    expect(JSON.stringify(await stored())).not.toContain(token);
    expect(await read()).toEqual({ deleteAfter: null });
    expect(await deletionEvents()).toEqual([]);
  });

  it('schedules the deletion after the grace period and reports who confirmed it', async () => {
    const token = await request();
    const before = Date.now();

    const { deleteAfter } = await confirm(token);

    const start = (deleteAfter?.getTime() ?? 0) - 3 * DAY_MS;
    expect(start).toBeGreaterThanOrEqual(before);
    expect(start).toBeLessThanOrEqual(Date.now());
    expect(await read()).toEqual({ deleteAfter });
    const events = await deletionEvents();
    expect(events).toEqual([
      {
        eventType: SCHEDULED,
        aggregateId: ORG,
        organizationId: ORG,
        payload: { actorId: OWNER, deleteAfter: deleteAfter?.toISOString() },
      },
    ]);
    expect(organizationDeletionScheduledPayloadSchema.safeParse(events[0]?.payload).success).toBe(
      true,
    );
  });

  describe('refuses with one answer', () => {
    const cases: readonly [string, () => Promise<unknown>][] = [
      ['a wrong token', () => request().then(() => confirm('wrong'))],
      ['a token without a request', () => confirm('wrong')],
      [
        'an expired token',
        async () => {
          const token = await request();
          await harness.sql(
            `UPDATE organization_deletions SET "tokenExpiresAt" = now() - interval '1 second'`,
          );
          return confirm(token);
        },
      ],
      ['the token of another member', () => request().then((token) => confirm(token, coOwner))],
      [
        'the token of another organization',
        () => request().then((token) => confirm(token, OWNER, OTHER_ORG)),
      ],
      [
        'a used token',
        async () => {
          const token = await request();
          await confirm(token);
          return confirm(token);
        },
      ],
      [
        'a token that a later request replaced',
        async () => {
          const token = await request();
          await request();
          return confirm(token);
        },
      ],
      [
        'the token of a canceled request',
        async () => {
          const token = await request();
          await cancel();
          return confirm(token);
        },
      ],
    ];

    it.each(cases)('%s', async (_, attempt) => {
      const error = await attempt().then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(error).toMatchObject({
        kind: 'validation',
        code: 'organization_deletion_token_invalid',
        violations: [
          {
            path: 'token',
            code: 'organization_deletion_token_invalid',
            message: 'The confirmation link is not valid. Ask for a new one.',
          },
        ],
      });
    });
  });

  it('accepts a token one time when two confirmations run at the same time', async () => {
    const token = await request();
    let outcomes: Promise<PromiseSettledResult<unknown>[]> | undefined;

    await harness.owner.transaction(async () => {
      await harness.owner
        .writeTarget()
        .orm.public.OrganizationDeletion.where({ organizationId: ORG })
        .select('organizationId')
        .forUpdate()
        .all();
      outcomes = Promise.allSettled([confirm(token), confirm(token)]);
      await harness.untilLockWaits(2);
    });

    expect((await outcomes)?.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await deletionEvents()).toHaveLength(1);
  });

  it('refuses a new request while a deletion is scheduled and keeps its time', async () => {
    const { deleteAfter } = await confirm(await request());
    dispatch.mockClear();

    await expect(request(coOwner)).rejects.toMatchObject({
      kind: 'conflict',
      code: 'organization_deletion_scheduled',
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(await read()).toEqual({ deleteAfter });
  });

  it('tells the caller that the mail was not queued, and accepts a new request', async () => {
    const failure = new Error('queue down');
    dispatch.mockRejectedValueOnce(failure);

    await expect(request()).rejects.toBe(failure);

    await expect(confirm(await request())).resolves.toBeDefined();
  });

  describe('cancel', () => {
    it('lets another member stop a scheduled deletion and reports it one time', async () => {
      const { deleteAfter } = await confirm(await request());

      await cancel(coOwner);
      await cancel(coOwner);

      expect(await read()).toEqual({ deleteAfter: null });
      const canceled = (await deletionEvents()).filter(({ eventType }) => eventType === CANCELED);
      expect(canceled).toMatchObject([
        { payload: { actorId: coOwner, deleteAfter: deleteAfter?.toISOString() } },
      ]);
      expect(
        organizationDeletionCanceledPayloadSchema.safeParse(canceled[0]?.payload).success,
      ).toBe(true);
    });

    it('reports nothing for a request that is not confirmed', async () => {
      await request();

      await cancel();

      expect(await stored()).toBeNull();
      expect(await deletionEvents()).toEqual([]);
    });

    it('finds nothing when the purge deletes the organization first', async () => {
      await confirm(await request());

      await harness.loseRaceTo(
        () => harness.owner.writeTarget().orm.public.Organization.where({ id: ORG }).deleteFirst(),
        () => cancel(),
      );

      expect((await deletionEvents()).map(({ eventType }) => eventType)).toEqual([SCHEDULED]);
    });
  });

  it('keeps the schedule when the account of the requester is deleted', async () => {
    const { deleteAfter } = await confirm(await request());

    await harness.owner.db.orm.public.User.where({ id: OWNER }).deleteFirst();

    expect(await read()).toEqual({ deleteAfter });
    expect(await stored()).toMatchObject({ requesterId: null });
  });
});
