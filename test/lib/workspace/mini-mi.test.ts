import { describe, expect, it } from 'vitest';

import type { CostRow, CostTable } from '@/lib/costing/cost-table';
import {
  USD_DISPLAY,
  appliedRevision,
  currencyNote,
  cycle,
  displayOf,
  miniInputs,
  miniMiFrom,
  money,
} from '@/lib/workspace/mini-mi';

const row = (
  id: string,
  parentId: string | null,
  kind: CostRow['kind'],
  name: string,
  values: CostRow['values'],
  over: Partial<CostRow> = {},
): CostRow => ({ id, parentId, kind, name, status: 'ok', values, ...over });
const table: CostTable = {
  currency: 'USD',
  columns: [],
  rows: [
    row('part:I1', null, 'part', 'Mirror Cover', {
      pieceCost: 1.912,
      materialCost: 0.412,
      processCost: 0.9,
      amortizedBatchSetup: 0.05,
      tooling: 0.55,
      capitalInvestment: 27500,
      annualVolume: 10000,
      finishMassKg: 0.184,
      materialUnitCost: 2.24,
    }),
    row('material:M1', 'part:I1', 'material', 'ABS, High Impact', {
      materialCost: 0.412,
    }),
    row('group:Plastic Molding', 'part:I1', 'group', 'Plastic Molding', {
      processCost: 0.9,
      amortizedBatchSetup: 0.05,
    }),
    row('process:R1', 'group:Plastic Molding', 'process', 'Injection Molding', {
      processCost: 0.9,
      amortizedBatchSetup: 0.05,
      laborTimeSec: 38.4,
      machineName: 'Injection press 350 t',
      machineRate: 62,
    }),
    row('phase:R1:0', 'process:R1', 'phase', 'Cooling', { laborTimeSec: 21 }),
    row('phase:R1:1', 'process:R1', 'phase', 'Fill', { laborTimeSec: 2.4 }),
    row(
      'tooling:T1',
      'part:I1',
      'tooling',
      'Injection mold, 1 cavity',
      { tooling: 0.55, capitalInvestment: 27500 },
      { note: 'Priced from mold_base row 4 (plastic)' },
    ),
  ],
};

describe('miniMiFrom', () => {
  it('is nothing while there is no cost table', () => {
    expect(miniMiFrom(undefined)).toBeNull();
    expect(miniMiFrom(null)).toBeNull();
    expect(miniMiFrom({ currency: 'USD', columns: [], rows: [] })).toBeNull();
  });

  it('gives the cost per part and the parts of it that are not zero, as stored', () => {
    const mi = miniMiFrom(table);
    expect(mi).toMatchObject({
      name: 'Mirror Cover',
      total: 1.912,
      investment: 27500,
      attention: null,
      finishMassKg: 0.184,
      materialUnitCost: 2.24,
    });
    expect(mi?.split).toEqual([
      { key: 'material', label: 'Material', value: 0.412 },
      { key: 'process', label: 'Process', value: 0.9 },
      { key: 'setup', label: 'Setup', value: 0.05 },
      { key: 'tooling', label: 'Tooling', value: 0.55 },
    ]);
  });

  it('gives each operation with its group, machine, cycle time, cycle phases, and its process cost and setup together', () => {
    const [op] = miniMiFrom(table)?.operations ?? [];
    expect(op).toMatchObject({
      id: 'process:R1',
      name: 'Injection Molding',
      group: 'Plastic Molding',
      machine: 'Injection press 350 t',
      cycleSec: 38.4,
      attention: null,
    });
    expect(op?.cost).toBeCloseTo(0.95, 10);
    expect(op?.phases).toEqual([
      { name: 'Cooling', seconds: 21 },
      { name: 'Fill', seconds: 2.4 },
    ]);
    expect(op?.machineCycleSec).toBeNull();
  });

  it('gives one cycle of the machine beside the time per part, where a cycle makes several parts', () => {
    const cell = (fieldSeconds?: number) => ({
      laborTimeSec: {
        kind: 'calculator' as const,
        calculator: 'Injection Molding - Cycle Time',
        field: 'Cycle Time',
        secondsPerUnit: 1,
        ...(fieldSeconds === undefined ? {} : { fieldSeconds }),
      },
    });
    const withCell = (edits: CostRow['edits']): CostTable => ({
      ...table,
      rows: table.rows.map((r) => (r.id === 'process:R1' ? { ...r, edits } : r)),
    });
    expect(miniMiFrom(withCell(cell(76.8)))?.operations[0]?.machineCycleSec).toBe(76.8);
    expect(miniMiFrom(withCell(cell(38.4)))?.operations[0]?.machineCycleSec).toBeNull();
    expect(miniMiFrom(withCell(cell()))?.operations[0]?.machineCycleSec).toBeNull();
    expect(
      miniMiFrom(withCell({ batchSize: { kind: 'scenario', field: 'batchSize' } }))
        ?.operations[0]?.machineCycleSec,
    ).toBeNull();
  });

  it("gives the material and the tooling with where the tool's price came from", () => {
    const mi = miniMiFrom(table);
    expect(mi?.materials).toEqual([
      { id: 'material:M1', name: 'ABS, High Impact', cost: 0.412 },
    ]);
    expect(mi?.tooling).toEqual([
      {
        id: 'tooling:T1',
        name: 'Injection mold, 1 cavity',
        perPart: 0.55,
        investment: 27500,
        note: 'Priced from mold_base row 4 (plastic)',
      },
    ]);
  });

  it('shows no total for a part with no cost applied, with the reason the backend gives', () => {
    const bare: CostTable = {
      currency: 'USD',
      columns: [],
      rows: [
        row(
          'part:I1',
          null,
          'part',
          'Mirror Cover',
          { pieceCost: 0, annualVolume: null },
          { status: 'attention', statusNote: 'No cost has been applied yet.' },
        ),
      ],
    };
    expect(miniMiFrom(bare)).toMatchObject({
      total: null,
      split: [],
      operations: [],
      tooling: [],
      attention: 'No cost has been applied yet.',
    });
  });

  it('says which operation carries no cost, and never turns a missing figure into a zero', () => {
    const flagged: CostTable = {
      ...table,
      rows: [
        ...table.rows,
        row(
          'process:R2',
          'group:Plastic Molding',
          'process',
          'Gate Trim',
          { machineName: null },
          { status: 'attention', statusNote: 'This operation carries no cost.' },
        ),
      ],
    };
    const trim = miniMiFrom(flagged)?.operations.find((o) => o.id === 'process:R2');
    expect(trim).toMatchObject({
      cost: null,
      cycleSec: null,
      machine: '',
      attention: 'This operation carries no cost.',
    });
  });
});

