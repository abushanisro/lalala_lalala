import { BomItemCostingService } from '../../../../../modules/bom-items/bom-item-costing.service';
import {
  blankBoreStock,
  blankCostComparisonOf,
  blankTurningStock,
  nearNetBlankOf,
  nearNetBlankResult,
  nearNetSummary,
  withNearNetBlank,
} from '../../../../../modules/bom-items/costing/near-net/near-net-blank';

import type { CostSummaryDto } from '../../../../../modules/bom-items/dto/cost-breakdown.dto';
import type { BlankComparison } from '../../../../../modules/bom-items/services/blank-model.service';

const face = (
  id: number,
  state: 'as_supplied' | 'allowance' | 'cut_from_solid' | 'not_read',
  allowance: number | null = null,
) => ({
  face_id: id,
  stable_face_id: `s${id}`,
  surface: 'plane',
  area_mm2: 1000,
  state,
  allowance_mm:
    allowance == null ? null : { min: allowance, mean: allowance, max: allowance },
  stock_mm: state === 'cut_from_solid' ? 10 : null,
});
const COMPARISON: BlankComparison = {
  comparison_version: 'near-net-1',
  aligned: true,
  misalignment: null,
  target_volume_mm3: 320_000,
  source_volume_mm3: 357_120,
  removed_volume_mm3: 37_120,
  allowance_mm: { min: 2, mean: 3.14, max: 6 },
  allowance_volume_mm3: 35_200,
  other_removed_volume_mm3: 1_920,
  faces: [
    face(0, 'allowance', 2),
    face(1, 'allowance', 6),
    face(2, 'as_supplied'),
    face(3, 'as_supplied'),
    face(4, 'cut_from_solid'),
    face(5, 'not_read'),
  ],
};
const item = (over: Partial<BlankComparison> = {}) => ({
  blankComparison: { ...COMPARISON, ...over },
  blankModelName: 'forging.step',
});
const usableBlank = (over: Partial<BlankComparison> = {}) => {
  const blank = nearNetBlankOf(item(over));
  if (!blank) throw new Error('the comparison gives no usable blank');
  return blank;
};

describe('the near-net blank a part is machined from', () => {
  it('is the blank of a part whose two models were compared in one frame', () => {
    const blank = nearNetBlankOf(item());
    expect(blank?.fileName).toBe('forging.step');
    expect(blank?.asSuppliedFaceIds).toEqual([2, 3]);
  });

  it.each([
    ['no blank at all', { blankComparison: null, blankModelName: null }],
    [
      'two models that are not in one frame',
      item({
        aligned: false,
        misalignment: 'outside the blank',
        faces: undefined,
        removed_volume_mm3: undefined,
      }),
    ],
    ['a comparison with no faces', item({ faces: undefined })],
    ['a comparison with no removed volume', item({ removed_volume_mm3: undefined })],
    ['a blank smaller than the part', item({ source_volume_mm3: 300_000 })],
    ['a blank with no volume', item({ source_volume_mm3: 0 })],
  ])('gives no blank for %s: the part is then costed from stock', (_, given) => {
    expect(nearNetBlankOf(given)).toBeNull();
  });

  it('the piece the machine starts from is the blank itself: its volume, so the metal removed is exact', () => {
    const piece = nearNetBlankResult(usableBlank());
    expect(piece).toEqual({
      form: 'near_net_blank',
      sizeLabel: 'near-net blank (forging.step)',
      billetVolMm3: 357_120,
      utilizationPct: 89.6,
      sizeSource: "The part's blank model, compared with the part's own model",
      turningStock: {
        radialStockMm: {},
        notReadRingIds: [],
        endStockMm: null,
        source: "The part's blank model, compared with the part's own model",
      },
    });
    expect(Object.keys(piece)).not.toEqual(
      expect.arrayContaining([
        'barDiameterMm',
        'endAllowanceMm',
        'facing',
        'purchasedVolMm3',
      ]),
    );
  });

  it('the quote says what it is machined from, what comes off, what is left as forged and how the metal is priced', () => {
    const cost = {
      warnings: ['an earlier note'],
      processLines: [],
      materialCost: 10,
    } as unknown as CostSummaryDto;
    const priced = withNearNetBlank(
      cost,
      usableBlank(),
      'The blank is priced by weight at the plate price.',
    );
    expect(priced.nearNetBlank).toEqual({
      fileName: 'forging.step',
      blankVolumeMm3: 357_120,
      partVolumeMm3: 320_000,
      removedVolumeMm3: 37_120,
      faces: { asSupplied: 2, allowance: 2, cutFromSolid: 1, notRead: 1 },
      allowanceMm: { min: 2, mean: 3.14, max: 6 },
      priceBasis: 'The blank is priced by weight at the plate price.',
    });
    expect(priced.warnings).toEqual([
      'an earlier note',
      'Machined from its near-net blank (forging.step): 37.12 cm³ is machined off a blank of 357.12 cm³.',
      '2 face(s) are left as the blank made them and are not machined.',
      'Stock on the machined faces: 2 to 6 mm (mean 3.14 mm), on 2 face(s).',
      '1 face(s) bound features cut from solid metal (the blank does not have them).',
      '1 face(s) could not be read against the blank and are planned as machined.',
      'The blank is priced by weight at the plate price.',
    ]);
    expect(priced.materialCost).toBe(10);
  });

  it('says a thing once however often the blank is put on the quote', () => {
    const blank = usableBlank();
    const once = withNearNetBlank(
      { warnings: [], processLines: [] } as unknown as CostSummaryDto,
      blank,
      'priced so',
    );
    expect(withNearNetBlank(once, blank, 'priced so').warnings).toEqual(once.warnings);
  });

  it('a blank that leaves no face untouched and carries no measured stock says only what is true of it', () => {
    const all = usableBlank({ faces: [face(0, 'cut_from_solid')], allowance_mm: null });
    expect(nearNetSummary(all, 'p')).toMatchObject({
      faces: { asSupplied: 0, allowance: 0, cutFromSolid: 1, notRead: 0 },
      allowanceMm: null,
    });
    const notes = withNearNetBlank(
      { warnings: [], processLines: [] } as unknown as CostSummaryDto,
      all,
      'p',
    ).warnings;
    expect(notes.some((n) => n.includes('left as the blank made them'))).toBe(false);
    expect(notes.some((n) => n.startsWith('Stock on the machined faces'))).toBe(false);
  });
});

