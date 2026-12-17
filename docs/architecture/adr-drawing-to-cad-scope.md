# Decision record: what Emithran does with a 2D drawing (2026-12-15)

**Status:** proposed. It is accepted when this document is merged, and it then replaces the roadmap in section 9 of
`drawing-intelligence-architecture.md`. That document's audit, findings and measurements stand.

**Amended 2026-12-16: no solid is built from a drawing.** The owner's decision: a part with only a 2D drawing is read and
costed from the drawing, and nothing else. The narrow reconstruction this record kept (a solid built from a vector PDF, used
when verified or approved) is removed: its page, its three API routes, its service and its interpretation step. The geometry
state of a part is now `native`, `drawing only` or `none`; `reconstructed` survives only as a word a cost applied earlier may
carry. Where the sections below speak of a reconstructed solid, a build or an approval, they describe what was, not what is.
Still to follow, each on its own: the builder in the engine (`cad-engine/drawing3d`, except its page classing and sheet
pictures, which the reader uses) and the `drawing_models` table, with any part that took a built solid as its model returned
to its drawing.

**The decision in one paragraph.** Emithran is a manufacturing intelligence product. A 3D model made from a drawing is
one way to feed it, not a goal of its own. A part with a CAD model is analysed from the model. A part with only a
drawing is understood from the drawing and costed from what the drawing states, with its assumptions shown. A solid is
reconstructed only for the narrow class of parts the existing builder already handles, and it is used only when it has
been checked or approved. Automatic reconstruction of any drawing is not attempted.

No working code is changed or removed by this document.

## 1. Why now: what was measured

Figures are from the development stack. Private drawings are not in this repository and are not named.

| Fact | Figure |
|---|---|
| Reconstruction code in the engine (`cad-engine/drawing3d`) | 7,258 lines in 16 files, 165 tests |
| What it can build | one extruded or one turned body, with holes, slabs, patterns, cross holes and 45° chamfers |
| A ten-sheet scanned drawing of a machined housing | no solid, correctly: every sheet is a picture |
| The same housing's real model, as the feature recogniser counts it | 280 hole features, 146 of them threaded. The count includes bores and steps that a drawing does not call out as holes, so it is an upper bound and not the drawing's own truth |
| The drawing reading of that housing, as shipped | 27 holes, 2 threaded rows |
| Why the reading misses them | all ten sheets reach the vision model as one picture a page, at about 5 pixels per millimetre of paper where the scan has 12; and holes are marked with item numbers whose thread and quantity are in an item list on sheet 1 |
| Trial on the same housing: each sheet read on its own from tiles at the scan's sharpness, then joined | 157 holes, 125 threaded. For each of the eight insert sizes the callouts found add up to the item list's quantity exactly (20, 6, 8, 38, 12, 13, 18, 8) |
| Cost of that trial reading | about 35,000 input tokens and 40 s a sheet, sheets three at a time, and one joining call of 140 s: about 1.7 US dollars for the ten sheets |
| Wait for a solid build on a vector drawing | 24 to 62 s, about 90 % of it one AI call that is paid again on every rebuild |
| Native model analysis of a reference part | 175 s, 81 % of it CAM planning; two thirds of the planning is 37,034 single offset calls in one function |
| Where a solid came from, after it is adopted | not recorded on the part: the file sits where an uploaded model sits |

Three conclusions follow.

1. **The cost of a drawing-only part depends on the reading, not on a solid.** The housing is costed today from a
   reading that holds 27 of its holes where the drawing calls out at least 157, and 2 of its 125 threads. No amount of reconstruction work changes that number; reading the sheets
   properly does.
2. **Reconstruction pays back only where it is already cheap.** The builder is correct for simple extruded and turned
   parts and refuses everything else with a reason. Extending it to housings means every size of hundreds, on many
   sheets, read and linked without one error: the section 4 feasibility table of the earlier design already says a
   verified solid will be rare there.
3. **Native CAD is where most parts and most of the waiting are.** On the development database 277 of 350 parts have a
   model and 25 have only a drawing.

## 2. Decision

### Three levels of input

| Level | Input | What the product does | Geometry used downstream |
|---|---|---|---|
| 1 | Native CAD: STEP preferred, Parasolid, STL as today | full analysis, feature recognition, CAM, DFM, cost | the model |
| 2 | A drawing: vector or scanned PDF, or an image | a structured, traceable reading: sizes, holes and threads, tolerances and feature control frames, material, finish, notes, open questions. Cost from the reading, labelled, with assumptions | none. No solid is needed and none is made up |
| 3 | A drawing of a simple extruded or turned part, as drawn lines | the existing builder makes a solid; an independent check verifies it | the solid, only when `verified` with confirmed units and no unread sheet, or approved by an engineer |

Level 3 is an optional improvement on level 2 for the parts it fits. A part never waits for it and never depends on it.

### Four states of geometry

Every part says which one it is in, and everything made from the part repeats it.

