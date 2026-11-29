// What the 3D model beside the chat lights up and zooms to. It comes from the part's list of features (GET /cost-studio-features,
// a press on one of them) or from the chat (the agent's `show` event), and becomes what the app's viewer paints. Pure.
import type { PartFeature, ShownFeatures } from "@/lib/api/cost-studio-turns";

/**
 * What the viewer takes to paint a set of faces and zoom to them (components/ui/model-viewer.tsx). The faces are given by number;
 * where they are is measured from the mesh the viewer shows (`centroidFromFaces`), so nothing about position is sent or stored.
 */
export interface ModelHighlight {
  /** A new id is a new highlight: the viewer zooms again. */
  id: string;
  feature_type: string;
  /** The name the viewer writes over the model (lib/features/highlight-display.ts). */
  label: string;
  occurrences: { centroid: [number, number, number]; face_ids: number[] }[];
  centroidFromFaces: true;
}

/** The viewer's highlight for what is shown. Null: nothing is shown. */
export function highlightOf(shown: ShownFeatures | null): ModelHighlight | null {
  if (!shown || shown.faces.length === 0) return null;
  return {
    id: `shown:${shown.label}:${shown.faces.length}`, feature_type: "Shown", label: shown.label,
    occurrences: shown.faces.map(face_ids => ({ centroid: [0, 0, 0], face_ids })), centroidFromFaces: true,
  };
}

/** The one occurrence the viewer zooms in on, or null for all of them. One that is not there is none. */
export function occurrenceOf(shown: ShownFeatures | null): number | null {
  const at = shown?.occurrence ?? null;
  return shown !== null && at !== null && Number.isInteger(at) && at >= 0 && at < shown.faces.length ? at : null;
}

/** A feature of the list, shown whole. */
export const shownFrom = (feature: PartFeature): ShownFeatures => ({ label: feature.label, faces: feature.occurrences, occurrence: null });

/** Whether this feature of the list is what is shown now. Several shown together by the chat are none of the list's. */
export const isShown = (feature: PartFeature, shown: ShownFeatures | null): boolean =>
  shown !== null && shown.label === feature.label && shown.faces.length === feature.occurrences.length;

/** The next or the previous occurrence to zoom in on, going round: from "all of them", the first, or the last when going back. */
export function stepped(shown: ShownFeatures, by: 1 | -1): ShownFeatures {
  const count = shown.faces.length, at = occurrenceOf(shown);
  if (count === 0) return shown;
  return { ...shown, occurrence: at === null ? (by === 1 ? 0 : count - 1) : (at + by + count) % count };
}
