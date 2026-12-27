#!/bin/sh
set -eu

: "${POSTGRES_ADMIN_USER:?required}"
: "${POSTGRES_ADMIN_PASSWORD:?required}"
: "${POSTGRES_DB:?required}"
: "${API_DB_USER:?required}"
: "${API_DB_PASSWORD:?required}"
: "${WORKER_DB_USER:?required}"
: "${WORKER_DB_PASSWORD:?required}"
: "${SCHEDULER_DB_USER:?required}"
: "${SCHEDULER_DB_PASSWORD:?required}"

export PGPASSWORD="$POSTGRES_ADMIN_PASSWORD"
run_psql() {
  psql --host="${POSTGRES_ADMIN_HOST:-postgres}" --port="${POSTGRES_ADMIN_PORT:-5432}" \
    --username="$POSTGRES_ADMIN_USER" --dbname="$POSTGRES_DB" \
    --set=ON_ERROR_STOP=1 --single-transaction \
    --set=admin_user="$POSTGRES_ADMIN_USER" \
    --set=db_name="$POSTGRES_DB" \
    --set=api_user="$API_DB_USER" --set=api_password="$API_DB_PASSWORD" \
    --set=worker_user="$WORKER_DB_USER" --set=worker_password="$WORKER_DB_PASSWORD" \
    --set=scheduler_user="$SCHEDULER_DB_USER" --set=scheduler_password="$SCHEDULER_DB_PASSWORD"
}

attempt=1
while ! run_psql <<'SQL'
SELECT format('CREATE ROLE %I LOGIN', :'api_user')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'api_user') \gexec
SELECT format('CREATE ROLE %I LOGIN', :'worker_user')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'worker_user') \gexec
SELECT format('CREATE ROLE %I LOGIN', :'scheduler_user')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'scheduler_user') \gexec

-- api_user and worker_user must NOT hold BYPASSRLS: each request and each job carries its organization.
-- scheduler_user is the cross-tenant system path (retention sweeps, outbox relay): the system_access
-- policy at the end of this script lets it reach every organization. PostgreSQL lets only a superuser
-- name SUPERUSER, REPLICATION or BYPASSRLS, so the script names one only to take it away.
ALTER ROLE :"api_user" WITH LOGIN NOCREATEDB NOCREATEROLE PASSWORD :'api_password';
ALTER ROLE :"worker_user" WITH LOGIN NOCREATEDB NOCREATEROLE PASSWORD :'worker_password';
ALTER ROLE :"scheduler_user" WITH LOGIN NOCREATEDB NOCREATEROLE PASSWORD :'scheduler_password';
SELECT format('ALTER ROLE %I WITH NOSUPERUSER NOREPLICATION NOBYPASSRLS', rolname) FROM pg_roles
WHERE rolname IN (:'api_user', :'worker_user', :'scheduler_user')
  AND (rolsuper OR rolreplication OR rolbypassrls) \gexec

-- The Prisma pg adapter sends and reads UTC wall-clock time without an offset, so PostgreSQL
-- interprets it in the session timezone. Pin every role that writes them, and the database
-- default, to UTC so a server or managed-database TimeZone setting cannot shift stored values.
-- The settings apply to new sessions only.
ALTER DATABASE :"db_name" SET timezone TO 'UTC';
ALTER ROLE :"admin_user" SET timezone TO 'UTC';
ALTER ROLE :"api_user" SET timezone TO 'UTC';
ALTER ROLE :"worker_user" SET timezone TO 'UTC';
ALTER ROLE :"scheduler_user" SET timezone TO 'UTC';

ALTER ROLE :"api_user" SET idle_in_transaction_session_timeout TO '40s';
ALTER ROLE :"worker_user" SET idle_in_transaction_session_timeout TO '40s';
ALTER ROLE :"scheduler_user" SET idle_in_transaction_session_timeout TO '40s';
ALTER DATABASE :"db_name" SET tcp_keepalives_idle TO 30;
ALTER DATABASE :"db_name" SET tcp_keepalives_interval TO 10;
ALTER DATABASE :"db_name" SET tcp_keepalives_count TO 3;

REVOKE ALL ON DATABASE :"db_name" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db_name" TO :"api_user", :"worker_user", :"scheduler_user";

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"api_user", :"worker_user", :"scheduler_user";

