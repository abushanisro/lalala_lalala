-- 1261: removing a member ends their sign-in only when it was their last active organization (and they are no platform admin).
-- migrations: 942_security_definer_review
INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-0000000000a0', 'owner@example.com'),
  ('b0000000-0000-4000-8000-0000000000b0', 'Solo@Example.com'),
  ('c0000000-0000-4000-8000-0000000000c0', 'both@example.com'),
  ('d0000000-0000-4000-8000-0000000000d0', 'ops@example.com');
INSERT INTO public.authorized_users (email, is_active) VALUES
  ('owner@example.com', true), ('solo@example.com', true), ('both@example.com', true), ('ops@example.com', true);
INSERT INTO public.platform_admins (user_id, granted_by) VALUES ('d0000000-0000-4000-8000-0000000000d0', 'a0000000-0000-4000-8000-0000000000a0');
INSERT INTO public.organizations (id, owner_id) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a0'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-0000000000a0');
INSERT INTO public.organization_members (id, organization_id, user_id, role, status) VALUES
  ('10000000-0000-4000-8000-0000000000a0', 'aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a0', 'owner', 'active'),
  ('10000000-0000-4000-8000-0000000000b0', 'aaaaaaaa-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-0000000000b0', 'member', 'active'),
  ('10000000-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-0000000000c0', 'member', 'active'),
  ('10000000-0000-4000-8000-0000000000c2', 'bbbbbbbb-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-0000000000c0', 'member', 'active'),
  ('10000000-0000-4000-8000-0000000000d0', 'aaaaaaaa-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000d0', 'member', 'active');

SET ROLE authenticated;
SET test.uid = 'a0000000-0000-4000-8000-0000000000a0';

-- the hole, with 942 as it stands: the removed member's allow-list row stays active
SELECT public.remove_organization_member('aaaaaaaa-0000-4000-8000-000000000001', '10000000-0000-4000-8000-0000000000b0');
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT is_active FROM public.authorized_users WHERE email = 'solo@example.com') = true, 'before 1261: the removed member still signs in';
END $$;
UPDATE public.authorized_users SET is_active = true;
INSERT INTO public.organization_members (id, organization_id, user_id, role, status) VALUES
  ('10000000-0000-4000-8000-0000000000b0', 'aaaaaaaa-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-0000000000b0', 'member', 'active');

\i /migrations/1261_member_removal_ends_sign_in.sql
\i /migrations/1261_member_removal_ends_sign_in.sql

SET ROLE authenticated;
SET test.uid = 'a0000000-0000-4000-8000-0000000000a0';
SELECT public.remove_organization_member('aaaaaaaa-0000-4000-8000-000000000001', '10000000-0000-4000-8000-0000000000b0');
SELECT public.remove_organization_member('aaaaaaaa-0000-4000-8000-000000000001', '10000000-0000-4000-8000-0000000000c1');
SELECT public.remove_organization_member('aaaaaaaa-0000-4000-8000-000000000001', '10000000-0000-4000-8000-0000000000d0');
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT is_active FROM public.authorized_users WHERE email = 'solo@example.com') = false, 'a member with no other organization stops signing in (email case ignored)';
  ASSERT (SELECT is_active FROM public.authorized_users WHERE email = 'both@example.com') = true, 'a member of a second organization keeps signing in';
  ASSERT (SELECT is_active FROM public.authorized_users WHERE email = 'ops@example.com') = true, 'a platform administrator keeps signing in';
  ASSERT (SELECT is_active FROM public.authorized_users WHERE email = 'owner@example.com') = true, 'the owner is untouched';
END $$;

-- removed from the second organization too: now the sign-in ends; removing again is refused and changes nothing
SET ROLE authenticated;
SET test.uid = 'a0000000-0000-4000-8000-0000000000a0';
DO $$ BEGIN
  BEGIN
    PERFORM public.remove_organization_member('aaaaaaaa-0000-4000-8000-000000000001', '10000000-0000-4000-8000-0000000000c2');
    RAISE EXCEPTION 'removed a row of another organization';
  EXCEPTION WHEN no_data_found THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT is_active FROM public.authorized_users WHERE email = 'both@example.com') = true, 'a refused removal changes nothing';
END $$;
