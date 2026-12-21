import { readdirSync } from 'fs';
import { join } from 'path';
import { resolveSandReference } from '../../../../../modules/bom-items/costing/casting/sand/sand-reference';
import {
  sandMachineFromRow,
  type SandMachine,
} from '../../../../../modules/bom-items/costing/casting/sand/sand-machines';
import {
  COMPOSITES_CLASS,
  type CompositeMaterial,
  type CompositePart,
} from '../../../../../modules/bom-items/costing/composites/composites-route';

import type { CamTime } from '../../../../../modules/bom-items/costing/cam/cam-time';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  readCsv,
  specKey,
} = require('../../../../../../migrations/scripts/lib/memory-machine-seed.js');
const MEMORY = join(__dirname, '../../../../../../../memory');
const DIR = join(MEMORY, 'Composites');
const csvRows = (file: string): Record<string, any>[] => readCsv(file).rows;
const rows = (rel: string): Record<string, any>[] => csvRows(join(DIR, rel));

const stagedVariables = rows('composite_variables.csv').map((r) => ({
  key: String(r['Variable Name']),
  value: r['String Value'] == null ? null : String(r['String Value']),
  unit_type: r['Unit Type Name'] || null,
}));
const stagedLookups = readdirSync(join(DIR, 'Lookup'))
  .filter((f) => f.endsWith('.csv'))
  .map((f) => ({ key: f.replace(/\.csv$/, ''), raw: { rows: rows(`Lookup/${f}`) } }));
export const realCompositesReference = () =>
  resolveSandReference({ variables: stagedVariables, lookups: stagedLookups });

export const ENGINE_RATE_USD_PER_HR = 100;
const TOP_LEVEL = new Set([
  'name',
  'labor_rate_usd_per_hr',
  'direct_overhead_rate_usd_per_hr',
  'indirect_overhead_rate_usd_per_hr',
  'number_of_operators',
  'setup_time_hr',
  'machine_power_kw',
]);
function machines(file: string, machineClass: string): SandMachine[] {
  return rows(`Machine/${file}`).map((r, i) => {
    const row: Record<string, any> = Object.fromEntries(
      Object.entries(r).map(([h, v]) => [specKey(String(h).replace(/^﻿/, '')), v]),
    );
    const overhead =
      Number(row['direct_overhead_rate_usd_per_hr']) +
      Number(row['indirect_overhead_rate_usd_per_hr']);
    const specs = Object.fromEntries(
      Object.entries(row)
        .filter(([k]) => !TOP_LEVEL.has(k))
        .map(([k, v]) => [k, v === 'true' ? true : v === 'false' ? false : v]),
    );
    return sandMachineFromRow(
      {
        id: `${machineClass}-${i}`,
        machine_name: row['name'],
        machine_class: machineClass,
        location: 'USA',
        mhr_usd_per_hour: Number.isFinite(overhead) ? overhead : null,
        usd_labor_rate_per_hr: row['labor_rate_usd_per_hr'],
        operators: row['number_of_operators'] ?? null,
        setup_time_hr: row['setup_time_hr'],
        machine_power_kw: row['machine_power_kw'],
        manufacturer_country: String(row.machine_manufacturer_location ?? '') || null,
        specs,
      },
      () => ({ ratePerHr: ENGINE_RATE_USD_PER_HR, assumedDefaults: [] }),
    );
  });
}
export const allCompositesMachines = (): Record<string, SandMachine[]> => ({
  [COMPOSITES_CLASS.toolClean]: machines(
    'machines_tool_clean.csv',
    COMPOSITES_CLASS.toolClean,
  ),
  [COMPOSITES_CLASS.moldPrep]: machines(
    'machines_mold_preparation.csv',
    COMPOSITES_CLASS.moldPrep,
  ),
  [COMPOSITES_CLASS.cut]: machines('machines_ultrasonic_cut.csv', COMPOSITES_CLASS.cut),
  [COMPOSITES_CLASS.handLayup]: machines(
    'machines_hand_layup.csv',
    COMPOSITES_CLASS.handLayup,
  ),
  [COMPOSITES_CLASS.tapeLayup]: machines(
    'machines_automated_tape_layup.csv',
    COMPOSITES_CLASS.tapeLayup,
  ),
  [COMPOSITES_CLASS.fiberPlacement]: machines(
    'machines_automated_fiber_placement.csv',
    COMPOSITES_CLASS.fiberPlacement,
  ),
  [COMPOSITES_CLASS.autoclave]: machines(
    'machines_autoclave_cure.csv',
    COMPOSITES_CLASS.autoclave,
  ),
  [COMPOSITES_CLASS.bench]: machines(
    'machines_bench_operation.csv',
    COMPOSITES_CLASS.bench,
  ),
  [COMPOSITES_CLASS.router]: referenceRouters(),
});

