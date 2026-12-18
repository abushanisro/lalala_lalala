import { occurrenceByFace, type FeatureOccurrenceRef } from '../feature-occurrences';
import { performs } from './catalog-compatibility';

interface GraphFeature {
  id?: unknown;
  feature_type?: unknown;
  occurrences?: readonly { face_ids?: readonly unknown[] }[];
}

export interface CamOperationFaces {
  operation: string;
  faceIds: readonly number[];
}

export interface OperationFeatureGroup {
  operation: string;
  featureType: string;
  instances: { label: string; featureId: string; occurrenceIndex: number }[];
  reason: string;
}

export const STATED_BY_THE_PROGRAMS =
  'The NC programs state the faces this operation cuts: these are the features those faces belong to.';
export const fromTheCatalog = (
  process: string,
  operation: string,
  featureType: string,
): string =>
  `The reference catalog gives ${process} the operation ${operation} for ${featureType}. The NC program plans this operation from the part's shape and states no faces, so these are the part's ${featureType} features that no other operation's program states; which of them it cuts is not stated.`;

export function instanceNames(
  features: readonly GraphFeature[] | null | undefined,
): Map<string, { featureType: string; label: string }> {
  const out = new Map<string, { featureType: string; label: string }>();
  const seen = new Map<string, number>();
  for (const f of features ?? []) {
    if (typeof f.id !== 'string' || typeof f.feature_type !== 'string' || !f.feature_type)
      continue;
    (f.occurrences ?? []).forEach((_o, occurrenceIndex) => {
      const n = (seen.get(f.feature_type as string) ?? 0) + 1;
      seen.set(f.feature_type as string, n);
      out.set(`${f.id as string}#${occurrenceIndex}`, {
        featureType: f.feature_type as string,
        label: `${f.feature_type as string}:${n}`,
      });
    });
  }
  return out;
}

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

  const statedAnywhere = new Set<string>();
  const group = (
    operation: string,
    keys: Iterable<string>,
    reason: (featureType: string) => string,
  ): OperationFeatureGroup[] => {
    const byType = new Map<string, OperationFeatureGroup>();
    for (const key of keys) {
      const named = names.get(key);
      if (!named) continue;
      const [featureId, index] = [
        key.slice(0, key.lastIndexOf('#')),
        Number(key.slice(key.lastIndexOf('#') + 1)),
      ];
      let g = byType.get(named.featureType);
      if (!g) {
        g = {
          operation,
          featureType: named.featureType,
          instances: [],
          reason: reason(named.featureType),
        };
        byType.set(named.featureType, g);
      }
      g.instances.push({ label: named.label, featureId, occurrenceIndex: index });
    }
    return [...byType.values()].sort((a, b) =>
      a.featureType.localeCompare(b.featureType),
    );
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
  const unstatedByType = new Map<string, string[]>();
  for (const [key, named] of names) {
    if (statedAnywhere.has(key)) continue;
    const list = unstatedByType.get(named.featureType);
    if (list) list.push(key);
    else unstatedByType.set(named.featureType, [key]);
  }
  for (const op of args.operations) {
    if (op.faceIds.length > 0 || out.has(op.operation)) continue;
    const keys: string[] = [];
    for (const [featureType, list] of unstatedByType) {
      if (performs(catalog, compound, args.process, op.operation, featureType))
        keys.push(...list);
    }
    const groups = group(op.operation, keys, (featureType) =>
      fromTheCatalog(args.process, op.operation, featureType),
    );
    if (groups.length > 0) out.set(op.operation, groups);
  }
  return out;
}
