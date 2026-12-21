import {
  operationOf,
  packRowOf,
  type CostSummaryLike,
  type PackItemLike,
  type PackQuoteRates,
} from '../../../modules/drawing-packs/drawing-pack-row';

import type { KeptSheetReading } from '../../../modules/drawing-readings/drawing-sheet-metal';

const item: PackItemLike = {
  id: 'i1',
  name: 'Bracket',
  partNumber: 'P-1',
  material: 'ALU 5 mm',
  materialGrade: null,
  file2dPath: 'u/p/bom-items/i1/2d/1734567890123_bracket.pdf',
  fileDxfPath: 'u/p/bom-items/i1/dxf/1734567890124_bracket-flat-pattern.dxf.gz',
  cutLengthMm: 600,
  pierceCount: 2,
  bendCount: 2,
  sheetThicknessMm: 5,
};

const summary: CostSummaryLike = {
  totalCost: 120,
  totalProcessCost: 20,
  materialCost: 100,
  materialCostPerKg: 400,
  grossWeightKg: 0.3,
  materialGrade: 'Aluminum 5052',
  currency: 'INR',
  currencySymbol: '₹',
  blankSpec: {
    sheetWidthMm: 1250,
    sheetLengthMm: 2500,
    kerfMm: 1,
    edgeMarginMm: 10,
    partsPerSheet: 200,
    sheetWeightKg: 42.2,
    utilizationPct: 80,
    grossWeightKg: 0.3,
    netWeightKg: 0.24,
    wasteKg: 0.06,
    nestingMethod: 'true_shape',
  },
  processLines: [
    {
      process: 'Laser Cutting',
      machineName: 'Laser',
      cycleTimeMin: 1.5,
      setupTimeMin: 10,
      hourlyRate: 600,
      runCost: 20,
      setupCost: 1,
      totalCost: 22,
    },
    {
      process: 'Press Brake',
      machineName: 'Brake',
      cycleTimeMin: 0.5,
      setupTimeMin: 15,
      hourlyRate: 300,
      runCost: 3,
      setupCost: 0.5,
      totalCost: 3.5,
    },
  ],
  costGaps: [],
};

const sheet = {
  version: '1',
  stock: { form: 'sheet', thicknessMm: 5, widthMm: null, stated: 'ALU 5 mm' },
  thicknessMm: 5,
  bends: [],
  inserts: [],
  otherWork: [],
  legs: [],
  legsMeasuredTo: 'not_stated',
  dxfPath: null,
  coating: null,
  flat: {
    source: 'drawing_flat_view',
    page: 2,
    view: 'v1',
    lengthMm: 200,
    widthMm: 300,
    areaMm2: 60_000,
    netAreaMm2: 58_000,
    cutLengthMm: 1100,
    pierceCount: 3,
    outline: null,
    holes: [],
    sizeChecks: [],
    weight: { statedG: 800, blankG: 783, deviation: -0.02, agrees: true },
    note: 'Measured from the flat pattern drawn on sheet 2.',
  },
  flatWhy: '',
  unsure: [],
  readAt: '',
} as KeptSheetReading;

describe('operationOf', () => {
  it('splits a line into machine time at its rate, the labour left of the run, setup and the rest', () => {
    const line = summary.processLines?.[0];
    if (!line) throw new Error('the summary has a laser line');
    expect(operationOf(line)).toEqual({
      process: 'Laser Cutting',
      machine: 'Laser',
      cycleSec: 90,
      setupMin: 10,
      machineCost: 15,
      labourCost: 5,
      setupCost: 1,
      otherCost: 1,
      totalCost: 22,
    });
  });
});

const ownRates: PackQuoteRates = {
  location: 'India',
  source: 'organization',
  rates: {
    materialOverheadPct: 4,
    processOverheadPct: 6,
    rejectionPct: 1,
    sgaPct: 5,
    profitPct: 12,
    packingPct: 2,
  },
};

describe('packRowOf', () => {
  it('lays a costed part out as the should-cost report row, priced ex-works at the factory rates', () => {
    const row = packRowOf(item, summary, sheet, 800, ownRates);
    expect(row).toMatchObject({
      drawing: 'bracket.pdf',
      costed: true,
      blankSource: 'drawing_flat_view',
      blankLengthMm: 300,
      blankWidthMm: 200,
      weightAgrees: true,
      hasDxf: true,
      partsPerSheet: 200,
      sheetWeightG: 42_200,
      cutLengthMm: 1100,
      pierces: 3,
      bends: 2,
      cuttingProcess: 'Laser Cutting',
      cuttingMin: 1.5,
      cycleSec: 120,
      netWeightG: 240,
      scrapWeightG: 60,
      grossWeightG: 300,
      grossMaterialCost: 120,
      scrapRecoveryCost: 20,
      materialCost: 100,
      machineCost: 17.5,
      labourCost: 5.5,
    });
    expect(row.partCost).toBe(120);
    expect(row.quote?.factory).toBe('India');
    expect(row.quote?.ratesFrom).toBe('organization');
    expect(row.quote?.lines.map((l) => [l.key, l.pct, l.amount])).toEqual([
      ['materialOverhead', 4, 4],
      ['processOverhead', 6, 1.2],
      ['rejection', 1, 1.2],
      ['sga', 5, 6],
      ['profit', 12, 14.4],
      ['packing', 2, 2.4],
    ]);
    expect(row.quote?.additions).toBeCloseTo(29.2, 6);
    expect(row.quote?.total).toBeCloseTo(149.2, 6);
  });

  it("uses whichever rates the factory has, the organization's own or the default, and says which", () => {
    const row = packRowOf(item, summary, sheet, 800, { ...ownRates, source: 'default' });
    expect(row.quote?.ratesFrom).toBe('default');
    expect(row.quote?.lines.find((l) => l.key === 'profit')?.amount).toBeCloseTo(14.4, 6);
  });

  it('leaves the ex-works price out and says so when the factory has no rates', () => {
    const row = packRowOf(item, summary, sheet, 800, null);
    expect(row.partCost).toBe(120);
    expect(row.quote).toBeNull();
    expect(row.notes).toContain(
      'No ex-works rates for this factory, so the ex-works price is left out.',
    );
  });

  it('is a row with no cost and says why, for a part not costed yet', () => {
    const row = packRowOf(
      item,
      null,
      { ...sheet, flat: null, flatWhy: 'No view is the blank.' },
      null,
      ownRates,
    );
    expect(row.costed).toBe(false);
    expect(row.partCost).toBeNull();
    expect(row.notes).toEqual(['No view is the blank.', 'Not costed yet.']);
  });
});
