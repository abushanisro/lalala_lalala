import { BOMItemsService } from '../../../modules/bom-items/bom-items.service';
import { NestingCostService } from '../../../modules/bom-items/services/nesting-cost.service';
import { resolveNetUsagePhysics } from '../../../modules/bom-items/costing/sheet-metal/raw-material/sheet-metal-net-usage.physics';
import { type SheetMetalLookupService } from '../../../modules/bom-items/costing/sheet-metal/lookup/sheet-metal-lookup.service';
import { realPartSpacingTable } from './costing/sheet-metal/real-part-spacing';
import { type CADAnalysisService } from '../../../modules/bom-items/services/cad-analysis.service';

import type { BOMItemResponseDto } from '../../../modules/bom-items/dto/bom-item-response.dto';

const OUTLINE = [
  [0, 0],
  [50, 0],
  [50, 100],
  [0, 100],
];
const NET_WEIGHT_KG = 1.234;
const DENSITY_KG_M3 = 7850;
const THICKNESS_MM = 1.6;
const AREA_MM2 = (NET_WEIGHT_KG * 1e9) / (THICKNESS_MM * DENSITY_KG_M3);

function buildService(computeTrueNest: jest.Mock, summary: Record<string, unknown> = {}) {
  const cadAnalysisService = { computeTrueNest } as unknown as CADAnalysisService;
  const items = new BOMItemsService({} as never, {} as never);
  const service = new NestingCostService(
    items,
    {
      getPartSpacingTable: async () => realPartSpacingTable(),
      getNominalSheetForMachine: async () => null,
      getStandardSheet: async () => ({ widthMm: 1219.2, lengthMm: 2438.4 }),
    } as unknown as SheetMetalLookupService,
    cadAnalysisService,
  );
  const findOneSpy = jest.spyOn(items, 'findOne').mockResolvedValue({
    id: 'item-1',
    featureGraph: { summary },
  } as unknown as BOMItemResponseDto);
  const updateSpy = jest
    .spyOn(items, 'update')
    .mockResolvedValue({} as unknown as BOMItemResponseDto);
  return { service, findOneSpy, updateSpy };
}

describe('resolveNetUsagePhysics — "Sheet Metal - Net Material Usage" calculator', () => {
  it('reproduces the RTP2 MAG2 FRONTFRAME figure (~1.234 kg) from real Area × Thickness × Density', () => {
    const result = resolveNetUsagePhysics({
      'Flat Pattern Area': AREA_MM2,
      Thickness: THICKNESS_MM,
      'Material Density': DENSITY_KG_M3,
    });
    expect(result['Net Usage']).toBeCloseTo(NET_WEIGHT_KG, 2);
    expect(result['Volume']).toBeCloseTo(AREA_MM2 * THICKNESS_MM, 1);
  });

  it('returns 0 for missing/zero inputs, never a fabricated fallback number', () => {
    expect(resolveNetUsagePhysics({})['Net Usage']).toBe(0);
  });

  it('produces a materially different (smaller) result than a folded/3D bounding-box volume would — proves flat-pattern area is actually used', () => {
    const flatResult = resolveNetUsagePhysics({
      'Flat Pattern Area': AREA_MM2,
      Thickness: THICKNESS_MM,
      'Material Density': DENSITY_KG_M3,
    });
    const foldedBoundingBoxAreaMm2 = AREA_MM2 * 1.5;
    const wrongResult = resolveNetUsagePhysics({
      'Flat Pattern Area': foldedBoundingBoxAreaMm2,
      Thickness: THICKNESS_MM,
      'Material Density': DENSITY_KG_M3,
    });
    expect(flatResult['Net Usage']).not.toBeCloseTo(wrongResult['Net Usage'], 2);
    expect(flatResult['Net Usage']).toBeLessThan(wrongResult['Net Usage']);
  });
});

