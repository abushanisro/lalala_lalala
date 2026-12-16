-- Stand-ins for the objects migration 1263 drops: the shapes matter (types, views, overloads, foreign keys, rows), not the columns.
CREATE TYPE public.delivery_status AS ENUM ('pending');
CREATE TYPE public.delivery_priority AS ENUM ('normal');
CREATE TYPE public.invoice_status AS ENUM ('draft');
CREATE TABLE public.rfq_records_stub (id int);
CREATE VIEW public.rfq_summary AS SELECT id FROM public.rfq_records_stub;
CREATE VIEW public.material_lookup_view AS SELECT 1 AS x;
CREATE FUNCTION public.update_bom_items_sort_order(p jsonb, u uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION public.update_bom_items_sort_order(p jsonb) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION public.upsert_lookup_coverage_gap(a text) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION public.get_bom_child_parts_total_cost(a uuid) RETURNS numeric LANGUAGE sql AS 'SELECT 1::numeric';
-- a function that stays, with a name close to a dropped one
CREATE FUNCTION public.update_bom_items_sort_order_keep() RETURNS void LANGUAGE sql AS 'SELECT';

-- empty tables: dropped
CREATE TABLE public.calculator_executions (id int PRIMARY KEY);
CREATE TABLE public.capability_vendor_scores (id int PRIMARY KEY);
CREATE TABLE public.machining_parameters (id int PRIMARY KEY);
CREATE TABLE public.laser_cutting_parameters (id int PRIMARY KEY);
-- a parent with rows and its empty child: the child goes, the parent stays
CREATE TABLE public.tool_library (id int PRIMARY KEY);
CREATE TABLE public.machine_tool_matrix (id int PRIMARY KEY, tool_id int REFERENCES public.tool_library (id));
INSERT INTO public.tool_library VALUES (1);
-- a table with rows: kept
CREATE TABLE public.vendor_assessment_criteria (id int PRIMARY KEY);
INSERT INTO public.vendor_assessment_criteria VALUES (1);
-- an empty table another table points at: kept
CREATE TABLE public.process_taxonomy_lookup_tables (id int PRIMARY KEY);
CREATE TABLE public.lookup_table_user (id int PRIMARY KEY, lt int REFERENCES public.process_taxonomy_lookup_tables (id));
-- a table that is not on the list: untouched
CREATE TABLE public.unrelated_table (id int);
INSERT INTO public.unrelated_table VALUES (1);

-- As databases created from the baseline have it (QA, production, the local stack): the trigger 004 put on bom_items for
-- update_bom_total_items, which 061 and 062 drop on a database built from the migrations alone. Without it gone first, the
-- function could not be dropped and the migration failed there.
CREATE TABLE IF NOT EXISTS public.bom_items (id uuid);
CREATE FUNCTION public.update_bom_total_items() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN COALESCE(NEW, OLD); END';
CREATE TRIGGER trigger_update_bom_total_items AFTER INSERT OR DELETE ON public.bom_items FOR EACH ROW EXECUTE FUNCTION public.update_bom_total_items();
