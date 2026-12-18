import type Anthropic from '@anthropic-ai/sdk';

export interface AskReport {
  title: string;
  sections: {
    heading: string;
    paragraphs: string[];
    table?: { columns: string[]; rows: string[][] };
  }[];
  sources: { title: string; url: string }[];
}

export const WRITE_REPORT = 'write_report';
export const MAX_REPORT_SECTIONS = 12;
const MAX_PARAGRAPHS = 8,
  MAX_COLUMNS = 6,
  MAX_ROWS = 30,
  MAX_SOURCES = 10;
const MAX_TITLE = 120,
  MAX_HEADING = 80,
  MAX_PARAGRAPH = 1200,
  MAX_CELL = 240;

export const WRITE_REPORT_TOOL: Anthropic.Tool = {
  name: WRITE_REPORT,
  description:
    'Write a report the person opens beside the chat and can copy or download: a design-for-manufacturing review, or a tooling and fixture plan for the parts. Use it when the answer is a plan or a review of several parts or sections, or when they ask for a report. Put the facts and the plan in it, and keep your reply short: after the report is written, say in two or three spoken sentences what is in it. Give each section a heading, short paragraphs, and a table where rows of parts or items read better (for example part, how it is held, tools, approximate cost with its source). Plain text only. Put the pages you took figures from in sources. Write it once, complete.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: `At most ${MAX_TITLE} characters.` },
      sections: {
        type: 'array',
        maxItems: MAX_REPORT_SECTIONS,
        items: {
          type: 'object',
          properties: {
            heading: { type: 'string' },
            paragraphs: {
              type: 'array',
              items: { type: 'string' },
              maxItems: MAX_PARAGRAPHS,
            },
            table: {
              type: 'object',
              properties: {
                columns: {
                  type: 'array',
                  items: { type: 'string' },
                  maxItems: MAX_COLUMNS,
                },
                rows: {
                  type: 'array',
                  items: { type: 'array', items: { type: 'string' } },
                  maxItems: MAX_ROWS,
                },
              },
              required: ['columns', 'rows'],
            },
          },
          required: ['heading', 'paragraphs'],
        },
      },
      sources: {
        type: 'array',
        maxItems: MAX_SOURCES,
        items: {
          type: 'object',
          properties: { title: { type: 'string' }, url: { type: 'string' } },
          required: ['title', 'url'],
        },
      },
    },
    required: ['title', 'sections'],
  },
};

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

export function reportFrom(raw: unknown): AskReport | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const input = raw as Record<string, unknown>;
  const sections = (Array.isArray(input.sections) ? input.sections : [])
    .slice(0, MAX_REPORT_SECTIONS)
    .flatMap((section: unknown) => {
      const s = (
        typeof section === 'object' && section !== null ? section : {}
      ) as Record<string, unknown>;
      const paragraphs = (Array.isArray(s.paragraphs) ? s.paragraphs : [])
        .slice(0, MAX_PARAGRAPHS)
        .map((p) => text(p, MAX_PARAGRAPH))
        .filter(Boolean);
      const t = (typeof s.table === 'object' && s.table !== null ? s.table : null) as {
        columns?: unknown;
        rows?: unknown;
      } | null;
      const columns = (Array.isArray(t?.columns) ? t.columns : [])
        .slice(0, MAX_COLUMNS)
        .map((c) => text(c, MAX_CELL));
      const rows = (Array.isArray(t?.rows) ? t.rows : [])
        .slice(0, MAX_ROWS)
        .map((row) =>
          (Array.isArray(row) ? row : [])
            .slice(0, columns.length)
            .map((cell) => text(cell, MAX_CELL)),
        )
        .filter((row) => row.some(Boolean));
      const heading = text(s.heading, MAX_HEADING);
      if (!heading && paragraphs.length === 0 && rows.length === 0) return [];
      return [
        {
          heading,
          paragraphs,
          ...(columns.length > 0 && rows.length > 0 ? { table: { columns, rows } } : {}),
        },
      ];
    });
  if (sections.length === 0) return null;
  const sources = (Array.isArray(input.sources) ? input.sources : [])
    .slice(0, MAX_SOURCES)
    .flatMap((source: unknown) => {
      const s = (typeof source === 'object' && source !== null ? source : {}) as Record<
        string,
        unknown
      >;
      const url = text(s.url, 500);
      return /^https:\/\/[^\s]+$/i.test(url)
        ? [{ title: text(s.title, MAX_CELL) || url, url }]
        : [];
    });
  return { title: text(input.title, MAX_TITLE) || 'Report', sections, sources };
}
