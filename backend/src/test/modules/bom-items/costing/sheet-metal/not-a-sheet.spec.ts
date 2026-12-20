import { costGapsOf } from '../../../../../modules/bom-items/costing/shared/core/cost-gaps';
import {
  findRouteDataGaps,
  selectAppliableRoute,
} from '../../../../../modules/bom-items/costing/shared/core/engine-kernel';
import {
  NOT_A_SHEET_ROUTE_ID,
  notASheetCostSummary,
  notASheetRoute,
  plainSheetMeasure,
  SHEET_METAL_NOT_COSTED,
  sheetKnownOf,
  unknownSheetReason,
} from '../../../../../modules/bom-items/costing/sheet-metal/not-a-sheet';

const MACHINED_BODY_MM3 = 23_000_662;
const FALLBACK_FLAT_MM2 = 69_232;

const REFUSED =
  "the part is not cut and bent from one sheet: the cad-engine found 1 % of the part's 23,000,662 mm³ as a 2 mm sheet (69,232 mm² flat, 166.11x); it is not a sheet part, or its sheet was not all measured (a curved sheet of B-spline faces is not found)";

describe('plainSheetMeasure: is the part one sheet (volume / flat area x thickness)', () => {
  it('a machined body read as a 2 mm sheet from its largest face is refused, naming what was found and both causes', () => {
    const m = plainSheetMeasure(MACHINED_BODY_MM3, FALLBACK_FLAT_MM2, 2);
    expect(m?.ratio).toBeCloseTo(166.11, 2);
    expect(m?.refuse).toBe(REFUSED);
    expect(m?.warn).toBeNull();
  });

  it('a sheet part (its volume about its flat area x thickness) passes with no warning', () => {
    expect(plainSheetMeasure(100_000 * 1.5 * 1.02, 100_000, 1.5)).toMatchObject({
      refuse: null,
      warn: null,
    });
  });

  it('a part partly sheet (between 1.25x and 2x) is quoted with a warning that names the share found', () => {
    const m = plainSheetMeasure(284 * 0.5 * 1.82, 284, 0.5);
    expect(m?.refuse).toBeNull();
    expect(m?.warn).toMatch(
      /^Not all of the part is sheet: the cad-engine found 55 % of the part's 258 mm³ as a 0\.5 mm sheet \(284 mm² flat, 1\.82x\)\. The quote prices that sheet; it is not a sheet part/,
    );
  });

  it('the limits are the shared ones: exactly 2x warns, exactly 1.25x passes, just over 2x refuses', () => {
    expect(plainSheetMeasure(2000, 1000, 1)).toMatchObject({ refuse: null });
    expect(plainSheetMeasure(2000, 1000, 1)?.warn).not.toBeNull();
    expect(plainSheetMeasure(1250, 1000, 1)).toMatchObject({ refuse: null, warn: null });
    expect(plainSheetMeasure(2001, 1000, 1)?.refuse).not.toBeNull();
  });

  it('no check without a measured volume, flat area or thickness (a reconstructed flat area is not measured)', () => {
    expect(plainSheetMeasure(null, FALLBACK_FLAT_MM2, 2)).toBeNull();
    expect(plainSheetMeasure(MACHINED_BODY_MM3, null, 2)).toBeNull();
    expect(plainSheetMeasure(MACHINED_BODY_MM3, 0, 2)).toBeNull();
    expect(plainSheetMeasure(MACHINED_BODY_MM3, FALLBACK_FLAT_MM2, 0)).toBeNull();
  });
});

describe('notASheetCostSummary: the whole Sheet Metal quote of a part that is not one sheet is $0, with the reason', () => {
  const summary = notASheetCostSummary({
    reason: REFUSED,
    materialGrade: 'Steel 1020',
    materialCostPerKg: 1.2,
    materialSource: 'db',
    batchSize: 50,
    warnings: ['an earlier note'],
    ratesSource: 'mhr',
  });

  it('prices no material, no bends and no cutting from the fallback flat area', () => {
    expect(summary).toMatchObject({
      materialCost: 0,
      grossWeightKg: 0,
      totalProcessCost: 0,
      totalCost: 0,
      family: 'sheet_metal',
      materialGrade: 'Steel 1020',
      batchSize: 50,
    });
    expect(summary.processLines).toHaveLength(1);
    expect(summary.processLines.some((l) => /Press Brake|Laser/.test(l.process))).toBe(
      false,
    );
  });

  it('its one line is a named gap that Apply records as a $0 No Cost Feature, and the material says why it is not costed', () => {
    const gaps = findRouteDataGaps(summary.processLines);
    expect(gaps).toEqual([
      {
        process: 'Sheet Metal',
        machineClass: 'sheet_metal',
        reason: REFUSED,
      },
    ]);
    expect(summary.materialNotCosted).toBe(`${SHEET_METAL_NOT_COSTED}: ${REFUSED}`);
    expect(summary.warnings).toEqual([
      'an earlier note',
      `${SHEET_METAL_NOT_COSTED}: ${REFUSED}`,
    ]);
  });

  it('the cost panel shows that one gap, not a missing material price', () => {
    expect(costGapsOf(summary)).toEqual([`Sheet Metal not costed: ${REFUSED}.`]);
  });
});

