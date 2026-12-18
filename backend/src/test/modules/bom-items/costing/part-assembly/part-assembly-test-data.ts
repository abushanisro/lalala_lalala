import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import {
  sandMachineFromRow,
  type SandMachine,
} from '../../../../../modules/bom-items/costing/casting/sand/sand-machines';
import { resolveSandReference } from '../../../../../modules/bom-items/costing/casting/sand/sand-reference';

export type CsvCell = string | number | boolean | null | undefined;
interface Csv {
  columns: string[];
  rows: Record<string, CsvCell>[];
}
export const { readCsv } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../../../../../../migrations/scripts/lib/memory-machine-seed.js') as {
    readCsv: (path: string) => Csv;
  };

const DIR = join(__dirname, '../../../../../../../memory/Part Assembly');
const MIGRATION_1098 = join(
  __dirname,
  '../../../../../../migrations/1098_part_assembly_machines.sql',
);
const text = (v: CsvCell): string | null => (v == null || v === '' ? null : String(v));

const stagedVariables = readCsv(join(DIR, 'variables_welding_group.csv')).rows.map(
  (r) => ({
    key: String(r['Variable Name']),
    value: text(r['String Value']),
    unit_type: text(r['Unit Type Name']),
  }),
);
const stagedLookups = readdirSync(join(DIR, 'Lookup'))
  .filter((f) => f.endsWith('.csv'))
  .map((f) => ({
    key: f.replace(/\.csv$/, ''),
    raw: { rows: readCsv(join(DIR, 'Lookup', f)).rows },
  }));
export function must<T>(value: T | null | undefined, what: string): T {
  if (value == null) throw new Error(`missing: ${what}`);
  return value;
}

export const realPartAssemblyReference = () =>
  resolveSandReference({ variables: stagedVariables, lookups: stagedLookups });

const written = new Map<
  string,
  { specs: Record<string, unknown>; operators: number | null }
>(
  [
    ...readFileSync(MIGRATION_1098, 'utf8').matchAll(
      /^ {2}\(\$str\$([^$]+)\$str\$, \$str\$([^$]+)\$str\$, \$jsonb\$(\{.*?\})\$jsonb\$::jsonb, (NULL|[\d.]+)::numeric\)/gm,
    ),
  ].map((m) => [
    `${m[1]}|${m[2]}`,
    {
      specs: JSON.parse(m[3]) as Record<string, unknown>,
      operators: m[4] === 'NULL' ? null : Number(m[4]),
    },
  ]),
);

function machine(
  machineClass: string,
  i: number,
  row: {
    name: string;
    labour: number;
    direct: number;
    indirect: number;
    operators: number;
    setupHr: number;
    specs: Record<string, unknown>;
  },
): SandMachine {
  const w = written.get(`${machineClass}|${row.name}`);
  return sandMachineFromRow(
    {
      id: `${machineClass}-${i}`,
      machine_name: row.name,
      machine_class: machineClass,
      location: 'USA',
      mhr_usd_per_hour: row.direct + row.indirect,
      usd_labor_rate_per_hr: row.labour,
      operators: w?.operators ?? row.operators,
      setup_time_hr: row.setupHr,
      machine_power_kw: null,
      specs: { ...row.specs, ...(w?.specs ?? {}) },
    },
    () => ({ ratePerHr: 0, assumedDefaults: [] }),
  );
}

function snake(file: string, machineClass: string): SandMachine[] {
  return readCsv(join(DIR, 'Machine', file)).rows.map((r, i) =>
    machine(machineClass, i, {
      name: String(r.name),
      labour: Number(r.labor_rate_usd_hr),
      direct: Number(r.direct_overhead_rate_usd_hr),
      indirect: Number(r.indirect_overhead_rate_usd_hr),
      operators: Number(r.number_of_operators),
      setupHr: Number(r.setup_time_hr),
      specs: {},
    }),
  );
}
function titled(file: string, machineClass: string): SandMachine[] {
  const r = readCsv(join(DIR, 'Machine', file)).rows[0];
  const speed = r['Grinding Speed (mm / s)'];
  return [
    machine(machineClass, 0, {
      name: String(r.Name),
      labour: Number(r['Labor Rate (USD / hr)']),
      direct: Number(r['Direct Overhead Rate (USD / hr)']),
      indirect: Number(r['Indirect Overhead Rate (USD / hr)']),
      operators: Number(r['Number of Operators']),
      setupHr: Number(r['Setup Time (hr)']),
      specs: typeof speed === 'number' ? { grinding_speed_mm_per_s: speed } : {},
    }),
  ];
}
function laser(): SandMachine[] {
  const p = Object.fromEntries(
    readCsv(join(DIR, 'Machine/laser_seam_weld_machine.csv')).rows.map((r) => [
      String(r.parameter),
      Number(r.value),
    ]),
  );
  return [
    machine('laser_seam_welding', 0, {
      name: 'Default',
      labour: p['Labor Rate'],
      direct: p['Direct Overhead Rate'],
      indirect: p['Indirect Overhead Rate'],
      operators: p['Number of Operators'],
      setupHr: p['Setup Time'],
      specs: {
        power_w: p.Power,
        load_time_s: p['Load Time'],
        unload_time_s: p['Unload Time'],
      },
    }),
  ];
}

export const allPartAssemblyMachines = (): Record<string, SandMachine[]> => ({
  part_assembly_manual_mig_welding: snake(
    'manual_mig_weld_machines.csv',
    'part_assembly_manual_mig_welding',
  ),
  part_assembly_robotic_mig_welding: snake(
    'robotic_mig_weld_machines.csv',
    'part_assembly_robotic_mig_welding',
  ),
  part_assembly_manual_spot_welding: snake(
    'manual_spot_weld_machines.csv',
    'part_assembly_manual_spot_welding',
  ),
  part_assembly_robotic_spot_welding: snake(
    'robotic_spot_weld_machines.csv',
    'part_assembly_robotic_spot_welding',
  ),
  laser_seam_welding: laser(),
  bevel_cutting: titled('machine_default_bevel_cutting.csv', 'bevel_cutting'),
  grinding: titled('machine_default_grinding.csv', 'grinding'),
  finish_grinding: titled('machine_default_finish_grinding.csv', 'finish_grinding'),
  wire_brushing: snake('wire_brushing_machine.csv', 'wire_brushing'),
});
