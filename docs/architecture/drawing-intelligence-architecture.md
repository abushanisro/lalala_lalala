# Drawing intelligence and CAD reconstruction: audit and design (2026-12-14)

What the drawing-to-solid pipeline does today, what was measured on it, where it is unsafe or stops short, and the
design for complex, multi-sheet drawings. No working code is changed by this document: section 9 lists the changes in the
order they should be made, each with the measure it must meet.

The policy this design keeps: **a solid is built only from what the drawing prints, it is checked against the drawing by
a second, independent method, and anything not proven goes to an engineer.** Nothing here relaxes it.

Method: every figure was measured on the development stack on the day, on drawings written for the tests and on two
private drawings (a split ring in vector form, and a 10-sheet machined chamber whose sheets are bitmaps). Private
drawings are not in this repository and are not named here.

## 1. The pipeline today

```
PDF drawing stored on a part
  │ POST /drawing-readings/parts/:id/model           DrawingModelsService.build: one drawing_models row, status `building`
  │   1 sheet      engine POST /drawing/sheet         drawing3d/sheet.py   (sheet_v2)   PAGE 1 ONLY
  │   2 interpret  one AI call, answers by ids only   drawing-interpretation.ts (d3i_1): no number can come from the model
  │   3 build      engine POST /drawing/build         drawing3d/build.py   (d3b_2)   extrude or revolve, then cuts
  │   4 verify     same request                       drawing3d/verify.py  (d3v_1)   solid projected back onto the sheet
  │   5 gate       drawing-model.ts                   verified: adopted at once · needs_review: an engineer approves (audited)
  ▼
The STEP becomes the part's 3D model; analysis, CAM and cost run from it like any uploaded model.
```

Beside it, for every drawing (vector or picture): one AI reading of the whole PDF gives the part's form, sizes, holes
and features, and `drawing-measure.ts` (dm_v3) works out volume and area from them by formula. That path makes no solid
and is what a part with no model is costed from.

| Stage | What it holds | Where |
|---|---|---|
| Sheet | Segments (line, arc, circle; visible, hidden, centre, phantom), views, tokens with printed values, dimensions with arrow tips, leaders, section lines with their sight, picture boxes, scale per view | `cad-engine/drawing3d/sheet.py` |
| Interpretation | View roles (front, top, section, detail, isometric), form (extrude or revolve), features by token ids, a `review` list | `backend/.../drawing-interpretation.ts` |
| Build | Grid solved from printed dimensions; extruded profile with holes, slabs, patterns, edge-view holes, seats and 45° chamfers; turned profile with off-axis features | `build.py`, `section_profile.py`, `patterns.py`, `round_chains.py`, `edge_cuts.py` |
| Verify | Hidden-line projection per view, section cut by its line, every printed size measured to 1e-4 mm, isometric view, printed mass | `verify.py` |
| Record | Versions of every stage, interpretation, verification, grid-line evidence, flags, approval and adoption (audited) | table `drawing_models` |

## 2. What was measured

| Measure | Result |
|---|---|
| Read one vector sheet (1,148 segments, 133 tokens, 4 views) | 175 ms; the sheet is 0.17 MB of JSON |
| Read one bitmap sheet (answer: not vector) | 6 ms; all 10 sheets 63 ms |
| Build the solid (30 faces) | 0.51 s |
| Write STEP | 0.12 s |
| Verify against 4 views | 2.1 s |
| Peak memory of the engine process over read, build and verify | 218 MB |
| Whole build as the user waits (9 recent local builds that reached the AI) | 24 to 62 s |
| Share of that wait spent in the AI interpretation call | about 90 % (engine work is under 3 s) |
| Bitmap resolution on the chamber sheets | 300 pixels per inch of PDF page; the title block states a sheet one size larger than the page, so 212 pixels per inch of the drawing as drawn: 0.12 mm per pixel on paper |

Reading a sheet is cheap and memory is small. The wait is the AI call, and it is paid again on every rebuild because an
interpretation is not reused (finding F5).

## 3. Findings

Ordered by risk to accuracy.

