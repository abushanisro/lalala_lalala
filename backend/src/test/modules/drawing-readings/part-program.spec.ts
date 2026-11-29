import { readFileSync } from 'fs';
import { join } from 'path';

import { flatTopped, hollowBuilt, measuresAsStated, outerFormFrom, programFromForm, stageNotes, type OuterForm } from '../../../modules/drawing-readings/part-program';

import type { DrawingShape } from '../../../modules/drawing-readings/drawing-reading';

const NONE: OuterForm = { corners: null, top: null, topEdge: null, taper: null, open: null };
const shell = { kind: 'shell', lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 } as const;
const block = { kind: 'block', lengthMm: 250, widthMm: 120, heightMm: 90 } as const;

describe('outerFormFrom', () => {
  it('keeps each field that is one of its words, and drops the rest', () => {
    expect(outerFormFrom({ corners: 'very_rounded', top: 'domed', topEdge: 'rounded', taper: 'strong', open: 'bottom', radiusMm: 30 }))
      .toEqual({ corners: 'very_rounded', top: 'domed', topEdge: 'rounded', taper: 'strong', open: 'bottom' });
    expect(outerFormFrom({ corners: 'round-ish', top: 'domed', taper: 3 })).toEqual({ ...NONE, top: 'domed' });
  });

  it('is nothing when it says no more than a box open at the top', () => {
    for (const plain of [null, 'rounded', [], {}, NONE, { corners: 'sharp', top: 'flat', topEdge: 'sharp', taper: 'none', open: 'top' }]) expect(outerFormFrom(plain)).toBeNull();
    expect(outerFormFrom({ open: 'bottom' })).toEqual({ ...NONE, open: 'bottom' });   // a cover: the hollow is on the other side
  });
});

describe('programFromForm', () => {
  it('builds each look in proportion to the stated size, and lists every value it assumed', () => {
    const made = programFromForm(shell, { corners: 'very_rounded', top: 'domed', topEdge: 'rounded', taper: 'strong', open: 'bottom' });
    expect(made?.program).toEqual({ version: 1, envelope_mm: [250, 120, 90], base: 'box', draft_deg: 5, rounding: { vertical_mm: 36, top_mm: 14.4 }, crown_mm: 13.5, shell: { wall_mm: 2.5, open: 'bottom' } });
    expect(made?.assumptions).toEqual([
      'Corners rounded at 36 mm (the picture shows strongly rounded corners; the radius is assumed).',
      'Top domed by 13.5 mm (the picture shows a domed top; its depth is assumed).',
      'Top edge rounded at 14.4 mm (the picture shows a rounded edge; the radius is assumed).',
      'Walls leaning in by 5 degrees (the picture shows strongly tapered walls; the angle is assumed).',
    ]);
  });

  it('never changes the overall size or the wall: those are what the person or the drawing states', () => {
    const made = programFromForm(shell, { ...NONE, corners: 'rounded' });
    expect(made?.program.envelope_mm).toEqual([250, 120, 90]);
    expect(made?.program.shell).toEqual({ wall_mm: 2.5, open: 'top' });
    expect(made?.program).toMatchObject({ draft_deg: 0, crown_mm: 0, rounding: { vertical_mm: 14.4, top_mm: 0 } });
  });

  it('opens a hollow part underneath when its top was seen closed, and says so when the picture does not show the open side', () => {
    expect(programFromForm(shell, { ...NONE, top: 'domed' })).toMatchObject({ program: { shell: { open: 'bottom' } }, assumptions: expect.arrayContaining(['Open at the bottom (the picture does not show which side is open).']) as string[] });
    expect(programFromForm(shell, { ...NONE, corners: 'rounded' })?.assumptions).toContain('Open at the top (the picture does not show which side is open).');
    expect(programFromForm(shell, { ...NONE, top: 'domed', open: 'top' })).toMatchObject({ program: { shell: { open: 'top' }, crown_mm: 0 } });
  });

  it('gives no dome and no rounded top edge to a hollow body that is open at the top: its top is the opening', () => {
    const tray = programFromForm(shell, { corners: 'rounded', top: 'domed', topEdge: 'rounded', taper: 'slight', open: 'top' });
    expect(tray?.program).toMatchObject({ crown_mm: 0, rounding: { vertical_mm: 14.4, top_mm: 0 }, draft_deg: 2, shell: { wall_mm: 2.5, open: 'top' } });
    expect(tray?.assumptions).toEqual([
      'Corners rounded at 14.4 mm (the picture shows rounded corners; the radius is assumed).',
      'Walls leaning in by 2 degrees (the picture shows tapered walls; the angle is assumed).',
    ]);
    // A solid body has its top whichever side the reader named, and a cover open underneath keeps its dome.
    expect(programFromForm(block, { ...NONE, top: 'domed', open: 'top' })?.program.crown_mm).toBe(13.5);
    expect(programFromForm(shell, { ...NONE, top: 'domed', open: 'bottom' })?.program.crown_mm).toBe(13.5);
  });

  it('rounds the top edge by the narrower side when the corners are square, and never by more than a third of the height', () => {
    expect(programFromForm(block, { ...NONE, topEdge: 'rounded' })?.program.rounding).toEqual({ vertical_mm: 0, top_mm: 7.2 });
    expect(programFromForm({ ...block, heightMm: 10 }, { ...NONE, topEdge: 'rounded' })?.program.rounding.top_mm).toBe(3);
  });

  it('gives a solid body no hollow, and no recipe to a form it does not build', () => {
    expect(programFromForm(block, { ...NONE, top: 'domed' })?.program.shell).toBeNull();
    expect(programFromForm(shell, null)).toBeNull();
    expect(programFromForm({ kind: 'sheet', lengthMm: 300, widthMm: 200, thicknessMm: 2 }, { ...NONE, top: 'domed' })).toBeNull();
    expect(programFromForm({ kind: 'turned', segments: [{ diameterMm: 40, lengthMm: 60 }], boreDiameterMm: null }, { ...NONE, top: 'domed' })).toBeNull();
  });
});

