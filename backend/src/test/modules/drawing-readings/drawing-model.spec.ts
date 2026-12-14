import {
  BUILD_STALE_MS, NO_UNIT_RECORD, buildRefusal, builtStatus, drawingModelView, stepFileName, unitsConfirmed, type DrawingModelRow, type DrawingUnits,
} from '../../../modules/drawing-readings/drawing-model';

const mm: DrawingUnits = { unit: 'mm', status: 'stated', converted: false, mmPerUnit: 1, why: 'The drawing states millimetres (t4)', ok: true };
const inch: DrawingUnits = { unit: 'inch', status: 'stated', converted: true, mmPerUnit: 25.4, why: 'The drawing states inches (t4)', ok: true };
const verified = (units?: Partial<DrawingUnits>) => ({ status: 'verified', reason: null, verification: { units } });

const row = (over: Partial<DrawingModelRow> = {}): DrawingModelRow => ({
  id: 'm1', bom_item_id: 'i1', status: 'needs_review', reason: 'the front view v1: 3 of its 40 lines are not on the solid', drawing_path: 'u/p/bom-items/i1/2d/1_part.pdf',
  sheet_version: 'sheet_v2', interpreter: 'd3i_1', interpretation_model: 'claude-x', builder_version: 'd3b_1', verifier_version: 'd3v_1',
  interpretation: { review: ['t9 is a reference size'] } as DrawingModelRow['interpretation'],
  verification: {
    version: 'd3v_1', mismatches: ['the front view v1: 3 of its 40 lines are not on the solid'],
    views: [{ checked: true }, { checked: false }], sizes: [{ ok: true }, { ok: true }, { ok: false }],
  },
  step_path: 'u/p/bom-items/i1/3d/2_part-from-drawing.step', approved_by: null, approved_at: null, adopted_at: null,
  created_at: '2026-12-13T10:00:00.000Z', finished_at: '2026-12-13T10:01:30.000Z', ...over,
});

