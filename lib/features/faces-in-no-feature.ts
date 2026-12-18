interface StoredAnalysis {
  feature_graph_v2?: {
    metadata?: {
      face_map?: readonly { face_id: number; tri_count: number }[] | null;
    } | null;
    features?:
      | readonly {
          occurrences?: readonly { face_ids?: readonly number[] | null }[] | null;
        }[]
      | null;
  } | null;
}

export interface FacesInNoFeature {
  faceIds: number[];
  count: number;
  total: number;
  share: number;
}

export function facesInNoFeature(
  featureGraph: StoredAnalysis | null | undefined,
): FacesInNoFeature | null {
  const graph = featureGraph?.feature_graph_v2;
  if (!graph) return null;
  const drawn = new Set(
    (graph.metadata?.face_map ?? [])
      .filter((entry) => entry.tri_count > 0)
      .map((entry) => entry.face_id),
  );
  if (drawn.size === 0) return null;
  const owned = new Set<number>();
  for (const feature of graph.features ?? []) {
    for (const occurrence of feature.occurrences ?? []) {
      for (const faceId of occurrence.face_ids ?? []) owned.add(faceId);
    }
  }
  const faceIds = [...drawn].filter((faceId) => !owned.has(faceId)).sort((a, b) => a - b);
  return {
    faceIds,
    count: faceIds.length,
    total: drawn.size,
    share: faceIds.length / drawn.size,
  };
}

export const FACES_IN_NO_FEATURE_COLOR = '#d946ef';

export interface FacesInNoFeatureHighlight {
  id: string;
  feature_type: string;
  label: string;
  occurrences: { centroid: [number, number, number]; face_ids: number[] }[];
  centroidFromFaces: true;
}

export function facesInNoFeatureHighlight(
  faces: FacesInNoFeature | null | undefined,
): FacesInNoFeatureHighlight | null {
  if (!faces || faces.count === 0) return null;
  return {
    id: `faces-in-no-feature:${faces.count}`,
    feature_type: 'FacesInNoFeature',
    label: 'Faces in no feature',
    occurrences: faces.faceIds.map((faceId) => ({
      centroid: [0, 0, 0],
      face_ids: [faceId],
    })),
    centroidFromFaces: true,
  };
}

export function facesInNoFeatureShare(faces: FacesInNoFeature): string {
  return `${(faces.share * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
}
