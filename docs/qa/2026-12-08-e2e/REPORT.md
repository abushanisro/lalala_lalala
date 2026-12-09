# Emithran platform: end-to-end QA report (release candidate develop → main)

**Date:** 2026-12-08/09
**Under test:** `develop` @ `2d7f0720`. That is 311 commits ahead of production `main` @ `9ee39e0c` (v1.5.1), with 25 new migrations (1194–1219).
**Environment:** local only (APP_ENV=local).

- develop backend on :4100 and develop frontend on :3100, from a separate worktree, so the developer's own servers on :3000/:4000 were left alone.
- Production `main` backend on :4200, for the rollback rehearsal.
- Postgres :54322, PostgREST :3001, SeaweedFS :8333 and CAD engine :5055, all in Docker.
- Signed in two ways: the developer's Auth0 session (organisation with 7 projects), and the local dev-auth bypass account (1 project).

No production host, data or secret was used.

**Verdict: NO-GO for production today.** The release-blocking defect found here (the frontend did not build) is fixed and merged. Three blockers remain:

1. The costing-engine suites (41) cannot run here without the reference data (ENV-02). Resolved in CI: develop's Backend job checks the data out and passes all 622 suites.
2. The fixture-based Playwright UI suite (16 specs) is blocked by test data and sign-in (ENV-03).
3. Three PRs merged after this pass (#1215, #1218, #1220) are untested.

PR #1223 (BOM currency) is open.

---

## 0. Method

| Layer | How | Evidence (scratch logs, summarised here) |
|---|---|---|
| Static gates | `npm run type-check`, `npm run lint`, `check:boundary`, backend `tsc --noEmit`, backend `nest build`, `next build` from a clean `npm ci` | §3 |
| Unit | frontend `vitest`, backend `jest --maxWorkers=4` | §3 |
| UI | the browser pane, 36 routes (every `page.tsx`, ids taken from the DB), probed for load time, failed calls and error text; console and server logs read on every failure | §2.1 |
| Workflows | create → validate → rename → BOM → item → delete, through the signed-in BFF, each step checked in Postgres | §2.2 |
| API | `automation/api_smoke.py`: every parameterless GET in `openapi.json` (96) | §2.3 |
| Regression of last pass | `automation/bug_checks.py` (BUG-01…06, ENV-01) | §4 |
| Security | token, CORS, headers, SSRF (anonymous and signed in), injection, body size; Playwright `api-security.spec.ts` | §7 |
| Performance | page timings, `automation/latency.py` (15 runs), hot/cold part-costing calls, compression | §6 |
| Rollback | production `main` backend run against the fully migrated schema; static review of the 25 migrations and `infra/oracle/micro-release.sh` | §5 |
| Automation | Playwright suite (32 tests) with the dev-auth bypass | §8 |

Test data: one project "QA-E2E 2026-12-08" with a BOM and an item was created and deleted again. The cascade was verified in the DB (0 rows left).

---

## 1. Smoke test report

| # | Critical path | Status | Notes |
|---|---|---|---|
| S1 | `/api/health`, `/api/health/ready` (DB, file store, CAD engine) | Pass | all up |
| S2 | Sign-in page renders; Auth0 session works | Pass | the session later expired overnight, as designed |
| S3 | Dashboard: live counts and should-cost analytics | Pass | 7 projects, 38 items, 10 costed |
| S4 | Projects → project → BOM → part costing page with 3D viewer | Pass | canvas renders; cost summary 200 |
| S5 | Supplier Evaluation portfolio (was BUG-01) | Pass | 7 programmes listed |
| S6 | Project Reports (was BUG-02) | Pass | |
| S7 | VAVE, Settings, New, BOM list, vendor/calculator detail | **Fail → fixed** | 500 on every page that bundles exceljs (BUG-11) |
| S8 | MHR (machine-rate) detail | **Fail → fixed** | page crash for records with no landed cost (BUG-12) |
| S9 | Frontend production build (`next build`) | **Fail → fixed** | BUG-11 |
| S10 | Backend build | Pass | |

**Result:** 7 pass, 3 failed and were fixed during the pass (#1216, #1217, both merged).

---

## 2. Feature test report

### 2.1 UI route sweep (36 routes, signed in, after the BUG-11 fix)

Every route rendered its heading with **0 failed requests** and no error text. Load times are on the dev server (Turbopack compiles on first visit):

| Route | Load (ms) | Notes |
|---|---|---|
| `/` dashboard | ~1,000 | 13 calls |
| `/projects` | 1,495 | one `intake-chats/<id>` 404 per tab: designed (see the 2026-12-03 BUG-08 notes) |
| `/supplier-evaluation` | 381 | 7 programmes (BUG-01 fixed) |
| `/vendors`, `/vendors/:id` | 343 / 364 | |
| `/raw-materials` | 340 | |
| `/supplier-nominations` | 332 | |
| `/calculators`, `/calculators/:id`, `/calculators/builder/:id` | 244 / 95 / 369 | |
| `/hr-rates` | 668 | |
| `/process` | 375 | 412 KB of API data |
| `/process-planning` | 1,350 | |
| `/production-planning`, `/production-planning/:lotId` | 273 / 394 | lot page makes 26 calls |
| `/benchmarks` | 502 | |
| `/database-viewer` | 265 | |
| `/vave` | 877 | **500 before the fix** (BUG-11) |
| `/settings` | 234 | 500 before the fix |
| `/new` | 894 | 500 before the fix |
| `/bom` | 373 | 500 before the fix; currency defect BUG-13 |
| `/mhr-database/:id` | — | **"This page couldn't load" before the fix** (BUG-12) |
| `/projects/:id` | 1,133 | |
| `/projects/:id/bom/:bomId` | 776 | 28 calls |
| `/…/items/:itemId/manufacturing-intelligence` | 1,085 | 51 calls; cold cost-summary 2.1 s, hot 110–125 ms |
| `/projects/:id/process-planning` | 546 | |
| `/projects/:id/rfq`, `/rfq/quotes`, `/rfq/communications`, `/rfq/templates` | 385 / 374 / 477 / 366 | |
| `/projects/:id/supplier-evaluation`, `/supplier-nomination` | 513 / 369 | |
| `/projects/:id/reports` | 600 | BUG-02 fixed |
| `/projects/:id/quality-control`, `/quality-control/:inspectionId` | 361 / 571 | |
| `/projects/:id/production-planning` | 416 | |
| `/auth` | — | sign-in page |

### 2.2 Workflow tests (verified in the database)

| # | Case | Expected | Actual | Status |
|---|---|---|---|---|
| W1 | Create project | 201 | 201, 55 ms | Pass |
| W2 | Name of only spaces (BUG-03) | 400 | 400, "Project name must be at least 2 characters" | Pass |
| W3 | Rename to `<b>x</b>` (BUG-07) | 400 naming the field | 400, `errors.name` = the rule | Pass |
| W4 | Valid rename | saved | 200, name changed | Pass |
| W5 | Create BOM | 201 | 201 | Pass |
| W6 | Item quantity −5 | 400 | 400, "Quantity must be 0 or greater" | Pass (see OBS-2) |
| W7 | Item with no Type (BUG-04) | 400 naming the field | 400, `errors.itemType` | Pass |
| W8 | Add a valid item | 201 | 201 | Pass |
| W9 | Item appears in its BOM | listed | listed | Pass |
| W10 | Malformed item id | 400 | 400 | Pass |
| W11 | Unknown project | 404 | 404 | Pass |
| W12 | Cost summary of an uncosted item | 200 | 200, 637 ms | Pass |
| W13 | Delete project | 204 | 204 | Pass |
| W14 | Project, BOM and item gone (API and DB) | 404 / 0 rows | 404 / 0 / 0 / 0 | Pass |
| W15 | BOM page "Excel Template" generates a valid .xlsx (captured in-page, nothing downloaded) | xlsx | 7.5 KB zip with `xl/workbook.xml` and `sheet1.xml` | Pass |
| W16 | MHR record without a landed cost opens | page | crashed → fixed; shows "—" and MHR $1.3/hr | Fixed (BUG-12) |
| W17 | BOM list shows each total in its currency | ₹496.72 | "$496.721" | **Fail → fix in PR #1223** (BUG-13) |

### 2.3 API sweep (96 parameterless GETs, develop)

| Result | Count | Notes |
|---|---|---|
| 200 | 77 | |
| 400 for a missing required query parameter | 14 | correct behaviour |
| 401 | 4 | `feature-process-mappings`, `machine-capabilities`, `routing-rules`, `routing-templates` need a real token, which the bypass doesn't give; expected |
| 403 | 1 | `/api/health/db` is for platform admins; correct |
| 5xx | **0** | the 2026-12-03 pass had 3 |

---

## 3. Regression test report

| Gate | Result | Status |
|---|---|---|
| Frontend `type-check` | 0 errors | Pass |
| `check:boundary` | 0 errors | Pass |
| Backend `tsc --noEmit` and `nest build` | 0 errors | Pass |
| **Frontend `next build`** | `Module not found: @aws-sdk/client-s3`. With the fix: builds | **Fail → fixed (#1216, merged)** |
| Frontend vitest | 302 files / **2,437 tests, all pass**. Run with the `memory/` reference data linked; without it, `catalog-operation-tree` cannot load | Pass |
| Backend jest (612 suites) | 571 pass, **41 fail**. 7,281 tests pass, 166 fail. **Every failing suite fails on ENOENT for git-ignored `memory/` files** (8 distinct files, e.g. `memory/machining/workbook/tblTurningConditions.csv`, `memory/PCBA/consumables.csv`). No other cause. In CI, with the reference data: **622/622 suites, 8,181/8,181 tests pass**, no ENOENT (CI run 48313422485 on develop `1e1b9d8c`) | Pass in CI (ENV-02) |
| `npm run lint` (whole repo) | runs to the end (BUG-05 fixed); 28,912 errors / 1,859 warnings: the known backlog, not a CI gate. One parse error: `backend/test/waterjet-speed.e2e-spec.ts` is in no tsconfig | Fail (pre-existing) |
| Develop CI on the final head `b248d7ca` | 22 success, 1 skipped | Pass |

**Ticket bug-fix verification.** There are 62 `fix` commits between `main` and `develop`. Each commit's TypeScript test files were mapped to this run's results:

| Outcome | Count |
|---|---|
| Their tests ran and passed | 36 |
| Their tests pass in CI with the reference data (ENV-02, CI run 48313422485 on develop `1e1b9d8c`; all 13 spec files they touch PASS): `df4f709b` cost panel, `6d57f7a2` inch threads, `31d6e0d4` applied routes, `bd7fb40b` customer machines, `261304af` fine bores | 5 |
| No TypeScript test | 21 |

The 21 without a TypeScript test are:
- **Dependency, CI and Trivy changes:** 8. These are verified by the security scans and builds above.
- **CAD and CAM engine changes:** covered by the CI "CAD engine tests" job, which passed on the PRs.
- **The rest:** `df270034` (finish charged once), `c6c290b6`, `f8276f7e`, `4ed97af1` (migration 1215), `2e1e1da1`, `2679e074`, `593c2e2a` (lint), `bdf9f8d4`, `2fccf647` (BOM Type, verified as W7). These are not verifiable here beyond W7.

The 81 `feat` commits were not verified one by one. Their pages and APIs are covered by the sweeps above.

---

## 4. Retest of the 2026-12-03 bugs

`automation/bug_checks.py --base http://localhost:4100`: **7/7 pass**.

| Bug | Retest |
|---|---|
| BUG-01 supplier-evaluation list 500 | Pass (API and page: 7 programmes) |
| BUG-02 project reports 400 | Pass (all three reports 200) |
| BUG-03 whitespace project name | Pass (W2) |
| BUG-04 BOM item without Type | Pass (W7; form-side check is in `2fccf647`) |
| BUG-05 lint crashes | Pass (runs to the end) |
| BUG-06 DB internals in 5xx | Pass (no leak seen) |
| BUG-07 field error not shown | Pass (W3 returns `errors.name`; the form maps it) |
| BUG-08 intake-chat 404 | One 404 per tab, by design |
| BUG-09 "1/1 Costed" | not re-tested |
| BUG-10 machine-rate picker 2.4 MB | Closed: the browser gets ~15% of it, compressed (§6, #1246) |
| ENV-01 migrations | Pass (1219 applied; quote rates 200) |
| ENV-05 CSP blocks local poster images | Fixed in #1213 |

---

## 5. Rollback validation

**Procedure (static).** `infra/oracle/micro-release.sh`:
- tags the running images `good-<old sha>`;
- traps any error from the migration step on;
- restores those images (`rollback()`) and waits for readiness.

It needs production hosts, so it was **not executed**.

**Rehearsal on the new schema (executed).** Production `main` (`9ee39e0c`) was started against the fully migrated local DB (1219), which is what a rollback leaves behind:

| Check | Result |
|---|---|
| `/api/health/ready` | ok (DB, file store, CAD engine) |
| API sweep, 93 GETs | 74 × 200, 13 × 400 and 4 × 401 (expected), 1 × 403. Its only 500 is `supplier-evaluation-groups`, which is BUG-01 and is already broken in `main`, not caused by the schema |
| Part costing (`cost-summary`) | 200 on both versions; total $14.43 on `main` vs $15.17 on `develop` for the same part. Expected: this release changes machining costing. A rollback returns users to the old figures |

**Migrations 1194–1219**, by static review:

| Kind | Migrations | Rollback risk |
|---|---|---|
| Additive (new columns or tables) | 1196, 1197, 1202, 1203, 1217 | none |
| Column widening (`numeric` precision) | 1215 | none for old code |
| Constraint swaps alongside new columns | 1196, 1197 | none seen (old code ran) |
| Reference-data rewrites (UPDATE/DELETE/INSERT of machining rates, calculator fields, tolerances, machines) | 1194, 1195, 1198–1201, 1204–1214, 1216, 1218, 1219 | **Medium**: after a rollback, old code computes with the new reference data |

**Status: partially validated.** The schema is backward-compatible with production code, which was rehearsed. The image swap was not run. Recommended: one release-and-rollback rehearsal on stage, then cost one machined part.

---

## 6. Performance report

| Measure | Result | Assessment |
|---|---|---|
| Route loads (dev server, signed in) | 95–1,495 ms, mostly 250–600 ms; no API call over 1.5 s except first-visit costing | Good for dev mode |
| Part `cost-summary` | cold 2.1 s (first call during page load), hot p50 ~120 ms | OK |
| Part `route-comparison` | hot ~205 ms | OK |
| `/machine-rates/picker` | **2.41 MB**, p50 417 ms, p95 726 ms; no pagination, no gzip at the origin (the browser gets it gzipped by Next.js: 1.21 MB → 184 KB locally) | Closed (BUG-10, #1246) |
| `/calculators` | 96 KB, p50 195 ms | OK |
| `/machine-rates` | 133 KB, p50 155 ms | OK |
| `/bom-items` (unfiltered) | 424 KB, p50 16 ms | OK |
| `/raw-materials/stock-prices` | 438 KB, p50 10 ms | OK |
| `/projects` | 12 KB, p50 15 ms | OK |
| Body-size limit | 30 MB JSON → 413 | Pass |
| Load ramp | not run: it needs a stage environment and a raised rate limit | Not run |

---

## 7. Security checks

| Check | Result |
|---|---|
| Invalid bearer token, `alg:none` JWT | 401 / 401: Pass |
| CORS from a foreign origin | no `Access-Control-Allow-Origin`: Pass |
| API headers (CSP, HSTS with preload, XFO DENY, nosniff, Referrer-Policy) | present: Pass |
| Anonymous paid-AI and file routes (Playwright, 6 cases) | refused: Pass |
| File proxy, anonymous: metadata IP, loopback, `[::1]`, `file://`, foreign host | 401 ×5: Pass |
| File proxy, signed in: the same targets plus `localhost:5055` | 400 ×6: Pass |
| File proxy, signed in: `http://0x7f000001/`, `http://127.1/` | 500 (see OBS-1). The proxy did connect to 127.0.0.1:80, but both forms normalise to exactly the configured trusted host (`TRUSTED_STORAGE_HOSTS=127.0.0.1`), so **no SSRF bypass**. Production requires https on the bucket host |
| `extract-dimensions` with a metadata URL | 400: Pass |
| Injection-shaped path and query | 400 / 400: Pass |
| Dependency scans: Trivy lock files; GitHub dependency review on #1216 | 0 HIGH/CRITICAL after #1216 |

---

## 8. Automation test report

| Suite | Pass | Fail | Blocked / skipped | Notes |
|---|---|---|---|---|
| vitest (frontend) | 2,437 | 0 | 0 | |
| jest (backend) | 7,281 tests / 571 suites | 0 real | 166 tests / 41 suites (ENV-02; all pass in CI) | 326 s with 4 workers; the CAD engine stayed up (ENV-04 avoided) |
| Playwright `api-security.spec.ts` | 6 | 0 | 6 skipped (need a real sign-in) | |
| Playwright `bom-list-totals.spec.ts` | 1 (after the #1223 spec fix) | 1 before: stale column index | | |
| Playwright fixture specs: cad-evidence ×4, cad-upload, dimension-annotations ×5, feature-tree, material-picker, press-brake, sheet-metal-830 ×2, surface-phase9 | 0 | 0 real | **16 blocked** | see the note below |
| Playwright copilot-chat | 0 | 0 | 3 skipped (need the AI key and sign-in) | |
| `automation/api_smoke.py` | 77 OK + 19 expected | 0 | | |
| `automation/bug_checks.py` | 7 | 0 | | |
| `automation/route_probe.js` | 36 | 0 (after the fixes) | | |

Why the 16 fixture specs are blocked:
- They open fixed part and BOM ids from the stage dataset: `287bd252…`, `71cd6a44…`, `896c87dc…`, `b035cccf…`, `b42dd401…`. These don't exist locally.
- One part that does exist (`1b3e72f5…`) belongs to the developer's organisation, but Playwright runs as the bypass account, which can't see it.
- So all 16 time out waiting for the page. Not product defects.

New or updated automation in this pass:
- `automation/api_smoke.py` and `automation/latency.py` take a base URL.
- `route_probe.js` matches any API port.
- Tests added in the fix PRs: `test/app/mhr-detail-null-cost.test.ts` and `test/lib/bom/bom-list-totals.test.ts`.

How to rerun:

```
python3 -I docs/qa/2026-12-08-e2e/automation/api_smoke.py /tmp/api_smoke.json http://localhost:4000 openapi/openapi.json
python3 -I docs/qa/2026-12-08-e2e/automation/bug_checks.py --base http://localhost:4000
python3 -I docs/qa/2026-12-08-e2e/automation/latency.py http://localhost:4000
NEXT_PUBLIC_DEV_AUTH_BYPASS=true E2E_BASE_URL=http://localhost:3000 npx playwright test
```

---

## 9. Bugs found in this pass

| ID | Severity | Area | Summary | Root cause | Fix | Status |
|---|---|---|---|---|---|---|
| **BUG-11** | **Critical (release-blocking)** | Build / frontend | `next build` fails; in dev, `/vave`, the BOM page and the pages after them answer 500 | #1214 overrode unzipper to 0.12 for the frontend too. 0.12 `require()`s `@aws-sdk/client-s3`, which the frontend lacks. #1213 had removed that override; the two merged 14 s apart and the merge kept #1214's line | `turbopack.resolveAlias` maps `@aws-sdk/client-s3` to an empty module (used only by `Open.s3_v3`, which exceljs never calls), so the frontend keeps the patched unzipper 0.12.5 and the stale CVE exception is removed. Verified: `next build`, Trivy 0, Excel template generation in the browser | **Fixed, PR #1216, merged** |
| **BUG-12** | Medium (in production too) | MHR database | `/mhr-database/:id` crashes ("This page couldn't load") for a record with no landed machine cost: 1,096 of 8,450 local records | `fmtLocal` calls `toLocaleString` on null | null-safe formatter shows "—"; render test added | **Fixed, PR #1217, merged** |
| **BUG-13** | Medium (in production too) | BOM list | Totals print a dollar sign on rupee amounts with three decimals ("$496.721" for ₹496.72). The Total Value card adds rupees to dollars | `/bom` page ignores `totalCostCurrency` | `moneyOf(total, bomTotalCurrency(bom))`; one sum per currency; unit tests; e2e spec fixed | **Fix in PR #1223 (open)** |
| OBS-1 | Low | File proxy | An unreachable trusted store gives 500 rather than 502. The local `TRUSTED_STORAGE_HOSTS=127.0.0.1` has no port, so the proxy tries port 80, not the store's 8333 | config, and error mapping in `app/api/file-proxy/route.ts` | map fetch failures to 502; set `127.0.0.1:8333` in `.env.example` | **Fixed**: [#1233](https://github.com/abushanisro/lalala_lalala/pull/1233) (merged). Unreachable gives 502, a timeout 504, and the local store is trusted on 8333 |
| OBS-2 | Low | BOM items | The API accepts quantity 0 ("must be 0 or greater"); the form says "greater than 0" | validator and form disagree | align on one rule | **Fixed**: [#1240](https://github.com/abushanisro/lalala_lalala/pull/1240) (merged). The API now refuses 0 with the form's message |
| OBS-3 | Low | Test automation | 16 Playwright specs depend on stage-only ids and an organisation the bypass account can't see | fixtures | seed a fixture project in the local baseline, or look the part up by name | **Fixed**: [#1245](https://github.com/abushanisro/lalala_lalala/pull/1245) (merged). The specs open their stage part when visible, else find it by drawing number or name, else skip naming the part. Locally: 2 pass, 14 skip in 10 s (was 16 × 4-min timeouts) |
| BUG-10 | Low | Performance | `/machine-rates/picker` 2.4 MB, unpaginated, uncompressed at the origin | measured at the API; browsers read it through the BFF, which Next.js compresses | kept whole on purpose (the dialog's pickers filter it in the browser) | **Closed**: [#1246](https://github.com/abushanisro/lalala_lalala/pull/1246) pins `compress` with a test. Production build, local USA list: 1.21 MB raw → 184 KB gzip, 143 KB brotli |

### Environment blockers

| ID | Issue | Effect | What unblocks it |
|---|---|---|---|
| ENV-02 | `memory/` reference data on this machine is from 12 Nov; 8 files are missing | 41 backend suites (machining, PCBA, tooling costing) can't run; 5 ticket fixes unverified | **Resolved in CI**: 622/622 suites and 8,181 tests pass with the data (CI run 48313422485 on develop `1e1b9d8c`). This machine still needs access to `abushanisro/emithran-reference-data` to run them locally |
| ENV-03 | No signed-in Playwright session for the account that owns the fixture data | 16 UI specs + 6 signed-in security cases blocked | `npx playwright test --project=setup` with the test account on stage data |
| ENV-06 | Three PRs merged after this pass: #1215 (Vercel), #1218 (India raw-material prices data), #1220 (raw-materials page in rupees) | not tested | rerun the sweeps on the final release head |

---

## 10. Pre-production QA sign-off

| Gate | Status |
|---|---|
| Smoke: all critical paths | ✓ after #1216 / #1217 (both merged) |
| Feature: workflows verified in the DB | ◐ 16/17 pass; BUG-13 fix awaiting merge (#1223) |
| Regression: unit suites | ✓ frontend green; backend 622/622 suites green in CI (ENV-02) |
| Builds | ✓ develop `b248d7ca` CI green (after #1216) |
| Ticket fixes | ◐ 36 verified, 5 blocked, 21 without a TypeScript test |
| Performance | ✓ within targets on dev; load ramp not run |
| Security | ✓ no critical or high findings; OBS-1 low |
| Automation | ◐ Playwright fixture suite blocked (ENV-03) |
| Rollback | ◐ schema compatible with production code (rehearsed); image swap not run; reference-data rollback risk Medium |
| Final release head tested | ✗ #1215, #1218, #1220 landed after this pass |

### Unresolved issues

- **Medium:** BUG-13 (#1223 open).
- **Low:** none open (OBS-1 fixed in #1233; OBS-2 fixed in #1240; OBS-3 fixed in #1245; BUG-10 closed by #1246).
- **Blockers:** ENV-03, ENV-06 (ENV-02 resolved in CI).

### Recommendation: **NO-GO** for production now

No open defect is critical. The three that blocked users (BUG-11, BUG-12 and, once merged, BUG-13) are fixed. GO once:

1. #1223 is merged.
2. ~~`memory/` is synced (ENV-02) and the backend suite is green~~ Done: the backend suite is green in CI with the reference data (CI run 48313422485 on develop `1e1b9d8c`), which verifies the machining and PCBA costing that this release changes most.
3. The Playwright UI suite runs signed in on stage data (ENV-03).
4. The sweeps in §2 are rerun on the final release head (ENV-06).
5. Release and rollback are rehearsed once on stage (§5).

Then follow the release steps in `docs/BRANCHING.md`:
- open a `Release vX.Y.Z` PR from `develop` into `main`, merged with a merge commit;
- run `infra/oracle/micro-release.sh` from a machine with production access;
- tag the release;
- sync `develop` the same day.

### Fixes made in this pass

| PR | Fix | State |
|---|---|---|
| [#1216](https://github.com/abushanisro/lalala_lalala/pull/1216) | BUG-11, frontend build (next.config.ts, lib/shims, .trivyignore.yaml) | merged |
| [#1217](https://github.com/abushanisro/lalala_lalala/pull/1217) | BUG-12, MHR page (page.tsx + render test) | merged |
| [#1223](https://github.com/abushanisro/lalala_lalala/pull/1223) | BUG-13, BOM list currency (page.tsx, lib/bom/item-cost.ts, unit test, e2e spec) | open, CI running |
