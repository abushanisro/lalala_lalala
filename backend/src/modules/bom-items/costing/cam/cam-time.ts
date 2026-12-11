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
  operations: { label?: string | null; tool?: string | null; total_s?: number | null; holes?: number | null }[];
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
    operations?: { label?: string | null; tool?: string | null; total_s?: number | null; holes?: number | null }[] | null;
    generated?: {
      version?: string | null; unreachedPct?: number | null; holes?: { drilled?: number; found?: number; tapped?: number } | null; warnings?: string[] | null;
      notGenerated?: string[] | null; estimated?: CamEstimate[] | null;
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
}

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
}

const TAP = /\bTAP|TAPPING|\bG84\b/i;
const DRILL = /\bSPOT\b|\bCENT(?:RE|ER)\b|DRILL|\bPECK\b/i;

export function lineOfOperation(label: string): CamLineKind {
  if (TAP.test(label)) return 'tap';
  if (DRILL.test(label)) return 'drill';
  return 'mill';
}

/** The generation's estimates that are usable: a known process and a time. */
function estimatesOf(list: readonly CamEstimate[] | null | undefined): CamEstimate[] {
  return (list ?? []).filter((e) => (e.process === 'mill' || e.process === 'edm') && Number.isFinite(e.minutes) && e.minutes >= 0)
    .map((e) => ({ what: String(e.what), minutes: e.minutes, process: e.process, basis: String(e.basis ?? '') }));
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

  const operations: CamOperation[] = [];
  let millSec = 0;
  let drillSec = 0;
  let tapSec = 0;
  for (const p of [...chosen].sort((a, b) => a.file_name.localeCompare(b.file_name))) {
    const result = p.result;
    if (!result) continue;
    let inOps = 0;
    for (const o of result.operations ?? []) {
      const name = (o.label ?? '').trim() || (o.tool ? `Tool ${o.tool}` : 'Operation');
      const line = lineOfOperation(name);
      const timeSec = seconds(o.total_s);
      inOps += timeSec;
      operations.push({ name, program: p.file_name, line, timeSec, holes: Math.max(0, Math.round(Number(o.holes) || 0)) });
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
    programs: chosen.map((p) => p.file_name).sort(),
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
  return {
    ...on,
    skipped: base.skipped,
    notes: [...on.notes, ...(held ? [`spindle speeds above ${on.machineName ?? 'the machine'}'s top speed are run at it, their feeds slowed in proportion`] : [])],
  };
}

// ── Lathes ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// A turned part's lathe programs (cad-engine cam/turning.py, or the shop's own) time its lathe lines the same way (user decision
// 2026-12-09, "CAM for every machine"): each operation of the program sets the line that makes the same work, on every lathe that turns
// the part, re-timed on that lathe. What the programs do not make (grooves, threads, knurls, the part-off, live-tool milling and cross
// holes) keeps its calculators.

/** The lathe lines a lathe program's operations time, by the line's catalog name in the turning engine. */
export type LatheCamLine = 'End Facing' | 'Rough Turning' | 'Finish Turning' | 'Drilling' | 'ID Turning';
export const LATHE_CAM_LINES: readonly LatheCamLine[] = ['End Facing', 'Rough Turning', 'Finish Turning', 'Drilling', 'ID Turning'];

/** The line an operation of a lathe program is, by its name (cam/turning.py: FACE, ROUGH OD, FINISH OD, DRILL Dn, ROUGH/FINISH BORE). */
export function latheLineOf(label: string): LatheCamLine | null {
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
}

/**
 * Lathe programs generated before cam-turn-2 (cad-engine cam/turning.py) are not a time to cost by: their cutting data was assumed and
 * their facing was timed at the spindle limit (nc-time-1 took a G96 move's speed at its end). They stay on the part until it is generated
 * again (its CAM tab does that by itself), and are named.
 */
export const SUPERSEDED_LATHE_PLANNERS: ReadonlySet<string> = new Set(['cam-turn-1']);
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
    for (const o of result.operations ?? []) {
      const name = (o.label ?? '').trim() || (o.tool ? `Tool ${o.tool}` : 'Operation');
      const line = latheLineOf(name);
      const timeSec = seconds(o.total_s);
      inOps += timeSec;
      operations.push({ name, program: p.file_name, line, timeSec });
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
 * The programs drill and bore on the turning centreline only. A part with holes a live tool makes (cross, off the centreline) has them in
 * the Drilling line too: that line and ID Turning keep their calculators, so no hole is left out of the time.
 */
export function withoutHoleLines(cam: LatheCamTime, reason: string): LatheCamTime {
  const { Drilling: _drill, 'ID Turning': _bore, ...minutes } = cam.minutes;
  if (_drill == null && _bore == null) return cam;
  return { ...cam, minutes, notes: [...cam.notes, `Drilling and ID Turning keep their calculators: ${reason}`] };
}
