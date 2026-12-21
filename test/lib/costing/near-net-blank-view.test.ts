import { describe, expect, it } from 'vitest';

import {
  blankModelView,
  blankYieldPct,
  cm3,
  comparisonRows,
  engineKeys,
  faceGroups,
  faceLabel,
  isBlankModelFile,
  metalLine,
  mmRange,
  savingLine,
  stockFaces,
  type BlankComparison,
  type BlankCostComparison,
  type BlankFace,
  type StartingPieceQuote,
} from '@/lib/costing/near-net-blank-view';

const face = (
  id: number,
  state: BlankFace['state'],
  stock: [number, number] | null = null,
  surface = 'plane',
  solid: number | null = null,
): BlankFace => ({
  face_id: id,
  surface,
  area_mm2: 1000,
  state,
  allowance_mm: stock
    ? { min: stock[0], mean: (stock[0] + stock[1]) / 2, max: stock[1] }
    : null,
  stock_mm: solid,
});
const comparison = (
  faces: BlankFace[],
  over: Partial<BlankComparison> = {},
): BlankComparison => ({
  comparison_version: 'near-net-2',
  aligned: true,
  misalignment: null,
  target_volume_mm3: 320_000,
  source_volume_mm3: 400_000,
  removed_volume_mm3: 80_000,
  faces,
  ...over,
});

describe('the blank file a part page takes', () => {
  it('is a STEP file, whatever the case of its ending', () => {
    expect(['forging.step', 'FORGING.STP', ' blank.Step ']).toSatisfy((names: string[]) =>
      names.every(isBlankModelFile),
    );
    expect(['forging.stl', 'forging.x_t', 'step', 'forging.step.zip']).toSatisfy(
      (names: string[]) => !names.some(isBlankModelFile),
    );
  });
});

describe('lengths and volumes as the panel writes them', () => {
  it('a range of stock is one figure when it is even, both ends otherwise', () => {
    expect(mmRange(3, 3)).toBe('3 mm');
    expect(mmRange(2, 6.089)).toBe('2 to 6.09 mm');
    expect(mmRange(2.999, 3.001)).toBe('3 mm');
  });

  it('a volume is in cubic centimetres, to a tenth', () => {
    expect(cm3(569_195.331)).toBe('569.2 cm³');
  });

  it('a face is named by its kind of surface and its number', () => {
    expect(faceLabel({ face_id: 12, surface: 'plane' })).toBe('Flat face 12');
    expect(faceLabel({ face_id: 4, surface: 'cylinder' })).toBe('Round face 4');
    expect(faceLabel({ face_id: 7, surface: 'something_new' })).toBe('Face 7');
  });
});

describe("the part's faces by what the blank leaves on them", () => {
  const c = comparison([
    face(0, 'allowance', [2, 2]),
    face(1, 'allowance', [0.4, 6.089]),
    face(2, 'as_supplied'),
    face(3, 'as_supplied'),
    face(4, 'as_supplied'),
    face(5, 'cut_from_solid', null, 'cylinder', 12),
    face(6, 'cut_from_solid', null, 'cylinder', 30),
    face(7, 'not_read'),
  ]);

  it('are grouped in the order a machinist asks: what is cut, then what is left, then what was not read', () => {
    expect(faceGroups(c).map((g) => [g.state, g.count, g.faceIds])).toEqual([
      ['allowance', 2, [0, 1]],
      ['cut_from_solid', 2, [5, 6]],
      ['as_supplied', 3, [2, 3, 4]],
      ['not_read', 1, [7]],
    ]);
  });

  it('say the stock on the faces that carry some, and the depth of what is cut from solid', () => {
    const detail = Object.fromEntries(faceGroups(c).map((g) => [g.state, g.detail]));
    expect(detail).toEqual({
      allowance: '0.4 to 6.09 mm',
      cut_from_solid: '12 to 30 mm deep',
      as_supplied: null,
      not_read: null,
    });
  });

  it('leave out a group with no face, and are empty with no comparison', () => {
    expect(faceGroups(comparison([face(0, 'as_supplied')])).map((g) => g.state)).toEqual([
      'as_supplied',
    ]);
    expect(faceGroups(null)).toEqual([]);
    expect(faceGroups(comparison([], { faces: undefined }))).toEqual([]);
  });

  it('every face carrying stock is listed, the deepest first', () => {
    expect(stockFaces(c)).toEqual([
      {
        faceId: 1,
        label: 'Flat face 1',
        stock: '0.4 to 6.09 mm',
        maxMm: 6.089,
        areaMm2: 1000,
      },
      { faceId: 0, label: 'Flat face 0', stock: '2 mm', maxMm: 2, areaMm2: 1000 },
    ]);
    expect(stockFaces(undefined)).toEqual([]);
  });

  it('the share of the blank that ends in the part is a whole percentage, and absent without both volumes', () => {
    expect(blankYieldPct(c)).toBe(80);
    expect(blankYieldPct(comparison([], { source_volume_mm3: 0 }))).toBeNull();
    expect(blankYieldPct(null)).toBeNull();
  });
});

