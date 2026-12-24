# Runbook — nestjs-fastify-nx

Operational runbook for on-call engineers. Each section follows the pattern:
**Symptom → Diagnostic → Action → Escalation**.

---

## 1. Outbox stuck

**Symptom:** Domain events stop flowing. Downstream listeners (audit-log, notifications) are silent. `outbox_events` rows accumulate with `"processedAt" IS NULL`.

Two alerts lead here. `OutboxLagHigh` (critical) means the oldest event still inside its retry
budget is more than 60 s old: the relay is behind or down, so start with the scheduler logs.
`OutboxEventsParked` (warning) means `outbox_parked_events` is above zero: the relay gave up on
those rows and will not retry them, so start with the first query and read `lastError`. Parked rows
do not count towards `outbox_lag_seconds`.

**Diagnostic:**

Prisma maps the table to snake_case but leaves column names camelCase, so every column here must
stay double-quoted — unquoted, Postgres folds it to lowercase and answers
`column "event_type" does not exist`.

```sql
-- Find events that have exhausted retry attempts (10 is the default OUTBOX_MAX_ATTEMPTS)
SELECT id, "eventType", "aggregateId", attempts, "createdAt", "lastError"
FROM outbox_events
WHERE "processedAt" IS NULL
  AND attempts >= 10
ORDER BY "createdAt" ASC
LIMIT 50;

-- Count stuck vs in-flight events
SELECT
  CASE WHEN attempts >= 10 THEN 'exhausted' ELSE 'retrying' END AS state,
  COUNT(*)
FROM outbox_events
WHERE "processedAt" IS NULL
GROUP BY 1;
```

```bash
# Check scheduler logs for relay errors
docker compose logs scheduler --tail=200 | grep -i "outbox\|error\|failed"
```

**Action:**

1. Fix the root cause (broken listener, downstream service down, schema mismatch).
2. Reset `attempts` to allow a replay — do this only after the root cause is fixed:

```sql
-- Reset specific event types for replay
UPDATE outbox_events
SET attempts = 0, "lastError" = NULL, "nextAttemptAt" = NULL
WHERE "processedAt" IS NULL
  AND "eventType" = 'users.registered'
  AND attempts >= 10;
```

Clearing `nextAttemptAt` matters: the relay only claims rows whose backoff window has elapsed, so
resetting `attempts` alone still leaves the row invisible until the last-stamped deadline passes.

Rows whose `lastError` starts with `Unsupported outbox schemaVersion` need no manual reset. The
relay that holds the lease revives the ones it can read when it takes over and once a minute while
it leads. A row that stays parked is newer than the relay that is leading: finish the scheduler
rollout instead of resetting it.

The same is true for rows whose `lastError` starts with `No listener registered for domain event`.
The relay revives them when it has a listener for the event type. If a row stays parked, deploy the
scheduler version that has the listener.

3. The scheduler's outbox relay picks up rows with `attempts < OUTBOX_MAX_ATTEMPTS` whose
   `nextAttemptAt` is null or already past, on the next poll cycle (`OUTBOX_POLL_INTERVAL_MS`,
   default 1 s). A row that is merely backing off is **not** stuck — check
   `SELECT "nextAttemptAt" FROM outbox_events WHERE id = …` before resetting anything.
4. Monitor `"processedAt"` population over the next minute.

**Escalation:** If events are still stuck after the reset, read the scheduler logs for `Outbox dispatch` errors. `OUTBOX_DISPATCH_TIMEOUT_MS` (default 30 s) bounds each listener dispatch. `OUTBOX_TX_TIMEOUT_MS` (default 30 s) bounds only the claim transaction. If the claim times out (Prisma `P2028`), reduce `OUTBOX_BATCH_SIZE` or increase `OUTBOX_TX_TIMEOUT_MS`, then redeploy.

---

## 2. DLQ full (BullMQ)

**Symptom:** `DeadLetterQueueNotEmpty` fires (`bullmq_dlq_depth` above zero for 5 minutes), or the worker stops processing jobs. Bull Board (`/api/admin/queues`) shows a large failed job count. New jobs queue but never complete.

**Diagnostic:**

```bash
# List failed jobs via Bull Board UI
open http://localhost:3000/api/admin/queues

# Or inspect via Redis CLI (failed jobs are a sorted set; dead letters wait in a list).
# Keys start with REDIS_QUEUE_PREFIX; replace `bull` below if you changed it.
redis-cli -h $REDIS_QUEUE_HOST -p $REDIS_QUEUE_PORT
> ZCARD bull:email-notification:failed
> ZRANGE bull:email-notification:failed 0 9
> LLEN bull:email-notification.dlq:wait
```

```bash
# Worker logs for the failure reason
docker compose logs worker --tail=200 | grep -E "failed|error|exception"
```

**Action:**

1. Identify the failure pattern (all same job type? started after a deploy?).
2. Fix the root cause in the worker handler.
3. Redeploy the worker: `docker compose up -d --no-deps worker`.
4. Replay failed jobs from Bull Board → select failed jobs → "Retry all" button.
   Or via Redis CLI — move jobs back to waiting:

