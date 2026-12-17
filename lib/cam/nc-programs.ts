// A part's NC programs and their toolpaths, as the part page shows them. Pure.
//
// The shapes mirror the backend (services/nc-program.service.ts) and the CAD engine (cam/nc_time.py, cam/toolpath.py) AFTER the API's
// response transform, which turns every snake_case key into camelCase (common/interceptors/transform.interceptor.ts): the engine's
// `total_s` arrives as `totalS`, `t_start` as `tStart`. Times in seconds, lengths in mm.

export interface NcOperation {
  index: number;
  tool: string | null;
  label: string;
  firstLine: number;
  lastLine: number;
  totalS: number;
  cuttingS: number;
  rapidS: number;
  toolChangeS: number;
  dwellS: number;
  cuttingMm: number;
  /** The holes its drilling cycles make (one a cycle point); absent from a program timed before the engine counted them. */
  holes?: number;
  /** The setup it is cut in: set on the operations of all the part's setups listed together (allSetups), absent on one program's. */
  setup?: string;
  /** In a setup's program: the seconds the table takes to turn to this operation's side, and the side of the part it is cut on. */
  indexS?: number;
  side?: string;
  /** A mill's way up to its tool-change position and back down to the part, in this operation (nc-time-6 on); absent before. */
  retractS?: number;
  /** A wire EDM threading its wire for this operation (nc-time-7 on); absent before, 0 on a mill or a lathe. */
  threadS?: number;
  /**
   * The feed (mm/min) and spindle speed (rpm) it cuts most of its length at, as its program writes them (nc-time-4 on): what it runs
   * at, where the tool sheet gives the tool's base data. Null with no cut; absent from a program timed before.
   */
  feedMmMin?: number | null;
  rpm?: number | null;
}

export interface NcWarning { code: string; count: number; firstLine: number | null; text: string }

export interface NcTime {
  version: string;
  complete: boolean;
  units: string;
  totalS: number;
  cuttingS: number;
  rapidS: number;
  toolChangeS: number;
  dwellS: number;
  spindleS: number;
  /** The table's turns between the sides of a setup (nc-time-5 on); absent from a program timed before. */
  indexS?: number;
  /** A mill's way to its tool-change position and back, over the whole program (nc-time-6 on); absent from a program timed before. */
  retractS?: number;
  /** A wire EDM's wire threading over the whole program (nc-time-7 on); absent from a program timed before. */
  threadS?: number;
  nominalS: number;
  cuttingMm: number;
  rapidMm: number;
  counts: { blocks: number; moves: number; arcs: number; toolChanges: number; holes: number; tableTurns?: number };
  operations: NcOperation[];
  assumptions: string[];
  warnings: NcWarning[];
  /** Set on a program generated from the part's 3D model (cad-engine cam/generate.py): its setup and what the generation assumed. */
  generated?: NcGenerated;
}

/**
 * Planners whose generated programs are not a time to cost by any more (backend cam-time.ts SUPERSEDED_LATHE_PLANNERS): cam-turn-1 had
 * assumed cutting data and timed faces at the spindle limit. A part holding only such programs is generated again when its CAM tab opens.
 */
export const SUPERSEDED_PLANNERS: ReadonlySet<string> = new Set(['cam-turn-1']);
export const isCurrentGenerated = (p: { result: { generated?: { version?: string } | null } }): boolean =>
  !!p.result.generated && !SUPERSEDED_PLANNERS.has(p.result.generated.version ?? '');

export interface NcGenerated {
  version: string;
  setup: string;
  frame: string;
  setupIndex: number;
  setups: number;
  materialGroup: string;
  /**
   * Each cutting figure the programs were planned with and what it rests on (cad-engine cam/cutting_data.py): a tool maker's table, the
   * machine's data, an assumption or a calculation, with the reference workbook's range in its source. `check`: the figure is above
   * that range. Absent from a program generated before cam-gen-23.
   */
  cuttingSources?: { value: string; figure: string; basis: string; source: string; check?: boolean }[];
  /**
   * The cutters, with the cutting data they run at (cam-gen-2 on): vc m/min at the rpm used, fz the feed a tooth (a drill or a tap: a
   * revolution) mm, ap the roughing depth and ae the stepover mm, a tap's pitch mm. A generation before cam-gen-2 has none of them.
   */
  /** `rpmTo`: a lathe tool at constant surface speed, its spindle speed where it ends its cut (`rpm` where it starts). An insert has no diameter or teeth. */
  tools: { number: number; kind: string; diameterMm: number | null; teeth: number | null; label: string; rpm: number; rpmTo?: number; feedMmMin: number; vc?: number; fz?: number; ap?: number; ae?: number; pitch?: number }[];
  stockMm: number[];
  /** The share of the material to remove that no generated setup reaches (side pockets, undercuts, 3D surfaces). */
  unreachedPct: number;
  holes: { drilled: number; found: number };
  assumptions: string[];
  warnings: string[];
  /**
   * A wire EDM's program (kind "wire"): the slots it cuts in the order it runs them, and the slots no path could be written for with
   * why (a floor, a taper, a wall of another thickness). Its other figures (tools, stock, holes) are a mill's and are absent.
   */
  wire?: {
    operations: { slot: string; label: string; closed: boolean; pathMm: number; thicknessMm: number; passes: { name: string; feedMmMin: number }[] }[];
    notGenerated: { slot: string; label: string; reason: string }[];
  };
  /** "drawing": planned from the 2D drawing of a part with no 3D model, an estimate whose feature positions are assumed. Absent: from the model. */
  source?: 'drawing';
  /** On a machine's setup (NcSetup): the sides of the part cut in it. */
  sides?: number;
}