describe('BOMItemsService.resolveGrossUsageForCalculator — "Sheet Metal - Gross Material Usage (Nesting)" calculator', () => {
  const validInputs = {
    Thickness: THICKNESS_MM,
    'Shear Strength': 350,
    'Net Weight Per Part': NET_WEIGHT_KG,
    'Material Density': DENSITY_KG_M3,
    'Edge Allowance': 2,
  };

  it('returns the exact gap message when no itemId is bound (no calculator form field can supply a real outline)', async () => {
    const { service } = buildService(jest.fn());
    const result = await service.resolveGrossUsageForCalculator(validInputs, {
      userId: 'u',
      accessToken: 't',
    });
    expect(result._gapReason).toBe(NestingCostService.GROSS_USAGE_GAP_REASON);
  });

  it('returns the exact gap message when required scalar inputs are missing, without touching the BOM item at all', async () => {
    const { service, findOneSpy } = buildService(jest.fn());
    const result = await service.resolveGrossUsageForCalculator(
      {},
      { itemId: 'item-1', userId: 'u', accessToken: 't' },
    );
    expect(result._gapReason).toBe(NestingCostService.GROSS_USAGE_GAP_REASON);
    expect(findOneSpy).not.toHaveBeenCalled();
  });

  it('returns the exact gap message when the bound item has no verified flat-pattern outline (never a rectangle-grid number under this identity)', async () => {
    const { service } = buildService(jest.fn(), {});
    const result = await service.resolveGrossUsageForCalculator(validInputs, {
      itemId: 'item-1',
      userId: 'u',
      accessToken: 't',
    });
    expect(result._gapReason).toBe(NestingCostService.GROSS_USAGE_GAP_REASON);
    expect(result['Gross Weight Per Part']).toBeUndefined();
  });

  it('opened interactively, nests on the sheet this part was last costed on', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({ result: { partsPerSheet: 19, utilizationPct: 0 }, reason: '' }),
    );
    const { service } = buildService(computeTrueNest, {
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
      trueNestCostingCache: {
        sheetWidthMm: 1524,
        sheetLengthMm: 3048,
        kerfMm: 9,
        edgeMarginMm: 2,
      },
    });
    await service.resolveGrossUsageForCalculator(validInputs, {
      itemId: 'item-1',
      userId: 'u',
      accessToken: 't',
    });
    expect(computeTrueNest).toHaveBeenCalledWith(
      expect.objectContaining({ sheetWidthMm: 1524, sheetLengthMm: 3048 }),
    );
  });

  it('with nothing costed yet, nests on the reference standard sheet (1219.2 x 2438.4)', async () => {
    const computeTrueNest = jest.fn(() =>
      Promise.resolve({ result: { partsPerSheet: 12, utilizationPct: 0 }, reason: '' }),
    );
    const { service } = buildService(computeTrueNest, {
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
    });
    const result = await service.resolveGrossUsageForCalculator(validInputs, {
      itemId: 'item-1',
      userId: 'u',
      accessToken: 't',
    });
    expect(computeTrueNest).toHaveBeenCalledWith(
      expect.objectContaining({ sheetWidthMm: 1219.2, sheetLengthMm: 2438.4 }),
    );
    expect(result['Selected Sheet Width']).toBe(1219.2);
  });

  it('nests on the sheet the cost engine hands in and reproduces the RTP2 MAG2 FRONTFRAME figures end-to-end', async () => {
    const computeTrueNest = jest.fn(
      ({
        sheetWidthMm,
        sheetLengthMm,
      }: {
        sheetWidthMm: number;
        sheetLengthMm: number;
      }) =>
        Promise.resolve(
          sheetWidthMm === 1250 && sheetLengthMm === 2500
            ? { result: { partsPerSheet: 19, utilizationPct: 999 }, reason: '' }
            : { result: null, reason: 'does not fit' },
        ),
    );
    const { service } = buildService(computeTrueNest, {
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
    });

    const result = await service.resolveGrossUsageForCalculator(
      { ...validInputs, 'Sheet Width': 1250, 'Sheet Length': 2500 },
      { itemId: 'item-1', userId: 'u', accessToken: 't' },
    );

    expect(computeTrueNest).toHaveBeenCalledTimes(1);
    expect(result._gapReason).toBeUndefined();
    expect(result['Nest Method']).toBe('True Shape');
    expect(result['Selected Sheet Width']).toBe(1250);
    expect(result['Selected Sheet Length']).toBe(2500);
    expect(result['Parts Per Sheet']).toBe(19);
    expect(result['Sheet Weight']).toBeCloseTo(39.25, 1);
    expect(result['Gross Weight Per Part']).toBeCloseTo(2.066, 2);
    expect(result['Utilisation']).toBeCloseTo(59.7, 0);
  });

  it('includes batch-disclosure fields only when Batch Quantity is provided, and never uses them to derive Gross Weight Per Part', async () => {
    const computeTrueNest = jest.fn(
      ({
        sheetWidthMm,
        sheetLengthMm,
      }: {
        sheetWidthMm: number;
        sheetLengthMm: number;
      }) =>
        Promise.resolve(
          sheetWidthMm === 1250 && sheetLengthMm === 2500
            ? { result: { partsPerSheet: 19, utilizationPct: 999 }, reason: '' }
            : { result: null, reason: 'does not fit' },
        ),
    );
    const { service } = buildService(computeTrueNest, {
      flatPatternOutlinePointsMm: OUTLINE,
      flatPatternHolesMm: [],
    });

    const onRtp2Sheet = { ...validInputs, 'Sheet Width': 1250, 'Sheet Length': 2500 };
    const withoutBatch = await service.resolveGrossUsageForCalculator(onRtp2Sheet, {
      itemId: 'item-1',
      userId: 'u',
      accessToken: 't',
    });
    expect(withoutBatch['Sheets Required']).toBeUndefined();

    const withBatch = await service.resolveGrossUsageForCalculator(
      { ...onRtp2Sheet, 'Batch Quantity': 250 },
      { itemId: 'item-1', userId: 'u', accessToken: 't' },
    );
    expect(withBatch['Sheets Required']).toBe(14);
    expect(withBatch['Planned Parts']).toBe(266);
    expect(withBatch['Excess Positions']).toBe(16);
    expect(withBatch['Actual Batch Gross Material']).toBeCloseTo(549.5, 0);
    expect(withBatch['Gross Weight Per Part']).toBe(
      withoutBatch['Gross Weight Per Part'],
    );
  });
});
