export type FeatureGraphEntryLike = {
  type?: string;
  feature_type?: string;
  variant?: string;
};

export function featureKey(f: FeatureGraphEntryLike): string {
  return `${f.type ?? f.feature_type}:${f.variant ?? 'default'}`;
}

export const isPlainHole = (f: FeatureGraphEntryLike): boolean =>
  f.feature_type === 'SimpleHole' && f.variant === 'through';

export const isExtrudedHole = (f: FeatureGraphEntryLike): boolean =>
  f.feature_type === 'SimpleHole' && f.variant === 'extruded';

export const isBend = (f: FeatureGraphEntryLike): boolean =>
  f.feature_type === 'StraightBend';

export const isBlankProfile = (f: FeatureGraphEntryLike): boolean =>
  f.feature_type === 'Blank';