describe('what the engine says of the stages', () => {
  const made = programFromForm(shell, { ...NONE, top: 'domed' });
  if (!made) throw new Error('no recipe');
  const applied = { id: 'shell', status: 'applied', why: '' } as const;

  it('is told to the person when a stage was not built as asked', () => {
    expect(stageNotes([applied, { id: 'crown.depth', status: 'adjusted', why: 'Domed by 8 mm: 13.5 mm would cut into the base.' }, { id: 'rounding.top', status: 'left_out', why: 'A rounding of 5 mm could not be built on this body.' }]))
      .toEqual(['Domed by 8 mm: 13.5 mm would cut into the base.', 'A rounding of 5 mm could not be built on this body.']);
    expect(stageNotes([applied])).toEqual([]);
  });

  it('knows whether the hollow that was asked for is in the model', () => {
    expect(hollowBuilt(made.program, [applied])).toBe(true);
    expect(hollowBuilt(made.program, [{ id: 'shell', status: 'left_out', why: 'x' }])).toBe(false);
    expect(hollowBuilt(made.program, [])).toBe(false);
    expect(hollowBuilt({ ...made.program, shell: null }, [])).toBe(true);
  });
});

describe('a body that must measure as its stated size', () => {
  const made = programFromForm(shell, { corners: 'rounded', top: 'domed', topEdge: 'rounded', taper: 'slight', open: null });
  if (!made) throw new Error('no recipe');

  it('is accepted within half a percent or half a millimetre a side, whatever way the sides are ordered', () => {
    expect(measuresAsStated(made.program, { length: 250, width: 120, height: 90 })).toBe(true);
    expect(measuresAsStated(made.program, { length: 251.2, width: 120.4, height: 90.3 })).toBe(true);
    expect(measuresAsStated({ ...made.program, envelope_mm: [90, 250, 120] }, { length: 250, width: 120, height: 90 })).toBe(true);
    expect(measuresAsStated(made.program, { length: 251.8354, width: 251.8354, height: 90.2913 })).toBe(false);   // a domed top as the analysis measures it today
    expect(measuresAsStated(made.program, { length: 250, width: 120, height: Number.NaN })).toBe(false);
  });

  it('can be tried with a flat, square-edged top, keeping the rest of the look and saying what was left out', () => {
    const flat = flatTopped(made);
    expect(flat?.program).toEqual({ ...made.program, crown_mm: 0, rounding: { vertical_mm: 14.4, top_mm: 0 } });
    expect(flat?.program.shell).toEqual({ wall_mm: 2.5, open: 'bottom' });        // the top was seen closed: the opening stays underneath
    expect(flat?.assumptions).toEqual([
      'Corners rounded at 14.4 mm (the picture shows rounded corners; the radius is assumed).',
      'Walls leaning in by 2 degrees (the picture shows tapered walls; the angle is assumed).',
      'Open at the bottom (the picture does not show which side is open).',
    ]);
    expect(flat?.notes).toEqual(['The domed top and the rounded top edge the picture shows are not in the model: the cost analysis would measure such a body larger than it is.']);
    const square = programFromForm(shell, { ...NONE, corners: 'rounded' });
    expect(square && flatTopped(square)).toBeNull();                                // nothing to leave out
  });
});

describe('the benchmark parts of the model accuracy test', () => {
  // The CAD engine's accuracy test (cad-engine/test/test_part_benchmark.py) builds these recipes and scores each against a reference
  // part. They are the recipes this code derives: when an assumed radius, dome or draft changes here, the fixture is written again
  // and the scores there show, part by part, whether the models became more or less accurate.
  const parts = JSON.parse(readFileSync(join(__dirname, '../../../../../cad-engine/test/fixtures/benchmark_programs.json'), 'utf8')) as Record<string, { shape: DrawingShape; look: OuterForm; sketch?: unknown; program: unknown }>;

  it('are given the recipe the accuracy test builds, from the size and the look each part states', () => {
    expect(Object.keys(parts).sort()).toEqual(['flange_boss', 'lid', 'mirror_cap', 'rounded_block', 'tray']);
    for (const [name, part] of Object.entries(parts)) {
      if (part.sketch) continue;           // a part put together from bodies and cuts: its recipe is pinned in part-sketch.spec.ts
      expect({ name, program: programFromForm(part.shape, outerFormFrom(part.look))?.program }).toEqual({ name, program: part.program });
    }
  });
});
