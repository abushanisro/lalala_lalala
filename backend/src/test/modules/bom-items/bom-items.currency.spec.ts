import { type PlasticCatalogOperationsService } from '../../../modules/bom-items/costing/plastic-molding/operation/plastic-catalog-operations.service';
import type { SecondaryProcessService } from '../../../modules/bom-items/services/secondary-process.service';
import type { PlasticReferenceService } from '../../../modules/bom-items/costing/plastic-molding/lookup/plastic-reference.service';
import type { CastingReferenceService } from '../../../modules/bom-items/costing/casting/casting-reference.service';
import type { SandCostService } from '../../../modules/bom-items/costing/casting/sand/sand-cost.service';
import type { FeatureToleranceService } from '../../../modules/bom-items/services/feature-tolerance.service';
import type { SheetMetalCatalogOperationsService } from '../../../modules/bom-items/costing/sheet-metal/operation/catalog-operations.service';
import { BOMItemsService } from '../../../modules/bom-items/bom-items.service';
import {
  BomItemCostingService,
  convertRouteOptions,
} from '../../../modules/bom-items/bom-item-costing.service';
import { type SheetMetalLookupService } from '../../../modules/bom-items/costing/sheet-metal/lookup/sheet-metal-lookup.service';
import { type MachiningLookupService } from '../../../modules/bom-items/costing/machining/lookup/machining-lookup.service';
import { type MaterialResolutionService } from '../../../modules/bom-items/services/material-resolution.service';
import { type CalculatorCatalogService } from '../../../modules/bom-items/services/calculator-catalog.service';
import { type MachineDiscoveryService } from '../../../modules/bom-items/services/machine-discovery.service';
import {
  type ExchangeRateService,
  type RateSnapshot,
} from '../../../common/exchange-rate/exchange-rate.service';
import { type DatabaseService } from '../../../common/database/database.service';
import { type InspectionKnowledgeService } from '../../../modules/manufacturing-knowledge/services/inspection-knowledge.service';
import type { CostSummaryDto } from '../../../modules/bom-items/dto/cost-breakdown.dto';

function buildService() {
  return new BomItemCostingService(
    new BOMItemsService({} as never, {} as never),
    {} as never,
    {} as never,
    {} as never,
    {} as unknown as DatabaseService,
    {} as unknown as InspectionKnowledgeService,
    {} as unknown as SheetMetalLookupService,
    {} as unknown as MachiningLookupService,
    {} as unknown as ExchangeRateService,
    {} as unknown as CalculatorCatalogService,
    {} as unknown as MaterialResolutionService,
    {} as unknown as MachineDiscoveryService,
    {} as unknown as SecondaryProcessService,
    {} as unknown as PlasticReferenceService,
    {} as never,
    {} as unknown as CastingReferenceService,
    {} as unknown as SandCostService,
    {} as unknown as FeatureToleranceService,
    {} as unknown as SheetMetalCatalogOperationsService,
    {} as unknown as PlasticCatalogOperationsService,
  );
}

function makeRates(inrPerUnit: Record<string, number>): RateSnapshot {
  const rates = new Map(Object.entries({ INR: 1, ...inrPerUnit }));
  const convertOptional = (from: string, to: string): number | null => {
    if (from === to) return 1;
    const f = rates.get(from);
    const t = rates.get(to);
    if (f == null || t == null) return null;
    return f / t;
  };
  const convertStrict = (from: string, to: string): number => {
    const r = convertOptional(from, to);
    if (r == null) throw new Error(`No exchange rate on file for '${from}' → '${to}'`);
    return r;
  };
  return {
    convertOptional,
    convertStrict,
    toUsd: (amount, from) => amount * convertStrict(from, 'USD'),
    has: (c) => rates.has(c.toUpperCase()),
    rates: () => Object.fromEntries(rates),
    organizationId: null,
  };
}

