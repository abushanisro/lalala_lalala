/**
 * A part's machining time by its CAM programs (bom_item_nc_programs, timed on a machine by the CAD engine's motion model): the time
 * that sets a milled part's machining cost when it has one, in place of the cycle-time calculators (user decision 2026-12-07, "CAM sets
 * cost"; 2026-12-08, every mill able to make the part takes it). Pure: the rows are read by the caller.
 *
 * Which programs: the mill programs (a lathe's are not a mill's time). A program the shop uploaded is its own real program and wins over
 * the ones generated from the 3D model; an uploaded program the engine could not read completely is not a time to cost by, and is named.
 * Every setup's program counts: the part's time is the sum.
 *
 * What each operation is: its name as the program states it. Spot drilling, centre drilling and drilling are the Drilling line's time;
 * tapping is the Tapping line's; everything else (facing, roughing, finishing, boring) is the milling line's, with whatever program
 * time is outside any operation (start, end, the last retract).
 */
/** The file-name prefix of programs generated from the 3D model (a new generation replaces them; an uploaded program is never touched). */
import type { SetupApproach } from '../machining/setup-axis-rule';

export const GENERATED_PREFIX = 'model-setup-';
/** The file-name prefix of programs planned from the 2D drawing of a part with no 3D model (cad-engine cam/drawing_cam.py): an estimate. */
export const DRAWING_PREFIX = 'drawing-setup-';
/** Whether a program was generated (from the 3D model or the drawing), not uploaded by the shop. */
export const isGeneratedProgram = (fileName: string): boolean => fileName.startsWith(GENERATED_PREFIX) || fileName.startsWith(DRAWING_PREFIX);

/**
 * One program's time on another mill (NcProgramService.timeOn), kept with the program as result.byMachine[machine record id]: the same
 * program re-timed on that machine's rapids, tool change and top spindle speed. `fingerprint` is the machine's dynamics it was timed on:
 * a machine record changed since is timed again.
 */
export interface MachineTiming {
  fingerprint: string;
  machineName: string;
  total_s: number;
  complete: boolean;
  /** Spindle speeds above the machine's top speed ran at it, their feeds slowed in proportion. */
  spindleHeld: boolean;
  operations: StoredNcOperation[];
  /**
   * For a planned side of the part run in the machine's setups (cam-setups.ts): the setup that holds it. The times above are then this
   * side's operations as they run in that setup's one program, among the other sides' (a tool is loaded once for the sides it cuts,
   * and the table turns between them). Absent for a program timed by itself: a lathe's, the shop's own.
   */
  setup?: SideSetup;
}

/** A side's place in a machine's setups. */
export interface SideSetup {
  /** The setup that holds the side, from 1 in the order the setups are run, and how many the machine takes for the part. */
  number: number;
  of: number;
  /** Kept with the setup's first side only: the setup's program as the engine wrote and timed it. */
  program?: SetupProgramTiming;
}

/** One setup's program on a machine (cad-engine cam/setup_program.py), as the engine timed it. */
export interface SetupProgramTiming {
  /** The setup's name as its program states it ("SETUP 1 OF 2 - TOP AND 21 MORE SIDES"). */
  name: string;
  /** The files of the side programs it is written from, in the order they are planned. */
  sides: string[];
  /** Its operations in the order they run: for each, the side (its place in `sides`) and the place in that side's own program it comes from. */
  run: [number, number][];
  /** The engine's answer for the program, as it gives one for any NC program (cad-engine cam/nc_time.py), without the machine it repeats. */
  times: Record<string, unknown>;
}

/** One operation of a program as the engine times it (cad-engine cam/nc_time.py): its tool by number, its machine time, and of that the time at feed. */
export interface StoredNcOperation {
  label?: string | null; tool?: string | null; total_s?: number | null; cutting_s?: number | null; holes?: number | null;
  /** What the rest of its machine time is made of on the machine it is kept for (cad-engine cam/nc_time.py): the parts of `total_s` the table shows. */
  rapid_s?: number | null; retract_s?: number | null; tool_change_s?: number | null; index_s?: number | null; thread_s?: number | null;
}

/** The parts of one operation's machine time, as kept with it: the rest of `total_s` is dwell and spindle start. */
export function splitOfStored(o: StoredNcOperation): CamOperationSplit | undefined {
  const parts = { cuttingS: seconds(o.cutting_s), rapidS: seconds(o.rapid_s), retractS: seconds(o.retract_s), toolChangeS: seconds(o.tool_change_s), turnS: seconds(o.index_s), threadS: seconds(o.thread_s) };
  return o.rapid_s == null && o.tool_change_s == null && o.retract_s == null ? undefined : parts;
}

