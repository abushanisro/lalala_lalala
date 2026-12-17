/**
 * A milled part's planned sides as a mill runs them: in its setups, one program a setup. Pure: the rows and the engine's answer are
 * read by the caller (NcProgramService).
 *
 * Three things, each with one owner:
 *   - the plan: the toolpaths of each side the part is cut from, one generated program a side, the same for every machine (cad-engine
 *     cam/generate.py; kept as the part's generated programs);
 *   - the setups: which sides one clamping on a machine reaches, from the machine's own axes (setup-axis-rule.ts planSetups);
 *   - the setup program: all the operations of a setup's sides as one program, by stage then by tool, with the table's turns between
 *     sides (cad-engine cam/setup_program.py). Its time is the machine time: the cost lines and the CAM tab read the same figures.
 *
 * So a part is planned once and timed on each machine it is priced on in that machine's own setups (user decisions 2026-12-17).
 */
import { planSetups, type SetupApproach } from '../machining/setup-axis-rule';

import { camTimeOf, GENERATED_PREFIX, type CamApproach, type MachineTiming, type SetupProgramTiming, type StoredNcOperation, type StoredNcProgram } from './cam-time';

/** What of a mill decides its setups: its class and, on a 5 axis mill, the tilt its record states. */
export interface MillSetupAxes { machineClass: string | null; maxTiltDeg: number | null }

/** A machine record's axes, read as its rate reads them (machine-selection/selector.ts: specs.max_tilt_angle_deg). */
export function millAxesOf(record: { machine_class?: string | null; specs?: Record<string, unknown> | null }): MillSetupAxes {
  const raw = record.specs?.max_tilt_angle_deg;
  const tilt = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return { machineClass: record.machine_class ?? null, maxTiltDeg: Number.isFinite(tilt) ? tilt : null };
}

/** The part's planned sides: its generated programs in the order they are planned, each with the side it cuts from. */
export interface PlannedSides<P extends StoredNcProgram> { rows: P[]; approaches: CamApproach[] }

/**
 * The programs a mill runs in setups: those the part is costed by (camTimeOf), when they are the sides planned from its 3D model and
 * every one states the side it cuts from. Null otherwise: the shop's own programs are run as they are written, a plan kept before the
 * sides were stated says nothing of setups, and a drawing's programs are not written in the model's coordinates.
 */
export function plannedSides<P extends StoredNcProgram>(rows: readonly P[]): PlannedSides<P> | null {
  const base = camTimeOf(rows);
  if (base?.source !== 'generated' || base.approaches.length === 0 || base.approaches.length !== base.programs.length) return null;
  if (!base.programs.every((name) => name.startsWith(GENERATED_PREFIX))) return null;
  const mill = rows.filter((r) => r.kind === 'mill');
  const sides = base.programs.flatMap((name) => { const row = mill.find((r) => r.file_name === name); return row ? [row] : []; });
  return sides.length === base.programs.length ? { rows: sides, approaches: base.approaches } : null;
}

/**
 * The sides each of a mill's setups holds, as places among the part's planned sides: the machine's setup plan (planSetups), in the
 * order the setups are run. A machine the setup rule does not rank (a router, a mill-turn) and a plan that does not hold every side
 * once run each side as a setup of its own: nothing is combined on a guess.
 */
export function camSetupGroups(approaches: readonly SetupApproach[], axes: MillSetupAxes, toleranceDeg: number): number[][] {
  const each = approaches.map((_, at) => [at]);
  const plan = planSetups(approaches, axes.machineClass ?? '', toleranceDeg, { maxTiltDeg: axes.maxTiltDeg });
  if (!plan) return each;
  const groups = plan.setups.map((s) => [...s.planes]);
  const held = groups.flat().sort((a, b) => a - b);
  return held.length === approaches.length && held.every((at, i) => at === i) ? groups : each;
}

