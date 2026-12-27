import type { PlatformRole, UserStatusValue } from '@nestjs-fastify-nx/shared';
import { Email } from '../value-objects/email.vo';

export enum UserRole {
  ADMIN = 'ADMIN',
  USER = 'USER',
}

export enum UserStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  BANNED = 'BANNED',
}

type AssertSameUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _roleParity: AssertSameUnion<`${UserRole}`, PlatformRole> = true;
const _statusParity: AssertSameUnion<`${UserStatus}`, UserStatusValue> = true;
void _roleParity;
void _statusParity;

interface UserProps {
  id: string;
  email: Email;
  name: string;
  role: UserRole;
  status: UserStatus;
  createdAt: Date;
  updatedAt: Date;
}

export class User {
  private constructor(private readonly props: UserProps) {}

  static reconstitute(raw: {
    id: string;
    email: string;
    name: string;
    role: UserRole;
    status: UserStatus;
    createdAt: Date;
    updatedAt: Date;
  }): User {
    return new User({
      ...raw,
      email: Email.fromPersistence(raw.email),
    });
  }

  get id(): string {
    return this.props.id;
  }
  get email(): Email {
    return this.props.email;
  }
  get name(): string {
    return this.props.name;
  }
  get role(): UserRole {
    return this.props.role;
  }
  get status(): UserStatus {
    return this.props.status;
  }
  get isActiveAdmin(): boolean {
    return this.role === UserRole.ADMIN && this.status === UserStatus.ACTIVE;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get updatedAt(): Date {
    return this.props.updatedAt;
  }
}
