# Checking a change in a browser

An agent cannot sign in to the real app (sign-in is through the identity provider), so the real page is not reachable. Check the changed component on a throwaway page, and say in the pull request that the real page was not opened.

## The throwaway page

1. In the worktree, link what a dev server needs, and remove the links before `git add`: `node_modules`, `memory`, `.env` from the main checkout.
2. Write `app/zz-harness/page.tsx`: a client page that renders the changed component at the width it has in the app (the right-hand panel is about 400 px), once per state: full, empty, loading, error, and the longest text it can get.
3. A component that reads through a query hook gets a `QueryClientProvider`, with the answer put in the cache under the hook's own key (`client.setQueryData(key, data)`). Use made-up data: never a customer's part.
4. Start the server on a free port: `npx next dev --webpack -p 3109`, and wait until the page answers 200.

## What to check

Drive it with Playwright from the repo's `node_modules`. The script file ends in `.cjs`, because `package.json` is an ES module.

- **It renders:** no page error, and each state shows what it should.
- **No sideways scroll** at the panel's width: `scrollWidth` is not more than `clientWidth`.
- **Keyboard only:** focus the first control, then Tab, arrows, Enter and Space. Every action is reachable and focus is visible. Some components move focus a moment after the key, so wait about 200 ms before reading the result.
- **Target sizes:** read the height of the small controls (`getBoundingClientRect`): 24 px or more.
- **An automated scan:** inject `node_modules/axe-core/axe.min.js` and run `axe.run` with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`, on the light and on the dark theme (set the class `light` or `dark` on `<html>`). Zero violations. A scan finds only what a machine can test; it does not replace the keyboard pass.
- **A screenshot** of each theme, and look at it.

## Afterwards

Stop the dev server you started (by its port), delete `app/zz-harness`, the script, the screenshots and `.next`, remove the links, and confirm `git status` shows only the change.

In the pull request, say what was seen (which states, which themes, the scan's result) and what was not (the real signed-in page, a screen reader).
