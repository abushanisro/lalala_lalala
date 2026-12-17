// What the reference workbook states about cutting a part's material, as the CAD engine takes it (cad-engine cam/cutting_data.py
// with_reference): the range is shown beside each of the tool makers' figures the part's NC programs are planned with, a figure above
// it is marked to be checked, and a ball nose runs at the workbook's ball nose rows (the tool maker's own).
// Pure: the caller reads the tables (machining_reference_data, the workbook's sheets), this picks the material's rows.

/** tblCuttingMaterialGroup: the work material each machining class is, in each of the workbook's tables. */
interface MaterialGroupRow { MaterialClass?: string; DrillReamMaterial?: string; HssGroup?: string; MillingMaterial?: string }
/** tblMillingConditions. */
interface MillingRow { WorkMaterial?: string; SpeedMinMPerMin?: unknown; SpeedMaxMPerMin?: unknown; FeedPerToothMinMm?: unknown; FeedPerToothMaxMm?: unknown }
/** tblDrillReamData. */
interface DrillReamRow { WorkMaterial?: string; Operation?: string; SpeedMinMPerMin?: unknown; SpeedMaxMPerMin?: unknown; DiameterMaxMm?: unknown; FeedMmPerRev?: unknown }
/** tblHssHoleSpeeds. */
interface HoleSpeedRow { WorkGroup?: string; Operation?: string; SpeedMinMPerMin?: unknown; SpeedMaxMPerMin?: unknown }
/** tblBallNoseCutData. */
interface BallNoseRow { MillingMaterial?: string; Teeth?: unknown; DiameterMinMm?: unknown; DiameterMaxMm?: unknown; SpeedMPerMin?: unknown; FeedPerToothMm?: unknown }

export interface ReferenceCuttingTables {
  tblCuttingMaterialGroup: readonly MaterialGroupRow[] | null;
  tblMillingConditions: readonly MillingRow[] | null;
  tblDrillReamData: readonly DrillReamRow[] | null;
  tblHssHoleSpeeds: readonly HoleSpeedRow[] | null;
  tblBallNoseCutData: readonly BallNoseRow[] | null;
}

/** The engine's `reference` field. A part of it the workbook has no row for is absent, never a made-up figure. */
export interface ReferenceCutting {
  material_class: string;
  milling?: { material: string; vc_min: number; vc_max: number; fz_min: number; fz_max: number };
  drilling?: { material: string; vc_min: number; vc_max: number; feeds: [number, number][] };
  tapping?: { group: string; vc_min: number; vc_max: number };
  ball_nose?: { teeth: number; d_min: number; d_max: number; vc: number; fz: number }[];
}

const positive = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const nonNegative = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

/**
 * The reference rows of a machining class. Null when the workbook maps the class to no work material at all (its tables are not
 * staged, or the class is not in tblCuttingMaterialGroup): the engine then plans with the tool makers' data alone and says so.
 */
export function referenceCuttingOf(tables: ReferenceCuttingTables, materialClass: string): ReferenceCutting | null {
  const map = (tables.tblCuttingMaterialGroup ?? []).find((r) => r.MaterialClass === materialClass);
  if (!map) return null;
  const out: ReferenceCutting = { material_class: materialClass };

  const mill = map.MillingMaterial ? (tables.tblMillingConditions ?? []).find((r) => r.WorkMaterial === map.MillingMaterial) : undefined;
  const [vcMin, vcMax, fzMin, fzMax] = [positive(mill?.SpeedMinMPerMin), positive(mill?.SpeedMaxMPerMin), positive(mill?.FeedPerToothMinMm), positive(mill?.FeedPerToothMaxMm)];
  if (map.MillingMaterial && vcMin != null && vcMax != null && fzMin != null && fzMax != null) {
    out.milling = { material: map.MillingMaterial, vc_min: vcMin, vc_max: vcMax, fz_min: fzMin, fz_max: fzMax };
  }

  const drills = map.DrillReamMaterial
    ? (tables.tblDrillReamData ?? []).filter((r) => r.WorkMaterial === map.DrillReamMaterial && r.Operation === 'Drilling')
    : [];
  const feeds = drills
    .map((r): [number | null, number | null] => [positive(r.DiameterMaxMm), positive(r.FeedMmPerRev)])
    .filter((f): f is [number, number] => f[0] != null && f[1] != null)
    .sort((a, b) => a[0] - b[0]);
  const [drillMin, drillMax] = [positive(drills[0]?.SpeedMinMPerMin), positive(drills[0]?.SpeedMaxMPerMin)];
  if (map.DrillReamMaterial && drillMin != null && drillMax != null) {
    out.drilling = { material: map.DrillReamMaterial, vc_min: drillMin, vc_max: drillMax, feeds };
  }

  const tap = map.HssGroup ? (tables.tblHssHoleSpeeds ?? []).find((r) => r.WorkGroup === map.HssGroup && r.Operation === 'Tapping') : undefined;
  const [tapMin, tapMax] = [positive(tap?.SpeedMinMPerMin), positive(tap?.SpeedMaxMPerMin)];
  if (map.HssGroup && tapMin != null && tapMax != null) out.tapping = { group: map.HssGroup, vc_min: tapMin, vc_max: tapMax };

  const balls = (tables.tblBallNoseCutData ?? [])
    .filter((r) => map.MillingMaterial != null && r.MillingMaterial === map.MillingMaterial)
    .map((r) => ({ teeth: positive(r.Teeth), d_min: nonNegative(r.DiameterMinMm), d_max: positive(r.DiameterMaxMm), vc: positive(r.SpeedMPerMin), fz: positive(r.FeedPerToothMm) }))
    .filter((r): r is { teeth: number; d_min: number; d_max: number; vc: number; fz: number } => r.teeth != null && r.d_max != null && r.vc != null && r.fz != null)
    .sort((a, b) => a.d_max - b.d_max);
  if (balls.length > 0) out.ball_nose = balls;
  return out;
}