```bash
# Retry all failed jobs in a queue (Bull Board preferred; CLI for automation).
# Replace `bull` with REDIS_QUEUE_PREFIX if you changed it.
redis-cli -h $REDIS_QUEUE_HOST -p $REDIS_QUEUE_PORT
> ZRANGE bull:email-notification:failed 0 -1
# Pipe each job ID through `bull:email-notification:retry <id>` using bullmq CLI if installed
```

5. Purge genuinely unrecoverable jobs (data from a bad deploy) after confirming replay is safe:
   Bull Board → "Clean" → select "failed" state → confirm.
6. Do step 5 for a job before you clear its dead letter. The scheduler compares the two queues every five minutes, and it adds the dead letter again while the original job is in the `failed` state.
   Clear the dead letters you have triaged: Bull Board lists `<queue>.dlq` next to each queue; remove single jobs there, or use the queue's "Empty" action, which removes every waiting job. `DeadLetterQueueNotEmpty` resolves once `bullmq_dlq_depth` is back to zero. A dead letter never expires on its own, and the scheduler only drops one whose original job later completed, so an entry whose original you purged in step 5 or that BullMQ already removed stays until you clean it here.

**Entries that clear themselves:** the scheduler removes a DLQ entry when a later run of the same job succeeds.

**Emails with a secret link:** the DLQ entry of a verification, reset, deletion or invitation email does not hold the body. The failed job keeps it for 48 hours, the longest lifetime of a link. After that, the user must request a new email.

**Redis outage right after delivery:** the worker keeps retrying the `<REDIS_QUEUE_PREFIX>:email:sent:<jobId>` marker for up to ten minutes, so a job replayed after its lock expired does not send the email again. `Email delivered but sent-marker persistence failed` in the log means the window ran out and a replay of that job can send a duplicate.

**Escalation:** If the queue fills faster than the worker can drain (sustained spike), scale the worker replicas via your orchestrator or raise the per-queue concurrency: `WORKER_EMAIL_CONCURRENCY` for the email queue, `WORKER_UPLOAD_CONCURRENCY` for upload verification. There is no `BULLMQ_CONCURRENCY` variable. Alert the team if a runaway job producer is suspected.

---

## 3. Audit log missing events

**Symptom:** Compliance query returns fewer audit records than expected. Users report actions not appearing in the audit trail.

**Diagnostic:**

```bash
# Check audit-log listener logs for subscription errors.
# With EVENT_PUBLISHER_DRIVER=outbox the listener runs in the SCHEDULER — that is where the relay
# republishes events. Check api only when running the inprocess driver.
docker compose logs scheduler --tail=500 | grep -i "audit"

# Check if outbox relay is delivering the events
docker compose logs scheduler --tail=200 | grep "outbox"
```

```sql
-- Check if outbox has the event but audit_logs does not.
-- AuditLogListener writes the event's aggregateId to "userId" and its eventType to action, so those
-- are what the two tables join on — audit_logs has no entity/aggregate column of its own.
-- This is correct for users.* only. For organizations.* the column is NULL, because the triggers do
-- not know the actor; metadata->>'memberUserId' holds the affected member. Rows written before this
-- rule hold the affected member in both places.
SELECT o."eventType", o."aggregateId", o."processedAt", o."lastError"
FROM outbox_events o
WHERE o."eventType" LIKE 'users.%'
  AND o."createdAt" > NOW() - INTERVAL '1 hour'
  AND NOT EXISTS (
    SELECT 1 FROM audit_logs a
    -- audit_logs."userId" is uuid, outbox_events."aggregateId" is text; cast the uuid side, since
    -- casting the text side throws outright on any aggregate id that is not a uuid.
    WHERE a."userId"::text = o."aggregateId"
      AND a.action = o."eventType"
      AND a."createdAt" > o."createdAt" - INTERVAL '5 seconds'
  )
ORDER BY o."createdAt" DESC
LIMIT 20;
```

**Action:**

1. If outbox rows show `"processedAt" IS NOT NULL` but audit rows are absent: the audit listener did not run. It cannot fail silently, because it subscribes with `suppressErrors: false`, and an error keeps the row unprocessed. Check that `AuditLogListenersModule` is in `apps/scheduler/src/app/app.module.ts`, redeploy the scheduler, then replay the event with step 3.
2. If outbox rows show `"processedAt" IS NULL` and a `"lastError"`: a listener failed. Correct the cause that `"lastError"` names, then replay the event with step 3. If `"lastError"` is empty, the relay is stuck — follow the **Outbox stuck** runbook section above.
3. To replay a specific event, reset its `attempts` and `"processedAt"`:

```sql
UPDATE outbox_events
SET attempts = 0, "processedAt" = NULL, "lastError" = NULL
WHERE id = '<event-uuid>';
```