function minimalCostSummary(overrides: Partial<CostSummaryDto> = {}): CostSummaryDto {
  return {
    materialCost: 100,
    materialCostPerKg: 10,
    processLines: [],
    totalProcessCost: 50,
    totalCost: 150,
    sustainability: { wasteCostInr: 5 } as any,
    ...overrides,
  } as unknown as CostSummaryDto;
}

const IN_DOLLARS = {
  fxSnapshot: {
    factoryCurrency: 'INR',
    scenarioCurrency: 'USD',
    provider: 'frankfurter',
    source: 'ECB reference rates',
    rate: 1 / 83.5,
    rateDate: '2026-08-01',
    rateType: 'reference',
    retrievedAt: '2026-08-01T00:00:00Z',
  },
};

describe('BOMItemsService.resolveDisplayCurrency', () => {
  it("defaults to the factory's own currency (rupees for India, never the dollar first) when no scenario FX snapshot is on file", () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5 });
    const result = service.resolveDisplayCurrency(null, 'INR', rates);
    expect(result).toEqual({
      currency: 'INR',
      currencySymbol: '₹',
      rate: 1,
      usdToDisplayRate: 83.5,
    });
  });

  it('is a true identity (rate 1) when the local currency is already USD and there is no snapshot', () => {
    const service = buildService() as any;
    const rates = makeRates({});
    const result = service.resolveDisplayCurrency(null, 'USD', rates);
    expect(result).toEqual({
      currency: 'USD',
      currencySymbol: '$',
      rate: 1,
      usdToDisplayRate: 1,
    });
  });

  it('uses the scenario fxSnapshot verbatim when its factoryCurrency matches — never re-derives from the live rate table', () => {
    const service = buildService() as any;
    const rates = makeRates({ EUR: 200, USD: 83.5 });
    const scenarioOverrides = {
      fxSnapshot: {
        factoryCurrency: 'INR',
        scenarioCurrency: 'EUR',
        provider: 'frankfurter',
        source: 'ECB reference rates',
        rate: 0.011,
        rateDate: '2026-08-01',
        rateType: 'reference',
        retrievedAt: '2026-08-01T00:00:00Z',
      },
    };
    const result = service.resolveDisplayCurrency(scenarioOverrides, 'INR', rates);
    expect(result.currency).toBe('EUR');
    expect(result.currencySymbol).toBe('€');
    expect(result.rate).toBe(0.011);
    expect(result.usdToDisplayRate).toBeCloseTo(83.5 * 0.011, 6);
  });

  it("ignores a stale snapshot whose factoryCurrency no longer matches (Digital Factory changed since) and falls back to the factory's own", () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5 });
    const scenarioOverrides = {
      fxSnapshot: {
        factoryCurrency: 'EUR',
        scenarioCurrency: 'GBP',
        provider: 'frankfurter',
        source: 'ECB reference rates',
        rate: 0.85,
        rateDate: '2026-08-01',
        rateType: 'reference',
        retrievedAt: '2026-08-01T00:00:00Z',
      },
    };
    const result = service.resolveDisplayCurrency(scenarioOverrides, 'INR', rates);
    expect(result).toEqual({
      currency: 'INR',
      currencySymbol: '₹',
      rate: 1,
      usdToDisplayRate: 83.5,
    });
  });

  it('resolves each factory currency independently — no shared global assumption across locations', () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5, EUR: 89.0, CNY: 11.52 });
    expect(
      service.resolveDisplayCurrency(null, 'INR', rates).usdToDisplayRate,
    ).toBeCloseTo(83.5, 6);
    expect(
      service.resolveDisplayCurrency(null, 'EUR', rates).usdToDisplayRate,
    ).toBeCloseTo(83.5 / 89.0, 6);
    expect(
      service.resolveDisplayCurrency(null, 'CNY', rates).usdToDisplayRate,
    ).toBeCloseTo(83.5 / 11.52, 6);
  });

  it('India factory + INR scenario currency (identity) still yields a real, non-1 usdToDisplayRate', () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5 });
    const scenarioOverrides = {
      fxSnapshot: {
        factoryCurrency: 'INR',
        scenarioCurrency: 'INR',
        provider: null,
        source: 'identity',
        rate: 1,
        rateDate: '2026-08-17',
        rateType: 'reference',
        retrievedAt: '2026-08-17T00:00:00Z',
      },
    };
    const result = service.resolveDisplayCurrency(scenarioOverrides, 'INR', rates);
    expect(result.currency).toBe('INR');
    expect(result.rate).toBe(1);
    expect(result.usdToDisplayRate).toBeCloseTo(83.5, 6);
    const rawMaterialUnitCostUsd = 1.175;
    const displayedUnitCost = rawMaterialUnitCostUsd * result.usdToDisplayRate;
    expect(displayedUnitCost).toBeCloseTo(1.175 * 83.5, 3);
    expect(displayedUnitCost).not.toBeCloseTo(1.175, 3);
  });
});