describe('a part machined from its blank compared with the same part machined from stock', () => {
  const quote = (over: Partial<CostSummaryDto>) =>
    ({
      materialCost: 0,
      totalProcessCost: 0,
      totalCost: 0,
      grossWeightKg: 0,
      cycleTimes: { totalMin: 0 },
      currency: 'INR',
      currencySymbol: '₹',
      ...over,
    }) as unknown as CostSummaryDto;
  const piece = (sizeLabel: string, grossWeightKg: number, wasteKg: number) =>
    ({
      form: 'billet',
      sizeLabel,
      grossWeightKg,
      netWeightKg: grossWeightKg - wasteKg,
      utilizationPct: 0,
      wasteKg,
      wasteCost: 0,
    }) as CostSummaryDto['blankSpec'];
  const blank = nearNetSummary(usableBlank(), 'priced so');
  const fromStock = quote({
    materialCost: 120.4,
    totalProcessCost: 484.16,
    totalCost: 604.56,
    cycleTimes: { totalMin: 1673.5 } as CostSummaryDto['cycleTimes'],
    setupCount: 3,
    blankSpec: piece('billet 200 x 120 x 60', 11.2, 8.7),
  });
  const withBlank = quote({
    materialCost: 31.1,
    totalProcessCost: 346.52,
    totalCost: 377.62,
    cycleTimes: { totalMin: 1062.9 } as CostSummaryDto['cycleTimes'],
    setupCount: 3,
    blankSpec: piece('near-net blank (forging.step)', 2.8, 0.3),
    nearNetBlank: blank,
  });

  it('each side says the piece it starts from, the metal bought and machined off, the time, the setups and the cost', () => {
    const both = blankCostComparisonOf(withBlank, fromStock);
    expect(both.fromStock).toEqual({
      startsFrom: 'billet 200 x 120 x 60',
      boughtKg: 11.2,
      materialCost: 120.4,
      removedKg: 8.7,
      processCost: 484.16,
      cycleTimeMin: 1673.5,
      setups: 3,
      totalCost: 604.56,
    });
    expect(both.fromBlank).toEqual({
      startsFrom: 'near-net blank (forging.step)',
      boughtKg: 2.8,
      materialCost: 31.1,
      removedKg: 0.3,
      processCost: 346.52,
      cycleTimeMin: 1062.9,
      setups: 3,
      totalCost: 377.62,
    });
    expect(both.blank).toBe(blank);
    expect(both).toMatchObject({ currency: 'INR', currencySymbol: '₹' });
  });

  it('the saving is from stock less from the blank, rounded as money, minutes and kilograms are shown', () => {
    expect(blankCostComparisonOf(withBlank, fromStock).saving).toEqual({
      totalCost: 226.94,
      materialCost: 89.3,
      processCost: 137.64,
      cycleTimeMin: 610.6,
      removedKg: 8.4,
    });
  });

  it('a blank that costs more than stock shows a negative saving: nothing is hidden', () => {
    const dearer = { ...withBlank, totalCost: 700, materialCost: 353.48 };
    expect(blankCostComparisonOf(dearer, fromStock).saving).toMatchObject({
      totalCost: -95.44,
      materialCost: -233.08,
    });
  });

  it('each side is rounded as it is shown, and the saving is the difference of the shown figures', () => {
    const raw = blankCostComparisonOf(
      {
        ...withBlank,
        materialCost: 21.270120000000002,
        totalProcessCost: 356.35389323975295,
        totalCost: 377.6240132397529,
        cycleTimes: { totalMin: 1084.11 },
      } as CostSummaryDto,
      {
        ...fromStock,
        materialCost: 101.93115848061176,
        totalProcessCost: 502.6248413014209,
        totalCost: 604.5559997820326,
        cycleTimes: { totalMin: 1695.46 },
      } as CostSummaryDto,
    );
    expect(raw.fromBlank).toMatchObject({
      materialCost: 21.27,
      processCost: 356.35,
      totalCost: 377.62,
      cycleTimeMin: 1084.1,
    });
    expect(raw.fromStock).toMatchObject({
      materialCost: 101.93,
      processCost: 502.62,
      totalCost: 604.56,
      cycleTimeMin: 1695.5,
    });
    expect(raw.saving).toMatchObject({
      materialCost: 80.66,
      processCost: 146.27,
      totalCost: 226.94,
      cycleTimeMin: 611.4,
    });
  });

  it('a part with no usable blank has only its from-stock side', () => {
    expect(blankCostComparisonOf(fromStock, fromStock)).toEqual({
      currency: 'INR',
      currencySymbol: '₹',
      fromBlank: null,
      fromStock: blankCostComparisonOf(withBlank, fromStock).fromStock,
      saving: null,
      blank: null,
    });
  });

  it('weights are not made up when the material has no density on file', () => {
    const noDensity = quote({ totalCost: 10, blankSpec: piece('billet', 0, 0) });
    expect(
      blankCostComparisonOf({ ...noDensity, nearNetBlank: blank }, noDensity),
    ).toMatchObject({
      fromStock: { boughtKg: null, removedKg: null },
      fromBlank: { boughtKg: null, removedKg: null },
      saving: { removedKg: null },
    });
  });
});