describe('the inputs a cost was applied with', () => {
  it('are read from the part, in words', () => {
    expect(
      miniInputs({
        materialGrade: 'ABS, High Impact',
        annualVolume: 10000,
        scenarioOverrides: {
          processGroup: 'Plastic Molding',
          location: 'USA',
          productionLifeYears: 5,
          batchSize: 2500,
        },
      }),
    ).toEqual([
      { label: 'Material', value: 'ABS, High Impact' },
      { label: 'Process', value: 'Plastic Molding' },
      { label: 'Made in', value: 'USA' },
      { label: 'Quantity a year', value: '10,000' },
      { label: 'Production life', value: '5 years' },
      { label: 'Batch size', value: '2,500' },
    ]);
  });

  it('say what is used when one was never set', () => {
    expect(miniInputs({}).map((i) => i.value)).toEqual([
      'Not chosen',
      'Not chosen',
      'Not chosen',
      'Not stated',
      "Engine's own",
      'From the quantity',
    ]);
    const regions = [
      { region: 'Maharashtra', name: 'Pune (Maharashtra)', isDefault: true },
      { region: 'Hosur', name: 'Hosur (Tamil Nadu)', isDefault: false },
    ];
    const madeIn = (scenarioOverrides: Record<string, unknown>) =>
      miniInputs({ scenarioOverrides }, regions).find((i) => i.label === 'Made in')
        ?.value;
    expect(madeIn({ location: 'India', costRegion: 'Hosur' })).toBe(
      'India · Hosur (Tamil Nadu)',
    );
    expect(madeIn({ location: 'India' })).toBe('India · Pune (Maharashtra)');
    expect(madeIn({ location: 'India', costRegion: 'Texas' })).toBe(
      'India · Pune (Maharashtra)',
    );
    expect(
      miniInputs({ scenarioOverrides: { location: 'USA', costRegion: 'Hosur' } }).find(
        (i) => i.label === 'Made in',
      )?.value,
    ).toBe('USA');
    expect(
      miniInputs({ scenarioOverrides: { productionLifeYears: 1, batchSize: null } })
        .slice(4)
        .map((i) => i.value),
    ).toEqual(['1 year', 'From the quantity']);
  });

  it('show the number the engine resolves when the batch size or production life was never set by hand', () => {
    const item = {
      annualVolume: 15000,
      scenarioOverrides: { batchSize: null },
      resolvedCostingInputs: { batchSize: 3750, productionLifeYears: 5 },
    };
    expect(miniInputs(item).slice(4)).toEqual([
      { label: 'Production life', value: '5 years' },
      { label: 'Batch size', value: '3,750' },
    ]);
    expect(
      miniInputs({ ...item, scenarioOverrides: { batchSize: 500 } }).slice(5),
    ).toEqual([{ label: 'Batch size', value: '500' }]);
  });

  it('carry the revision of the applied cost, which rises with every Apply', () => {
    expect(
      appliedRevision({
        scenarioOverrides: { appliedScenario: { revision: 3, status: 'applied' } },
      }),
    ).toBe(3);
    expect(appliedRevision({ scenarioOverrides: {} })).toBe(0);
    expect(appliedRevision(undefined)).toBe(0);
  });
});