| State | Meaning | Analysis, CAM, DFM as geometry | Cost |
|---|---|---|---|
| `native` | the customer's CAD model | yes | from the model |
| `reconstructed` | built from a drawing; carries `verified` or `approved by <person> on <date>` | yes, and every program and cost made from it says so | from the solid, labelled |
| `estimated` | a shape placed from pixels or guessed | **never.** Nothing in the product produces one today; the state exists so that nothing can enter under another name | not as geometry |
| `drawing only` | no solid; a reading of the drawing | no geometry | from the reading, labelled "from the drawing", with its assumptions |

Rules:

- A `needs_review` solid is never adopted without an approval that is written to the audit trail with the approver.
- Nothing writes a part's 3D file from a drawing except adoption of a `verified` or approved solid.
- A value that the drawing does not state is not written. What could not be read is listed, not filled in.
- The product does not claim that a reading or a reconstructed solid is exact engineering data. It says what was read,
  from which sheet, and what was assumed.

## 3. Audit: retain, simplify, postpone, deprecate

| Part of the system | Verdict | Reason |
|---|---|---|
| Native model analysis, feature graph, CAM, DFM, cost engines | **Retain, and invest** (priority 2) | the product's core; where the waiting is |
| Unit contract (`units.py`), independent verifier, unit gate on adoption | **Retain** | priority 0, shipped; the reason a wrong solid cannot be costed |
| Page classes (`document.py`), unread-sheets gate | **Retain** | cheap, deterministic; also what tells level 2 which sheets are scans |
| Sheet reader, builder, verifier for extruded and turned parts | **Retain as is** (priority 5) | correct inside its class, refuses outside it. No new geometry classes for now |
| AI drawing reading (`drawing-reading.ts`) and the machining reading | **Retain, and invest** (priorities 3 and 4) | this is level 2. Its weakness is measured above |
| Cost from the reading (`drawing-measure.ts`, the drawing CAM estimate) | **Retain, and invest** (priority 4) | already costs drawing-only parts; lacks stated uncertainty |
| Automatic solid build for every PDF part on the New page | **Simplify** | build automatically only for a single sheet of drawn lines (the case that can be adopted without a person). Other drawings get the reading at once and a "Build a model" action. Saves the AI call and the wait where no solid can be adopted |
| Model panel wording | **Simplify** | say the level plainly: "Costed from the drawing" is a normal outcome, not a failure of the model build |
| Three drawing records on a part (`drawing_reading`, `drawing_intelligence`, `drawing_extraction`) | **Postpone, with analysis first** | all three are read today (6, 19 and 5 backend files). Joining them is worth doing and is not safe to do blind |
| Durable build job with stage keys (old step 2) | **Postpone** | protects a wait that priority 5 no longer justifies. One piece is kept: a retry of the AI step, which failed once and passed on the second try in an end-to-end run |
| All sheets linked and verified for a solid (old step 3) | **Postpone** | the unread-sheets gate already fails safe: a multi-sheet solid goes to an engineer |
| Stock from the views plus cuts per view, counterbores in edge views (old step 5) | **Postpone** | the expensive road to housings; see conclusion 2 |
| Complex chambers as solids (old step 8) | **Stop** | decided here: they are level 2 parts |
| A separate OCR dependency for scans (old step 7 candidates) | **Postpone** | the vision reader on sharp tiles is measured first; a second reader is added only if it misses the acceptance figures of section 5 |
| Estimated solid from a picture | **Stays removed** | removed earlier on purpose; nothing here brings it back |

**Nothing is deleted.** Postponed work that was started is parked on its branch and listed in section 7.

## 4. Revised roadmap

One pull request per line, each from `develop`. The order is the priority order.

| P | Change | State |
|---|---|---|
| 0 | Inch and millimetre verification defect | **Done** (unit contract; page classes and unread-sheets gate; audit fields) |
| 1a | Geometry state on the part: `native`, `reconstructed` (verified or approved, by whom, when, which build), `drawing only`. **Done**, and not stored: it is worked out from the part's files and its adopted builds each time it is asked (`geometry-state.ts`), so there was nothing to back-fill and no copy that can disagree with the records | done |
| 1b | The state carried into the analysis record, the CAM programs, the DFM result and every cost record and quote; shown beside the cost as a fact of the part, not as a warning | after 1a |
| 2a | CAM planning: the offset loop of rough side milling done in one vector operation | independent of 1 |
| 2b | CAM planning in a worker process with a memory and time limit, so that a large part cannot take the engine down | after 2a |
| 2c | Model analysis as a database-backed job that survives a restart | after 2b |
| 3a | Every sheet of a drawing read on its own at the sheet's sharpness, item lists and item numbers linked, then joined into one reading | done |
| 3b | Every value of a reading keeps where it was read: sheet, view, callout as written | after 3a |
| 3c | Feature control frames kept whole: characteristic, zone, datums, and the feature they are on, into the tolerance editor | after 3b |
| 4a | Cost from the reading shows its assumptions: each unread or unstated value that the cost depends on, and what was assumed for it | after 3a |
| 4b | A cost range from those assumptions, and a benchmark of drawing-based cost against model-based cost on parts that have both | after 4a |
| 5 | Reconstruction: automatic build only for a single sheet of drawn lines; retry of the AI step; no new geometry | small, any time |

