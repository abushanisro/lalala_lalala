import type {
  FeatureGraphV2,
  FeatureNodeV2,
  FeatureOccurrence,
  MeasurementKey,
} from '@/lib/types/manufacturing';

import { cutLengthHighlight } from './cut-length-highlight';
import { isBend, isPlainHole } from './feature-graph';

export interface FieldHighlight {
  node: FeatureNodeV2;
  measured: { value: number; unit: string; label: string } | null;
  wholePart?: { faces: number; label: string };
  faceSet?: { faces: number; label: string };
  reconciles: boolean;
  note?: string;
  style?: 'edges';
}

type Source =
  | { kind: 'cut' }
  | { kind: 'measurement'; key: MeasurementKey; label: string }
  | { kind: 'bends' }
  | { kind: 'longest_bend' }
  | { kind: 'tool_changes' }
  | { kind: 'whole_part'; label: string };

const SOURCE_BY_EVIDENCE: Record<string, Source> = {
  cut_length: { kind: 'cut' },
  pierce_count: { kind: 'measurement', key: 'pierce_count', label: 'pierces' },
  bend_line_length: { kind: 'longest_bend' },
  bend_count: { kind: 'bends' },
  hole_diameters: { kind: 'tool_changes' },
  flat_pattern_area: {
    kind: 'measurement',
    key: 'flat_pattern_area',
    label: 'flat pattern area',
  },
  wall_thickness: { kind: 'measurement', key: 'wall_thickness', label: 'wall thickness' },
  part_volume: { kind: 'measurement', key: 'part_volume', label: 'part volume' },
  part_surface: { kind: 'whole_part', label: 'part surface' },
  projected_area: {
    kind: 'measurement',
    key: 'projected_area',
    label: 'projected area along the die direction',
  },
  parting_perimeter: {
    kind: 'measurement',
    key: 'parting_perimeter',
    label: 'parting line',
  },
  die_depth: {
    kind: 'measurement',
    key: 'die_depth',
    label: 'depth along the die direction',
  },
  plan_length: { kind: 'measurement', key: 'plan_length', label: 'plan length' },
  plan_width: { kind: 'measurement', key: 'plan_width', label: 'plan width' },
  tool_area: {
    kind: 'measurement',
    key: 'tool_area',
    label: 'tool side of the laminate',
  },
  trim_length: { kind: 'measurement', key: 'trim_length', label: 'trimmed edge' },
  skin_area: {
    kind: 'measurement',
    key: 'skin_area',
    label: 'both skins of the laminate',
  },
  layup_height: {
    kind: 'measurement',
    key: 'layup_height',
    label: 'height along the layup direction',
  },
  footprint_length: {
    kind: 'measurement',
    key: 'footprint_length',
    label: 'footprint length',
  },
  footprint_width: {
    kind: 'measurement',
    key: 'footprint_width',
    label: 'footprint width',
  },
  build_height: {
    kind: 'measurement',
    key: 'build_height',
    label: 'height along the build direction',
  },
  overhang_area: {
    kind: 'measurement',
    key: 'overhang_area',
    label: 'overhang needing support',
  },
  support_volume: {
    kind: 'measurement',
    key: 'support_volume',
    label: 'supported overhang',
  },
  plate_contact_area: {
    kind: 'measurement',
    key: 'plate_contact_area',
    label: 'contact with the build plate',
  },
  developed_length: {
    kind: 'measurement',
    key: 'developed_length',
    label: 'the centreline, end to end',
  },
  section_area: {
    kind: 'measurement',
    key: 'section_area',
    label: 'the cross-section of the stock',
  },
};

function wholePartHighlight(graph: FeatureGraphV2, label: string): FieldHighlight | null {
  const faceMap =
    (graph.metadata as Partial<FeatureGraphV2['metadata']> | undefined)?.face_map ?? [];
  const faceIds = faceMap.map((e) => e.face_id);
  if (faceIds.length === 0) return null;
  return {
    node: {
      id: `whole_part_${label}`,
      feature_type: 'Blank',
      occurrences: [{ centroid: [0, 0, 0], face_ids: faceIds }],
    },
    measured: null,
    wholePart: { faces: faceIds.length, label },
    reconciles: true,
  };
}

