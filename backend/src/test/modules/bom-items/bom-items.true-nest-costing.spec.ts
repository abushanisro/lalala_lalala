import { BOMItemsService } from '../../../modules/bom-items/bom-items.service';
import { NestingCostService } from '../../../modules/bom-items/services/nesting-cost.service';
import { type SheetMetalLookupService } from '../../../modules/bom-items/costing/sheet-metal/lookup/sheet-metal-lookup.service';
import {
  trueNestInputFingerprint,
  type NestingSheet,
} from '../../../modules/bom-items/costing/sheet-metal/machine/sheet-metal-nesting.engine';
import { type CADAnalysisService } from '../../../modules/bom-items/services/cad-analysis.service';

import type { TrueNestCostingSelection } from '../../../modules/bom-items/costing/sheet-metal/machine/true-nest-costing.engine';
import type { BOMItemResponseDto } from '../../../modules/bom-items/dto/bom-item-response.dto';

interface TrueShapeNestCostingResult {
  selection: TrueNestCostingSelection | null;
  reason?: string;
}

type ResolveTrueShapeNestCosting = (
  itemId: string,
  summary: unknown,
  netWeightKg: number,
  densityKgM3: number,
  thicknessMm: number,
  kerfMm: number,
  edgeMarginMm: number,
  userId: string,
  accessToken: string,
  sheet: NestingSheet,
) => Promise<TrueShapeNestCostingResult>;

const SHEET: NestingSheet = { widthMm: 1500, lengthMm: 3000 };

const OUTLINE = [
  [0, 0],
  [50, 0],
  [50, 100],
  [0, 100],
];
const NET_WEIGHT_KG = 1.234;
const DENSITY_KG_M3 = 7850;
const THICKNESS_MM = 1.6;

const fingerprintFor = (summary: { flatPatternHolesMm: unknown }) =>
  trueNestInputFingerprint({
    outlinePointsMm: OUTLINE,
    holesMm: summary.flatPatternHolesMm,
    thicknessMm: THICKNESS_MM,
    densityKgM3: DENSITY_KG_M3,
    netWeightKg: NET_WEIGHT_KG,
  });

function buildService(computeTrueNest: jest.Mock) {
  const cadAnalysisService = { computeTrueNest } as unknown as CADAnalysisService;
  const items = new BOMItemsService({} as never, {} as never);
  const service = new NestingCostService(
    items,
    {} as unknown as SheetMetalLookupService,
    cadAnalysisService,
  );
  const findOneSpy = jest.spyOn(items, 'findOne').mockResolvedValue({
    id: 'item-1',
    featureGraph: { summary: {} },
  } as unknown as BOMItemResponseDto);
  const updateSpy = jest
    .spyOn(items, 'update')
    .mockResolvedValue({} as unknown as BOMItemResponseDto);
  const resolveTrueShapeNestCosting = (
    service as unknown as { resolveTrueShapeNestCosting: ResolveTrueShapeNestCosting }
  ).resolveTrueShapeNestCosting.bind(service);
  const call = (
    summary: unknown,
    kerfMm = 0.56,
    edgeMarginMm = 2,
    sheet: NestingSheet = SHEET,
  ) =>
    resolveTrueShapeNestCosting(
      'item-1',
      summary,
      NET_WEIGHT_KG,
      DENSITY_KG_M3,
      THICKNESS_MM,
      kerfMm,
      edgeMarginMm,
      'user-1',
      'token-1',
      sheet,
    );
  return { findOneSpy, updateSpy, call };
}

