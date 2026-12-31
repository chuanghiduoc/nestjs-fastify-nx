-- Range-partitioned monthly by `createdAt` so retention can drop old months
-- in O(1) instead of streaming DELETEs. Partition key must participate in
-- the PK, hence the composite `(id, createdAt)`.
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "organizationId" UUID,
    "userId" UUID,
    "action" TEXT NOT NULL,
    "resource" TEXT,
    "metadata" JSONB NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id", "createdAt")
) PARTITION BY RANGE ("createdAt");

CREATE INDEX "audit_logs_userId_createdAt_idx" ON "audit_logs"("userId", "createdAt");
CREATE INDEX "audit_logs_action_createdAt_idx" ON "audit_logs"("action", "createdAt");
-- Compliance query path — "every admin action on resource X in window Y".
CREATE INDEX "audit_logs_resource_createdAt_idx" ON "audit_logs"("resource", "createdAt");
CREATE INDEX "audit_logs_organizationId_createdAt_id_idx" ON "audit_logs"("organizationId", "createdAt" DESC, "id" DESC);

ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "audit_logs_tenant_read" ON "audit_logs" FOR SELECT
  USING ("organizationId" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
CREATE POLICY "audit_logs_tenant_write" ON "audit_logs" FOR INSERT
  WITH CHECK ("organizationId" IS NULL OR "organizationId" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
CREATE POLICY "audit_logs_system_access" ON "audit_logs" TO system_access USING (true) WITH CHECK (true);

-- Idempotent partition factory called from the scheduler's daily cron and below to seed the
-- initial window. `IF NOT EXISTS` covers a repeated tick. Two concurrent calls for a new month can
-- fail with 42P07, and the partition still exists. Runtime scheduler roles must not own
-- application tables, so this runs SECURITY DEFINER with a fixed search_path, scoped to the
-- migration role and revoked from PUBLIC.
-- Schema-qualified: `CREATE SCHEMA IF NOT EXISTS "public"` above does not change the migration
-- role's active schema, so an unqualified CREATE FUNCTION would land wherever the role's
-- search_path resolves first. The REVOKE below targets `public.ensure_audit_log_partition`
-- explicitly, so a function created outside `public` would leave that REVOKE failing to find it.
CREATE OR REPLACE FUNCTION public.ensure_audit_log_partition(target_month timestamptz)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  -- `date_trunc('month', timestamptz)` truncates in the session's TimeZone setting, not UTC —
  -- a session on a non-UTC offset (e.g. UTC+2, just after local midnight) can truncate to the
  -- previous month. Converting to a naive UTC timestamp before truncating removes the session
  -- TimeZone from the calculation entirely, so the boundary is always the UTC month.
  month_start timestamp := date_trunc('month', target_month AT TIME ZONE 'UTC');
  pname text := 'audit_logs_' || to_char(month_start, 'YYYY_MM');
BEGIN
  -- Target schema must be qualified: `search_path = pg_catalog, public` makes pg_catalog the
  -- current schema for unqualified DDL, and CREATE TABLE there is rejected outright ("permission
  -- denied to create pg_catalog.<partition>... System catalog modifications are currently
  -- disallowed"). Verified by reproduction: an unqualified %I here fails on every call once this
  -- search_path is set, including the seed calls below and the scheduler's monthly cron.
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF "audit_logs" FOR VALUES FROM (%L) TO (%L)',
    pname, month_start AT TIME ZONE 'UTC', (month_start + INTERVAL '1 month') AT TIME ZONE 'UTC'
  );
  -- The parent's tenant policies apply only to statements that name "audit_logs". A statement that
  -- names a partition directly is checked against that partition's own RLS state, which is off by
  -- default, and api_user holds DML on every partition through the default privileges. Enabling RLS
  -- with no policy makes direct partition access default-deny for every non-owner role that does
  -- not hold BYPASSRLS, while access through the parent keeps the parent's policies. The guard keeps
  -- the ACCESS EXCLUSIVE lock of ALTER TABLE off the daily call for a partition that already has RLS.
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', pname)::regclass) THEN
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', pname);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.ensure_audit_log_partition(timestamptz) FROM PUBLIC;

SELECT public.ensure_audit_log_partition(NOW() - INTERVAL '1 month');
SELECT public.ensure_audit_log_partition(NOW());
SELECT public.ensure_audit_log_partition(NOW() + INTERVAL '1 month');
SELECT public.ensure_audit_log_partition(NOW() + INTERVAL '2 months');

-- Companion to ensure_audit_log_partition — drops partitions older than a retention cutoff.
-- Same SECURITY DEFINER + fixed search_path + PUBLIC revoke rationale.
CREATE OR REPLACE FUNCTION public.drop_expired_audit_log_partitions(cutoff_month date)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  partition_name text;
  partition_month date;
  dropped integer := 0;
BEGIN
  FOR partition_name IN
    SELECT child.relname
      FROM pg_inherits i
      JOIN pg_class parent ON parent.oid = i.inhparent
      JOIN pg_class child ON child.oid = i.inhrelid
     WHERE parent.relname = 'audit_logs'
       AND child.relname ~ '^audit_logs_[0-9]{4}_(0[1-9]|1[0-2])$'
  LOOP
    partition_month := to_date(substring(partition_name FROM 12), 'YYYY_MM');
    IF partition_month < cutoff_month THEN
      EXECUTE format('DROP TABLE IF EXISTS %I', partition_name);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END;
$$;
REVOKE ALL ON FUNCTION public.drop_expired_audit_log_partitions(date) FROM PUBLIC;

-- Atomic transactional outbox triggers. Better Auth commits inserts in its
-- own transaction before any application-side hook fires, so a NestJS hook
-- could lose events on crash. AFTER INSERT/DELETE triggers run inside the
-- same transaction as the source mutation — both rows commit or neither.
-- Payload shape mirrors `OutboxPublisher.serializePayload()` so the relay
-- can reconstruct the in-memory event without a special code path.

CREATE OR REPLACE FUNCTION emit_user_registered_outbox()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "outbox_events" ("id", "eventType", "aggregateId", "payload", "attempts")
  VALUES (
    uuidv7(),
    'users.registered',
    NEW."id"::text,
    jsonb_build_object(
      'schemaVersion', 1,
      'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_build_object('email', NEW."email")
    ),
    0
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER user_registered_outbox
AFTER INSERT ON "users"
FOR EACH ROW
EXECUTE FUNCTION emit_user_registered_outbox();

CREATE OR REPLACE FUNCTION emit_user_logged_in_outbox()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "outbox_events" ("id", "eventType", "aggregateId", "payload", "attempts")
  VALUES (
    uuidv7(),
    'users.logged_in',
    NEW."userId"::text,
    jsonb_build_object(
      'schemaVersion', 1,
      'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_strip_nulls(jsonb_build_object(
        'sessionId', NEW."id"::text,
        'ip', NEW."ipAddress",
        'userAgent', NEW."userAgent"
      ))
    ),
    0
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER user_logged_in_outbox
AFTER INSERT ON "sessions"
FOR EACH ROW
EXECUTE FUNCTION emit_user_logged_in_outbox();

-- Stop `users.logged_out` from firing on session rows that nobody logged out of. Two callers
-- delete sessions without a user ever signing out: SessionCleanupTask's nightly expired-session
-- purge, and the `ON DELETE CASCADE` from a hard-deleted user. Two discriminators, both verified
-- against the running database:
--   * `WHEN (OLD."expiresAt" > NOW())` — an already-expired session is garbage being collected,
--     not a sign-out. A genuine sign-out always deletes a still-valid row.
--   * `EXISTS (SELECT 1 FROM users ...)` — inside the child's AFTER DELETE trigger the parent is
--     already gone during a cascade (returns false), while a direct session delete still sees it
--     (returns true). That separates "user deleted" from "user signed out".
-- The WHEN predicate lives on the trigger, not inside the function, so Postgres skips the function
-- call entirely for expired rows — the nightly purge pays no per-row cost.
CREATE OR REPLACE FUNCTION emit_user_logged_out_outbox()
RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "users" WHERE "id" = OLD."userId") THEN
    RETURN OLD;
  END IF;

  INSERT INTO "outbox_events" ("id", "eventType", "aggregateId", "payload", "attempts")
  VALUES (
    uuidv7(),
    'users.logged_out',
    OLD."userId"::text,
    jsonb_build_object(
      'schemaVersion', 1,
      'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_strip_nulls(jsonb_build_object(
        'tokenId', OLD."id"::text,
        'ip', OLD."ipAddress",
        'userAgent', OLD."userAgent",
        'sessionExpiresAt', to_char(OLD."expiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ))
    ),
    0
  );
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER user_logged_out_outbox
AFTER DELETE ON "sessions"
FOR EACH ROW
WHEN (OLD."expiresAt" > NOW())
EXECUTE FUNCTION emit_user_logged_out_outbox();

CREATE OR REPLACE FUNCTION outbox_actor() RETURNS JSONB AS $$
  SELECT CASE
    WHEN current_setting('app.actor_id', true) ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    THEN jsonb_build_object('actorId', current_setting('app.actor_id', true))
    ELSE '{}'::jsonb
  END;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION emit_organization_created_outbox() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
  VALUES (uuidv7(), NEW."id", 'organizations.created', NEW."id"::text,
    jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_build_object('name', NEW."name", 'slug', NEW."slug") || outbox_actor()), 0);
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_created_outbox AFTER INSERT ON "organizations" FOR EACH ROW EXECUTE FUNCTION emit_organization_created_outbox();

CREATE OR REPLACE FUNCTION emit_organization_deleted_outbox() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "outbox_events" ("id", "eventType", "aggregateId", "payload", "attempts")
  VALUES (uuidv7(), 'organizations.deleted', OLD."id"::text,
    jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_build_object('name', OLD."name", 'slug', OLD."slug") || outbox_actor()), 0);
  RETURN OLD;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_deleted_outbox AFTER DELETE ON "organizations" FOR EACH ROW EXECUTE FUNCTION emit_organization_deleted_outbox();

