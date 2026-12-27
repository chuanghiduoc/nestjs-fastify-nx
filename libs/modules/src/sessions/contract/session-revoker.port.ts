export const SESSION_REVOKER_PORT = Symbol('SESSION_REVOKER_PORT');

export interface SessionRevokerPort {
  revokeAll(userId: string): Promise<number>;
}
