-- Loaded before migration 1258 for owner_policies_need_membership_cost_and_rfq.test.sql only (test/sql/run.sh): the owner-only rules
-- of process_cost_records (034) and rfq_tracking (059) as the migrations left them.
CREATE TABLE public.process_cost_records (id uuid PRIMARY KEY, operation text, user_id uuid, organization_id uuid);
CREATE TABLE public.rfq_tracking (id uuid PRIMARY KEY, name text, user_id uuid, organization_id uuid);
ALTER TABLE public.process_cost_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfq_tracking ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.process_cost_records, public.rfq_tracking TO authenticated;
CREATE POLICY "Users can view own process cost records" ON public.process_cost_records FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own process cost records" ON public.process_cost_records FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own process cost records" ON public.process_cost_records FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own process cost records" ON public.process_cost_records FOR DELETE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete their own RFQ tracking" ON public.rfq_tracking FOR DELETE USING (user_id = auth.uid());
-- the organization rule 549 / 552 added beside them (reads need it; the owner-only rule is what is under test)
CREATE POLICY org_select_process_cost_records ON public.process_cost_records FOR SELECT USING (organization_id IN (SELECT public.current_user_org_ids()));
CREATE POLICY org_select_rfq_tracking ON public.rfq_tracking FOR SELECT USING (organization_id IN (SELECT public.current_user_org_ids()));
