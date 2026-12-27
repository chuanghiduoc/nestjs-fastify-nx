<div align="center">
  <img src="docs/assets/banner.webp" alt="nestjs-fastify-nx" width="100%" />
</div>

<h1 align="center">nestjs-fastify-nx</h1>

<p align="center">
  <strong>A NestJS backend for multi-tenant SaaS, with organizations, permissions and tenant isolation already built.</strong>
</p>

<p align="center">
  <a href="https://github.com/chuanghiduoc/nestjs-fastify-nx/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/chuanghiduoc/nestjs-fastify-nx/ci.yml?branch=main&label=CI&logo=github&style=flat-square" /></a>
  <a href="https://github.com/chuanghiduoc/nestjs-fastify-nx/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/chuanghiduoc/nestjs-fastify-nx?sort=semver&label=release&style=flat-square" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/github/license/chuanghiduoc/nestjs-fastify-nx?style=flat-square" /></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-you-get">What you get</a> ·
  <a href="#is-it-for-you">Is it for you?</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#documentation">Documentation</a>
</p>

NestJS 12, Fastify, Prisma 8, PostgreSQL 19, Redis, BullMQ and Better Auth, in one Nx monorepo.

![API reference of the running stack](docs/assets/api-docs.png)

## Quick start

You need only Docker. On Windows, run the scripts in Git Bash or WSL.

```bash
git clone https://github.com/chuanghiduoc/nestjs-fastify-nx.git && cd nestjs-fastify-nx
./scripts/gen-env.sh
./scripts/build-dev.sh --lite
```

The API reference is at <http://localhost:3000/docs>. The stack uses about 1 GB of RAM when idle. `--lite` runs one Redis and keeps files on disk. Without it, you get two Redis and an S3 server, as in production.

### Try it

Sign up. The account gets its own organization:

```bash
curl -c cookies.txt http://localhost:3000/api/auth/sign-up/email \
  -H 'content-type: application/json' \
  -d '{"name":"Ada","email":"ada@example.com","password":"correct-horse-battery"}'

curl -b cookies.txt http://localhost:3000/api/v1/organizations/current
```

Create a role for the organization, wait a few seconds, then read the audit log:

```bash
curl -b cookies.txt http://localhost:3000/api/v1/organizations/current/roles \
  -H 'content-type: application/json' \
  -d '{"role":"support","permissions":["notification:read"]}'

curl -b cookies.txt http://localhost:3000/api/v1/audit-logs
```

The welcome email is in Mailpit at <http://localhost:8025>. Sign up a second account, and it sees only its own audit log.

### Write code

Install Node.js 26 and pnpm 12, then start the API with hot reload:

```bash
./scripts/teardown.sh --keep-volumes
pnpm install
./scripts/dev.sh api
```

## What you get

**For your customers**

- Sign-up, sign-in, password reset, email verification and two-factor sign-in with an authenticator app. Google, GitHub and Facebook sign-in start when you set their keys.
- Organizations with teams, invitations and custom roles.
- API keys that can never do more than the person who made them.
- File uploads to S3 or to a local disk, in-app notifications, feature flags, legal terms, and a list of devices to sign out.
- An audit log for each organization, and a ban that ends each session of a user.

**For your team**

- REST with OpenAPI, GraphQL and Socket.IO in one API, and a generated TypeScript client.
- `pnpm gen:module <name>` writes a new module with its permissions and an integration test.
- One error format (RFC 9457) with stable codes.
- Lint rules that stop a module when it imports another module or reads its tables.
- Tests that use real PostgreSQL and Redis.

**For production**

- PostgreSQL row-level security separates the tenants for files, notifications, feature flags and audit logs. A missing `WHERE` does not show the data of another tenant.
- Domain events commit in the same transaction as the data, so a crash does not lose them.
- OpenTelemetry, Prometheus and Sentry, off until you enable them.
- Releases publish only after a vulnerability scan, and the images are signed.

## Is it for you?

**Yes**, if you build a product that many companies share, and you want to start from the parts that are hard to add later.

**Maybe not**, if you need:

- a small CRUD API. This repository has four apps, strict module rules and row-level security, and you must learn them first. The [NestJS CLI](https://docs.nestjs.com/cli/overview) is a better start.
- a frontend or billing. They are not included.
- MongoDB or MySQL. The isolation depends on PostgreSQL.

## How it works

```mermaid
flowchart LR
  client([Client]) --> api
  api -->|data and event,<br/>one transaction| pg[(PostgreSQL)]
  pg -->|outbox| scheduler
  scheduler -->|jobs| redis[(Redis)]
  redis --> worker
  worker --> mail([Email])
```

| App         | Work                                         |
| ----------- | -------------------------------------------- |
| `api`       | REST, GraphQL and Socket.IO                  |
| `worker`    | Queue jobs, for example email                |
| `scheduler` | Cron jobs, and the delivery of domain events |
| `migration` | Applies the database migrations, then stops  |

```
apps/                 the four apps
libs/modules/src/     one folder for each business module
libs/infra/src/       database, auth, mail, storage, messaging, Redis
libs/composition/     endpoints that join several modules
prisma/               database contract and migrations
```

Read [Architecture](docs/architecture.md) for the full picture.

## Common commands

```bash
./scripts/dev.sh api          # hot reload
pnpm gen:module <name>        # new module
pnpm rm:module <name>         # remove a module, and list what still uses it
pnpm db:fold-init             # rebuild the migration after a schema change
pnpm codegen:full             # OpenAPI document and TypeScript client
pnpm gate                     # lint, types, tests and build of what changed
pnpm nx run api:e2e           # end-to-end tests
```

A new module needs a model, an owner for its table and an import. [Creating a module](docs/creating-a-module.md) shows each step.

## Documentation

| Topic      | Guides                                                                                                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start      | [Getting started](docs/getting-started.md) · [Use it for your project](docs/forking.md) · [Environment variables](docs/environment.md)                                                       |
| Write code | [Creating a module](docs/creating-a-module.md) · [Module anatomy](docs/domain-module-anatomy.md) · [Code standards](docs/code-standards.md) · [Errors](docs/error-handling.md)               |
| Understand | [Architecture](docs/architecture.md) · [Authentication](docs/authentication-flow.md) · [Security](docs/security.md) · [Gotchas](docs/contributor-gotchas.md)                                 |
| Operate    | [Deployment](docs/deployment.md) · [Observability](docs/observability.md) · [Runbook](docs/runbook.md) · [Troubleshooting](docs/troubleshooting.md) · [Scaling](docs/scaling-to-services.md) |

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Report a vulnerability in private, as [SECURITY.md](SECURITY.md) describes.

## License

[MIT](LICENSE)
