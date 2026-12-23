import { paginateNewestFirst, parseMemberRoles } from '@nestjs-fastify-nx/shared';
import { OrganizationRole } from '../domain/entities/organization-role.entity';
import { Team } from '../domain/entities/team.entity';
import type {
  OrganizationRoleRepositoryPort,
  RoleDeletionOutcome,
  RoleUpdateOutcome,
} from '../domain/ports/organization-role-repository.port';
import type {
  FindTeamsCursorOptions,
  FindTeamsCursorResult,
  TeamRepositoryPort,
  TeamUpdateOutcome,
  TeamWithMemberCount,
} from '../domain/ports/team-repository.port';
import type {
  FindInvitationsCursorOptions,
  FindInvitationsCursorResult,
  InvitationRecord,
  InvitationRepositoryPort,
} from '../domain/ports/invitation-repository.port';
import type {
  FindMembersCursorOptions,
  FindMembersCursorResult,
  MemberRecord,
  MemberRepositoryPort,
} from '../domain/ports/member-repository.port';
import type {
  OrganizationRepositoryPort,
  OrganizationSummary,
} from '../domain/ports/organization-repository.port';

const MS_PER_DAY = 86_400_000;

export class InMemoryMemberRepository implements MemberRepositoryPort {
  private readonly members = new Map<string, MemberRecord[]>();

  seed(organizationId: string, member: MemberRecord): void {
    this.members.set(organizationId, [...(this.members.get(organizationId) ?? []), member]);
  }

  findAllCursor(options: FindMembersCursorOptions): Promise<FindMembersCursorResult> {
    const { organizationId, startingAfter, limit, role, status, search } = options;
    const needle = search?.toLowerCase() ?? '';
    const matching = (this.members.get(organizationId) ?? [])
      .filter((member) => !role || parseMemberRoles(member.role).includes(role))
      .filter((member) => !status || member.status === status)
      .filter(({ email, name }) => `${email}\n${name}`.toLowerCase().includes(needle))
      .map((member) => ({ ...member.membership, member }));
    const { items, hasMore } = paginateNewestFirst(matching, { startingAfter, limit });
    return Promise.resolve({ items: items.map(({ member }) => member), hasMore });
  }
}

export class InMemoryOrganizationRoleRepository implements OrganizationRoleRepositoryPort {
  private readonly roles = new Map<string, OrganizationRole>();
  private readonly holders = new Map<string, number>();

  private key(organizationId: string, role: string): string {
    return `${organizationId}::${role}`;
  }

  setHolders(organizationId: string, role: string, count: number): void {
    this.holders.set(this.key(organizationId, role), count);
  }

  findAll(organizationId: string): Promise<OrganizationRole[]> {
    return Promise.resolve(
      [...this.roles.values()].filter((role) => role.organizationId === organizationId),
    );
  }

  findByName(organizationId: string, role: string): Promise<OrganizationRole | null> {
    return Promise.resolve(this.roles.get(this.key(organizationId, role)) ?? null);
  }

  create(role: OrganizationRole): Promise<void> {
    this.roles.set(this.key(role.organizationId, role.role), role);
    return Promise.resolve();
  }

  update(role: OrganizationRole): Promise<RoleUpdateOutcome> {
    const key = this.key(role.organizationId, role.role);
    const stored = this.roles.get(key);
    if (!stored) return Promise.resolve('not_found');
    if (stored.id !== role.id || stored.version !== role.version) return Promise.resolve('stale');

    this.roles.set(
      key,
      OrganizationRole.reconstitute({
        id: stored.id,
        organizationId: stored.organizationId,
        role: stored.role,
        permissions: role.permissions,
        createdAt: stored.createdAt,
        updatedAt: role.updatedAt,
        version: stored.version + 1,
      }),
    );
    return Promise.resolve('updated');
  }

  deleteUnlessHeld(organizationId: string, role: string): Promise<RoleDeletionOutcome> {
    const key = this.key(organizationId, role);
    if (!this.roles.has(key)) return Promise.resolve('not_found');
    if ((this.holders.get(key) ?? 0) > 0) return Promise.resolve('in_use');
    this.roles.delete(key);
    return Promise.resolve('deleted');
  }
}

export class InMemoryTeamRepository implements TeamRepositoryPort {
  private readonly teams = new Map<string, TeamWithMemberCount>();

  seed(team: Team, memberCount = 0): void {
    this.teams.set(team.id, Object.assign(team, { memberCount }));
  }

