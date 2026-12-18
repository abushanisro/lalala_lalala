import type { MaterialClass } from '../process/cost-machining-engine';

export const WORKBOOK_TABLES = [
  'tblTurningConditions',
  'tblDrillReamData',
  'tblHssHoleSpeeds',
  'tblBoringFeed',
  'tblMillingConditions',
  'tblCorraxCutData',
  'tblCuttingToolCost',
  'tblThermalCutFeed',
  'tblSawCutRate',
  'tblCuttingMaterialGroup',
  'tblBallNoseCutData',
] as const;
export type WorkbookTable = (typeof WORKBOOK_TABLES)[number];

export interface MaterialGroupRow {
  MaterialClass: MaterialClass;
  TurningGroup: string | null;
  DrillReamMaterial: string;
  HssGroup: string | null;
  MillingMaterial: string;
  CorraxData: boolean;
}
export interface TurningConditionsRow {
  WorkGroup: string;
  ToolMaterial: string;
  DepthMinMm: number;
  DepthMaxMm: number;
  FeedMinMmPerRev: number;
  FeedMaxMmPerRev: number;
  SpeedMinMPerMin: number;
  SpeedMaxMPerMin: number;
}
export interface DrillReamRow {
  WorkMaterial: string;
  Operation: 'Drilling' | 'Reaming';
  SpeedMinMPerMin: number;
  SpeedMaxMPerMin: number;
  DiameterMinMm: number;
  DiameterMaxMm: number;
  FeedMmPerRev: number;
}
export interface HssHoleSpeedRow {
  WorkGroup: string;
  Operation: 'Drilling' | 'Reaming' | 'Tapping';
  SpeedMinMPerMin: number;
  SpeedMaxMPerMin: number;
}
export interface BoringFeedRow {
  DiameterMinMm: number;
  DiameterMaxMm: number | null;
  FeedMinMmPerRev: number;
  FeedMaxMmPerRev: number;
}
export interface MillingConditionsRow {
  WorkMaterial: string;
  SpeedMinMPerMin: number;
  SpeedMaxMPerMin: number;
  FeedPerToothMinMm: number;
  FeedPerToothMaxMm: number;
}
export interface ToolCostRow {
  Tool: string;
  PriceInr: number;
  ToolLifeParts: number;
  WorkbookSheets: string;
  PriceSource: string;
}
export interface ThermalCutFeedRow {
  Machine: string;
  ThicknessMm: number;
  FeedMmPerMin: number;
  KerfMm: number;
}
export interface SawCutRateRow {
  Machine: string;
  AreaRateMm2PerMin: number;
}

export interface Range {
  min: number;
  max: number;
}

export function valueInRange(r: Range, position: number): number {
  const p = Math.min(1, Math.max(0, position));
  return r.min + p * (r.max - r.min);
}

export function materialGroup(
  rows: MaterialGroupRow[],
  materialClass: MaterialClass,
): MaterialGroupRow | null {
  return rows.find((r) => r.MaterialClass === materialClass) ?? null;
}

function bandIndex(
  bands: { min: number; max: number | null }[],
  size: number,
): number | null {
  if (!Number.isFinite(size) || bands.length === 0) return null;
  const sorted = bands.map((b, i) => ({ ...b, i })).sort((a, b) => a.min - b.min);
  if (size < sorted[0].min) return null;
  for (const b of sorted) {
    if (b.max == null || size <= b.max) return b.i;
  }
  return null;
}

export function rowInBand<T extends Record<string, unknown>>(
  rows: readonly T[],
  minColumn: string,
  maxColumn: string,
  size: number,
): T | null {
  const bands = rows.map((r) => ({
    min: Number(r[minColumn]),
    max: r[maxColumn] == null || r[maxColumn] === '' ? null : Number(r[maxColumn]),
  }));
  if (bands.some((b) => !Number.isFinite(b.min))) return null;
  const i = bandIndex(bands, size);
  return i == null ? null : rows[i];
}

export function turningConditions(
  rows: TurningConditionsRow[],
  group: string,
  toolMaterial: 'HSS' | 'Carbide',
  depthOfCutMm: number,
): { speed: Range; feed: Range; depth: Range } | null {
  const own = rows.filter(
    (r) => r.WorkGroup === group && r.ToolMaterial === toolMaterial,
  );
  const i = bandIndex(
    own.map((r) => ({ min: r.DepthMinMm, max: r.DepthMaxMm })),
    depthOfCutMm,
  );
  if (i == null) return null;
  const r = own[i];
  return {
    speed: { min: r.SpeedMinMPerMin, max: r.SpeedMaxMPerMin },
    feed: { min: r.FeedMinMmPerRev, max: r.FeedMaxMmPerRev },
    depth: { min: r.DepthMinMm, max: r.DepthMaxMm },
  };
}

export function drillReamData(
  rows: DrillReamRow[],
  material: string,
  operation: 'Drilling' | 'Reaming',
  diameterMm: number,
): { speed: Range; feedMmPerRev: number; band: Range } | null {
  const own = rows.filter(
    (r) => r.WorkMaterial === material && r.Operation === operation,
  );
  const i = bandIndex(
    own.map((r) => ({ min: r.DiameterMinMm, max: r.DiameterMaxMm })),
    diameterMm,
  );
  if (i == null) return null;
  const r = own[i];
  return {
    speed: { min: r.SpeedMinMPerMin, max: r.SpeedMaxMPerMin },
    feedMmPerRev: r.FeedMmPerRev,
    band: { min: r.DiameterMinMm, max: r.DiameterMaxMm },
  };
}

export function hssHoleSpeed(
  rows: HssHoleSpeedRow[],
  group: string,
  operation: HssHoleSpeedRow['Operation'],
): Range | null {
  const r = rows.find((x) => x.WorkGroup === group && x.Operation === operation);
  return r ? { min: r.SpeedMinMPerMin, max: r.SpeedMaxMPerMin } : null;
}

export function boringFeed(rows: BoringFeedRow[], diameterMm: number): Range | null {
  const i = bandIndex(
    rows.map((r) => ({ min: r.DiameterMinMm, max: r.DiameterMaxMm })),
    diameterMm,
  );
  return i == null
    ? null
    : { min: rows[i].FeedMinMmPerRev, max: rows[i].FeedMaxMmPerRev };
}

export function millingConditions(
  rows: MillingConditionsRow[],
  material: string,
): { speed: Range; feedPerTooth: Range } | null {
  const r = rows.find((x) => x.WorkMaterial === material);
  return r
    ? {
        speed: { min: r.SpeedMinMPerMin, max: r.SpeedMaxMPerMin },
        feedPerTooth: { min: r.FeedPerToothMinMm, max: r.FeedPerToothMaxMm },
      }
    : null;
}

export function toolCost(rows: ToolCostRow[], tool: string): ToolCostRow | null {
  return rows.find((r) => r.Tool === tool) ?? null;
}

export function thermalCutFeed(
  rows: ThermalCutFeedRow[],
  machine: string,
  thicknessMm: number,
): ThermalCutFeedRow | null {
  if (!Number.isFinite(thicknessMm) || thicknessMm <= 0) return null;
  const own = rows
    .filter((r) => r.Machine === machine)
    .sort((a, b) => a.ThicknessMm - b.ThicknessMm);
  return own.find((r) => r.ThicknessMm >= thicknessMm) ?? null;
}