/** The file-name prefix of programs generated from the model (backend GENERATED_PREFIX). */
export const GENERATED_PREFIX = 'model-setup-';
/** The file-name prefix of programs planned from the 2D drawing of a part with no 3D model (backend DRAWING_PREFIX). */
export const DRAWING_PREFIX = 'drawing-setup-';
/** Whether a program was generated (from the 3D model or the drawing), not uploaded. */
export const isGeneratedProgram = (fileName: string): boolean => fileName.startsWith(GENERATED_PREFIX) || fileName.startsWith(DRAWING_PREFIX);

/**
 * A generated program as the part's route makes it. A turned part's work off its turning axis (cross holes, slots, flats) is planned as
 * the lathe's LIVE TOOL programs. On a route that turns the part on a lathe with no live-tool spindle and makes that work on a second
 * machine (the lathe + mill route: the route's machines, in the order it uses them), those programs are that machine's setups, and
 * are named as its: "LIVE TOOL 2 - SIDE +X" is "3 AXIS MILL SETUP 2 - SIDE +X", made on the 3 Axis Mill. Any other program keeps its name.
 */
export function programOnRoute(setup: string, routeMachines?: readonly { label: string }[] | null): { title: string; madeOn: string | null } {
  const live = /^LIVE TOOL (\d+)(.*)$/i.exec(setup);
  const second = routeMachines?.length === 2 ? routeMachines[1] : undefined;
  if (!live || !second) return { title: setup, madeOn: null };
  return { title: `${second.label.toUpperCase()} SETUP ${live[1] ?? ''}${live[2] ?? ''}`, madeOn: second.label };
}

/** The generated setups' programs and their time together: the part's cycle time by the generated CAM, or null when none is generated. */
export function generatedTotal(programs: readonly NcProgram[]): { setups: number; totalS: number; unreachedPct: number; fromDrawing: boolean } | null {
  const generated = programs.filter((p) => p.result.generated);
  if (generated.length === 0) return null;
  return {
    setups: generated.length,
    totalS: generated.reduce((sum, p) => sum + p.result.totalS, 0),
    unreachedPct: generated[0]?.result.generated?.unreachedPct ?? 0,
    fromDrawing: generated[0]?.result.generated?.source === 'drawing',
  };
}

/** Whether what is listed is a machine's setup (NcSetup), not a kept program. */
export const isSetup = (p: NcProgram): p is NcSetup => typeof (p as Partial<NcSetup>).number === 'number' && Array.isArray((p as Partial<NcSetup>).sides);

/**
 * What the part's setups on its machine follow: the kept programs, the route's machines and the route's setup plan. Another plan or
 * another machine is another key, so the setups are read anew; every place that reads them (the CAM tab, a cost line's own run) uses
 * this one key, so they are read once.
 */
export function setupsFollow(
  kept: readonly Pick<NcProgram, 'id'>[] | null | undefined, routeMachines: readonly { label: string }[] | null | undefined, plan: CamSetupPlan | null | undefined,
): string {
  return `${(kept ?? []).map((p) => p.id.slice(0, 8)).join('')}|${(routeMachines ?? []).map((m) => m.label).join('+')}|${(plan?.setups ?? []).map((x) => x.sides.toString()).join(',')}`;
}

/** Whether the part has a mill plan from its 3D model, which a mill runs in setups (the shop's own programs and a drawing's are run as they are). */
export const hasModelMillPlan = (kept: readonly NcProgram[] | null | undefined): boolean =>
  !!kept && kept.some((p) => p.kind === 'mill' && !!p.result.generated && p.result.generated.source !== 'drawing');

/** One of the part's generated setups as allSetups lists it: its program, its title, and where its operations start in the joined list. */
export interface SetupEntry {
  program: NcProgram;
  title: string;
  /** Each operation's index in the program (and its toolpath) to its index in the joined list. */
  ops: ReadonlyMap<number, number>;
}

/**
 * All the part's generated setups as one program, the way a CAM system's job summary lists them: the times of every setup summed, their
 * operations one list in setup order (numbered on from setup to setup, each naming its setup), and their tools one list (a tool keeps
 * its number from setup to setup). Null with no generated program. Nothing is re-timed: each setup's own result is added up.
 */
