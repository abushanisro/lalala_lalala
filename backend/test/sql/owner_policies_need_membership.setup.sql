-- Loaded before migration 1256 for owner_policies_need_membership.test.sql only (test/sql/run.sh): the baseline's owner-only rules
-- on projects and boms (001) with the organization conditions migration 985 later gave their INSERT and UPDATE WITH CHECK.
ALTER TABLE public.projects ADD COLUMN name text, ADD COLUMN user_id uuid, ADD COLUMN organization_id uuid;
ALTER TABLE public.boms ADD COLUMN name text, ADD COLUMN user_id uuid, ADD COLUMN organization_id uuid;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boms ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.projects, public.boms TO authenticated;
CREATE POLICY "Users can view their own projects" ON public.projects FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can update their own projects" ON public.projects FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete their own projects" ON public.projects FOR DELETE USING (auth.uid() = user_id);
CREATE POLICY "Users can view their own boms" ON public.boms FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can update their own boms" ON public.boms FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete their own boms" ON public.boms FOR DELETE USING (auth.uid() = user_id);
