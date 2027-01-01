# Runbook

For on-call engineers. In each section: symptom, diagnostic, action, escalation.

- `docker compose` means `docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml`.
- Run the SQL as the schema owner. The app roles cannot update `outbox_events`, and row-level security
  hides `audit_logs` from them:
  `docker compose exec postgres psql -U <POSTGRES_ADMIN_USER> -d nestjs_db`.
- Column names are camelCase. Without double quotes, PostgreSQL answers `column "eventtype" does not exist`.
- Both Redis instances need a password: set `REDISCLI_AUTH` for `redis-cli`.

## 1. Outbox stuck

**Symptom:** Listeners (audit log, notifications) are silent. `outbox_events` rows with
`"processedAt" IS NULL` accumulate.

| Alert                          | Meaning                                                                                                | Start with                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| `OutboxLagHigh` (critical)     | The oldest event inside its retry budget is older than 60 s. The relay is behind or down               | The scheduler logs                  |
| `OutboxEventsParked` (warning) | `outbox_parked_events` is above zero. The relay gave up on these rows. `outbox_lag_seconds` omits them | The first query. Read `"lastError"` |

**Diagnostic:**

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
docker compose logs scheduler --tail=200 | grep -i "outbox\|error\|failed"
```

A row with `"nextAttemptAt"` in the future is in backoff, not stuck. Do not reset it.

**Action:**

1. Correct the root cause first: a broken listener, a downstream service or a schema mismatch.
2. Reset the parked rows. Clear `"nextAttemptAt"` too: the relay does not claim a row before that time.

   ```sql
   UPDATE outbox_events
   SET attempts = 0, "lastError" = NULL, "nextAttemptAt" = NULL
   WHERE "processedAt" IS NULL
     AND "eventType" = 'users.registered'
     AND attempts >= 10;
   ```

3. Check that `"processedAt"` fills in the next minute. The relay polls each `OUTBOX_POLL_INTERVAL_MS`
   (1 s).

**Rows that need no reset.** The relay revives these rows when it takes the lease and once a minute. If a
row stays parked, deploy the correct scheduler version:

| `"lastError"` starts with                 | The leader needs                |
| ----------------------------------------- | ------------------------------- |
| `Unsupported outbox schemaVersion`        | A version that can read the row |
| `No listener registered for domain event` | A version that has the listener |

**Escalation:** Read the scheduler logs for `Outbox dispatch` errors.
See [Domain events hang or time out](./troubleshooting.md#domain-events-hang-or-time-out).

## 2. DLQ full (BullMQ)

**Symptom:** Bull Board (`/api/admin/queues`) shows many failed jobs, or one of these alerts fires:

| Alert                     | Condition                                          |
| ------------------------- | -------------------------------------------------- |
| `QueueNotConsumed`        | The oldest waiting job is older than 5 minutes     |
| `QueueBacklogHigh`        | More than 1000 jobs wait for 10 minutes            |
| `QueueFailuresRising`     | More than 0.1 failed jobs per second for 5 minutes |
| `DeadLetterQueueNotEmpty` | `bullmq_dlq_depth` is above zero for 5 minutes     |

With `SENTRY_DSN` set on the worker, each job that failed for good also makes one Sentry event with the tags
`queue`, `jobName` and `jobId`. Search for the `jobId` in Bull Board.

**Diagnostic:** The keys start with `REDIS_QUEUE_PREFIX` (default `bull`).

```bash
export REDISCLI_AUTH=$REDIS_QUEUE_PASSWORD
redis-cli -h $REDIS_QUEUE_HOST -p $REDIS_QUEUE_PORT
> ZCARD bull:email-notification:failed
> ZRANGE bull:email-notification:failed 0 9
> LLEN bull:email-notification.dlq:wait

