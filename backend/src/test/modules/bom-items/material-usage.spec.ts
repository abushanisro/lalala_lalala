import {
  deriveMaterialUsage,
  isStockDrivenBlank,
  usageAtEngineCost,
} from '../../../modules/bom-items/costing/shared/material-usage';

const base = {
  blankSpec: undefined,
  isSheetMetal: false,
  engineGrossKg: null,
  engineNetKg: null,
  itemVolumeMm3: null,
  densityKgM3: null,
  cadWeightKg: null,
};

describe('deriveMaterialUsage (moved from the front end unchanged)', () => {
  it('sheet metal: the real nesting yield', () => {
    expect(
      deriveMaterialUsage({
        ...base,
        isSheetMetal: true,
        engineGrossKg: 1,
        engineNetKg: 0.6,
      }),
    ).toEqual({ grossUsage: 1, netUsage: 0.6, scrapPct: 40, source: 'sheet_nesting' });
  });

  it('die casting: the metal charged against the part metal', () => {
    expect(
      deriveMaterialUsage({ ...base, castingMetal: { partKg: 2, chargedKg: 2.5 } }),
    ).toMatchObject({
      grossUsage: 2.5,
      netUsage: 2,
      scrapPct: 20,
      source: 'casting_charge',
    });
  });

  it('machining: the stock bought for the part, only when it is real and at least as heavy as the part', () => {
    const blankSpec = { form: 'round_bar', grossWeightKg: 3, netWeightKg: 2 } as never;
    expect(deriveMaterialUsage({ ...base, blankSpec })).toMatchObject({
      source: 'stock_blank',
      grossUsage: 3,
      netUsage: 2,
    });
    expect(
      isStockDrivenBlank({ form: 'round_bar', grossWeightKg: 1, netWeightKg: 2 }),
    ).toBe(false);
    expect(isStockDrivenBlank({ form: 'sheet', grossWeightKg: 3, netWeightKg: 2 })).toBe(
      false,
    );
  });

  it('a disclosed 10% scrap allowance only when no real stock or nesting exists', () => {
    expect(
      deriveMaterialUsage({ ...base, itemVolumeMm3: 1e6, densityKgM3: 1000 }),
    ).toMatchObject({ netUsage: 1, scrapPct: 10, source: 'scrap_allowance_fallback' });
    expect(deriveMaterialUsage({ ...base, cadWeightKg: 0.9 })).toMatchObject({
      netUsage: 0.9,
      source: 'scrap_allowance_fallback',
    });
    expect(deriveMaterialUsage(base)).toMatchObject({ source: 'none', grossUsage: 0 });
  });
});

describe('usageAtEngineCost', () => {
  const usage = { grossUsage: 0.25, netUsage: 0.05 };

  it("keeps the gross and gives the engine's scrap credit as reclaim per kg of scrap", () => {
    expect(usageAtEngineCost(usage, 4, 0.94)).toEqual({
      grossUsage: 0.25,
      reclaimRate: 0.3,
    });
    const fit = usageAtEngineCost(usage, 3.443, 0.7813);
    expect(
      fit.grossUsage * 3.443 - (fit.grossUsage - usage.netUsage) * fit.reclaimRate,
    ).toBeCloseTo(0.7813, 6);
  });

  it("takes the gross from the cost where the two are under a gram's worth apart: the summary rounded the weight", () => {
    expect(usageAtEngineCost(usage, 4, 0.9984)).toEqual({
      grossUsage: 0.2496,
      reclaimRate: 0,
    });
    expect(usageAtEngineCost(usage, 4, 1.0016)).toEqual({
      grossUsage: 0.2504,
      reclaimRate: 0,
    });
    expect(usageAtEngineCost(usage, 4, 1)).toEqual({ grossUsage: 0.25, reclaimRate: 0 });
    expect(usageAtEngineCost(usage, 4, 1.2)).toEqual({ grossUsage: 0.3, reclaimRate: 0 });
  });

  it('never states less gross than the part itself weighs, and a part with no scrap has nothing to reclaim from', () => {
    expect(usageAtEngineCost({ grossUsage: 0.05, netUsage: 0.05 }, 4, 0.1)).toEqual({
      grossUsage: 0.05,
      reclaimRate: 0,
    });
  });

  it('returns the usage as it is where there is no price, no cost or no weight to fit', () => {
    for (const [price, cost] of [
      [0, 1],
      [4, 0],
      [Number.NaN, 1],
    ] as const)
      expect(usageAtEngineCost(usage, price, cost)).toEqual({
        grossUsage: 0.25,
        reclaimRate: 0,
      });
    expect(usageAtEngineCost({ grossUsage: 0, netUsage: 0 }, 4, 1)).toEqual({
      grossUsage: 0,
      reclaimRate: 0,
    });
  });
});
