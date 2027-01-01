interface OwnedRows {
  readonly model: string;
  readonly where: { field: string; value: string | Date; operator?: 'ne' | 'lt' }[];
}

export interface AccountStore {
  readonly adapter: {
    delete(rows: OwnedRows): Promise<void>;
    deleteMany(rows: OwnedRows): Promise<number>;
  };
  readonly internalAdapter: {
    updateUser(userId: string, changes: { twoFactorEnabled: boolean }): Promise<unknown>;
  };
}

interface VerifiedAccountStore {
  readonly adapter: Pick<AccountStore['adapter'], 'deleteMany'>;
  readonly internalAdapter: {
    findCredentialAccount(userId: string): Promise<{ createdAt: Date } | null | undefined>;
  };
}

export async function removeAccessBeforeProof(
  { adapter, internalAdapter }: VerifiedAccountStore,
  { userId, id: sessionId }: { readonly userId: string; readonly id: string },
): Promise<void> {
  const ownedByUser = { field: 'userId', value: userId };
  const password = await internalAdapter.findCredentialAccount(userId);
  if (password) {
    await adapter.deleteMany({
      model: 'account',
      where: [ownedByUser, { field: 'createdAt', value: password.createdAt, operator: 'lt' }],
    });
  }
  await adapter.deleteMany({
    model: 'session',
    where: [ownedByUser, { field: 'id', value: sessionId, operator: 'ne' }],
  });
}

export async function removeUnprovenAccess(
  { adapter, internalAdapter }: AccountStore,
  userId: string,
): Promise<void> {
  const ownedByUser = { field: 'userId', value: userId };
  await adapter.deleteMany({
    model: 'account',
    where: [ownedByUser, { field: 'providerId', value: 'credential', operator: 'ne' }],
  });
  await adapter.delete({ model: 'twoFactor', where: [ownedByUser] });
  await internalAdapter.updateUser(userId, { twoFactorEnabled: false });
}
