import {
  catalogPairs,
  type CatalogOperation,
} from '../../sheet-metal/operation/catalog-operation-resolver';
import {
  castingFaceBridge,
  featureCadFaces,
  type FeatureCadFaces,
  type WorkerFeature,
} from './casting-face-bridge';

export interface SandFeature {
  id: string;
  type: string;
  core: number | null;
  diameterMm: number | null;
  faces?: FeatureCadFaces;
}

interface Vocabulary {
  operation: string;
  children: Array<{ operation: string; featureType: string }>;
}

function vocabulary(catalog: readonly string[]): Map<string, Vocabulary> {
  const out = new Map<string, Vocabulary>();
  for (const raw of catalog) {
    const [top, ...rest] = catalogPairs(raw);
    if (!top) continue;
    const entry = out.get(top.featureType) ?? { operation: top.operation, children: [] };
    for (const c of rest.slice(0, 1)) {
      if (
        !entry.children.some(
          (x) => x.operation === c.operation && x.featureType === c.featureType,
        )
      )
        entry.children.push(c);
    }
    out.set(top.featureType, entry);
  }
  return out;
}

const UNDECIDED_REASON =
  'Mould or core: which features a core forms is known only from the casting analysis (request one).';

export function resolveSandCatalogOperations(input: {
  mouldingCatalog: readonly string[];
  coringCatalog: readonly string[];
  features: readonly SandFeature[];
  coresLinked: boolean;
}): { moulding: CatalogOperation[]; coring: CatalogOperation[] } {
  const mould = vocabulary(input.mouldingCatalog);
  const core = vocabulary(input.coringCatalog);
  type Group = {
    side: 'moulding' | 'coring';
    op: CatalogOperation;
    features: SandFeature[];
  };
  const groups = new Map<string, Group>();
  const add = (
    side: 'moulding' | 'coring',
    operations: string[],
    status: CatalogOperation['status'],
    f: SandFeature,
    children: Vocabulary['children'],
    reason?: string,
  ) => {
    const key = `${side}|${operations.join('/')}|${f.type}|${status}`;
    const g: Group = groups.get(key) ?? {
      side,
      op: {
        operations,
        featureType: f.type,
        variant: '',
        diameterMm: null,
        count: 0,
        featureIds: [],
        status,
        children: children.map((c) => ({ ...c })),
        ...(reason ? { reason } : {}),
      },
      features: [],
    };
    g.op.count += 1;
    g.op.featureIds.push(f.id);
    g.features.push(f);
    groups.set(key, g);
  };
  for (const f of input.features) {
    const m = mould.get(f.type);
    const c = core.get(f.type);
    if (input.coresLinked && f.core != null && c)
      add('coring', [c.operation], 'resolved', f, c.children);
    else if (!input.coresLinked && m && c)
      add('moulding', [m.operation, c.operation], 'undecided', f, [], UNDECIDED_REASON);
    else if (m) add('moulding', [m.operation], 'resolved', f, m.children);
    else if (!input.coresLinked && c)
      add('moulding', [c.operation], 'undecided', f, [], UNDECIDED_REASON);
  }
  for (const g of groups.values()) {
    if (!g.features.some((f) => f.faces)) continue;
    g.op.featureFaceIds = g.features.map((f) => f.faces?.faces ?? []);
    for (const c of g.op.children)
      c.featureFaceIds = g.features.map((f) => f.faces?.childFaces[c.featureType] ?? []);
  }
  const sorted = (side: 'moulding' | 'coring') =>
    [...groups.values()]
      .filter((g) => g.side === side)
      .map((g) => g.op)
      .sort(
        (a, b) =>
          a.operations[0]!.localeCompare(b.operations[0]!) ||
          a.featureType.localeCompare(b.featureType),
      );
  return { moulding: sorted('moulding'), coring: sorted('coring') };
}

export function sandFeaturesFromCastingResult(
  result: unknown,
  stableFaceIds?: Readonly<Record<string, string>> | null,
): SandFeature[] | null {
  const features = (result as { parts?: Array<{ features?: unknown }> } | null)
    ?.parts?.[0]?.features;
  if (!Array.isArray(features)) return null;
  const faces = castingFeatureFaces(result, stableFaceIds)?.byFeature;
  return (
    features as Array<{
      id?: unknown;
      type?: unknown;
      parent?: unknown;
      parameters?: Record<string, unknown> | null;
    }>
  )
    .filter(
      (f) => typeof f.id === 'string' && typeof f.type === 'string' && f.parent == null,
    )
    .map((f) => {
      const core = f.parameters?.core;
      const dia = f.parameters?.diameter_mm;
      const onMesh = faces?.get(f.id as string);
      return {
        id: f.id as string,
        type: f.type as string,
        core: typeof core === 'number' && core > 0 ? core : null,
        diameterMm: typeof dia === 'number' ? dia : null,
        ...(onMesh ? { faces: onMesh } : {}),
      };
    });
}

const intList = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : [];

export function castingFeatureFaces(
  result: unknown,
  stableFaceIds: Readonly<Record<string, string>> | null | undefined,
) {
  const part = (
    result as { parts?: Array<{ features?: unknown; face_keys?: unknown }> } | null
  )?.parts?.[0];
  const keys = Array.isArray(part?.face_keys)
    ? part.face_keys.filter((k): k is string => typeof k === 'string')
    : null;
  const bridge = castingFaceBridge(keys, stableFaceIds);
  if (!bridge || !Array.isArray(part?.features)) return null;
  const features: WorkerFeature[] = (part.features as Array<Record<string, unknown>>)
    .filter((f) => typeof f.id === 'string' && typeof f.type === 'string')
    .map((f) => ({
      id: f.id as string,
      type: f.type as string,
      parent: typeof f.parent === 'string' ? f.parent : null,
      faces: intList(f.faces),
      edgeFaces: intList(f.edge_faces),
    }));
  return featureCadFaces(features, bridge);
}
