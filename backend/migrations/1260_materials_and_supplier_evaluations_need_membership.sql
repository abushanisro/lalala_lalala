-- ===================================================================================
-- Migration 1260: a removed organization member no longer reaches the materials and supplier evaluations they created
-- ===================================================================================
-- 1256 and 1258 closed this for projects, boms, process cost lines and RFQ tracking. Two tables with owner-only rules and no
-- organization rule at all were left (1258 named them). Permissive policies are OR-ed and these tables have no other rule, so
-- nobody but the creator reads a row (a colleague and an outsider read nothing: no cross-tenant read exists), but the creator
-- keeps the row after remove_organization_member (942) deleted their membership:
--
--   materials                    has organization_id (001, 012). Its owner-only rules are three sets that coexist: the baseline
--                                "Users can ... their own materials" (001), "Authorized users can ... their own materials" (019,
--                                which did not drop the 001 set) and "Users can manage their materials" (012, FOR ALL). The insert
--                                rules let anyone tag a row with any organization id. No backend code or screen reads this table
--                                (the live material catalogue is raw_materials), so no behaviour depends on it.
--   supplier_evaluation_records  has no organization_id, but each row names a BOM item (bom_item_id, a foreign key to bom_items) and
--                                the BOM item is already gated by the membership of its BOM (1256). Two rule sets coexist as well:
--                                042 ("Users can view own evaluation records", ...) and 021 ("Authorized users can ... their own
--                                supplier evaluation records"). The vendor scores, quoted cost and notes of an evaluation of an
--                                organization's part stayed readable by a person who had left.
--
-- Each rule now also requires: materials, the row has no organization or the user is an active member of it; supplier evaluations,
-- the row has no BOM item or the user can still see that BOM item. A row with neither link stays with its creator (a personal
-- row, as 985, 1256 and 1258 allow). No rule is widened: materials with no organization are NOT opened to other signed-in users,
-- because today they are readable by their creator only. The child tables of an evaluation (snapshots, 042) read through
-- supplier_evaluation_records, so they follow.
--
-- Left alone and why: supplier_performance_records and other owner-only tables with neither organization_id nor a parent row
-- that is membership-gated have no safe organization link; giving them one is a design and data-migration decision.
--
-- Idempotent: ALTER POLICY sets the same text again, and a policy that does not exist on this database is skipped.
-- ===================================================================================

BEGIN;

DO $m1260$
DECLARE
  org_cond constant text := '(organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids()))';
  bom_cond constant text := '(supplier_evaluation_records.bom_item_id IS NULL OR EXISTS (SELECT 1 FROM public.bom_items b WHERE b.id = supplier_evaluation_records.bom_item_id))';
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('materials', 'Users can view their own materials',              'USING',      'auth.uid() = user_id',                              org_cond),
      ('materials', 'Users can insert their own materials',            'WITH CHECK', 'auth.uid() = user_id',                              org_cond),
      ('materials', 'Users can update their own materials',            'USING',      'auth.uid() = user_id',                              org_cond),
      ('materials', 'Users can delete their own materials',            'USING',      'auth.uid() = user_id',                              org_cond),
      ('materials', 'Authorized users can view their own materials',   'USING',      'auth.uid() = user_id AND is_user_authorized()',     org_cond),
      ('materials', 'Authorized users can insert their own materials', 'WITH CHECK', 'auth.uid() = user_id AND is_user_authorized()',     org_cond),
      ('materials', 'Authorized users can update their own materials', 'USING',      'auth.uid() = user_id AND is_user_authorized()',     org_cond),
      ('materials', 'Authorized users can delete their own materials', 'USING',      'auth.uid() = user_id AND is_user_authorized()',     org_cond),
      ('materials', 'Users can manage their materials',                'USING',      'auth.uid() = user_id',                              org_cond),
      ('supplier_evaluation_records', 'Users can view own evaluation records',       'USING',      'auth.uid() = user_id', bom_cond),
      ('supplier_evaluation_records', 'Users can create own evaluation records',     'WITH CHECK', 'auth.uid() = user_id', bom_cond),
      ('supplier_evaluation_records', 'Authorized users can view their own supplier evaluation records',   'USING',      'auth.uid() = user_id AND is_user_authorized()', bom_cond),
      ('supplier_evaluation_records', 'Authorized users can insert their own supplier evaluation records', 'WITH CHECK', 'auth.uid() = user_id AND is_user_authorized()', bom_cond),
      ('supplier_evaluation_records', 'Authorized users can update their own supplier evaluation records', 'USING',      'auth.uid() = user_id AND is_user_authorized()', bom_cond),
      ('supplier_evaluation_records', 'Authorized users can delete their own supplier evaluation records', 'USING',      'auth.uid() = user_id AND is_user_authorized()', bom_cond)
    ) AS v(tbl, pol, clause, own, cond)
  LOOP
    -- Postgres keeps only the first 63 bytes of an identifier: three of the 021 names are longer and are stored cut
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tbl AND policyname = left(r.pol, 63)) THEN
      EXECUTE format('ALTER POLICY %I ON public.%I %s (%s AND %s)', left(r.pol, 63), r.tbl, r.clause, r.own, r.cond);
    END IF;
  END LOOP;

  -- 042 update and delete: only unfrozen records, and the update rule states the same check on the new row
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'supplier_evaluation_records' AND policyname = 'Users can update own unfrozen evaluation records') THEN
    EXECUTE format('ALTER POLICY "Users can update own unfrozen evaluation records" ON public.supplier_evaluation_records USING (auth.uid() = user_id AND is_frozen = false AND %s) WITH CHECK (auth.uid() = user_id AND is_frozen = false AND %s)', bom_cond, bom_cond);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'supplier_evaluation_records' AND policyname = 'Users can delete own unfrozen evaluation records') THEN
    EXECUTE format('ALTER POLICY "Users can delete own unfrozen evaluation records" ON public.supplier_evaluation_records USING (auth.uid() = user_id AND is_frozen = false AND %s)', bom_cond);
  END IF;
END
$m1260$;

COMMIT;
