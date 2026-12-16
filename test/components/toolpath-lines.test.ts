import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { describe, expect, it } from 'vitest';

import { SELECTION_RENDER_ORDER, TOOLPATH_ORDER, toolpathLine } from '@/components/viewer/toolpath-lines';

const segment = () => {
  const g = new LineSegmentsGeometry();
  g.setPositions([0, 0, 0, 10, 0, 0]);
  return g;
};

describe('the toolpath over a selection of the model', () => {
  it('draws every layer in the see-through pass with no depth test, solid or not: a solid line is drawn before the selection and is painted over by it', () => {
    for (const opacity of [undefined, 1, 0.35]) {
      const line = toolpathLine(segment(), 3, TOOLPATH_ORDER.cutDone, opacity === undefined ? {} : { opacity });
      expect(line.material.transparent).toBe(true);
      expect(line.material.depthTest).toBe(false);
      expect(line.material.opacity).toBe(opacity ?? 1);
    }
  });

  it('draws every layer above the selection', () => {
    for (const order of Object.values(TOOLPATH_ORDER)) expect(order).toBeGreaterThan(SELECTION_RENDER_ORDER);
    // The selection's own order, as the viewer draws it: no layer of the model's highlights is at or above the path's lowest.
    const viewer = readFileSync(join(process.cwd(), 'components/ui/edrawings-viewer.tsx'), 'utf8');
    const lowest = Math.min(...Object.values(TOOLPATH_ORDER));
    const highlights = [...viewer.matchAll(/renderOrder=\{(\d+)\}/g)].map(m => Number(m[1]));
    expect(highlights.length).toBeGreaterThan(0);
    expect(highlights).toContain(SELECTION_RENDER_ORDER);
    expect(Math.max(...highlights)).toBeLessThan(lowest);
  });

  it('puts a dark edge just under each bright line, so a cut in the colour of the selected face is still told from it', () => {
    expect(TOOLPATH_ORDER.cutCasing).toBe(TOOLPATH_ORDER.cutDone - 1);
    // The path still to come has one too, fainter: found on a selection of any colour, and still standing back.
    expect(TOOLPATH_ORDER.cutAllCasing).toBe(TOOLPATH_ORDER.cutAll - 1);
    expect(TOOLPATH_ORDER.rapidCasing).toBe(TOOLPATH_ORDER.rapidDone - 1);
    expect(TOOLPATH_ORDER.focusCasing).toBe(TOOLPATH_ORDER.focus - 1);
    // The edge is not one of the operations' own colours.
    const source = readFileSync(join(process.cwd(), 'components/viewer/toolpath-lines.tsx'), 'utf8');
    const casing = /const CASING_COLOUR = "(#[0-9a-f]{6})"/.exec(source)?.[1];
    const palette = readFileSync(join(process.cwd(), 'lib/cam/nc-programs.ts'), 'utf8');
    expect(casing).toMatch(/^#/);
    expect(palette).not.toContain(`'${casing ?? ''}'`);
  });

  it('keeps a dashed line dashed', () => {
    const line = toolpathLine(segment(), 1.5, TOOLPATH_ORDER.rapidDone, { dashed: { dash: 1, gap: 0.5 } });
    expect(line.material.dashed).toBe(true);
    expect(line.material.dashSize).toBe(1);
    expect(line.material.gapSize).toBe(0.5);
    expect(line.renderOrder).toBe(TOOLPATH_ORDER.rapidDone);
  });
});