CREATE OR REPLACE FUNCTION emit_organization_member_added_outbox() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
  VALUES (uuidv7(), NEW."organizationId", 'organizations.member_added', NEW."organizationId"::text,
    jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_build_object('userId', NEW."userId"::text, 'role', NEW."role") || outbox_actor()), 0);
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_member_added_outbox AFTER INSERT ON "members" FOR EACH ROW EXECUTE FUNCTION emit_organization_member_added_outbox();

CREATE OR REPLACE FUNCTION emit_organization_member_removed_outbox() RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "organizations" WHERE "id" = OLD."organizationId") THEN
    INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
    VALUES (uuidv7(), OLD."organizationId", 'organizations.member_removed', OLD."organizationId"::text,
      jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
        'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'payload', jsonb_build_object('userId', OLD."userId"::text, 'role', OLD."role") || outbox_actor()), 0);
  END IF;
  RETURN OLD;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_member_removed_outbox AFTER DELETE ON "members" FOR EACH ROW EXECUTE FUNCTION emit_organization_member_removed_outbox();

CREATE OR REPLACE FUNCTION emit_organization_member_role_updated_outbox() RETURNS TRIGGER AS $$
BEGIN
  IF OLD."role" IS DISTINCT FROM NEW."role" THEN
    INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
    VALUES (uuidv7(), NEW."organizationId", 'organizations.member_role_updated', NEW."organizationId"::text,
      jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
        'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'payload', jsonb_build_object('userId', NEW."userId"::text, 'oldRole', OLD."role", 'role', NEW."role") || outbox_actor()), 0);
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_member_role_updated_outbox AFTER UPDATE OF "role" ON "members" FOR EACH ROW EXECUTE FUNCTION emit_organization_member_role_updated_outbox();

CREATE OR REPLACE FUNCTION emit_organization_role_changed_outbox() RETURNS TRIGGER AS $$
DECLARE
  target_organization_id UUID;
  target_role TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_organization_id := OLD."organizationId";
    target_role := OLD."role";
  ELSE
    target_organization_id := NEW."organizationId";
    target_role := NEW."role";
  END IF;
  INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
  VALUES (uuidv7(), target_organization_id, 'organizations.role_changed', target_organization_id::text,
    jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_strip_nulls(jsonb_build_object(
        'role', target_role,
        'action', TG_OP,
        'previousRole', CASE WHEN OLD."role" <> NEW."role" THEN OLD."role" END,
        'permissions', NEW."permission",
        'previousPermissions', OLD."permission"
      )) || outbox_actor()), 0);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_role_changed_outbox AFTER INSERT OR UPDATE OR DELETE ON "organization_roles" FOR EACH ROW EXECUTE FUNCTION emit_organization_role_changed_outbox();

CREATE OR REPLACE FUNCTION emit_organization_team_created_outbox() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
  VALUES (uuidv7(), NEW."organizationId", 'organizations.team_created', NEW."organizationId"::text,
    jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_build_object('teamId', NEW."id"::text, 'name', NEW."name") || outbox_actor()), 0);
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_team_created_outbox AFTER INSERT ON "teams" FOR EACH ROW EXECUTE FUNCTION emit_organization_team_created_outbox();

