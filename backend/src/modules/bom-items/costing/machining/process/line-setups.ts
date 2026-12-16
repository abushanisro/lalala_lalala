/**
 * How many times the part is held for the work of one cost line, and why.
 *
 * A route already states how many setups each of its machines takes for the whole part (CostSummaryDto.setupsByMachine: a mill's
 * clampings from the directions the part's features are approached from, a lathe's chuckings). This says the same of one line of the
 * route (Drilling, Slot Milling, Tapping): in how many of its machine's setups the features that line makes are reached.
 *
 * Read from what the analysis and the setup rule already hold, nothing else:
 *   - the feature instances the line's breakdown names (its rows' own instances, else every instance of the features they name);
 *   - the part's setups, each a direction the part is approached from with the instances reached in it (setup-axis-rule.ts partSetups,
 *     from the features' tool axes and the reference's own tolerance);
 *   - on a mill, how many clampings a mill of that class needs for those directions (setup-axis-rule.ts clampingsOnMill: each direction a
 *     clamping on 3 axes, indexed sides shared on 4, all but the held side on 5);
 *   - on a lathe, the two ends of the part: a feature approached along the turning axis is worked from the end it opens to, and a lathe
 *     works one end in a chucking. What is approached across the axis is cut with the live tool in the chucking the part is already in.
 *
 * A line none of whose features states how it is approached (a turned diameter, an edge, a face) has no count of its own: null. The page
 * then shows its machine's setups for the whole part, and nothing is guessed for the line.
 */
import { clampingsOnMill, type MillAxes, type PartSetup, type SetupApproach } from '../setup-axis-rule';

import type { MachineSetupPlan } from '../../../dto/cost-breakdown.dto';

export interface LineSetups {
  /** The setups of the line's machine in which its features are reached. */
  count: number;
  /** Why, in words: the directions or ends its features are reached from. */
  basis: string;
}

export interface OccurrenceRef { featureId: string; occurrenceIndex: number }

interface BreakdownRow { featureIds?: readonly string[] | null; occurrenceRefs?: readonly OccurrenceRef[] | null }

/**
 * The feature instances a line's breakdown names, each once: a row's own instances where it lists them, else every instance of the
 * features it names (`occurrencesOf` gives how many a feature has).
 */
