import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  PlanPartFacts,
  tightestFirst,
  toleranceRow,
} from '@/components/features/intake/PlanPartFacts';
import type { DrawingTolerance } from '@/lib/api/drawing-readings';
import type { PlanPart } from '@/lib/intake/plan';

const tolerance = (
  stated: string,
  over: Partial<DrawingTolerance> = {},
): DrawingTolerance => ({
  kind: 'size',
  stated,
  characteristic: null,
  nominalMm: null,
  diameter: false,
  bandMm: null,
  fit: null,
  count: 1,
  unsure: false,
  ...over,
});

const PART = {
  file: 'bracket.pdf',
  name: 'Bracket',
  partNumber: 'B-1',
  quantity: 2,
  grade: null,
  processGroup: 'Stock Machining',
  processReason: 'A milled block with tapped holes.',
  shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
  holes: [{ diameterMm: 6, depthMm: null, count: 4, thread: null }],
  materialRead: null,
  tolerances: [
    tolerance('Ø6 H7', { count: 4, nominalMm: 6, diameter: true, fit: 'H7' }),
    tolerance('12 ±0.05', { nominalMm: 12, bandMm: 0.1 }),
    tolerance('⏥ 0.02', {
      kind: 'geometric',
      characteristic: 'flatness',
      bandMm: 0.02,
      unsure: true,
    }),
    tolerance('⌖ Ø.001 A', {
      kind: 'geometric',
      characteristic: 'position',
      nominalMm: 60.36,
      diameter: true,
      bandMm: 0.0254,
      count: 2,
    }),
  ],
  generalTolerance: 'ISO 2768-mK',
  unsure: ['The depth of the pocket is not dimensioned.'],
} as unknown as PlanPart;

const html = (over: Partial<PlanPart> = {}) =>
  renderToStaticMarkup(createElement(PlanPartFacts, { part: { ...PART, ...over } }));
const text = (markup: string) => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const fold = (markup: string, testId: string) => {
  const at = markup.indexOf(`data-testid="${testId}"`);
  return at < 0 ? '' : markup.slice(at, markup.indexOf('</details>', at));
};

describe('what was read of a part of the plan', () => {
  it('lists the short facts by name, in plain words', () => {
    const facts = text(html());
    expect(facts).toContain('|Drawing|bracket.pdf|');
    expect(facts).toContain('|3D model|None|');
    expect(facts).toContain('|Size|Block 120 × 60 × 12 mm, 4 holes|');
    expect(facts).toContain('|Material on the drawing|Not stated|');
    expect(facts).toContain('|Quantity|2|');
    expect(facts).toContain('|General tolerance|ISO 2768-mK|');
    expect(facts).toContain('|Why this process|A milled block with tapped holes.|');
    expect(facts).not.toContain('no CAD file was added');
  });

  it('reads a tolerance in words and millimetres: what it controls, the size it is on, the band and how many', () => {
    expect(
      toleranceRow(
        tolerance('⌖ Ø.001 A', {
          kind: 'geometric',
          characteristic: 'position',
          nominalMm: 60.36,
          diameter: true,
          bandMm: 0.0254,
          count: 2,
        }),
      ),
    ).toEqual({ controls: 'Position', on: 'Ø60.36 mm', within: '0.025 mm', count: 2 });
    expect(
      toleranceRow(
        tolerance('Ø6 H7', { nominalMm: 6, diameter: true, fit: 'H7', count: 4 }),
      ),
    ).toEqual({ controls: 'Size', on: 'Ø6 mm', within: 'H7', count: 4 });
    expect(
      toleranceRow(
        tolerance('⏥ 0.02', {
          kind: 'geometric',
          characteristic: 'flatness',
          bandMm: 0.02,
        }),
      ),
    ).toEqual({ controls: 'Flatness', on: '', within: '0.02 mm', count: 1 });
  });

  it('puts the tightest tolerance first, and one with no band last', () => {
    expect(tightestFirst(PART.tolerances ?? []).map((t) => t.stated)).toEqual([
      '⏥ 0.02',
      '⌖ Ø.001 A',
      '12 ±0.05',
      'Ø6 H7',
    ]);
  });

  it('gives the tolerances as a table under their count and the tightest band, folded, with no symbol of the drawing in view', () => {
    const markup = html();
    const tolerances = fold(markup, 'plan-tolerances');
    expect(text(tolerances)).toContain('|Tolerances |4 · tightest 0.02 mm|');
    expect(text(tolerances)).toContain('|Controls|On|Within|Features|');
    expect(text(tolerances)).toContain('|Flatness|check|0.02 mm|1|');
    expect(text(tolerances)).toContain('|Position|Ø60.36 mm|0.025 mm|2|');
    expect(text(tolerances)).not.toContain('⌖');
    expect(tolerances).toContain('title="⌖ Ø.001 A"');
    expect(markup).not.toContain('<details open');
  });

  it("gives the reader's notes in full, in two lists: what the drawing does not give, then how it was read", () => {
    const toCheck = fold(
      html({
        unsure: [
          'The depth of the pocket is not dimensioned. It is taken as through.',
          'The bore is read as drilled from the back.',
        ],
      }),
      'plan-to-check',
    );
    expect(text(toCheck)).toContain('|To check on the drawing |2|');
    expect(text(toCheck)).toContain(
      '|Not given on the drawing |1|The depth of the pocket is not dimensioned. It is taken as through.|',
    );
    expect(text(toCheck)).toContain(
      '|How it was read |1|The bore is read as drilled from the back.|',
    );
    expect(toCheck).not.toContain('>more<');
  });

  it('has no list where there is nothing to list, and names the 3D model when there is one', () => {
    const markup = html({
      tolerances: [],
      unsure: [],
      generalTolerance: null,
      model: 'bracket.step',
    });
    expect(markup).not.toContain('<details');
    expect(text(markup)).toContain('|3D model|bracket.step|');
    expect(text(markup)).not.toContain('General tolerance');
  });
});
