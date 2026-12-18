import { COPILOT_SYSTEM_PROMPT } from '../../../modules/copilot/copilot.prompt';
import {
  COPILOT_TOOLS,
  CopilotToolRunner,
  ResultCache,
  copilotTools,
  type ToolContext,
} from '../../../modules/copilot/copilot.tools';

import type { BomItemCostDto } from '../../../modules/costing/cost-aggregation.service';

const RATES = {
  materialOverheadPct: 2,
  processOverheadPct: 3,
  rejectionPct: 2,
  sgaPct: 10,
  profitPct: 10,
  packingPct: 3,
};
const FACTORIES = [
  {
    location: 'India',
    source: 'organization',
    rates: RATES,
    defaultRates: RATES,
    setBy: 'a@b.c',
    reason: 'FY rates',
    updatedAt: 't',
  },
  {
    location: 'USA',
    source: 'default',
    rates: { ...RATES, profitPct: 20 },
    defaultRates: { ...RATES, profitPct: 20 },
    setBy: null,
    reason: null,
    updatedAt: 't',
  },
];

const saved = {
  rawMaterialCost: 40,
  toolingCost: 6,
  packagingCost: 3,
  procuredPartCost: 1,
  materialLines: [],
  processLines: [
    {
      opNbr: 10,
      operation: 'Turning',
      processGroup: 'Machining',
      machineName: 'Lathe',
      machineClass: 'turning',
      machineRate: 100,
      laborRate: 0,
      cycleTimeSec: 1800,
      setupTimeMin: 0,
      batchSize: 100,
      heads: 1,
      setupManning: 1,
      partsPerCycle: 1,
      scrap: 0,
      location: 'India',
    },
  ],
} as unknown as BomItemCostDto;

function runner(location = 'India') {
  const ctx = {
    item: {},
    bomItemId: 'I1',
    userId: 'u',
    organizationId: 'org-1',
    accessToken: 't',
    location,
    conversationId: 'c',
    turn: 1,
    memoryWritesAllowed: false,
  } as unknown as ToolContext;
  const costing = {
    getRouteComparison: jest.fn(() => Promise.resolve({ routes: [] })),
    getCostSummary: jest.fn(
      (
        _id: string,
        _user: string,
        _token: string,
        batchSize: number | undefined,
        at: string,
      ) =>
        Promise.resolve({
          currency: at === 'USA' ? 'USD' : 'INR',
          costStatus: 'complete',
          missingInputs: [],
          resolvedInputs: { batchSize, location: at },
          materialCost: 40,
          totalProcessCost: 60,
          totalCost: 100,
          warnings: [],
        }),
    ),
  };
  const quoteRates = { list: jest.fn(() => Promise.resolve(FACTORIES)) };
  const costAggregation = { computeBomItemCost: jest.fn(() => Promise.resolve(saved)) };
  return {
    run: new CopilotToolRunner(
      ctx,
      costing as never,
      {} as never,
      costAggregation as never,
      new ResultCache(),
      quoteRates as never,
      {} as never,
    ),
    quoteRates,
  };
}
const read = async (r: CopilotToolRunner, name: string, input: unknown = {}) => {
  const outcome = await r.run(name, input);
  expect(outcome.isError).toBe(false);
  return JSON.parse(outcome.content) as Record<string, any>;
};

describe('the copilot and the ex-works quote', () => {
  it("ends the saved quote with the final quote: the saved manufacturing total plus each addition at the viewed factory's rates", async () => {
    const { run, quoteRates } = runner();
    const quote = await read(run, 'get_saved_quote');
    expect(quote['manufacturingCost']).toBe(100);
    expect(quote['exWorksQuote']).toMatchObject({
      factory: 'India',
      ratesAre: "the organization's own rates for this factory",
      partCost: 100,
    });
    expect(quote['exWorksQuote'].additions).toEqual([
      {
        name: 'Material overhead',
        ratePct: 2,
        of: 'material cost',
        ofAmount: 40,
        amount: 0.8,
      },
      {
        name: 'Process overhead',
        ratePct: 3,
        of: 'process cost',
        ofAmount: 50,
        amount: 1.5,
      },
      { name: 'Rejection', ratePct: 2, of: 'part cost', ofAmount: 100, amount: 2 },
      { name: 'SG&A', ratePct: 10, of: 'part cost', ofAmount: 100, amount: 10 },
      { name: 'Profit', ratePct: 10, of: 'part cost', ofAmount: 100, amount: 10 },
      { name: 'Packing', ratePct: 3, of: 'part cost', ofAmount: 100, amount: 3 },
    ]);
    expect(quote['exWorksQuote'].exWorksQuote).toBeCloseTo(127.3, 9);
    expect(quoteRates.list).toHaveBeenCalledWith('t', 'org-1');
  });

  it('says there is no ex-works quote, and gives no figure, for a factory with no quote rates on file', async () => {
    const quote = await read(runner('Atlantis').run, 'get_saved_quote');
    expect(quote['exWorksQuote']).toEqual({
      unavailable: expect.stringContaining('Atlantis'),
    });
    expect(quote['manufacturingCost']).toBe(100);
  });

  it("lists the quote rates of every factory, saying which are the organization's own", async () => {
    const rates = await read(runner().run, 'get_quote_rates');
    expect(rates['viewedFactory']).toBe('India');
    expect(rates['factories']).toEqual([
      { factory: 'India', ratesAre: "the organization's own", ...RATES },
      { factory: 'USA', ratesAre: 'the default', ...RATES, profitPct: 20 },
    ]);
  });

  it('quotes each what-if at the rates of its own location, reading the rates once', async () => {
    const { run, quoteRates } = runner();
    const { scenarios } = await read(run, 'run_what_if', {
      scenarios: [{ label: 'as viewed' }, { label: 'in the USA', location: 'USA' }],
    });
    expect(scenarios[0].exWorksQuote).toMatchObject({ factory: 'India' });
    expect(scenarios[0].exWorksQuote.exWorksQuote).toBeCloseTo(127.6, 9);
    expect(scenarios[1].exWorksQuote).toMatchObject({
      factory: 'USA',
      ratesAre: 'the default rates for this factory',
    });
    expect(scenarios[1].exWorksQuote.exWorksQuote).toBeCloseTo(137.6, 9);
    expect(quoteRates.list).toHaveBeenCalledTimes(1);
  });

  it('offers the rates as a read tool, keeps the only write tool last, and tells the model the final quote is the ex-works quote it never works out', () => {
    expect(COPILOT_TOOLS.map((t) => t.name)).toEqual([
      'get_saved_quote',
      'get_cost_summary',
      'get_process_line_detail',
      'get_route_comparison',
      'get_part_features',
      'run_what_if',
      'get_quote_rates',
      'get_blank_comparison',
      'get_measured_times',
      'get_inspection_plan',
      'update_preferences',
    ]);
    expect(copilotTools(false).map((t) => t.name)).toContain('get_quote_rates');
    expect(COPILOT_SYSTEM_PROMPT).toContain('The final quote is the ex-works quote');
    expect(COPILOT_SYSTEM_PROMPT).toContain('Never apply a rate yourself');
  });
});