  findAllCursor(options: FindTeamsCursorOptions): Promise<FindTeamsCursorResult> {
    const matching = [...this.teams.values()]
      .filter((team) => team.organizationId === options.organizationId)
      .filter((team) =>
        options.search ? team.name.toLowerCase().includes(options.search.toLowerCase()) : true,
      );

    return Promise.resolve(
      paginateNewestFirst(matching, { startingAfter: options.startingAfter, limit: options.limit }),
    );
  }

  findById(organizationId: string, id: string): Promise<TeamWithMemberCount | null> {
    const team = this.teams.get(id);
    return Promise.resolve(team && team.organizationId === organizationId ? team : null);
  }

  create(team: Team): Promise<void> {
    this.seed(team);
    return Promise.resolve();
  }

  update(team: Team): Promise<TeamUpdateOutcome> {
    const existing = this.teams.get(team.id);
    if (!existing || existing.organizationId !== team.organizationId) {
      return Promise.resolve('not_found');
    }
    if (existing.version !== team.version) return Promise.resolve('stale');

    const renamed = Team.reconstitute({
      id: existing.id,
      organizationId: existing.organizationId,
      name: team.name,
      createdAt: existing.createdAt,
      updatedAt: team.updatedAt,
      version: existing.version + 1,
    });
    this.teams.set(team.id, Object.assign(renamed, { memberCount: existing.memberCount }));
    return Promise.resolve('updated');
  }

  delete(organizationId: string, id: string): Promise<boolean> {
    const team = this.teams.get(id);
    if (!team || team.organizationId !== organizationId) return Promise.resolve(false);
    return Promise.resolve(this.teams.delete(id));
  }
}

export class InMemoryInvitationRepository implements InvitationRepositoryPort {
  private readonly invitations = new Map<string, InvitationRecord>();

  seed(invitation: InvitationRecord): void {
    this.invitations.set(invitation.id, invitation);
  }

  findAllCursor(options: FindInvitationsCursorOptions): Promise<FindInvitationsCursorResult> {
    const now = new Date();
    const matching = [...this.invitations.values()]
      .filter((invitation) => invitation.organizationId === options.organizationId)
      .filter((invitation) => (options.status ? invitation.status === options.status : true))
      .filter((invitation) =>
        options.status === 'pending' ? invitation.expiresAt.getTime() > now.getTime() : true,
      )
      .filter((invitation) =>
        options.email ? invitation.email === options.email.toLowerCase() : true,
      );

    return Promise.resolve(
      paginateNewestFirst(matching, { startingAfter: options.startingAfter, limit: options.limit }),
    );
  }

  findById(organizationId: string, id: string): Promise<InvitationRecord | null> {
    const invitation = this.invitations.get(id);
    return Promise.resolve(
      invitation && invitation.organizationId === organizationId ? invitation : null,
    );
  }

  async cancelPending(organizationId: string, id: string): Promise<boolean> {
    const invitation = await this.findById(organizationId, id);
    if (!invitation || invitation.status !== 'pending') return false;
    this.invitations.set(id, { ...invitation, status: 'canceled' });
    return true;
  }

  deleteExpired(retentionDays: number, limit: number): Promise<number> {
    const cutoff = Date.now() - retentionDays * MS_PER_DAY;
    const expired = [...this.invitations.values()]
      .filter((invitation) => invitation.expiresAt.getTime() < cutoff)
      .slice(0, limit);
    expired.forEach(({ id }) => this.invitations.delete(id));
    return Promise.resolve(expired.length);
  }
}

export class InMemoryOrganizationRepository implements OrganizationRepositoryPort {
  private readonly organizations = new Map<string, OrganizationSummary>();

  seed(summary: OrganizationSummary): void {
    this.organizations.set(summary.id, summary);
  }

  findSummary(organizationId: string): Promise<OrganizationSummary | null> {
    return Promise.resolve(this.organizations.get(organizationId) ?? null);
  }

  deleteMemberless(minAgeDays: number, limit: number): Promise<number> {
    const cutoff = Date.now() - minAgeDays * MS_PER_DAY;
    const abandoned = [...this.organizations.values()]
      .filter(({ memberCount, createdAt }) => memberCount === 0 && createdAt.getTime() < cutoff)
      .slice(0, limit);
    abandoned.forEach(({ id }) => this.organizations.delete(id));
    return Promise.resolve(abandoned.length);
  }
}
