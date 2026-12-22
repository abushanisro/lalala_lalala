import type {
  RoughingOption,
  StockMachiningOption,
  StockMachiningRoughing,
  StockMachiningSaw,
  StockMachiningStock,
  StockMachiningSummary,
} from '@/lib/costing/stock-machining-view';

const BAR_END_NOTE =
  'Bar end that makes no part: automatic band saws leave 35-190 mm, bar feeders 2-6 in; 6 in taken (saw builders\' published remnant lengths; Production Machining, "Bar feeder basics")';
const NO_BORE =
  'a tube is stock for a part with a bore through its whole length on its axis; this part has none';

export const SHAFT_INDIA_STOCK: StockMachiningStock = {
  form: 'round_bar',
  sizeLabel: '20 mm round bar',
  boughtAMm: 20,
  boughtBMm: null,
  requiredAMm: 19,
  requiredBMm: null,
  requiredLengthMm: 42,
  allowance: { endMm: 5, widthMm: 2.5, heightMm: 2.5, setInCostGuide: false },
  endAllowanceMm: 6.5,
  unitSystem: 'metric',
  piece: { lengthMm: 45, widthMm: null, thicknessMm: null },
  cutWidthMm: 0.889,
  cutOff: 'saw',
  partsPerStock: 129,
  stocksForBatch: 1,
  stockLengthMm: 6096,
  stockWidthMm: null,
  virtualPlate: false,
  barEndMm: 152.4,
  utilizationPct: 17.8,
  purchasedKg: 0.040084,
  pieceKg: 0.03817,
  partKg: 0.007144,
};

export const SHAFT_INDIA_SAW: StockMachiningSaw = {
  machineName: 'DoAll 3613-1 Vert',
  bundleBars: 1,
  bundleBasis:
    '1 bar a cut: the saw holds 1120, maxPartsPerBundleBandSaw 18, the batch needs 1',
  cuttingRateMm2Min: 8064.5,
  cutSec: 2.337,
  feedSec: 0.46,
  loadSec: 0.155,
  unloadSec: 5,
  cycleSec: 7.952,
};

export const SHAFT_INDIA: StockMachiningSummary = {
  rule: { form: 'round_bar', basis: 'a turned part, 14 mm at its largest diameter' },
  stock: SHAFT_INDIA_STOCK,
  fallback: null,
  options: [
    {
      form: 'round_bar',
      sizeLabel: '20 mm round bar',
      unavailable: null,
      materialCost: 0.1185,
      sawCost: 0.02,
      chosen: true,
    },
    {
      form: 'hex_bar',
      sizeLabel: '16 mm A/F hex bar',
      unavailable: null,
      materialCost: 0.0944,
      sawCost: 0.02,
      chosen: false,
    },
    {
      form: 'rectangular_bar',
      sizeLabel: '25 mm x 20 mm rectangular bar',
      unavailable: null,
      materialCost: 0.23,
      sawCost: 0.02,
      chosen: false,
    },
    {
      form: 'square_bar',
      sizeLabel: '25 mm x 25 mm square bar',
      unavailable: null,
      materialCost: 0.2744,
      sawCost: 0.02,
      chosen: false,
    },
    {
      form: 'plate',
      sizeLabel: '20 mm plate, 45 mm x 25 mm blank',
      unavailable: null,
      materialCost: 0.2615,
      sawCost: 0.02,
      chosen: false,
    },
    {
      form: 'round_tube',
      sizeLabel: '20 mm x 6 mm bore round tube',
      unavailable: null,
      materialCost: 0.1419,
      sawCost: 0.02,
      chosen: false,
    },
    {
      form: 'billet',
      sizeLabel: '45 mm x 25 mm x 20 mm billet',
      unavailable: null,
      materialCost: 0.2616,
      sawCost: 0.02,
      chosen: false,
    },
  ],
  saw: SHAFT_INDIA_SAW,
  sawMissing: null,
  scrapCredit: { enabled: false, percent: 9, credit: 0 },
  partSource: 'measured',
  asSuppliedFaceIds: { curvedWall: [], planarFace: [] },
  endFaceIds: [5, 22],
  stockLabel: '20 mm round bar, 45 mm piece, 129 per 6096 mm bar',
  notes: [BAR_END_NOTE],
};

