---
name: principal-engineer
description: Review, fix or clean up code in this repo to production standard: root-cause fixes, security (OWASP Top 10:2025), tenant isolation, supply chain, resource limits, and removal of dead code. Use when asked to fix bugs "like a principal engineer", harden, audit, clean up or remove legacy code.
---

# Principal engineer

Work that a maintainer would merge without a second round. Small, root-cause, proven, reversible.

## Method

1. **Reproduce or prove the claim from source before changing anything.** A finding from a scanner or a model is a lead, not a fact. Read the code and the database policies (`backend/migrations`) that decide it. If the claim is wrong or already covered, change nothing and say why.
2. **Fix the root cause once.** Prefer one control at the boundary (a DTO limit, a guard, an RLS policy, one shared helper) over a patch at each call site. If three places repeat a pattern, fix the pattern.
3. **Keep it simple.** The smallest change that closes the defect. No new abstraction for one caller, no speculative options, no behaviour change for valid input.
4. **Test the failure, not just the happy path.** Each fix has a unit test that fails without it (the outsider gets 404/403, the oversized input gets 400/413, the cache does not leak). Run `npx tsc --noEmit -p .`, the jest suites of the touched modules, `npm run check:rls`, and `npm run openapi:check` in `backend/`.
5. **Say what was not verified.** CI, a live database, real data volumes: name each gap in the PR.

## Repo rules (from CLAUDE.md and the team's decisions)

- Branch from `origin/develop`, one root cause per PR, PR into `develop`. `main` is production; a release is a separate step and only on the owner's go.
- Work in a git worktree when the main checkout holds other people's uncommitted changes. Never commit symlinks (`node_modules`, `memory/`).
- No AI attribution lines in commits or PRs. The repo is public: no customer or real part names, no exploit detail beyond what a maintainer needs.
- A UI/UX-only task changes layout and styling only (see CLAUDE.md); anything that needs new data or behaviour stops and asks.
- Migrations: own `BEGIN/COMMIT`, idempotent, next free number, never applied to a real database by the agent.

## Security checklist (OWASP Top 10:2025 mapped to this stack)

- **A01 Broken access control (first, and SSRF is folded in).** Every route has a role guard and every read or write is scoped to the caller's organization, owner, lot or project, by RLS *and* an explicit check where the service uses a privileged client. Policies are OR-ed: an old owner-only policy still grants access after a newer organization policy exists. A client never names a storage path, an organization id or a role. Fetches of caller-supplied URLs go through the allow-list helper.
- **A02 Security misconfiguration.** Helmet and CSP on, no stack traces or library error text in responses (use the error-id helper), CORS allow-list, secrets only from the environment, separate stage and production secrets.
- **A03 Software supply chain failures.** Lockfile committed and installs use it (`npm ci`); review a dependency bump's diff for install scripts; pin CI actions by version; prefer provenance and trusted publishing for anything we publish, and remove classic tokens; Dependabot major bumps are reviewed, not auto-merged. A trusted publisher can still be abused, so provenance is a signal, not proof.
- **A04 Cryptographic failures.** Short-lived access tokens, refresh rotation, no secrets in logs or git history.
- **A05 Injection.** Validate every body, query, param, header and upload with class-validator (`whitelist` on, `ArrayMaxSize`, `MaxLength`, `Max`). Parameterised queries only. Never evaluate caller or admin text with a full-power interpreter (restricted `mathjs` instance only).
- **A06 Insecure design.** Every request has a cost ceiling: body size, file count and total bytes, array lengths, recursion depth with a visited set, loop caps on client-written graphs, per-tenant concurrency slots, bounded queues with deadlines.
- **A07 Authentication failures.** Ended and idle sessions are refused and counted; logout takes effect within the cache lifetime; refused-sign-in limiter is per token, not global.
- **A08 Integrity failures.** No client-writable fields that the server derives (file paths, computed costs, status of a decided record).
- **A09 Logging and alerting.** Audit rows carry the target organization; user text in log lines is quoted; denials are deduplicated after a successful write.
- **A10 Mishandling of exceptional conditions.** Fail closed. A caller's bad input must not count as an outage (the circuit breaker counts only 502/503/504, timeouts and no-response errors). Release slots, timers and workers in `finally`. A failed external call never leaves a half-written record.

## Multi-tenant database

- RLS on every tenant table, with `organization_id` or an owner column; the app role is not the table owner (or the table uses `FORCE ROW LEVEL SECURITY`).
- Tenant context is transaction-local, never session-level behind a pooler.
- Process-wide caches are keyed by organization (or caller) and size-bounded, or they hold only data with `organization_id IS NULL`.
- A test proves isolation (outsider and removed member cannot read, update or delete).

## Next.js / frontend

- Treat server actions and route handlers as public endpoints: authenticate and authorise inside each, never rely on middleware or the proxy alone.
- Keep data access in a server-only layer that authorises and returns minimal DTOs.
- Stay on a patched Next.js release; read the advisories when upgrading. Nonce-based CSP needs care.
- The browser must not start unbounded parallel work: limit concurrency and wait out 429/503 (see `lib/api/analysis-queue.ts`).

## Cleaning up and removing code

Remove only what is proven unused, in its own PR:

1. Find candidates by tooling (unreferenced files, exports), not by name or age. A name containing "legacy" is not evidence.
2. For each candidate, prove it is unused: search all importers, dynamic imports (`new Worker(path)`, config files such as `next.config.ts`, `tsconfig` paths), route decorators, migrations and docs.
3. Keep compatibility for data that is already stored (rows written before a column existed). Removing it is a data migration, not a cleanup.
4. Do not delete untracked files, env backups or anything that may hold secrets without the owner's say.
5. After removal: type-check, tests, build.

## Done means

Code merged to `develop` with green CI, tests that fail without the fix, no unverified claim in the PR text, and a list of what is deliberately left (with the owner's decision it needs).

## References checked when this skill was written (December 2026)

Secondary sources, verify against the official pages before relying on a detail:
- OWASP Top 10:2025 (owasp.org/Top10/2025): A03 Software Supply Chain Failures and A10 Mishandling of Exceptional Conditions are new; Security Misconfiguration is second; Broken Access Control stays first.
- Next.js data security guide (nextjs.org/docs/app/guides/data-security) and the OWASP Next.js Security Cheat Sheet: data access layer, server actions as public endpoints.
- GitHub's npm security plan and OpenJS "Publishing securely on npm": trusted publishing, deprecation of classic tokens.
- AWS Prescriptive Guidance, "Row-level security recommendations": owner bypass, transaction-local tenant context, pooler safety, isolation tests.
