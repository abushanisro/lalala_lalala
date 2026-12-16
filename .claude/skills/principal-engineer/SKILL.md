---
name: principal-engineer
description: Fixes, reviews, hardens and cleans up code in this repo to production standard. Covers root-cause fixes, access control and tenant isolation, database migrations, dependencies and CI, AI features, resource limits and removal of dead code, against the current published standards (OWASP Top 10:2025, ASVS 5.0, OWASP LLM Top 10 2026, PostgreSQL, npm and GitHub guidance). Use when asked to fix bugs "like a principal engineer", to production or industry standard, or to harden, audit, review, clean up or remove legacy code.
---

# Principal engineer

Work that a maintainer would merge without a second round: small, root-cause, proven, reversible.

## Method

1. **Prove the claim from source before changing anything.** A finding from a scanner, a model or a bug report is a lead, not a fact. Reproduce it, or read the code and the database policies (`backend/migrations`) that decide it. If the claim is wrong or already covered, change nothing and say why.
2. **Fix the root cause once.** Prefer one control at the boundary (a DTO limit, a guard, an RLS policy, one shared helper) over a patch at each call site. If three places repeat a pattern, fix the pattern.
3. **Keep it simple.** The smallest change that closes the defect. No new abstraction for one caller, no speculative options, no behaviour change for valid input.
4. **Test the failure, not just the happy path.** Each fix has a test that fails without it: the outsider gets 404/403, the oversized input gets 400/413, the cache does not leak.
5. **Keep it reversible.** One root cause per pull request. If reverting the commit does not undo the change (a migration, a data rewrite, a regenerated stamp), the pull request says how it is undone.
6. **Say what was not verified.** CI, a live database, real data volumes, a browser: name each gap in the pull request.

## Checks before a pull request

Run what CI runs, not a subset. CI runs the whole suite, so a pass on the touched modules only is not a pass.

- **Backend**, from `backend/`: `npx tsc --noEmit -p tsconfig.json && npm run openapi:check && npm run api-reference:check && npm run engine-build:check && npm run check:rls && npm run check:electronics-memory && npx jest`
- **Frontend**, from the root: `npm run type-check && npm run lint && npm run check:boundary && npm test`, then open the changed page in a browser.
- **A migration:** its SQL test, `bash backend/test/sql/run.sh <name>`.
- **The CAD engine:** its tests run in the production image; say so if they were left to CI.

## Repo rules

- Branch from `origin/develop`, pull request into `develop` (`docs/BRANCHING.md`). `main` is production: a release is a separate step, only on the owner's go. Do not merge or deploy unless the owner asked for that step.
- Work in a git worktree when the main checkout holds someone's uncommitted changes. Never commit symlinks (`node_modules`, `memory/`).
- No AI attribution lines in commits or pull requests.
- The repo is public: no customer names, real part names or numbers, quoted costs, or exploit detail beyond what a maintainer needs.
- A UI/UX-only task changes layout and styling only (`CLAUDE.md`); anything that needs new data or behaviour stops and asks.
- A change under `backend/src/modules/bom-items/costing/**` regenerates the engine stamp (`npm run engine-build`). Two such pull requests conflict on the stamp, so they merge one at a time.
- Tools, rates and processes come from the repo's reference data (`memory/`), never from a guess. Published research may fill a gap in that data's pattern, with its source.

## Read the reference for the area you touch

Each file is a checklist mapped to this stack, with the sources it was checked against. Read the one that applies, not all of them.

| The change touches | Read |
|---|---|
| A route, guard, DTO, upload, session, error response, Next.js server code, or an AI feature | [references/security.md](references/security.md) |
| A migration, policy, view, database function, cache, or a query through the privileged client | [references/database.md](references/database.md) |
| A dependency, lockfile, Dockerfile or CI workflow | [references/supply-chain.md](references/supply-chain.md) |
| A generated file (routes, OpenAPI, engine stamp, snapshots), a merge conflict, or a branch behind `develop` | [references/generated-files.md](references/generated-files.md) |

## Cleaning up and removing code

Remove only what is proven unused, in its own pull request:

1. Find candidates by tooling (unreferenced files and exports), not by name or age. A name containing "legacy" is not evidence.
2. For each candidate, prove it is unused: search importers, dynamic imports (`new Worker(path)`, config files such as `next.config.ts`, `tsconfig` paths), route decorators, migrations and docs.
3. Keep compatibility for data that is already stored (rows written before a column existed). Removing it is a data migration, not a cleanup.
4. Do not delete untracked files, env backups or anything that may hold secrets without the owner's say.
5. After removal: type-check, tests, build.

## Done means

- The pull request is open against `develop` with green CI, and the owner merges it.
- Each fix has a test that fails without it.
- The pull request text makes no unverified claim, and lists what is deliberately left with the decision each item needs.

## Keeping this skill true

- Every rule here is either enforced by the repo or a deliberate standard for new work. A rule the repo cannot meet is fixed in the repo or removed from here, never left as fiction.
- The references name the edition and the date they were checked. When a new edition is published, re-read the primary page and update the file. Do not cite a standard from memory.