export const SHAFT_USA_STOCK: StockMachiningStock = {
  form: 'round_bar',
  sizeLabel: '5/8" round bar',
  boughtAMm: 15.875,
  boughtBMm: null,
  requiredAMm: 15.875,
  requiredBMm: null,
  requiredLengthMm: 32,
  allowance: { endMm: 0, widthMm: 0, heightMm: 0, setInCostGuide: true },
  endAllowanceMm: 3.05,
  unitSystem: 'US',
  piece: { lengthMm: 38.1, widthMm: null, thicknessMm: null },
  cutWidthMm: 2.5,
  cutOff: 'parting',
  partsPerStock: 146,
  stocksForBatch: 1,
  stockLengthMm: 6096,
  stockWidthMm: null,
  virtualPlate: false,
  barEndMm: 152.4,
  utilizationPct: 32,
  purchasedKg: 0.022314,
  pieceKg: 0.020361,
  partKg: 0.007144,
};

export const SHAFT_USA_AS_SUPPLIED: StockMachiningSummary = {
  rule: { form: 'round_bar', basis: 'a turned part, 15.875 mm at its largest diameter' },
  stock: SHAFT_USA_STOCK,
  fallback: null,
  options: [
    {
      form: 'round_bar',
      sizeLabel: '5/8" round bar',
      unavailable: null,
      materialCost: 0.131,
      sawCost: null,
      chosen: true,
    },
    {
      form: 'hex_bar',
      sizeLabel: '5/8" A/F hex bar',
      unavailable: null,
      materialCost: 0.1633,
      sawCost: null,
      chosen: false,
    },
  ],
  saw: null,
  sawMissing:
    'A bar-fed lathe takes the whole bar and parts each piece off: no band saw cuts it.',
  scrapCredit: { enabled: false, percent: 9, credit: 0 },
  partSource: 'measured',
  asSuppliedFaceIds: { curvedWall: [9], planarFace: [] },
  endFaceIds: [5, 22],
  stockLabel: '5/8" round bar, 38.1 mm piece, 146 per 6096 mm bar',
  notes: [
    'Stock on each side and each end set in the Cost Guide: 0 mm.',
    BAR_END_NOTE,
  ],
};

export const STIFFNER_PLATE_STOCK: StockMachiningStock = {
  form: 'plate',
  sizeLabel: '9/16" plate, 7" x 2.25" blank',
  boughtAMm: 14.2875,
  boughtBMm: null,
  requiredAMm: 13,
  requiredBMm: 52,
  requiredLengthMm: 169.5,
  allowance: { endMm: 5, widthMm: 5, heightMm: 2.5, setInCostGuide: false },
  endAllowanceMm: 9.15,
  unitSystem: 'US',
  piece: { lengthMm: 177.8, widthMm: 57.15, thicknessMm: 14.2875 },
  cutWidthMm: 0.889,
  cutOff: 'saw',
  partsPerStock: 35,
  stocksForBatch: 3,
  stockLengthMm: 914.4,
  stockWidthMm: 457.2,
  virtualPlate: false,
  barEndMm: null,
  utilizationPct: 8.9,
  purchasedKg: 0.460781,
  pieceKg: 0.391984,
  partKg: 0.041063,
};

export const STIFFNER_PLATE: StockMachiningSummary = {
  rule: { form: 'rectangular_bar', basis: 'its section is 42 x 8 mm' },
  stock: STIFFNER_PLATE_STOCK,
  fallback: null,
  options: [
    {
      form: 'round_bar',
      sizeLabel: '2" round bar',
      unavailable: null,
      materialCost: 5.4283,
      sawCost: 0.37,
      chosen: false,
    },
    {
      form: 'rectangular_bar',
      sizeLabel: '2.25" x 9/16" rectangular bar',
      unavailable: null,
      materialCost: 2.6931,
      sawCost: 0.23,
      chosen: false,
    },
    {
      form: 'plate',
      sizeLabel: '9/16" plate, 7" x 2.25" blank',
      unavailable: null,
      materialCost: 3.1586,
      sawCost: 0.52,
      chosen: true,
    },
    {
      form: 'round_tube',
      sizeLabel: null,
      unavailable: NO_BORE,
      materialCost: null,
      sawCost: null,
      chosen: false,
    },
    {
      form: 'billet',
      sizeLabel: '7" x 2.25" x 9/16" billet',
      unavailable: null,
      materialCost: 3.1602,
      sawCost: 0.43,
      chosen: false,
    },
  ],
  saw: {
    machineName: 'DoAll 3613-1 Vert',
    bundleBars: 1,
    bundleBasis: 'plate is cut one at a time',
    cuttingRateMm2Min: 8064.5,
    cutSec: 24.975,
    feedSec: 2.195,
    loadSec: 0.857,
    unloadSec: 5,
    cycleSec: 33.027,
  },
  sawMissing: null,
  scrapCredit: { enabled: true, percent: 9, credit: 0.28097 },
  partSource: 'measured',
  asSuppliedFaceIds: { curvedWall: [], planarFace: [] },
  endFaceIds: [9, 15],
  stockLabel: '9/16" plate, 7" x 2.25" blank, 35 per 914.4 x 457.2 mm plate',
  notes: [BAR_END_NOTE],
};

