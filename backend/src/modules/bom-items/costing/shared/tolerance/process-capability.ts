// Can a process hold a feature's required tolerance? Pure; every domain uses it.
//
// Data (both staged from memory/, never constants here):
//   tblGtolProcessCapabilities  memory/Machining/lookup (migration 747): per
//     process and GD&T category, Capability System 'IT' (grade) or 'literal'
//     (a value in the category's own unit: um for roughness, mm otherwise),
//     with Best Achievable (finest the process holds).
//   iso286_standard_tolerances  memory/Standards/lookup (migration 880):
//     ISO 286-1 standard tolerance (um) per IT grade and nominal size range.
//
// Requirement values:
//   tolerance, diamTolerance          symmetric +/- value (mm); the tolerance
//                                     band ISO 286 grades is twice it.
//   every geometric tolerance         the tolerance zone width (mm), as on a
//   (flatness, positionTolerance ...) feature control frame.
//   roughness (Ra), roughnessRz       um.
//   bendAngleTolerance                degrees (compared only with literal rows).
// A requirement is held when it is no finer than the process's Best Achievable.
//
// The company's own rule sits on top of the reference (company_tolerance_capability, migration 1195; the project owner's rule of 2026-12-03:
// "up to 10 to 5 micron is possible on a VMC and in turning; finer than 5 goes to grinding"). For the processes it names (the operations of
// a machining centre and a lathe) it is the answer for a requirement in mm, in place of the grade: held from that many mm, not held finer,
// whatever the feature's size. It says nothing of a roughness or a bend angle, and nothing of a process it does not name.
//
// The same table holds an ultra-precision tier (the project owner's decision of 2026-12-03: "+/-0.002 mm, conditional on validated
// capability; do not assume every grinder can achieve it"): a row that names where it is validated ("Validated In") applies at those
// locations only, on top of the reference and never in place of it. Where it is not validated the reference stands, and a requirement the
// tier would hold says so, so it is reviewed as a matter of validation and not of a missing process.

export const GTOL_CATEGORIES = [
  'tolerance', 'diamTolerance', 'positionTolerance', 'roughness', 'roughnessRz', 'bendAngleTolerance',
  'circularity', 'concentricity', 'cylindricity', 'flatness', 'parallelism', 'perpendicularity',
  'profileOfSurface', 'runout', 'totalRunout', 'straightness', 'symmetry', 'angularity',
] as const;
export type GtolCategory = (typeof GTOL_CATEGORIES)[number];

/** Categories entered as a +/- value; the band is twice the value. */
const SYMMETRIC: ReadonlySet<GtolCategory> = new Set(['tolerance', 'diamTolerance']);

export interface IsoToleranceRow { aboveMm: number; upToMm: number; umByGrade: ReadonlyMap<number, number> }

export interface CapabilityRow {
  process: string;
  category: string;
  system: 'IT' | 'literal';
  best: number;
  worst: number;
  /** The company's rule for the process, where it has one: it holds a requirement of at least this many mm, and none finer. Only on categories stated in mm. */
  heldFromMm?: number;
  /** An ultra-precision tier of the process: it also holds a requirement of at least `mm`, where the shop's process is validated to it and nowhere else. */
  tier?: { mm: number; validated: boolean };
}

/** The company's word on one process: its rule, or a tier that applies where it is validated. */
type CompanyCapability = Pick<CapabilityRow, 'heldFromMm' | 'tier'>;

/** The categories a requirement is stated in mm for: every one but the two roughnesses (um) and the bend angle (degrees). */
const inMm = (category: string): boolean => category !== 'roughness' && category !== 'roughnessRz' && category !== 'bendAngleTolerance';

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Staged iso286_standard_tolerances rows to the typed table. */
export function resolveIsoTable(rows: ReadonlyArray<Record<string, unknown>>): IsoToleranceRow[] {
  return rows.map((r) => {
    const umByGrade = new Map<number, number>();
    for (let g = 1; g <= 18; g++) {
      const v = num(r[`IT${g} (um)`]);
      if (v != null) umByGrade.set(g, v);
    }
    return { aboveMm: num(r['Above (mm)']) ?? NaN, upToMm: num(r['Up To And Including (mm)']) ?? NaN, umByGrade };
  }).sort((a, b) => a.aboveMm - b.aboveMm);
}

