-- ============================================================================
-- Migration 1168: a part's cost checkpoints are written as the caller, under row-level security
-- ============================================================================
-- Migration 1167 let a signed-in user read cost_studio_checkpoints and left every write to the service role, which bypasses row-level
-- security: the database then took the organization and the part the backend named on trust, and the privileged-call budget (scripts/
-- rls-bypass-baseline.json) had to carry an exception for it. The writes are now the caller's, and the database itself decides them:
--   * insert: by the caller (created_by), for one of the caller's organizations, and for a BOM item the caller can see (bom_items has its
--     own row-level security, so the EXISTS is true only for the caller's own parts);
--   * update: only the columns a change and an undo set (revision_after; restored_at, restored_by), on a checkpoint of the caller's
--     organization and of a part the caller can see, and the row stays in that organization and on that part;
--   * delete: a checkpoint of the caller's organization and of a part the caller can see (a failed change drops its own, and the newest
--     20 per part, none older than 30 days, are kept).
-- The service role keeps its grant (operations); the backend no longer uses it for this table. Schema only.
-- ============================================================================

DROP POLICY IF EXISTS org_insert_cost_studio_checkpoints ON public.cost_studio_checkpoints;
CREATE POLICY org_insert_cost_studio_checkpoints ON public.cost_studio_checkpoints FOR INSERT TO authenticated
  WITH CHECK (
    created_by = (SELECT auth.uid())
    AND organization_id IN (SELECT current_user_org_ids())
    AND EXISTS (SELECT 1 FROM public.bom_items i WHERE i.id = cost_studio_checkpoints.bom_item_id)
  );

DROP POLICY IF EXISTS org_update_cost_studio_checkpoints ON public.cost_studio_checkpoints;
CREATE POLICY org_update_cost_studio_checkpoints ON public.cost_studio_checkpoints FOR UPDATE TO authenticated
  USING (
    organization_id IN (SELECT current_user_org_ids())
    AND EXISTS (SELECT 1 FROM public.bom_items i WHERE i.id = cost_studio_checkpoints.bom_item_id)
  )
  WITH CHECK (
    organization_id IN (SELECT current_user_org_ids())
    AND EXISTS (SELECT 1 FROM public.bom_items i WHERE i.id = cost_studio_checkpoints.bom_item_id)
  );

DROP POLICY IF EXISTS org_delete_cost_studio_checkpoints ON public.cost_studio_checkpoints;
CREATE POLICY org_delete_cost_studio_checkpoints ON public.cost_studio_checkpoints FOR DELETE TO authenticated
  USING (
    organization_id IN (SELECT current_user_org_ids())
    AND EXISTS (SELECT 1 FROM public.bom_items i WHERE i.id = cost_studio_checkpoints.bom_item_id)
  );

-- Only the columns a write sets: the kept inputs, who made it and when, and the part and organization never change after the insert.
GRANT INSERT, DELETE ON public.cost_studio_checkpoints TO authenticated;
GRANT UPDATE (revision_after, restored_at, restored_by) ON public.cost_studio_checkpoints TO authenticated;

NOTIFY pgrst, 'reload schema';
