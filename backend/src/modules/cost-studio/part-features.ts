type Row = Record<string, unknown>;

export interface PartFeature {
  id: string;
  kind: 'feature' | 'surface';
  label: string;
  occurrences: number[][];
}

type Facts = Record<string, number | string | boolean>;
export interface OccurrenceSource {
  featureId: string;
  occurrenceIndex: number;
}
interface Entry extends PartFeature {
  detail: string | null;
  facts: Facts[];
  sources: (OccurrenceSource | null)[];
}

export const MAX_PART_FEATURES = 60;
export const MAX_SELECTED = 12;

const SURFACES: readonly (readonly [string, string])[] = [
  ['plane', 'Flat faces'],
  ['cylinder', 'Cylindrical faces'],
  ['cone', 'Conical faces'],
  ['sphere', 'Spherical faces'],
  ['torus', 'Toroidal faces'],
];
const FREE_FORM = ['free', 'Free-form faces'] as const;
const NOT_FACTS = new Set([
  'centroid',
  'face_ids',
  'faces',
  'normal',
  'axis',
  'position',
  'bbox',
  'id',
]);
const MAX_FACTS = 10;

const row = (value: unknown): Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Row)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const positive = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

function factsOf(stored: Row): Facts {
  const facts: Facts = {};
  for (const [key, value] of Object.entries(stored)) {
    if (NOT_FACTS.has(key) || Object.keys(facts).length >= MAX_FACTS) continue;
    if (typeof value === 'number' && Number.isFinite(value))
      facts[key] = Math.round(value * 1000) / 1000;
    else if (typeof value === 'boolean') facts[key] = value;
    else if (typeof value === 'string' && value.trim() !== '' && value.length <= 60)
      facts[key] = value.trim();
  }
  return facts;
}

export function featureTypeWords(type: string): string {
  const words = type
    .replace(/V\d+$/, '')
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  if (!words) return type;
  const plural = /(s|x|z|ch|sh)$/.test(words) ? `${words}es` : `${words}s`;
  return plural.charAt(0).toUpperCase() + plural.slice(1);
}

function labelOf(feature: Row): string {
  const own = typeof feature['label'] === 'string' ? feature['label'].trim() : '';
  if (own) return own;
  const radius = positive(row(list(feature['occurrences'])[0])['radius_mm']),
    diameter = positive(feature['diameter_mm']);
  const size =
    radius !== null
      ? `R${radius.toFixed(1)} mm`
      : diameter !== null
        ? `Ø${diameter.toFixed(1)} mm`
        : '';
  const variant =
    typeof feature['variant'] === 'string' &&
    feature['variant'].trim() !== '' &&
    feature['variant'] !== 'default'
      ? feature['variant'].trim()
      : '';
  const type =
    typeof feature['feature_type'] === 'string' ? feature['feature_type'] : 'Feature';
  return [[featureTypeWords(type), size].filter(Boolean).join(' '), variant]
    .filter(Boolean)
    .join(', ');
}

export function drawnFaces(featureGraph: unknown): Set<number> {
  const graph = row(featureGraph),
    v2 = row(graph['feature_graph_v2']);
  const map =
    list(row(v2['metadata'])['face_map']).length > 0
      ? list(row(v2['metadata'])['face_map'])
      : list(row(graph['machining_features'])['face_map']);
  return new Set(
    map
      .map((entry) => row(entry)['face_id'])
      .filter((id): id is number => Number.isInteger(id)),
  );
}

