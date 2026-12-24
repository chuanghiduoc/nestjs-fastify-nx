# Contributing

Welcome. This guide gets you from clone → first PR in under 30 minutes.

## Prerequisites

- Docker Desktop / Docker Engine with Compose v2+
- Node 24+, pnpm 11+
- Git with conventional commits awareness
- 2 GB free disk (for containers + node_modules)

## Quick Start (5 minutes)

```bash
# 1. Clone and bootstrap
./scripts/gen-env.sh             # creates .env and generates a real BETTER_AUTH_SECRET
./scripts/doctor.sh                # ✅ verifies Docker, Node, ports, env vars
pnpm install
./scripts/build-dev.sh             # 🚀 boots full dev stack

# 2. Access the API
open http://localhost:3000/docs
```

Check the logs in another terminal:

```bash
docker compose logs -f api
```

Stop the stack:

```bash
./scripts/teardown.sh
```

## Architecture in 60 Seconds

Three-layer design enforced by `@nx/enforce-module-boundaries`:

1. **Bounded Contexts** (`libs/modules/src/*`) — DDD modules that never import each other: `users`, `audit-log`, `upload`, `organizations`, `api-keys`, `notifications`, `feature-flags`, `terms`, `sessions`.
2. **Composition Layer** (`libs/composition/*`) — cross-context features that depend on modules. Example: `admin` dashboard.
3. **Platform Layer** (`libs/infra/src/*` folders, `libs/core/*`) — shared auth, database, messaging, observability. Used by everything above.

**Key Rule:** If you're adding a feature that needs two modules, put it in composition — never cross-import modules directly. Scope-level edges are enforced by `@nx/enforce-module-boundaries`; edges between folders inside `libs/modules/src/` and `libs/infra/src/` are separately enforced by the custom `libs-groups/no-cross-context-imports` rule (the infra group allows only its documented adapter DAG) — both must pass.

See [docs/architecture.md](./docs/architecture.md) for the full diagram.

## Adding a New Module (the Canonical Path)

### 1. Scaffold via generator

```bash
pnpm gen:module payments   # → libs/modules/src/payments (folder in the group; no install, no sync)
# equivalent: pnpm nx g @nestjs-fastify-nx/tools-generators:module --name=payments --directory=modules
```

### 2. Implement domain logic

- Aggregate roots in `<context>.entity.ts` (only when invariants demand it)
- Domain value objects in `*.vo.ts`
- Repository interfaces in `<context>-repository.port.ts`

### 3. Add CQRS operations

- Commands colocated with their handler in `<verb>-<context>.ts`
- Queries colocated with their handler the same way

### 4. Implement repositories

