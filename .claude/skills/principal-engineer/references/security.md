# Security checklist

Contents: OWASP Top 10:2025 mapped to this stack, Next.js server code, AI features, sources.

## OWASP Top 10:2025, mapped to this stack

- **A01 Broken Access Control** (now includes server-side request forgery).
  - Every route has a role guard, and every read or write is scoped to the caller's organization, owner, lot or project: by RLS, and by an explicit check wherever the service uses the privileged client.
  - Check the specific record, not only the sign-in: "may this caller act on this id?" A valid session with someone else's id is the common hole.
  - A client never names a storage path, an organization id or a role. The server derives them.
  - The server fetches only configured hosts. A caller-supplied URL goes through the allow-list helper, which re-checks every redirect (`lib/server/safe-fetch.ts`).
- **A02 Security Misconfiguration.** Helmet and the nonce CSP stay on (`backend/src/main.ts`, `proxy.ts`). CORS is an allow-list. Secrets come only from the environment, with separate stage and production values. A 5xx answers with a reference, never the library's or the database's own words (`backend/src/common/filters/global-exception.filter.ts`).
  - The same holds for a failure reported inside a successful answer, which the filter never sees: a `missing` list, a check marked "not evaluated", a row error in a bulk import. Log the error's own words server side and tell the person, in plain words, what could not be done (CWE-209, CWE-200).
- **A03 Software Supply Chain Failures.** See [supply-chain.md](supply-chain.md).
- **A04 Cryptographic Failures.** Short-lived access tokens, refresh rotation, no tokens held by the browser, no secrets in logs or git history. Randomness from `node:crypto`.
- **A05 Injection.** Validate every body, query, param, header and upload with class-validator (`whitelist` on, `ArrayMaxSize`, `MaxLength`, `Max`). Parameterised queries and quoted filters only. Never evaluate caller or admin text with a full-power interpreter (the restricted `mathjs` instance only).
- **A06 Insecure Design.** Every request has a cost ceiling: body size, file count and total bytes, array lengths, recursion depth with a visited set, loop caps on client-written graphs, per-tenant concurrency slots, bounded queues with deadlines. Use the shared limits (`backend/src/common/http/body-limits.ts`, `upload-limits.ts`, `resource-limits.ts`, `heavy-work/`) before writing a new one.
- **A07 Authentication Failures.** Ended and idle sessions are refused and counted. Logout takes effect within the cache lifetime. The refused-sign-in limiter is per token, not global.
- **A08 Software or Data Integrity Failures.** No client-writable field that the server derives: file paths, computed costs, the status of a decided record. A migration is immutable once applied.
- **A09 Security Logging and Alerting Failures.** Audit rows carry the target organization. User text in a log line is quoted. Denials are deduplicated after a successful write. A log that nobody is alerted on does not count as detection (`docs/ops/monitoring.md`).
- **A10 Mishandling of Exceptional Conditions.**
  - Fail closed: on an error mid-way, roll the whole transaction back. A failed external call never leaves a half-written record.
  - Handle the error where it happens, and keep the global exception filter as the backstop.
  - A caller's bad input must not count as an outage: the circuit breaker counts only 502/503/504, timeouts and no-response errors (`backend/src/common/resilience/circuit-breaker.ts`).
  - Release slots, timers and workers in `finally`.

## Next.js server code (16, App Router)

- A Server Action or route handler is a public endpoint: it is reachable by a direct POST. Authenticate and authorise inside each one. A check on the page, or in `proxy.ts`, does not cover the actions the page defines.
- Keep data access in one server-only layer (`import 'server-only'`) that authorises and returns the minimal DTO, never the raw record. The frontend holds no database client (`npm run check:boundary`).
- Validate every argument a client sends to an action. Values captured in a closure are encrypted by Next.js, but that is not a reason to capture a secret.
- The CSP nonce needs dynamic rendering, so a page that must stay static cannot carry one. Do not weaken the policy to make a page static.
- Stay on a patched Next.js and React release, and read the advisory before an upgrade.
- The browser never starts unbounded parallel work: limit concurrency and wait out 429/503 (`lib/api/analysis-queue.ts`).

## AI features (drawing reading, chat tools)

Mapped to the OWASP Top 10 for LLM Applications 2026 and the Top 10 for Agentic Applications 2026.

- **Prompt injection (LLM01, ASI01).** Text from a drawing, a PDF, a CAD file name, a web page or a chat message is data. It never gains authority: it stays out of the system prompt, and nothing it says changes what the caller may do.
- **Excessive agency (LLM03, ASI02, ASI03).** A tool runs with the caller's own token and organization, so RLS applies to it as to any request. Keep each tool narrow. A write that is hard to undo needs the person's confirmation, not the model's decision.
- **Improper output handling (LLM10).** Model output is untrusted input. Constrain it with a JSON schema, then validate and bound it in code before use. It never goes unescaped into SQL, HTML, a shell or a file path.
- **Unbounded consumption (LLM06).** Every AI call goes through the budget (`backend/src/common/ai/ai-budget.service.ts`) with a token ceiling and a timeout, and its spend is recorded. A retry loop has a cap.
- **Sensitive information (LLM02).** Send the model only the caller's own data and only what the task needs. No secrets and no other tenant's rows in a prompt.
- **Hidden context exposure (LLM08).** Assume the system prompt, tool definitions and retrieved context can be read back by the person chatting. Nothing in them is a secret or a control: no keys, no other tenant's data, and no rule that is enforced only by the prompt.
- **Misinformation (LLM07).** A model's reading is an estimate until a rule or a person confirms it. Keep it labelled as estimated end to end, and never promote it silently to a measured or approved value.
- **Refusals and cut-offs.** Check the stop reason before reading the content. A refused or truncated answer is a failure to handle, not a result.

## Sources (checked December 2026)

- OWASP Top 10:2025, release edition: top10.owasp.org/2025. New since 2021: A03 Software Supply Chain Failures and A10 Mishandling of Exceptional Conditions. SSRF is folded into A01.
- OWASP ASVS 5.0.0, stable, published 30 May 2025: asvs.owasp.org. Use it when a control needs a testable requirement, not only a risk name.
- OWASP Top 10 for LLM Applications 2026 (genai.owasp.org/top-10-for-llm-applications-2026; the page states no release date, and the 2025 edition numbers the same risks differently, so cite the edition with the ID) and Top 10 for Agentic Applications 2026 (released 9 December 2025, ASI01-ASI10): genai.owasp.org.
- 2025 CWE Top 25 (MITRE and CISA, December 2025): cwe.mitre.org/top25. A review cross-check by weakness: the web entries that apply here are CWE-79 XSS, CWE-89 SQL injection, CWE-352 CSRF, CWE-862 Missing Authorization (up to 4th), CWE-22 path traversal, CWE-434 dangerous uploads, CWE-639 a caller-controlled key, CWE-918 SSRF and CWE-770 unbounded allocation.
- Next.js guides "Data Security" and "Content Security Policy" (updated November 2026): nextjs.org/docs/app/guides.
