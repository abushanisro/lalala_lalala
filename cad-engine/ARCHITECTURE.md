# CAD Engine — Architecture

Current state first (updated 2026-11-23); the domain-boundary refactor log of 2026-09-01 follows it (its layout block is corrected; the narrative is historical).

## How a request flows

```
STEP upload (backend runner, or the browser through the backend)
  -> main.py handler (plain `def`: runs in the threadpool, never on the event loop)
     -> analysis_gate (shared/analysis_gate.py): at most MAX_CONCURRENT_ANALYSES at once, otherwise 429 + Retry-After
        -> POST /analyze/assembly : shared/assembly.py reads the STEP through OpenCascade XDE
              (definitions + instances; repeated instances collapse into a quantity; each distinct part once)
              a product is one part: one written as several bodies (a solid with loose surfaces beside it) is read as
              one part made of its solid bodies, never as an assembly of "SOLID" and "COMPOUND"
              shared/assembly_report.py measures each distinct part and returns the contract JSON
        -> POST /assembly/parts   : a zip with one STEP per requested part id (same files, same order as /analyze/assembly)
        -> POST /analyze/geometry : shared/part_analysis.py analyze_part() (one part: features, DFM, PMI, component features)
              a model already analysed the same way by this engine code is answered from the kept result (below)
        -> GET  /analyze/progress/{run_id} : where the /analyze/geometry request sent with that run_id is (not gated)
        -> POST /measure/geometry : volume, area, bounding box only
        -> POST /analyze/near-net : near_net/compare.py compares a finished part with the blank it is machined from (a forging
              or casting, its own STEP, same coordinate frame): the volume machined off, and every face of the part as left as
              supplied, carrying stock (with the allowance on it) or cut from solid metal, with each model's exact box (how far
              the blank runs past the part's ends reads off the two). Measurements only
        -> POST /simulate/fill    : injection fill simulation of one part (injection_molding/FILL_SIMULATION.md); numpy only,
              stops itself after 150 s, off unless FILL_SIMULATION_ENABLED (a 404, never a 5xx, when off)
```

- **Contract.** `contract/assembly.schema.json` (version 1, additive within a version) is the canonical shape of
  `/analyze/assembly`. The backend keeps a generated copy (`npm run cad:sync-contract`); a backend spec fails when they
  drift. A measurement that cannot be taken is `null` with a code in `problems`, never an invented number.
- **Concurrency and hangs.** The gate bounds concurrent heavy requests. A thread stuck inside OpenCascade cannot be
  cancelled, so a watchdog ends the process (exit code 70) when any request runs longer than
  `ANALYSIS_HARD_LIMIT_SECONDS` (default 900); the container restart policy replaces it and callers retry.
  `/health` reports `limits.max_concurrent_analyses` and `load.{analyses_running, oldest_analysis_seconds}`.
- **Memory.** Measured peak is about 16 MB of RAM per MB of STEP (a 50 MB, 150-part assembly peaks near 800 MB). Size
  `MAX_CONCURRENT_ANALYSES` and the container memory limit together; the compose files default to 1.
- **Limits.** `MAX_FILE_SIZE_MB` (default 100) is the engine's per-file limit and matches the backend
  (`backend/src/common/upload-limits.ts`) and the upload UI.
