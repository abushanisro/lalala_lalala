// The features each catalog operation of a milled route makes, for its cost line to list ("PocketV2 ×40" under Rough Milling), as the
// reference lists a feature under every operation that makes it.
//
// Two sources, never mixed in one operation:
//   stated    the NC programs state the model's faces an operation cuts (cam/generate.py): the features those faces belong to. Exact.
//   catalog   an operation the programs plan from the part's shape, not face by face (roughing, the walls and floors, facing the stock,
//             the inside corners), states no face. The reference operation catalog says which feature types the machine makes with
//             it ("5 Axis Mill:Rough Milling//PocketV2", memory/Machining/operations_full__operations.csv): the part's features of
//             those types that no other operation's program states. Which of them it cuts is not stated, and the row says so.
// One pass over the features and one over each operation's faces: a face is looked up, never searched for. Pure.
import { occurrenceByFace, type FeatureOccurrenceRef } from '../feature-occurrences';
import { performs } from './catalog-compatibility';

interface GraphFeature {
  id?: unknown;
  feature_type?: unknown;
  occurrences?: readonly { face_ids?: readonly unknown[] }[];
}

export interface CamOperationFaces {
  /** The catalog operation ("Rough Milling"). */
  operation: string;
  /** The model's faces its programs state; none where it is planned from the part's shape. */
  faceIds: readonly number[];
}

export interface OperationFeatureGroup {
  operation: string;
  featureType: string;
  instances: { label: string; featureId: string; occurrenceIndex: number }[];
  reason: string;
}

export const STATED_BY_THE_PROGRAMS = 'The NC programs state the faces this operation cuts: these are the features those faces belong to.';
export const fromTheCatalog = (process: string, operation: string, featureType: string): string =>
  `The reference catalog gives ${process} the operation ${operation} for ${featureType}. The NC program plans this operation from the part's shape and states no faces, so these are the part's ${featureType} features that no other operation's program states; which of them it cuts is not stated.`;

/**
 * Each feature instance's name, the same under every operation that makes it: its type and its place among the part's instances of
 * that type ("PlanarFace:12"), in the order the analysis lists them.
 */
export function instanceNames(features: readonly GraphFeature[] | null | undefined): Map<string, { featureType: string; label: string }> {
  const out = new Map<string, { featureType: string; label: string }>();
  const seen = new Map<string, number>();
  for (const f of features ?? []) {
    if (typeof f.id !== 'string' || typeof f.feature_type !== 'string' || !f.feature_type) continue;
    (f.occurrences ?? []).forEach((_o, occurrenceIndex) => {
      const n = (seen.get(f.feature_type as string) ?? 0) + 1;
      seen.set(f.feature_type as string, n);
      out.set(`${f.id as string}#${occurrenceIndex}`, { featureType: f.feature_type as string, label: `${f.feature_type as string}:${n}` });
    });
  }
  return out;
}

/**
 * The feature groups of each operation, by operation name. An operation with no group is absent: its programs state faces that
 * belong to no feature, or the catalog gives the machine no feature type for it.
 * `catalog`: the reference operation catalog's keys, null when it could not be read (then only what the programs state is listed).
 * `process`: the machine's name in that catalog ("5 Axis Mill").
 */
export function camOperationFeatures(args: {
  operations: readonly CamOperationFaces[];
  features: readonly GraphFeature[] | null | undefined;
  catalog: readonly string[] | null | undefined;
  process: string;
}): Map<string, OperationFeatureGroup[]> {
  const out = new Map<string, OperationFeatureGroup[]>();
  const names = instanceNames(args.features);
  if (names.size === 0) return out;
  const byFace = occurrenceByFace(args.features);
  const keyOf = (r: FeatureOccurrenceRef) => `${r.featureId}#${r.occurrenceIndex}`;

  // What the programs state, operation by operation; every instance some program states is then no shape-planned operation's.
  const statedAnywhere = new Set<string>();
  const group = (operation: string, keys: Iterable<string>, reason: (featureType: string) => string): OperationFeatureGroup[] => {
    const byType = new Map<string, OperationFeatureGroup>();
    for (const key of keys) {
      const named = names.get(key);
      if (!named) continue;
      const [featureId, index] = [key.slice(0, key.lastIndexOf('#')), Number(key.slice(key.lastIndexOf('#') + 1))];
      let g = byType.get(named.featureType);
      if (!g) { g = { operation, featureType: named.featureType, instances: [], reason: reason(named.featureType) }; byType.set(named.featureType, g); }
      g.instances.push({ label: named.label, featureId, occurrenceIndex: index });
    }
    return [...byType.values()].sort((a, b) => a.featureType.localeCompare(b.featureType));
  };
  for (const op of args.operations) {
    if (op.faceIds.length === 0) continue;
    const keys = new Set<string>();
    for (const face of op.faceIds) {
      const o = byFace.get(face);
      if (o) keys.add(keyOf(o));
    }
    for (const k of keys) statedAnywhere.add(k);
    const groups = group(op.operation, keys, () => STATED_BY_THE_PROGRAMS);
    if (groups.length > 0) out.set(op.operation, groups);
  }

  const catalogKeys = args.catalog ?? [];
  if (catalogKeys.length === 0) return out;
  const catalog = new Set(catalogKeys);
  const compound = catalogKeys.filter((k) => k.indexOf('//') !== k.lastIndexOf('//'));
  // The instances no program states, by type, once for every shape-planned operation.
  const unstatedByType = new Map<string, string[]>();
  for (const [key, named] of names) {
    if (statedAnywhere.has(key)) continue;
    const list = unstatedByType.get(named.featureType);
    if (list) list.push(key); else unstatedByType.set(named.featureType, [key]);
  }
  for (const op of args.operations) {
    if (op.faceIds.length > 0 || out.has(op.operation)) continue;
    const keys: string[] = [];
    for (const [featureType, list] of unstatedByType) {
      if (performs(catalog, compound, args.process, op.operation, featureType)) keys.push(...list);
    }
    const groups = group(op.operation, keys, (featureType) => fromTheCatalog(args.process, op.operation, featureType));
    if (groups.length > 0) out.set(op.operation, groups);
  }
  return out;
}
