import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BomItemCostingService } from '../../../../../modules/bom-items/bom-item-costing.service';

import type { CostSummaryDto } from '../../../../../modules/bom-items/dto/cost-breakdown.dto';

// blankCostComparison quotes one part twice at the same moment: once as it is (from its blank) and once as if it had none. The
// "as if it had none" must reach only its own quote: the two run side by side in one process, and so do other people's requests.
const COMPARISON = {
  comparison_version: 'near-net-1', aligned: true, misalignment: null, target_volume_mm3: 320_000, source_volume_mm3: 357_120,
  removed_volume_mm3: 37_120, allowance_mm: { min: 2, mean: 3, max: 6 }, allowance_volume_mm3: 35_200, other_removed_volume_mm3: 1_920,
  faces: [{ face_id: 0, stable_face_id: 's0', surface: 'plane', area_mm2: 1000, state: 'as_supplied', allowance_mm: null, stock_mm: null }],
};

interface Internals {
  nearNetBlankOfItem(id: string, token: string): Promise<{ blank: unknown; warning: string | null }>;
  getCostSummary: jest.Mock;
  databaseService: unknown;
}

function serviceWith(row: unknown) {
  const reads: string[] = [];
  const databaseService = {
    getClient: () => ({
      from: () => ({ select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => { reads.push(id); await new Promise((r) => setTimeout(r, 5)); return { data: row, error: null }; } }) }) }),
    }),
  };
  // The real class with only its database replaced: the comparison's own code and the blank lookup run as written.
  const service = new (BomItemCostingService as unknown as new (...deps: unknown[]) => BomItemCostingService)();
  const internals = service as unknown as Internals;
  internals.databaseService = databaseService;
  // A quote that, like the real one, looks the blank up part-way through and prices the part by what it finds.
  internals.getCostSummary = jest.fn(async (id: string, _user: string, token: string) => {
    await new Promise((r) => setTimeout(r, 2));
    const { blank } = await internals.nearNetBlankOfItem(id, token);
    return {
      materialCost: blank ? 30 : 120, totalProcessCost: blank ? 340 : 480, totalCost: blank ? 370 : 600, grossWeightKg: 0, cycleTimes: { totalMin: blank ? 1000 : 1600 },
      currency: 'INR', currencySymbol: '₹',
      blankSpec: { form: 'billet', sizeLabel: blank ? 'near-net blank (forging.step)' : 'billet', grossWeightKg: blank ? 2.8 : 11.2, netWeightKg: 2.5, utilizationPct: 0, wasteKg: blank ? 0.3 : 8.7, wasteCost: 0 },
      ...(blank ? { nearNetBlank: { fileName: 'forging.step' } } : {}),
    } as unknown as CostSummaryDto;
  });
  return { service, internals, reads };
}

describe('the cost of a part from its blank beside the cost of the same part from stock', () => {
  it('quotes the part both ways with the same batch, factory and production life, and returns both', async () => {
    const { service, internals } = serviceWith({ blank_model_name: 'forging.step', blank_comparison: COMPARISON });
    const both = await service.blankCostComparison('part-1', 'user-1', 'token', 500, 'india', 5);
    expect(internals.getCostSummary.mock.calls).toEqual([['part-1', 'user-1', 'token', 500, 'india', 5], ['part-1', 'user-1', 'token', 500, 'india', 5]]);
    expect(both.fromBlank).toMatchObject({ startsFrom: 'near-net blank (forging.step)', totalCost: 370, cycleTimeMin: 1000 });
    expect(both.fromStock).toMatchObject({ startsFrom: 'billet', totalCost: 600, cycleTimeMin: 1600 });
    expect(both.saving).toMatchObject({ totalCost: 230, cycleTimeMin: 600, removedKg: 8.4 });
  });

  it('the from-stock quote does not read the blank at all, and the from-blank quote beside it still does', async () => {
    const { service, reads } = serviceWith({ blank_model_name: 'forging.step', blank_comparison: COMPARISON });
    await service.blankCostComparison('part-1', 'user-1', 'token', undefined, 'india');
    // Two reads: the look before quoting (is there a blank at all) and the from-blank quote's own. The from-stock quote makes none.
    expect(reads).toEqual(['part-1', 'part-1']);
  });

  it('a quote made elsewhere while the comparison runs is still made from the blank', async () => {
    const { service, internals } = serviceWith({ blank_model_name: 'forging.step', blank_comparison: COMPARISON });
    const [, other] = await Promise.all([
      service.blankCostComparison('part-1', 'user-1', 'token', undefined, 'india'),
      internals.getCostSummary('part-2', 'user-2', 'token-2') as Promise<CostSummaryDto>,
    ]);
    expect(other.totalCost).toBe(370);
  });

  it('a part with no blank is quoted once: that quote is its from-stock side, and there is no from-blank side', async () => {
    const { service, internals } = serviceWith({ blank_model_name: null, blank_comparison: null });
    expect(await service.blankCostComparison('part-1', 'user-1', 'token', undefined, 'india')).toMatchObject({ fromBlank: null, saving: null, blank: null, fromStock: { totalCost: 600 } });
    expect(internals.getCostSummary).toHaveBeenCalledTimes(1);
  });

  it('a quote made only for the comparison leaves no machine-selection trail; the part\'s own quote still does', () => {
    const source = readFileSync(join(__dirname, '../../../../../modules/bom-items/bom-item-costing.service.ts'), 'utf8');
    const writes = source.split('\n').filter((line) => line.includes('this.writeSelectionSnapshots('));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('if (!this.quotedFromStock.getStore())');
  });
});
