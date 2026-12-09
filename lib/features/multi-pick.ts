// Several things selected on the 3D model at once (a click with Ctrl, Cmd or Shift held adds one or takes it back): instances of
// extracted features, and single faces that no feature owns (a flat on a pin, an end face). Also the whole of a feature selected from
// one of its instances, and every loose face of one kind from one of them. Pure: the page keeps the picks, the viewer lights what
// `picksHighlight` returns, and the card and the Selected tab read the picks together.
import type { FaceGraph, FeatureNodeV2 } from '@/lib/types/manufacturing';

/** One instance of an extracted feature: the feature and which of its occurrences. */
export interface PickedInstance { featureId: string; occurrenceIndex: number }
/** One B-Rep face that no extracted feature owns. */
export interface PickedFace { faceId: number }
/** One thing picked on the model. */
export type ModelPick = PickedInstance | PickedFace;

export const isFacePick = (p: ModelPick): p is PickedFace => 'faceId' in p;
/** The feature instances among the picks. */
export const instancePicks = (picks: readonly ModelPick[]): PickedInstance[] => picks.filter((p): p is PickedInstance => !isFacePick(p));
/** The faces picked on their own (in no feature), by id. */
export const loosePickedFaces = (picks: readonly ModelPick[]): number[] => picks.filter(isFacePick).map((p) => p.faceId);

/** The id of the highlight that stands for several picks. Never a feature's own id. */
export const PICKS_ID_PREFIX = 'picks:';
export const isPicksHighlight = (id: string | null | undefined): boolean => !!id?.startsWith(PICKS_ID_PREFIX);

const keyOf = (p: ModelPick) => (isFacePick(p) ? `face#${String(p.faceId)}` : `${p.featureId}#${String(p.occurrenceIndex)}`);
const same = (a: ModelPick, b: ModelPick) => keyOf(a) === keyOf(b);
/** One text for a set of picks, equal exactly when the picks are: for a hook's dependency. */
export const picksKey = (picks: readonly ModelPick[]): string => picks.map(keyOf).join(',');

/** The picks after a modifier click on an instance or a loose face: added when it is not among them, taken back when it is. */
export function togglePick(picks: readonly ModelPick[], hit: ModelPick): ModelPick[] {
  return picks.some((p) => same(p, hit)) ? picks.filter((p) => !same(p, hit)) : [...picks, hit];
}

/**
 * The picks after a modifier click on something that stands for several instances (a tree row): those not picked yet are added; when
 * every one is picked already, all are taken back.
 */
export function toggleGroup(picks: readonly ModelPick[], group: readonly ModelPick[]): ModelPick[] {
  const picked = (g: ModelPick) => picks.some((p) => same(p, g));
  if (group.every(picked)) return picks.filter((p) => !group.some((g) => same(p, g)));
  return [...picks, ...group.filter((g) => !picked(g))];
}

/** Every instance of a feature: the whole feature, selected from one of its instances. */
export function wholeFeaturePicks(feature: Pick<FeatureNodeV2, 'id' | 'occurrences'>): PickedInstance[] {
  return feature.occurrences.map((_, occurrenceIndex) => ({ featureId: feature.id, occurrenceIndex }));
}

/** How many instances of the picked features are not picked yet: what "select all" would add. Zero when the picks are whole features. */
export function unpickedInstances(picks: readonly ModelPick[], features: readonly FeatureNodeV2[]): number {
  const instances = instancePicks(picks);
  const ids = new Set(instances.map((p) => p.featureId));
  const all = features.filter((f) => ids.has(f.id)).reduce((n, f) => n + f.occurrences.length, 0);
  const valid = instances.filter((p) => features.some((f) => f.id === p.featureId && f.occurrences[p.occurrenceIndex])).length;
  return Math.max(0, all - valid);
}