export function allSetups(programs: readonly NcProgram[], routeMachines?: readonly { label: string }[] | null): { result: NcTime; setups: SetupEntry[] } | null {
  const generated = programs.filter((p) => p.result.generated)
    .sort((a, b) => (a.result.generated?.setupIndex ?? 0) - (b.result.generated?.setupIndex ?? 0));
  const first = generated[0]?.result;
  if (!first?.generated) return null;
  const setups: SetupEntry[] = [];
  const operations: NcOperation[] = [];
  const tools = new Map<number, NcGenerated['tools'][number]>();
  for (const p of generated) {
    const title = isSetup(p) ? setupTitle(p.number, p.of) : programOnRoute(p.result.generated?.setup ?? p.fileName, routeMachines).title;
    const ops = new Map<number, number>();
    for (const o of p.result.operations) {
      ops.set(o.index, operations.length);
      operations.push({ ...o, index: operations.length, setup: title });
    }
    for (const t of p.result.generated?.tools ?? []) if (!tools.has(t.number)) tools.set(t.number, t);
    setups.push({ program: p, title, ops });
  }
  const sum = (key: 'totalS' | 'cuttingS' | 'rapidS' | 'retractS' | 'toolChangeS' | 'dwellS' | 'spindleS' | 'indexS' | 'nominalS' | 'cuttingMm' | 'rapidMm') =>
    generated.reduce((n, p) => n + (p.result[key] ?? 0), 0);
  const count = (key: keyof NcTime['counts']) => generated.reduce((n, p) => n + (p.result.counts[key] ?? 0), 0);
  // The table's turns are stated only where a program has them timed (a machine's setups): absent otherwise, not zero.
  const turns = generated.some((p) => p.result.indexS !== undefined);
  // The way to the tool-change position likewise: stated only where it was timed.
  const travel = generated.some((p) => p.result.retractS !== undefined);
  const unique = (lists: readonly (readonly string[])[]) => [...new Set(lists.flat())];
  return {
    setups,
    result: {
      version: first.version,
      complete: generated.every((p) => p.result.complete),
      units: first.units,
      totalS: sum('totalS'), cuttingS: sum('cuttingS'), rapidS: sum('rapidS'), toolChangeS: sum('toolChangeS'), dwellS: sum('dwellS'),
      spindleS: sum('spindleS'), ...(turns ? { indexS: sum('indexS') } : {}), ...(travel ? { retractS: sum('retractS') } : {}), nominalS: sum('nominalS'), cuttingMm: sum('cuttingMm'), rapidMm: sum('rapidMm'),
      counts: {
        blocks: count('blocks'), moves: count('moves'), arcs: count('arcs'), toolChanges: count('toolChanges'), holes: count('holes'),
        ...(turns ? { tableTurns: count('tableTurns') } : {}),
      },
      operations,
      assumptions: unique(generated.map((p) => p.result.assumptions)),
      warnings: generated.flatMap((p) => p.result.warnings),
      generated: {
        ...first.generated,
        setup: 'ALL SETUPS',
        setupIndex: 1,
        setups: generated.length,
        tools: [...tools.values()].sort((a, b) => a.number - b.number),
        assumptions: unique(generated.map((p) => p.result.generated?.assumptions ?? [])),
        warnings: unique(generated.map((p) => p.result.generated?.warnings ?? [])),
      },
    },
  };
}

/**
 * A mill's setups for the part as its cost plans them from the machine's own axes (the cost summary's setupsByMachine[].plan, backend
 * setup-axis-rule.ts planSetups): each clamping with the generated programs run in it. A generated program cuts the part from one side (a
 * work plane); a setup holds the work planes its machine reaches in one clamping, so their operations are that setup's.
 */
export interface CamSetupPlan {
  /** Where the sides were read from: the part's generated programs, or its features' tool axes (then no program is named). */
  from: 'cam' | 'features';
  setups: { sides: number; programs: string[]; oblique: boolean }[];
  /** Why there are that many setups, in words. */
  basis: string;
  /** What was taken of the machine that its record does not state; null when nothing was. */
  assumed: string | null;
  maxTiltDeg: number | null;
}

/** The plan among a route's machines that names the part's generated programs, or null: nothing is then said of setups from the programs. */
export function camPlanOf(machines: readonly { plan?: CamSetupPlan | null }[] | null | undefined): CamSetupPlan | null {
  return (machines ?? []).map((m) => m.plan).find((plan): plan is CamSetupPlan => plan?.from === 'cam') ?? null;
}

/** A work plane's name: its program's without the number it was generated under ("SETUP 7 - INDEXED, TILTED 90.0 DEG" is "INDEXED, TILTED 90.0 DEG"). */
export function workPlaneName(title: string): string {
  return title.replace(/^(?:.*\b)?SETUP \d+\s*-\s*/i, '').trim() || title;
}

