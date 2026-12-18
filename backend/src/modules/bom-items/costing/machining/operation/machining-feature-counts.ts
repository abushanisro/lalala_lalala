interface MachiningFeatureCounts {
  drilledHoles: number;
  pockets: number;
}

export function machiningFeatureCounts(
  machiningFeatures: unknown,
): MachiningFeatureCounts | null {
  const mf = machiningFeatures as
    | {
        feature_summary?: Record<string, number>;
        variant_summary?: Record<string, number>;
      }
    | null
    | undefined;
  if (!mf?.feature_summary) return null;
  const variants = mf.variant_summary ?? {};
  return {
    drilledHoles:
      (variants['SimpleHole:through'] ?? 0) + (variants['SimpleHole:blind'] ?? 0),
    pockets: mf.feature_summary['PocketV2'] ?? 0,
  };
}
