-- ============================================================================
-- Migration 1245: each wire EDM machine's technology table
-- ============================================================================
-- The project owner's decisions of 2026-12-09 ("CAM for every machine", "Per machine, seeded"): the Wire EDM line is timed the way a
-- wire EDM CAM system times it, from the machine's own technology table, not from one feed for every machine. Each wire EDM record gets
-- its table as a specs key, read by backend wire-edm-time.ts:
--
--   specs.wire_edm_tech = {
--     source             where the figures come from ("published typical ..." until the shop enters its machine's own)
--     material, wire     what the table is for: hardened tool steel, 0.25 mm brass wire (most wire EDM work is hardened slots; a part of
--                        another metal is timed on it with a warning: no maker publishes a factor against steel)
--     area_rate_mm2_min  the rough cut's area rate by workpiece thickness, [[thickness mm, mm^2/min], ...]
--     skim_feed_ratio    each skim's feed as a share of the rough cut's linear feed at that thickness, in order (the last repeats)
--     threading_s        automatic wire threading time per start (s)
--   }
--
-- Figures (research digest ~/emithran-backups/research/cam-edm-grinding-2026-12-09.md; no maker publishes its condition tables):
--   area rate: tool steel, 0.25 mm brass. About 180 mm^2/min at 30 mm and 80 at 100 mm (wsmtechnology, "manufacturer data"); bands
--     <=20 mm 150-300, 20-50 mm 80-150, 50-100 mm 40-80, 100-200 mm 20-40, 200-400 mm 10-20 (sinbo-machining); a plateau to about
--     100 mm with a falloff below 20 mm (GF patent shape). The curve below follows those points: 10 mm 150, 20 mm 180, 30 mm 180,
--     50 mm 130, 100 mm 80, 150 mm 50, 200 mm 30, 300 mm 18, 400 mm 12.
--   Scaled by the maker's published ceiling where there is one: Mitsubishi FA 300 mm^2/min (the curve as it is, x 1.0); FANUC ROBOCUT up
--     to 330 (x 1.1). Makino DUO43, Mitsubishi BA24 and MD+PRO II: no published figure, the curve as it is.
--   skims: 50% then 35% of the rough feed (wsmtechnology worked example; published range 0.35x to 4x, so a shop's own table should
--     replace it).
--   threading: Mitsubishi about 12 s, Makino about 15 s, FANUC 15 s (trade press: modern machines 10-20 s).
--
-- Idempotent: the same values are re-set. Every location's row of each machine.
-- Verify: SELECT machine_name, location, specs->'wire_edm_tech'->>'source' FROM mhr_records WHERE machine_class = 'wire_edm' ORDER BY 1, 2;
-- ============================================================================

WITH curve(scale, machine_name, threading_s, source) AS (VALUES
  (1.0, $str$Mitsubishi FA-50V$str$,    12, $str$published typical: tool steel, 0.25 mm brass (Mitsubishi FA ceiling 300 mm2/min)$str$),
  (1.0, $str$Mitsubishi BA24$str$,      12, $str$published typical: tool steel, 0.25 mm brass (no maker figure for this machine)$str$),
  (1.0, $str$Mitsubishi MD+PRO II$str$, 12, $str$published typical: tool steel, 0.25 mm brass (no maker figure for this machine)$str$),
  (1.0, $str$Makino DUO43$str$,         15, $str$published typical: tool steel, 0.25 mm brass (no maker figure for this machine)$str$),
  (1.1, $str$Fanuc 0id$str$,            15, $str$published typical: tool steel, 0.25 mm brass, x 1.1 (FANUC ROBOCUT ceiling 330 mm2/min)$str$),
  (1.1, $str$Fanuc 1id$str$,            15, $str$published typical: tool steel, 0.25 mm brass, x 1.1 (FANUC ROBOCUT ceiling 330 mm2/min)$str$)
)
UPDATE mhr_records m SET
  specs = COALESCE(m.specs, '{}'::jsonb) || jsonb_build_object('wire_edm_tech', jsonb_build_object(
    'source', c.source,
    'material', 'hardened tool steel',
    'wire', '0.25 mm brass',
    'area_rate_mm2_min', (
      SELECT jsonb_agg(jsonb_build_array(p.t, round((p.r * c.scale)::numeric, 1)) ORDER BY p.t)
      FROM (VALUES (10, 150), (20, 180), (30, 180), (50, 130), (100, 80), (150, 50), (200, 30), (300, 18), (400, 12)) AS p(t, r)
    ),
    'skim_feed_ratio', jsonb_build_array(0.5, 0.35),
    'threading_s', c.threading_s
  )),
  updated_at = now()
FROM curve c
WHERE m.machine_class = 'wire_edm' AND m.machine_name = c.machine_name;
