# Apply Scenario and the part's analysis

## Root cause (why there were two buttons)

Applying a scenario writes a route and a material cost computed **from the part's analysis** (the CAD feature graph, the part family, and for a sand
casting the casting analysis). Nothing ran that analysis for the user: the backend derived the analysis status correctly and refused a route apply on an
unanalysed part, and the page turned that into "Run Refresh Analysis first" and held Apply back. The workflow was two manual steps, the first of which
was a separate, long, client-orchestrated job (`reanalyze`, then the drawing, then a status read, then the casting request, then five cache
invalidations). One more rule, "the chosen process needs a different CAD extractor than the stored features came from", existed only in the page, so the
page and the backend could disagree about whether the analysis was current.

State was not duplicated in the database: the analysis status is derived from what is stored (feature graph and its version, drawing, casting rows) and
cannot drift. The duplication was in **who decides and who runs it**.

## Architecture now

| Concern | Owner |
|---|---|
| Is the analysis current? (CAD features, drawing, casting; stale by engine version **or by the chosen process**) | backend `deriveAnalysisStatus` (`bom-items/analysis-status.ts`), served by `GET /bom-items/:id/analysis-status` |
| Make it current | backend `POST /bom-items/:id/analysis-runs` (`AnalysisRunService.ensureCurrent`): runs exactly what the status says is missing (CAD, then the drawing if there is a PDF, then the casting analysis once the family is known), nothing else |
| When to run it | The page, by itself: `useAutoAnalysis` (mounted once, in the top bar's `AnalysisStatusChip`) starts a run whenever the status says the analysis is missing or out of date. Apply Scenario and Apply Route never do: while a run is going they wait (`applyGate`), and the backend refuses them on a part that is not analysed (409 `analysis_not_ready`) |
| Is a run going, did the last one fail? | backend `AnalysisRunService.liveStatus`: the same status plus `running` and `failure` |

`ensureCurrent` is **idempotent** (it does no work when everything is current), **single flight per item** (a double click or two tabs share one run), and
fails the run only when the CAD analysis fails (nothing after it means anything without the features); a drawing that cannot be read or a casting worker
that refuses leaves the geometry analysis standing and the returned status says what is still missing. Both applies check the status with one rule
(`RouteApplicationService.requireAnalysis`), so a client that does not wait is stopped there.

`/reanalyze` remains: a changed pull direction re-analyses the part. The drawing re-read has no route of its own; the run calls `BomItemReanalysisService.analyzeDrawing`.

## Decision 2026-11-13 (replaced on 2026-12-08): an explicit Refresh analysis, Apply never analyses

Running the analysis inside Apply hid a long job (the CAD engine, then the casting worker) behind a button that says it applies a scenario, and Apply
then failed for analysis reasons. The analysis became its own step, started from a **Refresh analysis** button in the top bar. The second half of this
decision stands: Apply never runs an analysis. What #204 removed stays removed: the client-orchestrated sequence, the page-only rules and the stale badges.

## Decision 2026-12-08: the analysis starts by itself

The button was a step the app can take itself: the backend already knows when the analysis is missing or out of date, and already has one call that
runs only what is missing. The press also held one HTTP request open for the whole CAD run, so a large model outlived the request (150 s in the browser)
and the page reported a failure while the server was still working.

- **Start**: `POST /bom-items/:id/analysis-runs?wait=false` (`AnalysisRunService.start`) begins the same `ensureCurrent` run and answers at once with the
  status. Without the parameter the call waits, as the chat's Build and the chat's process change need.
- **When**: the page opens on a part whose analysis is missing or out of date, the Process changes, or a file is saved (both invalidate the status
  query). No queue and no table: nothing is analysed for a page nobody opened.
- **Status**: `GET /bom-items/:id/analysis-status` adds `running` and `failure`. They live in the API process's memory beside the single-flight map.
  A failure is kept with a fingerprint of the part's files, chosen process and engine version, so it stops counting the moment any of them changes;
  that is what keeps a failed part from being started again in a loop. After a restart a lost run reads as out of date and the next page open starts it.
- **Page**: one hook starts a run (`useAutoAnalysis`, once per need) and one chip shows it (`AnalysisStatusChip`: Analysed, Analysing the model…,
  Could not analyse + Retry). The status is polled every 1.5 s only while a run is going. When a run finishes, the part and everything computed from it
  are read again. `test/app/analysis-entry-point.test.ts` keeps the run to that one hook and that one chip.
- **Top bar**: Refresh analysis, Recalculate Cost, Re-run DFM, Download Cost Report and the heatmap were removed with it. Recalculate Cost only read two
  queries again, and costs are already recomputed on every change and after every finished analysis; Re-run DFM forced an analysis that now starts
  whenever it is needed. The heatmap went end to end (the page, `lib/heatmap`, the
  viewers' colour overlay, the vendor hotspot hint, `imHeatmapFeatures`, the CAD engine's `heatmap_features`). The Excel cost report stays on the
  process-planning page.

## Decision 2026-12-08: a model is analysed once per process, and a run says how far it is

**What people saw.** A part analysed as Machining, switched to Forging, then back to Machining was analysed in full each time, minutes per switch,
behind a spinner with no number.

**Root cause, three parts.** (1) A part stores one analysis, the one of its current process, so every process change makes it out of date; that is
correct, since a forging and a machined part have different features. (2) `BomItemReanalysisService.reanalyze` always sent `force_reanalysis=true`,
so the CAD engine computed again even for a model and a process it had already answered. (3) It had to: the engine's cache key could not tell one
version of the engine's code from the next, so reading it could have served an answer of older code.

**Fix, at the root.** The engine keeps each complete answer under what fully decides it: the model's bytes, the way it was asked (process family,
pull direction) and a digest of the engine's own code (`cad-engine/ARCHITECTURE.md`, "A model is analysed once per way of asking"). The backend no
longer forces. Coming back to a process already analysed is a read; the first analysis of each process is still computed, and with exactly the same
result as before. Nothing is stored per process in the database: the part keeps one current analysis, the engine keeps the answers.

