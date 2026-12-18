## UI/UX-Only Change Rules

UI/UX-ONLY CHANGE. Strict rules:

- Change only layout, styling, spacing, colours, typography, icons, and the arrangement of existing elements.
- Do NOT change any formula, calculation, cost logic, API call, hook, data fetching, state logic, validation, routing, permissions, or anything in `backend/`.
- Do NOT rename or remove existing props, fields, buttons, or features. Every existing action must still exist and work.
- Reuse the existing shadcn/ui components in `components/ui`; add new shadcn components only if needed.
- If a design idea needs new data or new behaviour, STOP and tell the user instead of building it.
- Work on one page only. Before finishing: run `npm run type-check` and `npm test`, lint the files you changed (`npx eslint <file> <file>`), open the page in the browser to check it, and list every file you changed.

## Checks and machine load

Several agents often work at once on a 24 GB Mac. Full checks are the main cause of swapping, so:

- While working, check only what you changed: `npx eslint <changed files>`, `npx vitest run <test file>`, and for backend work `cd backend && npx jest <spec path>`.
- Never run `npx eslint` with no files: it runs out of memory on this repo.
- Run full suites once per branch, before opening a PR: `npm run lint`, backend `npx jest` with no path, `next build`, `docker build` and `cargo build`. Start each one through `scripts/heavy-check.sh` (for example `scripts/heavy-check.sh npm run lint`, or `../scripts/heavy-check.sh npx jest` from `backend/`): it waits while a check from any worktree is running.
- Backend jest compiles without type-checking. After changing anything in `backend/`, also run `cd backend && npm run typecheck`.
