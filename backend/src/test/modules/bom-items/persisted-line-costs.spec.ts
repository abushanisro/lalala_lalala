import { readFileSync } from 'fs';
import { join } from 'path';

import { applyPersistedRouteToSummary } from '../../../modules/bom-items/costing/shared/core/cost-engine';
import { getProcessLabelForClass } from '../../../modules/bom-items/costing/shared/core/manufacturing-process-registry';

const CONTROLLER = join(
  __dirname,
  '..',
  '..',
  '..',
  'modules',
  'bom-items',
  'services',
  'route-application.service.ts',
);
const RPC = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'migrations',
  '706_persist_process_line_costs.sql',
);
const RPC_CURRENT = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'migrations',
  '718_costed_operation_provenance.sql',
);
const executable = (src: string) =>
  src
    .split(/\r?\n/)
    .filter((l) => !/^\s*(--|\/\/|\*|\/\*)/.test(l))
    .join('\n');

const COST_COLS = [
  'setup_cost_per_part',
  'total_cycle_cost_per_part',
  'total_cost_per_part',
] as const;

describe('the writer sends the engine per-line costs', () => {
  const code = executable(readFileSync(CONTROLLER, 'utf8'));

  it.each(COST_COLS)('writes %s', (col) => {
    expect(code).toContain(col);
  });

  it('passes the engine values through instead of computing new ones', () => {
    expect(code).toMatch(/setup_cost_per_part:\s*line\.setupCost/);
    expect(code).toMatch(/total_cycle_cost_per_part:\s*line\.runCost/);
    expect(code).toMatch(/total_cost_per_part:\s*line\.totalCost/);
  });

  it('persists NULL, never 0, when the engine costed nothing', () => {
    expect(code).toMatch(/setup_cost_per_part:\s*line\.setupCost \?\? null/);
    expect(code).not.toMatch(/setupCost\s*\?\?\s*0/);
    expect(code).not.toMatch(/totalCost\s*\?\?\s*0/);
  });
});

describe('the generation-swap RPC carries them too', () => {
  const sql = readFileSync(RPC, 'utf8');

  it.each(COST_COLS)('declares %s in the recordset', (col) => {
    const recordset = sql.slice(sql.indexOf('jsonb_to_recordset'));
    expect(recordset).toContain(col);
  });

  it.each(COST_COLS)('inserts %s', (col) => {
    const insert = sql.slice(
      sql.indexOf('INSERT INTO process_cost_records'),
      sql.indexOf('FROM jsonb_to_recordset'),
    );
    expect(insert).toContain(col);
  });

  it('keeps the 704 atomic-replacement semantics intact', () => {
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('SECURITY INVOKER');
    expect(sql).toContain('refusing to replace with an empty generation');
    expect(sql).toMatch(
      /DELETE FROM process_cost_records[\s\S]{0,120}INSERT INTO process_cost_records/,
    );
    expect(sql).toMatch(/v_inserted <> jsonb_array_length\(p_rows\)/);
  });

  it('does not redefine the rollup trigger', () => {
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION sync_process_cost_to_bom_item');
    expect(sql).not.toContain('CREATE TRIGGER');
  });
});

