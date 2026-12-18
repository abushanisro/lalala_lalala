export const GTOL_CATEGORIES = [
  'tolerance',
  'diamTolerance',
  'positionTolerance',
  'roughness',
  'roughnessRz',
  'bendAngleTolerance',
  'circularity',
  'concentricity',
  'cylindricity',
  'flatness',
  'parallelism',
  'perpendicularity',
  'profileOfSurface',
  'runout',
  'totalRunout',
  'straightness',
  'symmetry',
  'angularity',
] as const;
export type GtolCategory = (typeof GTOL_CATEGORIES)[number];

const SYMMETRIC: ReadonlySet<GtolCategory> = new Set(['tolerance', 'diamTolerance']);

export interface IsoToleranceRow {
  aboveMm: number;
  upToMm: number;
  umByGrade: ReadonlyMap<number, number>;
}

export interface CapabilityRow {
  process: string;
  category: string;
  system: 'IT' | 'literal';
  best: number;
  worst: number;
  heldFromMm?: number;
  tier?: { mm: number; validated: boolean };
}

type CompanyCapability = Pick<CapabilityRow, 'heldFromMm' | 'tier'>;

const inMm = (category: string): boolean =>
  category !== 'roughness' &&
  category !== 'roughnessRz' &&
  category !== 'bendAngleTolerance';

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function resolveIsoTable(
  rows: ReadonlyArray<Record<string, unknown>>,
): IsoToleranceRow[] {
  return rows
    .map((r) => {
      const umByGrade = new Map<number, number>();
      for (let g = 1; g <= 18; g++) {
        const v = num(r[`IT${g} (um)`]);
        if (v != null) umByGrade.set(g, v);
      }
      return {
        aboveMm: num(r['Above (mm)']) ?? NaN,
        upToMm: num(r['Up To And Including (mm)']) ?? NaN,
        umByGrade,
      };
    })
    .sort((a, b) => a.aboveMm - b.aboveMm);
}

export function resolveCompanyCapability(
  rows: ReadonlyArray<Record<string, unknown>> | null | undefined,
  location?: string | null,
): Map<string, CompanyCapability> {
  const here = (location ?? '').trim().toLowerCase();
  const out = new Map<string, CompanyCapability>();
  for (const r of rows ?? []) {
    const process = String(r['Process'] ?? '').trim(),
      mm = num(r['Held From (mm)']),
      validatedIn = r['Validated In'];
    if (!process || mm == null || !(mm > 0)) continue;
    out.set(
      process,
      Array.isArray(validatedIn)
        ? {
            ...out.get(process),
            tier: {
              mm,
              validated:
                here !== '' &&
                validatedIn.some((l) => String(l).trim().toLowerCase() === here),
            },
          }
        : { ...out.get(process), heldFromMm: mm },
    );
  }
  return out;
}

export function resolveCapabilityTable(
  rows: ReadonlyArray<Record<string, unknown>>,
  company: ReadonlyMap<string, CompanyCapability> = new Map(),
): CapabilityRow[] {
  const out: CapabilityRow[] = [];
  for (const r of rows) {
    const system = String(r['Capability System'] ?? '').trim();
    const best = num(r['Best Achievable']);
    const worst = num(r['Worst Achievable']);
    const category = String(r['GtolCategory'] ?? r['Gtol Category'] ?? '').trim();
    if (
      (system !== 'IT' && system !== 'literal') ||
      best == null ||
      worst == null ||
      !category
    )
      continue;
    const process = String(r['Process']).trim();
    out.push({
      process,
      category,
      system,
      best,
      worst,
      ...(inMm(category) ? company.get(process) : {}),
    });
  }
  return out;
}

export function requiredItGrade(
  bandMm: number,
  sizeMm: number,
  iso: readonly IsoToleranceRow[],
): number | null {
  const row =
    iso.find((r) => sizeMm > r.aboveMm && sizeMm <= r.upToMm) ??
    (sizeMm === 0 ? iso[0] : undefined);
  if (!row || !(bandMm > 0)) return null;
  let grade: number | null = null;
  for (const [g, um] of [...row.umByGrade].sort((a, b) => a[0] - b[0])) {
    if (um / 1000 <= bandMm + 1e-12) grade = g;
  }
  return grade;
}

export function itBandMm(
  grade: number,
  sizeMm: number,
  iso: readonly IsoToleranceRow[],
): number | null {
  const um = iso
    .find((r) => sizeMm > r.aboveMm && sizeMm <= r.upToMm)
    ?.umByGrade.get(grade);
  return um == null ? null : um / 1000;
}

