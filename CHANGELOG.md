## 2.0.0 (2026-12-22)

### Features

- add b2b multi-tenancy, deletion model and org-scoped authorization ([#160](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/160))
- tenant self-service, api keys, and the endpoints the permission catalog was missing ([#177](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/177))
- add lite deployment profile with local storage driver ([#222](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/222))
- ⚠️ enforce data boundaries, optimistic concurrency and tenant isolation ([#258](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/258))
- apply the reviewed access, session and audit decisions ([#304](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/304))
- **database:** store every timestamp with its time zone ([#292](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/292))
- **deps:** upgrade the nestjs platform to v12 ([#189](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/189))
- **docker:** enforce row-level security on the worker role ([#293](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/293))
- **errors:** serve the documentation problem type uris point at ([#141](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/141))
- **infra:** replace minio with garage as bundled object storage ([#208](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/208))
- **nx-cloud:** setup nx cloud workspace ([#199](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/199))
- **upload:** backend multipart upload, slimmer images, leaner agent docs ([#197](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/197))
- **worker:** verify uploads inside the organization that owns the file ([#291](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/291))

### Bug Fixes

- unbreak the dev docker stack and harden the build gate ([#149](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/149))
- ship pino-pretty as a runtime dependency in dev images ([#150](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/150))
- close permission escalation, tenant leaks, and lifecycle bugs found in a codebase-wide sweep ([#181](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/181))
- harden authentication and uploads and correct nx cache inputs ([#191](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/191))
- address full-project review findings ([#241](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/241))
- close gaps found in the post-merge review of #241-#255 ([#256](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/256), [#241](https://github.com/chuanghiduoc/nestjs-fastify-nx/issues/241), [#255](https://github.com/chuanghiduoc/nestjs-fastify-nx/issues/255))
- close gaps found while reviewing a downstream fork ([#257](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/257))
- per-user upload cap and dependency refresh ([#271](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/271))
- surface queue, outbox and auth mail failures instead of hiding them ([#287](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/287))
- make account, upload, queue and release workflows recoverable ([#296](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/296))
- elect a leader as soon as redis is ready and end stuck upload retries ([#297](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/297))
- make the purge runner spec independent of .env and document port placement ([#300](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/300))
- correct confirmed bugs in events, api, worker and tooling ([#302](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/302))
- close role escalation, upload and idempotency bugs ([#303](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/303))
- **api:** refuse cross-site writes and bound request receive time ([#274](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/274))
- **api:** close gaps in the auth rate limiter ([#273](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/273))
- **api:** order ip limits first, bound redis waits and graphql query size ([#288](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/288))
- **auth:** enforce account status and owner retention on better auth routes ([#272](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/272))
- ⚠️ **database:** enable row-level security on every audit_logs partition ([#259](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/259))
- ⚠️ **database:** refuse tenant-scoped work that declares no scope ([#301](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/301))
- **db:** squash migrations into single init and fix partition creation ([#151](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/151))
- **deps:** patch vulnerable dependencies and restore minio ci pulls ([#190](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/190))
- **deps:** patch osv advisories and anchor audit-log test fixtures ([#214](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/214))
- **deps:** patch follow-redirects and markdown-it advisories ([#221](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/221))
- **deps:** patch graphql-tools, vitest mocker and fastify advisories ([#223](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/223))
- **deps:** patch body-parser, fast-uri, nodemailer, serialize-javascript and undici advisories ([#224](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/224))
- **deps:** clear osv findings blocking the open dependency prs ([#235](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/235))
- **deps:** raise effect past GHSA-7589-6fvf-x4pw ([#264](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/264))
- **docker:** make the production stack boot, and generate its environment ([#140](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/140))
- **docker:** align env and swarm helpers with the app image ([#253](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/253))
- **docker:** upgrade alpine packages in the runtime stage ([#254](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/254))
- **docker:** connect through pgbouncer as the runtime roles ([#290](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/290))
- **scheduler:** create upcoming audit_logs partitions and correct three ops guides ([#286](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/286))
- **security:** prevent admin role privilege escalation and purge soft-deleted infected uploads ([#170](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/170))
- **security:** scope runtime credentials per process ([#198](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/198))
- **storage:** make the s3 adapter portable off minio ([#142](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/142))
- **upload:** stream malware scans and record when nothing scanned ([#144](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/144))
- **upload:** reject objects the scanner could not finish inspecting ([#275](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/275))
- **upload:** release slots on early disconnect and bound scan retries ([#289](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/289))
- **worker:** keep retrying the sent marker so a redis outage does not resend email ([#298](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/298))

### Performance

- outbox partial indexes, sign-in lockout reset, membership memo and dlq alert ([#305](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/305))
- **docker:** skip nx cloud inside image builds ([#209](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/209))
- **test:** cut the e2e suite from 126s to ~20s ([#171](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/171))

### Refactors

- consolidate duplicated contracts and harden retention, authz and upload paths ([24994b6](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/24994b6))
- codebase quality sweep with tenant-scoping and pagination fixes ([#202](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/202))
- collapse module projects into the folder-module group ([#245](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/245))
- enforce the module boundary standard with eslint ([#308](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/308))
- close the remaining gaps in the enforced standard ([#309](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/309))
- **api:** replace nest-lab throttler storage with an in-repo redis storage ([#278](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/278))
- **auth:** make session organization provisioning explicit ([#200](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/200))
- **infra:** collapse the infra libraries into one group project ([#248](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/248))
- **users:** compose cursor filters without overwriting the organization scope ([#169](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/169))

### Documentation

- document the new modules and correct three stale claims ([#179](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/179))
- align readme stack versions with nestjs 12 and vitest 5 ([#220](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/220))
- align module docs and generator with workspace-link resolution ([#225](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/225))
- make agents.md the single source of agent instructions ([#276](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/276))
- consolidate guides, drop adrs and adopt timestamped migrations ([#285](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/285))
- trim agents.md content already covered by guides ([#295](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/295))
- **deployment:** spell out the per-service rollback image flow ([#255](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/255))
- **readme:** switch the banner to webp and update version badges ([#299](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/299))
- **storage:** replace the backend guidance with a measured matrix ([#143](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/143))

### Build System

- slim docker images, drop nx cloud and trim ci jobs ([#281](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/281))
- **deps:** drop stale nest 12 peer allowances and lift event-emitter to 12 ([#277](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/277))
- **docker:** ship one app image for api, worker and scheduler ([#250](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/250))

### ⚠️ Breaking Changes

- **database:** refuse tenant-scoped work that declares no scope ([#301](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/301))
  an environment that does not set the variable now needs the scheduler to
  deliver events to listeners. Set EVENT_PUBLISHER_DRIVER=inprocess to keep the old behavior."
- **database:** enable row-level security on every audit_logs partition ([#259](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/259))
  the init migration changed. A deployed fork needs an
  additive migration that recreates ensure_audit_log_partition and enables
  RLS on every existing audit_logs partition."
- enforce data boundaries, optimistic concurrency and tenant isolation ([#258](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/258))
  the init migration changed. Recreate a database that applied
  the earlier init migration. A deployed fork needs an additive migration for the
  version columns, the version triggers and the two policies.
  - fix: close review findings on role updates and the table ownership rule
  * organizations: match the role row id in the compare-and-set, so a role that
    was deleted and recreated with the same name reports stale
  * lint: require a write grant for delegate aliases and bracket-notation writes
  * lint: read raw sql tables from table-reference positions with a mode per table
  * docs: name the aggregates that have compare-and-set protection; state that
    the outbox schema version covers the envelope only
  * chore: ignore the unpatched picomatch advisory GHSA-fc5q-39xc-vjpf until
    2026-12-01; every copy matches repository-owned patterns"

## 1.2.1 (2026-08-01)

### Bug Fixes

- system-wide audit — harden auth, validation, idempotency, outbox and queue paths ([#127](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/127))
- preserve response content-type in idempotent late-completion replay ([#128](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/128))
- preserve buffered headers across better-auth hijack and audit hardening ([#130](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/130))
- harden outbox retry, request-id propagation, ws rate limit and metrics lease ([#131](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/131))
- harden security and optimize CI/CD runtime ([#136](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/136))
- repair broken dev workflows, decouple domain errors from http, and give upload its layers ([#138](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/138))
- **api:** stop bull board rendering rate-limit rejections as 500 ([#126](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/126))
- **nx:** stabilize workspace builds and caching ([#121](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/121))
- **outbox:** stop users.logged_out firing on session purge and user cascade ([#132](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/132))
- **swagger:** rebuild openapi setup to canonical shape and fix spec/codegen bugs ([#129](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/129))

### Documentation

- record cookie v2 hold-back and its nx pruning cause ([#135](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/135))

## 1.2.0 (2026-07-18)

### Features

- integrate code-review-graph mcp server with hooks and skills ([3bceaf6](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/3bceaf6))
- scalar docs, nestjs-i18n, build-prod auto-up ([7d898a1](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/7d898a1))
- harden boilerplate with cqrs bus, structured logging, and resilience ([#82](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/82))
- harden dev workflow, add social login, and dx tooling ([#88](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/88))
- ts7 toolchain, observability (cls + cqrs tracing), committed api-client, docker + docs ([#89](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/89))
- add DATABASE_LOG_QUERIES for full query debugging in dev ([#104](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/104))
- bearer-token ws auth, env-driven service identity, and nx release setup ([#117](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/117))
- **api:** adopt stripe-style + rfc 9457 response contract ([400e36e](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/400e36e))
- **api:** production hardening pass ([890f503](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/890f503))
- **api:** add idempotency-key replay and request-timeout guards ([#90](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/90))
- **config:** add trust-proxy/ws-cap/throttler-fail-open vars and lower sentry default ([c88e665](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/c88e665))
- **db:** index and constraint hardening ([3a9d6bb](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/3a9d6bb))
- **docker:** add swarm overlay for multi-host deployment ([d5467a8](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/d5467a8))
- **graphql:** block schema introspection in production ([2ef1eb8](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/2ef1eb8))
- **observability:** harden tracing, metrics ownership, health probes + local stack ([#96](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/96))
- **scaling:** horizontal scaling primitives ([#43](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/43))
- **scheduler:** warn when any dlq exceeds threshold ([a79dbb0](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/a79dbb0))
- **scripts:** build-dev service filter, build report, and lf line endings ([a7f8d8b](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/a7f8d8b))
- **shared:** add typed env reader helpers ([e5a6f8f](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/e5a6f8f))
- **ws:** per-ip connection cap and explicit session expiry check ([9c75f72](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/9c75f72))

### Bug Fixes

- swc es2022 target, faster local builds, docker-smoke CI, deploy-agnostic ports ([#58](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/58))
- remediate deep code-audit findings (6 high + 9 medium) ([#59](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/59))
- harden system reliability and delivery ([9af562e](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/9af562e))
- codebase audit — resilience, contracts, and doc accuracy ([#103](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/103))
- drop the obsolete prisma runtime artifact from the docker build ([#107](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/107))
- tighten production csp and redact pii in sentry events ([#114](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/114))
- remediate production audit findings across security, db, perf, upload and infra ([#115](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/115))
- correct audit-followup doc/config accuracy gaps ([#116](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/116))
- **api:** emit problem details on fastify errors and standardize pagination naming ([9e3aef9](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/9e3aef9))
- **api:** document liveness probe error responses in swagger ([f158a3c](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/f158a3c))
- **api:** use /health/live for container healthcheck and size memory to container limit ([670c47b](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/670c47b))
- **api:** drive trustproxy from env and tighten dev cors allowlist ([6091220](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/6091220))
- **api:** pin /metrics to VERSION_NEUTRAL and swap bullmq probe to getJobCounts ([#48](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/48))
- **auth:** timing-safe bull-board credentials and explicit session expiry check ([2b5e7ca](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/2b5e7ca))
- **deps:** pin kysely>=0.28.17 via pnpm override to patch GHSA-pv5w-4p9q-p3v2 ([8c1db35](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/8c1db35))
- **deps:** floor undici to 8.5.0 ([#65](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/65))
- **deps:** cap js-yaml at v4, drop unused @fastify/static, block typescript 7 major ([#95](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/95))
- **docker:** stop exposing data-tier ports and bind api to loopback in prod overlay ([34a6d4d](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/34a6d4d))
- **scripts:** build-dev smoke test no longer hangs on dual-stack hosts ([72fabf4](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/72fabf4))
- **security:** clear semgrep findings + harden release workflow ([1d52eda](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/1d52eda))
- **test:** set database url default in vitest.setup for app-module specs ([585c1a4](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/585c1a4))
- **throttler:** fail open when redis storage is unreachable ([f208432](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/f208432))
- **upload:** verify magic bytes inline on confirm ([cca31e2](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/cca31e2))

### Performance

- build apps with swc compiler instead of tsc ([#57](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/57))
- **docker:** unify api/worker/scheduler into one image build with shared workspace stage ([e0bbd27](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/e0bbd27))
- **scripts:** make build-dev incremental by default ([86a75ad](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/86a75ad))

### Refactors

- monorepo best-practice overhaul (phases 1-10) ([#36](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/36))
- dedupe env parsing via shared env-readers ([8b87a3c](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/8b87a3c))
- migrate off deprecated zod and terminus apis ([#102](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/102))
- type the CQRS bus overrides with unknown instead of any ([#105](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/105))
- migrate prisma to the prisma-client generator ([#106](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/106))
- **api:** redeclare schema type locally to drop @nestjs/swagger deep import ([c0b70a4](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/c0b70a4))
- **db:** fold fk indexes and user constraints into the init migration ([3e4c986](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/3e4c986))
- **messaging:** release outbox claim transaction before publish ([8ffe748](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/8ffe748))

### Documentation

- clarify outbox dual-write paths and metrics swagger exclusion ([66e1092](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/66e1092))
- add mermaid architecture diagrams ([105eb32](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/105eb32))

### Build System

- optimize deployment artifacts and images ([#100](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/100))
- upgrade to pnpm 11 ([#110](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/110))

## 1.1.0 (2026-07-18)

### Features

- integrate code-review-graph mcp server with hooks and skills ([3bceaf6](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/3bceaf6))
- scalar docs, nestjs-i18n, build-prod auto-up ([7d898a1](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/7d898a1))
- harden boilerplate with cqrs bus, structured logging, and resilience ([#82](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/82))
- harden dev workflow, add social login, and dx tooling ([#88](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/88))
- ts7 toolchain, observability (cls + cqrs tracing), committed api-client, docker + docs ([#89](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/89))
- add DATABASE_LOG_QUERIES for full query debugging in dev ([#104](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/104))
- **api:** adopt stripe-style + rfc 9457 response contract ([400e36e](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/400e36e))
- **api:** production hardening pass ([890f503](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/890f503))
- **api:** add idempotency-key replay and request-timeout guards ([#90](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/90))
- **config:** add trust-proxy/ws-cap/throttler-fail-open vars and lower sentry default ([c88e665](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/c88e665))
- **db:** index and constraint hardening ([3a9d6bb](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/3a9d6bb))
- **docker:** add swarm overlay for multi-host deployment ([d5467a8](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/d5467a8))
- **graphql:** block schema introspection in production ([2ef1eb8](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/2ef1eb8))
- **observability:** harden tracing, metrics ownership, health probes + local stack ([#96](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/96))
- **scaling:** horizontal scaling primitives ([#43](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/43))
- **scheduler:** warn when any dlq exceeds threshold ([a79dbb0](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/a79dbb0))
- **scripts:** build-dev service filter, build report, and lf line endings ([a7f8d8b](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/a7f8d8b))
- **shared:** add typed env reader helpers ([e5a6f8f](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/e5a6f8f))
- **ws:** per-ip connection cap and explicit session expiry check ([9c75f72](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/9c75f72))

### Bug Fixes

- swc es2022 target, faster local builds, docker-smoke CI, deploy-agnostic ports ([#58](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/58))
- remediate deep code-audit findings (6 high + 9 medium) ([#59](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/59))
- harden system reliability and delivery ([9af562e](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/9af562e))
- codebase audit — resilience, contracts, and doc accuracy ([#103](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/103))
- drop the obsolete prisma runtime artifact from the docker build ([#107](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/107))
- **api:** emit problem details on fastify errors and standardize pagination naming ([9e3aef9](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/9e3aef9))
- **api:** document liveness probe error responses in swagger ([f158a3c](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/f158a3c))
- **api:** use /health/live for container healthcheck and size memory to container limit ([670c47b](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/670c47b))
- **api:** drive trustproxy from env and tighten dev cors allowlist ([6091220](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/6091220))
- **api:** pin /metrics to VERSION_NEUTRAL and swap bullmq probe to getJobCounts ([#48](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/48))
- **auth:** timing-safe bull-board credentials and explicit session expiry check ([2b5e7ca](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/2b5e7ca))
- **deps:** pin kysely>=0.28.17 via pnpm override to patch GHSA-pv5w-4p9q-p3v2 ([8c1db35](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/8c1db35))
- **deps:** floor undici to 8.5.0 ([#65](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/65))
- **deps:** cap js-yaml at v4, drop unused @fastify/static, block typescript 7 major ([#95](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/95))
- **docker:** stop exposing data-tier ports and bind api to loopback in prod overlay ([34a6d4d](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/34a6d4d))
- **scripts:** build-dev smoke test no longer hangs on dual-stack hosts ([72fabf4](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/72fabf4))
- **security:** clear semgrep findings + harden release workflow ([1d52eda](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/1d52eda))
- **test:** set database url default in vitest.setup for app-module specs ([585c1a4](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/585c1a4))
- **throttler:** fail open when redis storage is unreachable ([f208432](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/f208432))
- **upload:** verify magic bytes inline on confirm ([cca31e2](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/cca31e2))

### Performance

- build apps with swc compiler instead of tsc ([#57](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/57))
- **docker:** unify api/worker/scheduler into one image build with shared workspace stage ([e0bbd27](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/e0bbd27))
- **scripts:** make build-dev incremental by default ([86a75ad](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/86a75ad))

### Refactors

- monorepo best-practice overhaul (phases 1-10) ([#36](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/36))
- dedupe env parsing via shared env-readers ([8b87a3c](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/8b87a3c))
- migrate off deprecated zod and terminus apis ([#102](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/102))
- type the CQRS bus overrides with unknown instead of any ([#105](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/105))
- migrate prisma to the prisma-client generator ([#106](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/106))
- **api:** redeclare schema type locally to drop @nestjs/swagger deep import ([c0b70a4](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/c0b70a4))
- **db:** fold fk indexes and user constraints into the init migration ([3e4c986](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/3e4c986))
- **messaging:** release outbox claim transaction before publish ([8ffe748](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/8ffe748))

### Documentation

- clarify outbox dual-write paths and metrics swagger exclusion ([66e1092](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/66e1092))
- add mermaid architecture diagrams ([105eb32](https://github.com/chuanghiduoc/nestjs-fastify-nx/commit/105eb32))

### Build System

- optimize deployment artifacts and images ([#100](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/100))
- upgrade to pnpm 11 ([#110](https://github.com/chuanghiduoc/nestjs-fastify-nx/pull/110))
