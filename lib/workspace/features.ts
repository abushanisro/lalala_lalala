// What the 3D model beside the chat lights up and zooms to. It comes from the part's list of features (GET /cost-studio-features:
// a click on a face of the model selects the feature that has it) or from the chat (the agent's `show` event), and becomes what
// the app's viewer paints. Pure.
import type { PartFeature, ShownFeatures, StudioAbout } from "@/lib/api/cost-studio-turns";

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
export const shownFrom = (feature: PartFeature): ShownFeatures => ({ label: feature.label, faces: feature.occurrences, occurrence: null, ids: [feature.id] });

/** How long the name of a selection may be as the server takes it (backend part-features MAX_SELECTION_NAME). */
export const MAX_ABOUT_LABEL = 160;

/**
 * What is shown is what is selected, and the next message is about it. As the server takes it: the ids and the occurrence zoomed in
 * on (it reads what they are from the part's own analysis), and the name the selection has where it was chosen, so "this" can be
 * matched to the entry of a card. An occurrence is sent only when it counts among the features' own occurrences: for a selection
 * of some of them (`partial`) it would name another one. Null when nothing is shown.
 */
export function aboutOf(shown: ShownFeatures | null): StudioAbout | null {
  if (!shown || shown.faces.length === 0 || shown.ids.length === 0) return null;
  const label = shown.label.trim().slice(0, MAX_ABOUT_LABEL);
  return { ids: shown.ids, occurrence: shown.partial ? null : occurrenceOf(shown), ...(label ? { label } : {}) };
}

/** The selection in words, for the chip over the prompt and under the message it went with: "Undrafted Faces, 2 of 4". Empty when nothing is selected. */
export function aboutWords(shown: ShownFeatures | null): string {
  if (!aboutOf(shown) || !shown) return "";
  const at = occurrenceOf(shown);
  return at === null ? shown.label : `${shown.label}, ${at + 1} of ${shown.faces.length}`;
}

/**
 * What a click on a face of the model selects. While something is shown and the face is one of its faces: that occurrence of it.
 * Else the entry of the part's list that has the face: a recognised feature before a kind of surface, and of several the one whose
 * occurrence has the fewest faces (the most particular). Null when the list has no entry with the face.
 */
export function pickedFeature(features: readonly PartFeature[], faceId: number, shown: ShownFeatures | null): ShownFeatures | null {
  const at = shown ? shown.faces.findIndex(faces => faces.includes(faceId)) : -1;
  if (shown && at >= 0) return { ...shown, occurrence: at };
  let best: { feature: PartFeature; index: number; size: number } | null = null;
  for (const feature of features) {
    const index = feature.occurrences.findIndex(faces => faces.includes(faceId));
    if (index < 0) continue;
    const size = feature.occurrences[index]?.length ?? 0;
    if (!best || (feature.kind === "feature" && best.feature.kind === "surface") || (feature.kind === best.feature.kind && size < best.size)) best = { feature, index, size };
  }
  return best ? { ...shownFrom(best.feature), occurrence: best.index } : null;
}

/** Whether this feature of the list is what is shown now. Several shown together by the chat are none of the list's. */
export const isShown = (feature: PartFeature, shown: ShownFeatures | null): boolean =>
  shown !== null && shown.label === feature.label && shown.faces.length === feature.occurrences.length;

/** The next or the previous occurrence to zoom in on, going round: from "all of them", the first, or the last when going back. */
export function stepped(shown: ShownFeatures, by: 1 | -1): ShownFeatures {
  const count = shown.faces.length, at = occurrenceOf(shown);
  if (count === 0) return shown;
  return { ...shown, occurrence: at === null ? (by === 1 ? 0 : count - 1) : (at + by + count) % count };
}
