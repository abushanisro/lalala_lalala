import type { MaterialClass } from '../process/cost-machining-engine';

export interface MachiningMaterial {
  hb: number;
  cutCodeFamilies: readonly number[];
  tensileMpa?: number;
  hardnessFromFamilyRows?: boolean;
}

export const MACHINING_MATERIAL: Record<MaterialClass, MachiningMaterial> = {
  aluminum: { hb: 60, cutCodeFamilies: [30] },
  mild_steel: { hb: 125, cutCodeFamilies: [1, 2] },
  stainless: { hb: 275, cutCodeFamilies: [5] },
  copper_alloy: { hb: 100, cutCodeFamilies: [33] },
  titanium: { hb: Number.NaN, cutCodeFamilies: [23], tensileMpa: 950 },
  tool_steel: { hb: Number.NaN, cutCodeFamilies: [3] },
  plastic: { hb: Number.NaN, cutCodeFamilies: [51, 52], hardnessFromFamilyRows: true },
  gray_iron_ferritic: { hb: 180, cutCodeFamilies: [8] },
  gray_iron_pearlitic: { hb: 220, cutCodeFamilies: [8] },
  ductile_iron_ferritic: { hb: 160, cutCodeFamilies: [9] },
  ductile_iron_martensitic: { hb: 250, cutCodeFamilies: [9] },
  malleable_iron_ferritic: { hb: 230, cutCodeFamilies: [7] },
  malleable_iron_martensitic: { hb: 250, cutCodeFamilies: [7] },
  magnesium: { hb: 70, cutCodeFamilies: [30] },
  composite: { hb: 16, cutCodeFamilies: [60] },
};

type MaterialTarget = MachiningMaterial | number;

const targetHb = (t: MaterialTarget): number => (typeof t === 'number' ? t : t.hb);

function targetFor(rows: unknown[], t: MaterialTarget): number {
  if (
    typeof t !== 'number' &&
    t.hardnessFromFamilyRows &&
    !Number.isFinite(t.hb) &&
    rows.some((r) => rowCutCode(r) != null)
  ) {
    const own = tableHardnesses(rows).sort((a, b) => a - b);
    return own.length > 0 ? own[Math.floor(own.length / 2)]! : Number.NaN;
  }
  if (typeof t === 'number' || t.tensileMpa == null) return targetHb(t);
  const stated = rows
    .map((r) => (r as { hardness_system?: unknown }).hardness_system)
    .filter((v) => v != null);
  return stated.length > 0 && stated.every((v) => v === 'Tensile Strength')
    ? t.tensileMpa
    : targetHb(t);
}

function rowCutCode(row: any): number | null {
  const c = Number(
    row.MaterialCutCodeName ??
      row.material_cut_code ??
      row['Material Cut Code Name'] ??
      row.material_cut_code_name,
  );
  return Number.isFinite(c) ? c : null;
}

function familyRows<T>(rows: T[], t: MaterialTarget): T[] {
  if (typeof t === 'number' || !rows.some((r) => rowCutCode(r) != null)) return rows;
  return rows.filter((r) =>
    t.cutCodeFamilies.includes(Math.trunc(rowCutCode(r) ?? Number.NaN)),
  );
}

function rowHardness(row: any): number | null {
  const h = row.hardness ?? row.Hardness;
  return typeof h === 'number' && Number.isFinite(h) ? h : null;
}

function withinRange(values: number[], target: number): boolean {
  if (values.length === 0 || !Number.isFinite(target)) return false;
  return target >= Math.min(...values) && target <= Math.max(...values);
}

function tableHardnesses(rows: unknown[]): number[] {
  return rows.map(rowHardness).filter((h): h is number => h != null);
}

export function nearestByHardness<T>(allRows: T[], target: MaterialTarget): T | null {
  const rows = familyRows(allRows, target);
  const hb = targetFor(rows, target);
  if (!withinRange(tableHardnesses(rows), hb)) return null;
  return nearestHardnessRow(rows, hb);
}

function nearestHardnessRow<T>(rows: T[], targetHb: number): T | null {
  let best: T | null = null;
  let bestDist = Infinity;
  for (const r of rows) {
    const h = rowHardness(r);
    if (h == null) continue;
    const dist = Math.abs(h - targetHb);
    if (dist < bestDist) {
      best = r;
      bestDist = dist;
    }
  }
  return best;
}

function rowDiameter(row: any): number | null {
  const d = row.diameter_mm ?? row.DiameterMm ?? row['Diameter (mm)'];
  return typeof d === 'number' && Number.isFinite(d) ? d : null;
}

export function nearestByDiameterThenHardness<T>(
  rows: T[],
  diameterMm: number,
  target: MaterialTarget,
): T | null {
  const withDiam = familyRows(rows, target).filter((r) => rowDiameter(r) != null);
  if (withDiam.length === 0) return null;
  const diameters = [...new Set(withDiam.map((r) => rowDiameter(r)!))].sort(
    (a, b) => a - b,
  );
  if (!withinRange(diameters, diameterMm)) return null;
  const hb = targetFor(withDiam, target);
  if (!withinRange(tableHardnesses(withDiam), hb)) return null;
  const nearestDiam = diameters.reduce(
    (best, d) => (Math.abs(d - diameterMm) < Math.abs(best - diameterMm) ? d : best),
    diameters[0],
  );
  const atDiam = withDiam.filter((r) => rowDiameter(r) === nearestDiam);
  return nearestHardnessRow(atDiam, hb);
}

export function nearestByDiameterKey(
  byDiameter: Record<string, number> | undefined | null,
  diameterMm: number,
): number | null {
  return nearestDiameterEntry(byDiameter, diameterMm)?.value ?? null;
}

export function nearestDiameterEntry(
  byDiameter: Record<string, number> | undefined | null,
  diameterMm: number,
): { diameterMm: number; value: number } | null {
  if (!byDiameter) return null;
  const entries = Object.keys(byDiameter)
    .map((key) => ({ key, num: Number(key) }))
    .filter((e) => Number.isFinite(e.num));
  if (entries.length === 0) return null;
  if (
    !withinRange(
      entries.map((e) => e.num),
      diameterMm,
    )
  )
    return null;
  const nearest = entries.reduce(
    (best, e) =>
      Math.abs(e.num - diameterMm) < Math.abs(best.num - diameterMm) ? e : best,
    entries[0]!,
  );
  const v = byDiameter[nearest.key];
  return typeof v === 'number' && Number.isFinite(v)
    ? { diameterMm: nearest.num, value: v }
    : null;
}