CREATE OR REPLACE FUNCTION emit_organization_team_renamed_outbox() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
  VALUES (uuidv7(), NEW."organizationId", 'organizations.team_renamed', NEW."organizationId"::text,
    jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_build_object('teamId', NEW."id"::text, 'oldName', OLD."name", 'name', NEW."name") || outbox_actor()), 0);
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_team_renamed_outbox AFTER UPDATE OF "name" ON "teams" FOR EACH ROW WHEN (OLD."name" IS DISTINCT FROM NEW."name") EXECUTE FUNCTION emit_organization_team_renamed_outbox();

CREATE OR REPLACE FUNCTION emit_organization_team_deleted_outbox() RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "organizations" WHERE "id" = OLD."organizationId") THEN
    INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
    VALUES (uuidv7(), OLD."organizationId", 'organizations.team_deleted', OLD."organizationId"::text,
      jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
        'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'payload', jsonb_build_object('teamId', OLD."id"::text, 'name', OLD."name") || outbox_actor()), 0);
  END IF;
  RETURN OLD;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_team_deleted_outbox AFTER DELETE ON "teams" FOR EACH ROW EXECUTE FUNCTION emit_organization_team_deleted_outbox();

CREATE OR REPLACE FUNCTION emit_organization_invitation_canceled_outbox() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "outbox_events" ("id", "organizationId", "eventType", "aggregateId", "payload", "attempts")
  VALUES (uuidv7(), NEW."organizationId", 'organizations.invitation_canceled', NEW."organizationId"::text,
    jsonb_build_object('schemaVersion', 1, 'eventId', uuidv7()::text,
      'occurredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', jsonb_build_object('invitationId', NEW."id"::text, 'email', NEW."email", 'role', NEW."role") || outbox_actor()), 0);
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_invitation_canceled_outbox AFTER UPDATE OF "status" ON "invitations" FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status" AND NEW."status" = 'canceled') EXECUTE FUNCTION emit_organization_invitation_canceled_outbox();

-- ─────────────────────────────────────────────────────────────────────────────
-- Member role integrity
-- ─────────────────────────────────────────────────────────────────────────────
-- "members"."role" is a comma-separated list of role names, so no foreign key can tie it to
-- "organization_roles". These triggers enforce the same invariant: every custom role a member holds
-- is defined in the member's organization. Better Auth assigns roles outside the API process, so an
-- application-level check-then-write cannot close the race between assignment and deletion.
--
-- Assignment locks each added custom role row FOR KEY SHARE. A concurrent DELETE or rename of that
-- row then waits for the assignment to commit, and its BEFORE trigger reads the members in a new
-- snapshot, so it sees the new holder. A delete that commits first leaves no row to lock, and the
-- assignment fails. The system role names below must match SYSTEM_ROLES in libs/shared.
-- Same identity as Better Auth and PostgresPbacAdapter: split on ",", trim each name, drop empty
-- names. Whitespace inside a role name is part of the name.
CREATE OR REPLACE FUNCTION parse_member_roles(raw TEXT) RETURNS TEXT[] AS $$
  SELECT COALESCE(array_agg(DISTINCT name), ARRAY[]::TEXT[])
    FROM (
      SELECT btrim(token, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') AS name
        FROM unnest(string_to_array(COALESCE(raw, ''), ',')) AS token
    ) AS names
   WHERE name <> '';
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION assert_member_roles_defined() RETURNS TRIGGER AS $$
DECLARE
  previous_roles TEXT[] := ARRAY[]::TEXT[];
  added_roles TEXT[];
  locked_count INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    previous_roles := parse_member_roles(OLD."role");
  END IF;
  SELECT COALESCE(array_agg(name), ARRAY[]::TEXT[]) INTO added_roles
    FROM unnest(parse_member_roles(NEW."role")) AS name
   WHERE name NOT IN ('owner', 'admin', 'member', 'billing', 'viewer')
     AND name <> ALL (previous_roles);
  IF cardinality(added_roles) = 0 THEN
    RETURN NEW;
  END IF;
  PERFORM 1
     FROM "organization_roles"
    WHERE "organizationId" = NEW."organizationId"
      AND "role" = ANY (added_roles)
      FOR KEY SHARE;
  GET DIAGNOSTICS locked_count = ROW_COUNT;
  IF locked_count < cardinality(added_roles) THEN
    RAISE EXCEPTION 'a member role is not defined in organization %', NEW."organizationId"
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'members_role_defined';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER members_role_defined BEFORE INSERT OR UPDATE OF "role" ON "members" FOR EACH ROW EXECUTE FUNCTION assert_member_roles_defined();

CREATE OR REPLACE FUNCTION assert_organization_role_unheld() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."role" = NEW."role" THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "organizations" WHERE "id" = OLD."organizationId") THEN
    RETURN OLD;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM "members"
     WHERE "organizationId" = OLD."organizationId"
       AND OLD."role" = ANY (parse_member_roles("role"))
  ) THEN
    RAISE EXCEPTION 'organization role is held by a member of organization %', OLD."organizationId"
      USING ERRCODE = 'restrict_violation', CONSTRAINT = 'organization_roles_unheld';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  RETURN OLD;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_roles_unheld BEFORE DELETE OR UPDATE OF "role" ON "organization_roles" FOR EACH ROW EXECUTE FUNCTION assert_organization_role_unheld();

