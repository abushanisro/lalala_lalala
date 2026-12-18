import { isBend, isBlankProfile, isPlainHole } from '@/lib/features/feature-graph';
import { type ProcessTreeNode } from '@/lib/features/process-tree';
import type { FeatureNodeV2, FaceMapEntry } from '@/lib/types/manufacturing';

export function mergeFeaturesToHL(
  id: string,
  features: FeatureNodeV2[],
): FeatureNodeV2 | null {
  if (!features.length) return null;
  const first = features[0]!;
  const occurrences = features.flatMap((f) =>
    f.occurrences.map((occ) => ({ centroid: occ.centroid, face_ids: occ.face_ids })),
  );
  return { id, feature_type: first.feature_type, occurrences };
}

export type OperationVisual = { highlight: FeatureNodeV2; color: string } | null;

export function buildFullModelHL(
  id: string,
  faceMap: FaceMapEntry[],
): FeatureNodeV2 | null {
  if (!faceMap.length) return null;
  return {
    id,
    feature_type: 'Blank',
    occurrences: [
      {
        centroid: [0, 0, 0] as [number, number, number],
        face_ids: faceMap.map((e) => e.face_id),
      },
    ],
  };
}

export function computeOperationVisual(
  label: string,
  v2Features: FeatureNodeV2[],
  faceMap: FaceMapEntry[],
): OperationVisual {
  const l = label.toLowerCase();
  const merge = (id: string, feats: FeatureNodeV2[], color: string): OperationVisual => {
    const hl = mergeFeaturesToHL(id, feats);
    return hl ? { highlight: hl, color } : null;
  };
  if (
    l.includes('laser') ||
    l.includes('cutting') ||
    l.includes('punch') ||
    l.includes('waterjet')
  )
    return merge(
      'op-cutting',
      v2Features.filter((f) => isPlainHole(f) || isBlankProfile(f)),
      '#3b82f6',
    );
  if (l.includes('press brake') || l.includes('bending'))
    return merge('op-bending', v2Features.filter(isBend), '#eab308');
  if (l.includes('tapping'))
    return merge(
      'op-tapping',
      v2Features.filter((f) => isPlainHole(f) && (f.diameter_mm ?? 99) <= 6.0),
      '#f26822',
    );
  if (l.includes('deburr')) {
    return merge(
      'op-deburr',
      v2Features.filter((f) => isPlainHole(f) || isBend(f)),
      '#06b6d4',
    );
  }
  if (l.includes('surface treatment') || l.includes('coating')) {
    const hl = buildFullModelHL('op-surface', faceMap);
    return hl ? { highlight: hl, color: '#93c5fd' } : null;
  }
  if (l.includes('inspection')) {
    return merge('op-inspection', v2Features, '#e2e8f0');
  }
  if (l.includes('drilling'))
    return merge(
      'op-drilling',
      v2Features.filter(
        (f) => f.feature_type === 'SimpleHole' || f.feature_type === 'MultiStepHole',
      ),
      '#8b5cf6',
    );
  if (l.includes('turning') || l.includes('milling') || l.includes('machining'))
    return merge('op-all', v2Features, '#64748b');
  if (l.includes('material drying') || l.includes('drying')) return null;
  if (l === 'mold setup' || l === 'mould setup') {
    const hl = buildFullModelHL('op-mold-setup', faceMap);
    return hl ? { highlight: hl, color: '#94a3b8' } : null;
  }
  if (
    l.includes('injection mould') ||
    l.includes('injection mold') ||
    l === 'injection'
  ) {
    const hl = buildFullModelHL('op-injection', faceMap);
    return hl ? { highlight: hl, color: '#f97316' } : null;
  }
  if (l.includes('packing') || l.includes('holding')) {
    const hl = buildFullModelHL('op-packing', faceMap);
    return hl ? { highlight: hl, color: '#fb923c' } : null;
  }
  if (l === 'cooling') {
    const hl = buildFullModelHL('op-cooling', faceMap);
    return hl ? { highlight: hl, color: '#38bdf8' } : null;
  }
  if (l === 'ejection') {
    const hl = buildFullModelHL('op-ejection', faceMap);
    return hl ? { highlight: hl, color: '#94a3b8' } : null;
  }
  if (l.includes('weight check')) {
    const hl = buildFullModelHL('op-weight-check', faceMap);
    return hl ? { highlight: hl, color: '#e2e8f0' } : null;
  }
  if (l.includes('gate trimming') || l.includes('degating') || l.includes('deflashing')) {
    const hl = buildFullModelHL('op-gate-trim', faceMap);
    return hl ? { highlight: hl, color: '#eab308' } : null;
  }
  return null;
}

