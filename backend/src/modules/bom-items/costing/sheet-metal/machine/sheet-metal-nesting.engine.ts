export interface PartSpacingRow {
  process: string;
  thicknessMm: number;
  spacingMm: number;
}

export function resolvePartSpacingMm(
  rows: readonly PartSpacingRow[] | null | undefined,
  process: string,
  thicknessMm: number,
): number | null {
  const own = (rows ?? [])
    .filter((r) => r.process === process)
    .sort((a, b) => a.thicknessMm - b.thicknessMm);
  if (own.length === 0) return null;
  const row = own.find((r) => r.thicknessMm >= thicknessMm) ?? own[own.length - 1]!;
  return row.spacingMm;
}

export interface NestingSheet {
  widthMm: number;
  lengthMm: number;
}

export const EDGE_ALLOWANCE_MM = 2;

export const GROSS_USAGE_SPACING_PROCESS = 'Fiber Laser';

export function computePartAllowanceMm(
  spacingRows: readonly PartSpacingRow[] | null | undefined,
  thicknessMm: number,
): number | null {
  return resolvePartSpacingMm(spacingRows, GROSS_USAGE_SPACING_PROCESS, thicknessMm);
}

interface TrueNestCostingCache {
  sheetWidthMm: number;
  sheetLengthMm: number;
  kerfMm: number;
  edgeMarginMm: number;
  partsPerSheet: number;
  utilizationPct: number;
  sheetWeightKg: number;
  grossWeightPerPartKg: number;
  cachedAt?: string;
  inputFingerprint?: string;
}

