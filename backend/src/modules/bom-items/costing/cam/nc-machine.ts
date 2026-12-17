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
    /** The table's turn to another side of the part inside a setup (cad-engine cam/setup_program.py); absent on a machine kept before it was read. */
    index_s?: number;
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
 *  - table turn 5 s when it states none: the record's index time is the one figure it has for an index (user decision 2026-12-17).
 */
export const NC_MACHINE_DEFAULTS = {
  accel_mm_s2: { value: 2000, source: 'Assumption: about 0.2 g, a quarter of the one maker\'s figure found (DMG MORI NVD1500 DCG: 0.8 g on X and Y); no machine record states its acceleration. Enter the machine\'s own.' },
  jerk_mm_s3: { value: null, source: 'Assumption: no jerk limit (each acceleration trapezoidal); no machine record states one.' },
  junction_deviation_mm: { value: 0.01, source: 'Assumption: 0.01 mm, the published default of the junction-deviation cornering model (grbl) the engine uses.' },
  block_rate_per_s: { value: null, source: 'Assumption: no limit on blocks a second; no machine record states one.' },
  tool_change_s: { value: 5, source: 'Assumption: 5 s a tool change; this machine record states no tool index time.' },
  index_s: { value: 5, source: 'Assumption: 5 s a turn of the table to another side; this machine record states no index time.' },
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
    index_s: index != null ? fromRecord('index_time_s', index) : assumed(NC_MACHINE_DEFAULTS.index_s),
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
    },
    spindleLimitRpm: maxSpindleRpm(specs),
    sources,
  };
}

export type NcKind = 'mill' | 'lathe';

// The machine classes that run an NC program, and which kind (a lathe reads X as a diameter and G98 / G99 as feed modes). The CNC milling
// and turning machines' files (memory/machining/machine) give each a rapid traverse rate, what a program is timed with. A saw, a grinder,
// a wire EDM, a drill press or a deburring bench runs none of these programs: a program is never timed on one (a drawing part's 2D CAM
// was timed on its band saw, the route's longest line).
const NC_LATHE_CLASSES: ReadonlySet<string> = new Set([
  '2_axis_lathe', '3_axis_lathe', '2_axis_bar_feed_lathe_with_sub_spindle', '3_axis_bar_feed_lathe_with_sub_spindle', 'simultaneous_turning',
  'stock_prep_lathe',
]);
const NC_MILL_CLASSES: ReadonlySet<string> = new Set(['3_axis_mill', '4_axis_mill', '5_axis_mill', '3_axis_router', '5_axis_router', 'stock_prep_mill']);
/** A mill-turn runs both; a program written for it without saying is a turning program, as before. */
const NC_MILL_TURN_CLASSES: ReadonlySet<string> = new Set(['machining_millturn']);

/** The kinds of NC program a machine class runs, its own kind first; none for a machine that runs no NC program. */
export function ncKindsOf(machineClass: string | null | undefined): NcKind[] {
  const c = (machineClass ?? '').trim().toLowerCase();
  if (NC_MILL_TURN_CLASSES.has(c)) return ['lathe', 'mill'];
  if (NC_LATHE_CLASSES.has(c)) return ['lathe'];
  if (NC_MILL_CLASSES.has(c)) return ['mill'];
  return [];
}

/** The kind a program runs as on a machine class: `wanted` when the machine runs it, else its own kind; null when it runs no NC program. */
export function ncKindOf(machineClass: string | null | undefined, wanted?: NcKind): NcKind | null {
  const kinds = ncKindsOf(machineClass);
  if (wanted) return kinds.includes(wanted) ? wanted : null;
  return kinds[0] ?? null;
}

/** The NC program file names taken: the extensions CAM posts write. */
export const NC_PROGRAM_EXTENSIONS = ['.nc', '.tap', '.txt', '.mpf', '.min', '.eia', '.ngc', '.gcode', '.cnc', '.ptp', '.iso', '.h', '.spf'];

/**
 * The engine's timing model (cad-engine cam/nc_time.py VERSION) and its rule for the order a setup's operations run in, with the
 * program written for it (cam/setup_program.py VERSION). Kept times carry both: a step in the engine with none here would leave every
 * kept time as it is, so a test keeps each equal to the engine's planner lock.
 */
export const NC_TIMING_VERSION = 'nc-time-5';
export const CAM_SETUP_ORDER = 'cam-setup-2';

/**
 * What a program's kept time on a machine depends on: the machine's dynamics and top spindle speed, the engine's timing model
 * (cam/nc_time.py), and what of the engine's answer is kept (`keeps`: each operation's seconds at feed since 2026-12-12, which the
 * tools' wear is costed by; a time kept without them is asked again). `setups`: for a part's planned sides run in the machine's setups
 * (cam-setups.ts), the sides each setup holds: a side's time is its operations' in its setup's program, so it follows from which sides
 * share the setup, and from the rule that orders them.
 */
export function ncMachineFingerprint(machine: Pick<NcMachine, 'limits' | 'spindleLimitRpm'>, setups: readonly (readonly number[])[] | null = null): string {
  return JSON.stringify({
    timing: NC_TIMING_VERSION, keeps: 'cutting_s', ...machine.limits, spindleLimitRpm: machine.spindleLimitRpm,
    ...(setups ? { order: CAM_SETUP_ORDER, setups } : {}),
  });
}
