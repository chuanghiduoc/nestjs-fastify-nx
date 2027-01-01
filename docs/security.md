# Security

For the sign-in paths and the authorization model, see [Authentication](authentication-flow.md).

## Scanning layers

| Layer           | Tool          | Local script (`scripts/security/`) | CI                               |
| --------------- | ------------- | ---------------------------------- | -------------------------------- |
| Secrets         | Gitleaks      | `scan-secrets.sh`                  | `ci.yml` (`secret-scan`)         |
| Dependencies    | OSV-Scanner   | `scan-deps.sh`                     | `ci.yml` (`dep-scan`)            |
| Static analysis | Semgrep       | `scan-sast.sh`                     | `ci.yml` (`sast`)                |
| Image CVEs      | Trivy         | `scan-images.sh`                   | `release.yml` (`build-and-push`) |
| Supply chain    | Cosign + SLSA | `sign-images.sh`                   | `release.yml` (`build-and-push`) |

`scan-all.sh` runs the first four. It skips Trivy when the images are not built. The local scripts pin their own
versions of Gitleaks and Trivy, so CI can report more than a clean local run.

`full-check.yml` repeats the scans each night. It also scans the images of the last release, because a new
advisory can appear after a release.

### Gitleaks — secrets

| Where        | Scope                                        | Command                    |
| ------------ | -------------------------------------------- | -------------------------- |
| `pre-commit` | Staged changes                               | `scan-secrets.sh --staged` |
| `pre-push`   | Full history                                 | `scan-secrets.sh full`     |
| CI           | Full history                                 | `secret-scan` job          |
| By hand      | Files on disk, also ignored ones like `.env` | `scan-secrets.sh --no-git` |

Without Docker, the local hooks skip the scan with a warning. CI still runs it.

**A test fixture can trigger the `generic-api-key` rule.** Generate the value instead of a literal:

```ts
const RAW_KEY = generateApiKey().raw; // not 'sk_…'
const ORG_ID = generateId(); // not '019dd1a5-…'
```

`generateId` comes from `@nestjs-fastify-nx/shared`, `generateApiKey` from the `api-keys` context. Use `.gitleaksignore` only when a literal is necessary: its entries
contain line numbers and become invalid.

### Semgrep — SAST

Each finding fails the run. `scan-sast.sh --audit` also shows WARNING and INFO. The rule sets are in the script.

### Trivy — image CVEs

```bash
./scripts/security/scan-images.sh                     # app and migration
./scripts/security/scan-images.sh app                 # one image
TRIVY_EXIT_CODE=0 ./scripts/security/scan-images.sh   # warn only
```

The gate fails on a HIGH or CRITICAL CVE that has a fix. `build-dev.sh` and `build-prod.sh` do not scan.

The release scans each image before it pushes it. The push has no tag: `publish-tags` adds the version tags and
`latest` only after both images passed the scan and were signed. Thus a failed scan cannot leave `app` and
`migration` at different releases.

### Cosign — supply-chain signatures

The release signs with keyless OIDC (Sigstore). No signing key exists: the identity is the workflow file and its
Git ref, in the public Rekor log. Verify a published tag:

```bash
COSIGN_IDENTITY="https://github.com/<org>/<repo>/.github/workflows/release.yml@refs/heads/main" \
COSIGN_OIDC_ISSUER="https://token.actions.githubusercontent.com" \
IMAGE_NAMESPACE="<org>/<repo>" IMAGE_TAG="1.2.3" \
./scripts/security/sign-images.sh verify
```

- The image tag has no leading `v`: the Git tag `v1.2.3` publishes `1.2.3`.
- An old version that a pushed tag published has the identity `release.yml@refs/tags/v<version>`.
- `sign-images.sh` and `release.yml` must use the same Cosign version. Cosign v2.4 cannot find v3 signatures.
- **Your deployment must verify the signature.** Nothing in this repository does it for you.

The build also attaches an SBOM and provenance attestations.

### Tuning

