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
