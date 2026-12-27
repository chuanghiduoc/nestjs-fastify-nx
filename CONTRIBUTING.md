# Contributing

## Prerequisites

- Docker with Compose v2+
- Node 26+ and pnpm 12+
- 2 GB of free disk

## Quick Start (5 minutes)

```bash
./scripts/gen-env.sh     # creates .env with generated secrets
./scripts/doctor.sh      # checks Docker, Node, ports and env vars
pnpm install
./scripts/build-dev.sh   # starts the stack: http://localhost:3000/docs
./scripts/teardown.sh    # stops it
```

For the services, the logins and the endpoints, read [Getting started](./docs/getting-started.md).

## Architecture in 60 Seconds

1. **Contexts** (`libs/modules/src/*`): business modules that never import each other.
2. **Composition** (`libs/composition/*`): features that need several contexts, such as `admin`.
3. **Platform** (`libs/infra/src/*`, `libs/core`): auth, database, messaging, observability.

**Key rule:** a feature that needs two contexts goes in composition. Lint enforces this. Read [docs/architecture.md](./docs/architecture.md).

## Adding a New Module (the Canonical Path)

```bash
pnpm gen:module payments   # creates libs/modules/src/payments
```

The generator prints the next steps: the Prisma model, its tenant policy and owner, the imports in the two app modules, and `pnpm codegen:full`. Follow [docs/creating-a-module.md](./docs/creating-a-module.md). For the schema change, read [Database Migrations](./docs/deployment.md#database-migrations).

## Daily Commands

| Task                       | Command                                                                                      |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| Hot-reload dev             | `./scripts/dev.sh [app]` (infra in Docker, app on host)                                      |
| Serve without the infra    | `pnpm nx serve api`                                                                          |
| Watch + rebuild            | `pnpm nx watch -p api -- pnpm nx run api:build`                                              |
| Follow the logs            | `docker compose --env-file .env -f docker/compose.yml -f docker/compose.dev.yml logs -f api` |
| Scaffold module            | `pnpm gen:module <name>`                                                                     |
| Scaffold composition       | `pnpm gen:composition <name>`                                                                |
| Remove module              | `pnpm rm:module <name>`                                                                      |
| Remove project             | `pnpm rm:project <name>`                                                                     |
| Unit specs of all contexts | `pnpm nx test modules`                                                                       |
| One behaviour suite        | `pnpm nx test modules -- <name>.integration` (Docker)                                        |
| All specs of one context   | `VITEST_LANE=all pnpm nx test modules -- src/<name>/` (Docker)                               |
| Affected unit tests        | `pnpm nx affected -t test`                                                                   |
| All unit tests             | `pnpm nx run-many --target=test --all`                                                       |
| Integration tests          | `pnpm nx run-many --target=test --parallel=2 --skip-nx-cache -- integration`                 |
| API E2E tests              | `pnpm nx run api:e2e --skip-nx-cache`                                                        |
| Lint                       | `pnpm nx affected -t lint`                                                                   |
| Rebuild the init migration | `pnpm db:fold-init`                                                                          |
| View DB                    | `pnpm db:studio`                                                                             |
| Seed DB                    | `pnpm db:seed`                                                                               |
| Regenerate the API client  | `pnpm codegen:full`                                                                          |
| Project graph              | `pnpm graph`                                                                                 |
| Clean cache                | `pnpm clean`                                                                                 |

## Code Standards

Read [docs/code-standards.md](./docs/code-standards.md). ESLint, Lefthook and CI enforce it.

## Pull Request Checklist

The commit hook runs lint, typecheck and a secret scan of the staged files. The push hook runs lint, typecheck, the workspace checks and a full secret scan. Neither runs tests or a build.

- [ ] `pnpm gate` passes. For a change in `apps/api/`, `pnpm nx run api:e2e` also passes
- [ ] A test exists for each change that [When to write a test](docs/code-standards.md#when-to-write-a-test) names, and for no other change
- [ ] For a changed endpoint, the API docs are updated and `pnpm codegen:full` has run
- [ ] A new permission reaches both authorization engines (the parity spec checks this)
- [ ] `CHANGELOG.md` is not edited: `nx release` owns it
- [ ] The code has no TODO
- [ ] The commit is conventional: `feat(scope): description`
- [ ] No large new dependency

## Troubleshooting

| Issue                 | Solution                                           |
| --------------------- | -------------------------------------------------- |
| Container won't start | `./scripts/doctor.sh`                              |
| Tests timeout         | `pnpm nx reset && pnpm install`, then test again   |
| Module not found      | `pnpm nx reset && pnpm nx sync`                    |
| Stale Nx cache        | `pnpm nx reset`                                    |
| Migration fails       | Correct the cause, then run `pnpm db:deploy` again |
| Outbox stuck          | [Runbook](./docs/runbook.md#1-outbox-stuck)        |

For more, read [Troubleshooting](./docs/troubleshooting.md) and the [Runbook](./docs/runbook.md). Ask questions in [GitHub Discussions](https://github.com/chuanghiduoc/nestjs-fastify-nx/discussions). Report a vulnerability as [SECURITY.md](./SECURITY.md) describes.

## Releasing

Run the **Version and Tag** workflow, open the pull request that its summary links to, and merge it from your own account. CI then publishes signed images to GHCR and does not deploy them. Read [Release Process](./docs/deployment.md#release-process).
