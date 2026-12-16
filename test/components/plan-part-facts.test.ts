import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PlanPartFacts } from '@/components/features/intake/PlanPartFacts';
import type { DrawingTolerance } from '@/lib/api/drawing-readings';
import type { PlanPart } from '@/lib/intake/plan';

const tolerance = (stated: string, over: Partial<DrawingTolerance> = {}): DrawingTolerance =>
  ({ kind: 'size', stated, characteristic: null, nominalMm: null, diameter: false, bandMm: null, fit: null, count: 1, unsure: false, ...over });

// A made-up bracket read from a drawing: two clear tolerances, one to check, and one point the reader was unsure of.
const PART = {
  file: 'bracket.pdf', name: 'Bracket', partNumber: 'B-1', quantity: 2, grade: null, processGroup: 'Stock Machining', processReason: 'A milled block with tapped holes.',
  shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 }, holes: [{ diameterMm: 6, depthMm: null, count: 4, thread: null }],
  materialRead: null, tolerances: [tolerance('Ø6 H7', { count: 4 }), tolerance('12 ±0.05'), tolerance('⏥ 0.02', { unsure: true })],
  generalTolerance: 'ISO 2768-mK', unsure: ['The depth of the pocket is not dimensioned.'],
} as unknown as PlanPart;

const html = (over: Partial<PlanPart> = {}) => renderToStaticMarkup(createElement(PlanPartFacts, { part: { ...PART, ...over } }));
const text = (markup: string) => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const fold = (markup: string, testId: string) => { const at = markup.indexOf(`data-testid="${testId}"`); return at < 0 ? '' : markup.slice(at, markup.indexOf('</details>', at)); };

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

  it('gives the tolerances as points under their count, one tolerance a point, folded until asked for', () => {
    const markup = html();
    const tolerances = fold(markup, 'plan-tolerances');
    expect(text(tolerances)).toContain('|Tolerances |2|');
    expect(tolerances).toContain('<li class="break-words">Ø6 H7 (×4)</li><li class="break-words">12 ±0.05</li>');
    expect(markup).not.toContain('<details open');
  });

  it('puts what is not clear in one list to check: the unclear tolerances, then the points of the reader', () => {
    const toCheck = fold(html(), 'plan-to-check');
    expect(text(toCheck)).toContain('|To check on the drawing |2|');
    expect(toCheck.indexOf('⏥ 0.02')).toBeGreaterThan(-1);
    expect(toCheck.indexOf('⏥ 0.02')).toBeLessThan(toCheck.indexOf('The depth of the pocket is not dimensioned.'));
  });

  it('has no list where there is nothing to list, and names the 3D model when there is one', () => {
    const markup = html({ tolerances: [], unsure: [], generalTolerance: null, model: 'bracket.step' });
    expect(markup).not.toContain('<details');
    expect(text(markup)).toContain('|3D model|bracket.step|');
    expect(text(markup)).not.toContain('General tolerance');
  });
});