/** The picks grown to every instance of each feature they touch, in the features' own order; loose faces stay picked. */
export function completedPicks(picks: readonly ModelPick[], features: readonly FeatureNodeV2[]): ModelPick[] {
  const ids = new Set(instancePicks(picks).map((p) => p.featureId));
  return [...features.filter((f) => ids.has(f.id)).flatMap(wholeFeaturePicks), ...picks.filter(isFacePick)];
}

const surfaceKind = (surfaceType: string) => surfaceType.toLowerCase().replace(/[^a-z]/g, '');

/**
 * The loose faces of the same kind of surface as the picked ones (every flat when a flat is picked), from the faces no feature owns:
 * what "select all" adds to a selection of loose faces. In the given order; the picked ones are among them.
 */
export function looseFacesLike(picked: readonly number[], faceGraph: FaceGraph | null | undefined, facesInNoFeature: readonly number[]): number[] {
  const kinds = new Set(picked.flatMap((id) => { const face = faceGraph?.face_attributes[id]; return face ? [surfaceKind(face.surface_type)] : []; }));
  if (!faceGraph || kinds.size === 0) return [];
  return facesInNoFeature.filter((id) => { const face = faceGraph.face_attributes[id]; return !!face && kinds.has(surfaceKind(face.surface_type)); });
}

interface Lit { occurrences?: readonly { face_ids?: readonly number[] }[] }

/**
 * The instances a highlight lights in full (a row of the Manufacturing Process tree lights its features): every occurrence of a feature
 * whose faces are all among the highlight's. What a modifier click on that row adds to the picks.
 */
export function picksOfHighlight(highlight: Lit | null | undefined, features: readonly FeatureNodeV2[]): PickedInstance[] {
  const lit = new Set((highlight?.occurrences ?? []).flatMap((o) => o.face_ids ?? []));
  if (lit.size === 0) return [];
  return features.flatMap((f) => f.occurrences.flatMap((o, occurrenceIndex) => (
    o.face_ids.length > 0 && o.face_ids.every((id) => lit.has(id)) ? [{ featureId: f.id, occurrenceIndex }] : []
  )));
}

/** The B-Rep faces the picks own, each once: those of the picked instances, and the loose faces. */
export function facesOfPicks(picks: readonly ModelPick[], features: readonly FeatureNodeV2[]): number[] {
  const byId = new Map(features.map((f) => [f.id, f]));
  return [...new Set(picks.flatMap((p) => (isFacePick(p) ? [p.faceId] : byId.get(p.featureId)?.occurrences[p.occurrenceIndex]?.face_ids ?? [])))];
}

/**
 * The picks as one highlight: a feature node holding exactly the picked occurrences (a loose face is an occurrence of its one face), so
 * the model lights them together. Picks within ONE feature keep that feature's own measurements and operation (it is that feature,
 * narrowed to the picked instances); anything else carries only the faces. Null when no pick names something that exists.
 */
export function picksHighlight(picks: readonly ModelPick[], features: readonly FeatureNodeV2[]): FeatureNodeV2 | null {
  const byId = new Map(features.map((f) => [f.id, f]));
  interface Found { pick: ModelPick; feature: FeatureNodeV2 | null; occurrence: FeatureNodeV2['occurrences'][number] }
  const found = picks.flatMap((p): Found[] => {
    if (isFacePick(p)) return [{ pick: p, feature: null, occurrence: { centroid: [0, 0, 0], face_ids: [p.faceId] } }];
    const feature = byId.get(p.featureId);
    const occurrence = feature?.occurrences[p.occurrenceIndex];
    return feature && occurrence ? [{ pick: p, feature, occurrence }] : [];
  });
  const first = found[0];
  if (!first) return null;
  const id = `${PICKS_ID_PREFIX}${picksKey(found.map((x) => x.pick))}`;
  const occurrences = found.map((x) => x.occurrence);
  const owner = first.feature;
  if (owner && found.every((x) => x.feature?.id === owner.id)) return { ...owner, id, occurrences };
  // Of no one type: nothing a single kind of feature is drawn with (a hole's disc, a bend's zone) applies to a mixed selection.
  return { id, feature_type: 'PlanarFace', occurrences };
}