**F1. Units are not read. An inch drawing can be verified as millimetres.** Proven: the tests' exact plate with its
printed sizes in inches builds a solid of 1.575 × 0.787 × 0.197 "mm" and the verifier answers `verified` with no
mismatch and no flag. The reader, given a real PDF plate dimensioned in inches with the note "ALL DIMENSIONS ARE IN
INCHES", takes the view's scale from its dimensions (0.0139 mm per point where the title block's 1:1 gives 0.3528),
writes no note and has no field for units. The builder and verifier are consistent with each other at any unit, so the
second check cannot see it. A `verified` solid is adopted and costed with no person in between. Only a printed mass with
a known density would catch it. Not run end to end through the AI step, which may or may not put it in `review`.

*Closed by step 0 (the unit contract, `cad-engine/drawing3d/units.py`): the reader decides the unit from the sheet's notes
and from the title block's scale, converts inches to millimetres in one place and keeps what was printed; the verifier
checks the record and, separately, the solid against the paper; the backend adopts no solid whose unit is not confirmed.
A sheet that does not say its unit is built and held for an engineer.*

**F2. Only the first sheet is read.** `sheetOf(pdf, page = 0)` is the only caller and passes no page. A part drawn over
several sheets is built from sheet 1 alone; when sheet 1 is a pictorial cover sheet, nothing is built. Views on other
sheets are neither used as evidence nor checked, so `verified` today means "sheet 1 agrees", not "the drawing agrees".

**F3. Classification is one yes or no per page.** A page with no strokes or no text is `not_vector` with the first
reason that applies. There is no record per document of which sheets are vector, bitmap or mixed, of the bitmap's
resolution, or of whether its text is real text. The chamber's title block is real text and its views are bitmaps: the
answer is right, but nothing says which sheets and why in a form the pages or a job can act on.

*Closed by step 1 (`cad-engine/drawing3d/document.py`, `doc_v1`): every page is classed from four counts (strokes, text
lines, the pictures that cover 2 % of the page or more, the share they cover), with each picture's pixels per millimetre
of paper and the page's printed "SHEET n OF N". The record is kept with each build and shown on the part's model panel.
Until step 3 reads every sheet, a solid of a drawing with other sheets that are not blank is held for an engineer.*

**F4. Where a solid came from is lost at adoption.** Evidence exists for every grid line (`axis, pt, mm, tokens,
fromScale`), for every printed size and for every view. Features have only sentences (`flags`). After adoption the STEP
is the part's `file_3d_path` like an uploaded model: nothing in analysis, CAM, DFM or cost reads `drawing_models`. The
only marks are the file name and the panel that built it. A cost sheet cannot say "geometry reconstructed from the
drawing, approved by this person on this day".

**F5. The build is not a durable job and is not idempotent.** `void this.run(...)` runs in the API process after the
request answers. A restart loses it; the row is shown as failed after 20 minutes and a person starts it again. The
same drawing was built twice 107 s apart on one part (two rows): nothing keys a build by its inputs. Each rebuild of a
vector drawing pays the AI call again although its inputs (file, sheet version, interpreter version, model) are the same.

**F6. What can be built is one extruded or one turned body.** Holes, slabs, patterns, cross holes with their seats and
45° chamfers are cut. Not built: features on more than one pair of faces in general (pockets and steps seen only in an
edge view), countersinks and counterbores in edge views, chamfers at other angles, bodies that are neither form. Every
refusal is a sentence from the builder, never a guess, which is right.

**F7. Geometric tolerances are read and dropped.** A feature control frame is recognised so that its value sizes
nothing. The frame, its datum letters and the feature it points at are not kept for the tolerance editor or for cost.

**F8. Some checks do not exist yet and are held open correctly.** Angles, a linear size across a diameter, depths and
detail views are not measured; each keeps the solid at review. This fails closed and should stay so.

**F9. The benchmark has a gate and no corpus.** `drawing3d/bench.py` fails on any `verified` solid that is not the
reference solid. It runs on sheets written for the tests; a folder of real drawings with their models is local only.

## 4. Feasibility

