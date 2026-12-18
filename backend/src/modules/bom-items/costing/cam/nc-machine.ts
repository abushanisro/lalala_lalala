// The machine an NC program is timed on, as the CAD engine's motion model takes it (cad-engine cam/motion.py MachineLimits), with where
// each value comes from. Pure: no database, no I/O.
//
// The machine record (HR Rates, mhr_records.specs) states a machine's rapid traverse (rapid_traverse_mm_per_min) and its tool index
// time (index_time_s, migration 1216), and the record itself its axis travels (max_z_mm). It states no acceleration, jerk, cornering
// tolerance or block rate: the machine reference data has none, and few makers publish them. Those are the defaults below until the
// machine's own are entered, and the time says so.
//
// Every value says which of four things it is (`basis`): the machine's own data, a maker's published figure, an engineering assumption,
// or a figure calculated from the others. An assumption is uncertain, and the time that rests on it says so.

import { maxSpindleRpm } from './cutting-group';

/** What a machine value rests on. */
export type MachineValueBasis = 'machine_data' | 'manufacturer' | 'assumption' | 'calculated';

/** One value of the machine, with where it came from. `assumed`: it is not the machine's own (an assumption, uncertain). */
export interface MachineValue { value: number | null; source: string; assumed: boolean; basis: MachineValueBasis }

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
    /** A mill's Z travel between the part and where it changes its tool, each way (cad-engine cam/motion.py); 0 or absent: not timed. */
    change_travel_mm?: number;
    /** A wire EDM's time to thread its wire through the part (cad-engine cam/motion.py thread_s); absent on a mill or a lathe. */
    thread_s?: number;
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

/**
 * Where the part's retract plane is taken to be in a mill's Z travel when its spindle goes up to change its tool: half way. The travel
 * is the machine's own (max_z_mm); the part's height on the table, its fixture and the tool's length are not modelled, so the share is
 * an assumption until a shop gives the machine's measured cut-to-cut time (ISO 10791-9).
 */
export const CHANGE_TRAVEL_SHARE = 0.5;

interface MachineRecordLike {
  machine_name?: string | null;
  machine_class?: string | null;
  location?: string | null;
  /** The Z axis travel, mm (mhr_records.max_z_mm). */
  max_z_mm?: number | string | null;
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
  // Only a mill's spindle goes up to a tool-change position: a lathe indexes its turret where it stands.
  const travelZ = ncKindOf(record.machine_class) === 'mill' ? positive(record.max_z_mm) : null;
  const changeTravel = travelZ != null ? Math.round(travelZ * CHANGE_TRAVEL_SHARE * 100) / 100 : 0;
  const fromRecord = (field: string, value: number, what = ''): MachineValue =>
    ({ value, source: `Machine record: ${name} (${field})${what}`, assumed: false, basis: 'machine_data' });
  const assumed = (d: { value: number | null; source: string }): MachineValue => ({ value: d.value, source: d.source, assumed: true, basis: 'assumption' });
  const sources: Record<string, MachineValue> = {
    rapid_mm_min: fromRecord('rapid_traverse_mm_per_min', rapid),
    max_feed_mm_min: {
      value: rapid, assumed: false, basis: 'machine_data',
      source: `Machine record: ${name} (rapid_traverse_mm_per_min): no cutting feed limit is stated, so no feed above the rapid rate`,
    },
    accel_mm_s2: assumed(NC_MACHINE_DEFAULTS.accel_mm_s2),
    jerk_mm_s3: assumed(NC_MACHINE_DEFAULTS.jerk_mm_s3),
    junction_deviation_mm: assumed(NC_MACHINE_DEFAULTS.junction_deviation_mm),
    tool_change_s: index != null ? fromRecord('index_time_s', index, ': its tool index time, tool to tool') : assumed(NC_MACHINE_DEFAULTS.tool_change_s),
    // The record's one index time is its tool index (a lathe and a 3 axis mill state it too). It stands in for a turn of the table.
    index_s: index != null
      ? assumed({ value: index, source: `Assumption: a turn of the table takes the machine's tool index time (${name}, index_time_s); the record states no table index time.` })
      : assumed(NC_MACHINE_DEFAULTS.index_s),
    change_travel_mm: travelZ != null
      ? assumed({
        value: changeTravel,
        source: `Assumption: the spindle travels half of the machine's Z travel (${travelZ} mm, ${name}, max_z_mm) each way to change its tool; where the part sits in that travel is not modelled.`,
      })
      : assumed({ value: 0, source: 'Not timed: this machine record states no Z travel, so the way to its tool-change position is not known.' }),
    spindle_start_s: assumed({ value: 0, source: 'Not timed: no machine record states how long its spindle takes to reach speed.' }),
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
    sources,
  };
}