describe('the stock a near-net blank leaves for a lathe', () => {
  const round = (
    id: number,
    state: 'as_supplied' | 'allowance' | 'cut_from_solid' | 'not_read',
    stock: { min: number; mean: number; max: number } | null = null,
    solid: number | null = null,
  ) => ({
    face_id: id,
    stable_face_id: `s${id}`,
    surface: 'cylinder',
    area_mm2: 1000,
    state,
    allowance_mm: stock,
    stock_mm: solid,
  });
  const ring = (id: string, diameterMm: number, faceIds: number[]) => ({
    id,
    diameterMm,
    lengthMm: 40,
    faceIds,
  });
  const shaft = (over: Partial<BlankComparison> = {}) =>
    usableBlank({
      face_tolerance_mm: 0.05,
      target_bbox: [0, -20, -20, 120, 20, 20],
      source_bbox: [-2, -23, -23, 123.5, 23, 23],
      faces: [
        round(0, 'allowance', { min: 1.8, mean: 2.4, max: 3 }),
        round(1, 'allowance', { min: 2, mean: 2, max: 2 }),
        round(2, 'as_supplied'),
        round(3, 'not_read'),
        round(4, 'cut_from_solid', null, 6),
      ],
      ...over,
    });

  it("over a diameter it is the greatest stock in front of that diameter's faces: the cut starts where the stock is deepest", () => {
    expect(blankTurningStock(shaft(), [ring('od_0', 40, [0, 1])]).radialStockMm).toEqual({
      od_0: 3,
    });
  });

  it('a diameter the blank already made carries none, and is not called unread', () => {
    const stock = blankTurningStock(shaft(), [
      ring('od_0', 40, [0]),
      ring('od_1', 30, [2]),
    ]);
    expect(stock.radialStockMm).toEqual({ od_0: 3 });
    expect(stock.notReadRingIds).toEqual([]);
  });

  it('a diameter none of whose faces was read, or whose faces are not in the comparison, is named', () => {
    expect(
      blankTurningStock(shaft(), [
        ring('od_0', 40, [3]),
        ring('od_1', 30, [99]),
        ring('od_2', 30, []),
      ]).notReadRingIds,
    ).toEqual(['od_0', 'od_1', 'od_2']);
  });

  it('a diameter buried in solid metal takes the depth of that metal', () => {
    expect(blankTurningStock(shaft(), [ring('od_0', 40, [4])]).radialStockMm).toEqual({
      od_0: 6,
    });
  });

  it('on the ends it is how far the blank runs past the part along the turning axis', () => {
    expect(blankTurningStock(shaft(), [ring('od_0', 40, [0])]).endStockMm).toEqual([
      2, 3.5,
    ]);
  });

  it('the turning axis is the model axis whose cross-section is the largest turned diameter, whichever it is', () => {
    const alongZ = shaft({
      target_bbox: [-20, -20, 0, 20, 20, 120],
      source_bbox: [-23, -23, -1, 23, 23, 124],
    });
    expect(blankTurningStock(alongZ, [ring('od_0', 40, [0])]).endStockMm).toEqual([1, 4]);
  });

  it('an end the blank already made, or leaves within the reading tolerance, carries none', () => {
    const flush = shaft({ source_bbox: [0, -23, -23, 120.03, 23, 23] });
    expect(blankTurningStock(flush, [ring('od_0', 40, [0])]).endStockMm).toEqual([0, 0]);
  });

  it("nothing is said of the ends when the turning axis cannot be told from the part's box", () => {
    expect(
      blankTurningStock(shaft({ target_bbox: [0, -20, -20, 40, 20, 20] }), [
        ring('od_0', 40, [0]),
      ]).endStockMm,
    ).toBeNull();
    expect(
      blankTurningStock(shaft({ target_bbox: [0, -30, -20, 120, 30, 20] }), [
        ring('od_0', 40, [0]),
      ]).endStockMm,
    ).toBeNull();
    expect(
      blankTurningStock(shaft({ target_bbox: undefined }), [ring('od_0', 40, [0])])
        .endStockMm,
    ).toBeNull();
    expect(blankTurningStock(shaft(), []).endStockMm).toBeNull();
  });

  it('the piece the machine starts from carries it, so a lathe asks for no bar', () => {
    const piece = nearNetBlankResult(shaft(), [ring('od_0', 40, [0, 1])]);
    expect(piece.barDiameterMm).toBeUndefined();
    expect(piece.turningStock).toMatchObject({
      radialStockMm: { od_0: 3 },
      endStockMm: [2, 3.5],
    });
  });
});