/**
 * Staged company_tolerance_capability rows, per process (rows with no usable value dropped). A row that names where it is validated ("Validated In", a list of
 * locations) is a tier, validated for `location` when the list holds it; any other row is the company's rule for the process.
 */
export function resolveCompanyCapability(rows: ReadonlyArray<Record<string, unknown>> | null | undefined, location?: string | null): Map<string, CompanyCapability> {
  const here = (location ?? '').trim().toLowerCase();
  const out = new Map<string, CompanyCapability>();
  for (const r of rows ?? []) {
    const process = String(r['Process'] ?? '').trim(), mm = num(r['Held From (mm)']), validatedIn = r['Validated In'];
    if (!process || mm == null || !(mm > 0)) continue;
    out.set(process, Array.isArray(validatedIn)
      ? { ...out.get(process), tier: { mm, validated: here !== '' && validatedIn.some((l) => String(l).trim().toLowerCase() === here) } }
      : { ...out.get(process), heldFromMm: mm });
  }
  return out;
}

/**
 * Staged tblGtolProcessCapabilities rows to the typed table (rows with no usable values dropped). `company`: the company's rule and tier per process
 * (resolveCompanyCapability), put on that process's rows of the categories stated in mm.
 */
export function resolveCapabilityTable(rows: ReadonlyArray<Record<string, unknown>>, company: ReadonlyMap<string, CompanyCapability> = new Map()): CapabilityRow[] {
  const out: CapabilityRow[] = [];
  for (const r of rows) {
    const system = String(r['Capability System'] ?? '').trim();
    const best = num(r['Best Achievable']);
    const worst = num(r['Worst Achievable']);
    const category = String(r['GtolCategory'] ?? r['Gtol Category'] ?? '').trim();
    if ((system !== 'IT' && system !== 'literal') || best == null || worst == null || !category) continue;
    const process = String(r['Process']).trim();
    out.push({ process, category, system, best, worst, ...(inMm(category) ? company.get(process) : {}) });
  }
  return out;
}

/**
 * The loosest IT grade whose standard tolerance at this size fits inside the
 * band (the grade the requirement amounts to). null when the size is outside
 * the table, or the band is finer than IT1.
 */
export function requiredItGrade(bandMm: number, sizeMm: number, iso: readonly IsoToleranceRow[]): number | null {
  const row = iso.find((r) => sizeMm > r.aboveMm && sizeMm <= r.upToMm) ?? (sizeMm === 0 ? iso[0] : undefined);
  if (!row || !(bandMm > 0)) return null;
  let grade: number | null = null;
  for (const [g, um] of [...row.umByGrade].sort((a, b) => a[0] - b[0])) {
    if (um / 1000 <= bandMm + 1e-12) grade = g;
  }
  return grade;
}

/** The width of an ISO 286-1 grade at a size, in mm (IT7 at 10 mm is 0.015); null when the table has no such size or grade. */
export function itBandMm(grade: number, sizeMm: number, iso: readonly IsoToleranceRow[]): number | null {
  const um = iso.find((r) => sizeMm > r.aboveMm && sizeMm <= r.upToMm)?.umByGrade.get(grade);
  return um == null ? null : um / 1000;
}

export interface Requirement { category: GtolCategory; value: number }

type HoldResult =
  | { held: true; detail: string }
  | { held: false; detail: string }
  | { held: null; detail: string };

/**
 * Whether `process` holds the requirement on a feature of nominal size sizeMm.
 * held: null when the data cannot decide (no row for the process/category,
 * size outside ISO 286), with the reason.
 */
export function processHolds(
  process: string,
  req: Requirement,
  sizeMm: number | null,
  capability: readonly CapabilityRow[],
  iso: readonly IsoToleranceRow[],
): HoldResult {
  const row = capability.find((c) => c.process === process && c.category === req.category);
  if (!row) return { held: null, detail: `tblGtolProcessCapabilities has no ${process} ${req.category} row` };
  // The company's rule, where the process has one, in place of the grade: the same at every size.
  if (row.heldFromMm != null) {
    const held = req.value >= row.heldFromMm;
    return { held, detail: `${req.category} ${req.value} mm is ${held ? 'no finer' : 'finer'} than the ${row.heldFromMm} mm ${process} holds by the company's rule` };
  }
  const { tier } = row;
  if (!tier || req.value < tier.mm) return gradedHold(row, process, req, sizeMm, iso);
  if (tier.validated) return { held: true, detail: `${req.category} ${req.value} mm is no finer than the ${tier.mm} mm ${process} is validated to hold (ultra-precision tier)` };
  // The tier would hold it and is not validated here: the reference decides, and a shortfall says what validating would change.
  const graded = gradedHold(row, process, req, sizeMm, iso);
  return graded.held === false
    ? { held: false, detail: `${graded.detail}; within the ${tier.mm} mm ultra-precision tier of ${process}, which is not validated for this location` }
    : graded;
}

