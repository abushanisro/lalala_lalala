import { numbersIn, type ShownFeatures } from './studio-turn';

import type { RouteCost } from './route-cost';
import type Anthropic from '@anthropic-ai/sdk';

export const SHOW_VIEW = 'show_view';

export const MAX_BLOCKS = 8;
const MAX_TITLE = 80,
  MAX_TEXT = 1200,
  MAX_CALLOUT = 400,
  MAX_ITEMS = 12,
  MAX_LABEL = 60,
  MAX_VALUE = 60,
  MAX_NOTE = 120,
  MAX_COLUMNS = 6,
  MAX_ROWS = 30,
  MAX_CELL = 120;
export const MAX_ENTRIES = 12,
  MAX_ENTRY_IDS = 12;
const MAX_ENTRY_TEXT = 400,
  MAX_TAG = 24,
  MAX_ENTRY_VALUE = 40,
  MAX_ID = 40;
const SMALL_COUNT = 12;

export type Tone = 'info' | 'warning' | 'success';
export type EntryTone = Tone | 'critical';
export type Place = 'chat' | 'panel';
export type WrittenBlock =
  | { kind: 'text'; text: string }
  | { kind: 'callout'; tone: Tone; text: string }
  | { kind: 'metrics'; items: { label: string; value: string; note: string }[] }
  | { kind: 'table'; title: string; columns: string[]; rows: string[][] }
  | { kind: 'bars'; title: string; items: { label: string; value: string }[] };
export interface AskedEntry {
  title: string;
  text: string;
  tone: EntryTone | null;
  tag: string;
  value: string;
  features: string[];
  occurrence: number | null;
}
export interface ListEntry {
  title: string;
  text: string;
  tone: EntryTone;
  tag: string;
  value: string;
  shown: ShownFeatures | null;
}
export type AskedBlock =
  | WrittenBlock
  | { kind: 'list'; title: string; entries: AskedEntry[] }
  | { kind: 'route'; route: string }
  | { kind: 'routes' };
export interface AskedView {
  title: string;
  place: Place;
  blocks: AskedBlock[];
}

export interface Bar {
  label: string;
  value: string;
  share: number;
}
export type ViewBlock =
  | Exclude<WrittenBlock, { kind: 'bars' }>
  | { kind: 'bars'; title: string; items: Bar[] }
  | { kind: 'list'; title: string; entries: ListEntry[] }
  | { kind: 'route'; currency: string; symbol: string; route: RouteCost }
  | { kind: 'routes'; currency: string; symbol: string; routes: RouteCost[] };
export interface StudioView {
  title: string;
  place: Place;
  blocks: ViewBlock[];
  revision: number;
}

const BLOCK_KINDS = [
  'text',
  'callout',
  'metrics',
  'table',
  'bars',
  'list',
  'route',
  'routes',
] as const;
const ENTRY_TONES: readonly EntryTone[] = ['critical', 'warning', 'info', 'success'];

