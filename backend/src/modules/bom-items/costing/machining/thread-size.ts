const INCH_MM = 25.4;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

const FRACTION = /^(\d{1,2})\/(\d{1,2})-(\d{1,3})\b/;
const NUMBER_SIZE = /^#?(\d{1,2})-(\d{1,3})\b/;
const numberSize = (s: string): RegExpExecArray | null => {
  const read = NUMBER_SIZE.exec(s);
  return read && Number(read[1]) <= 12 ? read : null;
};

export function nominalThreadDiameterMm(size: string): number | null {
  const s = size.trim().toUpperCase();
  const metric = /^M\s*(\d+(?:\.\d+)?)/.exec(s);
  if (metric) return Number(metric[1]);
  const fraction = FRACTION.exec(s);
  if (fraction && Number(fraction[2]) > 0 && Number(fraction[1]) > 0)
    return r3((Number(fraction[1]) / Number(fraction[2])) * INCH_MM);
  const numbered = numberSize(s);
  if (numbered) return r3((0.06 + 0.013 * Number(numbered[1])) * INCH_MM);
  return null;
}

export interface UnifiedThreadSize {
  diameterText: string;
  diameterMm: number;
  threadsPerInch: number;
  pitchMm: number;
}

export function unifiedThreadSize(size: string): UnifiedThreadSize | null {
  const s = size.trim().toUpperCase();
  const fraction = FRACTION.exec(s);
  const numbered = fraction ? null : numberSize(s);
  const read = fraction ?? numbered;
  if (!read) return null;
  const tpi = Number(fraction ? fraction[3] : read[2]);
  const diameterMm = nominalThreadDiameterMm(s);
  if (diameterMm == null || !(tpi > 0)) return null;
  return {
    diameterText: fraction
      ? `${fraction[1]}/${fraction[2]} in`
      : `#${read[1]} (${r3(diameterMm / INCH_MM)} in)`,
    diameterMm,
    threadsPerInch: tpi,
    pitchMm: r3(INCH_MM / tpi),
  };
}
