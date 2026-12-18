export const INSPECTED_FEATURE_TYPES: ReadonlySet<string> = new Set([
  'SimpleHole',
  'MultiStepHole',
  'RingedHole',
]);

export function inspectedFeatures(
  features:
    | ReadonlyArray<{
        id: string;
        feature_type: string;
        occurrences?: readonly unknown[];
      }>
    | null
    | undefined,
) {
  return (features ?? []).filter((f) => INSPECTED_FEATURE_TYPES.has(f.feature_type));
}

export function inspectedOccurrences(
  features:
    | ReadonlyArray<{
        id: string;
        feature_type: string;
        occurrences?: readonly unknown[];
      }>
    | null
    | undefined,
): Array<{ featureId: string; occurrenceIndex: number }> {
  return inspectedFeatures(features).flatMap((f) =>
    (f.occurrences ?? []).map((_, occurrenceIndex) => ({
      featureId: f.id,
      occurrenceIndex,
    })),
  );
}