/** The same fields of an engine-timed operation, for keeping with a program's time on a machine. */
export function keptOperation(o: { label?: string | null; tool?: string | null; total_s?: number | null; cutting_s?: number | null; holes?: number | null; rapid_s?: number | null; retract_s?: number | null; tool_change_s?: number | null; index_s?: number | null; thread_s?: number | null }): StoredNcOperation {
  return {
    label: o.label ?? null, tool: o.tool ?? null, total_s: o.total_s ?? null, cutting_s: o.cutting_s ?? null, holes: o.holes ?? null,
    rapid_s: o.rapid_s ?? null, retract_s: o.retract_s ?? null, tool_change_s: o.tool_change_s ?? null, index_s: o.index_s ?? null, thread_s: o.thread_s ?? null,
  };
}

/** One NC program as kept (bom_item_nc_programs): the engine's answer is snake case, the generation's own block camel case. */
export interface StoredNcProgram {
  file_name: string;
  kind: string;
  created_at?: string | null;
  machine?: { name?: string | null } | null;
  result: {
    total_s?: number | null;
    complete?: boolean | null;
    operations?: StoredNcOperation[] | null;
    generated?: {
      /** The generation's tools, by the number its operations call them with. */
      tools?: { number?: number | string | null; kind?: string | null; label?: string | null; diameter_mm?: number | null; teeth?: number | null }[] | null;
      version?: string | null; unreachedPct?: number | null; holes?: { drilled?: number; found?: number; tapped?: number } | null; warnings?: string[] | null;
      notGenerated?: string[] | null; estimated?: CamEstimate[] | null;
      /**
       * What each operation of the program is, in the order it runs them (cad-engine cam/generate.py _stated, cam-gen-22): the machining
       * catalog's operation, and the model's faces it cuts where it is of faces. One entry for each of `operations` above, in step.
       */
      operations?: { operation?: string | null; faces?: number[] | null }[] | null;
      /** The setup's name as generated ("SETUP 1 - TOP", "OP 1 - FRONT", "LIVE TOOL 1 - SIDE +X"). */
      setup?: string | null;
      /** The side of the part the setup is cut from: its tool axis, from the part to the spindle (cad-engine cam/generate.py _approach). */
      axis?: number[] | null;
      /** Which of the planner's frames it is cut in: top, bottom, "side +X", "side TURNED 45 DEG", indexed; a drawing's: top, front, left... */
      frame?: string | null;
      /** Its place among the part's generated programs, from 1, in the order they are run. */
      setupIndex?: number | null;
    } | null;
    byMachine?: Partial<Record<string, MachineTiming>> | null;
  } | null;
}

export type CamLineKind = 'mill' | 'drill' | 'tap';

/**
 * Work the generated programs do not cut that the generation estimated instead of leaving uncosted (user decision 2026-12-11, "Estimate
 * them"; cad-engine cam/generate.py, `estimated`): milled on the part's mill by the cutter that fits it at its slowest reach step on an
 * extended holder, or burnt by sinker EDM where no cutter fits.
 */
export interface CamEstimate {
  /** The work, in a few words ("inside corners the D4 corner cutter cannot reach: ..."). */
  what: string;
  minutes: number;
  process: 'mill' | 'edm';
  /** How the minutes were worked out. */
  basis: string;
  /** The model's faces the work is on, where it is of faces (inside corners): the line lights them. */
  faceIds?: number[];
  /**
   * The machining catalog's operation a milled estimate is, as the planner states it (cam-gen-22): milling that is estimated is costed
   * under the same operation as milling that is cut. Absent for an EDM's burn, and for an estimate kept before it was stated.
   */
  operation?: CamCatalogOperation;
  /**
   * The cut a wire EDM makes of it (inside corners open at both ends, cam-gen-16): each group of corners with the wire's path across
   * one and the thickness it cuts through, and the openings the wire is threaded through. The wire machine's own table times it.
   */
  wire?: { cuts: { pathMm: number; thicknessMm: number; count: number }[]; starts: number };
}

/** The parts of an operation's machine time (seconds): what it cuts at feed, its rapids, its way to the tool change and back, the change, the table's turn, a wire's threading. */
export interface CamOperationSplit { cuttingS: number; rapidS: number; retractS: number; toolChangeS: number; turnS: number; threadS: number }