describe('a persisted generation round-trips through the Cost Guide overlay', () => {
  const row = (over: Record<string, unknown>) =>
    ({
      machine_class: 'fiber_laser',
      machine_name: 'NTC TLM-404 3300',
      mhr_id: null,
      operation: 'Laser Cut',
      process_group: 'Sheet Metal',
      process_route: 'Laser Cutting',
      cycle_time: 1.2,
      setup_time: 15,
      direct_rate: 1.942216,
      setup_cost_per_part: 0.0001,
      total_cycle_cost_per_part: 0.00013952,
      total_cost_per_part: 0.00023952,
      ...over,
    }) as never;

  const summarise = (rows: unknown[]) =>
    applyPersistedRouteToSummary(
      {
        processLines: [
          {
            process: 'Laser Cutting',
            machineClass: 'fiber_laser',
            machineName: 'x',
            cycleTimeMin: 99,
            setupCost: 9,
            runCost: 9,
            totalCost: 9,
            hourlyRate: 0,
          },
          {
            process: 'Press Brake',
            machineClass: 'press_brake',
            machineName: 'x',
            cycleTimeMin: 99,
            setupCost: 9,
            runCost: 9,
            totalCost: 9,
            hourlyRate: 0,
          },
        ],
        cycleTimes: { laserMin: 99, pressBrakeMin: 99, totalMin: 198 },
        totalProcessCost: 0,
        materialCost: 0,
        totalCost: 0,
        warnings: [],
      } as never,
      rows as never,
      getProcessLabelForClass(),
    ) as never as {
      processLines: Array<{
        process: string;
        setupCost: number;
        runCost: number;
        totalCost: number;
      }>;
      totalProcessCost: number;
    };

  it('shows one operation at its persisted cost, not zero', () => {
    const out = summarise([row({})]);
    const line = out.processLines.find((l) => l.process === 'Laser Cutting')!;
    expect(line.totalCost).toBeCloseTo(0.00023952, 8);
    expect(line.setupCost).toBeCloseTo(0.0001, 8);
    expect(line.runCost).toBeCloseTo(0.00013952, 8);
    expect(line.totalCost).not.toBe(0);
  });

  it('totals multiple operations rather than taking the last', () => {
    const out = summarise([
      row({}),
      row({
        machine_class: 'press_brake',
        machine_name: 'Amada HG 8025',
        operation: 'Bend Brake',
        process_route: 'Bending',
        total_cost_per_part: 0.00035928,
        setup_cost_per_part: 0.0002,
        total_cycle_cost_per_part: 0.00015928,
      }),
    ]);
    expect(out.totalProcessCost).toBeCloseTo(0.00023952 + 0.00035928, 6);
  });

  it('still reports zero when the columns are genuinely null', () => {
    const out = summarise([
      row({
        setup_cost_per_part: null,
        total_cycle_cost_per_part: null,
        total_cost_per_part: null,
      }),
    ]);
    expect(out.processLines.find((l) => l.process === 'Laser Cutting')!.totalCost).toBe(
      0,
    );
  });
});

const PROVENANCE_COLS = [
  'line_hourly_rate',
  'line_labour_rate',
  'engine_version',
  'setup_time_source',
] as const;