/**
 * One setup of the part on its machine (backend NcSetupView): the one program the machine runs in that clamping, written from the sides
 * the part is planned from, with all their operations in the order they run. It is shown as a program is; it is no kept program, and
 * `id` is its place among the setups ("setup-1").
 */
export interface NcSetup extends NcProgram {
  number: number;
  of: number;
  /** The sides of the part it cuts: the planned programs it is written from. */
  sides: { programId: string; fileName: string; name: string }[];
}

/** One setup of the machine as the CAM tab lists it. */
export interface SetupGroup {
  /** What plays the setup alone: its own id among the part's setups. */
  id: string;
  /** The setup's number on its machine, from 1. */
  index: number;
  /** Held on an angle fixture, as the cost's plan of the same setups says. */
  oblique: boolean;
  /** The sides of the part cut in it. */
  sides: number;
  /** The setup as one job: its own program's result, as the engine timed it. */
  job: { result: NcTime; setups: SetupEntry[] };
}

/**
 * The machine's setups as the CAM tab lists them, in the order they are run. `plan`: the cost's plan of the same machine, which says
 * which setups stand on an angle fixture; it is read only when it is of as many setups.
 */
export function setupJobs(setups: readonly NcSetup[], plan?: CamSetupPlan | null): SetupGroup[] {
  const same = plan?.setups.length === setups.length ? plan : null;
  return [...setups].sort((a, b) => a.number - b.number).map((setup) => ({
    id: setup.id,
    index: setup.number,
    oblique: same?.setups[setup.number - 1]?.oblique ?? false,
    sides: setup.sides.length,
    job: { result: setup.result, setups: [{ program: setup, title: setupTitle(setup.number, setup.of), ops: new Map(setup.result.operations.map((o) => [o.index, o.index])) }] },
  }));
}

/** A setup's name among the machine's setups ("Setup 1 of 2"). */
export const setupTitle = (number: number, of: number): string => `Setup ${number.toString()} of ${of.toString()}`;

/**
 * The toolpaths of all the setups as one, played one setup after another in machine time: each setup's runs start where the one before
 * ends, carry the spindle direction of their own setup, and name the operation by its index in allSetups' joined list (`operations`,
 * in that order). Every path must be drawn in the model's own coordinates (a generated program's), so the setups land on the part where
 * they cut it; the time to clamp the part between setups is not in it (no program states it). Null when there is nothing to join.
 */
export function joinToolpaths(parts: readonly { toolpath: Toolpath; ops: ReadonlyMap<number, number> }[], operations: readonly Pick<NcOperation, 'index' | 'tool' | 'label' | 'setup'>[]): Toolpath | null {
  const first = parts[0]?.toolpath;
  if (!first || parts.some((p) => p.toolpath.frame !== 'model' || p.toolpath.revolve)) return null;
  const runs: ToolpathRun[] = [];
  let offset = 0;
  let min: [number, number, number] | null = null, max: [number, number, number] | null = null;
  for (const { toolpath: tp, ops } of parts) {
    for (const r of tp.runs) {
      runs.push({
        ...r, op: ops.get(r.op) ?? r.op, tStart: r.tStart + offset, tEnd: r.tEnd + offset, times: r.times.map((t) => t + offset),
        toolAxis: r.toolAxis ?? tp.toolAxis ?? [0, 0, 1],
      });
    }
    offset += tp.totalS;
    if (tp.bounds) {
      min = min ? [Math.min(min[0], tp.bounds.min[0]), Math.min(min[1], tp.bounds.min[1]), Math.min(min[2], tp.bounds.min[2])] : [...tp.bounds.min];
      max = max ? [Math.max(max[0], tp.bounds.max[0]), Math.max(max[1], tp.bounds.max[1]), Math.max(max[2], tp.bounds.max[2])] : [...tp.bounds.max];
    }
  }
  return {
    version: first.version,
    frame: 'model',
    totalS: offset,
    operations: operations.map((o) => ({ index: o.index, tool: o.tool, label: o.label, ...(o.setup ? { setup: o.setup } : {}) })),
    runs,
    points: parts.reduce((n, p) => n + p.toolpath.points, 0),
    thinned: parts.some((p) => p.toolpath.thinned),
    bounds: min && max ? { min, max } : null,
    revolve: null,
    toolAxis: first.toolAxis ?? [0, 0, 1],
  };
}

/**
 * The part's setup time a part, in seconds, as its cost holds it: the route's Part Setup lines (loading the part, clamping and unclamping
 * it in each setup, turning it over, unloading it: cost-machining-engine.ts computePartSetupLine, from the reference's own times), one a
 * machine of the route. Null when the cost has none.
 */