**Escalation:** If missing audit records span a time window matching a deployment, check whether a migration altered the `audit_logs` partition for that month. Verify partition existence:

```sql
SELECT inhrelid::regclass FROM pg_inherits
WHERE inhparent = 'audit_logs'::regclass
ORDER BY 1;
```

If the partition of the current month is missing, for example after a restore, restart the scheduler. The leader creates the missing partitions at startup.

---

## 4. Redis down

**Symptom:** API returns 503 on health check (`/api/v1/health/ready`). BullMQ job processing halted. Rate-limited sign-in routes answer 503.

**Diagnostic:**

```bash
# Check Redis container status
docker compose ps redis-cache redis-queue

# Ping Redis directly
redis-cli -h $REDIS_CACHE_HOST -p $REDIS_CACHE_PORT ping
redis-cli -h $REDIS_QUEUE_HOST -p $REDIS_QUEUE_PORT ping

# Check Redis logs
docker compose logs redis-cache --tail=100
docker compose logs redis-queue --tail=100
```

**Fallback behavior while Redis is down:**

- **Session auth**: unaffected. Better Auth is not configured with `secondaryStorage`, so sessions
  always resolve against Postgres — there is no Redis path to lose.
- **BullMQ**: A new job is refused immediately. Nothing waits in memory.
  The queue client retries reconnecting indefinitely with a 3 s cap, so it recovers on its own once
  Redis is back — no restart needed.
- **Cache (redis-cache)**: Cache misses — all reads go to DB. Expect elevated DB CPU.
- **Socket.io pub/sub**: Open sockets stay connected. Only the delivery between api replicas stops until Redis is back.

**Action:**

1. Restart the affected Redis container:

```bash
docker compose restart redis-cache
# or
docker compose restart redis-queue
```

2. If the container won't start (OOM, disk full), check host resources:

```bash
df -h        # disk usage
free -m      # memory
docker stats # per-container resource use
```

3. If data persistence is needed (RDB/AOF): verify the volume is intact before restart.
4. After restart, confirm health endpoint returns 200:

```bash
curl -s http://localhost:3000/api/v1/health/ready | jq .
```

**Escalation:** If Redis stops again because of memory (OOM killer), increase the memory limit of that container. Do not set an eviction policy on `redis-queue`: BullMQ needs `noeviction`, and an evicted key is a lost job. You can set `maxmemory-policy allkeys-lru` on `redis-cache` only. An evicted key there resets a rate limit or removes an idempotency record. Engage infrastructure team if running on managed Redis (ElastiCache, Upstash, Redis Cloud).

---

## 5. Migration fail

**Symptom:** Deployment pipeline fails at the migration step. The `migration` container exits non-zero. API/worker containers hang in "Created" state because `service_completed_successfully` is not satisfied.

**Restore service first.** `docker compose up -d` already removed the containers of the previous release. Set `APP_IMAGE` to the digest of that release. Then start the apps without the migration:

```bash
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml up -d --no-deps api worker scheduler
```

Do not use a plain `up -d` with the older images. `prisma migrate deploy` stops with `P3009` until you resolve the failed record.

**Diagnostic:**

```bash
# See the exact migration error
docker compose logs migration

# Check which migration failed
docker compose exec postgres psql -U postgres -d nestjs_db \
  -c "SELECT migration_name, finished_at, applied_steps_count, logs
      FROM _prisma_migrations
      WHERE finished_at IS NULL OR applied_steps_count = 0
      ORDER BY started_at DESC LIMIT 5;"
```

**Action:**

1. **Do not retry the migration** until the root cause is understood — a half-applied migration with destructive DDL (DROP COLUMN, etc.) may leave the schema inconsistent.

2. If the migration is idempotent and safe to re-run (e.g. a connectivity blip caused the failure):

```bash
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml run --rm migration
```

3. If the migration applied partial DDL and must be rolled back:

```bash
# Connect to DB and inspect current schema state
docker compose exec postgres psql -U postgres -d nestjs_db

# Manually reverse the DDL if no automatic rollback exists (Prisma does not
# generate down migrations — the rollback SQL must be written manually).
# Example: if a column was added and needs removal:
# ALTER TABLE users DROP COLUMN IF EXISTS new_column;
```

4. After manual rollback, mark the failed migration as rolled back:

```sql
-- Remove the failed migration record so Prisma can reapply it cleanly
DELETE FROM _prisma_migrations WHERE migration_name = '20260516_failing_migration';
```

5. Fix the failed migration file, commit, and redeploy. A migration that failed did not apply, so you can edit it. In production, never edit a migration that applied successfully: write a new migration instead (see 5a).

**Prevention:**

- Always use additive-only migrations in production (add columns nullable first, backfill, then add NOT NULL constraint in a second migration).
- Test migrations against a production-sized DB snapshot in staging before merging.
- Take a backup immediately before any migration run: `./scripts/pg-backup.sh backup` (see **Backups** below).