GRANT USAGE ON SCHEMA prisma TO :"api_user", :"worker_user", :"scheduler_user";
GRANT SELECT ON TABLE prisma.signatures TO :"api_user", :"worker_user", :"scheduler_user";

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"api_user";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"api_user";
REVOKE UPDATE, DELETE ON TABLE "outbox_events" FROM :"api_user";
REVOKE UPDATE, DELETE ON TABLE "audit_logs" FROM :"api_user";

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"worker_user";
GRANT SELECT, UPDATE ON TABLE "stored_files" TO :"worker_user";

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"scheduler_user";
-- PostgreSQL treats sequences as a separate object class: the REVOKE above does not touch them, so
-- a deployment provisioned by an earlier revision of this script would keep the blanket sequence
-- grant it handed these two roles. Neither writes a table that owns one.
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM :"worker_user", :"scheduler_user";
GRANT MAINTAIN ON ALL TABLES IN SCHEMA public TO :"scheduler_user";
GRANT DELETE ON TABLE "users", "sessions", "verifications" TO :"scheduler_user";
GRANT SELECT ("id", "status", "statusChangedAt") ON TABLE "users" TO :"scheduler_user";
GRANT SELECT ("id", "expiresAt") ON TABLE "sessions", "verifications" TO :"scheduler_user";
GRANT SELECT ("organizationId") ON TABLE "members" TO :"scheduler_user";
GRANT SELECT, UPDATE, DELETE ON TABLE "stored_files" TO :"scheduler_user";
GRANT SELECT, DELETE ON TABLE "organizations" TO :"scheduler_user";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "outbox_events" TO :"scheduler_user";
GRANT SELECT, INSERT ON TABLE "audit_logs" TO :"scheduler_user";
GRANT SELECT, INSERT, DELETE ON TABLE "notifications" TO :"scheduler_user";
GRANT SELECT, DELETE ON TABLE "invitations" TO :"scheduler_user";
-- No CREATE on the schema: partition DDL runs through the two SECURITY DEFINER functions below,
-- which execute as their migration-role owner. Granting CREATE would hand a compromised scheduler
-- the ability to create arbitrary objects in public — the capability those functions exist to avoid.
GRANT EXECUTE ON FUNCTION public.ensure_audit_log_partition(timestamptz) TO :"scheduler_user";
GRANT EXECUTE ON FUNCTION public.drop_expired_audit_log_partitions(date) TO :"scheduler_user";

ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"api_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"api_user";
-- ALTER DEFAULT PRIVILEGES is additive and persists in pg_default_acl, so a deployment provisioned
-- by an earlier revision of this script still carries the blanket DML entry. Re-running the tightened
-- GRANT alone would leave it in place and this whole restriction would silently not apply.
ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
  REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM :"scheduler_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
  REVOKE USAGE, SELECT ON SEQUENCES FROM :"scheduler_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
  REVOKE ALL ON TABLES FROM :"worker_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM :"worker_user";
-- Without these the scheduler silently loses the ability to VACUUM every table added by a later
-- migration: the GRANTs above only cover tables that existed when this script ran. MAINTAIN is what
-- lets the weekly VACUUM ANALYZE also cover the monthly audit_logs partitions created afterwards by
-- ensure_audit_log_partition (owned by the admin role); without it VACUUM skips them with a warning.
ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
  GRANT MAINTAIN ON TABLES TO :"scheduler_user";

SELECT format('DROP POLICY system_access ON %I.%I', schemaname, tablename) FROM pg_policies
WHERE schemaname = 'public' AND policyname = 'system_access'
  AND roles <> ARRAY[:'scheduler_user']::name[] \gexec
SELECT format('CREATE POLICY system_access ON %s TO %I USING (true) WITH CHECK (true)',
  tenant_table.oid::regclass, :'scheduler_user')
FROM pg_class AS tenant_table
WHERE relrowsecurity AND NOT relispartition AND relnamespace = 'public'::regnamespace
  AND NOT EXISTS (
    SELECT FROM pg_policy WHERE polrelid = tenant_table.oid AND polname = 'system_access'
  ) \gexec
SQL
do
  if [ "$attempt" -ge 20 ]; then
    echo "database role provisioning failed after ${attempt} attempts" >&2
    exit 1
  fi
  echo "database not ready or migrations incomplete; retrying (${attempt}/20)" >&2
  attempt=$((attempt + 1))
  sleep 5
done
