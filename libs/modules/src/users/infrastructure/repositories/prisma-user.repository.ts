import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { User, UserRole, UserStatus } from '../../domain/entities/user.entity';
import type { UserRepositoryPort } from '../../domain/ports/user-repository.port';

@Injectable()
export class PrismaUserRepository implements UserRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  // Primary (not dbRead) — /users/me reads immediately after sign-up; replica lag would return null.
  async findById(id: string): Promise<User | null> {
    const row = await this.prisma
      .writeTarget()
      .orm.public.User.where({ id })
      .select('id', 'name', 'email', 'role', 'status', 'createdAt', 'updatedAt')
      .first();
    return (
      row &&
      User.reconstitute({ ...row, role: row.role as UserRole, status: row.status as UserStatus })
    );
  }
}