CREATE OR REPLACE FUNCTION bump_row_version() RETURNS TRIGGER AS $$
BEGIN
  NEW."version" := OLD."version" + 1;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER organization_roles_version BEFORE UPDATE ON "organization_roles" FOR EACH ROW WHEN (OLD."role" IS DISTINCT FROM NEW."role" OR OLD."permission" IS DISTINCT FROM NEW."permission") EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER teams_version BEFORE UPDATE ON "teams" FOR EACH ROW WHEN (OLD."name" IS DISTINCT FROM NEW."name") EXECUTE FUNCTION bump_row_version();

CREATE OR REPLACE FUNCTION stamp_user_status_change() RETURNS TRIGGER AS $$
BEGIN
  NEW."statusChangedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER users_status_changed BEFORE UPDATE ON "users" FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status") EXECUTE FUNCTION stamp_user_status_change();

CREATE OR REPLACE FUNCTION public.assert_organization_owner_retained()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  organization_id UUID := OLD."organizationId";
  subject_id UUID := OLD."userId";
BEGIN
  IF NOT ('owner' = ANY (parse_member_roles(OLD."role")))
    AND (
      TG_OP = 'UPDATE'
      OR EXISTS (SELECT 1 FROM "members" WHERE "organizationId" = organization_id)
    )
  THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND 'owner' = ANY (parse_member_roles(NEW."role")) THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM "organizations" WHERE "id" = organization_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM "members"
     WHERE "organizationId" = organization_id
       AND 'owner' = ANY (parse_member_roles("role"))
  ) THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM "members"
     WHERE "organizationId" = organization_id
       AND "userId" <> subject_id
  ) THEN
    IF TG_OP = 'DELETE' THEN
      DELETE FROM "invitations" WHERE "organizationId" = organization_id AND "status" = 'pending';
      UPDATE "api_keys"
         SET "revokedAt" = NOW(), "updatedAt" = NOW()
       WHERE "organizationId" = organization_id
         AND "revokedAt" IS NULL;
    END IF;
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'organization % would keep members without an owner', organization_id
    USING ERRCODE = 'restrict_violation', CONSTRAINT = 'members_owner_retained';
END;
$$;
CREATE CONSTRAINT TRIGGER members_owner_retained AFTER DELETE OR UPDATE OF "role" ON "members" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_organization_owner_retained();

CREATE OR REPLACE FUNCTION public.assert_api_key_issuer_is_member()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1
     FROM public."members"
    WHERE "organizationId" = NEW."organizationId"
      AND "userId" = NEW."createdById"
      FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the issuer of API key % is not a member of organization %', NEW."id", NEW."organizationId"
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'api_keys_issuer_is_member';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER api_keys_issuer_is_member AFTER INSERT ON "api_keys" FOR EACH ROW EXECUTE FUNCTION public.assert_api_key_issuer_is_member();

-- Requires shared_preload_libraries to load the extension at Postgres startup.
-- CREATE EXTENSION registers it in this database when the library is loaded;
-- silently no-ops with a NOTICE when not loaded (e.g. on managed Postgres
-- providers that pre-enable it differently).
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'pg_stat_statements is not registered. The administrator of the server must create it.';
END $$;