describe('notASheetRoute: the route Apply writes for a part that is not one sheet', () => {
  const route = notASheetRoute(REFUSED, 'mhr');

  it('is the one route offered, not feasible, with no priced lines, and states the reason once', () => {
    expect(route).toMatchObject({
      routeId: NOT_A_SHEET_ROUTE_ID,
      routeLabel: 'Sheet Metal',
      isFeasible: false,
      totalCost: null,
      materialCost: 0,
      processLines: [],
      warnings: [],
    });
    expect(route.capability.warnings).toEqual([REFUSED]);
    expect(route.capability.reasonCodes).toEqual([]);
  });

  it('Apply can still pick it (Apply never fails): it is the route selected when nothing else is offered', () => {
    expect(selectAppliableRoute([route])?.routeId).toBe(NOT_A_SHEET_ROUTE_ID);
  });
});

describe('unknownSheetReason: a Sheet Metal quote needs the sheet to be known', () => {
  const drawingTurned = {
    drawingSheet: {
      flat: null,
      flatWhy:
        'No view on the drawing is the flat blank: none is titled as a flat pattern, and no outline weighs what the drawing states.',
      stock: { form: 'other', stated: 'EN 10277-3 bar', thicknessMm: null },
    },
    bendCount: 0,
  };

  it('refuses a drawing-only part whose stock is not sheet, plate or flat bar and that has no flat blank', () => {
    const reason = unknownSheetReason(sheetKnownOf({}, drawingTurned, 0, 0, 0));
    expect(reason).toBe(
      'the drawing does not show a part cut from sheet: it states EN 10277-3 bar as the stock, and no view on the drawing is the flat blank: none is titled as a flat pattern, and no outline weighs what the drawing states',
    );
  });

  it('refuses a part with no thickness or no flat blank, saying which, for a model and for a drawing', () => {
    const cad = { file3dPath: 'x.step' };
    expect(unknownSheetReason(sheetKnownOf(cad, {}, 0, 50_000, 0))).toBe(
      'the sheet thickness is not known: it was not measured from the model',
    );
    expect(unknownSheetReason(sheetKnownOf(cad, {}, 2, 0, 0))).toBe(
      'the flat blank is not known: it was not unfolded from the model',
    );
    const sheetDrawing = {
      drawingSheet: {
        ...drawingTurned.drawingSheet,
        stock: { form: 'sheet', stated: '2 mm sheet' },
      },
    };
    expect(unknownSheetReason(sheetKnownOf({}, sheetDrawing, 2, 0, 0))).toMatch(
      /^the flat blank is not known: no view on the drawing is the flat blank/,
    );
  });

  it('refuses a bent part whose unfold fell back to its largest face, by the engine method or, for an older analysis, by a missing flat layout', () => {
    const cad = { file3dPath: 'x.step' };
    expect(
      unknownSheetReason(
        sheetKnownOf(cad, { flatPatternAreaMethod: 'dominant_face_only' }, 3, 1096, 16),
      ),
    ).toMatch(
      /^the bent part was not unfolded: only its largest face was measured \(1,096 mm²\)/,
    );
    expect(
      unknownSheetReason(
        sheetKnownOf(cad, { flatPatternOutlineSource: 'unavailable' }, 3, 1096, 16),
      ),
    ).toMatch(/^the bent part was not unfolded/);
  });

  it('passes a flat part measured from its largest face, an unfolded bent part, and a drawing blank', () => {
    const cad = { file3dPath: 'x.step' };
    expect(
      unknownSheetReason(
        sheetKnownOf(cad, { flatPatternAreaMethod: 'dominant_face_only' }, 2, 40_000, 0),
      ),
    ).toBeNull();
    expect(
      unknownSheetReason(
        sheetKnownOf(
          cad,
          {
            flatPatternAreaMethod: 'true_unfold (4/4 bends, 5 panels)',
            flatPatternBoundingLengthMm: 300,
            flatPatternBoundingWidthMm: 200,
          },
          2,
          55_000,
          4,
        ),
      ),
    ).toBeNull();
    expect(
      unknownSheetReason(
        sheetKnownOf(
          {},
          {
            flatPatternAreaMethod: 'drawing_flat_view',
            drawingSheet: { stock: { form: 'flat_bar', stated: 'AL bar 10x80' } },
          },
          10,
          28_000,
          2,
        ),
      ),
    ).toBeNull();
  });
});