describe('the holes a near-net blank already carries', () => {
  const blank = usableBlank();
  const stock = (faceIds: number[], diameterMm = 60) =>
    blankBoreStock(blank, [{ key: 'bore#0', diameterMm, faceIds }])['bore#0'];

  it('a forged bore carries the greatest stock on its wall: the boring starts where the stock is deepest', () => {
    expect(stock([0, 1])).toBe(6);
    expect(stock([0])).toBe(2);
  });

  it("a hole the blank made to size carries none, and is still the blank's", () => {
    expect(stock([2, 3])).toBe(0);
    expect(stock([0, 2])).toBe(2);
  });

  it("a hole the blank is solid at is not the blank's: it is drilled as from any stock", () => {
    expect(stock([4])).toBeUndefined();
    expect(stock([0, 4])).toBeUndefined();
  });

  it("a hole none of whose faces was read, or whose faces are not in the comparison, is not called the blank's", () => {
    expect(stock([5])).toBeUndefined();
    expect(stock([99])).toBeUndefined();
    expect(stock([])).toBeUndefined();
  });

  it('stock within the reading tolerance is none', () => {
    expect(
      blankBoreStock(usableBlank({ face_tolerance_mm: 2.5 }), [
        { key: 'bore#0', diameterMm: 60, faceIds: [0] },
      ]),
    ).toEqual({ 'bore#0': 0 });
  });

  it("stock as deep as the bore's radius is no bore in the blank: the blank has no opening there, and the hole is drilled", () => {
    expect(stock([1], 12)).toBeUndefined();
    expect(stock([1], 8)).toBeUndefined();
    expect(stock([1], 12.5)).toBe(6);
    expect(stock([0], 0)).toBeUndefined();
  });

  it('the stock a lathe is given says which holes the blank carries, and nothing of them when it carries none', () => {
    expect(
      blankTurningStock(
        blank,
        [],
        [
          { key: 'a#0', diameterMm: 60, faceIds: [0] },
          { key: 'b#0', diameterMm: 60, faceIds: [4] },
        ],
      ).boreStockMm,
    ).toEqual({ 'a#0': 2 });
    expect(
      blankTurningStock(blank, [], [{ key: 'b#0', diameterMm: 60, faceIds: [4] }])
        .boreStockMm,
    ).toBeUndefined();
    expect(
      nearNetBlankResult(blank, [], [{ key: 'a#0', diameterMm: 60, faceIds: [1] }])
        .turningStock?.boreStockMm,
    ).toEqual({ 'a#0': 6 });
  });

  it('a blank that carries every bore on the axis is open along it: the greatest stock on their walls goes with it', () => {
    const hole = (key: string, faceIds: number[]) => ({ key, diameterMm: 60, faceIds });
    expect(
      blankTurningStock(blank, [], [hole('a#0', [0]), hole('b#0', [1])])
        .throughBoreStockMm,
    ).toBe(6);
    expect(blankTurningStock(blank, [], [hole('a#0', [0])]).throughBoreStockMm).toBe(2);
    expect(
      blankTurningStock(blank, [], [hole('a#0', [0]), hole('b#0', [4])])
        .throughBoreStockMm,
    ).toBeUndefined();
    expect(blankTurningStock(blank, [], []).throughBoreStockMm).toBeUndefined();
  });
});

