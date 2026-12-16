# Supply chain and CI checklist

Contents: npm dependencies, container images, GitHub Actions, sources.

OWASP Top 10:2025 ranks this third (A03 Software Supply Chain Failures). The attacks of 2025 and 2026 on npm ran from install scripts in freshly published versions of trusted packages, so the controls below are about what gets installed, and when.

## npm dependencies

- **The lockfile decides what is installed.** It is committed, CI installs with `npm ci`, and its diff is reviewed like code: which packages are new, and whether a `resolved` host changed.
- **A new dependency is a decision.** Say in the pull request why it is needed and that it is maintained. Check the exact name against the registry: a package name suggested by a model or copied from a web page may not exist, or may be a look-alike.
- **Install scripts.** A dependency's `preinstall`, `install` or `postinstall` script runs with the developer's or CI's access. npm 12 blocks them unless the package is approved in `allowScripts` in `package.json` (`npm approve-scripts`). This repo is on npm 11, where they still run: do not add a dependency that needs one without saying so in the pull request.
- **Do not install a version published in the last few days,** unless it is the security fix itself. Dependabot waits three days by default before proposing a version update, without any `cooldown` entry (a `cooldown` in `.github/dependabot.yml` sets other waits, 1 to 90 days; neither ever delays a security update). npm's `min-release-age` (in days) does the same for a hand-run install.
- **Dependabot.** Minor and patch bumps arrive grouped and go through CI. A major bump is a deliberate migration: it is reviewed, never auto-merged, and an `ignore` entry in `.github/dependabot.yml` states its reason.
- **Tokens.** No registry or cloud token in the repo, in a workflow file or in a log. This repo publishes nothing to npm (`"private": true`); if that changes, publish by trusted publishing (OIDC), with no long-lived token.

## Container images

- Base images are pinned by digest, and Dependabot proposes the bumps.
- An image ships no source maps (the backend image job in CI checks this) and no build secrets.

## GitHub Actions

- **Pin every third-party action to a full-length commit SHA.** A tag can be moved to different code. Dependabot does not raise security alerts for SHA-pinned actions, so its weekly version-update pull request is how a fix arrives: do not let it go stale.
- **Token permissions.** `permissions:` is read-only at the top of each workflow and is raised per job, only for what that job writes.
- **Checkout.** Keep `persist-credentials: false`.
- **Untrusted values never reach a shell as text.** A pull request title, a branch name or a comment goes through `env:` and is read as `"$VAR"`, never written as `${{ github.event... }}` inside `run:`.
- **No `pull_request_target`, and no `workflow_run` job that checks out a pull request's code.** They run with secrets against code from a fork.
- **No self-hosted runners.** The repo is public, so anyone can open a pull request that runs on them.
- **Cloud access from a workflow** uses OIDC short-lived credentials where the provider supports it, not a stored long-lived key.
- **A workflow change is security-sensitive.** Say so in the pull request. A new job that should block merges is also added to the ruleset's required checks (`docs/GOVERNANCE.md`).

Not adopted here, and each its own pull request if taken up:

- **Workflow dependency lockfile** (`.github/workflows/actions.lock`, written by the `gh actions-lock` extension, generally available since 28 October 2026). It also pins the actions that an action uses, and Dependabot updates it with each action bump. Adoption is per workflow. Dependencies of reusable workflow calls are not covered, so those stay pinned by SHA.
- **Build provenance** (artifact attestations, checked with `gh attestation verify`): listed under Gaps in `docs/GOVERNANCE.md`.

## Sources (checked December 2026)

- OWASP Top 10:2025 A03, and the OWASP NPM Security Cheat Sheet: cheatsheetseries.owasp.org.
- npm documentation: config (`min-release-age`, `allow-scripts`, `ignore-scripts`), `npm approve-scripts` (npm 12: "Dependency install scripts are blocked by default"), trusted publishers, access tokens (legacy tokens removed in November 2025): docs.npmjs.com.
- GitHub documentation: "Secure use reference" for Actions, "Workflow dependency lockfiles" (docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles; changelog 2026-10-28), "Artifact attestations", and the Dependabot options reference (`cooldown`, default three days for version updates): docs.github.com.
- NIST SP 800-218 SSDF: version 1.1 (February 2022) is final; version 1.2 (SP 800-218r1) was a public draft in December 2025. Cite 1.1 until 1.2 is final.
