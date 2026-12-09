// The machine an NC program is timed on, as the CAD engine's motion model takes it (cad-engine cam/motion.py MachineLimits), with where
// each value comes from. Pure: no database, no I/O.
//
// The machine record (HR Rates, mhr_records.specs) states a machine's rapid traverse (rapid_traverse_mm_per_min) and its tool index
// time (index_time_s, migration 1216). It states no acceleration, jerk, cornering tolerance or block rate: the machine reference data
// has none, and few makers publish them. Those are the defaults below until the machine's own are entered, and the time says so.

import { maxSpindleRpm } from './cutting-group';

/** One value of the machine, with where it came from. */
export interface MachineValue { value: number | null; source: string; assumed: boolean }

/** The machine's dynamics as the engine takes them (cad-engine main.py NcMachine), and each value's source. */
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
  };
  /** The machine's top spindle speed (specs.spindle_speed_rpm): a program written for a faster spindle is timed at it. Null when unstated. */
  spindleLimitRpm: number | null;
  sources: Record<string, MachineValue>;
}

/**
 * The defaults for what no machine record states. Each says what it is; none is a measured figure of the machine.
 *  - acceleration 2000 mm/s^2 (about 0.2 g): a quarter of the one maker's figure found for a machining centre (DMG MORI NVD1500 DCG,
 *    0.8 g on X and Y, a high-speed die and mould machine): the general and older machines on file accelerate less. Conservative: it
 *    makes the time longer, not shorter.
 *  - no jerk limit: each acceleration is trapezoidal.
 *  - junction deviation 0.01 mm: the published default of the junction-deviation cornering model (grbl), which the engine uses.
 *  - no block-rate limit.
 *  - tool change 5 s when the machine record states no index time.
 */
export const NC_MACHINE_DEFAULTS = {
  accel_mm_s2: { value: 2000, source: 'Assumption: about 0.2 g, a quarter of the one maker\'s figure found (DMG MORI NVD1500 DCG: 0.8 g on X and Y); no machine record states its acceleration. Enter the machine\'s own.' },
  jerk_mm_s3: { value: null, source: 'Assumption: no jerk limit (each acceleration trapezoidal); no machine record states one.' },
  junction_deviation_mm: { value: 0.01, source: 'Assumption: 0.01 mm, the published default of the junction-deviation cornering model (grbl) the engine uses.' },
  block_rate_per_s: { value: null, source: 'Assumption: no limit on blocks a second; no machine record states one.' },
  tool_change_s: { value: 5, source: 'Assumption: 5 s a tool change; this machine record states no tool index time.' },
} as const;

interface MachineRecordLike {
  machine_name?: string | null;
  machine_class?: string | null;
  location?: string | null;
  specs?: Record<string, unknown> | null;
}

const positive = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * The machine's dynamics from its record. Null when the record states no rapid traverse: without it no move between cuts can be timed,
 * and that is said rather than guessed.
 */
export function ncMachineOf(record: MachineRecordLike): NcMachine | null {
  const specs = record.specs ?? {};
  const name = record.machine_name ?? 'the machine';
  const rapid = positive(specs.rapid_traverse_mm_per_min);
  if (rapid == null) return null;
  const index = positive(specs.index_time_s);
  const fromRecord = (field: string, value: number): MachineValue => ({ value, source: `Machine record: ${name} (${field})`, assumed: false });
  const assumed = (d: { value: number | null; source: string }): MachineValue => ({ value: d.value, source: d.source, assumed: true });
  const sources: Record<string, MachineValue> = {
    rapid_mm_min: fromRecord('rapid_traverse_mm_per_min', rapid),
    max_feed_mm_min: { value: rapid, source: `Machine record: ${name} (rapid_traverse_mm_per_min): no cutting feed limit is stated, so no feed above the rapid rate`, assumed: false },
    accel_mm_s2: assumed(NC_MACHINE_DEFAULTS.accel_mm_s2),
    jerk_mm_s3: assumed(NC_MACHINE_DEFAULTS.jerk_mm_s3),
    junction_deviation_mm: assumed(NC_MACHINE_DEFAULTS.junction_deviation_mm),
    tool_change_s: index != null ? fromRecord('index_time_s', index) : assumed(NC_MACHINE_DEFAULTS.tool_change_s),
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
    },
    spindleLimitRpm: maxSpindleRpm(specs),
    sources,
  };
}

/** Whether a machine class turns (a lathe reads an NC program's X as a diameter, G98 / G99 as feed modes). */
export function ncKindOf(machineClass: string): 'mill' | 'lathe' {
  return /lathe|turning|millturn/i.test(machineClass) && !/mill$/i.test(machineClass) ? 'lathe' : 'mill';
}

/** The NC program file names taken: the extensions CAM posts write. */
export const NC_PROGRAM_EXTENSIONS = ['.nc', '.tap', '.txt', '.mpf', '.min', '.eia', '.ngc', '.gcode', '.cnc', '.ptp', '.iso', '.h', '.spf'];

/** What a program's time on a machine depends on: its dynamics and top spindle speed, and the engine's timing model (cam/nc_time.py). */
export function ncMachineFingerprint(machine: Pick<NcMachine, 'limits' | 'spindleLimitRpm'>): string {
  return JSON.stringify({ timing: 'nc-time-2', ...machine.limits, spindleLimitRpm: machine.spindleLimitRpm });
}
