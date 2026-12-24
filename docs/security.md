# Security scanning

See [Authentication and organization ownership](authentication-flow.md) for the
request paths, session provisioning policy and authorization ownership map.

Defense-in-depth pipeline covering source, dependencies, code, images, and
supply-chain provenance. Every layer runs both **locally** (developer feedback)
and in **CI** (gate). The local scripts pin their own versions of Gitleaks and Trivy, so CI can report
more than a clean local run.

## Layers

| #   | Layer          | Tool          | Local script                       | CI workflow                            |
| --- | -------------- | ------------- | ---------------------------------- | -------------------------------------- |
| 1   | Secrets        | Gitleaks      | `scripts/security/scan-secrets.sh` | `ci.yml` (`secret-scan` job, lefthook) |
| 2   | Dependencies   | OSV-Scanner   | `scripts/security/scan-deps.sh`    | `ci.yml` (`dep-scan` job)              |
| 3   | SAST           | Semgrep       | `scripts/security/scan-sast.sh`    | `ci.yml` (`sast`)                      |
| 4   | Container CVEs | Trivy         | `scripts/security/scan-images.sh`  | `release.yml` (`build-and-push`)       |
| 5   | Supply chain   | Cosign + SLSA | `scripts/security/sign-images.sh`  | `release.yml` (sign step)              |

Run the whole stack locally: `./scripts/security/scan-all.sh`.

## What each tool catches

### Gitleaks — secrets

API keys, tokens, private keys committed to the repo. Three layers, each catching
what the previous one would have let past:

| Hook         | Scope                      | Command                    |
| ------------ | -------------------------- | -------------------------- |
| `pre-commit` | Staged changes only (fast) | `scan-secrets.sh --staged` |
| `pre-push`   | Full history               | `scan-secrets.sh full`     |
| CI           | Full history               | `secret-scan` job          |

```bash
./scripts/security/scan-secrets.sh           # full repo + history
./scripts/security/scan-secrets.sh --staged  # what pre-commit runs
./scripts/security/scan-secrets.sh --no-git  # filesystem only; also reads ignored files such as .env
```

**Test fixtures trip the `generic-api-key` rule.** The rule fires on a high-entropy literal
assigned to a name containing `key`, `credential` and similar — a UUID v7 fixture is
indistinguishable from a live secret to it, and renaming the constant only moves the problem.
Generate the fixture instead of hardcoding it:

```ts
const RAW_KEY = generateApiKey().raw; // not 'sk_…'
const ORG_ID = generateId(); // not '019dd1a5-…'
```

Both come from `@nestjs-fastify-nx/shared`, so the test is pinned to the real formats for free.
Reserve `.gitleaksignore` (one fingerprint per line, and fingerprints embed line numbers, so they
rot) for the cases where a literal is genuinely required — see the entry for
`scripts/smoke-expanded.sh`.

### OSV-Scanner — dependency CVEs

Reads `pnpm-lock.yaml` directly so transitive resolutions match what's
installed. Uses the OSV.dev advisory feed which aggregates GitHub Security
Advisories, GHSA, NVD, language ecosystems (npm, PyPI, Maven, …) and OS
package advisories. Complements `pnpm audit` (npm registry only) and Trivy
(image-level).

```bash
./scripts/security/scan-deps.sh
```

### Semgrep — SAST

Pattern-based static analysis tuned for this stack:

- `p/typescript`, `p/nodejs`, `p/javascript`
- `p/owasp-top-ten`, `p/jwt`, `p/sql-injection`, `p/xss`, `p/command-injection`
- `p/secrets` (AST-level secret heuristics — backstops Gitleaks)
- `p/dockerfile`, `p/ci`

```bash
./scripts/security/scan-sast.sh           # gate: each finding of the rule sets fails the run
./scripts/security/scan-sast.sh --audit   # show WARNING/INFO too
```

### Trivy — image CVEs

Scope: OS packages (Alpine APK) and language packages (npm). The nightly workflow scans the images of
the last release again, because a new advisory can appear after a release.

```bash
./scripts/security/scan-images.sh                # both images (app + migration)
./scripts/security/scan-images.sh app            # one image
TRIVY_EXIT_CODE=0 ./scripts/security/scan-images.sh   # warn-only
```

Image scanning is enforced in CI (`release.yml` runs Trivy per app and
uploads SARIF to GitHub Security). The local `build-*.sh` scripts deliberately
skip it to keep the inner loop fast — run `scripts/security/scan-images.sh`
manually when you want a pre-push check.

