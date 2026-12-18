import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { OPERATION_COLOURS } from '@/lib/cam/nc-programs';
import { LEAST_CONTRAST, SELECTION_OPACITY_UNDER_PATH, TO_COME, contrast, luminance, over, pathStandsOut } from '@/lib/cam/path-legibility';

/** The model as the viewer draws it, and the colours it puts on the model's faces: a selection, a hover, a group, a part picked in the BOM. */
const MODEL = '#9b9bb4';
const SELECTION = '#f97316';
const FILLS = [SELECTION, '#00ff88', '#ffaa00', '#d97706', ...OPERATION_COLOURS];

/** Everything a path can lie on: the bare model, a white or a dark page, and each fill at each opacity the viewer draws one. */
const UNDER = [
  MODEL, '#ffffff', '#0f172a', '#000000',
  ...FILLS.flatMap((fill) => [0.4, SELECTION_OPACITY_UNDER_PATH, 0.55, 0.65, 0.95, 1].map((opacity) => over(fill, opacity, MODEL))),
];

describe('the path still to come can be seen on any colour', () => {
  it('stands out from every colour the viewer puts under it: the bare model, a page, a selected or highlighted face', () => {
    for (const under of UNDER) expect(pathStandsOut(TO_COME, under)).toBeGreaterThanOrEqual(LEAST_CONTRAST);
  });

  it('the one faint grey it was drawn in could not be seen on a selected face (what this replaces)', () => {
    const before = { colour: '#94a3b8', opacity: 0.3, edgeColour: '#0f172a', edgeOpacity: 0.4 };
    // A selected face as it was filled, 95% orange: the old line was within a hair of the fill's own colour.
    expect(pathStandsOut(before, over(SELECTION, 0.95, MODEL))).toBeLessThan(LEAST_CONTRAST);
    expect(pathStandsOut(TO_COME, over(SELECTION, 0.95, MODEL))).toBeGreaterThan(4);
  });

  it('is a light core on a dark edge: the two tones are what carry it across colours', () => {
    expect(luminance(TO_COME.colour)).toBeGreaterThan(0.7);
    expect(luminance(TO_COME.edgeColour)).toBeLessThan(0.02);
    expect(TO_COME.edgePx).toBeGreaterThan(0);
  });

  it('measures contrast as WCAG does', () => {
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#777777')).toBe(1);
    expect(over('#ffffff', 0.5, '#000000')).toEqual([127.5, 127.5, 127.5]);
  });
});

describe('a selected face steps back while a path is shown', () => {
  const viewer = readFileSync(join(process.cwd(), 'components/ui/edrawings-viewer.tsx'), 'utf8');
  const lines = readFileSync(join(process.cwd(), 'components/viewer/toolpath-lines.tsx'), 'utf8');

  it('its fill is drawn at the stepped-back opacity only when the viewer has a toolpath', () => {
    expect(viewer).toContain('{...(toolpathOverlay ? { fillOpacity: SELECTION_OPACITY_UNDER_PATH } : {})}');
    expect(viewer).toContain('fillOpacity = 0.95');
    expect(SELECTION_OPACITY_UNDER_PATH).toBeLessThan(0.95);
    // Still a fill a person finds: no fainter than the viewer's own hover highlight (0.4).
    expect(SELECTION_OPACITY_UNDER_PATH).toBeGreaterThanOrEqual(0.4);
  });

  it('the path is styled by the path, not by the selection: the lines take the held style and no colour of the viewer', () => {
    expect(lines).toContain('colour: TO_COME.colour, opacity: TO_COME.opacity');
    expect(lines).toContain('TO_COME.edgeOpacity, TO_COME.edgePx, TO_COME.edgeColour');
    expect(lines).not.toContain(SELECTION);
  });
});