describe('a solid built from a drawing', () => {
  it('is verified only when the verifier and the interpretation leave nothing for an engineer', () => {
    expect(builtStatus(verified(mm), { review: [] })).toEqual({ status: 'verified', reason: null });
    expect(builtStatus(verified(mm), { review: ['the hole t4 is placed by no printed dimension'] }))
      .toEqual({ status: 'needs_review', reason: "The drawing's interpretation needs an engineer: the hole t4 is placed by no printed dimension" });
    expect(builtStatus({ status: 'needs_review', reason: 'the solid weighs 12 g, the sheet prints 11 g' }, { review: [] }))
      .toEqual({ status: 'needs_review', reason: 'the solid weighs 12 g, the sheet prints 11 g' });
  });

  it('never takes another word of the engine for verified', () => {
    for (const status of ['Verified', 'ok', 'not_built', '']) expect(builtStatus({ ...verified(mm), status }, { review: [] }).status).toBe('needs_review');
  });

  it('is verified in millimetres or in converted inches, and only with a unit that is confirmed', () => {
    expect(unitsConfirmed(mm)).toBe(true);
    expect(unitsConfirmed({ ...mm, status: 'shown' })).toBe(true);
    expect(unitsConfirmed(inch)).toBe(true);
    expect(builtStatus(verified(inch), { review: [] })).toEqual({ status: 'verified', reason: null });
  });

  it('is never verified when the engine answers no unit record: an engine from before the contract', () => {
    expect(builtStatus({ status: 'verified', reason: null }, { review: [] })).toEqual({ status: 'needs_review', reason: NO_UNIT_RECORD });
    expect(builtStatus(verified(undefined), { review: [] })).toEqual({ status: 'needs_review', reason: NO_UNIT_RECORD });
    expect(builtStatus(verified({}), { review: [] }).status).toBe('needs_review');
  });

  it.each([
    ['inferred from the scale', { ...inch, status: 'inferred', ok: false, why: 'The drawing does not state its unit; the title block\'s scale 1:1 shows inches' }],
    ['unknown', { unit: null, status: 'unknown', converted: false, mmPerUnit: null, ok: false, why: 'The drawing does not state its unit, and it states no scale' }],
    ['a note against the scale', { ...inch, status: 'conflict', ok: false, why: 'The drawing states inches (t4), and the title block\'s scale shows millimetres' }],
    ['both units', { ...inch, status: 'mixed', ok: false, why: 'The drawing states both millimetres and inches (dual dimensions)' }],
    ['inches that were not converted', { ...inch, converted: false }],
    ['inches converted at another factor', { ...inch, mmPerUnit: 25 }],
    ['millimetres marked as converted', { ...mm, converted: true }],
    ['a unit that is no unit', { ...mm, unit: 'cm' as never }],
    ['a trusted record the verifier did not confirm', { ...mm, ok: false, why: '6 of 6 sizes of the solid are 25.4 times off what the sheet\'s scale 1:1 draws' }],
    ['a record the verifier said nothing of', { ...mm, ok: undefined as never }],
  ])('a unit that is %s keeps a solid the engine called verified with an engineer', (_name, units) => {
    expect(unitsConfirmed(units)).toBe(false);
    const judged = builtStatus(verified(units), { review: [] });
    expect(judged.status).toBe('needs_review');
    expect(judged.reason).toBe(units.why ?? NO_UNIT_RECORD);
  });

  it("the verifier's own reason comes before the unit's, and the unit's before the interpretation's", () => {
    const unknown = { unit: null, status: 'unknown', converted: false, mmPerUnit: null, ok: false, why: 'The drawing does not state its unit' };
    expect(builtStatus({ status: 'needs_review', reason: 'the front view v1: 3 lines are not on the solid', verification: { units: unknown } }, { review: ['t9'] }).reason)
      .toBe('the front view v1: 3 lines are not on the solid');
    expect(builtStatus(verified(unknown), { review: ['t9 is a reference size'] }).reason).toBe('The drawing does not state its unit');
  });

  it('is never verified when the drawing has sheets that were not read', () => {
    expect(builtStatus(verified(mm), { review: [] }, [])).toEqual({ status: 'verified', reason: null });
    expect(builtStatus(verified(mm), { review: [] }, [2, 3]))
      .toEqual({ status: 'needs_review', reason: 'Only sheet 1 of the drawing was read: sheets 2 and 3 are not checked against this solid.' });
    expect(builtStatus(verified(inch), { review: ['t9 is a reference size'] }, [2]).reason).toBe('Only sheet 1 of the drawing was read: sheet 2 is not checked against this solid.');
  });

  it("the verifier's reason and the unit's come before the sheets'", () => {
    expect(builtStatus({ status: 'needs_review', reason: 'the solid weighs 12 g, the sheet prints 11 g' }, { review: [] }, [2]).reason).toBe('the solid weighs 12 g, the sheet prints 11 g');
    expect(builtStatus(verified({ ...mm, status: 'unknown', ok: false, why: 'Nothing on the sheet says its unit' }), { review: [] }, [2]).reason).toBe('Nothing on the sheet says its unit');
  });

  it('answers the document with the build: each sheet and what it is', () => {
    const document = {
      version: 'doc_v1', sha256: 'b'.repeat(64), pageCount: 2, classed: 2,
      pages: [
        { page: 1, class: 'vector' as const, readable: true, widthMm: 420, heightMm: 297, sheet: { n: 1, of: 2 }, why: { strokes: 587, chords: 2833, textLines: 133, pictures: 0, pictureShare: 0, pxPerMm: null }, pictures: [] },
        { page: 2, class: 'bitmap' as const, readable: false, widthMm: 420, heightMm: 297, sheet: { n: 2, of: 2 }, why: { strokes: 0, chords: 0, textLines: 27, pictures: 1, pictureShare: 0.6, pxPerMm: 11.8 }, pictures: [] },
      ],
    };
    expect(drawingModelView(row({ document }), {}, { stepUrl: null, preview: null }).document).toEqual({
      pageCount: 2, read: 1,
      pages: [{ page: 1, class: 'vector', readable: true, pxPerMm: null, sheet: { n: 1, of: 2 } }, { page: 2, class: 'bitmap', readable: false, pxPerMm: 11.8, sheet: { n: 2, of: 2 } }],
    });
    expect(drawingModelView(row(), {}, { stepUrl: null, preview: null }).document).toBeNull();
    expect(drawingModelView(row({ document: { pages: 'ten' } as never }), {}, { stepUrl: null, preview: null }).document).toBeNull();
  });

  it('answers the unit with the solid: what it is, whether it was converted, and whether it is confirmed', () => {
    const view = (units?: Partial<DrawingUnits>) => drawingModelView(row({ verification: { units } }), {}, { stepUrl: null, preview: null }).units;
    expect(view(inch)).toEqual({ unit: 'inch', status: 'stated', converted: true, confirmed: true, why: 'The drawing states inches (t4)' });
    expect(view({ ...inch, status: 'inferred', ok: false })).toMatchObject({ unit: 'inch', status: 'inferred', converted: true, confirmed: false });
    expect(view(undefined)).toBeNull();                       // built before units were recorded
    expect(view({ unit: 'cm' as never, status: 'stated', ok: true })).toMatchObject({ unit: null, confirmed: false });
  });

  it('shows what was checked and what an engineer must look at', () => {
    const view = drawingModelView(row(), { file2dPath: 'u/p/bom-items/i1/2d/1_part.pdf', fileStepPath: null }, { stepUrl: 'https://signed', preview: { status: 'ready', modelUrl: 'https://mesh' } }, Date.parse('2026-12-13T10:02:00Z'));
    expect(view).toMatchObject({
      status: 'needs_review', current: true, adopted: false, stepUrl: 'https://signed', preview: { status: 'ready', modelUrl: 'https://mesh' },
      mismatches: ['the front view v1: 3 of its 40 lines are not on the solid'], review: ['t9 is a reference size'],
      views: { checked: 1, of: 2 }, sizes: { checked: 2, of: 3 },
      versions: { sheet: 'sheet_v2', interpreter: 'd3i_1', model: 'claude-x', builder: 'd3b_1', verifier: 'd3v_1' },
    });
  });

  it('is the part model only while the part still reads that STEP, and current only for the drawing the part has now', () => {
    const adopted = row({ status: 'verified', adopted_at: '2026-12-13T10:02:00Z' });
    expect(drawingModelView(adopted, { file2dPath: adopted.drawing_path, fileStepPath: adopted.step_path }, { stepUrl: null, preview: null }).adopted).toBe(true);
    expect(drawingModelView(adopted, { file2dPath: adopted.drawing_path, fileStepPath: 'u/p/bom-items/i1/3d/9_own.step' }, { stepUrl: null, preview: null }).adopted).toBe(false);
    expect(drawingModelView(adopted, { file2dPath: 'u/p/bom-items/i1/2d/3_newer.pdf', fileStepPath: adopted.step_path }, { stepUrl: null, preview: null }).current).toBe(false);
  });

  it('a build left building past its time is shown failed, to be started again', () => {
    const building = row({ status: 'building', reason: null, finished_at: null, created_at: '2026-12-13T10:00:00.000Z' });
    const start = Date.parse(building.created_at);
    expect(drawingModelView(building, {}, { stepUrl: null, preview: null }, start + 60_000).status).toBe('building');
    expect(drawingModelView(building, {}, { stepUrl: null, preview: null }, start + BUILD_STALE_MS + 1)).toMatchObject({ status: 'failed', reason: 'The build stopped before it finished: build it again.' });
  });
});

