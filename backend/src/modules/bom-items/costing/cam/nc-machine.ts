import { liveToolSpindleRpm, maxSpindleRpm } from './cutting-group';

export type MachineValueBasis =
  'machine_data' | 'manufacturer' | 'assumption' | 'calculated';

export interface MachineValue {
  value: number | null;
  source: string;
  assumed: boolean;
  basis: MachineValueBasis;
}

export interface NcMachine {
  name: string;
  machineClass: string;
  location: string | null;
  limits: {
    rapid_mm_min: number;
    max_feed_mm_min: number;
    accel_mm_s2: number;
    jerk_mm_s3: number | null;
    junction_deviation_mm: number;
    tool_change_s: number;
    block_rate_per_s: number | null;
    spindle_start_s: number;
    index_s?: number;
    change_travel_mm?: number;
    thread_s?: number;
  };
  spindleLimitRpm: number | null;
  liveToolLimitRpm: number | null;
  sources: Record<string, MachineValue>;
}

export const NC_MACHINE_DEFAULTS = {
  accel_mm_s2: {
    value: 2000,
    source:
      "Assumption: about 0.2 g, a quarter of the one maker's figure found (DMG MORI NVD1500 DCG: 0.8 g on X and Y); no machine record states its acceleration. Enter the machine's own.",
  },
  jerk_mm_s3: {
    value: null,
    source:
      'Assumption: no jerk limit (each acceleration trapezoidal); no machine record states one.',
  },
  junction_deviation_mm: {
    value: 0.01,
    source:
      'Assumption: 0.01 mm, the published default of the junction-deviation cornering model (grbl) the engine uses.',
  },
  block_rate_per_s: {
    value: null,
    source: 'Assumption: no limit on blocks a second; no machine record states one.',
  },
  tool_change_s: {
    value: 5,
    source:
      'Assumption: 5 s a tool change; this machine record states no tool index time.',
  },
  index_s: {
    value: 5,
    source:
      'Assumption: 5 s a turn of the table to another side; this machine record states no index time.',
  },
} as const;

export const CHANGE_TRAVEL_SHARE = 0.5;

interface MachineRecordLike {
  machine_name?: string | null;
  machine_class?: string | null;
  location?: string | null;
  max_z_mm?: number | string | null;
  specs?: Record<string, unknown> | null;
}

const positive = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function ncMachineOf(record: MachineRecordLike): NcMachine | null {
  const specs = record.specs ?? {};
  const name = record.machine_name ?? 'the machine';
  const rapid = positive(specs.rapid_traverse_mm_per_min);
  if (rapid == null) return null;
  const index = positive(specs.index_time_s);
  const travelZ =
    ncKindOf(record.machine_class) === 'mill' ? positive(record.max_z_mm) : null;
  const changeTravel =
    travelZ != null ? Math.round(travelZ * CHANGE_TRAVEL_SHARE * 100) / 100 : 0;
  const fromRecord = (field: string, value: number, what = ''): MachineValue => ({
    value,
    source: `Machine record: ${name} (${field})${what}`,
    assumed: false,
    basis: 'machine_data',
  });
  const assumed = (d: { value: number | null; source: string }): MachineValue => ({
    value: d.value,
    source: d.source,
    assumed: true,
    basis: 'assumption',
  });
  const sources: Record<string, MachineValue> = {
    rapid_mm_min: fromRecord('rapid_traverse_mm_per_min', rapid),
    max_feed_mm_min: {
      value: rapid,
      assumed: false,
      basis: 'machine_data',
      source: `Machine record: ${name} (rapid_traverse_mm_per_min): no cutting feed limit is stated, so no feed above the rapid rate`,
    },
    accel_mm_s2: assumed(NC_MACHINE_DEFAULTS.accel_mm_s2),
    jerk_mm_s3: assumed(NC_MACHINE_DEFAULTS.jerk_mm_s3),
    junction_deviation_mm: assumed(NC_MACHINE_DEFAULTS.junction_deviation_mm),
    tool_change_s:
      index != null
        ? fromRecord('index_time_s', index, ': its tool index time, tool to tool')
        : assumed(NC_MACHINE_DEFAULTS.tool_change_s),
    index_s:
      index != null
        ? assumed({
            value: index,
            source: `Assumption: a turn of the table takes the machine's tool index time (${name}, index_time_s); the record states no table index time.`,
          })
        : assumed(NC_MACHINE_DEFAULTS.index_s),
    change_travel_mm:
      travelZ != null
        ? assumed({
            value: changeTravel,
            source: `Assumption: the spindle travels half of the machine's Z travel (${travelZ} mm, ${name}, max_z_mm) each way to change its tool; where the part sits in that travel is not modelled.`,
          })
        : assumed({
            value: 0,
            source:
              'Not timed: this machine record states no Z travel, so the way to its tool-change position is not known.',
          }),
    spindle_start_s: assumed({
      value: 0,
      source:
        'Not timed: no machine record states how long its spindle takes to reach speed.',
    }),
    block_rate_per_s: assumed(NC_MACHINE_DEFAULTS.block_rate_per_s),
  };
  return {
    name,
    machineClass: record.machine_class ?? '',
    location: record.location ?? null,
    limits: {
      rapid_mm_min: rapid,
      max_feed_mm_min: rapid,
      accel_mm_s2: NC_MACHINE_DEFAULTS.accel_mm_s2.value,
      jerk_mm_s3: NC_MACHINE_DEFAULTS.jerk_mm_s3.value,
      junction_deviation_mm: NC_MACHINE_DEFAULTS.junction_deviation_mm.value,
      tool_change_s: index ?? NC_MACHINE_DEFAULTS.tool_change_s.value,
      block_rate_per_s: NC_MACHINE_DEFAULTS.block_rate_per_s.value,
      spindle_start_s: 0,
      index_s: index ?? NC_MACHINE_DEFAULTS.index_s.value,
      change_travel_mm: changeTravel,
    },
    spindleLimitRpm: maxSpindleRpm(specs),
    liveToolLimitRpm: ncKindsOf(record.machine_class).includes('lathe')
      ? liveToolSpindleRpm(specs)
      : null,
    sources,
  };
}