docker compose logs worker --tail=200 | grep -E "failed|error|exception"
```

**Action:**

1. Find the pattern: one job type, or the start of a deploy.
2. Correct the worker and redeploy it: `docker compose up -d --no-deps worker`.
3. Replay the failed jobs: Bull Board → select the failed jobs → "Retry all".
4. Purge the jobs that you cannot recover: Bull Board → "Clean" → "failed".
5. Then clear the triaged dead letters in `<queue>.dlq`: remove single jobs, or use "Empty", which removes
   every waiting job. Do step 4 first: every five minutes the scheduler adds a dead letter again while its
   job is still in `failed`.

A dead letter never expires. The scheduler removes it only when a later run of the same job succeeds.

- **Emails with a secret link** (verification, reset, deletion, invitation): the dead letter does not hold
  the body. The failed job keeps it for 48 hours. After that, the user must request a new email.
- **`Email delivered but sent-marker persistence failed`** in the worker log: the worker could not write
  `<REDIS_QUEUE_PREFIX>:email:sent:<jobId>` in ten minutes. A replay of that job can send a duplicate.

**Escalation:** If the queue fills faster than it drains, add worker replicas or increase
`WORKER_EMAIL_CONCURRENCY` or `WORKER_UPLOAD_CONCURRENCY`. Look for a producer that adds jobs without limit.

## 3. Audit log missing events

**Symptom:** Actions do not appear in the audit trail.

**Diagnostic:** The listener runs in the **scheduler**, where the relay publishes the events.

```bash
docker compose logs scheduler --tail=500 | grep -i "audit\|outbox"
```

```sql
-- Events without an audit row. Correct for users.* only: in an organizations.* row, "userId" is the person
-- who made the change, and NULL for an API key, the system or a row from before the actor was recorded.
-- The affected member is in metadata->>'memberUserId'.
SELECT o."eventType", o."aggregateId", o."processedAt", o."lastError"
FROM outbox_events o
WHERE o."eventType" LIKE 'users.%'
  AND o."createdAt" > NOW() - INTERVAL '1 hour'
  AND NOT EXISTS (
    SELECT 1 FROM audit_logs a
    -- Cast the uuid side: a cast of "aggregateId" throws on an id that is not a uuid.
    WHERE a."userId"::text = o."aggregateId"
      AND a.action = o."eventType"
      AND a."createdAt" > o."createdAt" - INTERVAL '5 seconds'
  )
ORDER BY o."createdAt" DESC
LIMIT 20;
```

**Action:**

1. `"processedAt"` is set, but the audit row is absent: the listener did not run. Check that
   `AuditLogListenersModule` is in `apps/scheduler/src/app/app.module.ts`, redeploy, then replay.
2. `"processedAt"` is null with a `"lastError"`: a listener failed. Correct the cause, then replay. If
   `"lastError"` is empty, the relay is stuck: go to section 1.
3. Replay one event:

   ```sql
   UPDATE outbox_events
   SET attempts = 0, "processedAt" = NULL, "lastError" = NULL, "nextAttemptAt" = NULL
   WHERE id = '<event-uuid>';
   ```

**Escalation:** If the gap matches a deployment or a restore, check that the partition of the month exists.
If it is missing, restart the scheduler: the leader creates it at startup.

```sql
SELECT inhrelid::regclass FROM pg_inherits
WHERE inhparent = 'audit_logs'::regclass
ORDER BY 1;
```

## 4. Redis down

**Symptom:** `/api/v1/health/ready` returns 503. Jobs stop. Rate-limited sign-in routes answer 503.

**Diagnostic:**

```bash
docker compose ps redis-cache redis-queue
REDISCLI_AUTH=$REDIS_CACHE_PASSWORD redis-cli -h $REDIS_CACHE_HOST -p $REDIS_CACHE_PORT ping
REDISCLI_AUTH=$REDIS_QUEUE_PASSWORD redis-cli -h $REDIS_QUEUE_HOST -p $REDIS_QUEUE_PORT ping
docker compose logs redis-cache redis-queue --tail=100
```

**While Redis is down:**

- **Sessions** work. They are in PostgreSQL.
- **BullMQ** refuses a new job immediately. The client reconnects without a restart.
- **Socket.io** keeps open sockets. Delivery between api replicas stops.

**Action:**

1. `docker compose restart redis-cache` or `docker compose restart redis-queue`. Before you recreate
   `redis-queue`, check that its volume `redis_queue_data` is intact: it holds the jobs. `redis-cache` has
   no volume.
2. If the container does not start, check the host: `df -h`, `free -m`, `docker stats`.
3. Check the result: `curl -s http://localhost:3000/api/v1/health/ready | jq .`