| Source | Part | Today | Reachable | Limit |
|---|---|---|---|---|
| Native CAD (STEP, Parasolid) | any | exact | exact | none |
| Vector PDF, dimensioned | extruded, turned | built; `verified` when every size and line checks | same, after F1 and F2 | scale-placed coordinates stay at review |
| Vector PDF, dimensioned | prismatic, features on several faces | not built | buildable as stock from the views' outlines plus cuts per view (section 6) | each cut needs its depth printed or drawn in another view |
| Vector PDF, dimensioned | complex chamber over many sheets | not built | a reviewed solid with a complete feature list; `verified` will be rare | evidence, not the kernel: hundreds of sizes, any one unread keeps it at review |
| Bitmap PDF or scan | any | no solid; costed from the AI reading | sizes read twice and compared; no exact solid | 0.12 mm per pixel on paper; in a view drawn at 1:2 to 1:4 that is 0.25 to 0.5 mm on the part, before any reading error |

A bitmap cannot give reconstructed geometry in the sense of this document. Its printed numbers can be exact when read
correctly; where things are can only be estimated from pixels. Whether an estimated solid should exist at all is the
user's decision: it was removed once on purpose. This design does not bring it back (section 7, tier 3).

## 5. Open-source components

Licence rule of the engine (`test_dependency_licences.py`): no GPL or AGPL library; LGPL only as a linked library.
Licences below are as each repository states them on 2026-12-14. None of the candidates has been run on our drawings.

| Need | Component | Licence | Verdict |
|---|---|---|---|
| PDF strokes, text, pictures | pypdfium2 | Apache-2.0 / BSD | in use; keep |
| Solid modelling, projection, STEP | Open CASCADE through pythonocc-core | LGPL | in use; keep. No second kernel and no wrapper layer (build123d, CadQuery: Apache-2.0) is needed |
| Sketch constraints | own grid solver (`solve.py`) | ours | keep. SolveSpace's solver is GPL-3.0 and is excluded |
| Bitmap page analysis, line detection | OpenCV (headless) with ELSED | Apache-2.0 | candidate for tier 3 only |
| Text in bitmaps | PaddleOCR, docTR, Tesseract | Apache-2.0 | candidates; choose by the benchmark of section 8, not by reputation |
| Dimension and tolerance frames in bitmaps | eDOCr2 | MIT | research code, last change 2025-01: use as a baseline to beat, not as a dependency |
| Bitmap to vector | Deep Vectorization of Technical Drawings | MPL-2.0 | research code needing a GPU; not for production |
| Bitmap to vector | potrace, autotrace | GPL | excluded by the licence rule |
| Background jobs | own Postgres queue (`FOR UPDATE SKIP LOCKED`, as `ModelPreviewRunner`) | ours | reuse; no new service |

Published methods the design follows: a base body from the views plus cuts along each view's direction, checked by
projection (volume-based reconstruction from orthographic views). The learned drawing-to-CAD models in the literature
produce plausible sequences, not sizes that can be proven, and do not fit the policy.

## 6. Design: one document, many sheets

### 6.1 The document model (`doc_v1`)

One record per PDF, keyed by the SHA-256 of its bytes within an organization. It is derived data: it can be thrown away
and rebuilt from the file and the stage versions.

As built in step 1 the record carries the file's SHA-256 and is kept with each build (`drawing_models.document`), not in
a table of its own: classing a file takes about 7 ms a page, so making it again costs nothing, and nothing yet looks a
document up by its key. Step 2 keys its jobs by that SHA-256; a table follows only if a job needs to find one.

```
DrawingDocument
  key            organization, sha256, doc version
  pages[]        class: vector | mixed | bitmap | outlined (lines, no text) | text_only | blank
                 why (strokes, text lines, pictures and their pixels per mm), sheet "n of N" from the title block
                 sheet (sheet_v2) when vector or mixed
  units          mm | inch | unknown, with the token that says so         (a document fact, never guessed)
  projection     first | third | unknown, with its evidence
  views[]        id "p2:v3", role, scale and where it came from, parent (section A-A is cut on p1:v2; detail B is of p1:v1)
  tolerances[]   feature control frames: symbol, value, datums, the segment its leader touches
  features[]     the ledger of section 7
```

Ids stay as the sheet reader gives them and are prefixed with their page (`p3:t41`), so `sheet_v2` does not change and
stored interpretations stay valid.