**A process changed while the part is being analysed.** The run in progress analysed what the part was. It used to end as "Could not analyse"
(the part was still not analysed and nothing was running), which needed a press on Retry. A run now remembers what it was given: when the part has
changed meanwhile, its end is no failure, the status reads as out of date, and the page starts the run for the process now chosen.

**Progress.** Each run has an id (`AnalysisRunService`), sent to the engine with the model. `GET /bom-items/:id/analysis-status` adds
`progress: { step, percent, elapsedSeconds, remainingSeconds } | null`. The time taken is the API's own; the step, percent and time left of the CAD
analysis are the engine's estimate from the last finished analysis of the same family, so they are `null` (and the page shows only the step and the
time taken) until one has finished. When the engine cannot answer a read, its last answer stands and the time left counts down. The chip shows the
step, a bar with the percent, the time taken and "about N left".

**Limits.** The kept answers live on the engine's disk (`TEMP_DIR`: a volume in the production compose file, so they survive a restart; where it
is not a volume, a new container computes once more). At most `KEPT_ANALYSES` files (300, about 1 MB each for a part of a thousand faces). Run
state and progress are in one process's memory, as before. The percent and the time left come from the last analysis of the same family, so on a
much larger or smaller part they start off wrong and are corrected as steps finish; reporting the real share of work done from inside the long
measurements is the follow-up.

## Decision 2026-12-08: a material chosen in the Material Database asks to apply

Choosing a material in the Material Database only filled the Material Grade box. The part was costed with it after the person
found Apply further down the Cost Guide and confirmed. Until then "Currently costed as" kept the old grade, which read as
"my choice was not taken".

Now the choice is staged as before and the Apply confirmation opens with it straight away: choose, confirm, costed. Cancel
leaves the grade in the box, not applied. Choosing the grade the part is already costed as opens nothing.

- One commit point still: the confirmation is the Apply button's own (`askToApply` in the Cost Guide), so the material goes
  out in the same `scenario-applications` request as the factory, batch size and route that are staged with it.
- The same gate: nothing opens while the part is being analysed, and after a failed analysis the reason is shown.
- A grade typed in the box, or picked from its dropdown, is still only staged. Typing is not a decision yet.

## Apply Scenario as one backend operation (`POST /bom-items/:id/scenario-applications`)

`ScenarioApplicationService` is the single orchestration boundary and the only owner of the applied scenario's state:

1. the part must be analysed (`RouteApplicationService.requireAnalysis`); nothing is written, and the state is untouched, when it is not;
2. `begin_scenario_application` (migration 969), one statement under a row lock: one apply at a time per item, against the revision the caller saw
   (`409 scenario_revision_conflict`, `409 scenario_apply_in_progress`; an apply that began over 15 minutes ago and never finished may be taken over);
3. the scenario fields: annual volume and material grade on the item, every scenario key in one atomic `merge_scenario_overrides`;
4. the material cost record, a snapshot of the engine's own cost summary at this scenario (`MaterialCostSnapshotService`; kept when still right, else every
   active record is retired first and one is written);
5. the route (`RouteApplicationService`: the engine's recommendation, a chosen route, a Workflow Builder route, or the one already applied);
6. the machines picked in the Workflow Builder (a failure is reported, it does not undo the route);
7. the state: `applied` with revision + 1, or `failed` with the reason and the revision unchanged.

**State** is `scenario_overrides.appliedScenario = { revision, status: applying | applied | failed, startedAt, appliedAt | failedAt, error, analysisVersion }`.
No new table: it lives in the column that already holds the scenario, and only this service writes it (a patch that names the key is refused).

**Not one database transaction**: the writes go through the services that own them, over several tables (the route replace is already atomic in the database).
A failure midway keeps the earlier writes and says so (`failed` + the reason); every step is idempotent, so applying again converges. What can no longer happen:
the page showing "applied" over a refused route, two applies interleaving, a retry duplicating a record.

**Material price**: the browser used to price the record itself (a location-name match and a currency guess). It now takes the price from the one derivation the
cost-record service owns (regional column, currency conversion, a disclosed India fallback, currency provenance); only when raw_materials has no price does it
carry the engine's own price per kg. On the Back cover that changed the stored unit cost from 240 to 5.864 USD/kg for the same grade.

## Still to do

The page still runs its own write sequence (`applyScenarioNow`, about 1,000 lines). Switching it to this one call, and deleting that sequence (`autoAddMaterialCost`,
`reapplyExistingOrDefaultRoute`, `commitAnnualVolume`, the locks, the progress steps) is the next change. The old default-line route path (no route applied and
manual routing) is not carried over: `keep` falls back to the engine's recommendation and says so.