export interface Requirement {
  category: GtolCategory;
  value: number;
}

type HoldResult =
  | { held: true; detail: string }
  | { held: false; detail: string }
  | { held: null; detail: string };

export function processHolds(
  process: string,
  req: Requirement,
  sizeMm: number | null,
  capability: readonly CapabilityRow[],
  iso: readonly IsoToleranceRow[],
): HoldResult {
  const row = capability.find(
    (c) => c.process === process && c.category === req.category,
  );
  if (!row)
    return {
      held: null,
      detail: `tblGtolProcessCapabilities has no ${process} ${req.category} row`,
    };
  if (row.heldFromMm != null) {
    const held = req.value >= row.heldFromMm;
    return {
      held,
      detail: `${req.category} ${req.value} mm is ${held ? 'no finer' : 'finer'} than the ${row.heldFromMm} mm ${process} holds by the company's rule`,
    };
  }
  const { tier } = row;
  if (!tier || req.value < tier.mm) return gradedHold(row, process, req, sizeMm, iso);
  if (tier.validated)
    return {
      held: true,
      detail: `${req.category} ${req.value} mm is no finer than the ${tier.mm} mm ${process} is validated to hold (ultra-precision tier)`,
    };
  const graded = gradedHold(row, process, req, sizeMm, iso);
  return graded.held === false
    ? {
        held: false,
        detail: `${graded.detail}; within the ${tier.mm} mm ultra-precision tier of ${process}, which is not validated for this location`,
      }
    : graded;
}

function gradedHold(
  row: CapabilityRow,
  process: string,
  req: Requirement,
  sizeMm: number | null,
  iso: readonly IsoToleranceRow[],
): HoldResult {
  if (row.system === 'literal') {
    return req.value >= row.best
      ? {
          held: true,
          detail: `${req.category} ${req.value} ≥ ${process} best ${row.best}`,
        }
      : {
          held: false,
          detail: `${req.category} ${req.value} finer than ${process} best ${row.best}`,
        };
  }
  if (sizeMm == null)
    return {
      held: null,
      detail: `${req.category}: no feature size to grade it by ISO 286`,
    };
  const band = SYMMETRIC.has(req.category) ? 2 * req.value : req.value;
  const grade = requiredItGrade(band, sizeMm, iso);
  if (grade == null)
    return {
      held: null,
      detail: `${req.category} ${req.value} mm at ${sizeMm} mm is outside ISO 286-1`,
    };
  return grade >= row.best
    ? {
        held: true,
        detail: `${req.category} ${req.value} mm at ${sizeMm} mm = IT${grade}; ${process} holds IT${row.best}`,
      }
    : {
        held: false,
        detail: `${req.category} ${req.value} mm at ${sizeMm} mm = IT${grade}; ${process} best is IT${row.best}`,
      };
}

export interface Achieved {
  category: GtolCategory;
  best: number;
  worst: number;
  unit: 'mm' | 'um' | 'deg';
  grade: { best: number; worst: number } | null;
}

const unitOf = (category: GtolCategory): Achieved['unit'] =>
  category === 'roughness' || category === 'roughnessRz'
    ? 'um'
    : category === 'bendAngleTolerance'
      ? 'deg'
      : 'mm';

export function processAchieves(
  process: string,
  category: GtolCategory,
  sizeMm: number | null,
  capability: readonly CapabilityRow[],
  iso: readonly IsoToleranceRow[],
): Achieved | null {
  const row = capability.find((c) => c.process === process && c.category === category);
  if (!row) return null;
  const finest = (best: number) =>
    row.heldFromMm ?? (row.tier?.validated ? Math.min(best, row.tier.mm) : best);
  if (row.system === 'literal')
    return {
      category,
      best: finest(row.best),
      worst: row.worst,
      unit: unitOf(category),
      grade: null,
    };
  if (sizeMm == null) return null;
  const sizes =
    iso.find((r) => sizeMm > r.aboveMm && sizeMm <= r.upToMm) ??
    (sizeMm === 0 ? iso[0] : undefined);
  const bestUm = sizes?.umByGrade.get(Math.round(row.best));
  const worstUm = sizes?.umByGrade.get(Math.round(row.worst));
  if (bestUm == null || worstUm == null) return null;
  const value = (um: number) => (SYMMETRIC.has(category) ? um / 2000 : um / 1000);
  return {
    category,
    best: finest(value(bestUm)),
    worst: value(worstUm),
    unit: 'mm',
    grade: { best: row.best, worst: row.worst },
  };
}