- Prisma adapter in `prisma-<context>.repository.ts`
- Behaviour suite of the context in `<context>.integration.spec.ts`. Read [Testing](docs/code-standards.md#testing)

### 5. Wire controllers

- REST endpoints in `<context>.controller.ts`, presentation DTOs in `<context>.dto.ts`

### 6. Export public API

- In `index.ts`, export only what consumers need

### 7. Add to AppModule

```typescript
import { PaymentsModule } from '@nestjs-fastify-nx/modules/payments';

@Module({
  imports: [PaymentsModule],
})
export class AppModule {}
```

### 8. Add Prisma model (if needed)

```bash
# Edit prisma/schema.prisma
pnpm db:migrate --create-only --name add-payments
# Move the SQL into prisma/migrations/20260501000000_init/migration.sql and delete the new folder.
# Read "Database Migrations" in docs/deployment.md.
```

### 9. Test the rules

Write a test only for a change that [When to write a test](docs/code-standards.md#when-to-write-a-test) names. The generator writes the first tests of the behaviour suite.

```bash
pnpm nx test modules                          # unit specs only
pnpm nx test modules -- payments.integration  # behaviour suite, Docker is necessary
```

Integration tests use real Postgres via Testcontainers (no mocks).

### 10. Verify boundaries

```bash
pnpm nx affected -t lint
```

Full walkthrough: [docs/creating-a-module.md](./docs/creating-a-module.md)

## Daily Commands

| Task                           | Command                                                                      |
| ------------------------------ | ---------------------------------------------------------------------------- |
| Hot-reload dev                 | `./scripts/dev.sh` (infra in Docker, app on host)                            |
| Start dev server               | `pnpm nx serve api`                                                          |
| Watch + rebuild                | `pnpm nx watch -p api -- pnpm nx run api:build`                              |
| Scaffold module                | `pnpm gen:module <name>`                                                     |
| Scaffold composition           | `pnpm gen:composition <name>`                                                |
| Remove folder module           | `pnpm rm:module <name>`                                                      |
| Remove a project               | `pnpm rm:project <name>`                                                     |
| Unit specs of all contexts     | `pnpm nx test modules`                                                       |
| Behaviour suite of one context | `pnpm nx test modules -- <name>.integration`                                 |
| Affected unit tests            | `pnpm nx affected -t test`                                                   |
| All unit tests                 | `pnpm nx run-many --target=test --all`                                       |
| Integration tests              | `pnpm nx run-many --target=test --parallel=2 --skip-nx-cache -- integration` |
| API E2E tests                  | `pnpm nx run api:e2e --skip-nx-cache`                                        |
| Check lint                     | `pnpm nx affected -t lint`                                                   |
| Create migration SQL           | `pnpm db:migrate --create-only --name add_field`                             |
| View DB                        | `pnpm db:studio`                                                             |
| Seed DB                        | `pnpm db:seed`                                                               |
| Codegen OpenAPI                | `pnpm codegen:full`                                                          |
| Inspect workspace              | `pnpm graph`                                                                 |
| Clean cache                    | `pnpm clean` (reset + wipe dist/tmp)                                         |
| Health check                   | `./scripts/doctor.sh`                                                        |

## Code Standards

Must follow: [docs/code-standards.md](./docs/code-standards.md)

Highlights:

- **Logging**: Use NestJS Logger via DI (Pino-backed)
- **No console.log** — structured JSON logs only
- **Error handling**: `DomainException` with a `kind` for domain violations; the transport maps it to RFC 9457
- **No JWT** — use session/cookie terminology instead
- **No DB mocks** — integration tests hit real Postgres via Testcontainers
- **DTOs**: one per shape; decorate with `@nestjs/swagger`
- **No TODOs in main** — ship clean

Enforced by ESLint + Lefthook + CI.

## Pull Request Checklist

> **Note:** the Lefthook pre-commit hook runs `lint-staged`, `typecheck` and a staged-only Gitleaks
> scan (fast). It does **not** run tests or build — Testcontainers-backed tests are too slow for
> every commit. Run the full gate yourself before pushing:
> `pnpm gate`. CI is the real enforcement
> point, but running it locally avoids a red PR.

- [ ] `pnpm gate` passes. For a change in `apps/api/`, `pnpm nx run api:e2e` also passes
- [ ] Each change that [When to write a test](docs/code-standards.md#when-to-write-a-test) names has a test, and the other changes add none
- [ ] API docs updated (if endpoints changed) — and `pnpm codegen:full` re-run so `libs/api-client` matches
- [ ] New permission added to `PERMISSIONS` reaches both authorization engines (parity spec is the check)
- [ ] CHANGELOG.md is not edited by hand — `nx release` owns it (see `docs/deployment.md`)
- [ ] No TODOs in code
- [ ] Conventional commit (`feat(scope): description`)
- [ ] Module boundary respected (no cross-context imports)
- [ ] No new large dependencies

## Troubleshooting

| Issue                 | Solution                                                |
| --------------------- | ------------------------------------------------------- |
| Container won't start | `./scripts/doctor.sh` — check Docker, ports, env vars   |
| Tests timeout         | `pnpm nx reset && pnpm install && pnpm nx test`         |
| Module not found      | `pnpm nx reset && pnpm nx sync`                         |
| Stale Nx cache        | `pnpm nx reset`                                         |
| Migration fails       | `pnpm prisma migrate resolve --rolled-back <name>`      |
| Outbox stuck          | See [docs/runbook.md](./docs/runbook.md#1-outbox-stuck) |

## Getting Help

- **Architecture** → [docs/architecture.md](./docs/architecture.md)
- **Environment / API** → [docs/environment.md](./docs/environment.md), `/docs` (Scalar API reference)
- **Operations** → [docs/runbook.md](./docs/runbook.md)
- **Known issues** → [docs/troubleshooting.md](./docs/troubleshooting.md)
- **Security** → [docs/security.md](./docs/security.md)
- **AI guidance** → [AGENTS.md](./AGENTS.md)
- **GitHub Discussions** → [github.com/chuanghiduoc/nestjs-fastify-nx/discussions](https://github.com/chuanghiduoc/nestjs-fastify-nx/discussions)

## Releasing

Releases are cut through the Nx Release workflows, not by pushing to `main` by hand:

1. Run the **version** workflow. It pushes a release branch (never `main`), and the job summary
   links to a prefilled release PR. Open that PR.
2. Merge the PR from your own account; the **tag-release** workflow tags the squashed commit and
   calls **release**.
3. `release` builds each image for `linux/amd64`, gates on a Trivy scan **before** pushing, then
   pushes to GHCR with SBOM + SLSA provenance and signs the digest with Cosign. It adds the tags
   only when both images passed.

The release **stops at a signed image on GHCR — it does not deploy.** Rollout is
deployment-specific and intentionally left out of CI; pull the published tag, run the migration
image against your database, then restart the services. `CHANGELOG.md` is generated by
`nx release` — never edit it by hand. See `docs/deployment.md`.

See `.github/workflows/release.yml` for details.