export function resolveFieldHighlight(
  evidenceKey: string | undefined,
  graph: FeatureGraphV2 | null | undefined,
): FieldHighlight | null {
  if (!evidenceKey || !graph) return null;
  let byKey = highlightCache.get(graph);
  if (!byKey) highlightCache.set(graph, (byKey = new Map()));
  if (byKey.has(evidenceKey)) return byKey.get(evidenceKey) ?? null;
  const resolved = computeFieldHighlight(evidenceKey, graph);
  byKey.set(evidenceKey, resolved);
  return resolved;
}

const highlightCache = new WeakMap<FeatureGraphV2, Map<string, FieldHighlight | null>>();

function computeFieldHighlight(
  evidenceKey: string,
  graph: FeatureGraphV2,
): FieldHighlight | null {
  const source = SOURCE_BY_EVIDENCE[evidenceKey];
  if (!source) return null;

  if (source.kind === 'cut') {
    const cut = cutLengthHighlight(graph.features);
    if (!cut) return null;
    const value = cut.parts.reduce((s, p) => s + p.lengthMm, 0);
    return {
      node: cut.all,
      measured: { value, unit: 'mm', label: 'cut length' },
      reconciles: true,
      style: 'edges',
    };
  }

  if (source.kind === 'longest_bend') {
    const m = graph.measurements?.bend_line_length;
    const fromFeatures = graph.features
      .filter(isBend)
      .flatMap((f) => f.occurrences)
      .map((o) => ({ face_ids: o.face_ids, length_mm: o.bend_length_mm }));
    const bends = (m?.occurrences ?? fromFeatures).filter(
      (o) => o.face_ids.length > 0 && typeof o.length_mm === 'number' && o.length_mm > 0,
    );
    if (bends.length === 0) return null;
    const longest = bends.reduce((a, b) =>
      (b.length_mm ?? 0) > (a.length_mm ?? 0) ? b : a,
    );
    return {
      node: {
        id: 'longest_bend',
        feature_type: 'StraightBend',
        occurrences: [{ centroid: [0, 0, 0], face_ids: longest.face_ids }],
      },
      measured: {
        value: longest.length_mm ?? 0,
        unit: 'mm',
        label: `longest of ${bends.length} bends`,
      },
      reconciles: m?.reconciles ?? true,
    };
  }

  if (source.kind === 'tool_changes') {
    const byDiameter = new Map<string, FeatureOccurrence[]>();
    for (const f of graph.features.filter(isPlainHole)) {
      if (typeof f.diameter_mm !== 'number') continue;
      const key = f.diameter_mm.toFixed(2);
      const group = byDiameter.get(key) ?? [];
      for (const o of f.occurrences) if (o.face_ids.length > 0) group.push(o);
      byDiameter.set(key, group);
    }
    const groups = [...byDiameter.values()].filter((g) => g.length > 0);
    if (groups.length === 0) return null;
    return {
      node: {
        id: 'tool_changes',
        feature_type: 'SimpleHole',
        occurrences: groups.map((g) => g[0]!),
      },
      measured: { value: groups.length, unit: 'count', label: 'distinct hole diameters' },
      reconciles: true,
    };
  }

  if (source.kind === 'bends') {
    const bends = graph.features.filter(isBend).flatMap((f) => f.occurrences);
    if (bends.length === 0) return null;
    return {
      node: {
        id: 'bends_all',
        feature_type: 'StraightBend',
        occurrences: bends.map((o) => ({ centroid: o.centroid, face_ids: o.face_ids })),
      },
      measured: { value: bends.length, unit: 'count', label: 'bends' },
      reconciles: true,
    };
  }

  if (source.kind === 'whole_part') return wholePartHighlight(graph, source.label);

  const m = graph.measurements?.[source.key];
  const occurrences = m?.occurrences.filter((o) => o.face_ids.length > 0) ?? [];
  if ((!m || occurrences.length === 0) && source.key === 'part_volume')
    return wholePartHighlight(graph, source.label);
  if (!m || occurrences.length === 0) return null;
  return {
    node: {
      id: `measurement_${source.key}`,
      feature_type: 'Blank',
      occurrences: occurrences.map((o) => ({
        centroid: [0, 0, 0],
        face_ids: o.face_ids,
      })),
    },
    measured: { value: m.value, unit: m.unit, label: source.label },
    reconciles: m.reconciles,
  };
}

