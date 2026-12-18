import { computeMassBasedUtilizationPct } from './sheet-metal-nesting.engine';

export interface TrueNestCandidate {
  sheetWidthMm: number;
  sheetLengthMm: number;
  partsPerSheet: number;
  sheetWeightKg: number;
}

export interface TrueNestCostingSelection {
  sheetWidthMm: number;
  sheetLengthMm: number;
  partsPerSheet: number;
  sheetWeightKg: number;
  grossWeightPerPartKg: number;
  utilisationPct: number;
}

export function selectBestTrueNestCandidate(
  candidates: TrueNestCandidate[],
  netWeightKg: number,
): TrueNestCostingSelection | null {
  let best: TrueNestCostingSelection | null = null;
  for (const c of candidates) {
    if (c.partsPerSheet <= 0 || c.sheetWeightKg <= 0) continue;
    const grossWeightPerPartKg = c.sheetWeightKg / c.partsPerSheet;
    if (!best || grossWeightPerPartKg < best.grossWeightPerPartKg) {
      best = {
        sheetWidthMm: c.sheetWidthMm,
        sheetLengthMm: c.sheetLengthMm,
        partsPerSheet: c.partsPerSheet,
        sheetWeightKg: c.sheetWeightKg,
        grossWeightPerPartKg,
        utilisationPct:
          Math.round(
            computeMassBasedUtilizationPct(netWeightKg, grossWeightPerPartKg) * 10,
          ) / 10,
      };
    }
  }
  return best;
}

export function combineBlankNests(
  sheet: { sheetWidthMm: number; sheetLengthMm: number; sheetWeightKg: number },
  partsPerSheetPerBlank: number[],
  netWeightKg: number,
): TrueNestCostingSelection | null {
  if (partsPerSheetPerBlank.length === 0 || sheet.sheetWeightKg <= 0) return null;
  if (partsPerSheetPerBlank.some((n) => !(n > 0))) return null;
  const sheetsPerSet = partsPerSheetPerBlank.reduce((sum, n) => sum + 1 / n, 0);
  const setsPerSheet = Math.floor(1 / sheetsPerSet + 1e-9);
  if (setsPerSheet < 1) return null;
  const grossWeightPerPartKg = sheet.sheetWeightKg * sheetsPerSet;
  return {
    sheetWidthMm: sheet.sheetWidthMm,
    sheetLengthMm: sheet.sheetLengthMm,
    partsPerSheet: setsPerSheet,
    sheetWeightKg: sheet.sheetWeightKg,
    grossWeightPerPartKg,
    utilisationPct:
      Math.round(computeMassBasedUtilizationPct(netWeightKg, grossWeightPerPartKg) * 10) /
      10,
  };
}