/** One machine's setups as the engine answers them (cad-engine POST /cam/setup-times): each with its sides, its run order and its time. */
export interface EngineSetupTimes {
  setups?: {
    name?: string;
    sides?: { index?: number }[];
    /** In run order, one for each operation the program's time lists: the side (its place among the programs sent) and the place in it. */
    operations?: { side?: number; index?: number }[];
    times?: Record<string, unknown> & { total_s?: number; complete?: boolean; warnings?: { code?: string }[]; operations?: StoredNcOperation[] };
  }[];
}

const seconds = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Each planned side's time on a machine, from the engine's answer for the machine's setups: a side's operations with the time each
 * takes in its setup's program (its tool change when the tool is not already in the spindle, the table's turn when the side changes).
 * A setup's time outside any operation is its first side's. The setup's own program timing is kept with its first side.
 * Null when the answer does not account for every operation of every side once: it is then no time to cost by.
 */
export function sideTimings(
  sides: readonly { fileName: string; operations: number }[], answer: EngineSetupTimes, machine: { fingerprint: string; name: string },
): MachineTiming[] | null {
  const setups = answer.setups ?? [];
  const out: (MachineTiming | null)[] = sides.map(() => null);
  const taken = sides.map((s) => new Array<StoredNcOperation | null>(s.operations).fill(null));
  for (const [k, setup] of setups.entries()) {
    const times = setup.times;
    const held = (setup.sides ?? []).map((s) => Number(s.index));
    const run = setup.operations ?? [];
    const timed = times?.operations ?? [];
    if (!times || held.length === 0 || run.length !== timed.length || held.some((at) => !Number.isInteger(at) || at < 0 || at >= sides.length || out[at])) return null;
    const complete = times.complete !== false;
    const spindleHeld = (Array.isArray(times.warnings) ? times.warnings : []).some((w) => w.code === 'spindle_limit');
    for (const at of held) {
      out[at] = { fingerprint: machine.fingerprint, machineName: machine.name, total_s: 0, complete, spindleHeld, operations: [], setup: { number: k + 1, of: setups.length } };
    }
    for (const [r, from] of run.entries()) {
      const at = Number(from.side);
      const place = Number(from.index);
      const o = timed[r];
      if (!o || !held.includes(at) || !Number.isInteger(place) || place < 0 || place >= (taken[at]?.length ?? 0) || taken[at]![place]) return null;
      taken[at]![place] = { label: o.label ?? null, tool: o.tool ?? null, total_s: o.total_s ?? null, cutting_s: o.cutting_s ?? null, holes: o.holes ?? null };
    }
    const first = held[0]!;
    const head = out[first]!;
    const { machine: _machine, ...kept } = times as Record<string, unknown>;
    const program: SetupProgramTiming = {
      name: String(setup.name ?? `SETUP ${String(k + 1)} OF ${String(setups.length)}`),
      sides: held.map((at) => sides[at]!.fileName),
      run: run.map((from) => [held.indexOf(Number(from.side)), Number(from.index)]),
      times: kept,
    };
    head.setup = { number: k + 1, of: setups.length, program };
    // What the program takes outside any operation (its start and end) is the setup's first side's.
    head.total_s += Math.max(0, seconds(times.total_s) - timed.reduce((sum, o) => sum + seconds(o.total_s), 0));
  }
  for (const [at, timing] of out.entries()) {
    const operations = taken[at]!;
    if (!timing || operations.some((o) => o === null)) return null;
    timing.operations = operations as StoredNcOperation[];
    timing.total_s = Number((timing.total_s + timing.operations.reduce((sum, o) => sum + seconds(o.total_s), 0)).toFixed(3));
  }
  return out as MachineTiming[];
}

/** One setup of the part on a machine, as the CAM tab lists it: its program's time as the engine gave it, and the sides it is written from. */
export interface CamSetupOnMachine {
  number: number;
  of: number;
  name: string;
  /** The side programs it is written from, in the order they are planned. */
  sides: StoredNcProgram[];
  /** For each operation in the order it runs: the side (its place in `sides`) and the place in that side's own program it comes from. */
  run: [number, number][];
  times: Record<string, unknown>;
}