export interface CamOperation {
  /** The operation's name in the program ("ROUGH Z-LEVEL - END MILL D25"). */
  name: string;
  /** The setup's program it is in. */
  program: string;
  line: CamLineKind;
  /** Machine time of the operation: cutting, rapids and its tool change. */
  timeSec: number;
  /** The holes a drilling or tapping operation makes. */
  holes: number;
  /** What its machine time is made of on the machine it is timed on; absent for a time kept before the parts were (it is then read from the program). */
  split?: CamOperationSplit;
  /**
   * The machining catalog's operation it is, as its planner states it (CAM_CATALOG_OPERATIONS); null for a program that states none (the
   * shop's own, or one generated before cam-gen-22).
   */
  operation?: CamCatalogOperation | null;
  /** The model's faces it cuts, where its planner states them (a hole's wall, a 3D surface, an edge); empty otherwise. */
  faceIds?: number[];
  /** Its place among its own program's operations, from 0: with `program`, which operation of which kept program it is. */
  place: number;
  /**
   * Where it runs on a mill that cuts the part in setups (camTimeOn): the setup, from 1, and its place among the operations of that
   * setup's one program, in the order they run. Absent for a program run by itself (the shop's own, a lathe's).
   */
  setup?: { number: number; index: number };
}

/**
 * The operations of the machining catalog a generated milling operation can be (cad-engine cam/catalog.py MILL_OPERATIONS; a test keeps
 * the two lists one, and each name in the catalog for a 3, 4 and 5 axis mill: memory/Machining/operations_full__operations.csv).
 */
export const CAM_CATALOG_OPERATIONS = [
  'Facing', 'Rough Milling', 'General Mill Finishing', 'Corner Picking', 'Contouring', 'Chamfer Milling', 'Rounding', 'Finish Dovetail Milling',
  'Center Drilling', 'Drilling', 'Pecking', 'Rough Boring', 'Finish Boring', 'Reaming', 'Tapping',
] as const;
export type CamCatalogOperation = (typeof CAM_CATALOG_OPERATIONS)[number];
const KNOWN_OPERATION: ReadonlySet<string> = new Set(CAM_CATALOG_OPERATIONS);
/**
 * The family of cost lines a catalog operation's time is in: the mill's own, its drilling, its tapping. What a stated operation is
 * decides it; the words of an operation's label decide it only for a program that states none (lineOfOperation).
 */
export const CAM_OPERATION_FAMILY: Record<CamCatalogOperation, CamLineKind> = {
  'Facing': 'mill', 'Rough Milling': 'mill', 'General Mill Finishing': 'mill', 'Corner Picking': 'mill', 'Contouring': 'mill',
  'Chamfer Milling': 'mill', 'Rounding': 'mill', 'Finish Dovetail Milling': 'mill', 'Rough Boring': 'mill', 'Finish Boring': 'mill',
  'Reaming': 'mill',
  'Center Drilling': 'drill', 'Drilling': 'drill', 'Pecking': 'drill',
  'Tapping': 'tap',
};

/**
 * A cost line is one of a mill's milling lines by the catalog: its CAM operations state a milling operation (Rough Milling,
 * Contouring, ...). Such a mill has no line named after the machine: these lines are its milling.
 */
export function isCamMillingLine(line: { camTime?: { operations: readonly { operation?: string }[] } | null }): boolean {
  return (line.camTime?.operations ?? []).some((o) => o.operation !== undefined && KNOWN_OPERATION.has(o.operation)
    && CAM_OPERATION_FAMILY[o.operation as CamCatalogOperation] === 'mill');
}

/**
 * What a program's planner states of its operations, by their place in the program: used only when it states one for each timed
 * operation (a list of another length is of another program, and nothing is read from it). A name that is not the catalog's is not taken.
 */
function statedOf(result: NonNullable<StoredNcProgram['result']>): ({ operation: CamCatalogOperation | null; faceIds: number[] } | null)[] {
  const timed = result.operations ?? [];
  const stated = result.generated?.operations;
  if (!Array.isArray(stated) || stated.length !== timed.length) return timed.map(() => null);
  return stated.map((s) => ({
    operation: typeof s.operation === 'string' && KNOWN_OPERATION.has(s.operation) ? (s.operation as CamCatalogOperation) : null,
    faceIds: Array.isArray(s.faces) ? s.faces.filter((f): f is number => Number.isInteger(f) && f >= 0) : [],
  }));
}

