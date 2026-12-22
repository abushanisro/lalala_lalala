import {
  realWorkholdingItemPrices,
  realWorkholdingReference,
} from './workholding-reference';
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { workholdingCutTimer } from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import {
  selectWorkholding,
  type WorkholdingInput,
} from '../../../../../../modules/bom-items/costing/machining/workholding/workholding-selection';
import {
  workholdingTooling,
  workholdingToolingPerPartUsd,
  type WorkholdingShop,
  type WorkholdingToolingInput,
} from '../../../../../../modules/bom-items/costing/machining/workholding/workholding-tooling';
import { routeToolingItems } from '../../../../../../modules/bom-items/costing/shared/route-tooling';
import {
  TOOLING_CATALOGS,
  catalogItems,
} from '../../../../../../modules/tooling-costs/catalog/tooling-catalog';
import { stockReference } from '../../../../../../modules/bom-items/costing/stock/stock-reference';
import { realStockMachiningReference } from '../../stock/stock-test-data';
import { TEST_INR_PER_USD, workbookFixture } from '../workbook-fixture';

const PRICES = realWorkholdingItemPrices();
const STOCK = stockReference(realStockMachiningReference()).reference;
if (!STOCK) throw new Error("the stock model's reference is not on file");
const INR_TO_USD = 1 / TEST_INR_PER_USD;

const SHOP: WorkholdingShop = {
  buildRate: {
    usdPerHr: 81,
    source: "The reference machine records' fixture build rate",
  },
  mandrelBar: {
    material: 'Generic Steel, Hot Worked, AISI 1018',
    densityKgM3: 7870,
    pricePerKgUsd: 2.2,
    source: 'Stock price of the round bar, USA',
  },
  stock: { reference: STOCK, unitSystem: 'US', remnantMm: 152.4 },
};

const LATHE = {
  'Max Spindle Speed': {
    value: 4000,
    source: "The lathe's spindle speed (its machine record)",
  },
};

const lathe = (over: Partial<WorkholdingInput> = {}): WorkholdingInput => ({
  machineClass: '2_axis_lathe',
  stock: { form: 'round_bar', largestMm: 80, barDiameterMm: 50, tubeIdMm: null },
  nearNet: null,
  setups: 2,
  turned: { diameterMm: 45, lengthMm: 80 },
  thinWall: false,
  material: { cutCodeFamily: 1, grade: 'AISI 1018' },
  ...over,
});
const mill = (over: Partial<WorkholdingInput> = {}): WorkholdingInput => ({
  machineClass: '3_axis_mill',
  stock: { form: 'plate', largestMm: 120, barDiameterMm: null, tubeIdMm: null },
  nearNet: null,
  setups: 1,
  turned: null,
  thinWall: true,
  material: { cutCodeFamily: 30, grade: 'Aluminum, ANSI 6061' },
  ...over,
});

function items(part: WorkholdingInput, over: Partial<WorkholdingToolingInput> = {}) {
  return workholdingTooling({
    selection: selectWorkholding(part, realWorkholdingReference()),
    location: 'USA',
    prices: PRICES,
    shop: SHOP,
    inrToUsd: INR_TO_USD,
    amortizationParts: 10000,
    piece: {
      largestMm: part.stock?.largestMm ?? null,
      barDiameterMm: part.stock?.barDiameterMm ?? null,
      tubeIdMm: part.stock?.tubeIdMm ?? null,
    },
    turned: part.turned,
    machineSetup: {
      minutes: 30,
      source: "The lathe's setup_time_hr (its machine record)",
    },
    time: workholdingCutTimer(workbookFixture(), specAsCalculators(), LATHE),
    ...over,
  });
}

