export function realBendLengthsMm(fg: any): number[] {
  const positive = (xs: unknown[]): number[] =>
    xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0);

  const fromSummary = Array.isArray(fg?.summary?.bendLengths)
    ? positive(fg.summary.bendLengths)
    : [];
  if (fromSummary.length > 0) return fromSummary;

  const features: any[] = Array.isArray(fg?.feature_graph_v2?.features)
    ? fg.feature_graph_v2.features
    : [];
  return positive(
    features
      .filter((f) => f?.feature_type === 'StraightBend')
      .flatMap((f) => (Array.isArray(f.occurrences) ? f.occurrences : []))
      .map((o) => o?.bend_length_mm),
  );
}
