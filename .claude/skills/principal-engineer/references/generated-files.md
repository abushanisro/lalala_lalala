# Generated files, merge conflicts and keeping a branch current

Contents: the generated files of this repo, the rules for them, resolving a conflict, keeping a branch current, what is not adopted, sources.

## The generated files

A file a command writes from another source. It is committed so a reviewer sees what a change does to it, and CI fails when it is not what the command gives.

| File | Made from | Command (from `backend/` unless said) | Checked by |
|---|---|---|---|
| `backend/src/test/common/authz/__snapshots__/route-policies.spec.ts.snap` | The controllers' routes and guards | `npx jest route-policies -u` | the spec itself |
| `docs/API-REFERENCE.md` | That snapshot | `npm run api-reference` | `npm run api-reference:check` |
| `openapi/openapi.json` | The controllers | `npm run openapi` | `npm run openapi:check` |
| `backend/src/modules/bom-items/costing/plastic-molding/engine-build.generated.ts` | The costing engine's source | `npm run engine-build` | `npm run engine-build:check` |
| `backend/src/test/golden` snapshots | Costing output | `GOLDEN_UPDATE=1 npx jest src/test/golden` | the golden specs |
| The CAM planner lock | `cad-engine/cam/**` | `python -m cam.planner_lock --write` (in `cad-engine/`) | the CAM tests |
| `package-lock.json` (root and `backend/`) | `package.json` | `npm install` | `npm ci` |

The route snapshot comes first: the API reference is made from it.

## Rules

1. **Never edit a generated file by hand, and never merge a conflict in one by hand.** A hand-merged copy reads plausibly and is wrong: the API reference once said "432 routes in 51 resources" while listing 452 routes, with an empty section left in it.
2. **Every generated file has a check that fails with the command to run.** One without a check goes stale without anyone seeing it.
3. **Nothing computed over the whole file,** such as a total, a date or one hash of everything, unless that is the file's purpose. Every change rewrites that line, so any two changes conflict on it. The engine stamp is such a line on purpose, which is why two costing changes merge one at a time.
4. **The same bytes on every machine:** sorted, in a fixed locale (`LC_ALL=C`), with no path of the machine and no time of the run.
5. **Regenerate in the pull request that changes the source,** not in a later one.

## Resolving a conflict

- **In a generated file:** take either side whole, then run its command on the merged source and commit what it writes.

  ```bash
  # either side of each: the commands below overwrite them
  git checkout --theirs -- docs/API-REFERENCE.md openapi/openapi.json backend/src/test/common/authz/__snapshots__/route-policies.spec.ts.snap
  cd backend && npx jest route-policies -u && npm run api-reference && npm run openapi
  ```

- **In a source file:** resolve it by reading both changes, then run the checks again. A merge that compiles can still drop one side's fix.
- **Not in GitHub's web editor.** It handles only simple competing lines, cannot run a generator, and resolving there merges the whole base branch into the branch.

## Keeping a branch current

- `develop` requires a branch to be up to date before it merges (`docs/GOVERNANCE.md`). When `develop` moves, merge `origin/develop` into the branch and push. Do not force-push a branch whose pull request is open.
- Check that the pull request is still open before pushing a follow-up, and after "merged" confirm every commit is on `develop`: a commit pushed after the merge is on nothing.
- Small pull requests conflict less and wait less. A series that all change the same generated files lands one at a time, each regenerating on top of the last.
- Do not stack: branch from `origin/develop`, never from another pull request's branch.

## Not adopted here

Each is the owner's decision and its own change:

- **A merge queue.** GitHub then merges in order and runs the required checks on each pull request applied to the latest target and the ones queued before it, which ends the update-and-wait loop. The workflows must also run on the `merge_group` event.
- **`linguist-generated` in `.gitattributes`.** It hides a file from diffs by default. Not set, because the route snapshot and the API reference are what a reviewer reads to see a route change.
- **A custom merge driver.** It is defined in each clone's git configuration, not in the repository, so it cannot be relied on where the pull request is merged.

## Sources (checked December 2026)

- GitHub documentation: "About merge conflicts", "Resolving a merge conflict on GitHub", "Managing a merge queue", "About protected branches" (branches up to date before merging), "Customizing how changed files appear on GitHub": docs.github.com.
- Git documentation: `gitattributes` (the `merge` attribute and merge drivers), `git-rerere`: git-scm.com.
