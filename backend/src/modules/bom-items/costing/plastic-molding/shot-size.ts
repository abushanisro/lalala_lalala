// formula-registry: F-02, F-03
import type { RunnerSystem } from './clamp-force';
import type { PlasticReference } from './plastic-reference';

export const IM_RUNNER_SCRAP_PCT = 8;
const IM_HOT_RUNNER_SCRAP_PCT = 1;

export function shotWeightKgPerPart(netWeightKg: number, runner: RunnerSystem): number {
  const pct = runner === 'hot' ? IM_HOT_RUNNER_SCRAP_PCT : IM_RUNNER_SCRAP_PCT;
  return netWeightKg * (1 + pct / 100);
}

export function shotGppsGramsPerCavity(input: {
  shotWeightKg: number;
  meltDensityKgM3: number | null | undefined;
  reference: PlasticReference | null;
}): number | null {
  const { reference: ref, meltDensityKgM3: melt } = input;
  if (!ref || melt == null || !(melt > 0)) return null;
  return (
    input.shotWeightKg *
    1000 *
    (ref.cycleModel.gppsMeltDensityKgM3 / melt) *
    ref.shotSizeSafetyFactor
  );
}