## 5. Acceptance criteria

Each is a number that a test or a benchmark run produces. A change ships when its line holds.

**P0 (holds today, kept as gates in CI)**
- Inch corpus: 0 solids `verified` at the wrong size.
- A solid whose unit is not confirmed, or whose drawing has an unread sheet, is never adopted without approval.

**P1 Provenance**
- 100 % of parts with a 3D file have a geometry state; 0 parts in a state that their records do not support.
- Every cost record and exported quote of a part made from a reconstructed solid names the state, the verifier version
  and, when approved, the approver and date.
- A test fails when any code path other than adoption writes a part's 3D file from a drawing.
- No path produces `estimated` geometry: a test asserts the builder's and the adopter's only outputs.

**P2 Native analysis**
- Reference part: analysis from 175 s to under 100 s, with CAM programs identical to today's or a recorded planner
  version step.
- Planning peak memory under the limit set for the production engine; a part over the limit ends with a reason and the
  engine keeps answering.
- 0 analyses lost when the engine or the backend restarts mid-run.

**P3 Drawing intelligence**, measured on drawings that also have a model (the private benchmark folder, and the
ten-sheet housing):
- Threads: where a drawing has an item list or hole table, the reading's count for each thread equals the list's
  quantity on 100 % of rows, or the row is flagged with both numbers. On the housing: 2 of 125 threaded holes today,
  125 of 125 in the trial.
- Holes: at least 90 % of the hole callouts of a hand-counted table of each benchmark drawing are in the reading with
  the right size and count. The model's own hole count is reported beside it as an upper bound, not used as the truth.
- Units right on 100 % of drawings; a drawing that does not state its unit says so.
- Every value in a reading has a source sheet, and a callout as written, for at least 99 % of values.
- Feature control frames: characteristic, zone and datums right on at least 95 % of a hand-checked set.
- The same file read twice gives the same hole table on at least 95 % of drawings; where it does not, the differing
  rows are flagged unsure.

**P4 Drawing-based cost**
- 100 % of costs made without a solid are labelled as from the drawing and list their assumptions.
- On parts with both a drawing and a model: the share whose drawing-based cost is within 25 % of the model-based cost
  is measured first and then raised release by release. The first run sets the baseline; the 25 % band and the target
  share are confirmed against it, not assumed.

**P5 Reconstruction**
- 0 false `verified` on every corpus, always.
- No AI interpretation call is spent on a drawing whose solid could not be adopted automatically, unless a person asked
  for the build.

## 6. Trade-offs

| Choice | What is gained | What is given up |
|---|---|---|
| Housings and other many-faced parts stay drawing only | no unbounded reconstruction work; effort goes to the reading that sets their cost | no 3D view, no model-based CAM time for those parts until the customer supplies a model; their machining time stays an estimate from the reading |
| Reading sheets one by one from sharp tiles | small text is read at the scan's own sharpness; item lists are linked | more AI input per drawing (about 35,000 tokens a sheet in the trial, about 1.7 US dollars for ten sheets) and one more call to join; a ten-sheet drawing takes about five minutes instead of one |
| The vision reader first, OCR only if needed | no new dependency, no second pipeline to keep | the reader is not deterministic: the same drawing can read slightly differently twice, which the acceptance figures measure |
| Build a solid automatically only for one sheet of drawn lines | no wait and no AI call where nothing can be adopted | a multi-sheet vector drawing needs one click to try a build |
| Postponing the durable build job | less machinery around an optional feature | a build still running when the backend restarts is lost and shown as failed, as today |
| Postponing the join of the three drawing records | no risky migration now | two readers of the same drawing keep different shapes for a while longer |
| One geometry state on the part instead of a ledger per feature | small, and enough to label every cost | the per-feature ledger of the earlier design waits until reconstruction grows again |

## 7. Migration analysis

- **No table, column, route or page is removed.** Solids already adopted stay adopted; priority 1a back-fills their
  state from their build records, and a part whose 3D file has no build record is `native`.
- **Builds in progress** are not affected: the builder, verifier and gates are unchanged.
- **Postponed work that exists as code:** the durable build job was started on branch `feat/drawing-model-durable-job`
  (a queue migration and a store, not finished, not pushed). It is left there, not merged and not deleted, until this
  decision is revisited.
- **The earlier roadmap** (steps 2 to 8 of `drawing-intelligence-architecture.md`) maps as follows: step 2 postponed
  except the retry; step 3 postponed; step 4 becomes priority 1; step 5 postponed; step 6 becomes priority 3c; step 7
  becomes priority 3a without the OCR dependency; step 8 stopped.

## 8. What would reopen this decision

- Customers who can supply no models for a class of simple parts that the builder nearly covers, in numbers that make a
  specific geometry class worth adding. One class, with its own benchmark, not "housings".
- The reading failing its acceptance figures even from sharp tiles, which would justify a second, deterministic reader.
