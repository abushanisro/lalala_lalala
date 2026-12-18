import type { SandReference } from './sand-reference';

const YIELD_VARIABLE: Readonly<Record<string, string>> = {
  'Gray Iron': 'materialYieldGray',
  'Ductile Iron': 'materialYieldDuctile',
  Steel: 'materialYieldSteel',
  'Stainless Steel': 'materialYieldSteel',
  Aluminum: 'materialYieldAluminum',
  Zinc: 'materialYieldZinc',
};

export function yieldVariableFor(materialType: string | null): string | null {
  return (materialType != null && YIELD_VARIABLE[materialType]) || null;
}

export function referenceYieldNote(
  ref: SandReference,
  materialType: string | null,
  designedYieldPct: number,
): string | null {
  const name = yieldVariableFor(materialType);
  const baseline = name ? ref.number(name) : null;
  if (name == null || baseline == null) return null;
  return `Metal yield: ${designedYieldPct.toFixed(1)} % from this casting's designed gating and risers; the plant's baseline for ${materialType} is ${baseline} % (${name}).`;
}
