export const USER_DIRECTORY_PORT = Symbol('USER_DIRECTORY_PORT');

export interface UserIdentity {
  readonly name: string;
  readonly email: string;
}

export interface UserDirectoryPort {
  getIdentity(userId: string): Promise<UserIdentity>;
}