export function checkAgainstInput(
  highlight: FieldHighlight,
  inputValue: unknown,
): FieldHighlight {
  const value = typeof inputValue === 'number' ? inputValue : Number(inputValue);
  if (
    !Number.isFinite(value) ||
    inputValue === '' ||
    inputValue === null ||
    !highlight.measured
  )
    return highlight;
  const { value: measured, unit } = highlight.measured;
  const tolerance = unit === 'count' ? 0 : Math.max(0.5, Math.abs(value) * 0.002);
  if (Math.abs(measured - value) <= tolerance) return highlight;
  const shown = (n: number) => Math.round(n * 10) / 10;
  return {
    ...highlight,
    reconciles: false,
    note: `the input holds ${shown(value)} but these faces measure ${shown(measured)} ${unit}`,
  };
}

type FeaturesRef =
  | {
      label: string;
      features: readonly { featureId: string; occurrenceIndex?: number }[];
    }
  | { label: string; faceIds: readonly number[] };

export function featuresHighlight(
  ref: FeaturesRef,
  graph: FeatureGraphV2 | null | undefined,
): FieldHighlight | null {
  if (!graph) return null;
  if ('faceIds' in ref) {
    if (ref.faceIds.length === 0) return null;
    return {
      node: {
        id: `faces_${ref.label}`,
        feature_type: 'Blank',
        occurrences: [{ centroid: [0, 0, 0], face_ids: [...ref.faceIds] }],
      },
      measured: null,
      faceSet: { faces: ref.faceIds.length, label: ref.label },
      reconciles: true,
    };
  }
  const byId = new Map(graph.features.map((f) => [f.id, f]));
  const occurrences: FeatureOccurrence[] = [];
  for (const r of ref.features) {
    const f = byId.get(r.featureId);
    if (!f) continue;
    const picked =
      r.occurrenceIndex == null
        ? f.occurrences
        : [f.occurrences[r.occurrenceIndex]].filter(
            (o): o is FeatureOccurrence => o != null,
          );
    occurrences.push(...picked.filter((o) => o.face_ids.length > 0));
  }
  if (occurrences.length === 0) return null;
  return {
    node: {
      id: `features_${ref.label}`,
      feature_type: byId.get(ref.features[0]?.featureId ?? '')?.feature_type ?? 'Blank',
      occurrences: occurrences.map((o) => ({
        centroid: o.centroid,
        face_ids: o.face_ids,
      })),
    },
    measured: { value: occurrences.length, unit: 'count', label: ref.label },
    reconciles: true,
  };
}

const featuresCache = new WeakMap<
  FeatureGraphV2,
  WeakMap<object, FieldHighlight | null>
>();

export function cachedFeaturesHighlight(
  ref: FeaturesRef,
  graph: FeatureGraphV2 | null | undefined,
): FieldHighlight | null {
  if (!graph) return null;
  let byRef = featuresCache.get(graph);
  if (!byRef) featuresCache.set(graph, (byRef = new WeakMap()));
  if (byRef.has(ref)) return byRef.get(ref) ?? null;
  const h = featuresHighlight(ref, graph);
  byRef.set(ref, h);
  return h;
}

const highlightGraphCache = new WeakMap<object, FeatureGraphV2 | null>();

export function highlightableGraph(
  featureGraph:
    { feature_graph_v2?: FeatureGraphV2 | null; summary?: unknown } | null | undefined,
): FeatureGraphV2 | null {
  if (!featureGraph) return null;
  if (highlightGraphCache.has(featureGraph))
    return highlightGraphCache.get(featureGraph) ?? null;
  const v2 = featureGraph.feature_graph_v2 ?? null;
  const plastic = (
    featureGraph.summary as { plasticFeatureGraph?: { items?: unknown } } | undefined
  )?.plasticFeatureGraph?.items;
  const items = Array.isArray(plastic)
    ? ((plastic as { id?: unknown; feature_type?: unknown; occurrences?: unknown }[])
        .filter((i) => typeof i.id === 'string' && Array.isArray(i.occurrences))
        .map((i) => ({
          id: i.id as string,
          feature_type: String(i.feature_type ?? 'Feature'),
          occurrences: (
            i.occurrences as { centroid?: unknown; face_ids?: unknown }[]
          ).map((o) => ({
            centroid: (Array.isArray(o.centroid) ? o.centroid : [0, 0, 0]) as [
              number,
              number,
              number,
            ],
            face_ids: Array.isArray(o.face_ids) ? (o.face_ids as number[]) : [],
          })),
        })) as unknown as FeatureNodeV2[])
    : [];
  const out =
    v2 || items.length > 0
      ? ({
          ...(v2 ?? { metadata: { face_map: [] } }),
          features: [...(v2?.features ?? []), ...items],
        } as FeatureGraphV2)
      : null;
  highlightGraphCache.set(featureGraph, out);
  return out;
}