export function computeFeatureNodeVisual(
  node: ProcessTreeNode,
  v2Features: FeatureNodeV2[],
  faceMap: FaceMapEntry[],
): OperationVisual {
  const merge = (id: string, feats: FeatureNodeV2[], color: string): OperationVisual => {
    const hl = mergeFeaturesToHL(id, feats);
    return hl ? { highlight: hl, color } : null;
  };
  if (node.v2FeatureId != null) {
    const exact = v2Features.find((f) => f.id === node.v2FeatureId);
    return exact ? merge(`hl-${node.v2FeatureId}`, [exact], '#f97316') : null;
  }
  if (node.faceOccurrences?.length) {
    const featureType = node.label.split(/[\s×]/)[0] ?? node.label;
    return {
      highlight: {
        id: `hl-${node.id}`,
        feature_type: featureType as FeatureNodeV2['feature_type'],
        occurrences: node.faceOccurrences.map((face_ids) => ({
          centroid: [0, 0, 0] as [number, number, number],
          face_ids,
        })),
        centroidFromFaces: true,
      },
      color: '#d97706',
    };
  }
  if (node.v2Occurrences?.length) {
    const occurrences = node.v2Occurrences.flatMap((r) => {
      const occ = v2Features.find((f) => f.id === r.featureId)?.occurrences[
        r.occurrenceIndex
      ];
      return occ ? [{ centroid: occ.centroid, face_ids: occ.face_ids }] : [];
    });
    const first = v2Features.find((f) => f.id === node.v2Occurrences![0]!.featureId);
    return occurrences.length && first
      ? {
          highlight: {
            id: `hl-${node.id}`,
            feature_type: first.feature_type,
            occurrences,
          },
          color: '#d97706',
        }
      : null;
  }
  if (node.v2FeatureIds?.length) {
    const ids = new Set(node.v2FeatureIds);
    return merge(
      `hl-${node.id}`,
      v2Features.filter((f) => ids.has(f.id)),
      '#d97706',
    );
  }
  if (node.wholePart) {
    const hl = buildFullModelHL(`hl-${node.id}`, faceMap);
    return hl ? { highlight: hl, color: '#22d3ee' } : null;
  }
  if (node.holeDiameterMm != null) {
    const targetD = Math.round(node.holeDiameterMm * 10) / 10;
    const matches = v2Features.filter(
      (f) =>
        isPlainHole(f) &&
        f.diameter_mm != null &&
        Math.round(f.diameter_mm * 10) / 10 === targetD,
    );
    const hl = mergeFeaturesToHL(`hl-hole-${targetD}`, matches);
    if (hl) return { highlight: hl, color: '#3b82f6' };
    const full = buildFullModelHL(`hl-hole-${targetD}`, faceMap);
    return full ? { highlight: full, color: '#3b82f6' } : null;
  }
  if (node.label === 'Flat Pattern') {
    const cutFeatures = v2Features.filter((f) => isPlainHole(f) || isBlankProfile(f));
    const holeHl = mergeFeaturesToHL('hl-flat-pattern', cutFeatures);
    if (holeHl) return { highlight: holeHl, color: '#38bdf8' };
    const hl = buildFullModelHL('hl-flat-pattern', faceMap);
    return hl ? { highlight: hl, color: '#38bdf8' } : null;
  }
  return null;
}

export function getVizLabel(node: ProcessTreeNode): string | null {
  const l = node.label.toLowerCase();
  if (node.id.startsWith('secondary_') || node.id.startsWith('secfeat_')) {
    return `${node.label} — ${node.wholePart ? 'whole part surface' : 'measured features'}`;
  }
  if (node.kind === 'operation') {
    if (l.includes('laser') || l.includes('cutting')) return 'Pierce holes';
    if (l.includes('press brake') || l.includes('bending')) return 'Bend lines';
    if (l.includes('tapping')) return 'Tapped holes';
    if (l.includes('deburr')) return 'All cut edges — holes & bends';
    if (l.includes('surface treatment') || l.includes('coating'))
      return 'Full exterior surface';
    if (l.includes('inspection')) return 'Holes & bends (geometric features)';
    if (l.includes('injection mould') || l.includes('injection mold'))
      return 'Cavity + core faces — full mold geometry';
    if (l.includes('gate trimming')) return 'Gate vestige — bench degating operation';
    if (l.includes('material drying')) return null;
  }
  return null;
}