describe('lathe soft jaws, for the second chucking', () => {
  it("USA: one set for the 6 in chuck that holds a 50 mm bar, 68 USD, spread over the job's parts", () => {
    const made = items(lathe());
    expect(made).toHaveLength(1);
    expect(made.at(0)).toMatchObject({
      key: 'soft-jaws-setup-2',
      item: 'soft_jaws',
      setup: 2,
      description: 'Lathe soft jaws (setup 2)',
      costUsd: 68,
      amortizationParts: 10000,
      notCosted: null,
      priceBasis: 'regional',
      sourceUrl:
        'https://monsterjaws.com/6-steel-jaws-1-5mm-x-60-serrated-for-b-206-chucks-flat-end-2-ht/',
    });
    expect(made.at(0)?.perPartUsd).toBeCloseTo(0.0068, 10);
    expect(made.at(0)?.detail).toContain("inside the holder's install time");
    expect(made.at(0)?.steps.map((s) => s.fieldName)).toEqual([
      'Piece held',
      'Price of one set',
      'Soft jaws',
    ]);
  });

  it('a larger bar takes the set of the larger chuck: 8 in to 210 mm, 10 in to 254 mm, 12 in to 305 mm', () => {
    const cost = (barDiameterMm: number) =>
      items(
        lathe({
          stock: { form: 'round_bar', largestMm: 300, barDiameterMm, tubeIdMm: null },
        }),
      ).at(0)?.costUsd;
    expect([165, 200, 250, 305].map(cost)).toEqual([68, 86, 93, 218]);
  });

  it('India: its own price row, in rupees, converted at the rate on file', () => {
    const made = items(lathe(), { location: 'India' }).at(0);
    expect(made).toMatchObject({
      priceBasis: 'regional',
      notCosted: null,
      sourceUrl: 'https://www.indiamart.com/turnsnturns/cnc-soft-jaws.html',
    });
    expect(made?.costUsd).toBeCloseTo(600 / TEST_INR_PER_USD, 4);
    expect(made?.steps.map((s) => s.fieldName)).toEqual([
      'Piece held',
      'Price of one set',
      'US dollars per INR',
      'Soft jaws',
    ]);
  });

  it('India, a size its sellers do not list: the USA price converted, and the item says so', () => {
    const made = items(
      lathe({
        stock: { form: 'round_bar', largestMm: 400, barDiameterMm: 302, tubeIdMm: null },
      }),
      { location: 'India' },
    ).at(0);
    expect(made).toMatchObject({ costUsd: 218, priceBasis: 'reference_converted' });
    expect(made?.detail).toContain(
      'No India price is on file for it: the USA price, converted.',
    );
  });

  it('a piece no priced chuck holds is not costed, and says the largest priced', () => {
    const made = items(
      lathe({
        stock: { form: 'round_bar', largestMm: 400, barDiameterMm: 320, tubeIdMm: null },
      }),
    ).at(0);
    expect(made).toMatchObject({ costUsd: null, perPartUsd: null, priceBasis: null });
    expect(made?.notCosted).toBe(
      'no lathe soft jaws are priced for a piece of 320 mm (the largest priced: 305 mm; tblWorkholdingItemPrices).',
    );
  });

  it('with no rupee rate on file an Indian price is not converted at a guess', () => {
    expect(items(lathe(), { location: 'India', inrToUsd: null }).at(0)?.notCosted).toBe(
      'the set is priced in INR and its rate to the US dollar is not on file.',
    );
  });

  it('with no annual volume the investment is shown and not spread', () => {
    expect(items(lathe(), { amortizationParts: null }).at(0)).toMatchObject({
      costUsd: 68,
      perPartUsd: null,
      amortizationParts: null,
    });
  });
});

describe('vise soft jaws, for a thin-walled part on a mill', () => {
  it("one pair for a 6 in vise, 26 USD; India has no price of its own and reads the USA's", () => {
    expect(items(mill()).at(0)).toMatchObject({
      key: 'soft-jaws-setup-1',
      description: 'Vise soft jaws (setup 1)',
      costUsd: 26,
      priceBasis: 'regional',
    });
    expect(items(mill(), { location: 'India' }).at(0)).toMatchObject({
      costUsd: 26,
      priceBasis: 'reference_converted',
    });
    expect(items(mill()).at(0)?.detail).toContain(
      "Milling the part's shape into the jaws is not costed",
    );
  });

  it('a piece wider than the priced jaws is not costed', () => {
    const made = items(
      mill({
        stock: { form: 'plate', largestMm: 300, barDiameterMm: null, tubeIdMm: null },
      }),
    ).at(0);
    expect(made?.notCosted).toBe(
      'no vise soft jaws are priced for a piece of 300 mm (the largest priced: 152.4 mm; tblWorkholdingItemPrices).',
    );
  });
});

