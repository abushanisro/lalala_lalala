import { billetFallback } from '../../../../../../modules/bom-items/costing/sheet-metal/machine/blank-stock-candidates';
import {
  resolveStockAllowanceRule,
  stockAllowancePerSideMm,
} from '../../../../../../modules/bom-items/costing/machining/stock-allowance';

const STOCK_RULE = resolveStockAllowanceRule([
  { key: 'percentStockAllowance', value: '5' },
  { key: 'minStockAllowance', value: '0.79375' },
  { key: 'maxStockAllowance', value: '3.175' },
]).rule!;

describe('billetFallback', () => {
  it('adds the reference per-side stock allowance to every axis', () => {
    const bbox = { length: 100, width: 50, height: 20 };
    const result = billetFallback(bbox, 1, stockAllowancePerSideMm(STOCK_RULE, bbox));
    expect(result.sizeLabel).toBe('105×55×25 billet');
    expect(result.stockAllowancePerSideMm).toBeCloseTo(2.5, 6);
  });

  it('adds no allowance, and records that, when the rule is not staged', () => {
    const result = billetFallback({ length: 100, width: 50, height: 20 }, 1, null);
    expect(result.sizeLabel).toBe('100×50×20 billet');
    expect(result.stockAllowancePerSideMm).toBeNull();
  });

  it("is the part's box with the allowance on each side, and states how much of it ends in the part", () => {
    const result = billetFallback({ length: 100, width: 50, height: 20 }, 50_000, 2.5);
    expect(result).toMatchObject({ form: 'billet', billetVolMm3: 105 * 55 * 25 });
    expect(result.utilizationPct).toBeCloseTo((50_000 / (105 * 55 * 25)) * 100, 9);
  });
});
