export interface FeatureTreeNode {
  id: string;
  children?: FeatureTreeNode[];
  v2FeatureId?: string;
  v2FeatureIds?: string[];
  v2Occurrences?: { featureId: string; occurrenceIndex: number }[];
}

function matchRank(node: FeatureTreeNode, featureId: string): number {
  if (node.v2FeatureId === featureId) return 2;
  if (
    node.v2FeatureIds?.includes(featureId) ||
    node.v2Occurrences?.some((o) => o.featureId === featureId)
  )
    return 1;
  return 0;
}

export function treePathForFeature(
  root: FeatureTreeNode | null | undefined,
  featureId: string | readonly string[] | null | undefined,
): string[] | null {
  const ids = (typeof featureId === 'string' ? [featureId] : (featureId ?? [])).filter(
    Boolean,
  );
  if (!root || ids.length === 0) return null;
  let best: { rank: number; path: string[] } | null = null;
  const walk = (node: FeatureTreeNode, ancestors: string[]) => {
    const path = [...ancestors, node.id];
    const rank = Math.max(...ids.map((id) => matchRank(node, id)));
    if (rank > (best?.rank ?? 0)) best = { rank, path };
    for (const child of node.children ?? []) walk(child, path);
  };
  walk(root, []);
  return (best as { rank: number; path: string[] } | null)?.path ?? null;
}

type GraphFeature = {
  id: string;
  occurrences?: ReadonlyArray<{ face_ids?: readonly number[] }>;
};
type Highlight = {
  id: string;
  occurrences?: ReadonlyArray<{ face_ids?: readonly number[] }>;
};

export function featuresOfHighlight(
  highlight: Highlight | null | undefined,
  features: readonly GraphFeature[] | null | undefined,
): string[] {
  if (!highlight) return [];
  const all = features ?? [];
  if (all.some((f) => f.id === highlight.id)) return [highlight.id];
  const shown = new Set((highlight.occurrences ?? []).flatMap((o) => o.face_ids ?? []));
  if (shown.size === 0) return [];
  return all
    .map((f) => ({
      id: f.id,
      shared: (f.occurrences ?? [])
        .flatMap((o) => o.face_ids ?? [])
        .filter((x) => shown.has(x)).length,
    }))
    .filter((f) => f.shared > 0)
    .sort((a, b) => b.shared - a.shared)
    .map((f) => f.id);
}

export function treePathForOccurrence(
  root: FeatureTreeNode | null | undefined,
  featureId: string,
  occurrenceIndex: number,
): string[] | null {
  if (!root) return null;
  const rank = (node: FeatureTreeNode): number => {
    const occ = node.v2Occurrences ?? [];
    if (
      occ.length === 1 &&
      occ[0]!.featureId === featureId &&
      occ[0]!.occurrenceIndex === occurrenceIndex
    )
      return 3;
    return matchRank(node, featureId);
  };
  let best: { rank: number; path: string[] } | null = null;
  const walk = (node: FeatureTreeNode, ancestors: string[]) => {
    const path = [...ancestors, node.id];
    const r = rank(node);
    if (r > (best?.rank ?? 0)) best = { rank: r, path };
    for (const child of node.children ?? []) walk(child, path);
  };
  walk(root, []);
  return (best as { rank: number; path: string[] } | null)?.path ?? null;
}
