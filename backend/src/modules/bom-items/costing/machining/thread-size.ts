// What a thread size says of itself: its nominal diameter and, for a unified inch thread, its pitch. Pure: no table, no I/O.
//
// A metric size is "M" and the nominal diameter in mm (M8, M8x1.25). A unified inch size (ASME B1.1) is a fraction of an inch or a
// number size, a dash, and the threads per inch: 1/4-20, 3/8-16, #8-32. Both state the diameter exactly; a unified size also states the
// pitch (25.4 mm over its threads per inch), so it never needs a table of coarse pitches.

const INCH_MM = 25.4;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

const FRACTION = /^(\d{1,2})\/(\d{1,2})-(\d{1,3})\b/;
// A number size is written with or without its sign ("#10-32", "10-32"); the series ends at #12 (ASME B1.1), so "14-20" is no thread size.
const NUMBER_SIZE = /^#?(\d{1,2})-(\d{1,3})\b/;
const numberSize = (s: string): RegExpExecArray | null => {
  const read = NUMBER_SIZE.exec(s);
  return read && Number(read[1]) <= 12 ? read : null;
};

/**
 * A thread size's nominal (major) diameter in mm: a metric M size's number; a UN fraction's inches (1/4-20: 6.35 mm); a UN number size's
 * 0.060 + 0.013 x N inches (ASME B1.1: #8-32 is 0.164 in). Null for a size it cannot read.
 */
export function nominalThreadDiameterMm(size: string): number | null {
  const s = size.trim().toUpperCase();
  const metric = /^M\s*(\d+(?:\.\d+)?)/.exec(s);
  if (metric) return Number(metric[1]);
  const fraction = FRACTION.exec(s);
  if (fraction && Number(fraction[2]) > 0 && Number(fraction[1]) > 0) return r3((Number(fraction[1]) / Number(fraction[2])) * INCH_MM);
  const numbered = numberSize(s);
  if (numbered) return r3((0.06 + 0.013 * Number(numbered[1])) * INCH_MM);
  return null;
}

/** A unified inch thread size, read: its diameter in inches as written, its threads per inch, and the pitch they make. Null for any other size. */
export interface UnifiedThreadSize {
  /** The diameter as the size writes it: "1/4 in", "#8 (0.164 in)". */
  diameterText: string;
  diameterMm: number;
  threadsPerInch: number;
  /** 25.4 / threads per inch, to three decimals of a mm (as an external thread's pitch is read). */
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
    diameterText: fraction ? `${fraction[1]}/${fraction[2]} in` : `#${read[1]} (${r3(diameterMm / INCH_MM)} in)`,
    diameterMm,
    threadsPerInch: tpi,
    pitchMm: r3(INCH_MM / tpi),
  };
}