**Escalation:** If the OOM killer stops Redis again, increase the memory limit of the container. Never set
an eviction policy on `redis-queue`: BullMQ needs `noeviction`, and an evicted key is a lost job.
`redis-cache` already uses `allkeys-lru`: an evicted key resets a rate limit or removes an idempotency record.

## 5. Migration fail

**Symptom:** The `migration` container exits non-zero. The api and worker containers stay in "Created".

**Restore service first.** `up -d` already removed the containers of the previous release. Set `APP_IMAGE`
to the digest of that release, then start the apps without the migration:

```bash
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml up -d --no-deps api worker scheduler
```

Do not use a plain `up -d` with the older images: it runs the older migration image again.

**Diagnostic:**

```bash
docker compose logs migration
docker compose exec postgres psql -U <POSTGRES_ADMIN_USER> -d nestjs_db \
  -c "SELECT migration_name, created_at FROM prisma.ledger ORDER BY id DESC LIMIT 5;"
```

**Action:**

1. A failed run changes nothing: all pending migrations run in one transaction. There is nothing to reverse
   or to mark as resolved.
2. Correct the cause. You can edit a migration that failed. Never edit one that applied in production: write
   a new migration.
3. Run it again: `docker compose run --rm migration`.

**Prevention:**

- Make additive changes only: add a nullable column, backfill, then add `NOT NULL` in a second migration.
- Test the migration on a production-sized snapshot.
- Take a [backup](#12-backups) immediately before each run.

**Escalation:** If the schema is in an unknown state, restore the backup from before the run:
`./scripts/pg-backup.sh restore <dump-file>`.

### 5a. The database has a different contract

**Symptom:** The migration stops with `MIGRATION.SIGNATURE_NOT_IN_GRAPH`, an app stops with
`CONTRACT.SIGNATURE_MISMATCH`, or an object of the current `init.sql` is absent.

**Cause:** Someone edited a migration that a database had applied, or the project took a boilerplate update.
The boilerplate changes `20260501T0000_init` in place
([Database Migrations](./deployment.md#database-migrations)).

**Do not run `prisma db update`**, although the error message suggests it. It deletes the partitions of
`audit_logs`.

**Diagnostic:** `pnpm prisma db verify --db "$DATABASE_DIRECT_URL"` compares tables, columns, indexes, checks
and policies.

**Action:**

1. Restore the edited migration to the content that the database applied.
2. Write the change as a new migration: `pnpm db:plan --name <slug> --from <last migration>`.
3. Publish a migration image with both migrations, and set `MIGRATION_IMAGE` to its digest.
4. Run `docker compose run --rm migration`.

**`MIGRATION.SCHEMA_VERIFY_FAILED` with `extra: …/system_access`.** An earlier version of `db-grants` created
this policy, and the contract did not declare it. Now the contract declares `<table>_system_access` for the
role `system_access`. In the new migration, before the other operations, use `rawSql()` to run the statements of
`roles.sql`, `DROP POLICY IF EXISTS system_access` on each table with row-level security, and the
`audit_logs_system_access` statement of `init.sql`. Run `db-grants` immediately after the migration: until then,
the scheduler sees no rows of these tables.

**New organization events have no actor in the audit log.** The database has the trigger functions of an earlier
`init`. In the new migration, use `rawSql()` to run the `outbox_actor` function and each
`emit_organization_*_outbox` function of `init.sql`. The apps work with the old and the new functions. Audit
rows that exist do not change.

**Functions and triggers.** `prisma db verify` does not see the objects of `init.sql`. Run this query on the
live database and on a scratch database of the same PostgreSQL major version with the current migrations.
Then `diff` the outputs:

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

The query omits the `audit_logs` partitions, because the months differ. On the live database, this query must
return no rows. For each partition that it lists, run
`ALTER TABLE public."<name>" ENABLE ROW LEVEL SECURITY`:

```sql
SELECT c.relname
  FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
 WHERE i.inhparent = 'public.audit_logs'::regclass AND NOT c.relrowsecurity;
```

**A row is missing in the live output, or its fingerprint differs.** Run the matching statements of the
current `init.sql`. Put the statements of each object in one `BEGIN … COMMIT`, so that no session sees the
object missing or executable by `PUBLIC`:

| Object           | Statements                                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Function         | `CREATE OR REPLACE FUNCTION` and the `REVOKE` after it: `PUBLIC` can execute a new function. If the return type or a parameter name changed, drop the function first          |
| Trigger, policy  | Drop it and create it again. The letter before the slash in a trigger row is its state: `O` = `ENABLE TRIGGER`, `R` = `ENABLE REPLICA TRIGGER`, `A` = `ENABLE ALWAYS TRIGGER` |
| Row security     | `ENABLE` / `DISABLE ROW LEVEL SECURITY`, then `FORCE` / `NO FORCE ROW LEVEL SECURITY`. Match both flags                                                                       |
| Check constraint | Find the rows that break the new rule first. Then `ALTER TABLE … DROP CONSTRAINT …, ADD CONSTRAINT …` in one statement. It locks the table while it validates                 |

**A row exists only in the live output.** The scratch database did not apply its migration, or the current
`init` no longer creates it. Drop the second kind.

**After each change,** run the grants again. A function that you dropped lost the `EXECUTE` grant of the
scheduler: `docker compose run --rm --no-deps db-grants`.

**Escalation:** If `prisma db verify` still shows another difference, do not sign the database. Restore a
backup from before the change, or apply the missing DDL first.

## 6. Metrics endpoint unreachable or leaking

**Symptom:** The scrape returns 403 or connection refused, or `/metrics` is reachable from the internet.

**Diagnostic:**

```bash
docker compose exec api env | grep METRICS   # ENABLE_METRICS must be true
curl -v http://<api-host>:3000/metrics 2>&1 | grep "< HTTP"
```

The guard reads the TCP peer (`socket.remoteAddress`), not `X-Forwarded-For`. Loopback is always allowed.

**Action:**

1. Set `METRICS_ALLOW_CIDRS` to the address of the scraper. In Kubernetes, use the pod CIDR (for example
   `10.244.0.0/16`), not the node address. For the Docker bridge, use `172.16.0.0/12`.
2. Do not add a load balancer that also serves public traffic: the guard then accepts each of its clients.
   Block `/metrics` and `/api/v1/health/dependencies` at the public proxy.
3. Recreate the api container: `docker compose up -d api`. A restart does not read the new value.

**Escalation:** If `/metrics` was public, treat it as a security incident. Restrict access immediately and
review the ingress rules.

### 6a. BullMQ counters and the leader-elected collector

One leader writes `bullmq_jobs_total` and the queue gauges. **Sum the series. Never divide by the number of
replicas**: the alerts then fire too late. `bullmq_job_duration_seconds` is per instance.

```promql
sum(rate(bullmq_jobs_total{status="failed"}[5m]))
```

See [Global-state metrics](./observability.md#global-state-metrics).

## 7. Upload bucket fills up with orphan objects

**Symptom:** The bucket grows, with many objects under `uploads/` that no entity references.

**Cause:** The flow is presign → browser POST to `uploads/` → confirm, which copies the object to `files/`. A
client can leave it after the POST.

**Cleanup jobs** (scheduler, UTC):

| Job                 | Time   | Removes                                                                                                                                           |
| ------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stored-file cleanup | Hourly | Stale and rejected files                                                                                                                          |
| Orphan purge        | 03:50  | The files of a deleted organization, up to `STORED_FILE_PURGE_MAX_BATCHES` pages. The next run continues, and tries files in a malware scan again |
| Retention purge     | 04:20  | Soft-deleted files                                                                                                                                |

The bucket lifecycle rule removes abandoned objects in `uploads/`. `garage-init` applies it on each boot
(`docker/garage/provision.sh`). On another provider, apply it yourself:
`aws s3api put-bucket-lifecycle-configuration --bucket <name> --lifecycle-configuration file://lifecycle.json`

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

Do not filter by a tag. No code tags an object, so such a rule matches nothing.

**Action:** List old objects with `aws s3api list-objects-v2 --prefix uploads/`, then bulk delete them.

- Do not delete the `stored_files` row after a copy timeout: the copy can still have succeeded, and the
  lifecycle rule does not cover `files/`. A retry of confirm uses the same row and key.
- 409 `upload_source_changed`: the client replaced the staged object. It must request a new presigned upload.

**Escalation:** If more than 10% of the uploads are orphans, check whether clients fail to call `/confirm`.
No metric exists: compare the object count in the provider console with the rows in `stored_files`.

## 8. Outbox cleanup (retention purge)

**Symptom:** `outbox_events` grows although the relay processes the events.

**Cause:** The purge does not run, or it reaches its limit. Two crons delete rows:

| Cron (UTC) | Deletes                                                                          |
| ---------- | -------------------------------------------------------------------------------- |
| 03:15      | Processed rows older than `OUTBOX_RETENTION_DAYS` (7)                            |
| 03:50      | Parked rows older than `OUTBOX_PARKED_RETENTION_DAYS` (30). It logs each of them |

A cron run that throws logs `<label> failed` in the scheduler. With `SENTRY_DSN` set there, it also makes one Sentry
event with the tag `cron`.

**Diagnostic:**

```bash
docker compose ps scheduler
docker compose logs scheduler --tail=500 | grep -i "outbox purge"
```

```sql
-- Processed rows past the retention window
SELECT count(*)
FROM outbox_events
WHERE "processedAt" IS NOT NULL
  AND "createdAt" < NOW() - INTERVAL '7 days';
```

```sql
SELECT date_trunc('day', "createdAt") AS day,
       count(*) FILTER (WHERE "processedAt" IS NOT NULL) AS processed,
       count(*) FILTER (WHERE "processedAt" IS NULL)     AS pending
FROM outbox_events
GROUP BY 1
ORDER BY 1 DESC
LIMIT 14;
```

**Action:**

1. If the log shows an error (for example `permission denied for table outbox_events`), correct the cause and
   redeploy the scheduler.
2. If it shows `Outbox purge reached its batch limit; rows may remain`, one run (200 × 1000 rows) is not
   enough. Set `OUTBOX_PURGE_MAX_BATCHES` to at least `ceil(daily_event_volume / OUTBOX_PURGE_BATCH_SIZE)` and
   redeploy. For a one-time backlog, use 5000, then revert.
3. To purge now, without a restart:

```bash
docker compose exec -T postgres psql -U postgres -d nestjs_db <<'SQL'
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

## 9. Tampered upload (declared MIME ≠ actual binary)

**Symptom:** The log shows `upload-verification: signature rejected — deleting object`, or a confirm is
rejected and the object is gone.

**Cause:** The first bytes of the file contradict the MIME type from presign. `MALWARE_SCANNER_ENABLED`
selects where the check runs, and thus which logs to read:

| Value             | Check                           | Look in                                                        |
| ----------------- | ------------------------------- | -------------------------------------------------------------- |
| `false` (default) | Inline in the confirm request   | `docker compose logs api \| grep "<key>"`                      |
| `true`            | A worker job, state `VERIFYING` | Worker logs, and the `upload-verification` queue in Bull Board |

**Action:**

1. Real tampering: note the source IP from the audit log.
2. A legitimate format: add its header to `SIGNATURES` in
   `libs/modules/src/upload/domain/file-signature.ts`, add a unit test, and redeploy the api and the worker.

**Escalation:** Many deletions from one IP range can be a probe. Reduce `PRESIGN_LIMIT` in
`upload.controller.ts` (10 per minute per client IP).

## 10. Compromised or leaked API key

**Symptom:** A key appears in public, or the audit trail shows calls from an unknown source. The server stores
only a SHA-256 digest, so the leak is on the side of the holder.

**Diagnostic:** Match the first characters of the leaked value with `prefix`. `"lastUsedAt"` is correct to one
minute.

```sql
SELECT id, name, prefix, scopes, "lastUsedAt", "expiresAt", "revokedAt"
FROM api_keys WHERE "organizationId" = '<org-uuid>' ORDER BY "createdAt" DESC;
```

**Action:**

1. Revoke the key. It takes effect on the next request. Use `DELETE /api/v1/api-keys/{id}` (needs
   `api_key:revoke`), or `UPDATE api_keys SET "revokedAt" = NOW() WHERE id = '<uuid>';`
2. Issue a replacement with an `expiresAt`. The raw value appears once, in the response.
3. The `scopes` column is the full reach of the key. Check `audit_logs` between the leak and the revocation.

**Escalation:** If several keys of one tenant leak, treat its credential storage as compromised.

## 11. Notifications are not appearing

**Symptom:** `GET /api/v1/notifications` stays empty although members are added or their roles change.

**Cause:** `MembershipNotificationListener` receives `organizations.member_added` and
`organizations.member_role_updated` only in the scheduler. If the scheduler does not import
`NotificationsListenersModule`, no row is written.

**Diagnostic:**

```sql
SELECT "eventType", COUNT(*), COUNT(*) FILTER (WHERE "processedAt" IS NULL) AS pending, MAX("createdAt")
FROM outbox_events WHERE "eventType" LIKE 'organizations.%' GROUP BY 1;
```

```bash
docker compose logs scheduler | grep -i "NotificationsListenersModule\|MembershipNotificationListener"
```

**Action:**

1. No events: PostgreSQL triggers produce them. Check that the trigger on `members` exists.
2. Pending events: go to section 1.
3. Processed events, but no rows in `notifications`: import `NotificationsListenersModule` in
   `apps/scheduler/src/app/app.module.ts`.

A redelivered event writes no duplicate. An event whose recipient or organization was deleted is marked
processed without a row.

## 12. Backups

**Nothing in this repository schedules a backup.** `scripts/pg-backup.sh` makes one on demand. A backup on the
host of the database is not a backup.

```bash
./scripts/pg-backup.sh backup ./backups                         # ./backups/<db>-<UTC-timestamp>.dump
./scripts/pg-backup.sh restore ./backups/<db>-<timestamp>.dump  # DESTRUCTIVE: overwrites the database
```

- The restore replaces the `public` schema in one transaction: a damaged dump leaves the current data in
  place.
- The restore writes the decompressed SQL to `/tmp` in the PostgreSQL container. Leave room for it.
- On a new server, start the stack once before the restore. The migration and `db-grants` create the runtime
  roles that the dump refers to.
- Only the account that runs the script can read a new dump. Restrict older ones once:
  `chmod 700 ./backups && chmod 600 ./backups/*.dump`.

**In production**, set the compose files and the schema owner: the defaults point at the dev stack. The script
does not work on a Swarm stack. This entry makes a backup each day at 02:15 host time:

```cron
15 2 * * * cd <repo-dir> && COMPOSE_FILES="docker/compose.yml -f docker/compose.prod.yml" POSTGRES_USER=<POSTGRES_ADMIN_USER> ./scripts/pg-backup.sh backup <backup-dir> && <copy-off-host-command>
```

**Before production:**

- Schedule it to match your RPO. `pg_dump` cannot give point-in-time recovery: for a low RPO, use WAL
  archiving (pgBackRest, wal-g).
- Copy each dump off-host, with its own retention. Do not use the storage of the app.
- Test a restore into a scratch database regularly.

## 13. Stop or check the deletion of an organization

**Symptom:** A customer reports that the organization has a deletion date, or that nobody in it can cancel the
deletion.

Two daily jobs of the scheduler (UTC) work on organizations. Only the second one deletes:

| Job                                       | Time  | What it does                                                                                                                                                                |
| ----------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memberless-organization deletion schedule | 02:20 | Sets `"deleteAfter"` to now plus `ORGANIZATION_DELETION_GRACE_DAYS` for each organization that is older than one day, has no members and has no date. It never moves a date |
| Scheduled-organization purge              | 02:40 | Deletes the organizations whose `"deleteAfter"` passed, oldest date first. It does not look at the members                                                                  |

Each job handles at most 10,000 organizations in one run (`ORGANIZATION_PURGE_BATCH_SIZE` ×
`ORGANIZATION_PURGE_MAX_BATCHES`). At the limit, it logs a warning that ends with `reached its limit`, and the next
daily run continues. A deletion can then be later than its date.

**Diagnostic:**

```sql
SELECT d."organizationId", o.name, d."requesterId", d."deleteAfter",
       (SELECT count(*) FROM members m WHERE m."organizationId" = o.id) AS members
FROM organization_deletions d JOIN organizations o ON o.id = d."organizationId"
WHERE d."deleteAfter" IS NOT NULL ORDER BY d."deleteAfter";
```

The audit log shows who confirmed it, under `organizations.deletion_scheduled`. If `"userId"` is NULL there, the
scheduler scheduled it because the organization had no members. To see who left or was removed before, read the
`organizations.member_removed` rows of the same organization.

**Action:**

1. Ask a member with `organization:delete` to send `DELETE /api/v1/organizations/current/deletion`.
2. If the organization has members but nobody can, first make sure that the person speaks for the organization. Then cancel by hand. This writes no
   audit event:

   ```sql
   DELETE FROM organization_deletions WHERE "organizationId" = '<org-uuid>';
   ```

   `DELETE 0` means that nothing was scheduled, or that the purge already ran.

3. If the organization has no members, also give it an owner again, in the same transaction. If you only delete the
   row, the next run at 02:20 schedules the deletion again. If you only add the owner, the purge still deletes the
   organization on the date, unless the new owner cancels.

   ```sql
   BEGIN;
   INSERT INTO members ("organizationId", "userId", role) VALUES ('<org-uuid>', '<user-uuid>', 'owner');
   DELETE FROM organization_deletions WHERE "organizationId" = '<org-uuid>';
   COMMIT;
   ```

   The new owner selects the organization with `POST /api/auth/organization/set-active`. The pending invitations and
   the API keys do not come back: when the last member left, the database deleted the invitations and revoked the
   keys.

4. If the session of an owner was stolen, also revoke the sessions of that account, and check the members and the
   roles that were added before.

**The purge fails for one organization.** The job deletes each organization in its own transaction. It logs
`Scheduled deletion of an organization failed` with the `organizationId`, continues with the next one, and ends with
`Scheduled-organization purge failed`. A run tries each organization one time, so a failure does not stop the
organizations with a later date. The next daily run tries the failed one again. Correct the cause in the log,
for example a statement timeout on an organization with many rows.

**Escalation:** After the purge, only a [backup](#12-backups) has the data. The files go at 03:50 UTC, so stop the
scheduler before that time if you must keep them.
