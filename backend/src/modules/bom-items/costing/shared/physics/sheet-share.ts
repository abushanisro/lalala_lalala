export const NOT_A_SHEET_RATIO = 2;
export const SHEET_WARN_RATIO = 1.25;

export const NOT_A_SHEET_CAUSES =
  'it is not a sheet part, or its sheet was not all measured (a curved sheet of B-spline faces is not found)';

const r2 = (n: number) => Math.round(n * 100) / 100;

export function sheetShare(
  partVolumeMm3: number | null | undefined,
  sheetAreaMm2: number | null | undefined,
  thicknessMm: number | null | undefined,
  areaLabel: string,
): { ratio: number; found: string } | null {
  if (!(
    partVolumeMm3 != null &&
    partVolumeMm3 > 0 &&
    sheetAreaMm2 != null &&
    sheetAreaMm2 > 0 &&
    thicknessMm != null &&
    thicknessMm > 0
  ))
    return null;
  const sheetMm3 = sheetAreaMm2 * thicknessMm;
  const ratio = partVolumeMm3 / sheetMm3;
  return {
    ratio,
    found:
      `the cad-engine found ${Math.round((100 * sheetMm3) / partVolumeMm3)} % of the part's ${Math.round(partVolumeMm3).toLocaleString('en-US')} mm³ ` +
      `as a ${r2(thicknessMm)} mm sheet (${Math.round(sheetAreaMm2).toLocaleString('en-US')} mm² ${areaLabel}, ${r2(ratio)}x)`,
  };
}