| Variable           | Purpose                                | Default          |
| ------------------ | -------------------------------------- | ---------------- |
| `TRIVY_VERSION`    | Trivy image                            | `0.62.0`         |
| `TRIVY_SEVERITY`   | Severities that fail the gate          | `HIGH,CRITICAL`  |
| `TRIVY_EXIT_CODE`  | `0` = warn only, `1` = gate            | `1`              |
| `TRIVY_CACHE`      | Cache folder of the Trivy database     | `~/.cache/trivy` |
| `GITLEAKS_VERSION` | Gitleaks image                         | `v8.21.2`        |
| `GITLEAKS_CONFIG`  | Custom rules file, inside the repo     | (built-in)       |
| `SEMGREP_VERSION`  | Semgrep image                          | `1.99.0`         |
| `OSV_VERSION`      | OSV-Scanner image                      | `v2.7.1`         |
| `COSIGN_VERSION`   | Cosign image, pinned by digest         | `v3.1.5`         |
| `COSIGN_IDENTITY`  | Expected signing identity for `verify` | (required)       |

## Application credentials

### Infrastructure credentials are split per runtime

No process holds a credential that it does not use.

| Runtime     | PostgreSQL role                                                                                                                 | Redis passwords | Garage            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------- |
| `migration` | Admin (schema owner)                                                                                                            | —               | —                 |
| `api`       | `api_user`: `NOBYPASSRLS`, no `UPDATE`/`DELETE` on `outbox_events` and `audit_logs`                                             | Cache and queue | Bucket-scoped key |
| `worker`    | `worker_user`: `NOBYPASSRLS`, only `SELECT` and `UPDATE` on `stored_files`                                                      | Queue           | Bucket-scoped key |
| `scheduler` | `scheduler_user`: `MAINTAIN` on all tables, DML on the tables of its jobs, no read of a token, an email or a verification value | Queue           | Bucket-scoped key |

`docker/postgres/provision-runtime-roles.sh` and `docker/garage/provision.sh` create them before the apps start.
`scripts/gen-env.sh --prod` generates the secrets and one env file for each runtime.

- **Redis:** the two instances have different passwords. In production, an app does not start without the one it
  needs. An open instance also lets an attacker write files through `CONFIG SET dir`.
- **Garage:** the apps hold a key with `read` and `write` on `STORAGE_BUCKET` only, never the admin token. Such a key
  can still replace the lifecycle rule of the bucket.
- **Row-level security protects from a query that forgets its organization, not from a person who can run SQL.** It
  reads a setting that the connection can change. A person with SQL access as `api_user` can read each
  organization and session, and can make a platform administrator. Keep all SQL parameterized, and keep this
  password in the env file of the api only.
- **The scheduler** reaches all organizations through the role `system_access`, not through `BYPASSRLS`: a managed
  PostgreSQL does not let its administrator grant that attribute.
- **The dev stack uses the same roles.** A superuser would bypass row-level security and hide a fault until the
  deploy.

### API keys

- **Only a SHA-256 digest is stored.** The raw key appears once, in the response of `POST /api/v1/api-keys`. A retry
  with the same `Idempotency-Key` gets `409 idempotency_key_consumed`.
- **A new key cannot exceed its issuer:** `api_key_scope_exceeds_grant`. But the key belongs to the organization and
  keeps its scopes when the issuer loses a role, is suspended or leaves. **Revoke the keys of a person who
  leaves.**
- **When the last member goes, the database revokes every key** in the same transaction. The trigger
  `api_keys_issuer_is_member` locks the membership, so a departure at the same time cannot leave a live key.
- **Routes opt in with `@AllowApiKey()`.** Any other route refuses a key before the database lookup. When you open a
  route, add its permission to `API_KEY_SCOPES` (`libs/modules/src/api-keys/domain/api-key-scopes.ts`):
  `apps/api/src/app/route-access.spec.ts` fails if they differ.
- **Keys are for servers only.** CORS does not allow the `X-Api-Key` header.
- **Revocation is immediate.** To rotate, issue the new key, deploy it, then revoke the old one.

