/**
 * A view the chat beside a part puts in the panel beside it: what the panel shows is composed by the chat for the question at hand,
 * not laid out in advance. A view is a title and a few blocks, drawn by the page as data (text, tiles, a table, bars), never as HTML,
 * so nothing in it can run.
 *
 * Two kinds of block keep it true to the cost engines:
 *  - a block the application fills: the chat only names it (one route of the part in full, or all its routes side by side), and the
 *    figures are read from the engines' own route comparison (route-cost.ts);
 *  - a block the chat writes (text, a callout, tiles, a table, bars): every number in it must be one a tool returned in the turn or
 *    the person wrote, or the view is refused. The chat arranges figures; it never makes one.
 *
 * Pure: no engine, no database.
 */
import { numbersIn } from './studio-turn';

import type { RouteCost } from './route-cost';
import type Anthropic from '@anthropic-ai/sdk';

export const SHOW_VIEW = 'show_view';

export const MAX_BLOCKS = 8;
const MAX_TITLE = 80, MAX_TEXT = 1200, MAX_CALLOUT = 400, MAX_ITEMS = 12, MAX_LABEL = 60, MAX_VALUE = 60, MAX_NOTE = 120, MAX_COLUMNS = 6, MAX_ROWS = 30, MAX_CELL = 120;
/** Whole numbers a sentence may hold without a source: a count or an ordinal ("3 Axis Mill", "2 setups", "the 5 operations"). */
const SMALL_COUNT = 12;

export type Tone = 'info' | 'warning' | 'success';
/** A block the chat writes. */
export type WrittenBlock =
  | { kind: 'text'; text: string }
  | { kind: 'callout'; tone: Tone; text: string }
  | { kind: 'metrics'; items: { label: string; value: string; note: string }[] }
  | { kind: 'table'; title: string; columns: string[]; rows: string[][] }
  | { kind: 'bars'; title: string; items: { label: string; value: string }[] };
/** What the chat asks for: its own blocks, and the application's by name. `route` is a route's id or its name. */
export type AskedBlock = WrittenBlock | { kind: 'route'; route: string } | { kind: 'routes' };
export interface AskedView { title: string; blocks: AskedBlock[] }

/** A bar as the page draws it: its figure as written, and its length as a share of the longest (0 to 1). */
export interface Bar { label: string; value: string; share: number }
/** A block as the page draws it. Money of the application's blocks is in `currency`, written with `symbol`. */
export type ViewBlock =
  | Exclude<WrittenBlock, { kind: 'bars' }>
  | { kind: 'bars'; title: string; items: Bar[] }
  | { kind: 'route'; currency: string; symbol: string; route: RouteCost }
  | { kind: 'routes'; currency: string; symbol: string; routes: RouteCost[] };
export interface StudioView {
  title: string;
  blocks: ViewBlock[];
  /** The revision of the part's applied cost the view was made at: the part costed again since, its figures are of before. */
  revision: number;
}

const BLOCK_KINDS = ['text', 'callout', 'metrics', 'table', 'bars', 'route', 'routes'] as const;

// Order and text are part of the request's cached prefix: change deliberately.
export const SHOW_VIEW_TOOL: Anthropic.Tool = {
  name: SHOW_VIEW,
  description:
    "Put a view in the panel beside the chat: you compose what the person sees there for the question at hand. A view is a title and up to 8 blocks, top to bottom. Blocks the application fills from the cost engines (you only name them): 'route' with `route` (a route's id or name) shows that route in full: whether it can make the part and why not, its cost per part, cycle, every operation, its tooling; 'routes' shows all the part's routes side by side. Blocks you write: 'text' (`text`), 'callout' (`tone` info, warning or success, and `text`), 'metrics' (`items` of label, value and an optional note: the few figures that answer the question), 'table' (`columns` and `rows` of text, an optional `title`), 'bars' (`items` of label and value: a comparison, each value one figure as a tool wrote it). Every number you write in a block must be one a tool returned in this turn, written as the tool wrote it (money with its sign): a view with any other number is refused. Use it when the answer is more than a sentence: a comparison, a route, a breakdown, reference data. It changes nothing of the part.",
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: `What the view is, in a few words (at most ${MAX_TITLE} characters).` },
      blocks: {
        type: 'array', maxItems: MAX_BLOCKS,
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: [...BLOCK_KINDS] },
            route: { type: 'string', description: "For 'route': the route's id or name, as get_routes gives it." },
            text: { type: 'string', description: "For 'text' and 'callout'." },
            tone: { type: 'string', enum: ['info', 'warning', 'success'], description: "For 'callout'." },
            title: { type: 'string', description: "For 'table' and 'bars': what it is." },
            items: {
              type: 'array', maxItems: MAX_ITEMS, description: "For 'metrics' and 'bars'.",
              items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' }, note: { type: 'string' } }, required: ['label', 'value'] },
            },
            columns: { type: 'array', maxItems: MAX_COLUMNS, items: { type: 'string' }, description: "For 'table'." },
            rows: { type: 'array', maxItems: MAX_ROWS, items: { type: 'array', items: { type: 'string' } }, description: "For 'table'." },
          },
          required: ['kind'],
        },
      },
    },
    required: ['title', 'blocks'],
  },
};

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/[ \t]+/g, ' ').trim().slice(0, max) : '');
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? value as Record<string, unknown> : {});

