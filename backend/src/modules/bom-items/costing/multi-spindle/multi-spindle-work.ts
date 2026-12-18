import type { Slide, StationOp } from './multi-spindle-stations';
import type { PhysicsGap, ProcessLineCost } from '../../dto/cost-breakdown.dto';

export const IN_CYCLE_SLIDE: Readonly<Record<string, Slide>> = {
  'Rough Turning': 'od',
  'Finish Turning': 'od',
  Parting: 'od',
  Reaming: 'end',
  'Rotary Broaching': 'end',
  'Thread Turning': 'od',
  Knurling: 'od',
};

export const REPLACED_LINES: ReadonlySet<string> = new Set([
  'Drilling',
  'Tapping',
  'Index Transfer',
  'Secondary Setup (Rechuck)',
]);

export interface WorkOp extends StationOp {
  splitBy?: {
    feature: 'Ring' | 'SimpleHole';
    operation: 'Rough Turning' | 'Drilling';
    ratio: number;
    what: string;
  };
}

export interface HoleGroupWork {
  diameterMm: number;
  depthMm: number | null;
  endCount: number;
  endSec: number;
  liveCount: number;
  liveSec: number;
  missing: readonly string[];
}

export interface ThreadGroupWork {
  size: string;
  endCount: number;
  endSec: number;
  liveCount: number;
  liveSec: number;
  missing: readonly string[];
}

export interface MultiSpindleWorkInput {
  lines: readonly ProcessLineCost[];
  liveMilling: readonly string[];
  holes: readonly HoleGroupWork[];
  threads: readonly ThreadGroupWork[];
  partLengthMm: number;
  partVolumeMm3: number;
  turned: readonly { diameterMm: number; lengthMm: number }[];
  barSectionAreaMm2: number;
  stockLengthMm: number;
}

export interface MultiSpindleWorkResult {
  ops: WorkOp[];
  offMachine: ProcessLineCost[];
  gaps: { process: string; reason: string }[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const reasonOf = (g: PhysicsGap): string => ('reason' in g ? g.reason : g.requiredAction);

export function ringRemovalRatio(
  input: Pick<
    MultiSpindleWorkInput,
    'barSectionAreaMm2' | 'stockLengthMm' | 'partVolumeMm3' | 'turned'
  >,
): number {
  const removed = input.barSectionAreaMm2 * input.stockLengthMm - input.partVolumeMm3;
  const ring = input.turned.reduce(
    (sum, c) =>
      sum +
      Math.max(0, input.barSectionAreaMm2 - (Math.PI / 4) * c.diameterMm ** 2) *
        c.lengthMm,
    0,
  );
  return removed > 0 ? Math.min(1, ring / removed) : 0;
}

export function multiSpindleWork(input: MultiSpindleWorkInput): MultiSpindleWorkResult {
  const ops: WorkOp[] = [];
  const offMachine: ProcessLineCost[] = [];
  const gaps: { process: string; reason: string }[] = [];
  const ring = ringRemovalRatio(input);
  for (const line of input.lines) {
    if (REPLACED_LINES.has(line.process)) {
      if (line.process === 'Drilling' && input.holes.length === 0 && line.physicsGap)
        gaps.push({ process: line.process, reason: reasonOf(line.physicsGap) });
      continue;
    }
    const slide =
      IN_CYCLE_SLIDE[line.process] ??
      (input.liveMilling.includes(line.process) ? 'live' : undefined);
    if (!slide) {
      offMachine.push(line);
      continue;
    }
    if (line.physicsGap)
      gaps.push({ process: line.process, reason: reasonOf(line.physicsGap) });
    if (!(line.cycleTimeMin > 0)) continue;
    ops.push({
      name: line.process,
      seconds: line.cycleTimeMin * 60,
      slide,
      ...(line.process === 'Parting' ? { parting: true } : {}),
      ...(line.process === 'Rough Turning'
        ? {
            splitBy: {
              feature: 'Ring' as const,
              operation: 'Rough Turning' as const,
              ratio: ring,
              what: 'ring removed volume / total removed volume',
            },
          }
        : {}),
    });
  }
  for (const h of input.holes) {
    const name = `Ø${h.diameterMm} mm`;
    if (h.missing.length)
      gaps.push({
        process: `Drilling ${name}`,
        reason: `Not priced — missing real input: ${h.missing.join('; ')}.`,
      });
    if (h.endSec > 0) {
      const ratio =
        h.depthMm != null && input.partLengthMm > 0 ? h.depthMm / input.partLengthMm : 0;
      ops.push({
        name: `Drilling ${name} x ${h.endCount}`,
        seconds: h.endSec,
        slide: 'end',
        splitBy: {
          feature: 'SimpleHole',
          operation: 'Drilling',
          ratio,
          what: `hole length ${r1(h.depthMm ?? 0)} mm / part length ${r1(input.partLengthMm)} mm`,
        },
      });
    }
    if (h.liveSec > 0)
      ops.push({
        name: `Live-tool drilling ${name} x ${h.liveCount}`,
        seconds: h.liveSec,
        slide: 'live',
      });
  }
  for (const t of input.threads) {
    if (t.missing.length)
      gaps.push({
        process: `Tapping ${t.size}`,
        reason: `Not priced — missing real input: ${t.missing.join('; ')}.`,
      });
    if (t.endSec > 0)
      ops.push({
        name: `Tapping ${t.size} x ${t.endCount}`,
        seconds: t.endSec,
        slide: 'end',
      });
    if (t.liveSec > 0)
      ops.push({
        name: `Live-tool tapping ${t.size} x ${t.liveCount}`,
        seconds: t.liveSec,
        slide: 'live',
      });
  }
  return { ops, offMachine, gaps };
}