describe('a mandrel, for a part turned from tube', () => {
  const tube = lathe({
    stock: { form: 'round_tube', largestMm: 80, barDiameterMm: 50, tubeIdMm: 40 },
    setups: 1,
  });

  it("is its bar, as the stock model cuts it, the lathe's setup for the one piece, and its rough and finish turning, at the build rate", () => {
    const made = items(tube).at(0);
    expect(made).toMatchObject({
      key: 'mandrel-setup-1',
      item: 'mandrel',
      description: 'Mandrel (setup 1)',
      notCosted: null,
      amortizationParts: 10000,
    });
    const value = (name: string) =>
      Number(made?.steps.find((s) => s.fieldName === name)?.value);
    expect(value('Mandrel diameter')).toBe(40);
    expect(value('Mandrel length')).toBe(80);
    expect(made?.steps.find((s) => s.fieldName === 'Bar stock')?.value).toBe(
      '2" round bar',
    );
    expect(value('Bar bought')).toBeCloseTo(
      ((((Math.PI / 4) * 50.8 ** 2 * 6096) / 61) * 7870) / 1e9,
      4,
    );
    expect(value('Bar cost')).toBeCloseTo(value('Bar bought') * 2.2, 2);
    expect(value('Rough turning')).toBeGreaterThan(0);
    expect(value('Finish turning')).toBeGreaterThan(0);
    expect(value('Turning cost')).toBeCloseTo(
      ((value('Rough turning') + value('Finish turning')) / 3600) * 81,
      2,
    );
    expect(value('Lathe setup')).toBe(30);
    expect(value('Setup cost')).toBeCloseTo((30 / 60) * 81, 6);
    expect(made?.costUsd).toBeCloseTo(
      value('Bar cost') + value('Setup cost') + value('Turning cost'),
      2,
    );
    expect(made?.costUsd).toBeCloseTo(46.48, 1);
    expect(made?.perPartUsd).toBeCloseTo((made?.costUsd ?? 0) / 10000, 8);
    if (process.env.SHOW_MANDREL)
      console.log(
        JSON.stringify(
          made?.steps.map((x) => [x.fieldName, x.value, x.source ?? x.formula]),
          null,
          1,
        ),
        made?.detail,
      );
    expect(made?.detail).toContain('Hardening and grinding it are not costed');
  });

  it("holds a thin part cut from solid bar by the hole through it on its turning axis: the mandrel is that bore's", () => {
    const ring = lathe({ thinWall: true, setups: 1 });
    const made = items(ring, {
      turned: { diameterMm: 45, lengthMm: 80, throughBoreMm: 36 },
    }).find((i) => i.item === 'mandrel');
    expect(made?.notCosted).toBeNull();
    const bore = made?.steps.find((s) => s.fieldName === 'Mandrel diameter');
    expect(bore?.value).toBe(36);
    expect(bore?.source).toBe(
      'CAD: the hole through the whole part on its turning axis (the largest round that passes it)',
    );
    expect(made?.costUsd).toBeGreaterThan(0);
    const ofTube = items(tube, {
      turned: { diameterMm: 45, lengthMm: 80, throughBoreMm: 36 },
    }).find((i) => i.item === 'mandrel');
    expect(ofTube?.steps.find((s) => s.fieldName === 'Mandrel diameter')?.value).toBe(40);
  });

  it("says what it lacks: a bore, a bar price, a build rate, the lathe's setup time, the stock model", () => {
    const why = (over: Partial<WorkholdingToolingInput>, part = tube) =>
      items(part, over).find((i) => i.item === 'mandrel')?.notCosted;
    expect(why({}, lathe({ thinWall: true, setups: 1 }))).toBe(
      'the part has no bore for a mandrel to hold it by: its stock is not a tube, and no hole goes through it on its turning axis.',
    );
    expect(why({ shop: { ...SHOP, mandrelBar: null } })).toBe(
      "no steel round bar is priced for USA, so the mandrel's bar has no price.",
    );
    expect(why({ shop: { ...SHOP, buildRate: null } })).toBe(
      'no build rate is on file for the hours of turning it.',
    );
    expect(why({ machineSetup: null })).toBe(
      "the lathe's own setup time is not on file, so setting it up for the one mandrel has no time.",
    );
    expect(why({ shop: { ...SHOP, stock: null } })).toBe(
      "the stock model's reference is not staged, so the mandrel's bar could not be sized.",
    );
    expect(why({ time: () => ({ sec: null, missing: ['Rough Speed Min'] }) })).toBe(
      'its turning could not be timed (missing: Rough Speed Min).',
    );
    expect(
      why({ time: workholdingCutTimer(workbookFixture(), specAsCalculators()) }),
    ).toBe(
      'its turning could not be timed (missing: Rough Turning: Max Spindle Speed; Finish Turning: Max Spindle Speed).',
    );
  });
});