export function partSetupSeconds(lines: readonly { process: string; cycleTimeMin: number | null | undefined }[] | null | undefined): number | null {
  const setup = (lines ?? []).filter((l) => l.process === 'Part Setup' && Number.isFinite(l.cycleTimeMin) && (l.cycleTimeMin ?? 0) > 0);
  return setup.length > 0 ? setup.reduce((s, l) => s + (l.cycleTimeMin ?? 0) * 60, 0) : null;
}

/** What a machine value rests on (backend costing/cam/nc-machine.ts MachineValueBasis); absent on a program timed before it was said. */
export type NcMachineValueBasis = 'machine_data' | 'manufacturer' | 'assumption' | 'calculated';

export interface NcMachineValue { value: number | null; source: string; assumed: boolean; basis?: NcMachineValueBasis }

export interface NcProgram {
  id: string;
  fileName: string;
  /** wire: a wire EDM's program of the slots the part's route cuts by wire, written from the model beside its milling or turning programs. */
  kind: 'mill' | 'lathe' | 'wire';
  machine: { name: string; machineClass: string; location: string | null; sources: Record<string, NcMachineValue> };
  result: NcTime;
  totalSeconds: number;
  createdAt: string;
}

export interface ToolpathRun {
  /** thread: a wire EDM's wire being threaded where it stands (its two points are one place), for the time that takes. */
  kind: 'rapid' | 'cut' | 'thread';
  op: number;
  tStart: number;
  tEnd: number;
  /** x, y, z of each point, flat. */
  points: number[];
  /** The machine time the tool reaches each point after the first. */
  times: number[];
  /** The spindle's direction for this run, where the path joins setups cut from different sides (joinToolpaths); else the path's own. */
  toolAxis?: [number, number, number];
}

export interface Toolpath {
  version: string;
  /** model: a generated program's points, already in the model's own coordinates (its setup frame applied by the engine). */
  frame: 'xyz' | 'lathe_xz_radius' | 'model';
  totalS: number;
  operations: { index: number; tool: string | null; label: string; setup?: string }[];
  runs: ToolpathRun[];
  points: number;
  thinned: boolean;
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
  /** A lathe program placed on the model: the turning axis (a point on it and its direction), to sweep the path round it. */
  revolve?: { origin: [number, number, number]; axis: [number, number, number] } | null;
  /** The spindle's direction in the drawn coordinates: a milling tool stands along it with its tip on the path. */
  toolAxis?: [number, number, number];
}

/** A time as a person reads it: seconds under a minute ("8.4 s"), minutes and seconds under an hour ("12 min 05 s"), else hours and minutes ("3 h 12 min"). */
export function formatSeconds(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '—';
  if (s < 60) return `${(Math.round(s * 10) / 10).toString()} s`;
  const whole = Math.round(s);
  if (whole >= 3600) {
    const minutes = Math.round(whole / 60);
    return `${Math.floor(minutes / 60).toString()} h ${String(minutes % 60).padStart(2, '0')} min`;
  }
  return `${Math.floor(whole / 60).toString()} min ${String(whole % 60).padStart(2, '0')} s`;
}

/** How much longer (positive) or shorter the machine takes than the CAM-style estimate, as a whole percentage; null without both. */
export function machineOverCam(t: Pick<NcTime, 'totalS' | 'nominalS'>): number | null {
  return t.nominalS > 0 ? Math.round(((t.totalS - t.nominalS) / t.nominalS) * 100) : null;
}

const MACHINE_VALUE_NAMES: Readonly<Record<string, readonly [name: string, unit: string]>> = {
  rapidMmMin: ['Rapid rate', 'mm/min'], maxFeedMmMin: ['Top feed', 'mm/min'], accelMmS2: ['Acceleration', 'mm/s²'],
  jerkMmS3: ['Jerk limit', 'mm/s³'], junctionDeviationMm: ['Cornering tolerance', 'mm'], toolChangeS: ['Tool change', 's'],
  indexS: ['Table turn', 's'], changeTravelMm: ['Way to tool change', 'mm'], spindleStartS: ['Spindle run-up', 's'],
  blockRatePerS: ['Block rate', '/s'],
};
const BASIS_NAMES: Readonly<Record<NcMachineValueBasis, string>> = {
  machine_data: 'Machine data', manufacturer: "Maker's figure", assumption: 'Assumption', calculated: 'Calculated',
};

export interface MachineValueRow { key: string; name: string; value: string; basis: string; source: string; assumed: boolean }

const CUTTING_BASIS_NAMES: Readonly<Record<string, string>> = {
  manufacturer: "Maker's figure", machine_data: 'Machine data', assumption: 'Assumption', calculated: 'Calculated',
};

/** What a cutting figure rests on, in words (the engine's basis; an unknown one is shown as it is). */
export function cuttingBasisName(basis: string): string {
  return CUTTING_BASIS_NAMES[basis] ?? basis;
}