function referenceRouters(): SandMachine[] {
  const routers: Record<string, unknown>[] = csvRows(
    join(MEMORY, 'machining/machine/machiningusa.csv'),
  );
  return routers
    .filter((r) => r.categoryName === '3 Axis Router')
    .map((r, i) =>
      sandMachineFromRow(
        {
          id: `${COMPOSITES_CLASS.router}-${i}`,
          machine_name: String(r.name),
          machine_class: COMPOSITES_CLASS.router,
          location: 'USA',
          mhr_usd_per_hour: Number(r['accounting.totalOverheadRateUsdPerHr']),
          usd_labor_rate_per_hr: Number(r['accounting.laborRateUsdPerHr']),
          operators: Number(r['accounting.numberOfOperators']),
          setup_time_hr: Number(r['time.setupTimeHr']),
          machine_power_kw: Number(r['powers.spindlePowerKw']),
          specs: {
            is_virtual_machine: r['other.isVirtualMachine'],
            spindle_speed_rpm: Number(r['limits.spindleSpeedRpm']) || null,
          },
        },
        () => ({ ratePerHr: ENGINE_RATE_USD_PER_HR, assumedDefaults: [] }),
      ),
    );
}

export function compositeMaterial(name: string): CompositeMaterial {
  const r = rows('materials.csv').find((m) => m['Name'] === name);
  if (!r) throw new Error(`no composites material ${name}`);
  const n = (h: string) => (r[h] == null || r[h] === '' ? null : Number(r[h]));
  const form = String(r['Material Form']);
  const yes = (v: unknown) => String(v).trim().toLowerCase() === 'true';
  return {
    id: `raw-materials:${name}`,
    name,
    materialType: String(r['Material Type']),
    form: form === 'Ply' || form === 'Core' ? form : null,
    can: { hlu: yes(r['Can HLU']), atl: yes(r['Can ATL']), afp: yes(r['Can AFP']) },
    columns: {
      cost_per_m2: n('Base Cost Per Unit (USD)'),
      cured_thickness: n('Cured Thickness (mm)'),
      areal_weight: n('Areal Weight (g / m^2)'),
      material_utilization: n('Material Utilization (%)'),
      material_width: n('Material Width (mm)'),
      cure_hold_temperature: n('Cure Hold Temperature (°C)'),
      cure_dwell_time: n('Cure Dwell Time (min)'),
      cure_temperature_ramp_up_rate: n('Cure Temperature Ramp Up Rate (°C / min)'),
      cure_temperature_ramp_down_rate: n('Cure Temperature Ramp Down Rate (°C / min)'),
      deformation_average_angle: n('Deformation Average Angle (deg)'),
      deformation_warning_angle: n('Deformation Warning Angle (deg)'),
      deformation_limit_angle: n('Deformation Limit Angle (deg)'),
    },
  };
}

export interface CamOpFixture {
  name: string;
  line: 'mill' | 'drill';
  timeSec: number;
  faceIds?: number[];
}

export const camOf = (
  ops: readonly CamOpFixture[],
  machineName = 'Router',
  outsideSec = 0,
): CamTime => {
  const sum = (line: string) =>
    ops.filter((o) => o.line === line).reduce((t, o) => t + o.timeSec, 0);
  return {
    source: 'generated',
    programs: ['model-setup-1-router.nc'],
    machineName,
    millMin: (sum('mill') + outsideSec) / 60,
    drillMin: sum('drill') / 60,
    tapMin: 0,
    operations: ops.map((o, place) => ({
      name: o.name,
      program: 'model-setup-1-router.nc',
      line: o.line,
      timeSec: o.timeSec,
      holes: o.line === 'drill' ? 1 : 0,
      operation: o.line === 'drill' ? 'Drilling' : null,
      faceIds: o.faceIds ?? [],
      place,
    })),
    unreachedPct: 0,
    notes: [],
    notGenerated: [],
    estimated: [],
    skipped: [],
    approaches: [],
  };
};

export const camFor = (
  part: Pick<CompositePart, 'holes' | 'cutouts'>,
  machineName = 'Router',
): CamTime =>
  camOf(
    [
      ...part.holes.map((h) => ({
        name: `DRILL ${h.featureId ?? 'hole'} - DRILL D${h.diameterMm}`,
        line: 'drill' as const,
        timeSec: 1.5,
        faceIds: [...h.faceIds],
      })),
      ...part.cutouts.map((c) => ({
        name: `ROUTE ${c.featureId ?? 'cutout'} - END MILL D6`,
        line: 'mill' as const,
        timeSec: 2,
        faceIds: [...c.faceIds],
      })),
      { name: 'ROUTE OUTLINE - END MILL D6', line: 'mill', timeSec: 3, faceIds: [1] },
    ],
    machineName,
    0.5,
  );