The scan is a **pre-push gate**: `build-and-push` builds each image into the
runner's local daemon, scans it, and only pushes to GHCR (then cosign-signs it)
once Trivy is clean. The push has no tag: the `publish-tags` job adds the version
tags and `latest` only after both images passed the scan and were signed. If one
image fails, no tag moves, so a failed scan cannot leave `app` and `migration`
at different releases. The push step is a cache hit on the layers the scan build produced.

### Cosign — supply-chain signatures

Production images are signed with **keyless OIDC** via Sigstore Fulcio in
`release.yml`. No long-lived signing keys; identity is the workflow file and its
Git ref, recorded in the public Rekor transparency log.

The release verifies each signature before it publishes a tag. Verify a published tag locally:

```bash
COSIGN_IDENTITY="https://github.com/<org>/<repo>/.github/workflows/release.yml@refs/heads/main" \
COSIGN_OIDC_ISSUER="https://token.actions.githubusercontent.com" \
IMAGE_NAMESPACE="<org>/<repo>" IMAGE_TAG="1.2.3" \
./scripts/security/sign-images.sh verify
```

The certificate identity ends with `release.yml@refs/heads/main`, because only `tag-release.yml` on
`main` can call `release.yml`. A version that a pushed tag published before that change ends with
`release.yml@refs/tags/v<version>`.

The image tag has no leading `v`: the Git tag `v1.2.3` publishes the image tag `1.2.3`.

The script and `release.yml` use the same Cosign version. Cosign v2.4 cannot find signatures that
v3 makes, so update both together.

Combined with the SBOM + max-mode provenance attestations the build emits,
each digest can be traced back to a commit, a workflow run and a signing identity. The deployment
must verify the signature: nothing in this repository does it for you.

## Local developer workflow

```bash
# One-shot full audit (no images required)
./scripts/security/scan-all.sh

# Just the fast checks before pushing
./scripts/security/scan-secrets.sh
./scripts/security/scan-deps.sh

# Build production images locally (fast — no scan); CI owns the security gate
./scripts/build-prod.sh

# Optional pre-push image scan (CI parity)
./scripts/security/scan-images.sh
```

Lefthook runs Gitleaks against staged files during `pre-commit` and scans the
full history during `pre-push`. `pre-commit` also runs `lint-staged` +
`typecheck`; `commit-msg` runs commitlint. Full tests and builds remain CI gates
so normal commits stay fast. To run hooks manually:

```bash
pnpm exec lefthook run pre-commit
pnpm exec lefthook run pre-push
```

## CI flow

```
pull request
  ├── secret-scan        (gitleaks-action)
  ├── dep-scan           (osv-scanner-action)
  ├── sast               (Semgrep; skipped for docs-only changes)
  └── main               (sync check, format, lint, typecheck, test, build)

nightly (full-check.yml)
  ├── secret-scan, dep-scan, sast, full-check (all projects)
  ├── released-images    (Trivy scan of the last release in the registry)
  ├── database-tests     (integration + e2e of all projects)
  ├── mutation-tests     (break the code of the contexts that grant access; the tests must find it)
  └── production-smoke   (build the production images, boot them, check health)

release (the merge of a release PR)
  ├── prime-build-cache  (shared build-prod stage → gha cache)
  ├── build-and-push     (per app: build local → Trivy gate → push by digest → cosign sign)
  │     ├── build (load, no push)   buildx into the runner's daemon
  │     ├── trivy                   SARIF → GitHub Security; fails the job on CRITICAL/HIGH
  │     ├── push (no tag)           only if Trivy passed; SBOM + provenance attestations
  │     └── cosign sign + verify    keyless via Fulcio OIDC
  └── publish-tags       (tags both signed digests; runs only if both images passed)
```

Release stops at signed, scanned images on GHCR. Database migration and rollout
are deployment-specific and intentionally not wired into this workflow — see
`docs/deployment.md`.

## Tuning

| Variable           | Purpose                                | Default          |
| ------------------ | -------------------------------------- | ---------------- |
| `TRIVY_VERSION`    | Pin Trivy image                        | `0.62.0`         |
| `TRIVY_SEVERITY`   | Severities Trivy gates on              | `HIGH,CRITICAL`  |
| `TRIVY_EXIT_CODE`  | `0` = warn-only, `1` = gate            | `1`              |
| `TRIVY_CACHE`      | Trivy DB cache directory               | `~/.cache/trivy` |
| `GITLEAKS_VERSION` | Pin Gitleaks image                     | `v8.21.2`        |
| `GITLEAKS_CONFIG`  | Custom rules file (path inside repo)   | (built-in)       |
| `SEMGREP_VERSION`  | Pin Semgrep image                      | `1.99.0`         |
| `OSV_VERSION`      | Pin OSV-Scanner image                  | `v2.7.1`         |
| `COSIGN_VERSION`   | Pin Cosign image                       | `v3.1.5`         |
| `COSIGN_IDENTITY`  | Expected signing identity for `verify` | (required)       |

