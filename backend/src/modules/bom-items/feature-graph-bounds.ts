import { BadRequestException } from '@nestjs/common';

/**
 * Most entries of any one list of a stored feature graph (features, occurrences of a feature, face ids, additive holes and voids). Far above
 * any real part, and what keeps the costing work for a graph written by a client bounded.
 */
export const MAX_FEATURE_GRAPH_LIST = 10_000;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);

function tooLong(list: unknown, what: string): unknown[] {
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_FEATURE_GRAPH_LIST) {
    throw new BadRequestException(`featureGraph is too large: ${what} has ${list.length} entries (at most ${MAX_FEATURE_GRAPH_LIST}).`);
  }
  return list;
}

function checkFeatures(features: unknown, where: string): void {
  for (const f of tooLong(features, `${where}.features`)) {
    const feature = obj(f);
    if (!feature) continue;
    tooLong(feature.face_ids, 'a feature face_ids');
    for (const o of tooLong(feature.occurrences, 'a feature occurrences')) tooLong(obj(o)?.face_ids, 'an occurrence face_ids');
  }
}

/** Refuses a client-written feature graph whose lists are longer than any real part's, before it is stored. */
export function assertFeatureGraphBounds(graph: unknown): void {
  const g = obj(graph);
  if (!g) return;
  checkFeatures(obj(g.feature_graph_v2)?.features, 'feature_graph_v2');
  checkFeatures(obj(obj(g.machining_features)?.feature_graph_v2)?.features, 'machining_features.feature_graph_v2');
  const build = obj(obj(g.summary)?.additiveBuild);
  tooLong(build?.holes, 'additiveBuild.holes');
  tooLong(build?.voids, 'additiveBuild.voids');
}