describe('BOMItemsService.normalizeCostSummaryToCurrency', () => {
  it('is numerically identical to the old normalizeCostSummaryToUsd for a USD-local item with no scenario currency', () => {
    const service = buildService() as any;
    const rates = makeRates({});
    const dto = minimalCostSummary();
    const result = service.normalizeCostSummaryToCurrency(dto, rates, 'USD', null);
    expect(result.currency).toBe('USD');
    expect(result.currencySymbol).toBe('$');
    expect(result.toUsdRate).toBe(1);
    expect(result.materialCost).toBe(100);
    expect(result.totalCost).toBe(150);
  });

  it('keeps a non-USD local item with no scenario currency in its own currency: nothing converted, rupees shown', () => {
    const service = buildService() as any;
    const result = service.normalizeCostSummaryToCurrency(
      minimalCostSummary(),
      makeRates({ USD: 83.5 }),
      'INR',
      null,
    );
    expect(result.currency).toBe('INR');
    expect(result.currencySymbol).toBe('₹');
    expect(result.materialCost).toBe(100);
    expect(result.totalCost).toBe(150);
  });

  it('converts every money field through the resolved rate for a non-USD local item shown in dollars by choice', () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5 });
    const dto = minimalCostSummary();
    const result = service.normalizeCostSummaryToCurrency(dto, rates, 'INR', IN_DOLLARS);
    const rate = 1 / 83.5;
    expect(result.currency).toBe('USD');
    expect(result.materialCost).toBeCloseTo(100 * rate, 6);
    expect(result.totalCost).toBeCloseTo(150 * rate, 6);
    expect(result.toUsdRate).toBeCloseTo(rate, 6);
  });

  it("converts a line's other charge in its own currency with its money; the USD figure its detail states stays USD", () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5 });
    const line = {
      process: 'Manual MIG Welding',
      setupCost: 0,
      runCost: 167,
      totalCost: 167,
      hourlyRate: 835,
      otherCostPerPart: 83.5,
      otherCostPerPartUsd: 1,
    };
    const result = service.normalizeCostSummaryToCurrency(
      minimalCostSummary({ processLines: [line] } as never),
      rates,
      'INR',
      IN_DOLLARS,
    );
    expect(result.processLines[0].otherCostPerPart).toBeCloseTo(1, 9);
    expect(result.processLines[0].otherCostPerPartUsd).toBe(1);
    expect(result.processLines[0].totalCost).toBeCloseTo(2, 9);
  });

  it("converts the route options of every family, an assembly's consumables and a weldment's wire, with the lines (an India quote is not half in rupees)", () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5 });
    const option = (route: string, totalCost: number | null) => ({
      route,
      label: route,
      complete: totalCost != null,
      totalCost,
      reason: null,
    });
    const dto = minimalCostSummary({
      additive: { options: [option('printing', 835), option('resin_curing', null)] },
      composites: { options: [option('hand_layup', 167)] },
      forging: { options: [option('closed_die', 83.5)] },
      assembly: {
        options: [option('manual', 1670)],
        consumablesCost: 58.89,
        joints: [
          { id: 'w1', consumablesCost: 58.89 },
          { id: 's1', consumablesCost: null },
        ],
      },
      partAssembly: {
        options: [option('manual', 14588), option('robotic', null)],
        wireCost: 12.525,
      },
    } as never);
    const result = service.normalizeCostSummaryToCurrency(dto, rates, 'INR', IN_DOLLARS);
    expect(
      result.additive.options.map((o: { totalCost: number | null }) => o.totalCost),
    ).toEqual([10, null]);
    expect(result.composites.options[0].totalCost).toBeCloseTo(2, 9);
    expect(result.forging.options[0].totalCost).toBeCloseTo(1, 9);
    expect(result.assembly.options[0].totalCost).toBeCloseTo(20, 9);
    expect(result.assembly.consumablesCost).toBeCloseTo(58.89 / 83.5, 9);
    expect(result.assembly.joints[0].consumablesCost).toBeCloseTo(58.89 / 83.5, 9);
    expect(result.assembly.joints[1].consumablesCost).toBeNull();
    expect(
      result.partAssembly.options.map((o: { totalCost: number | null }) => o.totalCost),
    ).toEqual([14588 / 83.5, null]);
    expect(result.partAssembly.wireCost).toBeCloseTo(0.15, 9);
  });

  it('converts to the scenario currency (not USD) when a matching fxSnapshot is on file', () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5 });
    const dto = minimalCostSummary();
    const scenarioOverrides = {
      fxSnapshot: {
        factoryCurrency: 'INR',
        scenarioCurrency: 'EUR',
        provider: 'frankfurter',
        source: 'ECB reference rates',
        rate: 0.011,
        rateDate: '2026-08-01',
        rateType: 'reference',
        retrievedAt: '2026-08-01T00:00:00Z',
      },
    };
    const result = service.normalizeCostSummaryToCurrency(
      dto,
      rates,
      'INR',
      scenarioOverrides,
    );
    expect(result.currency).toBe('EUR');
    expect(result.currencySymbol).toBe('€');
    expect(result.materialCost).toBeCloseTo(100 * 0.011, 6);
    expect(result.toUsdRate).toBeCloseTo(0.011, 6);
  });

  it('India factory + INR scenario currency (identity) returns a real usdToDisplayRate, not 1', () => {
    const service = buildService() as any;
    const rates = makeRates({ USD: 83.5 });
    const dto = minimalCostSummary();
    const scenarioOverrides = {
      fxSnapshot: {
        factoryCurrency: 'INR',
        scenarioCurrency: 'INR',
        provider: null,
        source: 'identity',
        rate: 1,
        rateDate: '2026-08-17',
        rateType: 'reference',
        retrievedAt: '2026-08-17T00:00:00Z',
      },
    };
    const result = service.normalizeCostSummaryToCurrency(
      dto,
      rates,
      'INR',
      scenarioOverrides,
    );
    expect(result.currency).toBe('INR');
    expect(result.toUsdRate).toBe(1);
    expect(result.usdToDisplayRate).toBeCloseTo(83.5, 6);
  });
});

describe('convertRouteOptions', () => {
  it("converts a route option's material cost with its total, and leaves an option without one as it is", () => {
    const conv = (v: number) => v * 0.5;
    expect(
      convertRouteOptions(
        [
          { route: 'tape', totalCost: 100, materialCost: 40 },
          { route: 'tow', totalCost: null, materialCost: null },
          { route: 'hand', totalCost: 80 },
        ],
        conv,
      ),
    ).toEqual([
      { route: 'tape', totalCost: 50, materialCost: 20 },
      { route: 'tow', totalCost: null, materialCost: null },
      { route: 'hand', totalCost: 40 },
    ]);
  });
});
