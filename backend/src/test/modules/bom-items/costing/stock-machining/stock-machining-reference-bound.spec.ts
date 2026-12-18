import {
  MAX_LOCATIONS_KEPT,
  StockMachiningCostService,
} from '../../../../../modules/bom-items/costing/stock-machining/stock-machining-cost.service';
import * as sand from '../../../../../modules/bom-items/costing/casting/sand/sand-reference.service';

describe('Stock Machining reference cache', () => {
  it('keeps at most MAX_LOCATIONS_KEPT locations however many location strings are sent', async () => {
    const reference = { ref: {}, stock: {} };
    jest
      .spyOn(sand, 'readStagedReference')
      .mockResolvedValue({ reference: {} as never, missing: [] });
    const svc = new StockMachiningCostService({} as never, {} as never, {} as never);
    jest
      .spyOn(
        require('../../../../../modules/bom-items/costing/stock/stock-reference'),
        'stockReference',
      )
      .mockReturnValue({ reference: reference.stock, missing: [] });
    for (let i = 0; i < MAX_LOCATIONS_KEPT * 3; i++) await svc.reference(`place ${i}`);
    expect((svc as any).cached.size).toBeLessThanOrEqual(MAX_LOCATIONS_KEPT);
  });
});
