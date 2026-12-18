import type {
  PartFeature,
  ShownFeatures,
  StudioAbout,
} from '@/lib/api/cost-studio-turns';

export interface ModelHighlight {
  id: string;
  feature_type: string;
  label: string;
  occurrences: { centroid: [number, number, number]; face_ids: number[] }[];
  centroidFromFaces: true;
}

export function highlightOf(shown: ShownFeatures | null): ModelHighlight | null {
  if (!shown || shown.faces.length === 0) return null;
  return {
    id: `shown:${shown.label}:${shown.faces.length}`,
    feature_type: 'Shown',
    label: shown.label,
    occurrences: shown.faces.map((face_ids) => ({ centroid: [0, 0, 0], face_ids })),
    centroidFromFaces: true,
  };
}

export function occurrenceOf(shown: ShownFeatures | null): number | null {
  const at = shown?.occurrence ?? null;
  return shown !== null &&
    at !== null &&
    Number.isInteger(at) &&
    at >= 0 &&
    at < shown.faces.length
    ? at
    : null;
}

export const shownFrom = (feature: PartFeature): ShownFeatures => ({
  label: feature.label,
  faces: feature.occurrences,
  occurrence: null,
  ids: [feature.id],
});

export const MAX_ABOUT_LABEL = 160;

export function aboutOf(shown: ShownFeatures | null): StudioAbout | null {
  if (!shown || shown.faces.length === 0 || shown.ids.length === 0) return null;
  const label = shown.label.trim().slice(0, MAX_ABOUT_LABEL);
  return {
    ids: shown.ids,
    occurrence: shown.partial ? null : occurrenceOf(shown),
    ...(label ? { label } : {}),
  };
}

export function aboutWords(shown: ShownFeatures | null): string {
  if (!aboutOf(shown) || !shown) return '';
  const at = occurrenceOf(shown);
  return at === null ? shown.label : `${shown.label}, ${at + 1} of ${shown.faces.length}`;
}

export function pickedFeature(
  features: readonly PartFeature[],
  faceId: number,
  shown: ShownFeatures | null,
): ShownFeatures | null {
  const at = shown ? shown.faces.findIndex((faces) => faces.includes(faceId)) : -1;
  if (shown && at >= 0) return { ...shown, occurrence: at };
  let best: { feature: PartFeature; index: number; size: number } | null = null;
  for (const feature of features) {
    const index = feature.occurrences.findIndex((faces) => faces.includes(faceId));
    if (index < 0) continue;
    const size = feature.occurrences[index]?.length ?? 0;
    if (
      !best ||
      (feature.kind === 'feature' && best.feature.kind === 'surface') ||
      (feature.kind === best.feature.kind && size < best.size)
    )
      best = { feature, index, size };
  }
  return best ? { ...shownFrom(best.feature), occurrence: best.index } : null;
}

export const isShown = (feature: PartFeature, shown: ShownFeatures | null): boolean =>
  shown !== null &&
  shown.label === feature.label &&
  shown.faces.length === feature.occurrences.length;

export function stepped(shown: ShownFeatures, by: 1 | -1): ShownFeatures {
  const count = shown.faces.length,
    at = occurrenceOf(shown);
  if (count === 0) return shown;
  return {
    ...shown,
    occurrence: at === null ? (by === 1 ? 0 : count - 1) : (at + by + count) % count,
  };
}
