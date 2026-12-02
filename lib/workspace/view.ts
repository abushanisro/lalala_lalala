// A view the chat beside a part composed for the panel beside it (backend cost-studio/studio-view.ts): a title and blocks. The page
// draws it as data (text, tiles, a table, bars, a route as the cost engines price it), never as HTML. Blocks the application filled
// carry the engines' own figures in the currency they name; blocks the chat wrote hold figures the server checked against what its
// tools returned. Pure, so it is tested.
import type { ShownFeatures } from "@/lib/api/cost-studio-turns";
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
/** How grave an entry of a list is. */
export type EntryTone = Tone | "critical";
/** Where a view is drawn: a card in the conversation, or the panel beside the chat. */
export type Place = "chat" | "panel";
/**
 * One entry of a list: what it says, how grave it is, a word or two for its badge and a figure, and what the 3D model lights up when
 * it is pressed (`shown`: the faces of exactly what the entry is about; null when it is about nothing the model can show).
 */
export interface ListEntry { title: string; text: string; tone: EntryTone; tag: string; value: string; shown: ShownFeatures | null }
export type ViewBlock =
  | { kind: "text"; text: string }
  | { kind: "callout"; tone: Tone; text: string }
  | { kind: "metrics"; items: { label: string; value: string; note: string }[] }
  | { kind: "table"; title: string; columns: string[]; rows: string[][] }
  /** `share`: the bar's length as a share of the longest (0 to 1). */
  | { kind: "bars"; title: string; items: { label: string; value: string; share: number }[] }
  /** Points about the part the person presses one at a time. */
  | { kind: "list"; title: string; entries: ListEntry[] }
  | { kind: "route"; currency: string; symbol: string; route: RouteCost }
  | { kind: "routes"; currency: string; symbol: string; routes: RouteCost[] };

export interface StudioView {
  title: string;
  /** Absent in a view kept by an earlier version: the panel. */
  place?: Place;
  blocks: ViewBlock[];
  /** The revision of the part's applied cost the view was made at. */
  revision: number;
}

export type ViewEntry = Extract<Entry, { kind: "view" }>;

/** How many views of a part the panel offers as tabs: the newest. Older ones stay in the chat, each opened from its card. */
export const MAX_VIEW_TABS = 4;

/** True for a view drawn as a card in the conversation; any other is the panel's. */
export const inChat = (view: Pick<StudioView, "place">): boolean => view.place === "chat";

/** The views of one part the panel beside the chat offers, oldest first: a card in the conversation is not one of them. */
export function viewsOf(thread: readonly Entry[], itemId: string): ViewEntry[] {
  return thread.filter((entry): entry is ViewEntry => entry.kind === "view" && entry.itemId === itemId && !inChat(entry));
}

/**
 * Whether what the 3D model lights up now is this entry: the same name over the same faces. A press in the model that zooms in on
 * one of its places keeps it the entry's; anything else that is shown is not.
 */
export function isEntryShown(entry: Pick<ListEntry, "shown">, shown: ShownFeatures | null): boolean {
  const own = entry.shown;
  if (own === null || shown === null) return false;
  if (own.label !== shown.label || own.faces.length !== shown.faces.length) return false;
  return own.faces.every((faces, at) => sameFaces(faces, shown.faces[at]));
}
const sameFaces = (a: readonly number[], b: readonly number[] | undefined): boolean => b?.length === a.length && a.every((face, i) => b[i] === face);

const TONE_ORDER: readonly EntryTone[] = ["critical", "warning", "info", "success"];
const TONE_NAMES: Record<EntryTone, string> = { critical: "Critical", warning: "Warning", info: "Note", success: "Good" };

/**
 * How many entries of a list there are of each tone, the gravest first: what its header shows as a bar. A tone is named by its
 * entries' own badge when they all have the same one ("Major"), else by the tone. Nothing for a list of one entry, and nothing for
 * a list that grades nothing (no entry is critical or a warning, and none has a badge): there is nothing to compare.
 */
export function toneCounts(entries: readonly ListEntry[]): { tone: EntryTone; label: string; count: number }[] {
  const counts = TONE_ORDER.flatMap(tone => {
    const of = entries.filter(entry => entry.tone === tone);
    if (of.length === 0) return [];
    const tag = of[0]?.tag ?? "";
    return [{ tone, label: tag !== "" && of.every(entry => entry.tag === tag) ? tag : TONE_NAMES[tone], count: of.length }];
  });
  const graded = entries.some(entry => entry.tone === "critical" || entry.tone === "warning" || entry.tag !== "");
  return entries.length < 2 || !graded ? [] : counts;
}

/** How much of a card the chat is told of in later turns. */
const MAX_VIEW_WORDS = 1500;

/**
 * A view in words, as the chat is told of it in later turns. A view in the panel is named by its title. A card in the conversation
 * is the answer itself, so what it holds is said too (its entries one by one, its figures), or "the second one" would mean nothing
 * to the chat that wrote it.
 */
export function viewWords(view: Pick<StudioView, "title" | "place" | "blocks">): string {
  if (!inChat(view)) return `(A view was put in the panel beside the chat: ${view.title})`;
  const said = view.blocks.flatMap((block): string[] => {
    if (block.kind === "text" || block.kind === "callout") return [block.text];
    if (block.kind === "metrics" || block.kind === "bars") return [[block.kind === "bars" ? block.title : "", block.items.map(item => `${item.label} ${item.value}`).join("; ")].filter(Boolean).join(": ")];
    if (block.kind === "list") {
      return [[block.title, block.entries.map((entry, at) => `${at + 1}. ${[entry.tag, entry.title, entry.value].filter(Boolean).join(", ")}${entry.text ? `: ${entry.text}` : ""}`).join(" ")].filter(Boolean).join(": ")];
    }
    if (block.kind === "table") return [block.title ? `a table, ${block.title}` : "a table"];
    return [block.kind === "route" ? `the route ${block.route.name} in full` : "the routes side by side"];
  }).filter(Boolean).join(" ");
  const words = `(A card was shown in the chat: ${view.title}. ${said}`;
  return `${words.length > MAX_VIEW_WORDS ? `${words.slice(0, MAX_VIEW_WORDS - 1).trimEnd()}…` : words})`;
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
    list: ["a list", "lists"],
  };
  const counts = new Map<ViewBlock["kind"], number>();
  for (const block of blocks) counts.set(block.kind, (counts.get(block.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, count]) => (count === 1 || kind === "metrics" || kind === "text" || kind === "routes" ? NAMES[kind][0] : `${count} ${NAMES[kind][1]}`));
  if (parts.length === 0) return "Nothing to show";
  const said = parts.length === 1 ? parts[0] ?? "" : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1] ?? ""}`;
  return said.charAt(0).toUpperCase() + said.slice(1);
}
