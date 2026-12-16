-- ===================================================================================
-- Migration 1261: removing a member also ends their sign-in when it was their only organization
-- ===================================================================================
-- remove_organization_member (942) deletes the membership row and nothing else. The person's authorized_users row stays active
-- (the allow-list that identity_is_authorized, 931, reads), so they still sign in and pass every is_user_authorized() check; only the
-- organization rules stop them. A person removed from their only organization should not keep an account on the platform.
--
-- After the delete the function now deactivates the allow-list row of the removed user when, and only when:
--   * they hold no other active membership (a person in two organizations keeps signing in), and
--   * they are not a platform administrator (943: operators are granted by SQL, not through an organization).
-- A new invitation or membership reactivates it through trg_auto_authorize_org_member (631), so a later re-invite works.
-- Rows of authorized_users that no membership ever created are untouched unless the user was just removed from their last one.
--
-- Idempotent: CREATE OR REPLACE with the same body. Not applied to any database by the agent that wrote it.
-- ===================================================================================

BEGIN;

DO $m1261$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'organization_members'
         AND column_name IN ('id', 'organization_id', 'user_id', 'role', 'status')) < 5 THEN
    RETURN;
  END IF;

  EXECUTE $fn$
    CREATE OR REPLACE FUNCTION public.remove_organization_member(p_organization_id uuid, p_member_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
    AS $body$
    DECLARE v_role text; v_user uuid;
    BEGIN
      IF auth.uid() IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.organization_members m
            WHERE m.organization_id = p_organization_id AND m.user_id = auth.uid()
              AND m.status = 'active' AND m.role IN ('owner', 'admin')
         ) THEN
        RAISE EXCEPTION 'not an owner or admin of this organization' USING ERRCODE = '42501';
      END IF;
      SELECT m.role, m.user_id INTO v_role, v_user FROM public.organization_members m
       WHERE m.id = p_member_id AND m.organization_id = p_organization_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
      END IF;
      IF v_role = 'owner' THEN
        RAISE EXCEPTION 'the owner cannot be removed' USING ERRCODE = '42501';
      END IF;
      DELETE FROM public.organization_members WHERE id = p_member_id AND organization_id = p_organization_id;

      -- Last organization gone: end the sign-in. A platform administrator and a person who still belongs elsewhere keep it.
      IF v_user IS NOT NULL
         AND to_regclass('public.authorized_users') IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.organization_members o WHERE o.user_id = v_user AND o.status = 'active')
         AND NOT (to_regclass('public.platform_admins') IS NOT NULL
                  AND EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = v_user)) THEN
        UPDATE public.authorized_users a SET is_active = false
          FROM auth.users u
         WHERE u.id = v_user AND lower(a.email) = lower(u.email) AND a.is_active;
      END IF;
    END
    $body$
  $fn$;

  REVOKE ALL ON FUNCTION public.remove_organization_member(uuid, uuid) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.remove_organization_member(uuid, uuid) TO authenticated, service_role;
END
$m1261$;

COMMIT;