export const SHOW_VIEW_TOOL: Anthropic.Tool = {
  name: SHOW_VIEW,
  description:
    "Compose what the person sees for the question at hand: a view is a title and up to 8 blocks, top to bottom. `place` says where it is put: 'chat' makes it a card in the conversation, where your answer is (a list of points, a few key figures, a short comparison); 'panel' puts it in the panel beside the chat, under the 3D model (a route in full, the routes side by side, a wide table). Blocks the application fills from the cost engines (you only name them): 'route' with `route` (a route's id or name) shows that route in full: whether it can make the part and why not, its cost per part, cycle, every operation, its tooling; 'routes' shows all the part's routes side by side. Blocks you write: 'text' (`text`), 'callout' (`tone` info, warning or success, and `text`), 'metrics' (`items` of label, value and an optional note: the few figures that answer the question), 'table' (`columns` and `rows` of text, an optional `title`), 'bars' (`items` of label and value: a chart comparing figures, each value one figure as a tool wrote it), and 'list' (`entries`, an optional `title`): points about the part that the person can press, one entry for each point. An entry has a `title`, a `text` of a sentence or two, a `tone` (critical, warning, info or success), an optional `tag` (a word or two on its badge: Critical, Major, Watch) and `value` (one figure as a tool wrote it), and `features`: the ids of what of the part it is about, from get_part_features (f3, s:plane) or from get_dfm_findings (d1). Pressing an entry lights up exactly its own features in the 3D model, and nothing else: give every entry its own ids, and `occurrence` (counted from 1, with exactly one feature id) when it is about one of them only. Every number you write in a block must be one a tool returned in this turn, written as the tool wrote it (money with its sign): a view with any other number is refused. Use it when the answer is more than a sentence: a list of issues or features, a comparison, a route, a breakdown, reference data. It changes nothing of the part.",
  input_schema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: `What the view is, in a few words (at most ${MAX_TITLE} characters).`,
      },
      place: {
        type: 'string',
        enum: ['chat', 'panel'],
        description:
          'Where it is put. Left out: a view with a list is a card in the chat, any other goes in the panel.',
      },
      blocks: {
        type: 'array',
        maxItems: MAX_BLOCKS,
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: [...BLOCK_KINDS] },
            route: {
              type: 'string',
              description: "For 'route': the route's id or name, as get_routes gives it.",
            },
            text: { type: 'string', description: "For 'text' and 'callout'." },
            tone: {
              type: 'string',
              enum: ['info', 'warning', 'success'],
              description: "For 'callout'.",
            },
            title: {
              type: 'string',
              description: "For 'table', 'bars' and 'list': what it is.",
            },
            items: {
              type: 'array',
              maxItems: MAX_ITEMS,
              description: "For 'metrics' and 'bars'.",
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  value: { type: 'string' },
                  note: { type: 'string' },
                },
                required: ['label', 'value'],
              },
            },
            entries: {
              type: 'array',
              maxItems: MAX_ENTRIES,
              description: "For 'list': one entry for each point.",
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string', description: 'The point, in a few words.' },
                  text: {
                    type: 'string',
                    description:
                      'What it means for the part and what to do about it, in a sentence or two.',
                  },
                  tone: {
                    type: 'string',
                    enum: ['critical', 'warning', 'info', 'success'],
                  },
                  tag: { type: 'string', description: 'A word or two for its badge.' },
                  value: {
                    type: 'string',
                    description: 'One figure as a tool wrote it (a count, a size).',
                  },
                  features: {
                    type: 'array',
                    maxItems: MAX_ENTRY_IDS,
                    items: { type: 'string' },
                    description:
                      'Ids of what of the part it is about: from get_part_features, or of findings from get_dfm_findings.',
                  },
                  occurrence: {
                    type: ['integer', 'null'],
                    description:
                      'One occurrence of the feature, counted from 1; needs exactly one feature id.',
                  },
                },
                required: ['title'],
              },
            },
            columns: {
              type: 'array',
              maxItems: MAX_COLUMNS,
              items: { type: 'string' },
              description: "For 'table'.",
            },
            rows: {
              type: 'array',
              maxItems: MAX_ROWS,
              items: { type: 'array', items: { type: 'string' } },
              description: "For 'table'.",
            },
          },
          required: ['kind'],
        },
      },
    },
    required: ['title', 'blocks'],
  },
};

const text = (value: unknown, max: number): string =>
  typeof value === 'string'
    ? value
        .replace(/[ \t]+/g, ' ')
        .trim()
        .slice(0, max)
    : '';
const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

