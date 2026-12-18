export interface CleaningFeature {
  id: string;
  type: CleaningType;
  size: number;
  depthMm: number;
}

export type CleaningType =
  | 'SimpleHole'
  | 'MultiStepHole'
  | 'RingedHole'
  | 'ComplexHole'
  | 'Void'
  | 'Ring'
  | 'ComplexVoid';

export interface CleaningRule {
  label: string;
  measure: 'diameter' | 'volume';
  base: string;
  size: {
    smallLimit: string;
    largeLimit: string;
    small: string;
    medium: string;
    large: string;
  };
  depth: {
    smallLimit: string;
    largeLimit: string;
    small: string;
    medium: string;
    large: string;
  };
}

const HOLE_DEPTH = {
  smallLimit: 'cleaningDepthSmallLimit',
  largeLimit: 'cleaningDepthLargeLimit',
  small: 'cleaningDepthSmallMultiplier',
  medium: 'cleaningDepthMediumMultiplier',
  large: 'cleaningDepthLargeMultiplier',
};
const sizeVars = (stem: string, limitStem = stem) => ({
  smallLimit: `cleaningSmall${limitStem}Limit`,
  largeLimit: `cleaningLarge${limitStem}Limit`,
  small: `cleaningSmall${stem}Multiplier`,
  medium: `cleaningMedium${stem}Multiplier`,
  large: `cleaningLarge${stem}Multiplier`,
});
const depthVars = (stem: string) => ({
  smallLimit: `cleaningSmall${stem}DepthLimit`,
  largeLimit: `cleaningLarge${stem}DepthLimit`,
  small: `cleaningSmall${stem}DepthMultiplier`,
  medium: `cleaningMedium${stem}DepthMultiplier`,
  large: `cleaningLarge${stem}DepthMultiplier`,
});

export const CLEANING_RULES: Readonly<Record<CleaningType, CleaningRule>> = {
  SimpleHole: {
    label: 'Simple hole',
    measure: 'diameter',
    base: 'cleaningSimpleHoleBase',
    size: sizeVars('Hole'),
    depth: HOLE_DEPTH,
  },
  MultiStepHole: {
    label: 'Multi-step hole',
    measure: 'diameter',
    base: 'cleaningMultiHoleBase',
    size: sizeVars('Multi'),
    depth: HOLE_DEPTH,
  },
  RingedHole: {
    label: 'Ringed hole',
    measure: 'diameter',
    base: 'cleaningRingedHoleBase',
    size: sizeVars('RingHole'),
    depth: HOLE_DEPTH,
  },
  ComplexHole: {
    label: 'Complex hole',
    measure: 'diameter',
    base: 'cleaningComplexHoleBase',
    size: sizeVars('Complex'),
    depth: HOLE_DEPTH,
  },
  Void: {
    label: 'Void',
    measure: 'volume',
    base: 'cleaningSimpleVoidBase',
    size: sizeVars('Void'),
    depth: depthVars('Void'),
  },
  Ring: {
    label: 'Ringed void',
    measure: 'volume',
    base: 'cleaningRingBase',
    size: sizeVars('Ring'),
    depth: depthVars('Ring'),
  },
  ComplexVoid: {
    label: 'Complex void',
    measure: 'volume',
    base: 'cleaningComplexVoidBase',
    size: sizeVars('ComplexVoid'),
    depth: depthVars('ComplexVoid'),
  },
};

const num = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);

export const MAX_CLEANING_ENTRIES = 2000;

export function cleaningFeatures(
  build: { holes?: unknown; voids?: unknown } | null | undefined,
): CleaningFeature[] | null {
  if (!build || !Array.isArray(build.voids) || !Array.isArray(build.holes)) return null;
  const out: CleaningFeature[] = [];
  for (const h of (build.holes as Array<Record<string, unknown>>).slice(
    0,
    MAX_CLEANING_ENTRIES,
  )) {
    const type = h.feature_type ?? h.featureType ?? 'SimpleHole';
    const size = num(h.diameter_mm ?? h.diameterMm);
    const depth = num(h.depth_mm ?? h.depthMm);
    if (
      (type === 'SimpleHole' || type === 'MultiStepHole' || type === 'RingedHole') &&
      size != null &&
      depth != null
    ) {
      out.push({ id: String(h.id), type, size, depthMm: depth });
    }
  }
  for (const v of (build.voids as Array<Record<string, unknown>>).slice(
    0,
    MAX_CLEANING_ENTRIES,
  )) {
    const ftype = v.feature_type ?? v.featureType;
    const depth = num(v.depth_mm ?? v.depthMm);
    if (depth == null) continue;
    if (ftype === 'ComplexHole') {
      const d = num(v.equivalent_diameter_mm ?? v.equivalentDiameterMm);
      if (d != null)
        out.push({ id: String(v.id), type: 'ComplexHole', size: d, depthMm: depth });
      continue;
    }
    const volume = num(v.volume_mm3 ?? v.volumeMm3);
    if (volume == null) continue;
    if (ftype === 'Ring')
      out.push({ id: String(v.id), type: 'Ring', size: volume, depthMm: depth });
    else if (ftype === 'Void')
      out.push({
        id: String(v.id),
        type: v.variant === 'complex' ? 'ComplexVoid' : 'Void',
        size: volume,
        depthMm: depth,
      });
  }
  return out;
}
