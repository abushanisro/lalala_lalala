import { NotFoundException } from '@nestjs/common';

import { CostTableService } from '../../../modules/bom-items/services/cost-table.service';

const RATES = {
  materialOverheadPct: 2,
  processOverheadPct: 3,
  rejectionPct: 2,
  sgaPct: 10,
  profitPct: 10,
  packingPct: 3,
};
const ITEM = {
  id: 'i1',
  name: 'Bracket',
  annual_volume: 1000,
  organization_id: 'org-1',
  scenario_overrides: { location: 'India' },
};
const MATERIAL = {
  id: 'm',
  material_name: 'SS 304',
  unit_cost: '2',
  net_usage: '0.5',
  total_cost: '1.00',
  material_utilization_rate: '80',
};
const operation = (currency: string) => ({
  id: 'p',
  operation: '5 Axis Mill',
  process_name: null,
  process_group: 'Machining',
  machine_name: 'DMU 50',
  cycle_time: '360',
  setup_cost_per_part: '8',
  total_cost_per_part: '80',
  op_nbr: 10,
  created_at: '2026-12-01T10:00:00Z',
  machine_rate: '800',
  labor_rate: '0',
  currency,
  organization_id: 'org-1',
});

function make(
  over: { item?: object | null; processes?: object[]; factory?: object | null } = {},
) {
  const tables: Record<string, unknown[]> = {
    process_cost_records: over.processes ?? [operation('INR')],
    raw_material_cost_records: [MATERIAL],
    packaging_logistics_cost_records: [],
    procured_parts_cost_records: [],
    tooling_cost_records: [],
  };
  const client = {
    from: (table: string) => {
      const rows =
        table === 'bom_items'
          ? over.item === undefined
            ? ITEM
            : over.item
          : (tables[table] ?? []);
      const query: Record<string, unknown> = {
        select: () => query,
        eq: () => query,
        in: () => query,
        maybeSingle: () => Promise.resolve({ data: rows, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null }),
      };
      return query;
    },
  };
  const exchangeRates = {
    getSnapshot: jest.fn(() =>
      Promise.resolve({
        toUsd: (amount: number, currency: string) =>
          currency === 'INR' ? amount / 80 : amount,
        convertStrict: (from: string, to: string) => {
          if (from === to) return 1;
          if (from === 'USD' && to === 'INR') return 80;
          if (from === 'INR' && to === 'USD') return 1 / 80;
          throw new Error(`no rate ${from} to ${to}`);
        },
      }),
    ),
  };
  const quoteRates = {
    forFactory: jest.fn(() =>
      Promise.resolve(
        over.factory === undefined
          ? { location: 'India', source: 'organization', rates: RATES }
          : over.factory,
      ),
    ),
  };
  return {
    service: new CostTableService(
      { getUserClient: () => client } as never,
      quoteRates as never,
      exchangeRates as never,
    ),
    exchangeRates,
    quoteRates,
  };
}

