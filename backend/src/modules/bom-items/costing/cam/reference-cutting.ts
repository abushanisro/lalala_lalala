interface MaterialGroupRow {
  MaterialClass?: string;
  DrillReamMaterial?: string;
  HssGroup?: string;
  MillingMaterial?: string;
}
interface MillingRow {
  WorkMaterial?: string;
  SpeedMinMPerMin?: unknown;
  SpeedMaxMPerMin?: unknown;
  FeedPerToothMinMm?: unknown;
  FeedPerToothMaxMm?: unknown;
}
interface DrillReamRow {
  WorkMaterial?: string;
  Operation?: string;
  SpeedMinMPerMin?: unknown;
  SpeedMaxMPerMin?: unknown;
  DiameterMaxMm?: unknown;
  FeedMmPerRev?: unknown;
}
interface HoleSpeedRow {
  WorkGroup?: string;
  Operation?: string;
  SpeedMinMPerMin?: unknown;
  SpeedMaxMPerMin?: unknown;
}
interface BallNoseRow {
  MillingMaterial?: string;
  Teeth?: unknown;
  DiameterMinMm?: unknown;
  DiameterMaxMm?: unknown;
  SpeedMPerMin?: unknown;
  FeedPerToothMm?: unknown;
}

export interface ReferenceCuttingTables {
  tblCuttingMaterialGroup: readonly MaterialGroupRow[] | null;
  tblMillingConditions: readonly MillingRow[] | null;
  tblDrillReamData: readonly DrillReamRow[] | null;
  tblHssHoleSpeeds: readonly HoleSpeedRow[] | null;
  tblBallNoseCutData: readonly BallNoseRow[] | null;
}

export interface ReferenceCutting {
  material_class: string;
  milling?: {
    material: string;
    vc_min: number;
    vc_max: number;
    fz_min: number;
    fz_max: number;
  };
  drilling?: {
    material: string;
    vc_min: number;
    vc_max: number;
    feeds: [number, number][];
  };
  tapping?: { group: string; vc_min: number; vc_max: number };
  ball_nose?: { teeth: number; d_min: number; d_max: number; vc: number; fz: number }[];
}

const positive = (v: unknown): number | null => {
  const n =
    typeof v === 'number'
      ? v
      : typeof v === 'string' && v.trim() !== ''
        ? Number(v)
        : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const nonNegative = (v: unknown): number => {
  const n =
    typeof v === 'number'
      ? v
      : typeof v === 'string' && v.trim() !== ''
        ? Number(v)
        : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

export function referenceCuttingOf(
  tables: ReferenceCuttingTables,
  materialClass: string,
): ReferenceCutting | null {
  const map = (tables.tblCuttingMaterialGroup ?? []).find(
    (r) => r.MaterialClass === materialClass,
  );
  if (!map) return null;
  const out: ReferenceCutting = { material_class: materialClass };

  const mill = map.MillingMaterial
    ? (tables.tblMillingConditions ?? []).find(
        (r) => r.WorkMaterial === map.MillingMaterial,
      )
    : undefined;
  const [vcMin, vcMax, fzMin, fzMax] = [
    positive(mill?.SpeedMinMPerMin),
    positive(mill?.SpeedMaxMPerMin),
    positive(mill?.FeedPerToothMinMm),
    positive(mill?.FeedPerToothMaxMm),
  ];
  if (
    map.MillingMaterial &&
    vcMin != null &&
    vcMax != null &&
    fzMin != null &&
    fzMax != null
  ) {
    out.milling = {
      material: map.MillingMaterial,
      vc_min: vcMin,
      vc_max: vcMax,
      fz_min: fzMin,
      fz_max: fzMax,
    };
  }

  const drills = map.DrillReamMaterial
    ? (tables.tblDrillReamData ?? []).filter(
        (r) => r.WorkMaterial === map.DrillReamMaterial && r.Operation === 'Drilling',
      )
    : [];
  const feeds = drills
    .map((r): [number | null, number | null] => [
      positive(r.DiameterMaxMm),
      positive(r.FeedMmPerRev),
    ])
    .filter((f): f is [number, number] => f[0] != null && f[1] != null)
    .sort((a, b) => a[0] - b[0]);
  const [drillMin, drillMax] = [
    positive(drills[0]?.SpeedMinMPerMin),
    positive(drills[0]?.SpeedMaxMPerMin),
  ];
  if (map.DrillReamMaterial && drillMin != null && drillMax != null) {
    out.drilling = {
      material: map.DrillReamMaterial,
      vc_min: drillMin,
      vc_max: drillMax,
      feeds,
    };
  }

  const tap = map.HssGroup
    ? (tables.tblHssHoleSpeeds ?? []).find(
        (r) => r.WorkGroup === map.HssGroup && r.Operation === 'Tapping',
      )
    : undefined;
  const [tapMin, tapMax] = [
    positive(tap?.SpeedMinMPerMin),
    positive(tap?.SpeedMaxMPerMin),
  ];
  if (map.HssGroup && tapMin != null && tapMax != null)
    out.tapping = { group: map.HssGroup, vc_min: tapMin, vc_max: tapMax };

  const balls = (tables.tblBallNoseCutData ?? [])
    .filter(
      (r) => map.MillingMaterial != null && r.MillingMaterial === map.MillingMaterial,
    )
    .map((r) => ({
      teeth: positive(r.Teeth),
      d_min: nonNegative(r.DiameterMinMm),
      d_max: positive(r.DiameterMaxMm),
      vc: positive(r.SpeedMPerMin),
      fz: positive(r.FeedPerToothMm),
    }))
    .filter(
      (r): r is { teeth: number; d_min: number; d_max: number; vc: number; fz: number } =>
        r.teeth != null && r.d_max != null && r.vc != null && r.fz != null,
    )
    .sort((a, b) => a.d_max - b.d_max);
  if (balls.length > 0) out.ball_nose = balls;
  return out;
}