export interface CamTime {
  /** uploaded: the shop's own programs; generated: programs generated from the 3D model. */
  source: 'uploaded' | 'generated';
  programs: string[];
  /** The machine the programs were timed on. */
  machineName: string | null;
  millMin: number;
  drillMin: number;
  tapMin: number;
  operations: CamOperation[];
  /** The share of the material to remove that the generated setups do not reach (0 for uploaded programs: the shop's program is whole). */
  unreachedPct: number;
  /** What the generation said it did not do (angled holes, threads it found no hole for). */
  notes: string[];
  /** The work the generated programs leave uncut, in a few words each: not costed (user decision 2026-12-10). Empty for uploaded programs. */
  notGenerated: string[];
  /** The work they leave uncut that is estimated and costed (user decision 2026-12-11). Empty for uploaded programs. */
  estimated: CamEstimate[];
  /** Uploaded programs left out: the engine could not read them completely. */
  skipped: string[];
  /**
   * The sides of the part the generated programs cut from, one per program, in the order they are run: what a mill's setups are
   * planned from (setup-axis-rule.ts planSetups). Empty for uploaded programs, and when a program states none (kept before it was
   * recorded).
   */
  approaches: CamApproach[];
}

/** A side of the part a generated program cuts from, with the program that cuts it: a mill's setup holds the programs of its sides. */
export interface CamApproach extends SetupApproach {
  /** The program's file name. */
  program: string;
  /** The program's name as generated ("SETUP 3 - SIDE +X"). */
  name: string | null;
}

/** The planner's frames that are the part's own perpendicular sides: the model planner's top, bottom and four sides, a drawing's six faces. */
const OWN_SIDE_FRAME = /^(?:top|bottom|front|back|left|right|side [+-][XY])$/;

/**
 * The sides the generated programs cut from, when every one states its side; none otherwise (a plan from some of them would be short).
 * A side is one of the part's own perpendicular sides when its frame says so; a program kept before frames were named, when it lies
 * along an axis of the model.
 */
function approachesOf(programs: readonly StoredNcProgram[]): CamApproach[] {
  const sides = programs.flatMap((p): CamApproach[] => {
    const g = p.result?.generated;
    const axis = g?.axis;
    if (!Array.isArray(axis) || axis.length !== 3 || !axis.every(Number.isFinite)) return [];
    const principal = g?.frame ? OWN_SIDE_FRAME.test(g.frame) : axis.some((v) => Math.abs(Math.abs(v) - 1) < 1e-6);
    return [{ axis: axis as [number, number, number], principal, program: p.file_name, name: g?.setup ?? null }];
  });
  return sides.length === 0 || sides.length !== programs.length ? [] : sides;
}

/**
 * Programs in the order they are run: a generation's by their place in it (file names sort setup 10 before setup 2), then by name.
 */
function inRunOrder<P extends StoredNcProgram>(programs: readonly P[]): P[] {
  const place = (p: P) => { const n = Number(p.result?.generated?.setupIndex); return Number.isFinite(n) && n > 0 ? n : Number.MAX_SAFE_INTEGER; };
  return [...programs].sort((a, b) => place(a) - place(b) || a.file_name.localeCompare(b.file_name));
}

const TAP = /\bTAP|TAPPING|\bG84\b/i;
const DRILL = /\bSPOT\b|\bCENT(?:RE|ER)\b|DRILL|\bPECK\b/i;

export function lineOfOperation(label: string): CamLineKind {
  if (TAP.test(label)) return 'tap';
  if (DRILL.test(label)) return 'drill';
  return 'mill';
}

/** The generation's estimates that are usable: a known process and a time. One of no time is of nothing left to make, and is no line. */
function estimatesOf(list: readonly CamEstimate[] | null | undefined): CamEstimate[] {
  return (list ?? []).filter((e) => (e.process === 'mill' || e.process === 'edm') && Number.isFinite(e.minutes) && e.minutes > 0)
    .map((e) => {
      // As the engine writes them (face_ids), kept as the cost lines name faces.
      const faces = (e as { face_ids?: unknown }).face_ids;
      const faceIds = Array.isArray(faces) ? faces.filter((f): f is number => Number.isInteger(f)) : [];
      const wire = wireCutOf((e as { wire?: unknown }).wire);
      const operation = (e as { operation?: unknown }).operation;
      return {
        what: String(e.what), minutes: e.minutes, process: e.process, basis: String(e.basis ?? ''),
        ...(faceIds.length > 0 ? { faceIds } : {}), ...(wire ? { wire } : {}),
        ...(typeof operation === 'string' && KNOWN_OPERATION.has(operation) ? { operation: operation as CamCatalogOperation } : {}),
      };
    });
}

