# Accessibility checklist (WCAG 2.2, level AA)

Contents: colour and contrast, keyboard and focus, targets, structure, forms and messages, motion and zoom, known gaps, sources.

WCAG 2.2 is the standard to meet. Each rule below names its success criterion.

## Colour and contrast

- **Text is at least 4.5:1 against its background** (1.4.3). Large text (about 24 px, or 19 px bold) may be 3:1. Most text in the dense panels is 10 to 12 px, so 4.5:1 applies.
- **Measured in this theme** (December 2026), on a white card:

  | Text colour | Light | Dark |
  |---|---|---|
  | `text-foreground`, `text-muted-foreground` | passes | passes |
  | `text-amber-600` | about 3.2:1, fails | passes |
  | `text-amber-700` | about 5.0:1, passes | about 4.0:1, fails |
  | `text-amber-400` | fails | passes |
  | `text-primary`, and white on `bg-primary` | about 5.5:1, passes (brand-700) | passes |

  So warning text is `text-amber-700 dark:text-amber-400`. The light theme's primary is brand-700 for this reason: brand-600 was 3.7:1 with white, and 3.3:1 on hover. A lighter teal (brand-400, brand-500) is for fills and decoration, never for text or a focus ring on a light surface.
- **Borders, icons and focus rings that carry meaning are at least 3:1** against what is next to them (1.4.11).
- **Colour is never the only signal** (1.4.1). An amber row also says "not sized"; an error also has an icon or words.

## Keyboard and focus

- **Everything works from the keyboard** (2.1.1), in an order that follows the reading order (2.4.3).
- **Focus is always visible** (2.4.7) and is not hidden under a sticky bar or an overlay (2.4.11). Keep the ring classes the shared components carry.
- **Tabs follow the ARIA tabs pattern:** a named `tablist`, each `tab` with `aria-selected` and `aria-controls`, a `tabpanel` named by its tab; arrow keys move between tabs and wrap, Home and End jump, and the tab key moves on into the panel. `components/ui/tabs.tsx` does all of it: use it, not a row of buttons.
- **A fold is a native `<details>`** or the shared `collapsible.tsx`, so Enter and Space open it and it says whether it is open.
- **Nothing needs a drag** that a click cannot do (2.5.7).

## Targets

- **A control is at least 24 by 24 CSS px** (2.5.8), or sits far enough from its neighbours that a 24 px circle on each does not touch another. Links inside a sentence are exempt. In practice: `h-6` is the smallest button, and stacked text controls get vertical padding.

## Structure

- **What is shown as a relationship is in the markup** (1.3.1).
  - A data table has `<th scope="col">` header cells. If the eye does not need the header row, keep it for a screen reader with `sr-only`, and give the table a `<caption>`.
  - A section has a heading, and headings do not skip levels inside one panel.
  - A list of things is a list.
- **Every control has a name, a role and a state** (4.1.2). An icon-only button has an `aria-label`. An `aria-label` goes on an element with a role, not on a plain `div`.

## Forms and messages

- **An input has a visible label tied to it** (`htmlFor` and `id`), and the label says the unit (3.3.2).
- **An error is said in words beside the field** (3.3.1), and what the person typed is kept.
- **A result that appears without moving focus is announced** (4.1.3): `role="status"` for progress and success, `role="alert"` only for what must interrupt.
- **Do not ask twice** for what the person already gave in the same task (3.3.7).

## Motion and zoom

- **Animation respects `prefers-reduced-motion`**: use Tailwind's `motion-reduce:` variant on anything that moves more than a fade.
- **Text resizes to 200%** without loss (1.4.4), and content reflows at 320 CSS px wide without sideways scrolling (1.4.10). Data tables and the viewers are the exception. Sizes in `rem` or Tailwind's scale, not fixed pixel heights around text.
- **Content shown on hover or focus** can be dismissed, hovered and stays until dismissed (1.4.13). The shared `tooltip.tsx` does this.

## Known gaps in the repo (December 2026)

Each is its own change, with the owner's decision:

- ESLint runs only two `jsx-a11y` rules (`alt-text`, `anchor-is-valid`). The plugin's recommended set is not on.
- `axe-core` is in `node_modules` only as another package's dependency. A scan in the end-to-end tests needs it added on purpose.
- No component uses `motion-reduce:` yet: the loading skeleton pulses whatever the person's setting.
- No screen reader pass has been done on any page.

## Sources (checked December 2026)

- WCAG 2.2, W3C Recommendation, 12 December 2024: w3.org/TR/WCAG22. New in 2.2: Focus Not Obscured, Dragging Movements, Target Size, Consistent Help, Redundant Entry, Accessible Authentication. 4.1.1 Parsing is removed.
- WCAG 3.0 is a Working Draft (10 September 2026) and states that it does not replace WCAG 2.
- ARIA Authoring Practices Guide, Tabs and Disclosure patterns: w3.org/WAI/ARIA/apg.
- W3C WAI Tables tutorial: w3.org/WAI/tutorials/tables.
- Core Web Vitals thresholds: web.dev/articles/vitals. `prefers-reduced-motion`: developer.mozilla.org.
- shadcn/ui theming (surface and `-foreground` pairs) and Tailwind CSS v4 theme variables (`@theme`).
- Design Tokens Format Module 2025.10, a stable W3C Community Group report: designtokens.org.