describe('which parts are built from their drawing', () => {
  const drawing = { file2dPath: 'u/p/bom-items/i1/2d/1_part.pdf' };
  it('a part with only a drawing', () => expect(buildRefusal(drawing, [])).toBeNull());
  it('not a part without a drawing, a board, or a part with its own model', () => {
    expect(buildRefusal({}, [])).toBe('The part has no drawing to build a solid from.');
    expect(buildRefusal({ ...drawing, fileBoardPath: 'b.zip' }, [])).toMatch(/board/);
    expect(buildRefusal({ ...drawing, file3dPath: 'own.step', fileStepPath: 'own.step' }, [])).toMatch(/its own 3D model/);
    expect(buildRefusal({ ...drawing, file3dPath: 'mesh.glb' }, [])).toMatch(/its own 3D model/);
  });
  it('again, when its model is a solid built from its drawing', () => {
    expect(buildRefusal({ ...drawing, file3dPath: 'mesh.glb', fileStepPath: 'built.step' }, ['built.step'])).toBeNull();
  });
});

describe('the STEP file name', () => {
  it('is the part name made safe, marked as built from the drawing', () => {
    expect(stepFileName('Housing [T-16] / rev B')).toBe('Housing-T-16-rev-B-from-drawing.step');
    expect(stepFileName('')).toBe('part-from-drawing.step');
    expect(stepFileName(undefined)).toBe('part-from-drawing.step');
  });
});