describe('the part from its blank beside the same part from stock', () => {
  const side = (over: Partial<StartingPieceQuote>): StartingPieceQuote => ({
    startsFrom: null,
    boughtKg: null,
    materialCost: 0,
    removedKg: null,
    processCost: 0,
    cycleTimeMin: 0,
    setups: null,
    totalCost: 0,
    ...over,
  });
  const fromStock = side({
    startsFrom: '110 mm round bar',
    boughtKg: 5.172,
    materialCost: 18.67,
    removedKg: 1.935,
    processCost: 20.69,
    cycleTimeMin: 83.8,
    setups: 2,
    totalCost: 39.36,
  });
  const fromBlank = side({
    startsFrom: 'near-net blank (forging.step)',
    boughtKg: 4.44,
    materialCost: 16.03,
    removedKg: 1.203,
    processCost: 15.41,
    cycleTimeMin: 62.5,
    setups: 2,
    totalCost: 31.43,
  });
  const both = (over: Partial<BlankCostComparison> = {}): BlankCostComparison => ({
    currency: 'USD',
    currencySymbol: '$',
    fromStock,
    fromBlank,
    blank: { priceBasis: 'priced so' },
    saving: {
      totalCost: 7.93,
      materialCost: 2.64,
      processCost: 5.28,
      cycleTimeMin: 21.3,
      removedKg: 0.732,
    },
    ...over,
  });

  it('is shown row by row, with the total last', () => {
    expect(comparisonRows(both())).toEqual([
      {
        label: 'Starts from',
        fromStock: '110 mm round bar',
        fromBlank: 'near-net blank (forging.step)',
      },
      { label: 'Metal bought', fromStock: '5.172 kg', fromBlank: '4.44 kg' },
      { label: 'Machined off', fromStock: '1.935 kg', fromBlank: '1.203 kg' },
      { label: 'Material utilization', fromStock: '62.6%', fromBlank: '72.9%' },
      { label: 'Machining time', fromStock: '83.8 min', fromBlank: '62.5 min' },
      { label: 'Setups', fromStock: '2', fromBlank: '2' },
      { label: 'Material', fromStock: '$18.67', fromBlank: '$16.03' },
      { label: 'Process', fromStock: '$20.69', fromBlank: '$15.41' },
      { label: 'Total per part', fromStock: '$39.36', fromBlank: '$31.43', total: true },
    ]);
  });

  it('a figure the quote does not have is a dash, never a zero', () => {
    const rows = comparisonRows(both({ fromStock: side({ totalCost: 10 }) }));
    expect(rows.slice(0, 4).map((r) => r.fromStock)).toEqual(['Not set', 'Not set', 'Not set', 'Not set']);
    expect(rows.find((r) => r.label === 'Setups')?.fromStock).toBe('Not set');
  });

  it('there is nothing to show for a part with no usable blank', () => {
    expect(comparisonRows(both({ fromBlank: null, saving: null }))).toEqual([]);
    expect(comparisonRows(undefined)).toEqual([]);
    expect(savingLine(both({ fromBlank: null, saving: null }))).toBeNull();
  });

  it('what the blank saves is said in one sentence: the cost a part, its share of the from-stock total, and the machining time', () => {
    expect(savingLine(both())).toEqual({
      tone: 'saves',
      text: 'From the blank: $7.93 less a part (20.1%) and 21.3 min less machining.',
    });
  });

  it('a blank that costs more says so, and is not coloured as a saving', () => {
    const dearer = both({
      saving: {
        totalCost: -4.5,
        materialCost: -6,
        processCost: 1.5,
        cycleTimeMin: 3.2,
        removedKg: 0.1,
      },
    });
    expect(savingLine(dearer)).toEqual({
      tone: 'costs',
      text: 'From the blank: $4.50 more a part (11.4%) and 3.2 min less machining.',
    });
  });

  it('the same cost is said as the same, with the time when that differs', () => {
    const same = (cycleTimeMin: number) =>
      both({
        saving: {
          totalCost: 0,
          materialCost: 0,
          processCost: 0,
          cycleTimeMin,
          removedKg: 0,
        },
      });
    expect(savingLine(same(0))).toEqual({
      tone: 'same',
      text: 'From the blank costs the same a part as from stock.',
    });
    expect(savingLine(same(-2))).toEqual({
      tone: 'same',
      text: 'From the blank costs the same a part as from stock, with 2 min more machining.',
    });
  });

  it('the metal the blank needs against the stock is said in one sentence, with both masses', () => {
    expect(metalLine(both())).toBe(
      'The blank needs 14.2% less metal than the stock: 4.44 kg against 5.172 kg a part.',
    );
    expect(metalLine(both({ fromBlank: { ...fromBlank, boughtKg: 6.2064 } }))).toBe(
      'The blank needs 20% more metal than the stock: 6.206 kg against 5.172 kg a part.',
    );
    expect(metalLine(both({ fromBlank: { ...fromBlank, boughtKg: 5.172 } }))).toBeNull();
    expect(metalLine(both({ fromBlank: { ...fromBlank, boughtKg: null } }))).toBeNull();
    expect(metalLine(both({ fromStock: side({ totalCost: 10 }) }))).toBeNull();
    expect(metalLine(both({ fromBlank: null, saving: null }))).toBeNull();
    expect(metalLine(undefined)).toBeNull();
  });

  it('the utilization is never below zero, and a dash without both masses', () => {
    const rows = comparisonRows(
      both({
        fromStock: { ...fromStock, removedKg: 9 },
        fromBlank: { ...fromBlank, removedKg: null },
      }),
    );
    expect(rows.find((r) => r.label === 'Material utilization')).toEqual({
      label: 'Material utilization',
      fromStock: '0%',
      fromBlank: 'Not set',
    });
  });

  it('large amounts carry their thousands separator and two decimals', () => {
    const big = both({
      currencySymbol: '₹',
      fromStock: side({ totalCost: 50382.5 }),
      saving: {
        totalCost: 18911.25,
        materialCost: 0,
        processCost: 0,
        cycleTimeMin: 0,
        removedKg: null,
      },
    });
    expect(comparisonRows(big).at(-1)?.fromStock).toBe('₹50,382.50');
    expect(savingLine(big)?.text).toBe('From the blank: ₹18,911.25 less a part (37.5%).');
  });
});

