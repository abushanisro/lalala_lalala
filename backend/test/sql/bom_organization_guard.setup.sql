-- Loaded before migration 1283 for bom_organization_guard.test.sql only (test/sql/run.sh): the rules on projects,
-- boms and bom_items as 544 and 1256 leave them.
CREATE OR REPLACE FUNCTION public.is_user_authorized() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() IS NOT NULL $$;
ALTER TABLE public.projects ADD COLUMN name text, ADD COLUMN user_id uuid, ADD COLUMN organization_id uuid;
ALTER TABLE public.boms ADD COLUMN name text, ADD COLUMN project_id uuid, ADD COLUMN user_id uuid, ADD COLUMN organization_id uuid;
ALTER TABLE public.bom_items ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bom_items ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.projects, public.boms, public.bom_items TO authenticated;
CREATE POLICY org_select_projects ON public.projects FOR SELECT USING (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_select_boms ON public.boms FOR SELECT USING (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_insert_boms ON public.boms FOR INSERT WITH CHECK (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_update_boms ON public.boms FOR UPDATE USING (organization_id IN (SELECT public.current_user_org_ids())) WITH CHECK (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY "Users can view their own boms" ON public.boms FOR SELECT USING (auth.uid() = user_id AND (organization_id IS NULL OR organization_id IN (SELECT public.current_user_org_ids())));
CREATE POLICY org_select_bom_items ON public.bom_items FOR SELECT USING (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_insert_bom_items ON public.bom_items FOR INSERT WITH CHECK (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_update_bom_items ON public.bom_items FOR UPDATE USING (organization_id IN (SELECT public.current_user_org_ids())) WITH CHECK (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY "Users can view bom_items for their boms" ON public.bom_items FOR SELECT USING (EXISTS (SELECT 1 FROM public.boms WHERE boms.id = bom_items.bom_id AND boms.user_id = auth.uid()));
CREATE POLICY "Users can insert bom_items for their boms" ON public.bom_items FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.boms WHERE boms.id = bom_items.bom_id AND boms.user_id = auth.uid()));
CREATE POLICY "Users can update bom_items for their boms" ON public.bom_items FOR UPDATE USING (EXISTS (SELECT 1 FROM public.boms WHERE boms.id = bom_items.bom_id AND boms.user_id = auth.uid()));