## Application credentials

Scanning keeps secrets out of the repo; this section is about the ones the application issues
itself.

### Infrastructure credentials are split per runtime

No process holds a credential it cannot use. A compromise of one app is bounded by that app's
own grants rather than by the whole data tier.

| Runtime     | Postgres role                                                                                                                  | Redis                        | Garage            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- | ----------------- |
| `migration` | admin (schema owner)                                                                                                           | —                            | —                 |
| `api`       | `api_user` — `NOBYPASSRLS`, no `_prisma_migrations`, no `UPDATE`/`DELETE` on `outbox_events` and `audit_logs`                  | cache **and** queue password | bucket-scoped key |
| `worker`    | `worker_user` — `NOBYPASSRLS`, `SELECT` and `UPDATE` on `stored_files` only                                                    | queue password only          | bucket-scoped key |
| `scheduler` | `scheduler_user` — `MAINTAIN` schema-wide, DML on the tables of its jobs, no read of a token, an email or a verification value | queue password only          | bucket-scoped key |

Provisioned by `docker/postgres/provision-runtime-roles.sh` and
`docker/garage/provision.sh`, both run as one-shot compose services gated ahead of the apps.
`scripts/gen-env.sh --prod` generates every secret and writes one env file per runtime, so the
admin database password, `GARAGE_ADMIN_TOKEN`, `GARAGE_RPC_SECRET` and `BETTER_AUTH_SECRET` never reach a process that has no
use for them.

Five properties worth stating because they are easy to regress:

- **Both Redis instances run `--requirepass`, with different passwords.** The cache holds session
  rate-limit counters and idempotency replay keys; the queue holds every job payload and the DLQ.
  An unauthenticated instance also exposes `CONFIG SET dir`, which is a file-write primitive.
  Production env validation in all three apps refuses to boot without the password it needs.
- **The apps never hold the Garage admin token.** They sign presigned URLs with a key granted
  `read` + `write` on `STORAGE_BUCKET` only — no `owner`, no `createBucket` — so a compromised api
  cannot read another bucket, create buckets, or mint keys. Garage has no finer-grained policy than
  that: a `write` key can replace the bucket's lifecycle configuration, which is no wider than the
  `DeleteObject` it already holds. `provision.sh` refuses a key that is not Garage-format, and
  `gen-env.sh --check` fails on the same condition.
- **The grants limit a process, not a person who can run SQL as `api_user`.** Row-level security
  protects from a query that forgets its organization. It reads a setting that the connection can
  change. A person who runs SQL as `api_user` can thus read each organization and each session, and
  can make an account a platform administrator. All SQL in the code is parameterized. Keep it so,
  and keep the password of `api_user` in the env file of the api only.
- **The scheduler reaches all organizations through a policy.** `provision-runtime-roles.sh` creates
  the policy `system_access` for `scheduler_user` on each table with row-level security. The role has
  no `BYPASSRLS`, because a managed PostgreSQL does not let its administrator grant that attribute.
- **The dev stack uses the same roles and passwords as production.** Running dev on the Postgres
  superuser would bypass RLS unconditionally and leave every tenant-isolation policy unexercised
  until a deploy.

### API keys

Machine-to-machine callers authenticate with a key rather than a session cookie. The properties
that matter, all enforced in code and pinned by tests:

- **Only a SHA-256 digest is stored.** The raw key is returned once, by `POST /api/v1/api-keys`,
  and is unrecoverable afterwards. A database leak yields digests, not credentials. The response
  is also never stored by the idempotency replay cache. A retry with the same `Idempotency-Key`
  gets `409 idempotency_key_consumed`.
- **A new key cannot exceed its issuer.** Requested scopes are checked against the permissions the
  calling member actually holds; anything beyond them is refused with
  `api_key_scope_exceeds_grant`. Without this, `api_key:create` is a grant of the whole catalog.
  The key belongs to the organization, not to the issuer. It keeps its scopes when the issuer loses a
  role, is suspended or leaves. Revoke the keys of a person who leaves: `GET /api/v1/api-keys`.
- **A key does not outlive the members of its organization.** When the last member goes, the
  database revokes every key of the organization in the same transaction. The
  `api_keys_issuer_is_member` trigger refuses a key of an issuer who is not a member and locks the
  membership, so a departure at the same time cannot leave a live key.