describe('resolveTrueShapeNestCosting — deterministic true-shape costing (no rectangle pre-filter, no background warming)', () => {
  it('nests on exactly the sheet it is given (the selected laser sheet) — one cad-engine call', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({
        result: { partsPerSheet: 45, utilizationPct: 999 },
        reason: '',
      }),
    );
    const { updateSpy, call } = buildService(computeTrueNest);

    const result = await call({
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
    });

    expect(computeTrueNest).toHaveBeenCalledTimes(1);
    expect(computeTrueNest).toHaveBeenCalledWith(
      expect.objectContaining({
        sheetWidthMm: 1500,
        sheetLengthMm: 3000,
        kerfMm: 0.56,
        edgeMarginMm: 2,
      }),
    );
    if (!result.selection) throw new Error('expected a non-null selection');
    expect(result.selection.sheetWeightKg).toBeCloseTo(56.52, 2);
    expect(result.selection.grossWeightPerPartKg).toBeCloseTo(1.256, 3);
    expect(result.selection.utilisationPct).toBeLessThanOrEqual(100);
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a cached nest made on a different sheet (the selected laser changed)', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({ result: { partsPerSheet: 20, utilizationPct: 0 }, reason: '' }),
    );
    const { call } = buildService(computeTrueNest);
    const cachedOn1500x3000 = {
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
      trueNestCostingCache: {
        sheetWidthMm: 1500,
        sheetLengthMm: 3000,
        kerfMm: 0.56,
        edgeMarginMm: 2,
        partsPerSheet: 45,
        utilizationPct: 55.0,
        sheetWeightKg: 56.52,
        grossWeightPerPartKg: 1.256,
        inputFingerprint: fingerprintFor({ flatPatternHolesMm: [] }),
      },
    };

    const result = await call(cachedOn1500x3000, 0.56, 2, {
      widthMm: 1524,
      lengthMm: 3048,
    });

    expect(computeTrueNest).toHaveBeenCalledWith(
      expect.objectContaining({ sheetWidthMm: 1524, sheetLengthMm: 3048 }),
    );
    expect(result.selection?.sheetWidthMm).toBe(1524);
    expect(result.selection?.partsPerSheet).toBe(20);
  });

  it('is deterministic: a cache hit returns the exact same result without calling cad-engine again', async () => {
    const computeTrueNest = jest.fn();
    const { updateSpy, call } = buildService(computeTrueNest);

    const cachedSummary = {
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
      trueNestCostingCache: {
        sheetWidthMm: 1500,
        sheetLengthMm: 3000,
        kerfMm: 0.56,
        edgeMarginMm: 2,
        partsPerSheet: 45,
        utilizationPct: 55.0,
        sheetWeightKg: 56.52,
        grossWeightPerPartKg: 1.256,
        inputFingerprint: fingerprintFor({ flatPatternHolesMm: [] }),
      },
    };

    const first = await call(cachedSummary);
    const second = await call(cachedSummary);

    expect(computeTrueNest).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(first).toEqual(second);
    expect(first.selection?.sheetWidthMm).toBe(1500);
    expect(first.selection?.partsPerSheet).toBe(45);
  });

  it('cache is invalidated by a kerf/edge-margin change (proxy for Reanalyze producing fresh geometry-dependent inputs)', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({ result: { partsPerSheet: 50, utilizationPct: 999 }, reason: '' }),
    );
    const { call } = buildService(computeTrueNest);

    const staleCacheSummary = {
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
      trueNestCostingCache: {
        sheetWidthMm: 1500,
        sheetLengthMm: 3000,
        kerfMm: 0.1,
        edgeMarginMm: 2,
        partsPerSheet: 45,
        utilizationPct: 55.0,
        sheetWeightKg: 56.52,
        grossWeightPerPartKg: 1.256,
        inputFingerprint: fingerprintFor({ flatPatternHolesMm: [] }),
      },
    };

    await call(staleCacheSummary, 0.56, 2);

    expect(computeTrueNest).toHaveBeenCalled();
  });

  it('falls back with a specific reason when the part cannot be nested on the sheet (never fabricates a result)', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({
        result: null,
        reason: 'part does not fit this sheet at any rotation',
      }),
    );
    const { updateSpy, call } = buildService(computeTrueNest);

    const result = await call({
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
    });

    expect(result.selection).toBeNull();
    expect(result.reason).toContain('does not fit');
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('returns a real, disclosed reason (never attempts cad-engine) when no real outline exists yet', async () => {
    const computeTrueNest = jest.fn();
    const { call } = buildService(computeTrueNest);

    const result = await call({ flatPatternOutlineSource: 'unavailable' });

    expect(result.selection).toBeNull();
    expect(result.reason).toMatch(/no real flat-pattern outline/i);
    expect(computeTrueNest).not.toHaveBeenCalled();
  });
});

