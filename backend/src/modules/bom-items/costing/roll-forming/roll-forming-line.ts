import { toleranceKey } from './roll-forming-stations';
import { machineValue, type SandMachine } from '../casting/sand/sand-machines';

import type { SandReference } from '../casting/sand/sand-reference';
import type { KitRow } from '../shared/calculators/route-kit';

export type LineRole = 'uncoiler' | 'flattener' | 'punch' | 'mill' | 'welder' | 'cutoff';
export const LINE_ORDER: readonly LineRole[] = [
  'uncoiler',
  'flattener',
  'punch',
  'mill',
  'welder',
  'cutoff',
];
export const PRESS_ROLES: ReadonlySet<LineRole> = new Set(['punch', 'cutoff']);

export function machineSpeedCap(
  role: LineRole,
  m: SandMachine,
  feedMm: number,
  stationaryDieFactor: number,
): number | null {
  if (PRESS_ROLES.has(role)) {
    const spm = machineValue(m, 'strokes_per_minute');
    return spm != null && spm > 0 ? (spm * stationaryDieFactor * feedMm) / 60 : null;
  }
  const v = machineValue(m, 'max_line_speed_mm_per_s');
  return v != null && v > 0 ? v : null;
}

export interface LineMachine {
  process: string;
  machine: SandMachine;
}

export type Line = ReadonlyMap<LineRole, LineMachine>;

export interface SpeedCap {
  name: string;
  mmPerS: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function partLengthToleranceRow(ref: SandReference): {
  row: KitRow | null;
  system: string | null;
  tolerance: string | null;
} {
  const system = ref.text('cutOffMeasurementSystem');
  const tolerance = ref.text('partLengthTolerance');
  const row =
    system && tolerance
      ? (ref
          .table('partLengthToleranceThresholds')
          .find(
            (r) =>
              toleranceKey(r['Measurement System']) === toleranceKey(system) &&
              toleranceKey(r['Tolerance Name']) === toleranceKey(tolerance),
          ) ?? null)
      : null;
  return { row, system, tolerance };
}

export function flattening(
  ref: SandReference,
  thicknessMm: number,
  yieldMpa: number | null,
): { needed: boolean; reason: string } {
  const t = ref.number('coilFlatteningThickness');
  const y = ref.number('coilFlatteningYieldStrength');
  if (t != null && thicknessMm >= t)
    return {
      needed: true,
      reason: `the ${r2(thicknessMm)} mm coil is at or above coilFlatteningThickness ${t} mm (cross-bow)`,
    };
  if (y != null && yieldMpa != null && yieldMpa >= y)
    return {
      needed: true,
      reason: `the material's ${r2(yieldMpa)} MPa yield is at or above coilFlatteningYieldStrength ${y} MPa (longitudinal bow)`,
    };
  return {
    needed: false,
    reason: `the ${r2(thicknessMm)} mm coil is under coilFlatteningThickness ${t ?? '?'} mm and ${yieldMpa != null ? `its ${r2(yieldMpa)} MPa yield under coilFlatteningYieldStrength ${y ?? '?'} MPa` : 'the material has no yield strength on file'}`,
  };
}

export function machineCaps(line: Line): SpeedCap[] {
  return LINE_ORDER.flatMap((role) => {
    const lm = line.get(role);
    const v = lm ? machineValue(lm.machine, 'max_line_speed_mm_per_s') : null;
    return lm && v != null && v > 0
      ? [{ name: `${lm.process} ${lm.machine.name}`, mmPerS: v }]
      : [];
  });
}

export function slowestPress(
  line: Line,
): { process: string; machine: SandMachine; spm: number } | null {
  let best: { process: string; machine: SandMachine; spm: number } | null = null;
  for (const role of ['punch', 'cutoff'] as const) {
    const lm = line.get(role);
    const spm = lm ? machineValue(lm.machine, 'strokes_per_minute') : null;
    if (lm && spm != null && spm > 0 && (best == null || spm < best.spm))
      best = { process: lm.process, machine: lm.machine, spm };
  }
  return best;
}

export function limitingCap(caps: readonly SpeedCap[]): SpeedCap | null {
  return caps.reduce<SpeedCap | null>(
    (best, c) => (best == null || c.mmPerS < best.mmPerS - 1e-9 ? c : best),
    null,
  );
}
