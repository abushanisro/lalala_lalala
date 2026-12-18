import type { SandReference } from '../casting/sand/sand-reference';

export type UnitSystem = 'US' | 'metric';

export interface PreferredSize {
  sizeMm: number;
  label: string;
}

export interface AllowanceRule {
  percent: number;
  minMm: number;
  maxMm: number;
}

export function unitSystemFor(location: string): UnitSystem {
  return location === 'USA' ? 'US' : 'metric';
}

export function allowancePerSideMm(rule: AllowanceRule, outsideMm: number): number {
  return Math.min(rule.maxMm, Math.max(rule.minMm, (rule.percent / 100) * outsideMm));
}

export function preferredSizesOf(
  ref: SandReference,
  system: UnitSystem,
): PreferredSize[] {
  const rows = ref
    .table('tblPreferredSizes')
    .filter((r) => r.unitSystem === system && Number(r.sizeMm) > 0)
    .map((r) => ({
      sizeMm: Number(r.sizeMm),
      label: String(r.comment ?? `${Number(r.sizeMm)} mm`).trim(),
    }))
    .sort((a, b) => a.sizeMm - b.sizeMm);
  return rows.filter((s, i) => i === 0 || s.sizeMm !== rows[i - 1].sizeMm);
}

export function snapUp(
  sizes: readonly PreferredSize[],
  requiredMm: number,
): PreferredSize | null {
  return sizes.find((s) => s.sizeMm >= requiredMm - 1e-9) ?? null;
}

export function partingRingsOf(
  ref: SandReference,
): { diameterMm: number; ringWidthMm: number }[] {
  return ref
    .table('tblPartingRingWidth')
    .map((r) => ({
      diameterMm: Number(r.diameterMm),
      ringWidthMm: Number(r.ringWidthMm),
    }))
    .filter((r) => r.diameterMm > 0 && r.ringWidthMm > 0)
    .sort((a, b) => a.diameterMm - b.diameterMm);
}

export function partingWidthMm(
  rings: readonly { diameterMm: number; ringWidthMm: number }[],
  diameterMm: number,
): number | null {
  return (
    (rings.find((r) => r.diameterMm >= diameterMm - 1e-9) ?? rings.at(-1))?.ringWidthMm ??
    null
  );
}

export function barSectionAreaMm2(
  form: 'round' | 'hex' | 'square',
  sizeMm: number,
): number {
  if (form === 'hex') return (Math.sqrt(3) / 2) * sizeMm ** 2;
  if (form === 'square') return sizeMm ** 2;
  return (Math.PI / 4) * sizeMm ** 2;
}

export function circumscribedDiameterMm(
  form: 'round' | 'hex' | 'square',
  sizeMm: number,
): number {
  if (form === 'hex') return (2 * sizeMm) / Math.sqrt(3);
  if (form === 'square') return Math.SQRT2 * sizeMm;
  return sizeMm;
}