/** Every value the machine was timed with, in words: its name, its figure, what it rests on and where it comes from. */
export function machineValueRows(p: Pick<NcProgram, 'machine'>): MachineValueRow[] {
  return Object.entries(p.machine.sources).map(([key, v]) => {
    const [name, unit] = MACHINE_VALUE_NAMES[key] ?? [key, ''];
    return {
      key, name, source: v.source, assumed: v.assumed,
      value: v.value == null ? 'none' : `${v.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ''}`,
      basis: BASIS_NAMES[v.basis ?? (v.assumed ? 'assumption' : 'machine_data')],
    };
  });
}

/** The machine values that are defaults, not the machine's own: what a person should check. */
export function assumedValues(p: Pick<NcProgram, 'machine'>): string[] {
  return Object.entries(p.machine.sources).filter(([, v]) => v.assumed).map(([k]) => k);
}

/** A colour per operation, cycling: the backplot draws each operation's cuts in its own. Rapids are drawn apart, grey and dashed. */
export const OPERATION_COLOURS = ['#2563eb', '#16a34a', '#d97706', '#9333ea', '#dc2626', '#0891b2', '#65a30d', '#db2777'] as const;
export const operationColour = (op: number): string => OPERATION_COLOURS[((op % OPERATION_COLOURS.length) + OPERATION_COLOURS.length) % OPERATION_COLOURS.length] ?? '#2563eb';

/**
 * Where the tool is at machine time `t`: the point on the path it has reached, interpolated between the two points around it, with the
 * run it is on. Before the first run it is at the path's start; after the end, at its end. Null for an empty path.
 */
export function toolAt(tp: Pick<Toolpath, 'runs'>, t: number): { position: [number, number, number]; run: number } | null {
  const runs = tp.runs;
  if (runs.length === 0) return null;
  const pointOf = (r: ToolpathRun, i: number): [number, number, number] => [r.points[3 * i] ?? 0, r.points[3 * i + 1] ?? 0, r.points[3 * i + 2] ?? 0];
  // The run under t: the last one that has started by then.
  let lo = 0, hi = runs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((runs[mid]?.tStart ?? 0) <= t) lo = mid; else hi = mid - 1;
  }
  const r = runs[lo];
  if (!r) return null;
  if (t <= r.tStart || r.times.length === 0) return { position: pointOf(r, 0), run: lo };
  const times = r.times;
  if (t >= (times[times.length - 1] ?? r.tEnd)) return { position: pointOf(r, times.length), run: lo };
  // The first point reached at or after t: times[k] is the time of point k + 1.
  let a = 0, b = times.length - 1;
  while (a < b) {
    const m = (a + b) >> 1;
    if ((times[m] ?? 0) < t) a = m + 1; else b = m;
  }
  const t1 = times[a] ?? t;
  const t0 = a === 0 ? r.tStart : (times[a - 1] ?? r.tStart);
  const f = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
  const p0 = pointOf(r, a), p1 = pointOf(r, a + 1);
  return { position: [p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f, p0[2] + (p1[2] - p0[2]) * f], run: lo };
}

/**
 * The toolpath's point in the viewer's frame. The viewer draws the part's model centred on its own box (edrawings-viewer: geometry.center),
 * so a program written in the model's coordinates is moved by the same amount, then by the shift a person sets when the program's origin
 * is not the model's. A lathe program's X is a radius in its XZ plane: it is drawn in the model's XZ plane about Z.
 */
export function toViewer(p: readonly [number, number, number], modelCentre: readonly [number, number, number], shift: readonly [number, number, number]): [number, number, number] {
  return [p[0] - modelCentre[0] + shift[0], p[1] - modelCentre[1] + shift[1], p[2] - modelCentre[2] + shift[2]];
}

/** What the viewer draws: a program's toolpath, the moment shown, and the shift that lines the program's origin up with the model's. */
export interface ToolpathOverlay {
  toolpath: Toolpath;
  /**
   * The machine time shown (s), as a clock the playback moves and the 3D view reads every frame: the path up to it is drawn bright, the
   * rest faint, the tool at it. A mutable object, not a value, so playing never re-renders the page sixty times a second.
   */
  clock: { t: number };
  shift: [number, number, number];
  /** The operation picked in the operations table (its index): drawn bright and thick, every other one faint. Null or absent: none. */
  focus?: number | null;
}

/** When an operation starts on the machine (s): the start of its first run of the toolpath. Null when the path has none of it. */
export function operationStart(tp: Pick<Toolpath, 'runs'>, op: number): number | null {
  const run = tp.runs.find((r) => r.op === op);
  return run ? run.tStart : null;
}

/** An operation's name as the table lists it: a drilling operation with the holes it makes ("DRILL D4.04 · 6 holes"). */
export function operationName(o: Pick<NcOperation, 'index' | 'label' | 'holes'>): string {
  const name = o.label || `Operation ${(o.index + 1).toString()}`;
  return o.holes != null && o.holes > 0 ? `${name} · ${o.holes.toString()} hole${o.holes === 1 ? '' : 's'}` : name;
}

