import { planSetups, type SetupApproach } from '../machining/setup-axis-rule';

import {
  camTimeOf,
  GENERATED_PREFIX,
  type CamApproach,
  type MachineTiming,
  type SetupProgramTiming,
  type StoredNcOperation,
  type StoredNcProgram,
} from './cam-time';

export interface MillSetupAxes {
  machineClass: string | null;
  maxTiltDeg: number | null;
}

export function millAxesOf(record: {
  machine_class?: string | null;
  specs?: Record<string, unknown> | null;
}): MillSetupAxes {
  const raw = record.specs?.max_tilt_angle_deg;
  const tilt =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : NaN;
  return {
    machineClass: record.machine_class ?? null,
    maxTiltDeg: Number.isFinite(tilt) ? tilt : null,
  };
}

export interface PlannedSides<P extends StoredNcProgram> {
  rows: P[];
  approaches: CamApproach[];
}

export function plannedSides<P extends StoredNcProgram>(
  rows: readonly P[],
): PlannedSides<P> | null {
  const base = camTimeOf(rows);
  if (
    base?.source !== 'generated' ||
    base.approaches.length === 0 ||
    base.approaches.length !== base.programs.length
  )
    return null;
  if (!base.programs.every((name) => name.startsWith(GENERATED_PREFIX))) return null;
  const mill = rows.filter((r) => r.kind === 'mill');
  const sides = base.programs.flatMap((name) => {
    const row = mill.find((r) => r.file_name === name);
    return row ? [row] : [];
  });
  return sides.length === base.programs.length
    ? { rows: sides, approaches: base.approaches }
    : null;
}

export function camSetupGroups(
  approaches: readonly SetupApproach[],
  axes: MillSetupAxes,
  toleranceDeg: number,
): number[][] {
  const each = approaches.map((_, at) => [at]);
  const plan = planSetups(approaches, axes.machineClass ?? '', toleranceDeg, {
    maxTiltDeg: axes.maxTiltDeg,
  });
  if (!plan) return each;
  const groups = plan.setups.map((s) => [...s.planes]);
  const held = groups.flat().sort((a, b) => a - b);
  return held.length === approaches.length && held.every((at, i) => at === i)
    ? groups
    : each;
}

export interface EngineSetupTimes {
  setups?: {
    name?: string;
    sides?: { index?: number }[];
    operations?: { side?: number; index?: number }[];
    times?: Record<string, unknown> & {
      total_s?: number;
      complete?: boolean;
      warnings?: { code?: string }[];
      operations?: StoredNcOperation[];
    };
  }[];
}

const seconds = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