describe('the bores of a part a near-net blank is asked about', () => {
  const fg = {
    machining_features: {
      features: [
        {
          id: 'bore_1',
          type: 'SimpleHole',
          variant: 'blind',
          face_ids: [5, 6],
          params: { diameter_mm: 62, distance_from_axis_mm: 0 },
        },
        {
          id: 'cross_4',
          type: 'SimpleHole',
          variant: 'cross',
          face_ids: [7],
          params: { diameter_mm: 8, distance_from_axis_mm: 0 },
        },
        {
          id: 'bore_0',
          type: 'SimpleHole',
          variant: 'through',
          face_ids: [8],
          params: { diameter_mm: 8, distance_from_axis_mm: 31 },
        },
        {
          id: 'pcd_0',
          type: 'SimpleHole',
          variant: 'pcd_pattern',
          face_ids: [10],
          params: { diameter_mm: 5, distance_from_axis_mm: 0 },
        },
        {
          id: 'bore_9',
          type: 'SimpleHole',
          variant: 'blind',
          face_ids: [11],
          params: { diameter_mm: 5 },
        },
        {
          id: 'od_0',
          type: 'Ring',
          variant: 'outer_diameter',
          face_ids: [1],
          params: { diameter_mm: 74 },
        },
      ],
    },
    feature_graph_v2: {
      features: [
        { id: 'SimpleHole-blind_d62.0_c1', occurrences: [{ face_ids: [5, 6] }] },
        { id: 'SimpleHole-cross_d8.0_c1', occurrences: [{ face_ids: [7] }] },
        { id: 'SimpleHole-through_d8.0_c1', occurrences: [{ face_ids: [8] }] },
        { id: 'SimpleHole-pcd_pattern_d5.0_c1', occurrences: [{ face_ids: [10] }] },
        { id: 'SimpleHole-blind_d5.0_c1', occurrences: [{ face_ids: [11] }] },
      ],
    },
  };

  it('only a hole along the turning axis and on it: a lathe bores about its axis, and a forging is pierced about it', () => {
    expect(BomItemCostingService.boresOnTheTurningAxis(fg)).toEqual([
      { key: 'SimpleHole-blind_d62.0_c1#0', diameterMm: 62, faceIds: [5, 6] },
    ]);
  });

  it('a hole whose distance from the axis is not on file is not asked, and a part with no machining analysis has none', () => {
    expect(
      BomItemCostingService.boresOnTheTurningAxis({
        ...fg,
        machining_features: { features: [fg.machining_features.features[4]] },
      }),
    ).toEqual([]);
    expect(
      BomItemCostingService.boresOnTheTurningAxis({
        feature_graph_v2: fg.feature_graph_v2,
      }),
    ).toEqual([]);
    expect(BomItemCostingService.boresOnTheTurningAxis(null)).toEqual([]);
  });
});