Linking sheets uses only what is printed: the section letter beside a cutting line and under a view, the detail
letter, "SHEET n OF N", one part number across title blocks, and view alignment within a sheet. A link the sheets do not
print is not made; the view is then checked alone or left for review.

### 6.2 Stages as pure steps

Each stage is a function of its inputs' hashes and its own version, and writes under that key. Running it twice
writes the same thing once.

| Stage | Key | Cost today |
|---|---|---|
| classify + read sheets | sha256, page, sheet version | 6 to 175 ms a page |
| link into a document | sha256, doc version | not built |
| interpret | document digest hash, interpreter version, model | one AI call, 20 to 60 s |
| build | interpretation id, builder version | 0.5 s |
| verify | build id, verifier version | 2 s for 4 views; grows with views |
| gate + adopt | verification id | none |

Reading sheets in parallel is not worth building: ten sheets read in under two seconds one after another, and PDFium
allows one thread. Verification is the engine cost that grows (per view), and views are independent: that is where
lanes pay, inside the existing admission gate.

### 6.3 Jobs

One queue table for drawing work, claimed a row at a time with `FOR UPDATE SKIP LOCKED`, a lease with a heartbeat, and
retries with growing delays, as the model preview queue does. The job's key is the stage key above, so a restart or a
second click continues the same work and never pays the AI twice for the same inputs. A stage that fails for a reason a
retry cannot fix closes with that reason. No new service.

### 6.4 Reconstruction for parts with features on several faces

1. **Stock**: the solid common to the extrusions of each principal view's outer outline, each along its own direction.
   For an extruded or turned part this is today's body.
2. **Cuts**: every feature is cut along the direction of the view that shows its shape, to the depth another view
   prints or draws (what `edge_cuts.py` does today for holes and seats). A feature with no depth evidence is not cut and
   is listed.
3. **Check**: the solid is projected onto every orthographic, section and detail view of every sheet. `verified`
   requires all of them, every printed size, known units and no coordinate placed by scale.

This stays inside Open CASCADE (extrude, revolve, cut, common, hidden-line projection). No new kernel work.

## 7. Accuracy and provenance

Three origins, stored on the part's model and carried into every consumer:

| Origin | Meaning | May enter CAM, DFM, cost as geometry |
|---|---|---|
| `native` | the customer's CAD model | yes |
| `reconstructed` | built from a dimensioned vector drawing, with its verification | `verified`: yes. `needs_review`: only after an engineer's audited approval, and shown as such on every cost and program made from it |
| `estimated` | anything placed from pixels | never as geometry. Its sizes may feed the drawing-measured cost, labelled as today |

The feature ledger, one row per feature of a build:

```
id, kind (hole, pocket, slot, thread, chamfer, ...)
source        page, view and segment ids that draw it
sizes         token ids with their printed text and value
placed_by     printed | derived (from printed sizes by geometry) | scale | pixel
confidence    exact | derived | scaled | estimated       (a class that follows from placed_by; no invented percentage)
validation    measured_ok | mismatch | not_measurable, with the verifier's measure
decided_by    nobody | the engineer who approved, and when
```

Rules that follow:

- A size that is not printed is never written. A feature whose size is missing is listed as not built.
- A document whose units are `unknown`, or whose views do not agree on scale, is never `verified`.
- Approval is asked per build and shows the ledger: what is scaled, what was not measured, what was not built.
- Consumers read the origin. A precision route (grinding, tight-tolerance boring) priced from a `needs_review` solid
  shows that beside its cost, as a cost gap and not as a warning banner.

## 8. Benchmark plan

| What | Measure | Budget |
|---|---|---|
| False verified | `verified` solids that differ from the reference model (bench.py, 0.001 mm) | 0, on every corpus, always |
| Inch corpus | the same parts dimensioned in inches | 0 false verified; solid equals the mm one after conversion |
| Coverage | share of in-scope drawings that reach `verified` and `needs_review` | reported per release, no target that could tempt a guess |
| Sheet read | p95 per page | under 0.5 s for 5,000 segments |
| Document of 10 vector sheets | read and link | under 5 s |
| Build + verify | p95 for 12 views | under 30 s, under 1 GB peak memory |
| Whole build, cached interpretation | wall time | under 10 s |
| AI calls per unchanged drawing | count over repeated builds | 1 |
| Job recovery | builds finished after the API is killed mid-build | 100 %, no second AI call |
| Bitmap text reading (tier 3) | exact-match rate of dimension strings, per engine, against a hand-typed set | a reader is used alone only at 99.5 % or better; otherwise two readers must agree |