export function sideTimings(
  sides: readonly { fileName: string; operations: number }[],
  answer: EngineSetupTimes,
  machine: { fingerprint: string; name: string },
): MachineTiming[] | null {
  const setups = answer.setups ?? [];
  const out: (MachineTiming | null)[] = sides.map(() => null);
  const taken = sides.map((s) =>
    new Array<StoredNcOperation | null>(s.operations).fill(null),
  );
  for (const [k, setup] of setups.entries()) {
    const times = setup.times;
    const held = (setup.sides ?? []).map((s) => Number(s.index));
    const run = setup.operations ?? [];
    const timed = times?.operations ?? [];
    if (
      !times ||
      held.length === 0 ||
      run.length !== timed.length ||
      held.some((at) => !Number.isInteger(at) || at < 0 || at >= sides.length || out[at])
    )
      return null;
    const complete = times.complete !== false;
    const spindleHeld = (Array.isArray(times.warnings) ? times.warnings : []).some(
      (w) => w.code === 'spindle_limit',
    );
    for (const at of held) {
      out[at] = {
        fingerprint: machine.fingerprint,
        machineName: machine.name,
        total_s: 0,
        complete,
        spindleHeld,
        operations: [],
        setup: { number: k + 1, of: setups.length },
      };
    }
    for (const [r, from] of run.entries()) {
      const at = Number(from.side);
      const place = Number(from.index);
      const o = timed[r];
      if (
        !o ||
        !held.includes(at) ||
        !Number.isInteger(place) ||
        place < 0 ||
        place >= (taken[at]?.length ?? 0) ||
        taken[at]![place]
      )
        return null;
      taken[at]![place] = {
        label: o.label ?? null,
        tool: o.tool ?? null,
        total_s: o.total_s ?? null,
        cutting_s: o.cutting_s ?? null,
        holes: o.holes ?? null,
      };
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
    head.total_s += Math.max(
      0,
      seconds(times.total_s) - timed.reduce((sum, o) => sum + seconds(o.total_s), 0),
    );
  }
  for (const [at, timing] of out.entries()) {
    const operations = taken[at]!;
    if (!timing || operations.some((o) => o === null)) return null;
    timing.operations = operations as StoredNcOperation[];
    timing.total_s = Number(
      (
        timing.total_s + timing.operations.reduce((sum, o) => sum + seconds(o.total_s), 0)
      ).toFixed(3),
    );
  }
  return out as MachineTiming[];
}

export interface CamSetupOnMachine {
  number: number;
  of: number;
  name: string;
  sides: StoredNcProgram[];
  run: [number, number][];
  times: Record<string, unknown>;
}

export function camSetupsOn(
  rows: readonly StoredNcProgram[],
  machineId: string,
  fingerprintOf: (sides: PlannedSides<StoredNcProgram>) => string,
): CamSetupOnMachine[] | null {
  const planned = plannedSides(rows);
  if (!planned) return null;
  const fingerprint = fingerprintOf(planned);
  const timed = planned.rows.map((row) => row.result?.byMachine?.[machineId]);
  if (timed.some((t) => t?.fingerprint !== fingerprint || !t.setup)) return null;
  const byFile = new Map(planned.rows.map((row) => [row.file_name, row]));
  const setups = timed
    .flatMap((t): CamSetupOnMachine[] => {
      const program = t?.setup?.program;
      if (!t?.setup || !program) return [];
      const sides = program.sides.flatMap((file) => {
        const row = byFile.get(file);
        return row ? [row] : [];
      });
      return sides.length === program.sides.length
        ? [
            {
              number: t.setup.number,
              of: t.setup.of,
              name: program.name,
              sides,
              run: program.run,
              times: program.times,
            },
          ]
        : [];
    })
    .sort((a, b) => a.number - b.number);
  const of = setups[0]?.of ?? 0;
  const whole =
    setups.length === of &&
    setups.every((s, i) => s.number === i + 1) &&
    setups.reduce((n, s) => n + s.sides.length, 0) === planned.rows.length;
  return whole && of > 0 ? setups : null;
}

export function workPlaneOf(side: StoredNcProgram): string {
  const title = side.result?.generated?.setup ?? side.file_name;
  return title.replace(/^SETUP \d+\s*-\s*/i, '').trim() || title;
}

export function setupResultOf(setup: CamSetupOnMachine): Record<string, unknown> {
  const plans = setup.sides
    .map((side) => side.result?.generated as Record<string, unknown> | null | undefined)
    .filter((g) => g != null);
  const first = plans[0];
  const unique = (key: string): string[] => [
    ...new Set(
      plans.flatMap((g) =>
        Array.isArray(g[key]) ? (g[key] as unknown[]).map(String) : [],
      ),
    ),
  ];
  const tools = new Map<string, Record<string, unknown>>();
  for (const g of plans) {
    for (const tool of (Array.isArray(g.tools) ? g.tools : []) as Record<
      string,
      unknown
    >[]) {
      const number = String(tool.number);
      if (tool.number != null && !tools.has(number)) tools.set(number, tool);
    }
  }
  const timed = (
    Array.isArray(setup.times.operations) ? setup.times.operations : []
  ) as Record<string, unknown>[];
  const from = (r: number) => {
    const [side, place] = setup.run[r] ?? [-1, -1];
    return { side: setup.sides[side], place };
  };
  return {
    ...setup.times,
    operations: timed.map((o, r) => {
      const { side } = from(r);
      return side ? { ...o, side: workPlaneOf(side) } : o;
    }),
    ...(first
      ? {
          generated: {
            ...first,
            setup: setup.name,
            frame: 'setup',
            setupIndex: setup.number,
            setups: setup.of,
            sides: setup.sides.length,
            tools: [...tools.values()].sort(
              (a, b) => Number(a.number) - Number(b.number),
            ),
            assumptions: unique('assumptions'),
            warnings: unique('warnings'),
            operations: timed.map((_, r) => {
              const { side, place } = from(r);
              return side?.result?.generated?.operations?.[place] ?? null;
            }),
          },
        }
      : {}),
  };
}