/**
 * A lathe program's path swept round its turning axis, for the 3D view: each cutting point (up to `maxRings`, spread evenly over the
 * cutting runs) becomes a circle of `segments` chords about the axis at the point's radius, so the faces, diameters and bores it turns
 * show as rings. Line-segment pairs in the model's coordinates, with the machine time of each circle's point (one per segment), in time
 * order. Empty for a program that is not a lathe's placed on the model.
 */
export function sweptRings(tp: Pick<Toolpath, 'runs' | 'revolve'>, maxRings = 1200, segments = 48): { positions: number[]; ends: number[] } {
  const positions: number[] = [];
  const ends: number[] = [];
  const rev = tp.revolve;
  if (!rev) return { positions, ends };
  const [ox, oy, oz] = rev.origin;
  const len = Math.hypot(rev.axis[0], rev.axis[1], rev.axis[2]) || 1;
  const [ax, ay, az] = [rev.axis[0] / len, rev.axis[1] / len, rev.axis[2] / len];
  const cuts = tp.runs.filter((r) => r.kind === 'cut');
  const total = cuts.reduce((n, r) => n + r.points.length / 3, 0);
  const stride = Math.max(1, Math.ceil(total / maxRings));
  let k = 0;
  for (const run of cuts) {
    const n = run.points.length / 3;
    for (let i = 0; i < n; i++, k++) {
      if (k % stride !== 0) continue;
      const px = run.points[3 * i] ?? 0, py = run.points[3 * i + 1] ?? 0, pz = run.points[3 * i + 2] ?? 0;
      const along = (px - ox) * ax + (py - oy) * ay + (pz - oz) * az;
      const cx = ox + ax * along, cy = oy + ay * along, cz = oz + az * along;
      const ux = px - cx, uy = py - cy, uz = pz - cz;
      const r = Math.hypot(ux, uy, uz);
      if (r < 0.05) continue;
      // w = axis x u: the circle's second direction, the same length as u.
      const wx = ay * uz - az * uy, wy = az * ux - ax * uz, wz = ax * uy - ay * ux;
      const time = i === 0 ? run.tStart : (run.times[i - 1] ?? run.tEnd);
      for (let s = 0; s < segments; s++) {
        const a0 = (2 * Math.PI * s) / segments, a1 = (2 * Math.PI * (s + 1)) / segments;
        positions.push(
          cx + ux * Math.cos(a0) + wx * Math.sin(a0), cy + uy * Math.cos(a0) + wy * Math.sin(a0), cz + uz * Math.cos(a0) + wz * Math.sin(a0),
          cx + ux * Math.cos(a1) + wx * Math.sin(a1), cy + uy * Math.cos(a1) + wy * Math.sin(a1), cz + uz * Math.cos(a1) + wz * Math.sin(a1),
        );
        ends.push(time);
      }
    }
  }
  return { positions, ends };
}

/** The tool an operation cuts with, as the 3D view draws it: its kind and its diameter (mm). */
export interface ToolShape { cutter: 'face' | 'end' | 'drill' | 'turn' | 'bore' | 'wire'; diameterMm: number }

/**
 * The tool of an operation from its label: a generated program names it ("END MILL D20", "DRILL D8", "FACE MILL D50", "ROUGH OD",
 * "FINISH BORE"); an uploaded program's comment usually does ("DRILL 6.8 MM", "D10 FLAT ENDMILL", "TAP M8"). A lathe's outside work is a
 * turning tool, its bore a boring bar; a size the label does not give is 10 mm.
 */
export function toolShape(label: string, lathe: boolean): ToolShape {
  const text = label.toUpperCase();
  const size = /(?:\bD|Ø|DIA\.?\s*|\bM)\s*(\d+(?:\.\d+)?)/.exec(text) ?? /(\d+(?:\.\d+)?)\s*MM/.exec(text);
  const d = size ? Number(size[1]) : 10;
  const diameterMm = Number.isFinite(d) && d > 0 && d < 400 ? d : 10;
  // A wire EDM's operation names its wire (cad-engine cam/wire_edm.py: "WIRE D0.25 - ..."); a wire with no size stated is 0.25 mm.
  if (/^WIRE\b/.test(text)) return { cutter: 'wire', diameterMm: /^WIRE\s+D\s*\d/.test(text) ? diameterMm : 0.25 };
  if (/DRILL|TAP|REAM/.test(text)) return { cutter: 'drill', diameterMm };
  if (lathe) return { cutter: /BORE|\bID\b/.test(text) ? 'bore' : 'turn', diameterMm };
  if (text.includes('FACE') && !text.includes('END')) return { cutter: 'face', diameterMm };
  return { cutter: 'end', diameterMm };
}

