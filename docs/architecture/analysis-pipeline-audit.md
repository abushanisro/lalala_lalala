# Analysis pipeline audit (2026-12-14)

What happens between "a CAD file is uploaded" and "the part has a cost", what was measured on it, what was wrong, what was
changed, and what is decided for later. Every figure here was measured on the development stack on the day; the method is
given so each can be measured again.

## 1. The execution path

```
Browser (New page / part page)
  │  POST /cad-uploads                       held upload, read by CadUploadRunner (database-backed queue, retried)
  │    engine POST /analyze/assembly         the file's products and bodies
  │    engine POST /convert/step-to-stl      the preview mesh (ModelPreviewRunner, database-backed queue)
  │  PUT  /bom-items/:id/scenario            NEW: what was decided is kept with the part
  │  POST /bom-items/:id/analysis-runs?wait=false      AnalysisRunService (single flight per part, in memory)
  │    1 model     engine POST /analyze/geometry       STEP read, features, part family
  │    2 drawing   engine POST /drawing/analyze        only when the part has a PDF
  │    3 casting   casting worker (own queue)          only for cast families
  │    4 cam       engine CAM planning                 only for machined parts: programs, then their times
  │    5 cost      ScenarioApplicationService.reapply  only when the part already has a saved cost
  │  GET  /bom-items/:id/analysis-status     polled by the page: running, step, percent, failure
  │  POST /bom-items/:id/scenario-applications         the cost: route, cost records, quote (one apply at a time, by revision)
  ▼
PostgreSQL (through PostgREST, row-level security per organization)   ·   object storage for models, meshes, programs
```

The engine is one FastAPI process. Heavy handlers run in its threadpool behind an admission gate
(`shared/analysis_gate.py`: `MAX_CONCURRENT_ANALYSES`, a 429 when full, and a watchdog that ends the process when one
request passes `ANALYSIS_HARD_LIMIT_SECONDS`). The backend reaches it through one client
(`common/resilience/engine-http.ts`): circuit breaker, retry on 429, and now the watch of section 4.

## 2. What was measured

One part: a single-body STEP of 8.4 MB, 2,413 faces, a plate of 375 mm with several hundred bosses and holes, as Stock
Machining. Healthy engine, nothing else running, development machine (10 cores, 7.7 GB Docker VM).

| Stage | Time | Share | Peak engine memory | Where |
|---|---|---|---|---|
| Upload read (assembly analysis) | 5.2 s | 3 % | | `CadUploadRunner` |
| Preview mesh | 4.9 s | 3 % | | `ModelPreviewRunner` |
| Model analysis (STEP read 0.5 s, transfer 2.5 s, features 2.0 s) | 5.1 s | 3 % | | `/analyze/geometry` |
| CAM planning, 3-axis mill, 6 programs | 126 to 142 s | 81 % | 1.29 GB | `cam/generate.py` |
| Cost (apply) | about 13 s | 7 % | | `ScenarioApplicationService` |
| **Whole run, analysis to saved cost** | **175 s** | | **1.8 GB** | |

Inside the CAM planning (cProfile, the main thread only; shares hold under load, the absolute times do not):

| Function | Share of the planning |
|---|---|
| shapely `buffer`, 37,034 single calls, nearly all from `rough_side` | 66 % |
| shapely `union_all`, 1,013 calls | 7 % |
| Open CASCADE solid classifier, 1,535 calls (`find_holes`) | 6 % |
| shapely `difference`, 973 calls | 5 % |
| everything else (toolpath ordering, G-code, numpy) | 16 % |

The longest the engine's event loop was held silent during the planning was 2.2 s (a heartbeat thread beside the planner):
`/health` answers within seconds while the engine works.

**Measured again on 2026-12-15, on today's planner and a housing of 1,900 faces (169 s of planning, 26 programs).** The
table above no longer describes the planner: polygon offsets are 2 % of the time (27,000 calls, 4.5 s), not 66 %. Where
the time goes now:

| Inside the planning | Share |
|---|---|
| The solid classifier asked whether a point is in the material (4,021 questions, 17 ms each; nearly all from hole finding) | 35 % |
| The height maps a holder is checked on (splatting triangles, sorting, look-ups) | 24 % |
| Polygon unions (6,170 calls) | 12 % |
| A cross product per sample point of a face, and per point of a pass being thinned (637,000 calls of a library function on three numbers) | 12 % |
| Polygon offsets | 2 % |

Done in planner version cam-gen-21, with the planner's whole answer byte for byte the same on four models: a point is
asked of the solid once (a quarter of the questions repeated), and the two cross products are plain arithmetic. The
housing: 169 s to 139 s. Tried and taken back: splatting the height map's triangles in larger batches (no gain; the work
is per triangle, not per call).

Still open, in order of size: the classifier's remaining 2,900 questions (50 s; hole finding samples a drill's way out
of the part point by point where the line meets the surface: one intersection of the line could answer for the samples,
if it can be shown to give the same answers), the unions (23 s), the height maps (27 s).

Method: `python -m cProfile` around `cam.generate.generate` on the model in a container of the engine image capped at
3 GB; stage times from the backend's and the engine's own log lines of one run.

## 3. Why one analysis took twelve minutes

It did not compute for twelve minutes. The engine's server process had been killed 1 minute 52 seconds before the analysis
began, and nothing brought it back.

| Time (UTC) | What happened |
|---|---|
| 02:01:12 | The Docker VM ran out of memory (a 6 GB test container beside the engine) and the kernel killed the engine's server process. |
| 02:01:12 on | `uvicorn --reload` starts the server again only when a file changes. Its reloader stayed up with the port open: connections were accepted and never answered. |
| 02:03:04 | The analysis run started. Its request to the engine waited the whole 600 s timeout. |
| 02:13:03, 02:23:18, 02:33:48 | Three timeouts, each followed by the run's own retry (15 s, 30 s, 60 s). |
| 02:40:06 | A source file was edited; the reloader started the server; the model was analysed in 5.1 s. |