**Escalation:** If the schema is in an unknown state and the DB cannot be brought back online, restore the backup taken before the migration run with `./scripts/pg-backup.sh restore <dump-file>`. This assumes such a backup exists — the repo ships the script but does NOT schedule it; if your deployment has no pre-migration backup, there is nothing to restore from, so wire the backup into your rollout before relying on this step. Engage the DBA team and document the incident timeline.

### 5a. Checksum drift on an applied migration

**Symptom:** An object of the current `migration.sql` is absent from the database, or `prisma migrate dev` reports that an applied migration was modified. The checksum in `_prisma_migrations` does not match the file on disk. `prisma migrate deploy` and `prisma migrate status` do not compare the checksum: they report that the database is up to date and exit with code 0.

**Root cause:** Someone edited a migration after a database applied it, or the project took an update from the boilerplate. The boilerplate folds each schema change into `20260501000000_init` ([Database Migrations](./deployment.md#database-migrations)).

**Diagnostic:**

```bash
# Show the recorded checksums
docker compose exec postgres psql -U postgres -d nestjs_db \
  -c "SELECT migration_name, checksum FROM _prisma_migrations ORDER BY started_at;"

# Compute the checksum of the file on disk (Prisma stores the SHA-256 hex digest)
sha256sum prisma/migrations/<migration_name>/migration.sql | cut -d ' ' -f 1
```

**Action:**

1. Restore the edited `migration.sql` to the content of the release that the database applied.
2. Move the intended change into a new migration: `pnpm db:migrate --create-only --name <slug>`. Add any custom SQL to the new file before you apply it.
3. Build and publish a migration image that contains both files, and set `MIGRATION_IMAGE` to its digest. The container applies only the files in its image.
4. Re-run deploy: `docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml run --rm migration`.

**After an update from the boilerplate.** The boilerplate changes `init` in place. A project that deployed an older `init` shows drift on `20260501000000_init` although nobody in the project edited it. In that case only:

1. Run `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`. If it prints an empty migration, the tables, columns, indexes and constraints match.
2. Compare the objects `prisma migrate diff` does not see: functions, triggers, policies, row security and check constraints. Compare them by definition, because a release can change the body of a function without changing its name. Run this query on the live database, and on a scratch database of the same PostgreSQL major version that applied the current `init` and any later migrations, then `diff` the two outputs. The first line makes both sessions print names the same way:

```sql
SET search_path TO public, pg_catalog;

WITH own_functions AS (
  SELECT p.oid, p.oid::regprocedure::text AS name
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prokind = 'f'
     AND NOT EXISTS (
       SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
     )
)
SELECT 'function' AS kind, name, md5(pg_get_functiondef(oid)) AS fingerprint
  FROM own_functions
UNION ALL
SELECT 'public execute', name, has_function_privilege('public', oid, 'EXECUTE')::text
  FROM own_functions
UNION ALL
SELECT 'trigger', c.relname || '.' || t.tgname, concat(t.tgenabled, '/', md5(pg_get_triggerdef(t.oid)))
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal AND NOT c.relispartition
UNION ALL
SELECT 'policy', tablename || '.' || policyname,
       md5(concat_ws('|', permissive, roles::text, cmd, coalesce(qual, ''), coalesce(with_check, '')))
  FROM pg_policies
 WHERE schemaname = 'public'
UNION ALL
SELECT 'row security', c.relname, concat(c.relrowsecurity, '/', c.relforcerowsecurity)
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
UNION ALL
SELECT 'check', c.relname || '.' || con.conname, md5(pg_get_constraintdef(con.oid))
  FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
 WHERE con.connamespace = 'public'::regnamespace AND con.contype = 'c' AND NOT c.relispartition
ORDER BY 1, 2;
```

The query leaves the monthly `audit_logs` partitions out, because the two databases hold different months. On the live database this query must return no rows; run `ALTER TABLE public."<name>" ENABLE ROW LEVEL SECURITY` for each partition it lists:

```sql
SELECT c.relname
  FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
 WHERE i.inhparent = 'public.audit_logs'::regclass AND NOT c.relrowsecurity;
```

3. Read the diff row by row. A checksum update does not run DDL.
   - **A row is missing from the live output, or its fingerprint differs.** Run the matching statements from the current `migration.sql`, each object's statements inside one `BEGIN … COMMIT`, so that no session sees the object missing, without its trigger or policy, or executable by `PUBLIC`:
     - A function: its `CREATE OR REPLACE FUNCTION` together with the `REVOKE` that follows it. Replacing a function keeps its old privileges, and a new function is executable by `PUBLIC` until it is revoked, which is what the `public execute` row shows. If PostgreSQL refuses the replacement because the return type or a parameter name changed, drop the function first.
     - A trigger or a policy: drop it and create it again in the same transaction. The letter before the slash in a trigger row is its enabled state: `O` is restored with `ENABLE TRIGGER`, `R` with `ENABLE REPLICA TRIGGER`, `A` with `ENABLE ALWAYS TRIGGER`.
     - Row security: the two flags are `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`; set both to match the scratch output (`DISABLE` and `NO FORCE` are the opposites).
     - A check constraint: look for rows that break the new rule first, then swap it in one statement (`ALTER TABLE … DROP CONSTRAINT …, ADD CONSTRAINT …`) so that a failure leaves the old constraint in place. The statement locks the table while it validates every row.
   - **A row exists only in the live output.** It is either an object of a migration the scratch database did not apply, or one the current `init` no longer creates. Drop the second kind.
   - **After any of these,** run the runtime grants again (`docker compose -f docker/compose.yml -f docker/compose.prod.yml run --rm --no-deps db-grants`): a function that was dropped and created again has lost the `EXECUTE` grant the scheduler role needs.
4. When the schema and every fingerprint match, store the new checksum:

```bash
docker compose exec postgres psql -U postgres -d nestjs_db <<'SQL'
UPDATE _prisma_migrations
   SET checksum = '<the 64-character digest printed by sha256sum>'
 WHERE migration_name = '20260501000000_init';
SQL
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml run --rm migration
```

**Escalation:** If `prisma migrate diff` shows real schema differences, do not update the checksum. Restore a backup taken before the change (`./scripts/pg-backup.sh restore <dump-file>`), or apply the missing DDL first. Never resolve drift on a database whose schema you did not verify.

---

### 5b. "Applied migration missing from local directory"

**Symptom:** `prisma migrate dev` reports a migration that `_prisma_migrations` records but that does not exist on disk.

**Root cause:** Someone deleted or renamed an applied migration folder. Do not do this: keep every applied migration folder. A project that took an update from the boilerplate can also see this for a migration that the boilerplate folded into `init`.

**Action:**

1. If the folder was deleted or renamed in your branch, restore it.
2. On a dev or sandbox database only, `prisma migrate reset` rebuilds the database. It deletes all data.
3. After an update from the boilerplate only: confirm that the live database already contains the DDL of the missing migration. Run `prisma migrate diff --from-config-datasource --to-migrations prisma/migrations --script`. An empty output means that they match. Then delete the ledger row and re-run deploy:

```bash
docker compose exec postgres psql -U postgres -d nestjs_db \
  -c "DELETE FROM _prisma_migrations WHERE migration_name = '<missing_migration_name>';"
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml run --rm migration
```

**Escalation:** Do not delete a ledger row until you have verified the live schema.

---

## 6. Metrics endpoint unreachable or leaking

**Symptom:** Prometheus scrape jobs return 403 or connection refused. Or, conversely, `/metrics` is accidentally reachable from the public internet.

**Diagnostic:**

```bash
# Confirm ENABLE_METRICS=true in the running container
docker compose exec api env | grep METRICS

# Check what IP the Prometheus pod sees as the source
# (must match a CIDR in METRICS_ALLOW_CIDRS or loopback)
curl -v http://<api-host>:3000/metrics 2>&1 | grep "< HTTP"
```

**IP allow-list gotcha:** The guard uses `socket.remoteAddress` (the TCP peer), **not** `X-Forwarded-For`. With `TRUST_PROXY_CIDRS` set, `req.ip` resolves from that header, so the guard does not use it. Configure `METRICS_ALLOW_CIDRS` with the direct peer IPs reaching the API process:

- In Kubernetes: the Prometheus pod CIDR (e.g. `10.244.0.0/16`), not the node external IP.
- Do not add the address of a load balancer that also serves public traffic. The guard then accepts each of its clients, for `/metrics` and for `/api/v1/health/dependencies`. Block these two paths at the proxy.

**Action:**

1. Set `METRICS_ALLOW_CIDRS` to the Prometheus scraper's pod CIDR or IP.
2. Preferred: bind `/metrics` on a separate internal port via reverse proxy (nginx `location /metrics { deny all; }` on the public vhost, separate internal vhost for Prometheus).
3. Restart the API container for env changes to take effect.

**Escalation:** If metrics are confirmed reachable from the public internet, treat as a security incident — Prometheus metrics expose internal labels, queue depths, and memory usage that aid attackers in profiling the system. Rotate any secrets that may appear in metric labels, restrict access immediately, and review ingress firewall rules.

### 6a. BullMQ counters and the leader-elected collector

`bullmq_jobs_total` and `bullmq_queue_depth` are written by a leader-elected collector: only the
process holding the `bull:*:leader` Redis lease updates them, and it resets its gauges when
leadership is lost. A scrape of one instance therefore reports the true cluster value — **sum the
series, never divide by the replica count.** Dividing under-counts real failures by N and SLO
alerts silently under-fire.

```promql
# Correct: one writer per cluster
sum(rate(bullmq_jobs_total{status="failed"}[5m]))
```

The `bullmq_job_duration_seconds` histogram records per-instance observations and is not
leader-gated; quantile queries across replicas are fine.

---

## 7. Upload bucket fills up with orphan objects

**Symptom:** S3 bucket size grows beyond what active users justify; many objects under `uploads/` were never referenced from any domain entity.

**Root cause:** The upload flow is presign -> browser POST -> confirm. A client can abandon staging, or the API can crash between S3 finalization and its HTTP response. Final objects can also outlive a user unless ownership is tracked durably.

**Mitigation in code:** presign writes staging under `uploads/`. Confirm creates a `stored_files` row before copying the exact ETag-checked version to a fresh `files/` key; with `MALWARE_SCANNER_ENABLED=true` the row advances to `VERIFYING` and then a verification job is added. If the queue refuses the job, a scheduled command adds it again within a minute. The default `false` verifies magic bytes inline and returns `READY`. Retrying after a lost response recovers the same database record and final object. The hourly file cleanup (`ReclaimStaleUploadsHandler` in `modules/upload`) claims stale/rejected rows with optimistic concurrency before deleting S3 data. The daily orphan sweep (`ReclaimOrphanedUploadsHandler`) removes the files of a deleted organization and all files of a deleted user, also the files that this user added to an organization that still exists. The sweep reads up to `STORED_FILE_PURGE_MAX_BATCHES` pages in each run. It steps over a file that still waits for its malware scan, and the next run continues at the last position. Abandoned staging remains bounded by the lifecycle rule below.

A copy timeout does not prove that the write failed. Keep the reserved row even when the destination cannot be checked: the lifecycle rule does not cover `files/`. A retry checks the reserved object's size and content type (its ETag can change under encryption). If missing, it refreshes the reservation and repeats the conditional copy to the same key only for the original staging ETag. If the staged object was replaced, the retry returns a permanent 409 `upload_source_changed`, and the client must request a new presigned upload. Stale cleanup leaves soft-deleted pending files for the retention purge, while rejected files still follow quarantine cleanup.

**Required bucket lifecycle rule (apply at infra time, NOT in code):**

```json
{
  "Rules": [
    {
      "ID": "expire-uncommitted-uploads",
      "Status": "Enabled",
      "Filter": { "Prefix": "uploads/" },
      "Expiration": { "Days": 1 }
    }
  ]
}
```

No code path tags objects; the rule is prefix-filtered only. Presign never sets a `tagging` field,
and there is no `committed=false` tag to filter on — a tag-filtered rule matches zero objects and
abandoned staging grows forever (apply via `aws s3api put-bucket-lifecycle-configuration --bucket <name> --lifecycle-configuration file://lifecycle.json`).

**Bundled Garage:** `garage-init` applies the same prefix-filtered expiry rule on every boot (`docker/garage/provision.sh`).

**Action when bucket already bloated:** list objects under `uploads/` older than the retention window via `aws s3api list-objects-v2 --prefix uploads/`, then bulk delete. Cost-wise the lifecycle rule is the right long-term fix; manual cleanup is one-time.

**Escalation:** If orphan rate is high (>10% of total uploads), investigate whether legitimate clients are failing to call `/confirm` (network errors, FE bug, mobile background suspend). There is no `s3_bucket_object_count` metric; compare the bucket's object count from the provider console with the confirmed-upload counter.

---

## 8. Outbox cleanup (retention purge)

**Symptom:** `outbox_events` table keeps growing even though events are being processed normally. `processedAt IS NOT NULL` row count climbs unbounded.

**Root cause:** The outbox relay sets `processedAt` but never deletes rows. The daily purge cron (03:15 UTC, `OutboxRetentionService` in `infra/messaging`) removes processed rows older than `OUTBOX_RETENTION_DAYS` (default 7). If the scheduler is down or the cron keeps erroring, rows accumulate.

**Diagnostic:**

```sql
-- How many processed rows are older than the retention window?
SELECT count(*)
FROM outbox_events
WHERE "processedAt" IS NOT NULL
  AND "createdAt" < NOW() - INTERVAL '7 days';

-- How many unprocessed rows exist? (the 03:15 cron never deletes them; the 03:50 UTC cron deletes a
-- parked row after OUTBOX_PARKED_RETENTION_DAYS, 30 by default, and logs it)
SELECT count(*)
FROM outbox_events
WHERE "processedAt" IS NULL;
```

Check if the purge cron ran recently:

```bash
docker compose logs scheduler --tail=500 | grep -i "outbox purge"
```

**Manually trigger a purge run** (without restarting the container):

```bash
# Connect a psql session and run the equivalent batched DELETE directly
docker compose exec postgres psql -U postgres -d nestjs_db <<'SQL'
DO $$
DECLARE
  deleted int;
  total   int := 0;
BEGIN
  LOOP
    DELETE FROM outbox_events
      WHERE id IN (
        SELECT id FROM outbox_events
         WHERE "processedAt" IS NOT NULL
           AND "createdAt" < NOW() - INTERVAL '7 days'
         LIMIT 1000
      );
    GET DIAGNOSTICS deleted = ROW_COUNT;
    EXIT WHEN deleted = 0;
    total := total + deleted;
  END LOOP;
  RAISE NOTICE 'Purged % row(s)', total;
END;
$$;
SQL
```

**Action:**

1. Confirm the scheduler container is running: `docker compose ps scheduler`.
2. Check logs for purge errors: `docker compose logs scheduler --tail=200 | grep -E "purge|error"`.
3. If the cron has been silently failing (for example `permission denied for table outbox_events`), fix the root cause and redeploy the scheduler.
4. If the backlog is very large (millions of rows), raise `OUTBOX_PURGE_MAX_BATCHES` temporarily — the default cap of `200 × 1000 = 200k rows/run` may not drain the backlog in a single nightly run. Set `OUTBOX_PURGE_MAX_BATCHES=5000` and redeploy the scheduler, then revert after the backlog is clear.

**Monitoring:**

```sql
-- Daily trend: rows purged vs rows inserted (proxy for event rate)
SELECT date_trunc('day', "createdAt") AS day,
       count(*) FILTER (WHERE "processedAt" IS NOT NULL) AS processed,
       count(*) FILTER (WHERE "processedAt" IS NULL)     AS pending
FROM outbox_events
GROUP BY 1
ORDER BY 1 DESC
LIMIT 14;
```

If `ENABLE_METRICS=true`, the `outbox_lag_seconds` gauge reflects the age of the oldest event still inside its retry budget in real time — alert when it trends upward after the relay is healthy. Parked rows are reported separately by `outbox_parked_events`.

**Escalation:** If processed rows accumulate despite the purge running successfully (i.e. the cron completes but `count(*)` still climbs), the event volume exceeds `OUTBOX_PURGE_MAX_BATCHES × OUTBOX_PURGE_BATCH_SIZE`. The log then shows `Outbox purge reached its batch limit; rows may remain`. Calculate the required cap:

```text
required_max_batches = ceil(daily_event_volume / OUTBOX_PURGE_BATCH_SIZE)
```

Set `OUTBOX_PURGE_MAX_BATCHES` to at least that value and redeploy.

---

## 9. Tampered upload (declared MIME ≠ actual binary)

**Symptom:** Worker log entry like `upload-verification: signature rejected — deleting object`. The object disappears without a `/confirm` follow-through visible to the client.

**Cause:** Magic-byte verification runs in one of two places depending on `MALWARE_SCANNER_ENABLED`:

- **`false` (default):** `confirm` reads the first 16 bytes inline in the API, runs `detectFileType()` from `libs/modules/src/upload/domain/file-signature.ts`, and returns `READY` (or deletes the object and rejects the confirm) in the same request. There is no worker job and no `VERIFYING` state.
- **`true`:** `confirm` advances the row to `VERIFYING`, enqueues an `UploadVerificationProcessor` job in the worker, and the worker reads the object via S3 `GetObject Range` and deletes it if the signature contradicts the MIME declared at presign time.

Both paths catch `.exe` renamed to `.png`. Check `MALWARE_SCANNER_ENABLED` first: with the default you will find the deletion in the **API** logs, not the worker.

**Diagnostic:**

- `false`: API logs around the confirm request (`docker compose logs api | grep "<key>"`).
- `true`: Bull Board `http://localhost:3000/api/admin/queues` → `upload-verification` queue; worker logs for the key.

**Action:**

1. Genuine tampering — no action needed beyond noting the source IP in audit logs.
2. False positive on a legitimate format — extend `SIGNATURES` in `libs/modules/src/upload/domain/file-signature.ts` to recognize the binary header, add a unit test, redeploy worker.
3. Repeated false positives from a single user — review whether the allow-list in the `presign` DTO is too narrow for the use case.

**Escalation:** Surge of deletions correlated with a single IP range may indicate an automated probe. Tighten `/upload/presign` rate-limit (currently 10/min per client IP address — see `PRESIGN_LIMIT` in `upload.controller.ts`) or add a global ban list.

## 10. Compromised or leaked API key

**Symptom:** a key appears in a paste site, a client log, or an audit trail shows calls from an
unexpected source.

**Cause:** the raw key was captured somewhere after issuance. Only a SHA-256 digest is stored
server-side, so the leak is always on the holder's side — a CI log, an env dump, a shared file.

**Diagnostic:**

```bash
# Which keys exist for the tenant, and when each was last used
psql "$DATABASE_URL" -c "SELECT id, name, prefix, \"lastUsedAt\", \"expiresAt\", \"revokedAt\"
  FROM api_keys WHERE \"organizationId\" = '<org-uuid>' ORDER BY \"createdAt\" DESC;"
```

`lastUsedAt` is correct to one minute: the server writes it at most once a minute for each key.

The `prefix` column is the non-secret leading fragment shown in the UI — match the leaked value's
first characters against it to identify the key without ever handling the secret.

**Action:**

1. Revoke immediately — takes effect on the next request, there is no cache to invalidate:
   `DELETE /api/v1/api-keys/{id}` (needs `api_key:revoke`), or as a break-glass measure
   `UPDATE api_keys SET "revokedAt" = NOW() WHERE id = '<uuid>';`
2. Issue a replacement and hand it to the integration owner. The raw value appears once, in the
   creation response.
3. Review what the key could reach: `SELECT scopes FROM api_keys WHERE id = '<uuid>';` — the blast
   radius is exactly those scopes, and never more than the issuer held.
4. Check `audit_logs` for the window between leak and revocation.

**Escalation:** if several keys of one tenant leak together, the leak is upstream of any single key
— treat the tenant's credential handling as compromised rather than rotating one at a time.

**Prevention:** set `expiresAt` when issuing. An unbounded key is a credential nobody will ever
remember to rotate.

## 11. Notifications are not appearing

**Symptom:** `GET /api/v1/notifications` stays empty although members are being added or their
roles changed.

**Cause:** notifications are written by `MembershipNotificationListener`, which subscribes to
`organizations.member_added` / `organizations.member_role_updated`. Those events reach a listener
only in the process the **outbox relay** runs in — the scheduler. If the scheduler is not running
`NotificationsListenersModule`, nothing is ever written, and no error appears anywhere: the events
are delivered to a process with no subscriber.

**Diagnostic:**

```bash
# 1. Are the events being produced at all?
psql "$DATABASE_URL" -c "SELECT \"eventType\", COUNT(*), MAX(\"createdAt\")
  FROM outbox_events WHERE \"eventType\" LIKE 'organizations.%' GROUP BY 1;"

# 2. Is the relay draining them? (processedAt NULL = still pending)
psql "$DATABASE_URL" -c "SELECT COUNT(*) FROM outbox_events
  WHERE \"processedAt\" IS NULL AND \"eventType\" LIKE 'organizations.%';"

# 3. Is the scheduler loading the listener slice?
docker compose logs scheduler | grep -i "NotificationsListenersModule\|MembershipNotificationListener"
```

**Action:**

1. Events missing entirely → the Postgres triggers are the producer; see section 1 (outbox stuck)
   and confirm the trigger exists on `members`.
2. Events present but unprocessed → outbox relay problem, section 1.
3. Events processed but no rows in `notifications` → the scheduler is not importing
   `NotificationsListenersModule` (`apps/scheduler/src/app/app.module.ts`). This is the failure mode
   that shipped once already: the listener lived only in `api`, where no relay runs.

**Note:** a redelivered event is a no-op, not a duplicate — the notification id is derived from the
outbox `eventId` and the repository treats the resulting primary-key collision as the idempotency
signal. An event whose recipient or organization was deleted before delivery is a no-op too: the
insert fails on the `notifications_userId_fkey` or `notifications_organizationId_fkey` foreign key,
nothing is left to deliver, and the event is marked processed without a row. Any other insert error
still fails the dispatch and is retried.

## 12. Backups

**Reality check:** this repo does NOT schedule database backups. It ships `scripts/pg-backup.sh` (on-demand `pg_dump` in custom format) so the restore steps elsewhere in this runbook have something to restore from — but scheduling and off-host retention are the operator's responsibility. A backup on the same volume/host as the database it protects is not a backup.

**On-demand backup:**

```bash
./scripts/pg-backup.sh backup ./backups        # writes ./backups/<db>-<UTC-timestamp>.dump
# then copy the artifact OFF-HOST (object storage that is NOT the app's own Garage/S3)
```

Only the account that runs the script can read a new dump. Restrict the older ones once:
`chmod 700 ./backups && chmod 600 ./backups/*.dump`.

**Restore (destructive — overwrites the target DB):**

```bash
./scripts/pg-backup.sh restore ./backups/<db>-<timestamp>.dump
```

The restore replaces the `public` schema in one transaction, so a damaged dump leaves the current data
in place. It first writes the decompressed SQL to `/tmp` in the PostgreSQL container: leave room for it.
On a new server, start the stack once before the restore. The migration and `db-grants` create the three
runtime roles that the dump refers to.

**In production**, the script needs the production compose files and the schema owner. Its defaults
point at the dev stack. This cron entry makes one backup each day at 02:15 (host time). Replace the
values in angle brackets. The script uses `docker compose exec`, so it does not work on a Swarm stack:

```cron
15 2 * * * cd <repo-dir> && COMPOSE_FILES="docker/compose.yml -f docker/compose.prod.yml" POSTGRES_USER=<POSTGRES_ADMIN_USER> ./scripts/pg-backup.sh backup <backup-dir> && <copy-off-host-command>
```

**Before going to production, wire this in:**

- Schedule it (cron / systemd timer / CI job) at a cadence that matches your RPO.
- Push each dump to durable, off-host storage with its own retention policy.
- Periodically test a restore into a scratch DB — an untested backup is a guess.
- For low-RPO needs, graduate from logical dumps to continuous WAL archiving (pgBackRest / wal-g) against a managed Postgres or a replica; `pg_dump` alone cannot give point-in-time recovery.
