// A view the chat beside a part composed for the panel beside it (backend cost-studio/studio-view.ts): a title and blocks. The page
// draws it as data (text, tiles, a table, bars, a route as the cost engines price it), never as HTML. Blocks the application filled
// carry the engines' own figures in the currency they name; blocks the chat wrote hold figures the server checked against what its
// tools returned. Pure, so it is tested.
import type { Entry } from "@/lib/intake/conversation";

/** One operation of a route: per part, its amortized setup, its run cost, and the two together. */
export interface RouteOperation { name: string; group: string; cycleMinutes: number | null; setup: number | null; run: number | null; cost: number | null }
/** A part costed on one of its routes, as the engines' route comparison prices it (backend cost-studio/route-cost.ts). */
export interface RouteCost {
  id: string; name: string; applied: boolean; recommended: boolean;
  /** The engines' own verdict, with what they say against the route in `notes`. */
  canMake: boolean; notes: string[]; fullyCosted: boolean;
  /** Per part without the route's tooling, and with it where the engines give that. */
  costPerPart: number | null; costPerPartWithTooling: number | null;
  material: number | null; process: number | null; cycleMinutes: number | null; setups: number | null;
  operations: RouteOperation[];
  toolingInvestment: number | null; toolingPerPart: number | null;
}

export type Tone = "info" | "warning" | "success";
export type ViewBlock =
  | { kind: "text"; text: string }
  | { kind: "callout"; tone: Tone; text: string }
  | { kind: "metrics"; items: { label: string; value: string; note: string }[] }
  | { kind: "table"; title: string; columns: string[]; rows: string[][] }
  /** `share`: the bar's length as a share of the longest (0 to 1). */
  | { kind: "bars"; title: string; items: { label: string; value: string; share: number }[] }
  | { kind: "route"; currency: string; symbol: string; route: RouteCost }
  | { kind: "routes"; currency: string; symbol: string; routes: RouteCost[] };

export interface StudioView {
  title: string;
  blocks: ViewBlock[];
  /** The revision of the part's applied cost the view was made at. */
  revision: number;
}

export type ViewEntry = Extract<Entry, { kind: "view" }>;

/** How many views of a part the panel offers as tabs: the newest. Older ones stay in the chat, each opened from its card. */
export const MAX_VIEW_TABS = 4;

/** The views the conversation holds of one part, oldest first. */
export function viewsOf(thread: readonly Entry[], itemId: string): ViewEntry[] {
  return thread.filter((entry): entry is ViewEntry => entry.kind === "view" && entry.itemId === itemId);
}

/**
 * The views the panel offers as tabs: the newest few, oldest first, and always the one that is open (a view opened from its card in
 * the chat is shown even when it is an old one).
 */
export function viewTabs(views: readonly ViewEntry[], open: number | null): ViewEntry[] {
  const newest = views.slice(-MAX_VIEW_TABS);
  const opened = open === null ? undefined : views.find(view => view.id === open);
  return opened && !newest.includes(opened) ? [opened, ...newest.slice(1)] : newest;
}

/** True when the part's cost was applied again since the view was made: what it shows is of before. */
export function madeBefore(view: Pick<StudioView, "revision">, appliedRevision: number): boolean {
  return appliedRevision > view.revision;
}

/** A cycle of a route in words: seconds below two minutes, else minutes. */
export function minutes(value: number | null): string {
  if (value === null) return "—";
  return value < 2 ? `${(value * 60).toLocaleString("en-US", { maximumFractionDigits: 1 })} s` : `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })} min`;
}

/** What a view holds, in a few words, for its card in the chat ("a route, 2 tables and a note"). */
export function viewSummary(blocks: readonly ViewBlock[]): string {
  const NAMES: Record<ViewBlock["kind"], [string, string]> = {
    route: ["a route in full", "routes in full"], routes: ["the routes side by side", "the routes side by side"], table: ["a table", "tables"],
    bars: ["a comparison", "comparisons"], metrics: ["key figures", "key figures"], callout: ["a note", "notes"], text: ["text", "text"],
  };
  const counts = new Map<ViewBlock["kind"], number>();
  for (const block of blocks) counts.set(block.kind, (counts.get(block.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, count]) => (count === 1 || kind === "metrics" || kind === "text" || kind === "routes" ? NAMES[kind][0] : `${count} ${NAMES[kind][1]}`));
  if (parts.length === 0) return "Nothing to show";
  const said = parts.length === 1 ? parts[0] ?? "" : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1] ?? ""}`;
  return said.charAt(0).toUpperCase() + said.slice(1);
}
