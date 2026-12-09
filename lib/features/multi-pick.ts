// Several feature instances selected on the 3D model at once (a click with Ctrl, Cmd or Shift held adds one or takes it back), and the
// whole of a feature selected from one of its instances. Pure: the page keeps the picks, the viewer lights what `picksHighlight` returns,
// and the card and the Selected tab read it as they read any selected feature.
import type { FeatureNodeV2 } from '@/lib/types/manufacturing';

/** One instance of an extracted feature: the feature and which of its occurrences. */
export interface PickedInstance { featureId: string; occurrenceIndex: number }

/** The id of the highlight that stands for several picks. Never a feature's own id. */
export const PICKS_ID_PREFIX = 'picks:';
export const isPicksHighlight = (id: string | null | undefined): boolean => !!id?.startsWith(PICKS_ID_PREFIX);

const same = (a: PickedInstance, b: PickedInstance) => a.featureId === b.featureId && a.occurrenceIndex === b.occurrenceIndex;

/** The picks after a modifier click on an instance: added when it is not among them, taken back when it is. */
export function togglePick(picks: readonly PickedInstance[], hit: PickedInstance): PickedInstance[] {
  return picks.some((p) => same(p, hit)) ? picks.filter((p) => !same(p, hit)) : [...picks, hit];
}

/** Every instance of a feature: the whole feature, selected from one of its instances. */
export function wholeFeaturePicks(feature: Pick<FeatureNodeV2, 'id' | 'occurrences'>): PickedInstance[] {
  return feature.occurrences.map((_, occurrenceIndex) => ({ featureId: feature.id, occurrenceIndex }));
}

/** How many instances of the picked features are not picked yet: what "select all" would add. Zero when the picks are whole features. */
export function unpickedInstances(picks: readonly PickedInstance[], features: readonly FeatureNodeV2[]): number {
  const ids = new Set(picks.map((p) => p.featureId));
  const all = features.filter((f) => ids.has(f.id)).reduce((n, f) => n + f.occurrences.length, 0);
  const valid = picks.filter((p) => features.some((f) => f.id === p.featureId && f.occurrences[p.occurrenceIndex])).length;
  return Math.max(0, all - valid);
}

/** The picks grown to every instance of each feature they touch, in the features' own order. */
export function completedPicks(picks: readonly PickedInstance[], features: readonly FeatureNodeV2[]): PickedInstance[] {
  const ids = new Set(picks.map((p) => p.featureId));
  return features.filter((f) => ids.has(f.id)).flatMap(wholeFeaturePicks);
}

/**
 * The picks as one highlight: a feature node holding exactly the picked occurrences, so the model lights them together and what reads
 * a selected feature (the card on the viewer, the Selected tab) reads them all. Picks within ONE feature keep that feature's own
 * measurements and operation (it is that feature, narrowed to the picked instances); picks across features carry only the faces, and
 * readers find the features by the faces they own. Null when no pick names an occurrence that exists.
 */
export function picksHighlight(picks: readonly PickedInstance[], features: readonly FeatureNodeV2[]): FeatureNodeV2 | null {
  const byId = new Map(features.map((f) => [f.id, f]));
  const found = picks.flatMap((p) => {
    const feature = byId.get(p.featureId);
    const occurrence = feature?.occurrences[p.occurrenceIndex];
    return feature && occurrence ? [{ pick: p, feature, occurrence }] : [];
  });
  const first = found[0];
  if (!first) return null;
  const id = `${PICKS_ID_PREFIX}${found.map((x) => `${x.pick.featureId}#${String(x.pick.occurrenceIndex)}`).join(',')}`;
  const occurrences = found.map((x) => x.occurrence);
  const oneFeature = found.every((x) => x.feature.id === first.feature.id);
  return oneFeature
    ? { ...first.feature, id, occurrences }
    : { id, feature_type: first.feature.feature_type, occurrences };
}