describe('RTP2 MAG2 FRONTFRAME live regression -- SECC 1.6mm, 1250x2500mm sheet, 19 parts/sheet', () => {
  function mockOnlyCandidateFits(
    sheetWidthMm: number,
    sheetLengthMm: number,
    partsPerSheet: number,
  ) {
    return jest.fn(
      ({
        sheetWidthMm: w,
        sheetLengthMm: l,
      }: {
        sheetWidthMm: number;
        sheetLengthMm: number;
      }) => {
        if (w === sheetWidthMm && l === sheetLengthMm) {
          return Promise.resolve({
            result: { partsPerSheet, utilizationPct: 0 },
            reason: '',
          });
        }
        return Promise.resolve({
          result: null,
          reason: 'not modeled for this regression case',
        });
      },
    );
  }

  it('A: 1250x2500x1.6mm SECC (density 7850) physical sheet weight is ~39.25kg', async () => {
    const computeTrueNest = mockOnlyCandidateFits(1250, 2500, 19);
    const { call } = buildService(computeTrueNest);
    const result = await call(
      { flatPatternOutlinePointsMm: OUTLINE, flatPatternHolesMm: [] },
      0.56,
      2,
      { widthMm: 1250, lengthMm: 2500 },
    );
    if (!result.selection) throw new Error('expected a non-null selection');
    expect(result.selection.sheetWeightKg).toBeCloseTo(39.25, 1);
  });

  it('B+C: 19 parts/sheet gives ~2.0658 kg gross/part and ~59.7% mass-based utilization', async () => {
    const computeTrueNest = mockOnlyCandidateFits(1250, 2500, 19);
    const { call } = buildService(computeTrueNest);
    const result = await call(
      { flatPatternOutlinePointsMm: OUTLINE, flatPatternHolesMm: [] },
      0.56,
      2,
      { widthMm: 1250, lengthMm: 2500 },
    );
    if (!result.selection) throw new Error('expected a non-null selection');
    expect(result.selection.partsPerSheet).toBe(19);
    expect(result.selection.grossWeightPerPartKg).toBeCloseTo(2.0658, 3);
    expect(result.selection.utilisationPct).toBeCloseTo(59.7, 1);
  });
});

describe('RTP2 batch-250 consumption math (D+E) -- same formula getCostSummary applies to the true-shape selection', () => {
  const selection = {
    sheetWidthMm: 1250,
    sheetLengthMm: 2500,
    partsPerSheet: 19,
    sheetWeightKg: 39.25,
    grossWeightPerPartKg: 2.0658,
    utilisationPct: 59.7,
  };
  const batchSize = 250;

  it('D: sheetsRequired=14, plannedParts=266, excessPositions=16', () => {
    const sheetsRequired = Math.ceil(batchSize / selection.partsPerSheet);
    const plannedParts = selection.partsPerSheet * sheetsRequired;
    const excessPositions = plannedParts - batchSize;
    expect(sheetsRequired).toBe(14);
    expect(plannedParts).toBe(266);
    expect(excessPositions).toBe(16);
  });

  it('E: actualBatchGrossMaterialKg = sheetsRequired * sheetWeightKg (~549.5kg), NEVER batchSize * grossWeightPerPartKg', () => {
    const sheetsRequired = Math.ceil(batchSize / selection.partsPerSheet);
    const actualBatchGrossMaterialKg =
      Math.round(sheetsRequired * selection.sheetWeightKg * 1000) / 1000;
    expect(actualBatchGrossMaterialKg).toBeCloseTo(549.5, 1);
    const wrongFormula = batchSize * selection.grossWeightPerPartKg;
    expect(actualBatchGrossMaterialKg).not.toBeCloseTo(wrongFormula, 0);
  });
});

