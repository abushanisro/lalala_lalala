import type { ShownFeatures } from '@/lib/api/cost-studio-turns';
import { formatDuration } from '@/lib/costing/format-cycle';
import type { Entry } from '@/lib/intake/conversation';

export interface RouteOperation {
  name: string;
  group: string;
  cycleMinutes: number | null;
  setup: number | null;
  run: number | null;
  cost: number | null;
}
export interface RouteCost {
  id: string;
  name: string;
  applied: boolean;
  recommended: boolean;
  canMake: boolean;
  notes: string[];
  fullyCosted: boolean;
  costPerPart: number | null;
  costPerPartWithTooling: number | null;
  material: number | null;
  process: number | null;
  cycleMinutes: number | null;
  setups: number | null;
  operations: RouteOperation[];
  toolingInvestment: number | null;
  toolingPerPart: number | null;
}

export type Tone = 'info' | 'warning' | 'success';
export type EntryTone = Tone | 'critical';
export type Place = 'chat' | 'panel';
export interface ListEntry {
  title: string;
  text: string;
  tone: EntryTone;
  tag: string;
  value: string;
  shown: ShownFeatures | null;
}
export type ViewBlock =
  | { kind: 'text'; text: string }
  | { kind: 'callout'; tone: Tone; text: string }
  | { kind: 'metrics'; items: { label: string; value: string; note: string }[] }
  | { kind: 'table'; title: string; columns: string[]; rows: string[][] }
  | {
      kind: 'bars';
      title: string;
      items: { label: string; value: string; share: number }[];
    }
  | { kind: 'list'; title: string; entries: ListEntry[] }
  | { kind: 'route'; currency: string; symbol: string; route: RouteCost }
  | { kind: 'routes'; currency: string; symbol: string; routes: RouteCost[] };

export interface StudioView {
  title: string;
  place?: Place;
  blocks: ViewBlock[];
  revision: number;
}

export type ViewEntry = Extract<Entry, { kind: 'view' }>;

export const MAX_VIEW_TABS = 4;

export const inChat = (view: Pick<StudioView, 'place'>): boolean => view.place === 'chat';

export function viewsOf(thread: readonly Entry[], itemId: string): ViewEntry[] {
  return thread.filter(
    (entry): entry is ViewEntry =>
      entry.kind === 'view' && entry.itemId === itemId && !inChat(entry),
  );
}

export function isEntryShown(
  entry: Pick<ListEntry, 'shown'>,
  shown: ShownFeatures | null,
): boolean {
  const own = entry.shown;
  if (own === null || shown === null) return false;
  if (own.label !== shown.label || own.faces.length !== shown.faces.length) return false;
  return own.faces.every((faces, at) => sameFaces(faces, shown.faces[at]));
}
const sameFaces = (a: readonly number[], b: readonly number[] | undefined): boolean =>
  b?.length === a.length && a.every((face, i) => b[i] === face);

const TONE_ORDER: readonly EntryTone[] = ['critical', 'warning', 'info', 'success'];
const TONE_NAMES: Record<EntryTone, string> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Note',
  success: 'Good',
};

export function toneCounts(
  entries: readonly ListEntry[],
): { tone: EntryTone; label: string; count: number }[] {
  const counts = TONE_ORDER.flatMap((tone) => {
    const of = entries.filter((entry) => entry.tone === tone);
    if (of.length === 0) return [];
    const tag = of[0]?.tag ?? '';
    return [
      {
        tone,
        label:
          tag !== '' && of.every((entry) => entry.tag === tag) ? tag : TONE_NAMES[tone],
        count: of.length,
      },
    ];
  });
  const graded = entries.some(
    (entry) => entry.tone === 'critical' || entry.tone === 'warning' || entry.tag !== '',
  );
  return entries.length < 2 || !graded ? [] : counts;
}

const MAX_VIEW_WORDS = 1500;

export function viewWords(view: Pick<StudioView, 'title' | 'place' | 'blocks'>): string {
  if (!inChat(view))
    return `(A view was put in the panel beside the chat: ${view.title})`;
  const said = view.blocks
    .flatMap((block): string[] => {
      if (block.kind === 'text' || block.kind === 'callout') return [block.text];
      if (block.kind === 'metrics' || block.kind === 'bars')
        return [
          [
            block.kind === 'bars' ? block.title : '',
            block.items.map((item) => `${item.label} ${item.value}`).join('; '),
          ]
            .filter(Boolean)
            .join(': '),
        ];
      if (block.kind === 'list') {
        return [
          [
            block.title,
            block.entries
              .map(
                (entry, at) =>
                  `${at + 1}. ${[entry.tag, entry.title, entry.value].filter(Boolean).join(', ')}${entry.text ? `: ${entry.text}` : ''}`,
              )
              .join(' '),
          ]
            .filter(Boolean)
            .join(': '),
        ];
      }
      if (block.kind === 'table')
        return [block.title ? `a table, ${block.title}` : 'a table'];
      return [
        block.kind === 'route'
          ? `the route ${block.route.name} in full`
          : 'the routes side by side',
      ];
    })
    .filter(Boolean)
    .join(' ');
  const words = `(A card was shown in the chat: ${view.title}. ${said}`;
  return `${words.length > MAX_VIEW_WORDS ? `${words.slice(0, MAX_VIEW_WORDS - 1).trimEnd()}…` : words})`;
}

export function viewTabs(views: readonly ViewEntry[], open: number | null): ViewEntry[] {
  const newest = views.slice(-MAX_VIEW_TABS);
  const opened = open === null ? undefined : views.find((view) => view.id === open);
  return opened && !newest.includes(opened) ? [opened, ...newest.slice(1)] : newest;
}

export function madeBefore(
  view: Pick<StudioView, 'revision'>,
  appliedRevision: number,
): boolean {
  return appliedRevision > view.revision;
}

export function minutes(value: number | null): string {
  return value === null ? 'Not set' : formatDuration(value * 60);
}

export function viewSummary(blocks: readonly ViewBlock[]): string {
  const NAMES: Record<ViewBlock['kind'], [string, string]> = {
    route: ['a route in full', 'routes in full'],
    routes: ['the routes side by side', 'the routes side by side'],
    table: ['a table', 'tables'],
    bars: ['a comparison', 'comparisons'],
    metrics: ['key figures', 'key figures'],
    callout: ['a note', 'notes'],
    text: ['text', 'text'],
    list: ['a list', 'lists'],
  };
  const counts = new Map<ViewBlock['kind'], number>();
  for (const block of blocks) counts.set(block.kind, (counts.get(block.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, count]) =>
    count === 1 || kind === 'metrics' || kind === 'text' || kind === 'routes'
      ? NAMES[kind][0]
      : `${count} ${NAMES[kind][1]}`,
  );
  if (parts.length === 0) return 'Nothing to show';
  const said =
    parts.length === 1
      ? (parts[0] ?? '')
      : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1] ?? ''}`;
  return said.charAt(0).toUpperCase() + said.slice(1);
}
