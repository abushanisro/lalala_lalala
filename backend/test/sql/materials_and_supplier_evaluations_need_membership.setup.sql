-- Loaded before migration 1260 for materials_and_supplier_evaluations_need_membership.test.sql only (test/sql/run.sh): the owner-only
-- rules of materials (001, 012, 019) and supplier_evaluation_records (042, 021) as the migrations left them, and a bom_items that
-- only a member of the row's organization reads (what 1256 and the organization rules of bom_items give).
CREATE FUNCTION public.is_user_authorized() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
ALTER TABLE public.bom_items ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.bom_items TO authenticated;
CREATE POLICY org_select_bom_items ON public.bom_items FOR SELECT USING (organization_id IN (SELECT public.current_user_org_ids()));

CREATE TABLE public.materials (id uuid PRIMARY KEY, name text, user_id uuid NOT NULL, organization_id uuid);
CREATE TABLE public.supplier_evaluation_records (id uuid PRIMARY KEY, note text, user_id uuid NOT NULL, bom_item_id uuid, is_frozen boolean DEFAULT false);
ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_evaluation_records ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.materials, public.supplier_evaluation_records TO authenticated;
CREATE POLICY "Users can view their own materials" ON public.materials FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert their own materials" ON public.materials FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update their own materials" ON public.materials FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete their own materials" ON public.materials FOR DELETE USING (auth.uid() = user_id);
CREATE POLICY "Authorized users can view their own materials" ON public.materials FOR SELECT USING (auth.uid() = user_id AND is_user_authorized());
CREATE POLICY "Authorized users can insert their own materials" ON public.materials FOR INSERT WITH CHECK (auth.uid() = user_id AND is_user_authorized());
CREATE POLICY "Authorized users can update their own materials" ON public.materials FOR UPDATE USING (auth.uid() = user_id AND is_user_authorized());
CREATE POLICY "Authorized users can delete their own materials" ON public.materials FOR DELETE USING (auth.uid() = user_id AND is_user_authorized());
CREATE POLICY "Users can manage their materials" ON public.materials FOR ALL USING (auth.uid() = user_id);
CREATE POLICY "Users can view own evaluation records" ON public.supplier_evaluation_records FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can create own evaluation records" ON public.supplier_evaluation_records FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own unfrozen evaluation records" ON public.supplier_evaluation_records FOR UPDATE USING (auth.uid() = user_id AND is_frozen = false) WITH CHECK (auth.uid() = user_id AND is_frozen = false);
CREATE POLICY "Users can delete own unfrozen evaluation records" ON public.supplier_evaluation_records FOR DELETE USING (auth.uid() = user_id AND is_frozen = false);
CREATE POLICY "Authorized users can view their own supplier evaluation records" ON public.supplier_evaluation_records FOR SELECT USING (auth.uid() = user_id AND is_user_authorized());
CREATE POLICY "Authorized users can insert their own supplier evaluation records" ON public.supplier_evaluation_records FOR INSERT WITH CHECK (auth.uid() = user_id AND is_user_authorized());
CREATE POLICY "Authorized users can update their own supplier evaluation records" ON public.supplier_evaluation_records FOR UPDATE USING (auth.uid() = user_id AND is_user_authorized());
CREATE POLICY "Authorized users can delete their own supplier evaluation records" ON public.supplier_evaluation_records FOR DELETE USING (auth.uid() = user_id AND is_user_authorized());
