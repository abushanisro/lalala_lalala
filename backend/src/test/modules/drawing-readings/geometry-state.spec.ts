import {
  GEOMETRY_STATES,
  SAME_PART_SIZE_ALLOWANCE,
  anotherPartBySize,
  geometryStateOf,
  modelAgainstDrawing,
  statedSizeMm,
} from '../../../modules/drawing-readings/geometry-state';

describe("a part's geometry state", () => {
  it("is native for the customer's own CAD model, whichever file holds it", () => {
    expect(geometryStateOf({ file3dPath: 'org/part.stl' })).toEqual({
      state: 'native',
      says: "The customer's own CAD model.",
    });
    expect(
      geometryStateOf({ fileStepPath: 'org/part.step', file2dPath: 'org/part.pdf' })
        .state,
    ).toBe('native');
  });

  it("is native for the customer's own board files", () => {
    expect(geometryStateOf({ fileBoardPath: 'org/board.zip' })).toEqual({
      state: 'native',
      says: "The customer's own board files.",
    });
  });

  it('is drawing only for a part with a drawing and no model: it is read and costed from the drawing', () => {
    expect(geometryStateOf({ file2dPath: 'org/part.pdf' })).toEqual({
      state: 'drawing_only',
      says: 'No 3D model: read and costed from the drawing.',
    });
  });

  it('is none for a part with neither', () => {
    expect(geometryStateOf({})).toEqual({
      state: 'none',
      says: 'No 3D model and no drawing.',
    });
    expect(
      geometryStateOf({
        file2dPath: null,
        file3dPath: null,
        fileStepPath: null,
        fileBoardPath: null,
      }).state,
    ).toBe('none');
  });

  it('has no state for a solid built from a drawing, or for a shape that was guessed', () => {
    expect([...GEOMETRY_STATES]).toEqual(['native', 'drawing_only', 'none']);
  });
});

describe("whether a part's 3D model is of the part its drawing draws", () => {
  const part = (
    model: [number, number, number] | null,
    drawing: [number, number, number] | null,
    files: { model?: boolean; drawing?: boolean } = {},
  ) => ({
    fileStepPath: files.model === false ? null : 'org/p/model.step',
    file2dPath: files.drawing === false ? null : 'org/p/drawing.pdf',
    maxLength: model?.[0] ?? null,
    maxWidth: model?.[1] ?? null,
    maxHeight: model?.[2] ?? null,
    drawingIntelligence: drawing
      ? { dimensions_mm: { L: drawing[0], W: drawing[1], H: drawing[2] } }
      : null,
  });

  it("says a model of another size is not the drawing's part, with both sizes", () => {
    const answer = modelAgainstDrawing(part([300, 200, 50], [120, 80, 16]));
    expect(answer).toMatchObject({
      agrees: false,
      drawingMm: [16, 80, 120],
      modelMm: [50, 200, 300],
    });
    expect(answer?.says).toBe(
      "The 3D model is 50 × 200 × 300 mm and the drawing states 16 × 80 × 120 mm: the model is not this drawing's part.",
    );
  });

  it('agrees whichever edge each calls the length', () => {
    expect(modelAgainstDrawing(part([16, 120, 80], [120, 80, 16]))).toMatchObject({
      agrees: true,
    });
  });

  it('does not call the right model another part: a model with its pins and inserts fitted is a little larger than the size the drawing states', () => {
    const drawn: [number, number, number] = [416.56, 584.2, 584.2];
    expect(anotherPartBySize(drawn, [448.31, 596.9, 605.79])).toBe(false);
    expect(anotherPartBySize(drawn, [416.57, 584.2, 584.2])).toBe(false);
    expect(anotherPartBySize(drawn, [12, 375, 375])).toBe(true);
    expect(
      modelAgainstDrawing(part([605.79, 596.9, 448.31], null), {
        kind: 'block',
        lengthMm: 584.2,
        widthMm: 584.2,
        heightMm: 416.56,
      }),
    ).toMatchObject({ agrees: true });
  });

  it('lets one short size be out (a pin standing out of a plate), and not the longest size or two sizes', () => {
    expect(anotherPartBySize([12, 200, 300], [37, 200, 300])).toBe(false);
    expect(anotherPartBySize([12, 200, 300], [12, 200, 340])).toBe(true);
    expect(anotherPartBySize([12, 200, 300], [20, 240, 300])).toBe(true);
    expect(anotherPartBySize([16, 80, 120], [16 / 25.4, 80 / 25.4, 120 / 25.4])).toBe(
      true,
    );
    expect(SAME_PART_SIZE_ALLOWANCE).toBe(0.1);
    expect(anotherPartBySize([100, 100, 100], [100, 100, 110])).toBe(false);
    expect(anotherPartBySize([100, 100, 100], [100, 100, 110.1])).toBe(true);
  });

  it("takes the drawing's size from the form its reading states, before the size its first reading kept", () => {
    const unread = {
      ...part([375, 375, 12], null),
      drawingIntelligence: { dimensions_mm: { L: 0, W: 0, H: 0 } },
    };
    expect(modelAgainstDrawing(unread)).toBeNull();
    expect(
      modelAgainstDrawing(unread, {
        kind: 'block',
        lengthMm: 584.2,
        widthMm: 584.2,
        heightMm: 416.56,
      }),
    ).toMatchObject({
      agrees: false,
      drawingMm: [416.56, 584.2, 584.2],
      modelMm: [12, 375, 375],
    });
    expect(
      modelAgainstDrawing(unread, {
        kind: 'block',
        lengthMm: 375,
        widthMm: 12,
        heightMm: 375,
      }),
    ).toMatchObject({ agrees: true });
  });

  it("sizes a turned form by its largest diameter and the sum of its lengths, and compares no sheet form (its sizes may be the flat blank's)", () => {
    const turned = {
      kind: 'turned' as const,
      segments: [
        { diameterMm: 40, lengthMm: 30 },
        { diameterMm: 60, lengthMm: 20 },
      ],
      boreDiameterMm: null,
    };
    expect(statedSizeMm(turned, null)).toEqual([50, 60, 60]);
    expect(modelAgainstDrawing(part([60, 60, 50], null), turned)).toMatchObject({
      agrees: true,
    });
    expect(
      statedSizeMm(
        { kind: 'sheet', lengthMm: 200, widthMm: 100, thicknessMm: 2 },
        { dimensions_mm: { L: 200, W: 100, H: 2 } },
      ),
    ).toBeNull();
  });

  it('compares nothing when there is nothing to compare: no model, no drawing, or a size not known yet', () => {
    expect(
      modelAgainstDrawing(part([300, 200, 50], [120, 80, 16], { model: false })),
    ).toBeNull();
    expect(
      modelAgainstDrawing(part([300, 200, 50], [120, 80, 16], { drawing: false })),
    ).toBeNull();
    expect(modelAgainstDrawing(part(null, [120, 80, 16]))).toBeNull();
    expect(modelAgainstDrawing(part([300, 200, 50], null))).toBeNull();
    expect(modelAgainstDrawing(part([300, 200, 0], [120, 80, 16]))).toBeNull();
  });
});
