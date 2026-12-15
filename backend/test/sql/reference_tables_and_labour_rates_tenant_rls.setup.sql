-- Loaded before migration 1259: the three tables as the earlier migrations leave them. lhr_records has no CREATE TABLE in the
-- repo (columns the service writes, no organization, no policy), 022 gives the lookup tables no owner column and GRANT ALL, and
-- processes carries the 045 rules (own or shared to read, own to write).
CREATE TABLE public.lhr_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, labour_code text, lhr numeric);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lhr_records TO authenticated;
CREATE TABLE public.processes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, process_name text);
ALTER TABLE public.processes ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.processes TO authenticated;
CREATE POLICY "Users can view their own and global processes" ON public.processes FOR SELECT USING (user_id = auth.uid() OR user_id IS NULL);
CREATE POLICY "Users can update their own processes" ON public.processes FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE TABLE public.process_reference_tables (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), process_id uuid NOT NULL, table_name text);
CREATE TABLE public.process_table_rows (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid NOT NULL REFERENCES public.process_reference_tables(id) ON DELETE CASCADE, row_data jsonb DEFAULT '{}');
GRANT ALL ON public.process_reference_tables, public.process_table_rows TO authenticated;
