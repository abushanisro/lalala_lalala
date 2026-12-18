import { drawnFaces, featureTypeWords } from './part-features';

export type DrawingCheckOutcome =
  'mismatch' | 'to_place' | 'only_drawing' | 'only_model' | 'placed' | 'match';

export interface DrawingCheckItem {
  id: string;
  what: string;
  drawing: string;
  model: string;
  outcome: DrawingCheckOutcome;
  why: string;
  places: number[][];
}

export interface PartDrawingCheck {
  items: DrawingCheckItem[];
  generalTolerance: string | null;
}

export const MAX_CHECK_ITEMS = 30;
const MAX_PLACES = 200;
const ORDER: readonly DrawingCheckOutcome[] = [
  'mismatch',
  'to_place',
  'only_drawing',
  'only_model',
  'placed',
  'match',
];

interface Fact {
  label: string;
  drawingValue: string;
  cadValue: string;
  status: 'match' | 'mismatch' | 'drawing_only' | 'cad_only';
  message: string;
  v2FeatureIds?: string[];
}
interface Detected {
  origin: string;
  stated: string;
  status: string;
  reason: string;
  featureKeys: readonly string[];
  labels: readonly string[];
}
interface Detection {
  detected: readonly Detected[];
  conflicts: ReadonlyArray<{
    characteristic: string;
    drawingMm: number;
    modelMm: readonly number[];
    detail: string;
  }>;
  general: { text: string } | null;
}
interface Instance {
  instance: { key: string | null; featureType: string; faceIds: readonly number[] };
}

const FACT_OUTCOME: Record<Fact['status'], DrawingCheckOutcome> = {
  match: 'match',
  mismatch: 'mismatch',
  drawing_only: 'only_drawing',
  cad_only: 'only_model',
};

function facesOfFeatures(featureGraph: unknown): Map<string, number[][]> {
  const features = ((featureGraph as { feature_graph_v2?: { features?: unknown } } | null)
    ?.feature_graph_v2?.features ?? []) as Array<{
    id?: string;
    occurrences?: Array<{ face_ids?: number[] }>;
  }>;
  return new Map(
    features.flatMap((f) =>
      f.id ? [[f.id, (f.occurrences ?? []).map((o) => o.face_ids ?? [])] as const] : [],
    ),
  );
}

export function partDrawingCheck(
  facts: readonly Fact[],
  detection: Detection | null,
  instances: readonly Instance[],
  featureGraph: unknown,
): PartDrawingCheck {
  const drawn = drawnFaces(featureGraph);
  const shown = (places: ReadonlyArray<readonly number[]>): number[][] =>
    places
      .map((faces) => faces.filter((face) => drawn.has(face)))
      .filter((faces) => faces.length > 0)
      .slice(0, MAX_PLACES);
  const byFeature = facesOfFeatures(featureGraph);
  const byKey = new Map(
    instances.flatMap((i) =>
      i.instance.key ? [[i.instance.key, i.instance] as const] : [],
    ),
  );
  const kinds = (keys: readonly string[]): string => {
    const count = new Map<string, number>();
    for (const key of keys) {
      const type = byKey.get(key)?.featureType;
      if (type) count.set(type, (count.get(type) ?? 0) + 1);
    }
    return [...count].map(([type, n]) => `${featureTypeWords(type)} (${n})`).join(', ');
  };

  const items: Omit<DrawingCheckItem, 'id'>[] = facts.map((fact) => ({
    what: fact.label,
    drawing: fact.drawingValue,
    model: fact.cadValue,
    outcome: FACT_OUTCOME[fact.status],
    why: fact.message,
    places: shown((fact.v2FeatureIds ?? []).flatMap((id) => byFeature.get(id) ?? [])),
  }));
  for (const d of detection?.detected ?? []) {
    if (d.origin !== 'drawing' || d.status === 'not_a_requirement') continue;
    const placed = d.status === 'interpretable';
    items.push({
      what: d.stated,
      drawing: d.stated,
      model: placed ? kinds(d.featureKeys) || d.labels.join(', ') : 'not placed',
      outcome: placed ? 'placed' : 'to_place',
      why: d.reason,
      places: shown(
        d.featureKeys.flatMap((key) => {
          const instance = byKey.get(key);
          return instance ? [instance.faceIds] : [];
        }),
      ),
    });
  }
  for (const conflict of detection?.conflicts ?? []) {
    items.push({
      what: conflict.characteristic,
      drawing: `${conflict.drawingMm} mm`,
      model: conflict.modelMm.map((mm) => `${mm} mm`).join(', '),
      outcome: 'mismatch',
      why: conflict.detail,
      places: [],
    });
  }
  const ordered = ORDER.flatMap((outcome) =>
    items.filter((item) => item.outcome === outcome),
  ).slice(0, MAX_CHECK_ITEMS);
  return {
    items: ordered.map((item, index) => ({ id: `c${index + 1}`, ...item })),
    generalTolerance: detection?.general?.text ?? null,
  };
}
