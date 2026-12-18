import type { MaterialClass } from '../process/cost-machining-engine';
import { MACHINING_MATERIAL, nearestByHardness } from './machining-material-hardness';

export interface GroovingParams {
  cuttingSpeedMPerMin: number;
  feedMmPerRev: number;
  insertWidthMm: number;
  feedBasis: string;
  materialCutCode: number;
  hardnessHb: number;
  rowWidthsMm: number[];
}

interface GroovingRow {
  Hardness?: number;
  'Length (mm)'?: number;
  'Depth Max (mm)'?: number;
  'Feed (mm / rev)'?: number;
  'Cutting Speed (m / min)'?: number;
  'Material Cut Code Name'?: number | string;
}

const positive = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

export function resolveGroovingParams(
  rows: GroovingRow[] | null | undefined,
  grooveWidthMm: number,
  grooveDepthMm: number,
  materialClass: MaterialClass,
): GroovingParams | null {
  if (!rows?.length || !(grooveWidthMm > 0) || !(grooveDepthMm > 0)) return null;
  const nearest = nearestByHardness(rows, MACHINING_MATERIAL[materialClass]);
  if (!nearest) return null;
  const code = Number(nearest['Material Cut Code Name']);
  const own = rows
    .filter(
      (r) =>
        Number(r['Material Cut Code Name']) === code && r.Hardness === nearest.Hardness,
    )
    .filter(
      (r) =>
        positive(r['Length (mm)']) &&
        positive(r['Feed (mm / rev)']) &&
        positive(r['Cutting Speed (m / min)']),
    )
    .filter(
      (r) =>
        typeof r['Depth Max (mm)'] === 'number' && r['Depth Max (mm)'] >= grooveDepthMm,
    )
    .sort((a, b) => a['Length (mm)']! - b['Length (mm)']!);
  if (own.length === 0) return null;
  const narrowest = own[0]!;
  const widest = own[own.length - 1]!;
  const insertWidthMm = Math.min(grooveWidthMm, widest['Length (mm)']!);
  const base = { insertWidthMm, materialCutCode: code, hardnessHb: nearest.Hardness! };
  if (insertWidthMm <= narrowest['Length (mm)']!) {
    return {
      ...base,
      cuttingSpeedMPerMin: narrowest['Cutting Speed (m / min)']!,
      feedMmPerRev: narrowest['Feed (mm / rev)']!,
      feedBasis:
        insertWidthMm < narrowest['Length (mm)']!
          ? `the ${narrowest['Length (mm)']} mm insert's feed (the table's narrowest; the groove is ${r4(grooveWidthMm)} mm wide)`
          : `the ${narrowest['Length (mm)']} mm insert's feed`,
      rowWidthsMm: [narrowest['Length (mm)']!],
    };
  }
  const upper = own.find((r) => r['Length (mm)']! >= insertWidthMm)!;
  const lower = [...own].reverse().find((r) => r['Length (mm)']! <= insertWidthMm)!;
  if (upper === lower) {
    return {
      ...base,
      cuttingSpeedMPerMin: upper['Cutting Speed (m / min)']!,
      feedMmPerRev: upper['Feed (mm / rev)']!,
      feedBasis: `the ${upper['Length (mm)']} mm insert's feed`,
      rowWidthsMm: [upper['Length (mm)']!],
    };
  }
  const t =
    (insertWidthMm - lower['Length (mm)']!) /
    (upper['Length (mm)']! - lower['Length (mm)']!);
  const between = (column: 'Feed (mm / rev)' | 'Cutting Speed (m / min)') =>
    lower[column]! + t * (upper[column]! - lower[column]!);
  return {
    ...base,
    cuttingSpeedMPerMin: r4(between('Cutting Speed (m / min)')),
    feedMmPerRev: r4(between('Feed (mm / rev)')),
    feedBasis:
      `between the ${lower['Length (mm)']} mm insert (${lower['Feed (mm / rev)']} mm/rev) and the ${upper['Length (mm)']} mm insert ` +
      `(${upper['Feed (mm / rev)']} mm/rev), in proportion to the ${r4(insertWidthMm)} mm insert's width`,
    rowWidthsMm: [lower['Length (mm)']!, upper['Length (mm)']!],
  };
}
