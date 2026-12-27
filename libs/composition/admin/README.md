# composition-admin

Admin routes that dispatch to the handlers of several contexts. It owns no data and no business rule: such a
rule belongs in the owning context.

- `AdminUsersController` lists the members of the active organization. It uses the `member:read` permission,
  never `@Roles('ADMIN')`.
- Bull Board is not here. It needs raw Fastify plugins, so it is in `apps/api/src/common/bull-board/`.