/**
 * The part's setups on one machine, in the order they are run, from what is kept with its planned sides (result.byMachine). Null when
 * its sides are not all timed in setups on that machine as it is now: the caller says so, and nothing is put together from part of them.
 */
export function camSetupsOn(rows: readonly StoredNcProgram[], machineId: string, fingerprintOf: (sides: PlannedSides<StoredNcProgram>) => string): CamSetupOnMachine[] | null {
  const planned = plannedSides(rows);
  if (!planned) return null;
  const fingerprint = fingerprintOf(planned);
  const timed = planned.rows.map((row) => row.result?.byMachine?.[machineId]);
  if (timed.some((t) => t?.fingerprint !== fingerprint || !t.setup)) return null;
  const byFile = new Map(planned.rows.map((row) => [row.file_name, row]));
  const setups = timed.flatMap((t): CamSetupOnMachine[] => {
    const program = t?.setup?.program;
    if (!t?.setup || !program) return [];
    const sides = program.sides.flatMap((file) => { const row = byFile.get(file); return row ? [row] : []; });
    return sides.length === program.sides.length ? [{ number: t.setup.number, of: t.setup.of, name: program.name, sides, run: program.run, times: program.times }] : [];
  }).sort((a, b) => a.number - b.number);
  const of = setups[0]?.of ?? 0;
  const whole = setups.length === of && setups.every((s, i) => s.number === i + 1) && setups.reduce((n, s) => n + s.sides.length, 0) === planned.rows.length;
  return whole && of > 0 ? setups : null;
}

/** A planned side's name: its program's without the number it was planned under ("SETUP 7 - INDEXED, TILTED 90.0 DEG" is "INDEXED, TILTED 90.0 DEG"). */
export function workPlaneOf(side: StoredNcProgram): string {
  const title = side.result?.generated?.setup ?? side.file_name;
  return title.replace(/^SETUP \d+\s*-\s*/i, '').trim() || title;
}

/**
 * A setup's program as the app shows one program: the engine's time of it, each operation naming the side it is cut on, and what its
 * sides' plan says of it (`generated`: the tools of all its sides by their number, what each operation is in the order it runs, what
 * the plan assumed and left uncut). Nothing is timed or added up here.
 */
export function setupResultOf(setup: CamSetupOnMachine): Record<string, unknown> {
  const plans = setup.sides.map((side) => side.result?.generated as Record<string, unknown> | null | undefined).filter((g) => g != null);
  const first = plans[0];
  const unique = (key: string): string[] => [...new Set(plans.flatMap((g) => (Array.isArray(g[key]) ? (g[key] as unknown[]).map(String) : [])))];
  const tools = new Map<string, Record<string, unknown>>();
  for (const g of plans) {
    for (const tool of (Array.isArray(g.tools) ? g.tools : []) as Record<string, unknown>[]) {
      const number = String(tool.number);
      if (tool.number != null && !tools.has(number)) tools.set(number, tool);
    }
  }
  const timed = (Array.isArray(setup.times.operations) ? setup.times.operations : []) as Record<string, unknown>[];
  const from = (r: number) => { const [side, place] = setup.run[r] ?? [-1, -1]; return { side: setup.sides[side], place }; };
  return {
    ...setup.times,
    operations: timed.map((o, r) => { const { side } = from(r); return side ? { ...o, side: workPlaneOf(side) } : o; }),
    ...(first ? {
      generated: {
        ...first,
        setup: setup.name, frame: 'setup', setupIndex: setup.number, setups: setup.of, sides: setup.sides.length,
        tools: [...tools.values()].sort((a, b) => Number(a.number) - Number(b.number)),
        assumptions: unique('assumptions'), warnings: unique('warnings'),
        operations: timed.map((_, r) => { const { side, place } = from(r); return side?.result?.generated?.operations?.[place] ?? null; }),
      },
    } : {}),
  };
}
