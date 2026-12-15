---
name: ui-ux
description: Designs, changes and reviews user interface in this repo to the current published standards (WCAG 2.2 AA, the ARIA Authoring Practices, Core Web Vitals) using the repo's own components and design tokens. Covers the UI-only change rules, layout and content, every state of a panel, accessibility, and checking the result in a browser. Use when asked for UI or UX work, a restyle or new layout, "better UI", a new panel, tab, card or table, or to check a page against accessibility or industry standards.
---

# UI and UX

A screen a person can read at a glance, use with a keyboard, and trust: figures first, few words, every state handled.

## Scope first

A UI task changes layout, styling, spacing, colour, type, icons and the arrangement of existing elements (`CLAUDE.md`). It does not change a formula, an API call, a hook's behaviour, validation, routing, permissions or anything in `backend/`.

- Every existing action stays and still works. Moving an element is fine; removing one needs the owner's word.
- Showing data the page already loads, in a new place, is arrangement. Needing data the page does not load is new behaviour: stop and say so.
- Work on one page. Do not restyle its neighbours on the way.

## Method

1. **Find the pattern before writing one.** Look at how the page's neighbours do it, then at `components/ui`. A second way to draw the same thing is a defect.
2. **Figures first, few words.** The number a person came for is at the top. A label is a noun, not a sentence. An explanation, a working or a list of checks is folded until asked for (`<details>`, `components/ui/concise-note.tsx`, `collapsible.tsx`). Never lay text over the drawing or the model viewer.
3. **Design every state.** Loading, empty, error, partial and full. Loading is not empty: "nothing yet" must not show while the answer is still on its way (`components/ui/skeleton.tsx`, `empty-state.tsx`).
4. **Accessible by construction.** Use the shared component that already has the roles and keys (`tabs.tsx`, `dialog.tsx`, `select.tsx`, `tooltip.tsx`) rather than a row of buttons. See [references/accessibility.md](references/accessibility.md).
5. **See it in a browser.** Light and dark, keyboard only, with an automated scan. See [references/browser-check.md](references/browser-check.md). Say what was not seen.

## Components and tokens

- Reuse `components/ui` (shadcn/ui: the code is ours to edit). Add a new shared component only when two pages need it.
- Colour comes from the theme tokens in `app/globals.css` (`bg-background`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-card`): a surface token pairs with its `-foreground`. No raw hex, and no arbitrary value where a token exists.
- The themes are `.light`, `.dark` and `.brand`. A colour that reads well on one may fail on another: check both.
- Numbers use `tabular-nums` and align right in a column. Truncated text is also reachable another way (wrap to two lines, or the full text in a folded list), not only in a hover title.

## Words and numbers

- Time follows one rule (`lib/costing/format-cycle.ts`): seconds under a minute, minutes under an hour, hours above.
- Money is shown in the factory's own currency first.
- Beside a cost, show only what is not costed and why. Source notes and rule notes do not belong there.
- A warning says what is wrong in words. Colour only supports it.

## Performance a person feels

The Core Web Vitals, at the 75th percentile: largest paint within 2.5 s, interaction to next paint 200 ms or less, layout shift 0.1 or less.

- A skeleton takes the size of what replaces it, so nothing jumps when the data arrives.
- A heavy viewer or chart loads when it is shown, not with the page.
- The browser never starts unbounded parallel work (`lib/api/analysis-queue.ts`).

## Checks before finishing

From the root: `npm run type-check`, `npm run lint`, `npm run check:boundary`, `npm test`, then the browser check. List every file changed.

`npm run lint` covers the whole repo; where it fails on files the change does not touch, lint the changed files and compare a touched file's count with `develop`: a change adds no finding.

## Keeping this skill true

- A rule here is either what the repo does or a deliberate standard for new work. A rule the repo cannot meet is fixed in the repo or removed from here.
- The references name the edition and the date they were checked. When a new edition is published, re-read the primary page before changing a rule. WCAG 3 is a working draft and does not replace WCAG 2.
