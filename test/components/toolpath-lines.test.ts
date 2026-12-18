import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { describe, expect, it } from 'vitest';

import { SELECTION_RENDER_ORDER, TOOLPATH_ORDER, toolpathLine } from '@/components/viewer/toolpath-lines';
import { TO_COME } from '@/lib/cam/path-legibility';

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

  it('draws the operation being cut over every other layer of the path, on a light band with a dark edge of its own', () => {
    const others = Object.entries(TOOLPATH_ORDER).filter(([name]) => !name.startsWith('active')).map(([, order]) => order);
    expect(TOOLPATH_ORDER.activeEdge).toBeGreaterThan(Math.max(...others));
    expect(TOOLPATH_ORDER.activeHalo).toBe(TOOLPATH_ORDER.activeEdge + 1);
    expect(TOOLPATH_ORDER.active).toBe(TOOLPATH_ORDER.activeHalo + 1);
    // The band is not one of the operations' own colours, nor the colour of the cuts to come.
    const source = readFileSync(join(process.cwd(), 'components/viewer/toolpath-lines.tsx'), 'utf8');
    const halo = /const ACTIVE_HALO_COLOUR = "(#[0-9a-f]{6})"/.exec(source)?.[1];
    const toCome: string = TO_COME.colour;
    const palette = readFileSync(join(process.cwd(), 'lib/cam/nc-programs.ts'), 'utf8');
    expect(halo).toMatch(/^#/);
    expect(toCome).toMatch(/^#/);
    expect(halo).not.toBe(toCome);
    for (const colour of [halo, toCome]) expect(palette).not.toContain(`'${colour ?? ''}'`);
  });

  it('draws a picked operation by the playback clock: its cuts to come under its cuts made, both above every other operation', () => {
    expect(TOOLPATH_ORDER.focusAll).toBeGreaterThan(TOOLPATH_ORDER.cutDone);
    expect(TOOLPATH_ORDER.focus).toBeGreaterThan(TOOLPATH_ORDER.focusAll);
    expect(TOOLPATH_ORDER.focusAllCasing).toBe(TOOLPATH_ORDER.focusAll - 1);
    // The picked operation's made cuts are counted from the clock every frame, as every other layer that grows with the playback is.
    const source = readFileSync(join(process.cwd(), 'components/viewer/toolpath-lines.tsx'), 'utf8');
    expect(source).toContain('focused.done.geometry.instanceCount = segmentsDone(focused.ends, t)');
    // The operation's colour is the line's own in every state: nothing but the operation chooses it.
    expect(source.match(/operationColour\(/g)?.length).toBe(3);
  });

  it("marks where a wire EDM threads its wire above the cuts made and below a picked operation, on an edge of its own", () => {
    expect(TOOLPATH_ORDER.thread).toBeGreaterThan(TOOLPATH_ORDER.cutDone);
    expect(TOOLPATH_ORDER.thread).toBeLessThan(TOOLPATH_ORDER.focusAllCasing);
    expect(TOOLPATH_ORDER.threadCasing).toBeGreaterThan(TOOLPATH_ORDER.cutDone);
    expect(TOOLPATH_ORDER.threadCasing).toBeLessThan(TOOLPATH_ORDER.thread);
    const source = readFileSync(join(process.cwd(), 'components/viewer/toolpath-lines.tsx'), 'utf8');
    // A threading is no move: it is neither drawn as a cut nor as a rapid, and the wire is red only while it cuts.
    expect(source).toContain('if (run.kind === "thread") {');
    expect(source).toContain('const cutting = toolpath.runs[at.run]?.kind === "cut";');
    const colour = /const THREAD_COLOUR = "(#[0-9a-f]{6})"/.exec(source)?.[1];
    expect(colour).toMatch(/^#/);
    expect(colour).not.toBe('#e5e7eb');   // the rapid's
  });

  it('keeps a dashed line dashed', () => {
    const line = toolpathLine(segment(), 1.5, TOOLPATH_ORDER.rapidDone, { dashed: { dash: 1, gap: 0.5 } });
    expect(line.material.dashed).toBe(true);
    expect(line.material.dashSize).toBe(1);
    expect(line.material.gapSize).toBe(0.5);
    expect(line.renderOrder).toBe(TOOLPATH_ORDER.rapidDone);
  });
});