/** What the reference alone says: a literal row by its value, a graded row by the ISO 286 grade of the requirement at the feature's size. */
function gradedHold(row: CapabilityRow, process: string, req: Requirement, sizeMm: number | null, iso: readonly IsoToleranceRow[]): HoldResult {
  if (row.system === 'literal') {
    return req.value >= row.best
      ? { held: true, detail: `${req.category} ${req.value} ≥ ${process} best ${row.best}` }
      : { held: false, detail: `${req.category} ${req.value} finer than ${process} best ${row.best}` };
  }
  if (sizeMm == null) return { held: null, detail: `${req.category}: no feature size to grade it by ISO 286` };
  const band = SYMMETRIC.has(req.category) ? 2 * req.value : req.value;
  const grade = requiredItGrade(band, sizeMm, iso);
  if (grade == null) return { held: null, detail: `${req.category} ${req.value} mm at ${sizeMm} mm is outside ISO 286-1` };
  return grade >= row.best
    ? { held: true, detail: `${req.category} ${req.value} mm at ${sizeMm} mm = IT${grade}; ${process} holds IT${row.best}` }
    : { held: false, detail: `${req.category} ${req.value} mm at ${sizeMm} mm = IT${grade}; ${process} best is IT${row.best}` };
}

/** What a process holds in one category on a feature of a given size: its finest and its coarsest, in the category's own unit. */
export interface Achieved {
  category: GtolCategory;
  /** The finest and the coarsest value the process holds: +/- mm for a size tolerance, the zone width in mm for a geometric one, um for roughness, degrees for a bend angle. */
  best: number;
  worst: number;
  unit: 'mm' | 'um' | 'deg';
  /** The ISO 286 grades behind the values, when the capability is a grade; null for a literal one. */
  grade: { best: number; worst: number } | null;
}

const unitOf = (category: GtolCategory): Achieved['unit'] =>
  category === 'roughness' || category === 'roughnessRz' ? 'um' : category === 'bendAngleTolerance' ? 'deg' : 'mm';

/**
 * What `process` holds in `category` on a feature of nominal size sizeMm, from its capability row: a literal row as it is written, an IT row through ISO 286 at that
 * size. null when the data cannot say (no row, no size to grade by, a size or a grade outside ISO 286).
 */
export function processAchieves(
  process: string, category: GtolCategory, sizeMm: number | null, capability: readonly CapabilityRow[], iso: readonly IsoToleranceRow[],
): Achieved | null {
  const row = capability.find((c) => c.process === process && c.category === category);
  if (!row) return null;
  // The finest the process holds: the company's rule where it has one, else what the reference gives, or its validated tier where that is finer.
  const finest = (best: number) => row.heldFromMm ?? (row.tier?.validated ? Math.min(best, row.tier.mm) : best);
  if (row.system === 'literal') return { category, best: finest(row.best), worst: row.worst, unit: unitOf(category), grade: null };
  if (sizeMm == null) return null;
  const sizes = iso.find((r) => sizeMm > r.aboveMm && sizeMm <= r.upToMm) ?? (sizeMm === 0 ? iso[0] : undefined);
  const bestUm = sizes?.umByGrade.get(Math.round(row.best));
  const worstUm = sizes?.umByGrade.get(Math.round(row.worst));
  if (bestUm == null || worstUm == null) return null;
  // A size tolerance is written +/- half its band; a geometric tolerance is the zone width itself.
  const value = (um: number) => (SYMMETRIC.has(category) ? um / 2000 : um / 1000);
  return { category, best: finest(value(bestUm)), worst: value(worstUm), unit: 'mm', grade: { best: row.best, worst: row.worst } };
}
