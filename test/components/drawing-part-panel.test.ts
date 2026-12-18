import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  DrawingPartPanel,
  type DrawingTimedLine,
} from '@/components/features/manufacturing-intelligence/DrawingPartPanel';
import type { DrawingReadingView } from '@/lib/api/hooks/useDrawingReading';
import type { DrawingMeasure } from '@/lib/types/manufacturing';

const state = vi.hoisted((): { reading: unknown } => ({ reading: null }));
vi.mock('@/lib/api/hooks/useDrawingReading', () => ({
  useDrawingReading: () => ({ data: state.reading }),
}));
vi.mock('@/lib/api/hooks/useBOMItems', () => ({
  usePatchScenarioOverrides: () => ({ isPending: false, mutate: vi.fn() }),
}));

const MEASURE: DrawingMeasure = {
  extractionVersion: 'dm_v6',
  shape: { kind: 'block' },
  volumeMm3: 968_000,
  surfaceAreaMm2: 72_400,
  sharpEdgeLengthMm: 1640,
  box: { lengthMm: 200, widthMm: 100, heightMm: 50 },
  holes: [],
  working: [
    { label: 'Block', formula: '200 × 100 × 50', value: 1_000_000, unit: 'mm³' },
    {
      label: 'Six faces',
      formula: '2 × (200×100 + 200×50 + 100×50)',
      value: 70_000,
      unit: 'mm²',
    },
    {
      label: '2 × Ø10 holes',
      formula: '− 2 × π/4 × 10² × 50',
      value: -7854,
      unit: 'mm³',
      source: 'Sheet 1, TOP VIEW',
    },
    { label: 'pocket (window)', formula: '− 60 × 40 × 10', value: -24_000, unit: 'mm³' },
  ],
  assumptions: ['The Ø10 holes are taken through the block.'],
  unmeasured: [
    { feature: 'A pocket (relief)', upToMm3: 50_000 },
    { feature: 'A groove (seal)', upToMm3: null },
  ],
  status: 'incomplete',
  volumeRangeMm3: { minMm3: null, maxMm3: 968_000 },
  checks: ['One feature may lie inside a larger one.'],
};
const LINES: DrawingTimedLine[] = [
  {
    process: '3 Axis Mill',
    operation: '3 Axis Mill',
    machineName: 'Mill - Small',
    cycleTimeMin: 12.5,
  },
  { process: 'Drilling', machineName: 'Mill - Small', cycleTimeMin: 0.5 },
  { process: 'Tooling', machineName: null, cycleTimeMin: 0 },
];
const READING: DrawingReadingView = {
  source: 'part',
  tolerances: [],
  generalTolerance: '±0.1',
  holes: [{ diameterMm: 10, count: 2, depthMm: null, thread: null }],
  unsure: [],
  notes: [],
  material: null,
  finish: null,
  readAt: null,
};

const html = (
  over: Partial<Parameters<typeof DrawingPartPanel>[0]> = {},
  reading: DrawingReadingView | null = READING,
) => {
  state.reading = reading;
  return renderToStaticMarkup(
    createElement(DrawingPartPanel, {
      itemId: 'item',
      measure: MEASURE,
      lines: LINES,
      densityKgM3: 2700,
      materialName: 'AL 6061',
      enteredWeightKg: null,
      ...over,
    }),
  );
};
const block = (markup: string, testId: string) => {
  const from = markup.indexOf(`data-testid="${testId}"`);
  const end = markup.indexOf('</section>', from);
  return markup
    .slice(from, end)
    .replace(/<[^>]+>/g, '|')
    .replace(/\|+/g, '|');
};

describe('the Drawing tab of a part that has only a drawing', () => {
  it('lists the cycle time of each timed operation with its machine, and their total', () => {
    const cycle = block(html(), 'drawing-cycle-time');
    expect(cycle).toContain('|3 Axis Mill|Mill - Small|12.5 min|');
    expect(cycle).toContain('|Drilling|Mill - Small|30.0 s|');
    expect(cycle).toContain('|13.0 min|');
    expect(cycle).not.toContain('Tooling');
  });

  it('says so when no operation is timed yet', () => {
    expect(block(html({ lines: [] }), 'drawing-cycle-time')).toContain('Not timed yet.');
  });

  it('lists each cut with what it takes out, and each feature that could not be sized', () => {
    const features = block(html(), 'drawing-features');
    expect(features).toContain('|2 not measured|');
    expect(features).toContain('|2 × Ø10 holes|7,854 mm³|');
    expect(features).toContain('|pocket (window)|24,000 mm³|');
    expect(features).toContain('|A pocket (relief)|≤ 50,000 mm³|');
    expect(features).toContain('|A groove (seal)|not sized|');
    expect(features).not.toContain('Six faces');
  });

  it('gives the geometry as figures, with the checks, notes and working folded', () => {
    const markup = html();
    const geometry = block(markup, 'drawing-geometry');
    expect(geometry).toContain('|Volume|9,68,000 mm³|');
    expect(geometry).toContain('|Range|not known – 9,68,000 mm³|');
    expect(geometry).toContain(
      '2 not measured · 1 could remove up to 50,000 mm³ (5%) · 1 unbounded',
    );
    expect(geometry).toContain('|Mass|2.614 kg|');
    expect(geometry).toContain('|Checks (1)|');
    expect(geometry).toContain('|Notes (2)|');
    expect(geometry).toContain('|Working (4)|');
    expect(markup).not.toContain('<details open');
  });

  it('shows the tolerances and holes read from the drawing, and nothing for a drawing not read', () => {
    expect(block(html(), 'drawing-gdt')).toContain('|General tolerance|±0.1|');
    expect(html({}, null)).not.toContain('data-testid="drawing-gdt"');
  });

  it('has no geometry or features for a part whose drawing is not measured yet', () => {
    const markup = html({ measure: undefined });
    expect(markup).not.toContain('data-testid="drawing-geometry"');
    expect(markup).not.toContain('data-testid="drawing-features"');
    expect(markup).toContain('data-testid="drawing-cycle-time"');
  });

  it('does not say "not timed" while the cost is still being worked out', () => {
    const cycle = html({ lines: [], timing: true });
    expect(cycle).toContain('aria-busy="true"');
    expect(cycle).not.toContain('Not timed yet.');
  });

  it('names the columns of each table for a screen reader, and each block as a region', () => {
    const markup = html();
    expect(markup).toContain(
      '<caption class="sr-only">Cycle time by operation</caption>',
    );
    expect(markup).toContain(
      '<th scope="col">Operation</th><th scope="col">Machine</th><th scope="col">Time</th>',
    );
    expect(markup).toContain('<th scope="col">Feature</th><th scope="col">Volume</th>');
    expect(markup).toContain('aria-label="Cycle time"');
  });

  it('does not use the low-contrast amber for small text', () => {
    expect(html()).not.toContain('text-amber-600');
  });
});
