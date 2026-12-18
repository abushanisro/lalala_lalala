import {
  clampingsOnMill,
  type MillAxes,
  type PartSetup,
  type SetupApproach,
} from '../setup-axis-rule';

import type { MachineSetupPlan } from '../../../dto/cost-breakdown.dto';

export interface LineSetups {
  count: number;
  basis: string;
}

export interface OccurrenceRef {
  featureId: string;
  occurrenceIndex: number;
}

interface BreakdownRow {
  featureIds?: readonly string[] | null;
  occurrenceRefs?: readonly OccurrenceRef[] | null;
}

export function lineMembers(
  rows: readonly BreakdownRow[] | null | undefined,
  occurrencesOf: (featureId: string) => number,
): OccurrenceRef[] {
  const seen = new Set<string>();
  const out: OccurrenceRef[] = [];
  const add = (featureId: string, occurrenceIndex: number) => {
    const key = `${featureId}#${occurrenceIndex}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ featureId, occurrenceIndex });
  };
  for (const row of rows ?? []) {
    const refs = row.occurrenceRefs ?? [];
    if (refs.length > 0) {
      for (const r of refs) add(r.featureId, r.occurrenceIndex);
      continue;
    }
    for (const featureId of row.featureIds ?? []) {
      for (let i = 0; i < occurrencesOf(featureId); i += 1) add(featureId, i);
    }
  }
  return out;
}

const MILLS: ReadonlySet<string> = new Set(['3_axis_mill', '4_axis_mill', '5_axis_mill']);

const turns = (machineClass: string): boolean =>
  /lathe|millturn|simultaneous_turning/.test(machineClass);

function unit(v: readonly number[] | null | undefined): [number, number, number] | null {
  if (!v || v.length !== 3 || !v.every(Number.isFinite)) return null;
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return n > 0 ? [v[0]! / n, v[1]! / n, v[2]! / n] : null;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

const TURNING_AXIS_ROUNDING_DEG = 0.1;

export function lineSetups(args: {
  members: readonly OccurrenceRef[];
  partSetups: readonly PartSetup[];
  machineClass: string;
  machineSetups: number | null;
  machineApproaches?: readonly SetupApproach[] | null;
  machineAxes?: MillAxes;
  turningAxis: readonly number[] | null;
  toleranceDeg: number;
}): LineSetups | null {
  const { members, machineClass, machineSetups, toleranceDeg } = args;
  if (members.length === 0) return null;
  const mine = new Set(members.map((m) => `${m.featureId}#${m.occurrenceIndex}`));
  const own =
    args.machineApproaches
      ?.map((a) => unit(a.axis))
      .filter((v): v is [number, number, number] => v !== null) ?? null;
  const sameLimit = Math.cos((toleranceDeg * Math.PI) / 180) - 1e-9;
  const onThisMachine = (axis: readonly number[]): boolean => {
    if (!own) return true;
    const v = unit(axis);
    return (
      v !== null && own.some((o) => v[0] * o[0] + v[1] * o[1] + v[2] * o[2] >= sameLimit)
    );
  };
  const approaches = args.partSetups.filter(
    (s) =>
      onThisMachine(s.axis) &&
      s.members.some(
        (m) => m.featureId !== null && mine.has(`${m.featureId}#${m.occurrenceIndex}`),
      ),
  );
  if (approaches.length === 0) return null;
  const within = (count: number): number =>
    machineSetups !== null && machineSetups > 0 ? Math.min(count, machineSetups) : count;

  if (MILLS.has(machineClass)) {
    const clampings = clampingsOnMill(
      approaches,
      machineClass,
      toleranceDeg,
      args.machineAxes,
    );
    return clampings
      ? { count: within(clampings.clampings), basis: clampings.basis }
      : null;
  }

  if (turns(machineClass)) {
    const line = unit(args.turningAxis);
    if (!line) return null;
    const alongLimit =
      Math.cos(((toleranceDeg + TURNING_AXIS_ROUNDING_DEG) * Math.PI) / 180) - 1e-9;
    const ends = new Set<number>();
    let across = 0;
    for (const approach of approaches) {
      const axis = unit(approach.axis);
      if (!axis) continue;
      const d = axis[0] * line[0] + axis[1] * line[1] + axis[2] * line[2];
      if (Math.abs(d) >= alongLimit) ends.add(Math.sign(d));
      else across += 1;
    }
    const liveTool =
      across > 0
        ? `${ends.size > 0 ? ', and' : 'Reached'} across the turning axis with the live tool, in the chucking the part is already in`
        : '';
    if (ends.size === 0) return { count: 1, basis: liveTool };
    const count = within(ends.size);
    const reached =
      ends.size === 2
        ? count === 2
          ? 'Reached from both ends of the part: one chucking for each end'
          : "Reached from both ends of the part in the machine's one setup: its second spindle takes the part over"
        : 'Reached from one end of the part: one chucking';
    return { count, basis: `${reached}${liveTool}` };
  }
  return null;
}

export function camLineSetups(
  programs: readonly string[] | null | undefined,
  plan: MachineSetupPlan | null | undefined,
): LineSetups | null {
  if (!programs?.length || plan?.from !== 'cam') return null;
  const mine = new Set(programs);
  const held = plan.setups.flatMap((setup, at) =>
    setup.programs.some((p) => mine.has(p)) ? [at + 1] : [],
  );
  if (held.length === 0) return null;
  const all = plan.setups.length;
  const which =
    held.length === all
      ? all === 1
        ? "the machine's one setup"
        : `each of the machine's ${String(all)} setups`
      : `${held.length === 1 ? 'setup' : 'setups'} ${held.join(', ')} of the machine's ${String(all)}`;
  return {
    count: held.length,
    basis: `Its CAM operations run in ${which}: the setups that hold the programs they are in`,
  };
}

export const setupsText = (count: number): string =>
  `${count} ${plural(count, 'setup', 'setups')}`;