Root causes, each fixed where it starts:

1. **A dead engine was indistinguishable from a busy one.** The only signal was a ten-minute timeout, used three times in a
   row. Fixed by the watch (section 4, decision 1).
2. **The development engine was not supervised.** Production is: the server is the container's process, so its end ends the
   container and the restart policy starts it again. Fixed by `cad-engine/dev_server.py` (decision 2).
3. **What was chosen in the chat reached the part only with its cost.** The material, the yearly quantity and the factory
   were written by the apply, which refuses a part that is not analysed. With the analysis stuck the part showed no
   material and the default factory, though both had been chosen. Fixed by `PUT /bom-items/:id/scenario` (decision 3).
4. **The same decision made the CAM planning run twice.** A part with no material is planned with steel's cutting data;
   the apply then names the material, the cutting group changes, and the programs are planned again. Fixed by the same
   change: the material is on the part before its first planning.

## 4. Decisions

### Decision 1: a long engine call is watched (accepted, built)

While a call given 60 s or more is waited for, the engine's `/health` is asked every 10 s; after 90 s without any answer
the call ends with `EngineSilentError` (`ENGINE_SILENT_MS`, `ENGINE_WATCH_EVERY_MS`). It is an outage like a timeout: the
breaker counts it and the run's own retry follows.

- Why 90 s: the longest silence measured while the engine worked was 2.2 s; a 50 MB assembly's STEP transfer holds the
  interpreter longer, so the margin is wide.
- A call ended while the engine was in fact still working loses nothing: the engine gives work it has begun to the next
  request for it (`kept_results.once`).
- Not built: an engine that restarted while a call was in flight across machines answers `/health` again while the old
  call hangs on a dead connection. That needs the engine to say which process it is (an instance id on `/health`).

Measured: a call to a port that accepts and never answers ended after 600 s before, and ends after 90 to 100 s now (in the
test, with the silence set to 0.3 s: under 1 s).

### Decision 2: the development engine restarts its server (accepted, built)

`dev_server.py` is uvicorn's own reloader with one more reason to restart: the server process has ended after having
started. A process that ends within 10 s of its start is a file that does not import, and waits for the next edit as
before.

Measured: server process killed with SIGKILL. `uvicorn --reload`: never answers again. `dev_server.py`: answers after 4.8 s.

### Decision 3: what is decided for a part is kept with it at once (accepted, built)

`PUT /bom-items/:id/scenario` writes the fields an apply writes first (factory, material, yearly quantity, batch size,
production life, region and route keys) through the same code, and costs nothing. The New page calls it before each
analysis. The applied scenario's own state (`appliedScenario`: revision, status, what it was costed from) stays the
apply's.

- One writer: `ScenarioApplicationService.writeFields` serves both, so the two cannot drift.
- A factory is never substituted: the page shows the default factory only for a part that holds none.

### Decision 4: the analysis run stays in the backend process for now (accepted)

A run is single flight per part and kept in memory. After a restart a lost run reads as out of date and the next page that
opens the part starts it again; the steps are idempotent (each runs only what the status says is missing), so nothing is
done twice. That is enough for one backend instance.

It stops being enough with a second backend instance (two runs of one part) or when a run must finish with no page open.
The repository already has the pattern to move to: `CadUploadRunner` and `ModelPreviewRunner` are database-backed queues
(a row per job, retried, taken up again after a restart). The run becomes a row of the same kind.
PostgreSQL is the queue: no Redis, Kafka or Kubernetes is needed at this volume (one engine, one analysis at a time).

### Decision 5: the engine's heavy work moves to a worker process (proposed)

Today a request that needs more memory than the engine has ends the whole server (the kernel kills it), every other
request with it, and the run retries into the same end. With the planning in a child process the server stays up, the
child's end is an answer ("this part needs more memory than the engine has", not retried), and a memory and time limit
can be set per job. This is the change that makes a 1 GB engine safe for a part that peaks at 1.8 GB.

## 5. What a run says now

One line per run, when it ends (`AnalysisRunService`, `runAccount`):

```
Analysis run <id> of <part>: ready (cad_features + cam_programs) in 175.2 s: model 12.1 s, cam 142.3 s, cost 20.8 s
Analysis run <id> of <part>: failed (the CAD engine has not answered for 90 s) in 330.0 s: model 285.0 s, waiting 45.0 s (3 tries)
```

## 6. Next, in order

| # | Work | Why | Measure of done |
|---|---|---|---|
| 1 | `rough_side`: one vectorised `shapely.buffer` over a level's pieces in place of 37,034 single calls | 66 % of the planning | CAM time of the measured part, identical programs |
| 2 | Decision 5: planning in a worker process with a memory and time limit | an over-large part must fail as an answer, not take the engine down | the engine answers `/health` through an out-of-memory planning |
| 3 | Engine instance id on `/health`; the watch ends a call whose engine restarted | the one silent-failure case left | a call across a restarted engine ends within 20 s |
| 4 | Decision 4: the run as a database-backed job | a run that finishes with no page open; a second backend instance | a run survives a backend restart |
| 5 | Stage times as metrics (the engine already exports OpenTelemetry), P50/P95 per stage | trends, not single log lines | a dashboard of analysis time by stage |
| 6 | Benchmark set: small, medium, large, assembly, high-topology models, run in CI against a budget | a slow-down is caught before release | a failing check on a 20 % regression |