Corpora: sheets drawn by the tests; generated cases (a known STEP projected to a PDF by our own projection, in mm and in
inches, one sheet and several); and the private folder behind `DRAWING3D_BENCH`, never in the repository.

## 9. Roadmap

**Replaced on 2026-12-15 by `adr-drawing-to-cad-scope.md`.** Steps 0 and 1 below are done. Steps 2 to 8 are re-ordered
there: reconstruction stays as it is for simple extruded and turned parts, and the work goes to reading drawings and to
native models. The table is kept as the record of what was planned.

One pull request each, in this order. A step ships only when its measure in section 8 holds.

| # | Change | Fixes | Done when |
|---|---|---|---|
| 0 | **Done.** Units read as a fact of the sheet; unknown, inferred, conflicting or mixed units can never be `verified` | F1 | inch corpus: 0 false verified |
| 1 | **Done.** Document record with a class per page and its reasons; the page says which sheets are bitmaps; a solid of a drawing with unread sheets is held for review | F3 | every page of a mixed PDF classed; chamber: 10 of 10 `bitmap` with pixels per mm |
| 2 | Durable job, stage keys, interpretation reused | F5 | recovery 100 %; 1 AI call per unchanged drawing |
| 3 | All sheets read, linked and verified; `verified` needs every sheet | F2 | a two-sheet case with a wrong detail on sheet 2 is not verified |
| 4 | Feature ledger and model origin carried to analysis, CAM, DFM and cost | F4 | a cost made from a reviewed solid names its origin and approver |
| 5 | Stock from the views plus cuts per view; counterbore and countersink | F6 | prismatic corpus built with 0 false verified |
| 6 | Tolerance frames and datums kept in the document | F7 | frames reach the tolerance editor with the feature they point at |
| 7 | Bitmap tier: a second reader for sizes, no solid | section 4 | reader chosen by the benchmark; no bitmap document yields a model |
| 8 | Complex chambers: judged on the benchmark after step 5 | section 4 | a decision recorded with its figures |

Step 7 changes nothing about the rule that no model is made from a picture. Any change to that rule is the user's.

## 10. Regression tests to write with each step

- **Units**: the exact plate in inches is never `verified` as built today; with conversion it equals the mm solid. A sheet with no unit note and sizes that disagree with its title scale is held at review.
- **Classification**: a page of bitmaps with real title text is `bitmap`; a vector view beside a shaded picture is `mixed`; lines whose text was turned into outlines are `outlined`; a page of notes is `text_only`; each with its counted reasons.
- **Multi-sheet**: a section named on sheet 1 and drawn on sheet 2 is cut by its own line; a solid that differs only in a sheet 2 view is not verified; two parts in one PDF are not joined.
- **Idempotency**: the same file built twice makes one interpretation; a build interrupted after the AI call resumes without another.
- **Provenance**: every cut feature has a ledger row whose tokens exist on the sheet; a scale-placed feature can never read `exact`; an adopted solid's origin reaches the cost breakdown.
- **Reconstruction**: a block with a pocket seen only in an edge view is cut to its printed depth; without that depth it is listed and not cut.
- **Policy**: no bitmap document produces a STEP; no `needs_review` solid is adopted without an approval row; the benchmark's false-verified gate runs in CI on the generated corpus.

## 11. Principles used

From Kleppmann, *Designing Data-Intensive Applications*: derived data rebuilt from an immutable source by versioned
steps (the file and the stage versions are the truth; everything else is a cache); idempotent operations keyed by their
inputs instead of hoping a job runs once; integrity before timeliness (a late `needs_review` is acceptable, a wrong
`verified` is not); end-to-end checks instead of trust in each layer (the verifier, and the unit gate it lacks today);
and queues with leases for work that must survive a restart.