/** An estimate's wire cut as the engine writes it (path_mm, thickness_mm, count; starts), or null when it states none that is usable. */
function wireCutOf(raw: unknown): CamEstimate['wire'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { cuts?: unknown; starts?: unknown };
  const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const cuts = (Array.isArray(r.cuts) ? r.cuts : []).flatMap((c: unknown) => {
    const cut = (c ?? {}) as { path_mm?: unknown; thickness_mm?: unknown; count?: unknown };
    return positive(cut.path_mm) && positive(cut.thickness_mm) && positive(cut.count)
      ? [{ pathMm: cut.path_mm, thicknessMm: cut.thickness_mm, count: cut.count }] : [];
  });
  return cuts.length > 0 ? { cuts, starts: positive(r.starts) ? r.starts : 1 } : null;
}

const seconds = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The part's time by its mill programs, or null when it has none to cost by. */
export function camTimeOf(rows: readonly StoredNcProgram[]): CamTime | null {
  const mill = rows.filter((r) => r.kind === 'mill' && r.result && seconds(r.result.total_s) > 0);
  const uploaded = mill.filter((r) => !isGeneratedProgram(r.file_name));
  const usable = uploaded.filter((r) => r.result?.complete !== false);
  const skipped = uploaded.filter((r) => r.result?.complete === false).map((r) => r.file_name);
  const chosen = usable.length > 0 ? usable : mill.filter((r) => isGeneratedProgram(r.file_name));
  if (chosen.length === 0) return null;
  const source = usable.length > 0 ? 'uploaded' : 'generated';
  const run = inRunOrder(chosen);

  const operations: CamOperation[] = [];
  let millSec = 0;
  let drillSec = 0;
  let tapSec = 0;
  for (const p of run) {
    const result = p.result;
    if (!result) continue;
    let inOps = 0;
    const stated = statedOf(result);
    for (const [at, o] of (result.operations ?? []).entries()) {
      const name = (o.label ?? '').trim() || (o.tool ? `Tool ${o.tool}` : 'Operation');
      const said = stated[at];
      const line = said?.operation ? CAM_OPERATION_FAMILY[said.operation] : lineOfOperation(name);
      const timeSec = seconds(o.total_s);
      inOps += timeSec;
      operations.push({
        name, program: p.file_name, place: at, line, timeSec, holes: Math.max(0, Math.round(Number(o.holes) || 0)),
        ...(splitOfStored(o) ? { split: splitOfStored(o)! } : {}),
        ...(said ? { operation: said.operation, faceIds: said.faceIds } : {}),
      });
      if (line === 'tap') tapSec += timeSec;
      else if (line === 'drill') drillSec += timeSec;
      else millSec += timeSec;
    }
    // Time outside any operation (program start, end, the last retract) is the milling line's.
    millSec += Math.max(0, seconds(result.total_s) - inOps);
  }
  const generated = chosen.map((p) => p.result?.generated).filter((g) => g != null);
  return {
    source,
    programs: run.map((p) => p.file_name),
    machineName: chosen[0]?.machine?.name ?? null,
    millMin: millSec / 60,
    drillMin: drillSec / 60,
    tapMin: tapSec / 60,
    operations,
    unreachedPct: source === 'generated' ? Math.max(0, ...generated.map((g) => Number(g.unreachedPct) || 0)) : 0,
    notes: source === 'generated' ? [...new Set(generated.flatMap((g) => g.warnings ?? []))] : [],
    notGenerated: source === 'generated' ? [...new Set(generated.flatMap((g) => g.notGenerated ?? []))] : [],
    // One generation's: each of its setups' programs carries the same list.
    estimated: source === 'generated' ? estimatesOf(generated[0]?.estimated) : [],
    skipped,
    approaches: source === 'generated' ? approachesOf(run) : [],
  };
}

/**
 * The part's time by its programs on one mill (machine record id): each program as re-timed on that machine (result.byMachine). Null when
 * any of the programs the part is costed by has no time on it yet: the caller then costs by the programs' own machine and says so.
 */