- **A model is analysed once per way of asking.** `/analyze/geometry` keeps each complete answer (`shared/kept_results.py`,
  JSON files under `TEMP_DIR/analysis_results`) under the SHA-256 of the uploaded bytes, everything else the analysis
  is given (file name, family hint, pull direction, strategy, the user's processes, the face-graph limit) and
  `engine_digest()`: a digest of the engine's code, the reference data it reads (`.json`) and its pinned libraries
  (`requirements.txt`). The
  same model asked the same way again (Machining, then Forging, then Machining) is read back in milliseconds; any change
  to any of those changes the key, so an answer of older code is never served and no version is bumped by hand. A
  miss always computes in full (`force_reanalysis=True` inside), so the older hand-versioned caches never answer in its
  place. A kept answer is a read: it takes no analysis slot, so it never waits behind another part's analysis. `force_reanalysis` from a caller skips the read and replaces the kept answer. `KEPT_ANALYSES` (default 300 files)
  and `KEPT_ANALYSIS_DAYS` (default 30) bound it; the oldest go first. The files are a cache: losing them (a new
  container, an emptied temp dir) only means the next request computes.
- **Progress.** A caller that sends `run_id` can read `GET /analyze/progress/{run_id}` while the analysis runs:
  `{step, elapsed_seconds, percent, remaining_seconds}` (`shared/analysis_progress.py`). The analysis names its steps
  (`analysis_progress.step(...)`); the engine keeps what each step took the last time an analysis of that family
  finished for a model of that size (the file's size to the nearest doubling: a 300 kB bracket does not set the
  estimate of a 3 MB housing), and estimates from the one of this model's size, or of the nearest size there is, scaled
  by how much slower or faster the finished steps of this run were. Until a family has finished once, `percent` and
  `remaining_seconds` are `null`, and a step that outruns what it took last
  time has no `remaining_seconds`: no number is invented. A long measurement is a step of its own
  (`@analysis_progress.named("Measuring the wall thickness")`): the step around it goes on when it returns, and a
  step gone into again is timed as a separate part, so the parts keep one order. A measurement that works through a
  known number of items says how many are done (`analysis_progress.share(done, of)`); what that step takes is then
  worked out from this run, which is what keeps the percent right on a part much larger than the last one. The time left for a model
  analysed for the first time is an estimate from another model: within a few seconds when the two are alike, and out by
  as much as the run takes when one spends its time in a step the other does not (many faces against many features).
  Six ways of scaling were tried on recorded runs; the one kept had the smallest error. Runs are in
  the process's memory (one process), and the read is answered by another thread, so it waits while one long
  OpenCascade call holds the interpreter; callers keep the last answer.
- **Component-features cache.** `ComponentFeatureCache` (memory LRU + disk, 7 days) is keyed by geometry hash plus a
  digest of `component_feature_analyzer.py`, so a code change invalidates it without a hand-bumped version.
- **Not done on purpose.** A shared topology index for the extractors: typical parts analyse in 0.02–0.8 s, so the
  rewrite of the 4,265-line sheet-metal extractor would risk costing inputs for no measured gain. Revisit only if
  profiling larger parts shows a hot spot.
- **Mesh searches go through a grid** (2026-12-08). Profiling a 950-face part showed where the minutes went: the plastic
  wall thickness tested every triangle for every ray and every ball, the undercut and parting-line readings sampled
  triangles one point at a time in Python, and the casting wall search rebuilt its distance tool for every point.
  `injection_molding/recognition/triangle_grid.py` (triangles binned by bounding box, several cell sizes) now narrows
  each ray and ball to the triangles near it, `triangle_samples.py` samples triangles as arrays, and
  `casting_geometry._thickest_wall_by_sphere` loads the boundary once. Each only narrows or batches the same
  arithmetic: the exact tests are unchanged, and the analysis output was compared field by field with the previous
  code on seven models (identical). Measured on that part: the full analysis of one family went from about 150-170 s
  to about 40-55 s.
- **Parts of thousands of features** (2026-12-08). A 2,500-face model analysed as a forging still took minutes after the
  grid, in three places that grow with the square of the feature count. The relations between features
  (`component_feature_analyzer._compute_gcd_relations`) wrote one relation for every pair of features (16 million) and
  returned the first 300: the pairs are now gone through until 300 are written. Its edge midpoints were clustered by
  measuring each against every cluster: they are found through cells (`_clusters_of_midpoints`). The size of each
  feature (`feature_extent.annotate_occurrence_extents`) gave every occurrence's faces to the mesher, twice: a face is
  given once, in the order the occurrences come. (Meshing all the named faces together is faster still and was tried:
  it moves 5 extents in 662 by up to 0.006 mm, because a face's mesh depends on the order its neighbours are meshed in,
  so it was not kept.) The hole grouping compares radii before axis lines. Output compared field by field on 20
  analyses of seven models: identical.
- **Upload pipeline** (backend side): `backend/src/modules/cad-uploads`, queue table `cad_uploads` (migration 917).

## Layout

```
cad-engine/
  main.py                        — FastAPI entrypoint (stays at root)
  sheet_metal/
    feature_extractor.py         — SheetMetalFeatureExtractor (+ _annotate_tap_candidates)
    bend_relationships.py        — bend-to-bend/flange relationship extraction
    din_6935.py                  — the one bend-allowance rule for unfolding, DIN 6935:2011-10: K = k / 2 with
                                   k = 0.65 + 0.5 lg(r / s) below r / s 5, 1 from 5 on, kept in [0, 1] (a sharp corner, r = 0,
                                   puts the neutral fibre on the inside face); BA = angle x (r + K s). The 3D unfold
                                   (feature_extractor, each bend's allowance and K) and the roll-formed strip's neutral width use it
    features/drawn_shell.py      — the one pass over a sheet part's faces (types, areas, offset twins, adjacency) and the drawn
                                   shell (deep draw / fluid cell): depth, opening width, developed and form areas; a drawn
                                   part's flat pattern is its developed sheet
    features/hydroform.py        — what every sheet part is measured for hydroforming ("hydroform", hf_v1): press axis, forming
                                   depth, plan, projected and developed area, main surface, the drawn form, the blank (unfolded,
                                   drawn equal-area or flat), straight and curved flanges, holes (pierced in the flat or not,
                                   edge distance to the main surface)
    features/roll_form.py        — what every single-body sheet part is measured for roll forming ("roll_form", rf_v4): the long
                                   axis (the cross-section bends' common direction, or the axis a curved profile is swept round)
                                   and length, whether it is one section along it (stock_fraction >= 0.8), the section, the strip
                                   width (section area / t, checked against flats + bend arcs; the neutral width by DIN 6935), the cross-section bends in order
                                   across the strip (angle, inner radius, the flat before each, fold direction, level counted out from
                                   the web, the middle of an open strip;
                                   a sharp corner of a profile modelled without bend radii is a bend of radius 0, "sharp"), the
                                   tube (a closed section; a round tube is two half turns meeting at the seam, its wall read from
                                   its skins), the curve, the punched features (holes, cut-outs, lances, forms) at their stations,
                                   the end cuts; null when the part is not a profile (decided from the face records in milliseconds).
                                   Reads drawn_shell.analyse_sheet_faces, not the drawn-shell verdict: a curved profile's twinned
                                   tori read as a drawn shell there and it is still measured here
    nesting.py                   — real-polygon 2D nesting (Nest View)
  injection_molding/
    feature_extractor.py         — InjectionMoldedFeatureExtractor
  die_casting/
    feature_extractor.py         — die-casting extractor (reached through family_hint="die_cast")
  forging/
    feature_extractor.py         — closed-die forging measurements (reached through family_hint="forged")
  additive/
    feature_extractor.py         — additive build measurements: build direction of least support, height, footprint, overhang, support volume, plate contact, holes (RingedHole: a grooved bore) (family_hint="additive"; Additive Manufacturing and Rapid Prototyping)
    voids.py                     — the voids cleaning clears, on a voxel grid: pockets, ring pockets, enclosed cavities, non-round holes, each with its volume and depth
  roto_blow/
    feature_extractor.py         — a blow molded or rotomolded shell: wall, the inside (additive/voids.py), spout, parting line, perimeter, envelope, holes and voids (family_hint="roto_blow")
  pcb/
    service.py, parsers/, extraction/, contract/
                                 — a printed circuit board's board files (Gerber, Excellon, drill report, Pick Place): the board feature graph and its preview (/extract/board, /render/board)
    feature_extractor.py         — a board given as a 3D model: the board found among the model's bodies, its thickness, outline, holes, cutouts and the bodies on each side (family_hint="pcb")
  bar_tube/
    feature_extractor.py         — bar and tube measurements: section swept along a centreline (stock form, bends, developed length, holes, ends, end forms) or cut plate (family_hint="bar_tube")
    centreline.py, section.py    — the centreline (bends joined by straights, section frame) and the cross-section classifier
  composites/
    feature_extractor.py         — laid-up composite laminate measurements: skins, thickness levels, outline, curvature (family_hint="composite")
  contract/
    assembly.schema.json         — /analyze/assembly result contract
  machining/
    machining_feature_recognizer.py — MachiningFeature/MachiningFeatureTree/
                                       MachiningFeatureRecognizer orchestration
                                       (renamed 2026-09-19 from cnc_feature_recognizer.py
                                       per the "Machining is the canonical domain,
                                       not CNC" architecture mandate)
    feature_models.py            — MachiningFeatureType/MachiningFeature/MachiningFeatureTree
                                    data shapes (own module since the same rename)
    stock_envelope.py            — what every machined part is measured for its raw stock ("stock" in machining_features, stk_v2): the
                                   axis the stock runs along (the turning axis when round bar about it is the smallest stock, else the
                                   longest side of the part's tightest box), the length, the round, rectangle and hexagon around the
                                   part seen along it, a through bore on its centre line (round tube), the end faces the saw cuts leave
                                   and the faces already lying on each stock's surface; null when it could not be measured. With it,
                                   the part as a piece cut out of plate ("plate", plt_v1): the direction it is thinnest in, its
                                   thickness, and its silhouette seen along it (the union of the mesh's triangles: the outer boundary's
                                   length, the area inside it, the smallest rectangle round it, the openings through it); null when
                                   that alone could not be measured
  shared/                        — cross-domain, not owned by one manufacturing family
    machining_geometry.py        — hole/cone/counterbore classification + cylinder
                                    collection primitives, extracted out of Machining
                                    (2026-09-19) since Sheet Metal genuinely depends
                                    on them directly — see below; the turning axis (the
                                    direction a part's outer cylinders cover the most area
                                    along, on the line those the part is centred in lie
                                    about: never the centre of its bounding box) and
                                    whether the part lies within its largest turned
                                    diameter, which the family classifier reads
    planar_outline.py            — closed 2D outlines: area, hull, smallest rectangle and circle,
                                    simplification, the regular-hexagon test (bar and tube sections,
                                    roll-formed profiles, the machining stock envelope)
    component_feature_analyzer.py — ComponentFeatureAnalyzer + detect_part_family()
    solid_measures.py            — volume, surface area, bounding box; the principal axes of inertia
    assembly.py / assembly_report.py — STEP assembly structure + the /analyze/assembly result
    part_analysis.py             — analyze_part() (the body of /analyze/geometry) + ComponentFeatureCache
    analysis_gate.py             — concurrency gate + hung-request watchdog
    reference_features.json      — the one canonical feature vocabulary (generated; see scripts/)
    drawing_analyzer.py          — 2D drawing/PDF title-block extraction
    memory_optimizer.py          — CAD memory management + extraction orchestration
    sldprt_converter.py          — SolidWorks SLDPRT -> STEP conversion
    services.py / validators.py / config.py / exceptions.py — infrastructure
```

## Why `feature_extractors.py` split the way it did

The file already contained three independent classes with no shared state between
them — it was one file by accident of history, not by design:

- `SheetMetalFeatureExtractor` (former lines 329–4010, ~3,681 lines)
- `InjectionMoldedFeatureExtractor` (former lines 4018–5039)
- `ComponentFeatureAnalyzer` (former lines 5047–5980) — its own docstring says
  "for **any** detected part family," i.e. it was already self-declared as
  cross-domain, not sheet-metal-owned despite living in the same file.
- `detect_part_family()` (former lines 54–321) — classifies which family a part
  belongs to; used only by `memory_optimizer.py`, genuinely cross-domain by
  construction (it decides *between* domains).
- `_annotate_tap_candidates()` (former lines 24–47) — private helper, called only
  from inside `SheetMetalFeatureExtractor`; moved with it.

## Known intentional cross-domain dependency (partially resolved 2026-09-19)

`sheet_metal/feature_extractor.py` and `sheet_metal/features/forming_spike.py`
originally imported these symbols directly from Machining:

```python
from machining.cnc_feature_recognizer import _TAP_DRILL_RANGES
from machining.cnc_feature_recognizer import CNCFeatureRecognizer, CNCFeature, _detect_counterbores, _classify_cone
```

This was real, pre-existing behavior (verified via the import graph before any file
moved) — Sheet Metal genuinely reuses Machining's tap/counterbore/cone
classification logic. It was preserved exactly as-is in the 2026-09-01 refactor:
no wrapper, no duplication, no partial split of `cnc_feature_recognizer.py`.

**2026-09-19 update:** the "move in later" direction below was executed as part
of the "Machining is the canonical domain, not CNC" architecture mandate.
`_TAP_DRILL_RANGES`, `classify_hole`/`_classify_hole`, `classify_cone`/
`_classify_cone`, `detect_counterbores`/`_detect_counterbores`,
`detect_multistep_holes`, and the raw `collect_cylinders` primitive underlying
`_collect_cylinders` are now genuinely domain-neutral, living in
`shared/machining_geometry.py` with **zero import dependency on
`machining.feature_models`** — the direction described below, now real, not
just aspirational. Sheet Metal's two call sites now import from
`machining.machining_feature_recognizer` (which re-exports these
`shared/machining_geometry.py` names unchanged, so this is not a duplicate
implementation), and the class names are `MachiningFeatureRecognizer`/
`MachiningFeature`.

**Not yet moved, still a real cross-domain dependency:** both Sheet Metal call
sites still instantiate `MachiningFeatureRecognizer()` directly to reach its
`_collect_cylinders`/`_collect_cones` *methods* (thin delegating wrappers over
the now-shared functions, kept as methods so this exact call pattern —
`recognizer._collect_cylinders(...)` — didn't need to change). Promoting this
from "instantiate a Machining class" to a true shared free function is real,
further work, not done in this pass.

The direction to move in later (for what remains) is still:

```
Sheet Metal -> domain-neutral shared geometry/feature primitives
```

rather than:

```
Sheet Metal -> Machining
```

Only extract a symbol into `shared/` when it's genuinely cross-domain-owned —
do not move `MachiningFeatureRecognizer` (or the rest of
`machining_feature_recognizer.py`) into `shared/` merely because Sheet Metal
happens to consume part of it today.

## Sheet Metal -> Bar & Tube (2026-11-22)

`sheet_metal/features/roll_form.py` measures a roll-formed profile as a section swept along a line or an arc, which is what
`bar_tube/` already does for stock: it imports `bar_tube.centreline` (the centreline, `locate` / `to_section` for stations and the
section frame) and `bar_tube.section` (`classify_section`, `min_area_rect`) at module level, and `bar_tube.feature_extractor`'s
`cut_section`, `surface_samples`, `surface_info`, `_arc_from_group`, `_end_kind` and `STOCK_FRACTION` inside its functions (that
module pulls in the forging and injection-molding recognition modules, so a sheet part that is not a profile never imports it).
These are geometry primitives, not bar-and-tube costing; if a third domain needs them they belong in `shared/`.

**2026-11-22, a third domain:** the machining stock envelope (`machining/stock_envelope.py`) measures the round, rectangle and hexagon
around a part seen along its axis, the same outline geometry a bar's section is classified with. The pure 2D helpers it shares (`hull`,
`min_area_rect`, `enclosing_circle_diameter`, `simplify`, the regular-hexagon test, with `area`, `perimeter` and `centroid`) moved to
`shared/planar_outline.py`, and the principal axes of inertia to `shared/solid_measures.py`; `bar_tube/section.py` and
`bar_tube/feature_extractor.py` import them from there under the names they had, so bar and tube and roll forming read them unchanged.
Machining does not import `bar_tube`. The 3D primitives roll forming takes from `bar_tube` (`centreline`, `cut_section`, `surface_info`)
are still used by those two domains only, and stay.

## Verification performed (no OCC available in the refactor environment)

`pythonocc-core` isn't installed in every environment this refactor was done in,
so the real import chain (which pulls in `OCC.*`) couldn't be executed directly.
Verification instead used two static, dependency-free checks:

1. `ast.parse()` on every `.py` file in the tree — confirms syntactic validity.
2. A custom import-graph walker (also `ast`-based) that resolves every local
   `from <package> import <name>` / `import <package>...` statement against the
   actual files on disk and confirms the imported name is really defined there
   (including the `from package import submodule_file` pattern, e.g.
   `from shared import sldprt_converter`).

Both passed clean across all 40 `.py` files. This does **not** substitute for
running the real test suite (`test_bend_relationships.py`,
`test_flat_pattern_outline.py`, `test_nesting.py`) in an environment with
`pythonocc-core` installed — do that before treating this refactor as fully
verified in a deploy pipeline.