describe('the writer sends the costed-operation provenance', () => {
  const code = executable(readFileSync(CONTROLLER, 'utf8'));

  it.each(PROVENANCE_COLS)('writes %s', (col) => {
    expect(code).toContain(col);
  });

  it('persists the rate the engine costed with, unrounded and unsummed', () => {
    expect(code).toMatch(/line_hourly_rate:\s*line\.hourlyRate/);
    expect(code).not.toMatch(/line_hourly_rate:\s*r2\(/);
    expect(code).not.toMatch(/line_hourly_rate:[^,\n]*\+/);
  });

  it('records the engine labour rate, never the re-looked-up benchmark', () => {
    expect(code).toMatch(/line_labour_rate:\s*line\.labourRate \?\? null/);
    expect(code).not.toMatch(/line_labour_rate:\s*lhr\.lhr/);
  });

  it('stores the crew the engine costed the cycle with, never a literal operator (an unattended printer has none)', () => {
    expect(code).toMatch(/heads:\s*line\.operators \?\? 1/);
    expect(code).not.toMatch(/heads:\s*1,/);
  });

  it('stamps the contract version so a reader can tell who wrote the row', () => {
    expect(code).toMatch(/engine_version:\s*COST_ENGINE_CONTRACT_VERSION/);
  });
});

describe('the current generation-swap RPC carries the provenance columns', () => {
  const sql = readFileSync(RPC_CURRENT, 'utf8');

  it.each(PROVENANCE_COLS)('declares %s in the recordset', (col) => {
    const recordset = sql.slice(sql.indexOf('jsonb_to_recordset'));
    expect(recordset).toContain(col);
  });

  it.each(PROVENANCE_COLS)('inserts %s', (col) => {
    const insert = sql.slice(
      sql.indexOf('INSERT INTO process_cost_records'),
      sql.indexOf('FROM jsonb_to_recordset'),
    );
    expect(insert).toContain(col);
  });

  it.each([
    'setup_cost_per_part',
    'total_cycle_cost_per_part',
    'total_cost_per_part',
    'cost_currency_basis',
    'cost_currency_local',
    'cost_fx_rate_from_local',
  ])('still carries %s from the earlier phases', (col) => {
    expect(sql.slice(sql.indexOf('jsonb_to_recordset'))).toContain(col);
  });

  it('keeps the atomic-replacement semantics intact', () => {
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('SECURITY INVOKER');
    expect(sql).toContain('refusing to replace with an empty generation');
    expect(sql).toMatch(/v_inserted <> jsonb_array_length\(p_rows\)/);
  });
});

describe('an applied line reports the rate the engine costed it at', () => {
  const rollBending = (over: Record<string, unknown>) =>
    ({
      machine_class: 'roll_bending_3',
      machine_name: 'Faccin HCU 300 X 1',
      mhr_id: 'x',
      operation: '3 Roll Bending',
      process_group: 'Sheet Metal',
      process_route: 'Bending/Floating /Forming',
      cycle_time: 0.6,
      setup_time: 30,
      machine_rate: 15.85,
      labor_rate: 46.67,
      direct_rate: 62.52,
      setup_cost_per_part: 0.11812,
      total_cycle_cost_per_part: 0.012498,
      total_cost_per_part: 0.184644,
      ...over,
    }) as never;

  const lineFor = (row: unknown) => {
    const out = applyPersistedRouteToSummary(
      {
        processLines: [
          {
            process: '3 Roll Bending',
            machineClass: 'roll_bending_3',
            machineName: 'x',
            cycleTimeMin: 99,
            setupCost: 9,
            runCost: 9,
            totalCost: 9,
            hourlyRate: 0,
          },
        ],
        cycleTimes: { laserMin: 0, pressBrakeMin: 0, totalMin: 0 },
        totalProcessCost: 0,
        materialCost: 0,
        totalCost: 0,
        warnings: [],
      } as never,
      [row] as never,
      getProcessLabelForClass(),
    ) as never as {
      processLines: Array<{
        hourlyRate: number;
        labourRate?: number;
        setupTimeSource?: string;
      }>;
    };
    return out.processLines[0];
  };

  it('reads the machine rate, not the machine+labour sum', () => {
    const line = lineFor(
      rollBending({
        line_hourly_rate: 15.85,
        line_labour_rate: 46.67,
        engine_version: 'emithran-cost-1',
        setup_time_source: 'machine',
      }),
    );
    expect(line.hourlyRate).toBeCloseTo(15.85, 6);
    expect(line.hourlyRate).not.toBeCloseTo(62.52, 2);
  });

  it('carries the engine labour rate and the real setup source through', () => {
    const line = lineFor(
      rollBending({
        line_hourly_rate: 15.85,
        line_labour_rate: 46.67,
        engine_version: 'emithran-cost-1',
        setup_time_source: 'machine',
      }),
    );
    expect(line.labourRate).toBeCloseTo(46.67, 6);
    expect(line.setupTimeSource).toBe('machine');
  });

  it('does not round the stored rate on the way back out', () => {
    const line = lineFor(
      rollBending({
        line_hourly_rate: 0.281677,
        line_labour_rate: 1.73,
        engine_version: 'emithran-cost-1',
      }),
    );
    expect(line.hourlyRate).toBeCloseTo(0.281677, 6);
  });

  it('leaves a legacy row reading exactly as it did before', () => {
    const line = lineFor(rollBending({}));
    expect(line.hourlyRate).toBeCloseTo(62.52, 2);
    expect(line.labourRate).toBeUndefined();
    expect(line.setupTimeSource).toBeUndefined();
  });

  it('treats a zero rate as a real rate, not as absence', () => {
    const line = lineFor(
      rollBending({
        line_hourly_rate: 0,
        line_labour_rate: 46.67,
        engine_version: 'emithran-cost-1',
      }),
    );
    expect(line.hourlyRate).toBe(0);
  });
});

describe("the line's other cost is persisted", () => {
  const code = executable(readFileSync(CONTROLLER, 'utf8'));
  const sql = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'migrations',
      '1005_process_cost_other_cost.sql',
    ),
    'utf8',
  );

  it("the writer stores the line's own-currency figure (a USD line's USD one), NULL when the line charges nothing beyond time or states only USD in another currency", () => {
    expect(code).toMatch(
      /other_cost_per_part:\s*line\.otherCostPerPart\s*\?\?\s*\(\s*currencyContext\.lineCurrency === 'USD'\s*\?\s*\(?line\.otherCostPerPartUsd \?\? null\)?\s*:\s*null\s*\)/,
    );
  });

  it('the replace function declares and inserts it, keeping the 972 columns', () => {
    const recordset = sql.slice(sql.indexOf('jsonb_to_recordset'));
    const insert = sql.slice(
      sql.indexOf('INSERT INTO process_cost_records'),
      sql.indexOf('FROM jsonb_to_recordset'),
    );
    for (const col of [
      'other_cost_per_part',
      'calculation_breakdown',
      'machine_cost_per_part',
      ...COST_COLS,
    ]) {
      expect(recordset).toContain(col);
      expect(insert).toContain(col);
    }
    expect(sql).toContain('pg_advisory_xact_lock');
  });
});