export function camTimeOn(rows: readonly StoredNcProgram[], machineId: string): CamTime | null {
  const base = camTimeOf(rows);
  if (!base) return null;
  const chosen = rows.filter((r) => r.kind === 'mill' && base.programs.includes(r.file_name));
  const timed = chosen.flatMap((r) => {
    const t = r.result?.byMachine?.[machineId];
    return t && t.total_s > 0 ? [{ r, t }] : [];
  });
  if (timed.length !== chosen.length) return null;
  const retimed: StoredNcProgram[] = timed.map(({ r, t }) => (
    { ...r, machine: { name: t.machineName }, result: { ...r.result, total_s: t.total_s, complete: t.complete, operations: t.operations } }
  ));
  const on = camTimeOf(retimed);
  // An uploaded program the machine does not read completely is not a time to cost by: the part stays on its own machine's time.
  if (on?.programs.join('\n') !== base.programs.join('\n')) return null;
  const held = timed.some(({ t }) => t.spindleHeld);
  // Where each operation runs in the machine's setups: its side's setup, and its place in that setup's program (kept with the setup's
  // first side as `run`: the side and the place in it of each operation, in the order they run).
  const setupOf = new Map<string, number>();
  const runIndex = new Map<string, number>();
  for (const { r, t } of timed) {
    if (!t.setup) continue;
    setupOf.set(r.file_name, t.setup.number);
    const program = t.setup.program;
    program?.run.forEach(([side, place], index) => {
      runIndex.set(`${program.sides[side] ?? ''}#${String(place)}`, index);
    });
  }
  const located = on.operations.map((o): CamOperation => {
    const number = setupOf.get(o.program);
    const index = runIndex.get(`${o.program}#${String(o.place)}`);
    return number !== undefined && index !== undefined ? { ...o, setup: { number, index } } : o;
  });
  return {
    ...on,
    operations: located,
    skipped: base.skipped,
    notes: [...on.notes, ...(held ? [`spindle speeds above ${on.machineName ?? 'the machine'}'s top speed are run at it, their feeds slowed in proportion`] : [])],
  };
}

// ── Lathes ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// A turned part's lathe programs (cad-engine cam/turning.py, or the shop's own) time its lathe lines the same way (user decision
// 2026-12-09, "CAM for every machine"): each operation of the program sets the line that makes the same work, on every lathe that turns
// the part, re-timed on that lathe: its turning, and what its live tools drill, tap and mill off the turning axis (the LIVE TOOL
// programs, planned from the turned piece: cad-engine cam/turning.py live_tool_work). What the programs do not make (turned grooves,
// threads, knurls, the part-off) keeps its calculators.

/**
 * The lathe lines a lathe program's operations time, by the line's catalog name in the turning engine. Bulk Milling is all the live
 * tools mill (slots, flats, pockets, keyways): the programs cut the part's milled shape as one, not feature by feature.
 */
export type LatheCamLine =
  | 'End Facing' | 'Rough Turning' | 'Finish Turning' | 'Drilling' | 'ID Turning' | 'Plunging' | 'Thread Turning' | 'Knurling'
  | 'Tapping' | 'Bulk Milling';
export const LATHE_CAM_LINES: readonly LatheCamLine[] = [
  'End Facing', 'Rough Turning', 'Finish Turning', 'Drilling', 'ID Turning', 'Plunging', 'Thread Turning', 'Knurling', 'Tapping', 'Bulk Milling',
];
const LIVE_TOOL_LINE: Record<CamLineKind, LatheCamLine> = { drill: 'Drilling', tap: 'Tapping', mill: 'Bulk Milling' };
/** A lathe's program that is its live tools' work, by its title (cad-engine cam/gcode.py LIVE_TOOL_TITLE): read and named as a mill's. */
const LIVE_TOOL_PROGRAM = /^LIVE TOOL\b/i;

/**
 * The line an operation of a lathe program is, by its name (cam/turning.py: FACE, ROUGH OD, FINISH OD, DRILL Dn, ROUGH/FINISH BORE,
 * GROOVE OD/BORE/FACE, THREAD <size>, THREAD BORE <size>, KNURL <size>). An operation of a live-tool program is named as a mill's (lineOfOperation): what it
 * drills, taps or mills.
 */
