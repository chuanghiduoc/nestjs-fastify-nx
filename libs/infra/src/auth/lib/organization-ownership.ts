import { APIError } from 'better-auth/api';
import { isOwnerRetainedViolation } from '@nestjs-fastify-nx/infra/database';
import type { PrismaClient } from '@nestjs-fastify-nx/infra/database';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';

export const OWNERSHIP_NOT_TRANSFERRED_MESSAGE =
  'Transfer ownership of every organization that still has other members before deleting this account';

export function ownershipNotTransferred(): APIError {
  return new APIError('CONFLICT', {
    code: ERROR_CODES.ORGANIZATION_OWNER_REQUIRED,
    message: OWNERSHIP_NOT_TRANSFERRED_MESSAGE,
  });
}

export function ownershipNotTransferredResponse(): Response {
  return Response.json(
    {
      code: ERROR_CODES.ORGANIZATION_OWNER_REQUIRED,
      message: OWNERSHIP_NOT_TRANSFERRED_MESSAGE,
    },
    { status: 409 },
  );
}

export async function releaseMemberships(prisma: PrismaClient, userId: string): Promise<void> {
  try {
    await prisma.member.deleteMany({ where: { userId } });
  } catch (error) {
    if (isOwnerRetainedViolation(error)) throw ownershipNotTransferred();
    throw error;
  }
}

export async function assertOwnershipTransferred(
  prisma: PrismaClient,
  userId: string,
): Promise<void> {
  const [row] = await prisma.$queryRaw<{ stranded: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
        FROM "members" AS owned
       WHERE owned."userId" = ${userId}::uuid
         AND 'owner' = ANY (parse_member_roles(owned."role"))
         AND EXISTS (
           SELECT 1
             FROM "members" AS other
            WHERE other."organizationId" = owned."organizationId"
              AND other."userId" <> owned."userId"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM "members" AS other
            WHERE other."organizationId" = owned."organizationId"
              AND other."userId" <> owned."userId"
              AND 'owner' = ANY (parse_member_roles(other."role"))
         )
    ) AS stranded`;
  if (row?.stranded) throw ownershipNotTransferred();
}
