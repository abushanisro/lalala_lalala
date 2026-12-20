export const DIN_6935 = 'DIN 6935:2011-10';

export const DIN_6935_STEEL_ONLY = `${DIN_6935} is written for cold bending of flat rolled steel`;

export type LegsMeasuredTo = 'outside' | 'inside' | 'tangent';

export interface DinBend {
  angleDeg: number;
  insideRadiusMm: number;
  count: number;
}

export interface DinBendWorking {
  angleDeg: number;
  insideRadiusMm: number;
  count: number;
  kFactor: number;
  allowanceMm: number;
  compensationMm: number;
}

export type DevelopedLength =
  | {
      ok: true;
      lengthMm: number;
      legsSumMm: number;
      measuredTo: LegsMeasuredTo;
      bends: DinBendWorking[];
    }
  | { ok: false; why: string };

const LOG_LIMIT_RATIO = 5;
const NO_COMPENSATION_BELOW_DEG = 15;
const RIGHT_ANGLE_DEG = 90;

const rad = (deg: number): number => (deg * Math.PI) / 180;
const round = (v: number, places = 3): number => {
  const k = 10 ** places;
  return Math.round(v * k) / k;
};

export function din6935KFactor(insideRadiusMm: number, thicknessMm: number): number {
  const ratio = insideRadiusMm / thicknessMm;
  const k = ratio >= LOG_LIMIT_RATIO ? 1 : ratio > 0 ? 0.65 + 0.5 * Math.log10(ratio) : 0;
  return Math.min(1, Math.max(0, k)) / 2;
}

export function din6935Allowance(
  angleDeg: number,
  insideRadiusMm: number,
  thicknessMm: number,
): number {
  return (
    rad(angleDeg) *
    (insideRadiusMm + din6935KFactor(insideRadiusMm, thicknessMm) * thicknessMm)
  );
}

function outsideSetback(
  angleDeg: number,
  insideRadiusMm: number,
  thicknessMm: number,
): number {
  return angleDeg >= RIGHT_ANGLE_DEG
    ? insideRadiusMm + thicknessMm
    : (insideRadiusMm + thicknessMm) * Math.tan(rad(angleDeg) / 2);
}

export function din6935Compensation(
  angleDeg: number,
  insideRadiusMm: number,
  thicknessMm: number,
): number {
  if (angleDeg < NO_COMPENSATION_BELOW_DEG) return 0;
  return (
    din6935Allowance(angleDeg, insideRadiusMm, thicknessMm) -
    2 * outsideSetback(angleDeg, insideRadiusMm, thicknessMm)
  );
}

function insideToOutside(angleDeg: number, thicknessMm: number): number {
  return angleDeg >= RIGHT_ANGLE_DEG
    ? thicknessMm
    : thicknessMm * Math.tan(rad(angleDeg) / 2);
}

export function din6935DevelopedLength(
  legsMm: readonly number[],
  bends: readonly DinBend[],
  thicknessMm: number,
  measuredTo: LegsMeasuredTo,
): DevelopedLength {
  if (!(thicknessMm > 0)) return { ok: false, why: 'the sheet thickness is not known' };
  const bendCount = bends.reduce((n, b) => n + b.count, 0);
  if (bendCount === 0) return { ok: false, why: 'the part has no bends' };
  if (legsMm.length !== bendCount + 1)
    return {
      ok: false,
      why: `${legsMm.length} straight length${legsMm.length === 1 ? ' was' : 's were'} read for ${bendCount} bend${bendCount === 1 ? '' : 's'} (a strip with ${bendCount} bend${bendCount === 1 ? '' : 's'} has ${bendCount + 1})`,
    };
  if (legsMm.some((l) => !(l > 0)))
    return { ok: false, why: 'a straight length read is not a positive length' };
  const odd = bends.find(
    (b) =>
      !(b.angleDeg > 0 && b.angleDeg < 180) || !(b.insideRadiusMm >= 0) || !(b.count > 0),
  );
  if (odd)
    return {
      ok: false,
      why: `a bend of ${odd.angleDeg} deg at R${odd.insideRadiusMm} cannot be developed`,
    };

  const working: DinBendWorking[] = bends.map((b) => ({
    angleDeg: b.angleDeg,
    insideRadiusMm: b.insideRadiusMm,
    count: b.count,
    kFactor: round(din6935KFactor(b.insideRadiusMm, thicknessMm), 4),
    allowanceMm: round(din6935Allowance(b.angleDeg, b.insideRadiusMm, thicknessMm)),
    compensationMm: round(din6935Compensation(b.angleDeg, b.insideRadiusMm, thicknessMm)),
  }));
  const legsSumMm = legsMm.reduce((s, l) => s + l, 0);
  const perBend = (b: DinBend): number => {
    if (measuredTo === 'tangent')
      return din6935Allowance(b.angleDeg, b.insideRadiusMm, thicknessMm);
    const v = din6935Compensation(b.angleDeg, b.insideRadiusMm, thicknessMm);
    return measuredTo === 'inside' ? v + 2 * insideToOutside(b.angleDeg, thicknessMm) : v;
  };
  const lengthMm = legsSumMm + bends.reduce((s, b) => s + b.count * perBend(b), 0);
  const arcsMm = bends.reduce(
    (s, b) => s + b.count * din6935Allowance(b.angleDeg, b.insideRadiusMm, thicknessMm),
    0,
  );
  if (!(lengthMm - arcsMm > 0))
    return {
      ok: false,
      why: `the straight lengths read (${round(legsSumMm, 1)} mm in all) are shorter than their bends take up`,
    };
  return {
    ok: true,
    lengthMm: round(lengthMm),
    legsSumMm: round(legsSumMm),
    measuredTo,
    bends: working,
  };
}