export function latheLineOf(label: string, liveTool = false): LatheCamLine | null {
  if (liveTool) return LIVE_TOOL_LINE[lineOfOperation(label)];
  if (/\bGROOV/i.test(label)) return 'Plunging';          // before the bore: a groove in a bore is the grooving insert's
  if (/^THREAD\b/i.test(label)) return 'Thread Turning';
  if (/\bKNURL/i.test(label)) return 'Knurling';
  if (/\bBOR(?:E|ING)\b/i.test(label)) return 'ID Turning';
  if (/DRILL/i.test(label)) return 'Drilling';
  if (/\bFACE|FACING/i.test(label)) return 'End Facing';
  if (/\bFINISH\b/i.test(label) && /\bOD\b|TURN/i.test(label)) return 'Finish Turning';
  if (/\bROUGH\b/i.test(label) && /\bOD\b|TURN/i.test(label)) return 'Rough Turning';
  return null;
}

export interface LatheCamOperation {
  name: string;
  program: string;
  /** The line it times; null: an operation no lathe line of the engine is (its time is named, not used). */
  line: LatheCamLine | null;
  timeSec: number;
  /** Its place among its own program's operations, from 0 (CamOperation.place). */
  place: number;
}

export interface LatheCamTime {
  source: 'uploaded' | 'generated';
  programs: string[];
  machineName: string | null;
  /** Minutes by line: only the lines the programs make. */
  minutes: Partial<Record<LatheCamLine, number>>;
  operations: LatheCamOperation[];
  notes: string[];
  skipped: string[];
  /** What the generated live-tool programs leave uncut, as CamTime states it for a mill: not costed, or estimated and costed. */
  notGenerated: string[];
  estimated: CamEstimate[];
}

/**
 * Lathe programs generated before cam-turn-5 (cad-engine cam/turning.py) are not a time to cost by: before cam-turn-2 their cutting data
 * was assumed and their facing was timed at the spindle limit (nc-time-1 took a G96 move's speed at its end); before cam-turn-4 they hold
 * none of the live tools' work (holes off the axis, slots, flats), so a part with any would be costed short; before cam-turn-5 each end
 * was faced to the centre with its bore already open, a bore was cut short where the outside is split between the ops, and grooves,
 * turned threads and knurls were left out. They stay on the part until
 * it is generated again (its CAM tab does that by itself), and are named.
 */
export const SUPERSEDED_LATHE_PLANNERS: ReadonlySet<string> = new Set(['cam-turn-1', 'cam-turn-2', 'cam-turn-3', 'cam-turn-4']);
const supersededLathe = (r: StoredNcProgram): boolean =>
  isGeneratedProgram(r.file_name) && SUPERSEDED_LATHE_PLANNERS.has(String(r.result?.generated?.version ?? ''));

/** The part's time by its lathe programs, or null when it has none to cost by. The same choice of programs as camTimeOf for mills. */
export function latheCamTimeOf(rows: readonly StoredNcProgram[]): LatheCamTime | null {
  const lathe = rows.filter((r) => r.kind === 'lathe' && r.result && seconds(r.result.total_s) > 0);
  const uploaded = lathe.filter((r) => !isGeneratedProgram(r.file_name));
  const usable = uploaded.filter((r) => r.result?.complete !== false);
  const skipped = uploaded.filter((r) => r.result?.complete === false).map((r) => r.file_name);
  const chosen = usable.length > 0 ? usable : lathe.filter((r) => isGeneratedProgram(r.file_name) && !supersededLathe(r));
  if (chosen.length === 0) return null;
  const minutes: Partial<Record<LatheCamLine, number>> = {};
  const add = (line: LatheCamLine, sec: number) => { minutes[line] = (minutes[line] ?? 0) + sec / 60; };
  const operations: LatheCamOperation[] = [];
  const notes: string[] = [];
  for (const p of [...chosen].sort((a, b) => a.file_name.localeCompare(b.file_name))) {
    const result = p.result;
    if (!result) continue;
    let inOps = 0;
    let first: LatheCamLine | null = null;
    const liveTool = LIVE_TOOL_PROGRAM.test(result.generated?.setup ?? '');
    for (const [place, o] of (result.operations ?? []).entries()) {
      const name = (o.label ?? '').trim() || (o.tool ? `Tool ${o.tool}` : 'Operation');
      const line = latheLineOf(name, liveTool);
      const timeSec = seconds(o.total_s);
      inOps += timeSec;
      operations.push({ name, program: p.file_name, place, line, timeSec });
      if (line) {
        add(line, timeSec);
        first ??= line;
      } else if (timeSec > 0) notes.push(`${p.file_name}: "${name}" is no lathe line the cost has (its ${Math.round(timeSec)} s are not in the time)`);
    }
    // Time outside any operation (program start, end, the last retract) is the line of the program's first operation, the setup's start.
    const outside = Math.max(0, seconds(result.total_s) - inOps);
    if (outside > 0 && first) add(first, outside);
  }
  const generated = chosen.map((p) => p.result?.generated).filter((g) => g != null);
  return {
    source: usable.length > 0 ? 'uploaded' : 'generated',
    programs: chosen.map((p) => p.file_name).sort(),
    machineName: chosen[0]?.machine?.name ?? null,
    minutes,
    operations,
    notes: [...notes, ...(usable.length > 0 ? [] : [...new Set(generated.flatMap((g) => g.warnings ?? []))])],
    skipped,
    // One generation's programs each carry the same lists: read once.
    notGenerated: usable.length > 0 ? [] : [...(generated[0]?.notGenerated ?? [])],
    estimated: usable.length > 0 ? [] : estimatesOf(generated[0]?.estimated),
  };
}

