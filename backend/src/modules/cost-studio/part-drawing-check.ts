/**
 * Whether a part's 2D drawing and its 3D model state the same part, as the chat beside it reads it: every fact both carry (the cost
 * engines' own comparison: threads, overall size, sheet thickness, bends), and every tolerance the drawing states with where it was put
 * on the model, or why it was not. Each is in the engines' own words, with the faces it is about as the 3D model numbers them.
 *
 * Nothing is compared here: the comparison is the cost summary's (drawing-cad-consistency.ts) and the placing is the tolerance
 * engine's (auto-detect.ts). They are put in one shape.
 *
 * Pure: no engine, no database.
 */
import { drawnFaces, featureTypeWords } from './part-features';

/**
 * match: the drawing and the model state the same. mismatch: they state different things. only_drawing / only_model: one of them states
 * it and the other does not. placed: a tolerance of the drawing is on the model's features. to_place: it could not be put on a feature,
 * or was not read clearly.
 */
export type DrawingCheckOutcome = 'mismatch' | 'to_place' | 'only_drawing' | 'only_model' | 'placed' | 'match';

export interface DrawingCheckItem {
  /** Names the item within this reading of the part ("c1", "c2"), what needs a look first: what a card's entry is linked to. */
  id: string;
  /** What is compared: "Thread count", "Ø16 ±0.01". */
  what: string;
  /** What the drawing states of it, and what the model has (or the features it was placed on, by kind: "Simple holes (2)"). */
  drawing: string;
  model: string;
  outcome: DrawingCheckOutcome;
  /** The engine's own sentence. */
  why: string;
  /** The faces it is about, one list for each feature. */
  places: number[][];
}

export interface PartDrawingCheck {
  items: DrawingCheckItem[];
  /** The drawing's general tolerance note, as written; null when it states none. */
  generalTolerance: string | null;
}

/** A longer list is one nobody reads; more places than a page can light up are left out. */
export const MAX_CHECK_ITEMS = 30;
const MAX_PLACES = 200;
const ORDER: readonly DrawingCheckOutcome[] = ['mismatch', 'to_place', 'only_drawing', 'only_model', 'placed', 'match'];

interface Fact { label: string; drawingValue: string; cadValue: string; status: 'match' | 'mismatch' | 'drawing_only' | 'cad_only'; message: string; v2FeatureIds?: string[] }
interface Detected { origin: string; stated: string; status: string; reason: string; featureKeys: readonly string[]; labels: readonly string[] }
interface Detection { detected: readonly Detected[]; conflicts: ReadonlyArray<{ characteristic: string; drawingMm: number; modelMm: readonly number[]; detail: string }>; general: { text: string } | null }
interface Instance { instance: { key: string | null; featureType: string; faceIds: readonly number[] } }

const FACT_OUTCOME: Record<Fact['status'], DrawingCheckOutcome> = { match: 'match', mismatch: 'mismatch', drawing_only: 'only_drawing', cad_only: 'only_model' };

/** The faces of the model's features by their id (feature_graph_v2), one list for each occurrence. */
function facesOfFeatures(featureGraph: unknown): Map<string, number[][]> {
  const features = ((featureGraph as { feature_graph_v2?: { features?: unknown } } | null)?.feature_graph_v2?.features ?? []) as Array<{ id?: string; occurrences?: Array<{ face_ids?: number[] }> }>;
  return new Map(features.flatMap((f) => (f.id ? [[f.id, (f.occurrences ?? []).map((o) => o.face_ids ?? [])] as const] : [])));
}

/**
 * The comparison, what needs a look first. `facts` are the cost summary's drawingCadConsistency; `detection` and `instances` are the
 * tolerance engine's reading of the part (FeatureToleranceService.get). Only faces the 3D model draws are given as places.
 */
export function partDrawingCheck(facts: readonly Fact[], detection: Detection | null, instances: readonly Instance[], featureGraph: unknown): PartDrawingCheck {
  const drawn = drawnFaces(featureGraph);
  const shown = (places: ReadonlyArray<readonly number[]>): number[][] => places.map((faces) => faces.filter((face) => drawn.has(face))).filter((faces) => faces.length > 0).slice(0, MAX_PLACES);
  const byFeature = facesOfFeatures(featureGraph);
  const byKey = new Map(instances.flatMap((i) => (i.instance.key ? [[i.instance.key, i.instance] as const] : [])));
  const kinds = (keys: readonly string[]): string => {
    const count = new Map<string, number>();
    for (const key of keys) { const type = byKey.get(key)?.featureType; if (type) count.set(type, (count.get(type) ?? 0) + 1); }
    return [...count].map(([type, n]) => `${featureTypeWords(type)} (${n})`).join(', ');
  };

  const items: Omit<DrawingCheckItem, 'id'>[] = facts.map((fact) => ({
    what: fact.label, drawing: fact.drawingValue, model: fact.cadValue, outcome: FACT_OUTCOME[fact.status], why: fact.message,
    places: shown((fact.v2FeatureIds ?? []).flatMap((id) => byFeature.get(id) ?? [])),
  }));
  for (const d of detection?.detected ?? []) {
    // A drawing's note that requires nothing (a basic dimension) has nothing to place.
    if (d.origin !== 'drawing' || d.status === 'not_a_requirement') continue;
    const placed = d.status === 'interpretable';
    items.push({
      what: d.stated, drawing: d.stated, model: placed ? kinds(d.featureKeys) || d.labels.join(', ') : 'not placed', outcome: placed ? 'placed' : 'to_place', why: d.reason,
      places: shown(d.featureKeys.flatMap((key) => { const instance = byKey.get(key); return instance ? [instance.faceIds] : []; })),
    });
  }
  for (const conflict of detection?.conflicts ?? []) {
    items.push({ what: conflict.characteristic, drawing: `${conflict.drawingMm} mm`, model: conflict.modelMm.map((mm) => `${mm} mm`).join(', '), outcome: 'mismatch', why: conflict.detail, places: [] });
  }
  const ordered = ORDER.flatMap((outcome) => items.filter((item) => item.outcome === outcome)).slice(0, MAX_CHECK_ITEMS);
  return { items: ordered.map((item, index) => ({ id: `c${index + 1}`, ...item })), generalTolerance: detection?.general?.text ?? null };
}