function entriesOf(featureGraph: unknown): Entry[] {
  const graph = row(featureGraph),
    v2 = row(graph['feature_graph_v2']);
  const drawn = drawnFaces(featureGraph);
  if (drawn.size === 0) return [];

  const byLabel = new Map<
    string,
    {
      occurrences: number[][];
      facts: Facts[];
      sources: (OccurrenceSource | null)[];
      detail: string | null;
    }
  >();
  for (const feature of list(v2['features']).map(row)) {
    const featureId = typeof feature['id'] === 'string' ? feature['id'] : null;
    const found = list(feature['occurrences'])
      .map(row)
      .map((occurrence, occurrenceIndex) => ({
        faces: list(occurrence['face_ids']).filter(
          (id): id is number => typeof id === 'number' && drawn.has(id),
        ),
        facts: factsOf(occurrence),
        source: featureId === null ? null : { featureId, occurrenceIndex },
      }))
      .filter((occurrence) => occurrence.faces.length > 0);
    if (found.length === 0) continue;
    const label = labelOf(feature),
      was = byLabel.get(label);
    const detail =
      typeof feature['description'] === 'string' && feature['description'].trim() !== ''
        ? feature['description'].trim().slice(0, 300)
        : null;
    byLabel.set(label, {
      occurrences: [...(was?.occurrences ?? []), ...found.map((o) => o.faces)],
      facts: [...(was?.facts ?? []), ...found.map((o) => o.facts)],
      sources: [...(was?.sources ?? []), ...found.map((o) => o.source)],
      detail: was?.detail ?? detail,
    });
  }
  const features = [...byLabel]
    .sort((a, b) => b[1].occurrences.length - a[1].occurrences.length)
    .slice(0, MAX_PART_FEATURES)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, entry], index): Entry => ({
      id: `f${index + 1}`,
      kind: 'feature',
      label,
      ...entry,
    }));

  const byKind = new Map<string, { occurrences: number[][]; facts: Facts[] }>();
  list(row(graph['face_graph'])['face_attributes']).forEach((face, id) => {
    if (!drawn.has(id)) return;
    const stated = row(face)['surface_type'];
    const kind = typeof stated === 'string' ? stated.trim().toLowerCase() : '';
    if (!kind) return;
    const key = SURFACES.some(([known]) => known === kind) ? kind : FREE_FORM[0],
      was = byKind.get(key);
    byKind.set(key, {
      occurrences: [...(was?.occurrences ?? []), [id]],
      facts: [...(was?.facts ?? []), factsOf(row(face))],
    });
  });
  const surfaces = [...SURFACES, FREE_FORM].flatMap(([kind, label]): Entry[] => {
    const entry = byKind.get(kind);
    return entry
      ? [
          {
            id: `s:${kind}`,
            kind: 'surface',
            label,
            detail: null,
            sources: entry.occurrences.map(() => null),
            ...entry,
          },
        ]
      : [];
  });
  return [...features, ...surfaces];
}

export function partFeatures(featureGraph: unknown): PartFeature[] {
  return entriesOf(featureGraph).map(({ id, kind, label, occurrences }) => ({
    id,
    kind,
    label,
    occurrences,
  }));
}

export function featureSources(
  featureGraph: unknown,
): Map<string, (OccurrenceSource | null)[]> {
  return new Map(
    entriesOf(featureGraph)
      .filter((entry) => entry.kind === 'feature')
      .map((entry) => [entry.id, entry.sources]),
  );
}

export function entriesHolding(
  features: readonly PartFeature[],
  faces: readonly number[],
): string[] {
  const wanted = new Set(faces);
  const holding = features
    .map((feature) => ({
      feature,
      held: feature.occurrences.reduce(
        (n, occurrence) => n + occurrence.filter((face) => wanted.has(face)).length,
        0,
      ),
    }))
    .filter((entry) => entry.held > 0);
  const recognised = holding.filter((entry) => entry.feature.kind === 'feature');
  return (recognised.length > 0 ? recognised : holding)
    .sort((a, b) => b.held - a.held)
    .slice(0, MAX_SELECTED)
    .map((entry) => entry.feature.id);
}

export const MAX_SELECTION_NAME = 160;

export function selectionWords(
  featureGraph: unknown,
  ids: readonly string[],
  occurrence: number | null,
  named: string | null = null,
): string | null {
  const entries = entriesOf(featureGraph);
  const selected = [...new Set(ids)]
    .slice(0, MAX_SELECTED)
    .flatMap((id) => entries.filter((entry) => entry.id === id));
  if (selected.length === 0) return null;
  const one = selected.length === 1 ? selected[0] : undefined;
  const at =
    one &&
    occurrence !== null &&
    Number.isInteger(occurrence) &&
    occurrence >= 0 &&
    occurrence < one.occurrences.length
      ? occurrence
      : null;
  const name = (named ?? '')
    .replace(/["\n\r]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SELECTION_NAME);
  const own = selected.map((entry) => entry.label);
  const card =
    name !== '' && name !== own.join(', ') && !own.includes(name)
      ? `Chosen from a card in the chat, where it is named "${name}". It is of:\n`
      : '';
  return (
    card +
    selected
      .map((entry) => {
        const facts =
          entry === one && at !== null
            ? Object.entries(entry.facts[at] ?? {})
                .map(([key, value]) => `${key} ${String(value)}`)
                .join(', ')
            : '';
        return [
          `${entry.label} (id ${entry.id}; ${entry.occurrences.length} in the part).`,
          entry.detail ? `The analysis says: ${entry.detail}` : '',
          entry === one && at !== null
            ? `Selected: number ${at + 1} of ${entry.occurrences.length}${facts ? `, measured as: ${facts}` : ''}.`
            : '',
        ]
          .filter(Boolean)
          .join(' ');
      })
      .join('\n')
  );
}