export function trueNestInputFingerprint(input: {
  outlinePointsMm: unknown;
  holesMm: unknown;
  thicknessMm: number;
  densityKgM3: number;
  netWeightKg: number;
}): string {
  const r2 = (n: unknown) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (typeof v === 'number') return r2(v);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return Object.keys(o)
        .sort()
        .map((k) => [k, norm(o[k])]);
    }
    return v ?? null;
  };

  const payload = JSON.stringify([
    norm(input.outlinePointsMm),
    norm(input.holesMm),
    r2(input.thicknessMm),
    r2(input.densityKgM3),
    typeof input.netWeightKg === 'number'
      ? Math.round(input.netWeightKg * 1e6) / 1e6
      : null,
  ]);

  let h = 0x811c9dc5;
  for (let i = 0; i < payload.length; i++) {
    h ^= payload.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16)}-${payload.length.toString(16)}`;
}

export function isTrueNestCostingCacheValid(
  cache: unknown,
  kerfMm: number,
  edgeMarginMm: number,
  inputFingerprint?: string,
  sheet?: NestingSheet,
): cache is TrueNestCostingCache {
  if (!cache || typeof cache !== 'object') return false;
  const c = cache as Record<string, unknown>;
  const closeEnough = (a: unknown, b: number) =>
    typeof a === 'number' && Math.abs(a - b) < 0.01;
  if (inputFingerprint !== undefined && c.inputFingerprint !== inputFingerprint)
    return false;
  if (
    sheet &&
    !(
      closeEnough(c.sheetWidthMm, sheet.widthMm) &&
      closeEnough(c.sheetLengthMm, sheet.lengthMm)
    )
  )
    return false;
  return (
    closeEnough(c.kerfMm, kerfMm) &&
    closeEnough(c.edgeMarginMm, edgeMarginMm) &&
    typeof c.sheetWidthMm === 'number' &&
    c.sheetWidthMm > 0 &&
    typeof c.sheetLengthMm === 'number' &&
    c.sheetLengthMm > 0 &&
    typeof c.partsPerSheet === 'number' &&
    c.partsPerSheet > 0 &&
    typeof c.utilizationPct === 'number' &&
    typeof c.sheetWeightKg === 'number' &&
    c.sheetWeightKg > 0 &&
    typeof c.grossWeightPerPartKg === 'number' &&
    c.grossWeightPerPartKg > 0
  );
}

interface NestingInput {
  flatPatternLengthMm: number;
  flatPatternWidthMm: number;
  thicknessMm: number;
  netWeightKg: number;
  densityKgM3: number;
  materialPricePerKg: number;
  scrapPricePerKg?: number;
  edgeAllowanceMm?: number;
  scrapRecoveryPct?: number;
  quantityRequired?: number;
  partAllowanceMm: number;
  sheets: readonly NestingSheet[];
}

export interface NestingResult {
  sheetLengthMm: number;
  sheetWidthMm: number;
  partsPerSheet: number;
  fitsSheet: boolean;
  sheetWeightKg: number;
  grossWeightPerPartKg: number;
  scrapWeightPerPartKg: number;
  utilisationPct: number;
  grossMaterialCost: number;
  scrapRecoveryCost: number;
  netMaterialCost: number;
  partAllowanceMm: number;
  sheetsRequired?: number;
  plannedParts?: number;
  excessPositions?: number;
  actualBatchGrossMaterialKg?: number;
}

interface NestingDimensionResolution {
  lengthMm: number;
  widthMm: number;
  source:
    | 'cad_flat_pattern_bounding_rect'
    | 'drawing_flat_pattern_bounding_rect'
    | 'folded_3d_bounding_box';
  confidence: 'verified' | 'fallback';
}

export function resolveNestingDimensions(
  trueFlatLengthMm: number,
  trueFlatWidthMm: number,
  foldedLengthMm: number,
  foldedWidthMm: number,
  flatAreaMethod?: unknown,
): NestingDimensionResolution {
  if (trueFlatLengthMm > 0 && trueFlatWidthMm > 0) {
    const fromDrawing =
      typeof flatAreaMethod === 'string' &&
      (flatAreaMethod.startsWith('drawing_') || flatAreaMethod === 'dxf');
    return {
      lengthMm: Math.max(trueFlatLengthMm, trueFlatWidthMm),
      widthMm: Math.min(trueFlatLengthMm, trueFlatWidthMm),
      source: fromDrawing
        ? 'drawing_flat_pattern_bounding_rect'
        : 'cad_flat_pattern_bounding_rect',
      confidence:
        flatAreaMethod === 'dxf' ||
        flatAreaMethod === 'drawing_flat_view' ||
        flatAreaMethod === 'drawing_view' ||
        !fromDrawing
          ? 'verified'
          : 'fallback',
    };
  }
  return {
    lengthMm: foldedLengthMm,
    widthMm: foldedWidthMm,
    source: 'folded_3d_bounding_box',
    confidence: 'fallback',
  };
}

export function computeMassBasedUtilizationPct(
  netWeightKg: number,
  grossWeightPerPartKg: number,
): number {
  if (netWeightKg <= 0 || grossWeightPerPartKg <= 0) return 0;
  return Math.min(100, (netWeightKg / grossWeightPerPartKg) * 100);
}

export function computeNesting(input: NestingInput): NestingResult {
  const {
    flatPatternLengthMm,
    flatPatternWidthMm,
    thicknessMm,
    netWeightKg,
    densityKgM3,
    materialPricePerKg,
    scrapPricePerKg = 0,
    edgeAllowanceMm = EDGE_ALLOWANCE_MM,
    scrapRecoveryPct = 0.9,
    quantityRequired,
    partAllowanceMm,
    sheets,
  } = input;

  const usablePartL = flatPatternLengthMm + partAllowanceMm;
  const usablePartW = flatPatternWidthMm + partAllowanceMm;

  let bestParts = 0;
  const last = sheets[sheets.length - 1]!;
  let bestSheet: [number, number] = [last.widthMm, last.lengthMm];

  for (const { widthMm: w, lengthMm: l } of sheets) {
    const fitsUpright =
      w >= flatPatternWidthMm + 2 * edgeAllowanceMm &&
      l >= flatPatternLengthMm + 2 * edgeAllowanceMm;
    const fitsRotated =
      w >= flatPatternLengthMm + 2 * edgeAllowanceMm &&
      l >= flatPatternWidthMm + 2 * edgeAllowanceMm;
    if (!fitsUpright && !fitsRotated) continue;

    const usableW = w - 2 * edgeAllowanceMm;
    const usableL = l - 2 * edgeAllowanceMm;

    const pOrient1 =
      Math.floor(usableW / usablePartW) * Math.floor(usableL / usablePartL);
    const pOrient2 =
      Math.floor(usableW / usablePartL) * Math.floor(usableL / usablePartW);

    const p = Math.max(pOrient1, pOrient2);
    if (p > bestParts) {
      bestParts = p;
      bestSheet = [w, l];
    }
  }

  const fitsSheet = bestParts >= 1;
  if (!fitsSheet) bestParts = 1;

  const [sheetW, sheetL] = bestSheet;
  const sheetVolMm3 = sheetW * sheetL * thicknessMm;
  const sheetWeightKg = (sheetVolMm3 / 1e9) * densityKgM3;
  const grossWeightPerPart = sheetWeightKg / bestParts;
  const scrapWeightPerPart = Math.max(0, grossWeightPerPart - netWeightKg);
  const utilisation = computeMassBasedUtilizationPct(netWeightKg, grossWeightPerPart);

  const grossMaterialCost = grossWeightPerPart * materialPricePerKg;
  const scrapRecoveryCost = scrapWeightPerPart * scrapPricePerKg * scrapRecoveryPct;
  const netMaterialCost = Math.max(0, grossMaterialCost - scrapRecoveryCost);

  let sheetsRequired: number | undefined;
  let plannedParts: number | undefined;
  let excessPositions: number | undefined;
  let actualBatchGrossMaterialKg: number | undefined;
  if (typeof quantityRequired === 'number' && quantityRequired > 0) {
    sheetsRequired = Math.ceil(quantityRequired / bestParts);
    plannedParts = bestParts * sheetsRequired;
    excessPositions = plannedParts - quantityRequired;
    actualBatchGrossMaterialKg = Math.round(sheetsRequired * sheetWeightKg * 1000) / 1000;
  }

  return {
    sheetLengthMm: sheetL,
    sheetWidthMm: sheetW,
    partsPerSheet: bestParts,
    fitsSheet,
    sheetWeightKg: Math.round(sheetWeightKg * 1000) / 1000,
    grossWeightPerPartKg: Math.round(grossWeightPerPart * 1000) / 1000,
    scrapWeightPerPartKg: Math.round(scrapWeightPerPart * 1000) / 1000,
    utilisationPct: Math.round(utilisation * 10) / 10,
    grossMaterialCost: Math.round(grossMaterialCost * 100) / 100,
    scrapRecoveryCost: Math.round(scrapRecoveryCost * 100) / 100,
    netMaterialCost: Math.round(netMaterialCost * 100) / 100,
    partAllowanceMm: Math.round(partAllowanceMm * 100) / 100,
    sheetsRequired,
    plannedParts,
    excessPositions,
    actualBatchGrossMaterialKg,
  };
}