/** The part's time by its lathe programs re-timed on one lathe (result.byMachine); null when a program has no time on it yet. */
export function latheCamTimeOn(rows: readonly StoredNcProgram[], machineId: string): LatheCamTime | null {
  const base = latheCamTimeOf(rows);
  if (!base) return null;
  const chosen = rows.filter((r) => r.kind === 'lathe' && base.programs.includes(r.file_name));
  const timed = chosen.flatMap((r) => {
    const t = r.result?.byMachine?.[machineId];
    return t && t.total_s > 0 ? [{ r, t }] : [];
  });
  if (timed.length !== chosen.length) return null;
  const on = latheCamTimeOf(timed.map(({ r, t }) => (
    { ...r, machine: { name: t.machineName }, result: { ...r.result, total_s: t.total_s, complete: t.complete, operations: t.operations } }
  )));
  if (on?.programs.join('\n') !== base.programs.join('\n')) return null;
  const held = timed.some(({ t }) => t.spindleHeld);
  return { ...on, skipped: base.skipped, notes: [...on.notes, ...(held ? [`spindle speeds above ${on.machineName ?? 'the lathe'}'s top speed are run at it, their feeds slowed in proportion`] : [])] };
}

/**
 * A turned part's generated programs as a lathe with no live-tool spindle and a mill after it run them (user decision 2026-12-11, the
 * lathe + mill route): the lathe's own ops timed on the lathe, and the LIVE TOOL programs (holes off the axis, their threads, slots,
 * flats: the engine plans them as a mill does, cam/turning.py live_tool_work) timed on the mill as a mill's setups. Each on its own
 * machine's time (result.byMachine), else on the programs' own machine with a note. Null when the part has no generated program for
 * each machine: nothing off the axis to make, or the shop's own lathe programs are what it is costed by.
 */
export function latheAndMillCam(
  rows: readonly StoredNcProgram[], latheId: string | null, millId: string | null,
): { lathe: LatheCamTime; mill: CamTime } | null {
  if (latheCamTimeOf(rows)?.source !== 'generated') return null;
  const live = (r: StoredNcProgram) => r.kind === 'lathe' && isGeneratedProgram(r.file_name) && !supersededLathe(r)
    && LIVE_TOOL_PROGRAM.test(r.result?.generated?.setup ?? '');
  const turning = rows.filter((r) => !live(r));
  const milling = rows.filter(live).map((r): StoredNcProgram => ({ ...r, kind: 'mill' }));
  const latheOwn = latheCamTimeOf(turning);
  const millOwn = camTimeOf(milling);
  if (!latheOwn || !millOwn) return null;
  const lathe = (latheId ? latheCamTimeOn(turning, latheId) : null)
    ?? { ...latheOwn, notes: [...latheOwn.notes, `the lathe programs are not timed on this lathe: their time on ${latheOwn.machineName ?? 'their own lathe'} is used`] };
  const mill = (millId ? camTimeOn(milling, millId) : null)
    ?? { ...millOwn, notes: [`the programs of the work off the turning axis are not timed on this mill: their time on ${millOwn.machineName ?? 'their own machine'} is used`] };
  // One generation's lists, said once on the route: what is estimated is the mill's work, what is not generated is named on the lathe.
  return { lathe: { ...lathe, estimated: [] }, mill: { ...mill, notGenerated: [], notes: mill.notes.filter((n) => !lathe.notes.includes(n)) } };
}