export const STIFFNER_TUBE_ASKED: StockMachiningSummary = {
  ...STIFFNER_PLATE,
  stock: {
    ...STIFFNER_PLATE_STOCK,
    form: 'billet',
    sizeLabel: '7" x 2.25" x 9/16" billet',
    boughtAMm: 14.2875,
    piece: { lengthMm: 177.8, widthMm: 57.15, thicknessMm: 14.2875 },
    utilizationPct: 8.9,
    purchasedKg: 0.460781,
    pieceKg: 0.391984,
  },
  fallback: `The Cost Guide's round tube is not available: ${NO_BORE}. Priced as a billet cut from plate.`,
  options: STIFFNER_PLATE.options.map((o) => ({ ...o, chosen: o.form === 'billet' })),
  scrapCredit: { enabled: false, percent: 9, credit: 0 },
  stockLabel: '7" x 2.25" x 9/16" billet, 35 per 914.4 x 457.2 mm plate',
};

const NO_PLASMA_FEED =
  'sm_reference_data nestingCutRate PlasmaCut holds no feed data for Aluminum, ANSI 6061';
const NO_OXYFUEL_FEED =
  'sm_reference_data nestingCutRate OxyFuelCut holds no feed data for Aluminum, ANSI 6061';

export const STIFFNER_ROUGHING: StockMachiningRoughing = {
  technique: 'all_bulk_milling',
  label: 'All Bulk Milling',
  source: 'default',
  defaultTechnique: 'all_bulk_milling',
  fallback: null,
  options: [
    {
      technique: 'all_bulk_milling',
      label: 'All Bulk Milling',
      chosen: true,
      unavailable: null,
      partsPerPlate: 35,
      materialCost: 3.4274,
      separation: {
        process: 'Band Saw',
        machineClass: 'band_saw',
        machineName: 'DoAll 3613-1 Vert',
        cost: 0.52,
        timeSec: 33.027,
      },
      bulkVolumeMm3: 105204.32,
      processes: [],
    },
    {
      technique: 'perimeter_milling_dropoff',
      label: 'Perimeter Milling with Drop-off',
      chosen: false,
      unavailable: null,
      partsPerPlate: 40,
      materialCost: 2.9989,
      separation: {
        process: 'Perimeter Milling',
        machineClass: null,
        machineName: null,
        cost: 3.26,
        timeSec: 140.019,
      },
      bulkVolumeMm3: 32299.92,
      processes: [],
    },
    {
      technique: 'plate_cutting_dropoff',
      label: 'Plate Cutting with Drop-off',
      chosen: false,
      unavailable: null,
      partsPerPlate: 40,
      materialCost: 2.9989,
      separation: {
        process: 'Waterjet Cut',
        machineClass: 'waterjet',
        machineName: 'OMAX 55100',
        cost: 1.4575,
        timeSec: 78.6,
      },
      bulkVolumeMm3: 61840.61,
      processes: [
        {
          process: 'Laser Cut',
          chosen: false,
          unavailable: null,
          machineClass: 'fiber_laser',
          machineName: 'Durma HD-F 3015 4kW Fiber',
          partsPerPlate: 35,
          materialCost: 3.4274,
          cutCost: 1.6449,
        },
        {
          process: 'Plasma Cut',
          chosen: false,
          unavailable: NO_PLASMA_FEED,
          machineClass: null,
          machineName: null,
          partsPerPlate: null,
          materialCost: null,
          cutCost: null,
        },
        {
          process: 'Oxyfuel Cut',
          chosen: false,
          unavailable: NO_OXYFUEL_FEED,
          machineClass: null,
          machineName: null,
          partsPerPlate: null,
          materialCost: null,
          cutCost: null,
        },
        {
          process: 'Waterjet Cut',
          chosen: true,
          unavailable: null,
          machineClass: 'waterjet',
          machineName: 'OMAX 55100',
          partsPerPlate: 40,
          materialCost: 2.9989,
          cutCost: 1.4575,
        },
      ],
    },
  ],
};
export function techniqueOf(
  s: Pick<StockMachiningSummary, 'roughing'>,
  technique: string,
): RoughingOption {
  const option = s.roughing?.options.find((o) => o.technique === technique);
  if (!option) throw new Error(`the quote lists no ${technique}`);
  return option;
}
const quoting = (technique: string): StockMachiningRoughing => ({
  ...STIFFNER_ROUGHING,
  technique,
  label: techniqueOf({ roughing: STIFFNER_ROUGHING }, technique).label,
  source: 'cost_guide',
  options: STIFFNER_ROUGHING.options.map((o) => ({
    ...o,
    chosen: o.technique === technique,
  })),
});

