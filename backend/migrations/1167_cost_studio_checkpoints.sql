-- ============================================================================
-- Migration 1167: the inputs of a part's cost as they were before a change made from the chat
-- ============================================================================
-- A part's applied cost has no history: scenario_overrides.appliedScenario is one state record, and an Apply replaces the process rows. A change
-- made from the chat beside a part (the cost workspace) must be undoable, so before each such change the INPUTS the cost was applied with are kept:
--   cost_studio_checkpoints  one row per change: the item's annual volume and material, its scenario settings, its own calculator values, the
--                            revision of the applied cost before and after, who and when, and when it was restored. A checkpoint holds inputs
--                            only, never a cost: restoring writes the inputs back through the same services and runs one Apply, so the cost
--                            engines compute the cost again.
-- Writes are made by the backend (service role) after it has read the BOM item as the user (row-level security decides whether it is theirs); users
-- only read their organization's rows. Same pattern as calculator_field_overrides (migration 1011). The backend keeps the newest 20 per part and
-- 30 days. Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.cost_studio_checkpoints (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_item_id     uuid NOT NULL REFERENCES public.bom_items(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  summary         text NOT NULL CHECK (char_length(btrim(summary)) BETWEEN 1 AND 500),
  revision_before integer NOT NULL CHECK (revision_before >= 0),
  revision_after  integer CHECK (revision_after >= 0),
  snapshot        jsonb NOT NULL,
  restored_at     timestamptz,
  restored_by     uuid
);

CREATE INDEX IF NOT EXISTS cost_studio_checkpoints_item_idx ON public.cost_studio_checkpoints (bom_item_id, created_at DESC);

COMMENT ON TABLE public.cost_studio_checkpoints IS 'The inputs a part''s cost was applied with before a change made from the chat, so the change can be undone. Inputs only, never a cost.';

ALTER TABLE public.cost_studio_checkpoints ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_select_cost_studio_checkpoints ON public.cost_studio_checkpoints;
CREATE POLICY org_select_cost_studio_checkpoints ON public.cost_studio_checkpoints FOR SELECT
  USING (organization_id IN (SELECT current_user_org_ids()));

-- Signed-in users read (through the policy above) and never write; anonymous callers have nothing; the backend's service role keeps the rows.
REVOKE ALL ON public.cost_studio_checkpoints FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.cost_studio_checkpoints FROM authenticated;
GRANT SELECT ON public.cost_studio_checkpoints TO authenticated;
GRANT ALL ON public.cost_studio_checkpoints TO service_role;

NOTIFY pgrst, 'reload schema';