describe("the line's cycle phases are persisted", () => {
  const code = executable(readFileSync(CONTROLLER, 'utf8'));
  const sql = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'migrations',
      '1009_process_cost_cycle_phases.sql',
    ),
    'utf8',
  );

  it("the writer stores the phases of the line's own calculation trace (calculatorRunColumns, NULL when it has no calculator cycle)", () => {
    expect(code).toMatch(/\.\.\.calculatorRunColumns\(line\)/);
  });

  it('the replace function declares and inserts it, keeping the 1005 and 972 columns', () => {
    const recordset = sql.slice(sql.indexOf('jsonb_to_recordset'));
    const insert = sql.slice(
      sql.indexOf('INSERT INTO process_cost_records'),
      sql.indexOf('FROM jsonb_to_recordset'),
    );
    for (const col of [
      'cycle_phases',
      'other_cost_per_part',
      'calculation_breakdown',
      'machine_cost_per_part',
      ...COST_COLS,
    ]) {
      expect(recordset).toContain(col);
      expect(insert).toContain(col);
    }
    expect(sql).toContain('pg_advisory_xact_lock');
  });
});

describe("the line's calculator and run are persisted", () => {
  const code = executable(readFileSync(CONTROLLER, 'utf8'));
  const sql = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'migrations',
      '1097_process_cost_calculator_run.sql',
    ),
    'utf8',
  );

  it("the writer stores the engine line's calculation, and a No Cost Feature none", () => {
    expect(code).toMatch(/\.\.\.calculatorRunColumns\(line\)/);
    expect(code).toMatch(/other_cost_per_part: null,\s*\.\.\.NO_CALCULATION/);
  });

  it('the replace function declares and inserts calculator_id, calculator_version and calculator_run, keeping every 1009 column', () => {
    const recordset = sql.slice(sql.indexOf('jsonb_to_recordset'));
    const insert = sql.slice(
      sql.indexOf('INSERT INTO process_cost_records'),
      sql.indexOf('FROM jsonb_to_recordset'),
    );
    for (const col of [
      'calculator_id',
      'calculator_version',
      'calculator_run',
      'cycle_phases',
      'other_cost_per_part',
      'calculation_breakdown',
      'machine_cost_per_part',
      ...COST_COLS,
    ]) {
      expect(recordset).toContain(col);
      expect(insert).toContain(col);
    }
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toMatch(/calculator_run jsonb CHECK/);
  });
});