export function viewFrom(raw: unknown): { view: AskedView } | { error: string } {
  const input = record(raw);
  const blocks = (Array.isArray(input['blocks']) ? input['blocks'] : [])
    .slice(0, MAX_BLOCKS)
    .flatMap((asked: unknown): AskedBlock[] => {
      const block = record(asked),
        kind = block['kind'];
      if (kind === 'routes') return [{ kind }];
      if (kind === 'route') {
        const route = text(block['route'], 120);
        return route ? [{ kind, route }] : [];
      }
      if (kind === 'text') {
        const words = text(block['text'], MAX_TEXT);
        return words ? [{ kind, text: words }] : [];
      }
      if (kind === 'callout') {
        const words = text(block['text'], MAX_CALLOUT),
          tone = block['tone'];
        return words
          ? [
              {
                kind,
                tone: tone === 'warning' || tone === 'success' ? tone : 'info',
                text: words,
              },
            ]
          : [];
      }
      if (kind === 'list') {
        const entries = (Array.isArray(block['entries']) ? block['entries'] : [])
          .slice(0, MAX_ENTRIES)
          .map(record)
          .map((entry): AskedEntry => {
            const nth = entry['occurrence'];
            return {
              title: text(entry['title'], MAX_TITLE),
              text: text(entry['text'], MAX_ENTRY_TEXT),
              tone: ENTRY_TONES.find((tone) => tone === entry['tone']) ?? null,
              tag: text(entry['tag'], MAX_TAG),
              value: text(entry['value'], MAX_ENTRY_VALUE),
              features: [
                ...new Set(
                  (Array.isArray(entry['features']) ? entry['features'] : [])
                    .map((id) => text(id, MAX_ID))
                    .filter((id) => id !== ''),
                ),
              ].slice(0, MAX_ENTRY_IDS),
              occurrence: typeof nth === 'number' ? nth : null,
            };
          })
          .filter((entry) => entry.title !== '');
        return entries.length > 0
          ? [{ kind, title: text(block['title'], MAX_TITLE), entries }]
          : [];
      }
      const items = (Array.isArray(block['items']) ? block['items'] : [])
        .slice(0, MAX_ITEMS)
        .map(record)
        .map((item) => ({
          label: text(item['label'], MAX_LABEL),
          value: text(item['value'], MAX_VALUE),
          note: text(item['note'], MAX_NOTE),
        }))
        .filter((item) => item.label !== '' && item.value !== '');
      if (kind === 'metrics') return items.length > 0 ? [{ kind, items }] : [];
      if (kind === 'bars')
        return items.length > 0
          ? [
              {
                kind,
                title: text(block['title'], MAX_TITLE),
                items: items.map(({ label, value }) => ({ label, value })),
              },
            ]
          : [];
      if (kind === 'table') {
        const columns = (Array.isArray(block['columns']) ? block['columns'] : [])
          .slice(0, MAX_COLUMNS)
          .map((c) => text(c, MAX_CELL));
        const rows = (Array.isArray(block['rows']) ? block['rows'] : [])
          .slice(0, MAX_ROWS)
          .map((row) =>
            (Array.isArray(row) ? row : [])
              .slice(0, columns.length)
              .map((cell) => text(cell, MAX_CELL)),
          )
          .filter((row) => row.some(Boolean));
        return columns.length > 0 && rows.length > 0
          ? [{ kind, title: text(block['title'], MAX_TITLE), columns, rows }]
          : [];
      }
      return [];
    });
  if (blocks.length === 0)
    return {
      error: `A view needs at least one block with something in it. The kinds are: ${BLOCK_KINDS.join(', ')}.`,
    };
  const asked = input['place'];
  const place: Place =
    asked === 'chat' || asked === 'panel'
      ? asked
      : blocks.some((block) => block.kind === 'list') &&
          !blocks.some((block) => block.kind === 'route' || block.kind === 'routes')
        ? 'chat'
        : 'panel';
  return { view: { title: text(input['title'], MAX_TITLE) || 'View', place, blocks } };
}

const same = (a: number, b: number): boolean =>
  Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

export function ungroundedInView(
  view: AskedView,
  given: readonly number[],
): { where: string; value: number }[] {
  const isGiven = (n: number): boolean => given.some((g) => same(g, n));
  const figure = (where: string, written: string): { where: string; value: number }[] =>
    numbersIn(written)
      .filter((n) => !isGiven(n))
      .map((value) => ({ where, value }));
  const prose = (where: string, written: string): { where: string; value: number }[] =>
    numbersIn(written)
      .filter((n) => !isGiven(n) && !(Number.isInteger(n) && n >= 0 && n <= SMALL_COUNT))
      .map((value) => ({ where, value }));
  return [
    ...prose('the title', view.title),
    ...view.blocks.flatMap((block, index) => {
      const at = `block ${index + 1} (${block.kind})`;
      if (block.kind === 'text' || block.kind === 'callout') return prose(at, block.text);
      if (block.kind === 'metrics')
        return block.items.flatMap((item) => [
          ...prose(at, item.label),
          ...figure(at, item.value),
          ...prose(at, item.note),
        ]);
      if (block.kind === 'bars')
        return [
          ...prose(at, block.title),
          ...block.items.flatMap((item) => [
            ...prose(at, item.label),
            ...figure(at, item.value),
          ]),
        ];
      if (block.kind === 'table')
        return [
          ...prose(at, block.title),
          ...block.columns.flatMap((column) => prose(at, column)),
          ...block.rows.flatMap((row) => row.flatMap((cell) => figure(at, cell))),
        ];
      if (block.kind === 'list')
        return [
          ...prose(at, block.title),
          ...block.entries.flatMap((entry) => [
            ...prose(at, entry.title),
            ...prose(at, entry.text),
            ...prose(at, entry.tag),
            ...figure(at, entry.value),
          ]),
        ];
      return [];
    }),
  ];
}

export function barsFrom(
  items: readonly { label: string; value: string }[],
): { items: Bar[] } | { error: string } {
  const sized = items.map((item) => ({ ...item, size: numbersIn(item.value)[0] }));
  const none = sized.find((item) => item.size === undefined);
  if (none)
    return {
      error: `The bar "${none.label}" has no figure in "${none.value}": a bar's value is one figure as a tool wrote it.`,
    };
  const largest = Math.max(...sized.map((item) => Math.abs(item.size ?? 0)));
  if (!(largest > 0)) return { error: 'Bars need at least one figure above zero.' };
  return {
    items: sized.map(({ label, value, size }) => ({
      label,
      value,
      share: Math.abs(size ?? 0) / largest,
    })),
  };
}
