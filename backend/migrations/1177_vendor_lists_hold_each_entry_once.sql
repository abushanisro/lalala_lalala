-- ============================================================================
-- Migration 1177: a vendor's processes, industries, materials and certifications hold each entry once
-- ============================================================================
-- Vendors imported from the CSV (and some typed in) carry the same entry more than once: {"Sand Casting","Sand Casting"},
-- {"Closed Die Forging","Open Die Forging","Closed Die Forging","Open Die Forging"}. The Vendors page lists each entry as its own
-- badge and filter option, keyed by its text, so a repeat is shown twice and React reports two children with the same key
-- ("CNC Machining"); counts by process were counted twice as well.
--
-- Every way a vendor is written (the CSV import, the create and edit forms, a direct write) goes through the table, so the rule is
-- kept there: a trigger keeps each list's entries trimmed, without blanks, and each once (the first spelling kept, whatever its
-- case), in the order given. The vendors already stored are put right once.
-- Idempotent.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.each_entry_once(p_entries text[])
RETURNS text[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN p_entries IS NULL THEN NULL ELSE coalesce((
    SELECT array_agg(entry ORDER BY position)
    FROM (
      SELECT DISTINCT ON (lower(btrim(e))) btrim(e) AS entry, position
      FROM unnest(p_entries) WITH ORDINALITY AS u(e, position)
      WHERE e IS NOT NULL AND btrim(e) <> ''
      ORDER BY lower(btrim(e)), position
    ) kept
  ), '{}'::text[]) END
$$;

COMMENT ON FUNCTION public.each_entry_once(text[]) IS 'A list with each entry once: trimmed, blanks dropped, the first spelling of each (case-insensitive) kept, in the order given.';

CREATE OR REPLACE FUNCTION public.vendors_lists_hold_each_entry_once()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  NEW.process := public.each_entry_once(NEW.process);
  NEW.industries := public.each_entry_once(NEW.industries);
  NEW.materials := public.each_entry_once(NEW.materials);
  NEW.certifications := public.each_entry_once(NEW.certifications);
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trigger_vendors_lists_hold_each_entry_once ON public.vendors;
CREATE TRIGGER trigger_vendors_lists_hold_each_entry_once
  BEFORE INSERT OR UPDATE OF process, industries, materials, certifications ON public.vendors
  FOR EACH ROW EXECUTE FUNCTION public.vendors_lists_hold_each_entry_once();

-- The vendors stored with a repeat, put right (the trigger does it as they are written).
UPDATE public.vendors
SET process = process, industries = industries, materials = materials, certifications = certifications
WHERE process IS DISTINCT FROM public.each_entry_once(process)
   OR industries IS DISTINCT FROM public.each_entry_once(industries)
   OR materials IS DISTINCT FROM public.each_entry_once(materials)
   OR certifications IS DISTINCT FROM public.each_entry_once(certifications);
