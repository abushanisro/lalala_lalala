// formula-registry: F-26
import type { MoldBaseReference, MoldComplexity } from '../plastic-reference';

const MM2_PER_SQ_IN = 645.16;

export interface MoldCavityLookup {
  complexity: MoldComplexity;
  faceCount: number;
  hoursPerSqIn: number;
  rowUpToSqIn: number;
}

export function moldCavityLookup(input: {
  faceCount: number | null;
  surfaceAreaMm2: number | null;
  ref: MoldBaseReference;
}): MoldCavityLookup | { missing: string[] } {
  const missing: string[] = [];
  if (!(input.faceCount != null && input.faceCount > 0))
    missing.push('the CAD face count (it decides the mold complexity)');
  if (!(input.surfaceAreaMm2 != null && input.surfaceAreaMm2 > 0))
    missing.push('the part surface area (CAD)');
  if (missing.length > 0) return { missing };
  const t = input.ref.complexityFaceThresholds;
  const faces = input.faceCount!;
  const complexity: MoldComplexity =
    faces <= t.simple ? 'Simple' : faces <= t.average ? 'Average' : 'Complex';
  const rows = input.ref.cavityHoursPerSqInByComplexity[complexity];
  const sqIn = input.surfaceAreaMm2! / MM2_PER_SQ_IN;
  const row = rows.find((r) => sqIn <= r.upToSqIn) ?? rows[rows.length - 1]!;
  return {
    complexity,
    faceCount: faces,
    hoursPerSqIn: row.hoursPerSqIn,
    rowUpToSqIn: row.upToSqIn,
  };
}
