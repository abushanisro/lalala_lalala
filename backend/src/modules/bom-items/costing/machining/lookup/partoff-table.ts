import type { MaterialClass } from '../process/cost-machining-engine';
import { MACHINING_MATERIAL, nearestByHardness } from './machining-material-hardness';

interface PartoffParams {
  cuttingSpeedMPerMin: number;
  feedMmPerRev: number;
  insertWidthMm: number;
  depthMaxMm: number;
  materialCutCode: string;
  hardnessHb: number;
}

interface PartoffRow {
  FeedMm?: number;
  Hardness?: number;
  LengthMm?: number;
  DepthMaxMm?: number;
  CuttingSpeedMPerMin?: number;
  MaterialCutCodeName?: string;
}

export function resolvePartoffParams(
  rows: PartoffRow[] | null | undefined,
  cutDepthMm: number,
  materialClass: MaterialClass,
): PartoffParams | null {
  if (!rows?.length || !(cutDepthMm > 0)) return null;
  const nearest = nearestByHardness(rows, MACHINING_MATERIAL[materialClass]);
  if (!nearest) return null;
  const candidates = rows
    .filter(
      (r) =>
        r.MaterialCutCodeName === nearest.MaterialCutCodeName &&
        r.Hardness === nearest.Hardness,
    )
    .filter((r) => typeof r.DepthMaxMm === 'number' && r.DepthMaxMm >= cutDepthMm)
    .filter(
      (r) =>
        typeof r.FeedMm === 'number' &&
        r.FeedMm > 0 &&
        typeof r.CuttingSpeedMPerMin === 'number' &&
        r.CuttingSpeedMPerMin > 0,
    )
    .sort((a, b) => (a.LengthMm ?? Infinity) - (b.LengthMm ?? Infinity));
  const row = candidates[0];
  if (!row) return null;
  return {
    cuttingSpeedMPerMin: row.CuttingSpeedMPerMin!,
    feedMmPerRev: row.FeedMm!,
    insertWidthMm: row.LengthMm!,
    depthMaxMm: row.DepthMaxMm!,
    materialCutCode: row.MaterialCutCodeName!,
    hardnessHb: row.Hardness!,
  };
}
