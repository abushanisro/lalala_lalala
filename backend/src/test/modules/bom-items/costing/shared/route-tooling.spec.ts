import { routeToolingItems } from '../../../../../modules/bom-items/costing/shared/route-tooling';
import { TOOLING_CATALOGS } from '../../../../../modules/tooling-costs/catalog/tooling-catalog';

const mold = {
  moldClass: 'Class104',
  moldLifeShotRating: 100000,
  moldCostUsd: 9808.59,
  moldCostPerPartUsd: 1.9617,
  annualVolume: 1000,
  productionLifeYears: 5,
  moldsRequired: 1,
  moldToolLifeShots: 144000,
  moldBomSubtotalUsd: 4180,
};

describe('routeToolingItems', () => {
  it('the injection mold is one tool: the whole investment spread over annual volume x production life', () => {
    const [m] = routeToolingItems({ family: 'plastic_molded', tooling: mold } as never);
    expect(m).toMatchObject({
      key: 'mold',
      investmentUsd: 9808.59,
      amortizationParts: 5000,
      description: 'Injection mold (SPI Class104)',
    });
    expect(m!.investmentUsd / m!.amortizationParts).toBeCloseTo(
      mold.moldCostPerPartUsd,
      3,
    );
  });

  it('a route with no priced tooling has none', () => {
    expect(routeToolingItems({ family: 'plastic_molded' } as never)).toEqual([]);
    expect(
      routeToolingItems({
        family: 'plastic_molded',
        tooling: { ...mold, moldCostUsd: 0 },
      } as never),
    ).toEqual([]);
  });

  it('a mold with no volume to spread over is not written: the engine already says it cannot size it', () => {
    expect(
      routeToolingItems({
        family: 'plastic_molded',
        tooling: { ...mold, annualVolume: 0 },
      } as never),
    ).toEqual([]);
  });
});

describe('routeToolingItems: casting', () => {
  const die = {
    ok: true,
    complexity: 'Average',
    diesRequired: 2,
    dieSizeMm: [400, 300, 250.4],
    shotsPerDie: 100000,
    dieCostUsd: 21000,
    totalToolingUsd: 42000,
    perPartUsd: 0.84,
  };

  it('the die is one investment spread over the parts its per-part cost implies', () => {
    const [d] = routeToolingItems({ family: 'die_casting', dieTooling: die } as never);
    expect(d).toMatchObject({
      key: 'die',
      description: 'Die casting die (Average)',
      investmentUsd: 42000,
      amortizationParts: 50000,
    });
    expect(d!.investmentUsd / d!.amortizationParts).toBeCloseTo(0.84, 4);
  });

  it('the coreboxes are a tool of their own, for die and sand casting alike', () => {
    const items = routeToolingItems({
      family: 'die_casting',
      dieTooling: die,
      coreboxTooling: {
        boxes: 2,
        costUsd: 3000,
        perPartUsd: 0.06,
        detail: 'core 1: sand, 2 boxes',
      },
    } as never);
    expect(items.map((i) => i.key)).toEqual(['die', 'corebox']);
    expect(items[1]).toMatchObject({ investmentUsd: 3000, amortizationParts: 50000 });
  });

  it('a die that could not be priced, or amortised, is not written', () => {
    expect(
      routeToolingItems({
        family: 'die_casting',
        dieTooling: { ...die, ok: false },
      } as never),
    ).toEqual([]);
    expect(
      routeToolingItems({
        family: 'die_casting',
        dieTooling: { ...die, perPartUsd: null },
      } as never),
    ).toEqual([]);
  });

  it('a tool too cheap per part to recover a reliable count from is not written (rounding would change its amortisation by more than 0.1%)', () => {
    expect(
      routeToolingItems({
        family: 'die_casting',
        dieTooling: { ...die, perPartUsd: 0.0123 },
      } as never),
    ).toEqual([]);
  });
});