describe('CostTableService', () => {
  it("brings a route kept in its factory's currency to USD, with its organization's rates: rupees are not shown as dollars", async () => {
    const { service, exchangeRates } = make();
    const table = await service.forItem('i1', 'token');
    const line = table.rows.find((r) => r.kind === 'process')!.values;
    expect(line.processCost).toBeCloseTo(0.9, 9);
    expect(line.amortizedBatchSetup).toBeCloseTo(0.1, 9);
    expect(line.machineRate).toBeCloseTo(10, 9);
    expect(table.rows[0]?.values.pieceCost).toBeCloseTo(2, 9);
    expect(exchangeRates.getSnapshot).toHaveBeenCalledWith('token', 'org-1');
  });

  it('reads a route kept in USD as it stands, without asking for exchange rates', async () => {
    const { service, exchangeRates } = make({
      processes: [operation('USD')],
      item: { ...ITEM, scenario_overrides: { location: 'USA' } },
    });
    expect((await service.forItem('i1', 'token')).rows[0]?.values.pieceCost).toBeCloseTo(
      81,
      9,
    );
    expect(exchangeRates.getSnapshot).not.toHaveBeenCalled();
  });

  it("quotes the part at the rates of the factory its scenario names, for the part's organization, on the cost in USD", async () => {
    const { service, quoteRates } = make();
    const table = await service.forItem('i1', 'token');
    expect(quoteRates.forFactory).toHaveBeenCalledWith('token', 'org-1', 'India');
    expect(table.quote).toMatchObject({
      location: 'India',
      source: 'organization',
      rates: RATES,
    });
    expect(table.quote?.total).toBeCloseTo(2.55, 9);
    expect(table.rows[0]?.values.exWorksQuote).toBeCloseTo(2.55, 9);
  });

  it('has no quote for a part with no factory yet, or a factory with no quote rates on file: the stored cost is shown as before', async () => {
    const unplaced = make({ item: { ...ITEM, scenario_overrides: null } });
    expect((await unplaced.service.forItem('i1', 'token')).quote).toBeNull();
    expect(unplaced.quoteRates.forFactory).not.toHaveBeenCalled();
    const unrated = await make({ factory: null }).service.forItem('i1', 'token');
    expect(unrated.quote).toBeNull();
    expect(unrated.rows[0]?.values.pieceCost).toBeCloseTo(2, 9);
  });

  it('a part the caller cannot read is not found', async () => {
    await expect(make({ item: null }).service.forItem('i1', 'token')).rejects.toThrow(
      NotFoundException,
    );
  });

  describe('how the table is shown', () => {
    const snapshot = (factoryCurrency: string, rate: number) => ({
      factoryCurrency,
      scenarioCurrency: 'INR',
      rate,
      rateType: 'reference',
      rateDate: '2026-12-02',
      provider: 'frankfurter',
      source: 'ECB',
      retrievedAt: 't',
    });
    const made = (location: string, more: object = {}) => ({
      ...ITEM,
      scenario_overrides: { location, ...more },
    });

    it('is in dollars for a part made where the dollar is the currency, without asking for exchange rates', async () => {
      const { service, exchangeRates } = make({
        processes: [operation('USD')],
        item: made('USA'),
      });
      expect((await service.forItem('i1', 'token')).display).toEqual({
        currency: 'USD',
        symbol: '$',
        fromUsd: 1,
        note: null,
      });
      expect(exchangeRates.getSnapshot).not.toHaveBeenCalled();
    });

    it("is in the factory's own currency where the scenario names none: rupees for a part made in India, the figures still in USD", async () => {
      const { service } = make({ processes: [operation('USD')], item: made('India') });
      const table = await service.forItem('i1', 'token');
      expect(table.display).toEqual({
        currency: 'INR',
        symbol: '₹',
        fromUsd: 80,
        note: "1 USD = 80.00 INR, the organization's budget rate",
      });
      expect(table.currency).toBe('USD');
    });

    it('is in the currency the scenario names, at the rate it keeps for the factory the part is made in: the figures stay in USD', async () => {
      const { service } = make({
        processes: [operation('USD')],
        item: made('USA', {
          scenarioCurrency: 'INR',
          fxSnapshot: snapshot('USD', 89.92),
        }),
      });
      const table = await service.forItem('i1', 'token');
      expect(table.display).toEqual({
        currency: 'INR',
        symbol: '₹',
        fromUsd: 89.92,
        note: '1 USD = 89.92 INR, the reference rate of 2026-12-02',
      });
      expect(table.currency).toBe('USD');
      expect(table.rows[0]?.values.pieceCost).toBeCloseTo(81, 9);
    });

    it("reaches a factory's own currency from the dollar at the organization's budget rate, and says so", async () => {
      const { service } = make({
        item: made('India', { scenarioCurrency: 'INR', fxSnapshot: snapshot('INR', 1) }),
      });
      expect((await service.forItem('i1', 'token')).display).toEqual({
        currency: 'INR',
        symbol: '₹',
        fromUsd: 80,
        note: "1 USD = 80.00 INR, the organization's budget rate",
      });
    });

    it("does not use a rate that was taken for another factory currency: the part moved since, and is shown in its factory's own", async () => {
      const { service } = make({
        processes: [operation('USD')],
        item: made('India', {
          scenarioCurrency: 'INR',
          fxSnapshot: snapshot('USD', 89.92),
        }),
      });
      expect((await service.forItem('i1', 'token')).display).toMatchObject({
        currency: 'INR',
        fromUsd: 80,
      });
    });

    it('is never refused over how it is shown: without a rate from the dollar to the factory currency it is in dollars', async () => {
      const { service } = make({
        processes: [operation('USD')],
        item: made('Germany', {
          scenarioCurrency: 'INR',
          fxSnapshot: snapshot('EUR', 97.4),
        }),
      });
      const table = await service.forItem('i1', 'token');
      expect(table.display.currency).toBe('USD');
      expect(table.rows[0]?.values.pieceCost).toBeCloseTo(81, 9);
    });
  });
});