For a leaked key, see the [Runbook](runbook.md#10-compromised-or-leaked-api-key).

### Session tokens

- `GET /api/v1/sessions` never returns `token`. One response would otherwise give away every other device.
- A bearer token must have its signature: the API accepts the value of the `set-auth-token` header and refuses a
  raw token. The rows of `sessions` are thus not usable as tokens.
- `verifications` stores a hash of a mailed token, so a copy of the table has no usable reset link.
- The identity token of a social sign-in is not stored.

### Deletion of an organization

One request cannot delete an organization. Two controls protect it: a link by mail, and a grace period.

**What the link stops.** A thief who holds only the session cookie of an owner cannot confirm with that session.

**What the link does not stop.** The same thief can invite an own account as owner. That account then asks for the
deletion and receives the link. It can also remove the victim, who gets no mail about any of this. In this case, only
the grace period and the audit log protect the organization:

- Each way to delete an organization has the grace period, also when the last member leaves.
- The audit log records each new owner, each removed member and each scheduled deletion, with the account that did
  it, or none for the scheduler. For a new owner, this is the account that accepted the invitation. The account that
  invited is in `invitations."inviterId"`. The scheduler deletes that row 30 days after the invitation expires, and it
  goes earlier with the account of the inviter. The api shows the audit log only to members, so a removed owner must
  ask an operator.
- An owner who is still a member can cancel and remove the other account. If only the thief or nobody
  is left, an operator can stop the deletion: read the [Runbook](runbook.md#13-stop-or-check-the-deletion-of-an-organization).

The rules:

- The caller needs `organization:delete` and a verified address, and must open a link that goes to that address.
- `organization_deletions` stores only the SHA-256 digest of the token. The token is valid for 24 hours and works
  one time. Each refusal has the same answer.
- After the confirmation, or after the scheduler finds it without members, the organization stays for
  `ORGANIZATION_DELETION_GRACE_DAYS`. A member with `organization:delete` can cancel in that time.
- An API key cannot use these routes.
- The limit on the requests that send the mail is 5 per hour for each client IP.

For the steps, read [Delete an organization](authentication-flow.md#delete-an-organization).

## Container hardening reference

The `app` and `migration` images come from one `Dockerfile`:

- The base image is pinned by digest. The runtime stage runs `apk upgrade` for the Alpine patches.
- They run as UID 1001, with tini as PID 1.
- npm is removed, which removes the CVEs of its dependencies. The healthcheck of the api uses `node`, not `wget`.

`compose.prod.yml` adds these limits:

- It drops all capabilities. PostgreSQL, Redis and Garage keep only `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID` and
  `SETUID`, which their entrypoints need.
- The apps have `read_only: true` and a `noexec,nosuid` tmpfs. The exception is the `upload_spool` volume of the api:
  it is writable and not `noexec`, and its files have mode `0600`.
- `no-new-privileges:true` everywhere. Swarm ignores this key: set it in the Docker daemon of each node
  ([Swarm](deployment.md#swarm)).

## Session revocation windows

- **A password reset revokes every session.** A password change revokes the other sessions.
- **A password reset removes the second factor and the social accounts only if the address is not verified.** Read
  [An email link needs the session of its account](authentication-flow.md#an-email-link-needs-the-session-of-its-account).
- **A link that verifies an address for the first time revokes the other sessions** of the account. The session that
  opened the link stays.
- **HTTP:** a revocation is immediate, because each request reads the session row. Do not turn on the cookie cache of
  Better Auth: the guard of the organization routes reads the row, but the endpoint would read the cookie. A
  caller could pass the guard as the owner of one organization and write to another.
- **WebSocket:** an open socket reads its session again after at most `WS_SESSION_REVALIDATE_MS` (1 minute). It closes
  when the session is revoked or expired, or the account is not active.
- **WebSocket while the database is down:** the socket stays open. It closes at the fifth failed read in a row, or at
  a failed read after five times `WS_SESSION_REVALIDATE_MS` without a good one. With the default, a revoked
  session can stay connected for six minutes. A new connection is always refused.
- **Handshake limit** for each client address: the larger of `THROTTLER_LIMIT` and `WS_CONNECTION_LIMIT_PER_IP` in
  `THROTTLER_TTL` seconds. A handshake that does not complete closes after 10 seconds.
- **The number of sessions has no limit.** Users list and revoke their devices through `/api/v1/sessions`.