export function lineMembers(rows: readonly BreakdownRow[] | null | undefined, occurrencesOf: (featureId: string) => number): OccurrenceRef[] {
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

/** A class that turns the part about its axis: the lathes, the mill-turn centre and the multi-spindle automatic. */
const turns = (machineClass: string): boolean => /lathe|millturn|simultaneous_turning/.test(machineClass);

function unit(v: readonly number[] | null | undefined): [number, number, number] | null {
  if (!v || v.length !== 3 || !v.every(Number.isFinite)) return null;
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return n > 0 ? [v[0]! / n, v[1]! / n, v[2]! / n] : null;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** The analysis stores the turning axis rounded: a direction this close to it is along it. */
const TURNING_AXIS_ROUNDING_DEG = 0.1;

export function lineSetups(args: {
  /** The feature instances the line makes (lineMembers). */
  members: readonly OccurrenceRef[];
  /** The part's setups with the instances reached in each (partSetups). */
  partSetups: readonly PartSetup[];
  /** The machine the line's work is done on: its host's class for an operation that runs on another line's machine. */
  machineClass: string;
  /** That machine's setups for the whole part on this route, when the route states them: a line never takes more. */
  machineSetups: number | null;
  /**
   * The directions that machine cuts along on this route, when the route is made on two machines: the others are the second machine's.
   * A line's row may name a feature some of whose instances the other machine makes; only the directions given here are this machine's.
   */
  machineApproaches?: readonly SetupApproach[] | null;
  /** What the machine's record states of its axes (a 5 axis mill's tilt): a mill's clampings are counted with it. */
  machineAxes?: MillAxes;
  /** The line the part is turned about, for a turned part. */
  turningAxis: readonly number[] | null;
  /** The angle within which two directions are one (setupAngleToleranceDeg). */
  toleranceDeg: number;
}): LineSetups | null {
  const { members, machineClass, machineSetups, toleranceDeg } = args;
  if (members.length === 0) return null;
  const mine = new Set(members.map((m) => `${m.featureId}#${m.occurrenceIndex}`));
  const own = args.machineApproaches?.map((a) => unit(a.axis)).filter((v): v is [number, number, number] => v !== null) ?? null;
  const sameLimit = Math.cos((toleranceDeg * Math.PI) / 180) - 1e-9;
  const onThisMachine = (axis: readonly number[]): boolean => {
    if (!own) return true;
    const v = unit(axis);
    return v !== null && own.some((o) => v[0] * o[0] + v[1] * o[1] + v[2] * o[2] >= sameLimit);
  };
  const approaches = args.partSetups.filter((s) => onThisMachine(s.axis)
    && s.members.some((m) => m.featureId !== null && mine.has(`${m.featureId}#${m.occurrenceIndex}`)));
  if (approaches.length === 0) return null;
  const within = (count: number): number => (machineSetups !== null && machineSetups > 0 ? Math.min(count, machineSetups) : count);

  if (MILLS.has(machineClass)) {
    const clampings = clampingsOnMill(approaches, machineClass, toleranceDeg, args.machineAxes);
    return clampings ? { count: within(clampings.clampings), basis: clampings.basis } : null;
  }

  if (turns(machineClass)) {
    const line = unit(args.turningAxis);
    if (!line) return null;
    // Along the turning axis: within the rule's tolerance of it, and what the stored axis's own rounding can add.
    const alongLimit = Math.cos(((toleranceDeg + TURNING_AXIS_ROUNDING_DEG) * Math.PI) / 180) - 1e-9;
    const ends = new Set<number>();
    let across = 0;
    for (const approach of approaches) {
      const axis = unit(approach.axis);
      if (!axis) continue;
      const d = axis[0] * line[0] + axis[1] * line[1] + axis[2] * line[2];
      if (Math.abs(d) >= alongLimit) ends.add(Math.sign(d)); else across += 1;
    }
    const liveTool = across > 0 ? `${ends.size > 0 ? ', and' : 'Reached'} across the turning axis with the live tool, in the chucking the part is already in` : '';
    if (ends.size === 0) return { count: 1, basis: liveTool };
    const count = within(ends.size);
    const reached = ends.size === 2
      ? count === 2
        ? 'Reached from both ends of the part: one chucking for each end'
        : 'Reached from both ends of the part in the machine\'s one setup: its second spindle takes the part over'
      : 'Reached from one end of the part: one chucking';
    return { count, basis: `${reached}${liveTool}` };
  }
  return null;
}

/**
 * The setups a line its CAM programs time is cut in: those of its machine's plan that hold the programs its operations are in (a
 * generated program cuts from one side, and a setup holds the programs of its sides). Null when the line is timed by no program, or the
 * plan was not made from the part's programs: its features are then asked (lineSetups).
 */
export function camLineSetups(programs: readonly string[] | null | undefined, plan: MachineSetupPlan | null | undefined): LineSetups | null {
  if (!programs?.length || plan?.from !== 'cam') return null;
  const mine = new Set(programs);
  const held = plan.setups.flatMap((setup, at) => (setup.programs.some((p) => mine.has(p)) ? [at + 1] : []));
  if (held.length === 0) return null;
  const all = plan.setups.length;
  const which = held.length === all
    ? (all === 1 ? 'the machine\'s one setup' : `each of the machine's ${String(all)} setups`)
    : `${held.length === 1 ? 'setup' : 'setups'} ${held.join(', ')} of the machine's ${String(all)}`;
  return { count: held.length, basis: `Its CAM operations run in ${which}: the setups that hold the programs they are in` };
}

/** "2 setups", "1 setup": a count in words. */
export const setupsText = (count: number): string => `${count} ${plural(count, 'setup', 'setups')}`;
