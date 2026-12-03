/**
 * The faces of a part's model that no extracted feature owns, so the 3D viewer can colour all of them at once: until now a face outside
 * every feature was found only by clicking it. Such a face has no operation of its own in the cost.
 *
 * Built only from the stored analysis (feature_graph_v2: the features' face ids against the face map the model is drawn from); nothing is
 * estimated. Pure: no React, no fetch.
 */

/** What is read of a part's stored analysis. Every level may be missing: an analysis from before face maps were stored has none. */
interface StoredAnalysis {
  feature_graph_v2?: {
    metadata?: { face_map?: readonly { face_id: number; tri_count: number }[] | null } | null;
    features?: readonly { occurrences?: readonly { face_ids?: readonly number[] | null }[] | null }[] | null;
  } | null;
}

export interface FacesInNoFeature {
  /** The faces no feature owns, lowest id first. */
  faceIds: number[];
  /** How many faces no feature owns. */
  count: number;
  /** How many faces the model is drawn from. */
  total: number;
  /** count over total, from 0 to 1. */
  share: number;
}

/**
 * The faces of the face map that are in no occurrence of any feature. A face id a feature names that the face map does not have is
 * ignored, and so is a face the mesh has no triangles for: it is not drawn, so it can be neither seen nor coloured.
 * Null when there is no analysis or no face map: nothing can be said about the faces, which is not the same as none being left out.
 */
export function facesInNoFeature(featureGraph: StoredAnalysis | null | undefined): FacesInNoFeature | null {
  const graph = featureGraph?.feature_graph_v2;
  if (!graph) return null;
  const drawn = new Set((graph.metadata?.face_map ?? []).filter((entry) => entry.tri_count > 0).map((entry) => entry.face_id));
  if (drawn.size === 0) return null;
  const owned = new Set<number>();
  for (const feature of graph.features ?? []) {
    for (const occurrence of feature.occurrences ?? []) {
      for (const faceId of occurrence.face_ids ?? []) owned.add(faceId);
    }
  }
  const faceIds = [...drawn].filter((faceId) => !owned.has(faceId)).sort((a, b) => a - b);
  return { faceIds, count: faceIds.length, total: drawn.size, share: faceIds.length / drawn.size };
}

/** The viewer's colour for these faces: magenta, which no selected feature, operation or risk level is painted in. */
export const FACES_IN_NO_FEATURE_COLOR = '#d946ef';

/** What the viewer takes to paint a set of faces (components/ui/model-viewer.tsx), with the name it writes over the model. */
export interface FacesInNoFeatureHighlight {
  id: string;
  feature_type: string;
  label: string;
  occurrences: { centroid: [number, number, number]; face_ids: number[] }[];
  centroidFromFaces: true;
}

/**
 * Those faces as a highlight for the viewer, one occurrence a face, so the viewer's own count is the number of faces. Where they are is
 * not known here: the viewer measures it from the faces' own triangles (centroidFromFaces), as it does for every highlight built from
 * faces alone. Null when there is nothing to colour.
 */
export function facesInNoFeatureHighlight(faces: FacesInNoFeature | null | undefined): FacesInNoFeatureHighlight | null {
  if (!faces || faces.count === 0) return null;
  return {
    // The count is in the id: after a new analysis the highlight is a new one, and the viewer brings it into view again.
    id: `faces-in-no-feature:${faces.count}`,
    feature_type: 'FacesInNoFeature',
    label: 'Faces in no feature',
    occurrences: faces.faceIds.map((faceId) => ({ centroid: [0, 0, 0], face_ids: [faceId] })),
    centroidFromFaces: true,
  };
}

/** "12.5%", "0.4%", "100%": the share of the faces, to one decimal when it is not a whole number. */
export function facesInNoFeatureShare(faces: FacesInNoFeature): string {
  return `${(faces.share * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
}
