export interface ForgedHole {
  featureType: string;
  sizeMm: number | null;
  axis: readonly number[] | null | undefined;
}

export type ForgedHoleFormability = { formable: true | false | null; detail: string };

export interface DirectionalHoleRule {
  minHoleVariable: string;
  least: string;
  made: string;
  direction: string;
  tool: string;
  verb: string;
  after: string;
}

export const FORGED_HOLES: DirectionalHoleRule = {
  minHoleVariable: 'minForgeableHoleDiameter',
  least: 'forgeable',
  made: 'pierced',
  direction: 'die direction',
  tool: 'die half',
  verb: 'pierce',
  after: 'forging',
};
export const PRESSED_HOLES: DirectionalHoleRule = {
  minHoleVariable: 'minPressableHoleDiameter',
  least: 'pressable',
  made: 'pressed by a core rod',
  direction: 'press direction',
  tool: 'core rod',
  verb: 'form',
  after: 'pressing',
};

const ALONG_ANGLE_DEG = 5;
const dot = (a: readonly number[], b: readonly number[]) =>
  a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

export function directionalHoleFormability(
  rule: DirectionalHoleRule,
  hole: ForgedHole,
  minHoleMm: number | null,
  direction: readonly number[] | null,
): ForgedHoleFormability | null {
  if (hole.featureType !== 'SimpleHole' && hole.featureType !== 'MultiStepHole')
    return null;
  if (minHoleMm == null || !Number.isFinite(minHoleMm) || minHoleMm <= 0)
    return {
      formable: null,
      detail: `${rule.minHoleVariable} is not staged (${rule.after} reference data)`,
    };
  const size = hole.sizeMm;
  if (size == null) return { formable: null, detail: 'hole diameter not measured' };
  if (size < minHoleMm)
    return {
      formable: false,
      detail: `Ø${size} mm is under the least ${rule.least} hole (${rule.minHoleVariable} ${minHoleMm} mm): drilled after ${rule.after}`,
    };
  if (!direction || !hole.axis)
    return {
      formable: null,
      detail: `the ${rule.direction} or the hole axis is not measured: whether it can be ${rule.made.split(' ')[0]} is not known`,
    };
  return Math.abs(dot(direction, hole.axis)) >=
    Math.cos((ALONG_ANGLE_DEG * Math.PI) / 180)
    ? {
        formable: true,
        detail: `${rule.made} along the ${rule.direction} (Ø${size} mm, at least ${minHoleMm} mm)`,
      }
    : {
        formable: false,
        detail: `across the ${rule.direction}: no ${rule.tool} can ${rule.verb} it, it is drilled after ${rule.after}`,
      };
}

export const forgedHoleFormability = (
  hole: ForgedHole,
  minHoleMm: number | null,
  dieDirection: readonly number[] | null,
) => directionalHoleFormability(FORGED_HOLES, hole, minHoleMm, dieDirection);

export function nearNetFinishFormability(
  blank: string,
  featureType: string,
): ForgedHoleFormability | null {
  if (
    featureType === 'SimpleHole' ||
    featureType === 'MultiStepHole' ||
    featureType === 'SharpEdge'
  )
    return null;
  return {
    formable: false,
    detail: `a ${blank.toLowerCase()} is a near-net blank: this ${featureType} is machined to its finished size from the blank's allowance`,
  };
}