describe('engineKeys', () => {
  it("puts the keys the API camelCased back to the engine's names, at every depth", () => {
    const sent = {
      comparisonVersion: 'near-net-2',
      aligned: true,
      sourceVolumeMm3: 14347,
      faces: [
        {
          faceId: 3,
          areaMm2: 2,
          stockMm: null,
          allowanceMm: { min: 1, mean: 2, max: 3 },
        },
      ],
    };
    expect(engineKeys(sent)).toEqual({
      comparison_version: 'near-net-2',
      aligned: true,
      source_volume_mm3: 14347,
      faces: [
        {
          face_id: 3,
          area_mm2: 2,
          stock_mm: null,
          allowance_mm: { min: 1, mean: 2, max: 3 },
        },
      ],
    });
  });
  it('leaves snake_case keys, numbers, nulls and lists of numbers as they are', () => {
    const same = { source_volume_mm3: 1, bbox: [0, 1, 2], misalignment: null };
    expect(engineKeys(same)).toEqual(same);
  });
  it("restores a view's comparison and leaves one with none alone", () => {
    const view = {
      fileName: 'a.step',
      comparedAt: null,
      faces: null,
      comparison: {
        comparisonVersion: 'v',
        aligned: true,
        misalignment: null,
        sourceVolumeMm3: 5,
        targetVolumeMm3: 4,
      },
    };
    expect(blankModelView(view as never).comparison).toMatchObject({
      source_volume_mm3: 5,
      target_volume_mm3: 4,
    });
    const none = { fileName: null, comparedAt: null, comparison: null, faces: null };
    expect(blankModelView(none)).toBe(none);
  });
});