export type NcKind = 'mill' | 'lathe';
export type ProgramKind = NcKind | 'wire';

const NC_LATHE_CLASSES: ReadonlySet<string> = new Set([
  '2_axis_lathe',
  '3_axis_lathe',
  '2_axis_bar_feed_lathe_with_sub_spindle',
  '3_axis_bar_feed_lathe_with_sub_spindle',
  'simultaneous_turning',
  'stock_prep_lathe',
]);
const NC_MILL_CLASSES: ReadonlySet<string> = new Set([
  '3_axis_mill',
  '4_axis_mill',
  '5_axis_mill',
  '3_axis_router',
  '5_axis_router',
  'stock_prep_mill',
]);
const NC_MILL_TURN_CLASSES: ReadonlySet<string> = new Set(['machining_millturn']);

export const NC_WIRE_RAPID_DEFAULT = {
  value: 1000,
  source:
    'Assumption: a wire EDM positions at 1000 mm/min; this machine record states no rapid traverse. It times only the moves between slots.',
} as const;

export function ncWireMachineOf(record: MachineRecordLike): NcMachine | null {
  if ((record.machine_class ?? '').trim().toLowerCase() !== 'wire_edm') return null;
  const specs = record.specs ?? {};
  const tech = (specs as { wire_edm_tech?: { threading_s?: unknown } | null })
    .wire_edm_tech;
  const threading = positive(tech?.threading_s);
  if (threading == null) return null;
  const name = record.machine_name ?? 'the wire EDM';
  const stated = positive(specs.rapid_traverse_mm_per_min);
  const rapid = stated ?? NC_WIRE_RAPID_DEFAULT.value;
  const assumed = (d: { value: number | null; source: string }): MachineValue => ({
    value: d.value,
    source: d.source,
    assumed: true,
    basis: 'assumption',
  });
  return {
    name,
    machineClass: record.machine_class ?? '',
    location: record.location ?? null,
    limits: {
      rapid_mm_min: rapid,
      max_feed_mm_min: rapid,
      accel_mm_s2: NC_MACHINE_DEFAULTS.accel_mm_s2.value,
      jerk_mm_s3: NC_MACHINE_DEFAULTS.jerk_mm_s3.value,
      junction_deviation_mm: NC_MACHINE_DEFAULTS.junction_deviation_mm.value,
      tool_change_s: 0,
      block_rate_per_s: NC_MACHINE_DEFAULTS.block_rate_per_s.value,
      spindle_start_s: 0,
      index_s: 0,
      change_travel_mm: 0,
      thread_s: threading,
    },
    spindleLimitRpm: null,
    liveToolLimitRpm: null,
    sources: {
      rapid_mm_min:
        stated != null
          ? {
              value: stated,
              source: `Machine record: ${name} (rapid_traverse_mm_per_min)`,
              assumed: false,
              basis: 'machine_data',
            }
          : assumed(NC_WIRE_RAPID_DEFAULT),
      thread_s: {
        value: threading,
        source: `Machine record: ${name} (wire_edm_tech.threading_s): its wire threading time`,
        assumed: false,
        basis: 'machine_data',
      },
      accel_mm_s2: assumed(NC_MACHINE_DEFAULTS.accel_mm_s2),
    },
  };
}

export function ncKindsOf(machineClass: string | null | undefined): NcKind[] {
  const c = (machineClass ?? '').trim().toLowerCase();
  if (NC_MILL_TURN_CLASSES.has(c)) return ['lathe', 'mill'];
  if (NC_LATHE_CLASSES.has(c)) return ['lathe'];
  if (NC_MILL_CLASSES.has(c)) return ['mill'];
  return [];
}

export function ncKindOf(
  machineClass: string | null | undefined,
  wanted?: NcKind,
): NcKind | null {
  const kinds = ncKindsOf(machineClass);
  if (wanted) return kinds.includes(wanted) ? wanted : null;
  return kinds[0] ?? null;
}

export const NC_PROGRAM_EXTENSIONS = [
  '.nc',
  '.tap',
  '.txt',
  '.mpf',
  '.min',
  '.eia',
  '.ngc',
  '.gcode',
  '.cnc',
  '.ptp',
  '.iso',
  '.h',
  '.spf',
];

export const NC_TIMING_VERSION = 'nc-time-9';
export const CAM_SETUP_ORDER = 'cam-setup-3';

export function ncMachineFingerprint(
  machine: Pick<NcMachine, 'limits' | 'spindleLimitRpm' | 'liveToolLimitRpm'>,
  setups: readonly (readonly number[])[] | null = null,
): string {
  return JSON.stringify({
    timing: NC_TIMING_VERSION,
    keeps: 'cutting_s+split',
    ...machine.limits,
    spindleLimitRpm: machine.spindleLimitRpm,
    liveToolLimitRpm: machine.liveToolLimitRpm,
    ...(setups ? { order: CAM_SETUP_ORDER, setups } : {}),
  });
}