export const STIFFNER_PLATE_ROUGHING: StockMachiningSummary = {
  ...STIFFNER_PLATE,
  scrapCredit: { enabled: false, percent: 9, credit: 0 },
  roughing: STIFFNER_ROUGHING,
};

export const STIFFNER_PERIMETER_MILLED: StockMachiningSummary = {
  ...STIFFNER_PLATE_ROUGHING,
  stock: {
    ...STIFFNER_PLATE_STOCK,
    sizeLabel: '9/16" plate, 159.5 x 42 mm outline',
    piece: { lengthMm: 159.5, widthMm: 42, thicknessMm: 14.2875 },
    cutWidthMm: 10,
    partsPerStock: 40,
    utilizationPct: 10.2,
    purchasedKg: 0.403183,
    pieceKg: 0.195142,
  },
  options: STIFFNER_PLATE.options.map((o) =>
    o.chosen
      ? {
          ...o,
          sizeLabel: '9/16" plate, 159.5 x 42 mm outline',
          materialCost: 2.9989,
          sawCost: null,
        }
      : o,
  ),
  roughing: quoting('perimeter_milling_dropoff'),
  saw: null,
  sawMissing:
    'The plate is loaded on the mill whole and the mill cuts each part out of it: no band saw cuts it.',
  stockLabel:
    '9/16" plate, 159.5 x 42 mm outline, 40 per 914.4 x 457.2 mm plate, perimeter milled',
};

export const STIFFNER_PLATE_CUT: StockMachiningSummary = {
  ...STIFFNER_PLATE_ROUGHING,
  stock: {
    ...STIFFNER_PLATE_STOCK,
    sizeLabel: '9/16" plate, 169.5 x 52 mm cut blank',
    piece: { lengthMm: 169.5, widthMm: 52, thicknessMm: 14.2875 },
    cutWidthMm: 5.08,
    partsPerStock: 40,
    utilizationPct: 10.2,
    purchasedKg: 0.403183,
    pieceKg: 0.274902,
  },
  roughing: quoting('plate_cutting_dropoff'),
  saw: null,
  sawMissing:
    'A plate cutting process cuts each part out of the plate: no band saw cuts it.',
  stockLabel:
    '9/16" plate, 169.5 x 52 mm cut blank, 40 per 914.4 x 457.2 mm plate, Waterjet Cut',
};

const NO_OUTLINE =
  "the part's analysis holds no plate outline: the next analysis measures the plate outline, and it starts by itself";
export const STIFFNER_NO_OUTLINE: StockMachiningSummary = {
  ...STIFFNER_PLATE_ROUGHING,
  roughing: {
    ...STIFFNER_ROUGHING,
    source: 'cost_guide',
    fallback: `The Cost Guide's roughing technique, Perimeter Milling with Drop-off, is not available: ${NO_OUTLINE}. All Bulk Milling is quoted.`,
    options: STIFFNER_ROUGHING.options.map((o) =>
      o.technique === 'all_bulk_milling'
        ? o
        : {
            ...o,
            unavailable: NO_OUTLINE,
            partsPerPlate: null,
            materialCost: null,
            separation: null,
            bulkVolumeMm3: null,
            processes: [],
          },
    ),
  },
};

export function optionOf(s: StockMachiningSummary, form: string): StockMachiningOption {
  const option = s.options.find((o) => o.form === form);
  if (!option) throw new Error(`the quote lists no ${form}`);
  return option;
}