describe('resolveTrueShapeNestCosting — surviving Reanalyze without going stale', () => {
  const cacheFor = (holesMm: unknown) => ({
    sheetWidthMm: 1500,
    sheetLengthMm: 3000,
    kerfMm: 0.56,
    edgeMarginMm: 2,
    partsPerSheet: 45,
    utilizationPct: 55.0,
    sheetWeightKg: 56.52,
    grossWeightPerPartKg: 1.256,
    inputFingerprint: fingerprintFor({ flatPatternHolesMm: holesMm }),
  });

  it('reuses a cache carried across a Reanalyze that did not change the geometry', async () => {
    const computeTrueNest = jest.fn();
    const { call } = buildService(computeTrueNest);

    const reanalysed = {
      flatPatternOutlinePointsMm: OUTLINE.map(([x, y]) => [x, y]),
      flatPatternHolesMm: [],
      trueNestCostingCache: cacheFor([]),
    };

    const result = await call(reanalysed);
    expect(computeTrueNest).not.toHaveBeenCalled();
    expect(result.selection?.partsPerSheet).toBe(45);
  });

  it('refuses a carried cache when the re-analysis really changed the flat pattern', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({ result: { partsPerSheet: 50, utilizationPct: 99 }, reason: '' }),
    );
    const { call } = buildService(computeTrueNest);

    await call({
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [{ x: 10, y: 10, d: 8 }],
      trueNestCostingCache: cacheFor([]),
    });

    expect(computeTrueNest).toHaveBeenCalledTimes(1);
  });

  it('nests once when two requests resolve the same part concurrently', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({ result: { partsPerSheet: 50, utilizationPct: 99 }, reason: '' }),
    );
    const { call } = buildService(computeTrueNest);
    const summary = { flatPatternOutlinePointsMm: OUTLINE, flatPatternHolesMm: [] };

    const [a, b] = await Promise.all([call(summary), call(summary)]);

    expect(computeTrueNest).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('does not let a finished flight serve a later request with different geometry', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({ result: { partsPerSheet: 50, utilizationPct: 99 }, reason: '' }),
    );
    const { call } = buildService(computeTrueNest);

    await call({ flatPatternOutlinePointsMm: OUTLINE, flatPatternHolesMm: [] });
    computeTrueNest.mockClear();
    await call({
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [{ x: 5, y: 5, d: 3 }],
    });

    expect(computeTrueNest).toHaveBeenCalledTimes(1);
  });
});

describe('resolveTrueShapeNestCosting — a part cut from several blanks (multi-body file)', () => {
  const PLATE = [
    [0, 0],
    [250, 0],
    [250, 220],
    [0, 220],
  ];
  const blank = (outline: number[][] | null, areaMm2: number) => ({
    areaMm2,
    boundingLengthMm: null,
    boundingWidthMm: null,
    outlinePointsMm: outline,
    holesMm: [],
    outlineSource: outline ? ('wire_walk' as const) : ('unavailable' as const),
  });

  it('nests every blank on the sheet on its own and sums their material', async () => {
    const computeTrueNest = jest
      .fn()
      .mockResolvedValueOnce({ result: { partsPerSheet: 10 }, reason: '' })
      .mockResolvedValueOnce({ result: { partsPerSheet: 40 }, reason: '' });
    const { updateSpy, call } = buildService(computeTrueNest);

    const result = await call({
      flatPatternBlanks: [blank(OUTLINE, 5000), blank(PLATE, 55000)],
    });

    expect(computeTrueNest).toHaveBeenCalledTimes(2);
    expect(computeTrueNest.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        outlinePointsMm: PLATE,
        sheetWidthMm: 1500,
        sheetLengthMm: 3000,
      }),
    );
    const sheetWeightKg = ((1500 * 3000 * THICKNESS_MM) / 1e9) * DENSITY_KG_M3;
    expect(result.selection).toEqual(
      expect.objectContaining({ partsPerSheet: 8, sheetWeightKg }),
    );
    expect(result.selection!.grossWeightPerPartKg).toBeCloseTo(
      sheetWeightKg * (1 / 10 + 1 / 40),
      9,
    );
    const cached = (
      updateSpy.mock.calls[0]![1] as {
        featureGraph: { summary: { trueNestCostingCache: { inputFingerprint: string } } };
      }
    ).featureGraph.summary.trueNestCostingCache;
    expect(cached.inputFingerprint.split('+')).toHaveLength(2);
  });

  it('names the blank that has no outline instead of costing the part without it', async () => {
    const computeTrueNest = jest.fn();
    const { call } = buildService(computeTrueNest);
    const result = await call({
      flatPatternBlanks: [blank(OUTLINE, 5000), blank(null, 174)],
    });
    expect(result.selection).toBeNull();
    expect(result.reason).toContain(
      'cut from 2 blanks and blank 2 has no flat-pattern outline',
    );
    expect(computeTrueNest).not.toHaveBeenCalled();
  });

  it('an ordinary part (one blank) keeps the single-outline path', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({ result: { partsPerSheet: 45 }, reason: '' }),
    );
    const { call } = buildService(computeTrueNest);
    const result = await call({
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
      flatPatternBlanks: [blank(OUTLINE, 5000)],
    });
    expect(computeTrueNest).toHaveBeenCalledTimes(1);
    expect(result.selection?.partsPerSheet).toBe(45);
  });
});