- **A new key holds only usable scopes.** `API_KEY_SCOPES` (`libs/modules/src/api-keys/domain/api-key-scopes.ts`)
  lists the permissions of the routes that carry `@AllowApiKey()`. When you open a route to keys,
  add its permission to this list. `apps/api/src/app/route-access.spec.ts` fails if they differ.
- **Keys are for servers only.** The CORS policy does not allow the `X-Api-Key` header, so a
  browser on another origin cannot send a key.
- **Routes opt in explicitly** with `@AllowApiKey()`. A key presented to any other route is
  refused _before_ the database lookup, so the response cannot confirm the key exists and no
  handler expecting a session is ever reached.
- **Revocation is immediate** — `revokedAt` and `expiresAt` are evaluated on every request, with
  no cache to invalidate.

Operationally: keys are organization-scoped, so revoking one never affects another tenant. To
rotate, issue the new key, deploy it, then revoke the old one — there is no overlap window to
configure because both are live until revoked.

### Session tokens

Never projected into any response. `GET /api/v1/sessions` returns id, IP, user agent and
timestamps so a person can recognise their own devices, and deliberately omits `token` — a listing
that included it would let one compromised response hand over every other device.

- **A bearer token must have its signature.** The API accepts the value of the `set-auth-token` header
  and refuses a raw token. A person who reads the `sessions` table thus cannot use its tokens.
- **A mailed token is stored as a digest.** The `identifier` of a row in `verifications` is a hash, so
  a copy of the table does not contain a usable reset link.
- **The identity token of a social sign-in is not stored.** No code reads it.

## Container hardening reference

Properties of the `app` and `migration` images (one `Dockerfile`) that the scanners above rely on:

- Base image pinned by SHA256 digest (immune to tag mutation); the runtime
  stage runs `apk upgrade --no-cache` so Alpine security patches land before
  the upstream image tag is rebuilt.
- Non-root user (UID 1001), `STOPSIGNAL SIGTERM`, tini PID 1.
- `compose.prod.yml` drops every capability on **both** tiers. Apps additionally run
  `read_only: true` with a `noexec,nosuid` tmpfs — the api also mounts the `upload_spool`
  volume for its multipart spool, a writable path that is not `noexec` (files there are created
  `0600`); postgres, redis and garage cannot
  (they write to their volumes) and instead keep only the five capabilities their
  entrypoints need to chown the data directory and drop to a service account —
  `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID`, `SETUID`. `no-new-privileges:true`
  everywhere. Swarm ignores that key: configure it in the Docker daemon of each node, as described in
  [Swarm](deployment.md#swarm).
- Multi-stage build — only pruned production node_modules + compiled JS in
  the final layer; no `node_modules` ever copied from the host
  (`.dockerignore` enforces this).
- npm CLI vendored by the Node Alpine base is removed in the production
  stage — strips the upstream picomatch CVE that `pnpm.overrides` cannot
  reach.
- HEALTHCHECK uses `node`'s built-in `http` module instead of `wget`,
  removing one binary and its CVE surface.
- OCI labels (`org.opencontainers.image.*`) populated for registry, scanner,
  and policy-engine consumption.

## Session revocation windows

- A password reset revokes every session (`revokeSessionsOnPasswordReset: true`). A password change
  forces `revokeOtherSessions` on the server, so the SPA cannot forget it.
- Every request reads the session row, so a revocation is immediate on `/api/v1/*` and
  `/api/auth/*`. An open socket reads the session again after at most `WS_SESSION_REVALIDATE_MS`
  (default: one minute), so it can stay connected for that time. The Better Auth cookie cache is off. Do not turn it
  on: the guard of the organization routes reads the row, but the endpoint would read the cookie. A
  caller could then pass the guard as the owner of one organization and write to another one.
- The WebSocket revalidation disconnects a socket when the session is revoked or expired, or when the
  account is not active. If the server cannot read the session, it keeps the socket and tries again in
  the next cycle. It disconnects the socket at the fifth failed read in a row, or at a failed read
  after five times `WS_SESSION_REVALIDATE_MS` without a successful read. With the default value, a
  session that is revoked while the database is down can stay connected for five minutes plus
  one cycle. A new connection is always refused while the server cannot read the session.
- The API counts the WebSocket handshakes of each client address before it reads a session. The limit
  is the larger of `THROTTLER_LIMIT` and `WS_CONNECTION_LIMIT_PER_IP`, in a window of
  `THROTTLER_TTL` seconds. A connection that does not complete its handshake closes after 10 seconds.
- There is no server-side cap on concurrent sessions. Users can list and revoke their own devices
  through `/api/v1/sessions`. A cap is a product decision, not a security invariant.