describe('the items as tooling records', () => {
  it('a costed item with parts to spread over is written as a fixture; one not costed, or with no annual volume, is not', () => {
    const jaws = items(lathe());
    expect(routeToolingItems({ family: 'turned', machiningTooling: jaws })).toEqual([
      {
        key: 'machining-soft-jaws-setup-2',
        toolingType: 'fixture',
        description: 'Lathe soft jaws (setup 2)',
        specifications: jaws.at(0)?.detail,
        investmentUsd: 68,
        amortizationParts: 10000,
        manufacturingProcess: 'machining',
        catalogSource: '2026-03:tblWorkholdingItemPrices:0',
      },
    ]);
    expect(workholdingToolingPerPartUsd(jaws)).toBeCloseTo(0.0068, 10);
    expect(
      routeToolingItems({
        family: 'turned',
        machiningTooling: items(lathe(), { amortizationParts: null }),
      }),
    ).toEqual([]);
    expect(
      routeToolingItems({
        family: 'turned',
        machiningTooling: items(
          lathe({
            stock: {
              form: 'round_bar',
              largestMm: 400,
              barDiameterMm: 320,
              tubeIdMm: null,
            },
          }),
        ),
      }),
    ).toEqual([]);
  });

  it('soft jaws name the price row they were priced from as the machining tooling catalog names it; a mandrel, made in the toolroom, names none', () => {
    const workholding = TOOLING_CATALOGS.machining.find(
      (def) => def.table === 'tblWorkholdingItemPrices',
    );
    if (!workholding)
      throw new Error(
        'the machining tooling catalog does not list the workholding prices',
      );
    const catalog = catalogItems(
      workholding,
      '2026-03',
      PRICES as unknown as Record<string, unknown>[],
      (amount) => amount * INR_TO_USD,
    ).items;
    for (const [made, price, name] of [
      [items(lathe()).at(0), 68, 'Lathe soft jaws'],
      [items(mill()).at(0), 26, 'Vise soft jaws'],
    ] as const) {
      const row = catalog.find((item) => item.id === made?.catalogSource);
      expect(row).toMatchObject({ name, unitCostUsd: price, kind: 'Workholding' });
    }
    const mandrelItem = items(
      lathe({
        stock: { form: 'tube', largestMm: 80, barDiameterMm: 50, tubeIdMm: 30 },
        setups: 1,
      }),
    ).find((item) => item.item === 'mandrel');
    expect(mandrelItem?.catalogSource ?? null).toBeNull();
    for (const item of items(mill({ nearNet: 'casting', thinWall: false })))
      expect(item.catalogSource).toBeNull();
  });

  it('a dedicated fixture is named and not costed yet', () => {
    const made = items(mill({ nearNet: 'casting', thinWall: false })).at(0);
    expect(made).toMatchObject({
      key: 'dedicated-fixture-setup-1',
      item: 'dedicated_fixture',
      costUsd: null,
      notCosted: 'its cost is not worked out yet for this route.',
    });
  });

  it("a part held in the machine's own holders charges nothing", () => {
    expect(items(mill({ thinWall: false }))).toEqual([]);
    expect(items(lathe({ setups: 1 }))).toEqual([]);
  });
});