/** What the tool is doing at machine time `t`: the readout a CAM backplot's point inspector gives. */
export interface PointReadout {
  position: [number, number, number];
  kind: 'rapid' | 'cut' | 'thread';
  /** The operation the path is in, with its tool (and its setup, on all the setups played together); null when the path names none. */
  operation: { index: number; tool: string | null; label: string; setup?: string } | null;
  /** How fast the tool moves here, in mm/min (a rapid's is the machine's own rapid speed along this move). */
  speedMmMin: number;
}

/** The point the tool has reached at machine time `t`, with the operation it is in and the speed it moves at. Null for an empty path. */
export function pointReadout(tp: Pick<Toolpath, 'runs' | 'operations'>, t: number): PointReadout | null {
  const at = toolAt(tp, t);
  if (!at) return null;
  const run = tp.runs[at.run];
  if (!run) return null;
  // The speed is the distance covered over the next 50 ms of machine time (or back over it at the very end).
  const dt = 0.05;
  const ahead = toolAt(tp, t + dt);
  const stuck = ahead?.position.every((v, i) => v === at.position[i]) ?? false;
  const behind = stuck ? toolAt(tp, Math.max(0, t - dt)) : null;
  const other = behind ?? ahead;
  const span = behind ? Math.min(dt, t) : dt;
  const dist = other ? Math.hypot(other.position[0] - at.position[0], other.position[1] - at.position[1], other.position[2] - at.position[2]) : 0;
  return {
    position: at.position,
    kind: run.kind,
    operation: tp.operations.find((o) => o.index === run.op) ?? null,
    speedMmMin: span > 0 ? Math.round((dist / span) * 60) : 0,
  };
}

/** One tool of a program, as a setup sheet lists it. */
export interface ToolSheetRow {
  tool: string;
  label: string | null;
  kind: string | null;
  diameterMm: number | null;
  teeth: number | null;
  rpm: number | null;
  /** A lathe tool at constant surface speed: the spindle speed where its cut ends, `rpm` where it starts. Null for a fixed speed. */
  rpmTo: number | null;
  feedMmMin: number | null;
  /** Cutting speed m/min, feed a tooth (or a revolution) mm, depth of cut and stepover mm: null when the generation states none. */
  vc: number | null;
  fz: number | null;
  ap: number | null;
  ae: number | null;
  operations: number;
  cuttingMm: number;
  cuttingS: number;
  totalS: number;
}

/** The tools a program uses, in tool-number order, each with its cutter data (a generated program has them) and what it does in the program. */
export function toolSheet(result: Pick<NcTime, 'operations' | 'generated'>): ToolSheetRow[] {
  const rows = new Map<string, ToolSheetRow>();
  for (const o of result.operations) {
    const key = o.tool ?? '—';
    const row = rows.get(key) ?? { tool: key, label: null, kind: null, diameterMm: null, teeth: null, rpm: null, rpmTo: null, feedMmMin: null, vc: null, fz: null, ap: null, ae: null, operations: 0, cuttingMm: 0, cuttingS: 0, totalS: 0 };
    row.operations += 1;
    row.cuttingMm += o.cuttingMm;
    row.cuttingS += o.cuttingS;
    row.totalS += o.totalS;
    rows.set(key, row);
  }
  for (const t of result.generated?.tools ?? []) {
    const row = rows.get(String(t.number));
    if (row) {
      Object.assign(row, { label: t.label, kind: t.kind, diameterMm: t.diameterMm, teeth: t.teeth, rpm: t.rpm, feedMmMin: t.feedMmMin });
      row.rpmTo = t.rpmTo != null && t.rpmTo !== t.rpm ? t.rpmTo : null;
      // A drill or a tap states no depth or stepover (0): shown as none.
      const positive = (v: number | undefined): number | null => (v != null && v > 0 ? v : null);
      Object.assign(row, { vc: t.vc ?? null, fz: t.fz ?? null, ap: positive(t.ap), ae: positive(t.ae) });
    }
  }
  return [...rows.values()].sort((a, b) => Number(a.tool) - Number(b.tool) || a.tool.localeCompare(b.tool));
}

/** A tool's spindle speed and its feed a minute as the sheet shows them: one figure, or from-to for a lathe tool at constant surface speed (its feed a revolution is fixed, so the feed a minute follows the speed). */
export function toolSpeedText(row: Pick<ToolSheetRow, 'rpm' | 'rpmTo' | 'feedMmMin'>): { rpm: string; feed: string } {
  const n = (v: number) => Math.round(v).toLocaleString();
  if (row.rpm == null) return { rpm: '—', feed: row.feedMmMin != null ? n(row.feedMmMin) : '—' };
  if (row.rpmTo == null) return { rpm: n(row.rpm), feed: row.feedMmMin != null ? n(row.feedMmMin) : '—' };
  return {
    rpm: `${n(row.rpm)}–${n(row.rpmTo)}`,
    feed: row.feedMmMin != null && row.rpm > 0 ? `${n(row.feedMmMin)}–${n((row.feedMmMin * row.rpmTo) / row.rpm)}` : '—',
  };
}