export type NcKind = 'mill' | 'lathe';
/**
 * The kinds of program kept with a part: a mill's and a lathe's (the part's route machine runs them, ncKindsOf), and a wire EDM's,
 * written for the slots its route cuts by wire and read by its own path (wire-program.ts). A wire EDM is not one of the machines a
 * part's milling or turning programs are planned for, so it is no NcKind.
 */
export type ProgramKind = NcKind | 'wire';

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

/** How fast a wire EDM moves between cuts where its record does not say: it only times the few millimetres from one slot to the next. */
export const NC_WIRE_RAPID_DEFAULT = {
  value: 1000,
  source: 'Assumption: a wire EDM positions at 1000 mm/min; this machine record states no rapid traverse. It times only the moves between slots.',
} as const;

/**
 * A wire EDM's dynamics for timing its program: the feeds are the program's own (a few mm/min, from the technology table), so what
 * the machine adds is its wire threading time (specs.wire_edm_tech.threading_s) and its positioning rate. Null for a machine that is
 * no wire EDM or states no technology table: no wire program is written for it.
 */
export function ncWireMachineOf(record: MachineRecordLike): NcMachine | null {
  if ((record.machine_class ?? '').trim().toLowerCase() !== 'wire_edm') return null;
  const specs = record.specs ?? {};
  const tech = (specs as { wire_edm_tech?: { threading_s?: unknown } | null }).wire_edm_tech;
  const threading = positive(tech?.threading_s);
  if (threading == null) return null;
  const name = record.machine_name ?? 'the wire EDM';
  const stated = positive(specs.rapid_traverse_mm_per_min);
  const rapid = stated ?? NC_WIRE_RAPID_DEFAULT.value;
  const assumed = (d: { value: number | null; source: string }): MachineValue => ({ value: d.value, source: d.source, assumed: true, basis: 'assumption' });
  return {
    name,
    machineClass: record.machine_class ?? '',
    location: record.location ?? null,
    limits: {
      rapid_mm_min: rapid, max_feed_mm_min: rapid,
      accel_mm_s2: NC_MACHINE_DEFAULTS.accel_mm_s2.value, jerk_mm_s3: NC_MACHINE_DEFAULTS.jerk_mm_s3.value,
      junction_deviation_mm: NC_MACHINE_DEFAULTS.junction_deviation_mm.value,
      tool_change_s: 0, block_rate_per_s: NC_MACHINE_DEFAULTS.block_rate_per_s.value, spindle_start_s: 0, index_s: 0, change_travel_mm: 0,
      thread_s: threading,
    },
    spindleLimitRpm: null,
    sources: {
      rapid_mm_min: stated != null
        ? { value: stated, source: `Machine record: ${name} (rapid_traverse_mm_per_min)`, assumed: false, basis: 'machine_data' }
        : assumed(NC_WIRE_RAPID_DEFAULT),
      thread_s: { value: threading, source: `Machine record: ${name} (wire_edm_tech.threading_s): its wire threading time`, assumed: false, basis: 'machine_data' },
      accel_mm_s2: assumed(NC_MACHINE_DEFAULTS.accel_mm_s2),
    },
  };
}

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
export const NC_TIMING_VERSION = 'nc-time-7';
export const CAM_SETUP_ORDER = 'cam-setup-3';

/**
 * What a program's kept time on a machine depends on: the machine's dynamics and top spindle speed, the engine's timing model
 * (cam/nc_time.py), and what of the engine's answer is kept (`keeps`: each operation's seconds at feed since 2026-12-12, which the
 * tools' wear is costed by, and since 2026-12-18 the rest of its split: rapids, way to the tool change, change, turn; a time kept without them is asked again). `setups`: for a part's planned sides run in the machine's setups
 * (cam-setups.ts), the sides each setup holds: a side's time is its operations' in its setup's program, so it follows from which sides
 * share the setup, and from the rule that orders them.
 */
export function ncMachineFingerprint(machine: Pick<NcMachine, 'limits' | 'spindleLimitRpm'>, setups: readonly (readonly number[])[] | null = null): string {
  return JSON.stringify({
    timing: NC_TIMING_VERSION, keeps: 'cutting_s+split', ...machine.limits, spindleLimitRpm: machine.spindleLimitRpm,
    ...(setups ? { order: CAM_SETUP_ORDER, setups } : {}),
  });
}