/**
 * The view the chat asked for, cut to what the page draws, or why it is none. A block that holds nothing is left out; a view of no
 * blocks is refused, so the panel never turns to an empty page.
 */
export function viewFrom(raw: unknown): { view: AskedView } | { error: string } {
  const input = record(raw);
  const blocks = (Array.isArray(input['blocks']) ? input['blocks'] : []).slice(0, MAX_BLOCKS).flatMap((asked: unknown): AskedBlock[] => {
    const block = record(asked), kind = block['kind'];
    if (kind === 'routes') return [{ kind }];
    if (kind === 'route') { const route = text(block['route'], 120); return route ? [{ kind, route }] : []; }
    if (kind === 'text') { const words = text(block['text'], MAX_TEXT); return words ? [{ kind, text: words }] : []; }
    if (kind === 'callout') {
      const words = text(block['text'], MAX_CALLOUT), tone = block['tone'];
      return words ? [{ kind, tone: tone === 'warning' || tone === 'success' ? tone : 'info', text: words }] : [];
    }
    const items = (Array.isArray(block['items']) ? block['items'] : []).slice(0, MAX_ITEMS).map(record)
      .map(item => ({ label: text(item['label'], MAX_LABEL), value: text(item['value'], MAX_VALUE), note: text(item['note'], MAX_NOTE) })).filter(item => item.label !== '' && item.value !== '');
    if (kind === 'metrics') return items.length > 0 ? [{ kind, items }] : [];
    if (kind === 'bars') return items.length > 0 ? [{ kind, title: text(block['title'], MAX_TITLE), items: items.map(({ label, value }) => ({ label, value })) }] : [];
    if (kind === 'table') {
      const columns = (Array.isArray(block['columns']) ? block['columns'] : []).slice(0, MAX_COLUMNS).map(c => text(c, MAX_CELL));
      const rows = (Array.isArray(block['rows']) ? block['rows'] : []).slice(0, MAX_ROWS)
        .map(row => (Array.isArray(row) ? row : []).slice(0, columns.length).map(cell => text(cell, MAX_CELL))).filter(row => row.some(Boolean));
      return columns.length > 0 && rows.length > 0 ? [{ kind, title: text(block['title'], MAX_TITLE), columns, rows }] : [];
    }
    return [];
  });
  if (blocks.length === 0) return { error: `A view needs at least one block with something in it. The kinds are: ${BLOCK_KINDS.join(', ')}.` };
  return { view: { title: text(input['title'], MAX_TITLE) || 'View', blocks } };
}

const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * The numbers of a view's written blocks that no tool returned and the person did not write, each with where it stands. A figure (a
 * tile's value, a table's cell, a bar) must be a given number whatever its size; a sentence, a label or a heading may also hold a
 * small whole number, which is a count or part of a name, not a figure.
 */
export function ungroundedInView(view: AskedView, given: readonly number[]): { where: string; value: number }[] {
  const isGiven = (n: number): boolean => given.some(g => same(g, n));
  const figure = (where: string, written: string): { where: string; value: number }[] => numbersIn(written).filter(n => !isGiven(n)).map(value => ({ where, value }));
  const prose = (where: string, written: string): { where: string; value: number }[] =>
    numbersIn(written).filter(n => !isGiven(n) && !(Number.isInteger(n) && n >= 0 && n <= SMALL_COUNT)).map(value => ({ where, value }));
  return [
    ...prose('the title', view.title),
    ...view.blocks.flatMap((block, index) => {
      const at = `block ${index + 1} (${block.kind})`;
      if (block.kind === 'text' || block.kind === 'callout') return prose(at, block.text);
      if (block.kind === 'metrics') return block.items.flatMap(item => [...prose(at, item.label), ...figure(at, item.value), ...prose(at, item.note)]);
      if (block.kind === 'bars') return [...prose(at, block.title), ...block.items.flatMap(item => [...prose(at, item.label), ...figure(at, item.value)])];
      if (block.kind === 'table') return [...prose(at, block.title), ...block.columns.flatMap(column => prose(at, column)), ...block.rows.flatMap(row => row.flatMap(cell => figure(at, cell)))];
      return [];
    }),
  ];
}

/** Bars as the page draws them: each one's length is its figure's share of the largest. A bar with no figure, or none above zero, cannot be drawn. */
export function barsFrom(items: readonly { label: string; value: string }[]): { items: Bar[] } | { error: string } {
  const sized = items.map(item => ({ ...item, size: numbersIn(item.value)[0] }));
  const none = sized.find(item => item.size === undefined);
  if (none) return { error: `The bar "${none.label}" has no figure in "${none.value}": a bar's value is one figure as a tool wrote it.` };
  const largest = Math.max(...sized.map(item => Math.abs(item.size ?? 0)));
  if (!(largest > 0)) return { error: 'Bars need at least one figure above zero.' };
  return { items: sized.map(({ label, value, size }) => ({ label, value, share: Math.abs(size ?? 0) / largest })) };
}