describe('routeToolingItems: hydroforming', () => {
  const tool = {
    key: 'hydroform-deep-draw',
    description: 'Hydroform deep draw tool (punch and draw ring)',
    detail: '2 tool(s) a set',
    costUsd: 5244.69,
    toolCostUsd: 2622.35,
    perPartUsd: 0.5245,
    amortizationParts: 10000,
  };
  const die = {
    key: 'offline-blanking-die',
    description: 'Offline blanking die',
    detail: 'Not costed',
    costUsd: null,
    toolCostUsd: null,
    perPartUsd: null,
    amortizationParts: null,
  };

  it('the hydroform tool is written over the parts the engine spread it over, not a count recovered from the rounded per-part cost', () => {
    expect(
      routeToolingItems({ family: 'sheet_metal', hydroformingTooling: [tool, die] }),
    ).toEqual([
      {
        key: 'hydroforming-hydroform-deep-draw',
        toolingType: 'die',
        description: tool.description,
        specifications: tool.detail,
        investmentUsd: 5244.69,
        amortizationParts: 10000,
        manufacturingProcess: 'hydroforming',
        catalogSource: null,
      },
    ]);
  });

  it('a hydroform tool with no volume to spread over, or not costed, is not written', () => {
    expect(
      routeToolingItems({
        family: 'sheet_metal',
        hydroformingTooling: [
          { ...tool, costUsd: null, perPartUsd: null, amortizationParts: null },
          die,
        ],
      }),
    ).toEqual([]);
  });
});

describe('routeToolingItems: where a tool belongs', () => {
  const tool = (key: string) => ({
    key,
    description: key,
    detail: '',
    costUsd: 500,
    perPartUsd: 0.5,
    amortizationParts: 1000,
  });
  const die = { ok: true, complexity: 'medium', totalToolingUsd: 30000, perPartUsd: 3 };
  const box = { boxes: 2, detail: '', costUsd: 1840, perPartUsd: 0.184 };

  it('each tool names its process as a tooling catalog domain, so the Cost Guide opens it on its own process', () => {
    const processOf = (summary: object) =>
      routeToolingItems(summary as never).map((t) => [t.key, t.manufacturingProcess]);
    expect(processOf({ family: 'plastic_molded', tooling: mold })).toEqual([
      ['mold', 'injection_molding'],
    ]);
    expect(
      processOf({ family: 'die_cast', dieTooling: die, coreboxTooling: box }),
    ).toEqual([
      ['die', 'die_casting'],
      ['corebox', 'die_casting'],
    ]);
    expect(processOf({ family: 'sand_cast', coreboxTooling: box })).toEqual([
      ['corebox', 'sand_casting'],
    ]);
    expect(
      processOf({ family: 'sheet_metal', rollFormingTooling: [tool('rolls')] }),
    ).toEqual([['roll-forming-rolls', 'sheet_roll_forming']]);
    expect(
      processOf({ family: 'milled', machiningTooling: [tool('soft-jaws-setup-1')] }),
    ).toEqual([['machining-soft-jaws-setup-1', 'machining']]);
  });

  it('names only processes that have a tooling catalog; a tool of a process without one names none', () => {
    const everything = routeToolingItems({
      family: 'die_cast',
      tooling: mold,
      dieTooling: die,
      coreboxTooling: box,
      hydroformingTooling: [tool('a')],
      rollFormingTooling: [tool('b')],
      machiningTooling: [tool('c')],
      forgingDies: { sets: 1, detail: '', costUsd: 9000, perPartUsd: 0.9 },
      barTubeTooling: [tool('d')],
      rotoBlowTooling: [tool('e')],
    } as never);
    const named = [
      ...new Set(
        everything
          .map((t) => t.manufacturingProcess)
          .filter((p): p is string => p !== null),
      ),
    ];
    expect(named.length).toBeGreaterThan(4);
    for (const process of named) expect(Object.keys(TOOLING_CATALOGS)).toContain(process);
    expect(
      everything.filter((t) => t.manufacturingProcess === null).map((t) => t.key),
    ).toEqual(['forging-dies', 'bar-tube-d', 'roto-blow-e']);
  });

  it('a tool the engine priced from a catalog row carries that row; one it worked out itself carries none', () => {
    const jaws = {
      ...tool('soft-jaws-setup-1'),
      catalogSource: '2026-03:tblWorkholdingItemPrices:8',
    };
    const mandrel = { ...tool('mandrel-setup-1'), catalogSource: null };
    expect(
      routeToolingItems({
        family: 'milled',
        machiningTooling: [jaws, mandrel],
      } as never).map((t) => t.catalogSource),
    ).toEqual(['2026-03:tblWorkholdingItemPrices:8', null]);
    expect(
      routeToolingItems({ family: 'plastic_molded', tooling: mold } as never)[0]
        ?.catalogSource,
    ).toBeNull();
  });
});