describe('figures in words', () => {
  it('writes money with two decimals from a dollar up and three below, and a dash for none', () => {
    expect([1.912, 27500, 0.412, 0, null].map(money)).toEqual([
      '$1.91',
      '$27,500.00',
      '$0.412',
      '$0.00',
      'Not set',
    ]);
  });

  it('writes a cycle in seconds under a minute, minutes under an hour, else hours', () => {
    expect([38.4, 119, 150, 10404, null].map(cycle)).toEqual([
      '38.4 s',
      '2 min',
      '2.5 min',
      '2.89 h',
      'Not set',
    ]);
  });
});

describe('the currency the cost is shown in', () => {
  const rupees = {
    currency: 'INR',
    symbol: '₹',
    fromUsd: 90,
    note: '1 USD = 90.00 INR, the reference rate of 2026-12-02',
  };

  it('is the one the table names, and the dollar when it names none or one that cannot convert', () => {
    expect(miniMiFrom(table)?.display).toBe(USD_DISPLAY);
    expect(miniMiFrom({ ...table, display: rupees })?.display).toEqual(rupees);
    for (const broken of [
      null,
      {},
      { currency: 'INR', symbol: '₹' },
      { ...rupees, fromUsd: 0 },
      { ...rupees, fromUsd: Number.NaN },
    ])
      expect(displayOf(broken)).toBe(USD_DISPLAY);
    expect(displayOf({ currency: 'EUR', symbol: '€', fromUsd: 0.92 })).toEqual({
      currency: 'EUR',
      symbol: '€',
      fromUsd: 0.92,
      note: null,
    });
  });

  it("writes money from the stored dollars in that currency, as the chat's tools write it", () => {
    expect([6.25, 27500, 0.001].map((value) => money(value, rupees))).toEqual([
      '₹562.50',
      '₹2,475,000.00',
      '₹0.090',
    ]);
    expect(money(6.25, USD_DISPLAY)).toBe('$6.25');
    expect(money(null, rupees)).toBe('Not set');
  });

  it('says which currency and at what rate, and nothing for the dollar', () => {
    expect(currencyNote(USD_DISPLAY)).toBeNull();
    expect(currencyNote(rupees)).toBe(
      'Shown in INR. 1 USD = 90.00 INR, the reference rate of 2026-12-02.',
    );
    expect(currencyNote({ ...rupees, note: null })).toBe('Shown in INR.');
  });
});

describe('the ex-works quote', () => {
  const quote = {
    location: 'India',
    source: 'organization' as const,
    partCost: 4,
    additions: 0.675,
    total: 4.675,
    lines: [
      {
        key: 'materialOverhead' as const,
        label: 'Material overhead',
        pct: 2,
        base: 'material' as const,
        baseAmount: 1,
        amount: 0.02,
      },
      {
        key: 'processOverhead' as const,
        label: 'Process overhead',
        pct: 3,
        base: 'process' as const,
        baseAmount: 2.5,
        amount: 0.075,
      },
      {
        key: 'rejection' as const,
        label: 'Rejection',
        pct: 2,
        base: 'partCost' as const,
        baseAmount: 4,
        amount: 0.08,
      },
      {
        key: 'sga' as const,
        label: 'SG&A',
        pct: 12.5,
        base: 'partCost' as const,
        baseAmount: 4,
        amount: 0.5,
      },
    ],
  };

  it('is the one the table states: the part cost, each addition with its rate in words, and the price they add up to', () => {
    expect(miniMiFrom({ ...table, quote })?.quote).toEqual({
      factory: 'India',
      own: true,
      partCost: 4,
      total: 4.675,
      lines: [
        {
          key: 'materialOverhead',
          label: 'Material overhead',
          of: '2% of material cost',
          amount: 0.02,
        },
        {
          key: 'processOverhead',
          label: 'Process overhead',
          of: '3% of process cost',
          amount: 0.075,
        },
        { key: 'rejection', label: 'Rejection', of: '2% of part cost', amount: 0.08 },
        { key: 'sga', label: 'SG&A', of: '12.5% of part cost', amount: 0.5 },
      ],
    });
    expect(
      miniMiFrom({ ...table, quote: { ...quote, source: 'default' } })?.quote?.own,
    ).toBe(false);
  });

  it('is not shown where the table has none, where it comes without its lines, or for a part with no cost applied', () => {
    expect(miniMiFrom(table)?.quote).toBeNull();
    expect(miniMiFrom({ ...table, quote: null })?.quote).toBeNull();
    expect(
      miniMiFrom({
        ...table,
        quote: {
          location: 'India',
          source: 'default',
          partCost: 4,
          additions: 0.675,
          total: 4.675,
        },
      })?.quote,
    ).toBeNull();
    const uncosted = {
      ...table,
      rows: table.rows.filter((r) => r.kind === 'part'),
      quote,
    };
    expect(miniMiFrom(uncosted)?.quote).toBeNull();
  });
});
