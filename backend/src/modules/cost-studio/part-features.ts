/**
 * What of a part can be pointed at in its 3D model: the features its analysis recognised, and its faces by the kind of surface they
 * are. Each comes with the faces of every occurrence, as the model numbers them (the viewer paints a face by that number). Read from
 * the part's stored analysis: nothing is recognised or measured here.
 *
 * Pure: no database.
 */
type Row = Record<string, unknown>;

export interface PartFeature {
  /** Names the entry within this analysis of the part ("f3", "s:plane"): what the chat and the page ask to be shown. */
  id: string;
  kind: 'feature' | 'surface';
  /** "Simple holes Ø6.6 mm", "Undrafted Faces", "Flat faces". */
  label: string;
  /** The faces of each occurrence. */
  occurrences: number[][];
}

/** What the analysis measured of one occurrence, as it stored it: sizes, angles, a kind. Never a position or a face number. */
type Facts = Record<string, number | string | boolean>;
/** Which of the analysis's own features an occurrence of an entry is (feature_graph_v2): its id there and its place among that feature's occurrences. */
export interface OccurrenceSource { featureId: string; occurrenceIndex: number }
/**
 * An entry with what the analysis says of it: its own words for the feature, the facts of each occurrence, and which of the analysis's
 * features each occurrence is (null for a surface, which is no feature).
 */
interface Entry extends PartFeature { detail: string | null; facts: Facts[]; sources: (OccurrenceSource | null)[] }

/** A longer list is one nobody reads: the features with the most occurrences stay. */
export const MAX_PART_FEATURES = 60;
/** How many ids a selection or a request to show may name. */
export const MAX_SELECTED = 12;

/** The kinds of surface an analysis names, in the order they are listed; any other kind (a spline, a swept or revolved face) is free-form. */
const SURFACES: readonly (readonly [string, string])[] = [
  ['plane', 'Flat faces'], ['cylinder', 'Cylindrical faces'], ['cone', 'Conical faces'], ['sphere', 'Spherical faces'], ['torus', 'Toroidal faces'],
];
const FREE_FORM = ['free', 'Free-form faces'] as const;
/** What says where an occurrence is, not what it is: left out of its facts. */
const NOT_FACTS = new Set(['centroid', 'face_ids', 'faces', 'normal', 'axis', 'position', 'bbox', 'id']);
const MAX_FACTS = 10;

const row = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const positive = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

/** The plain values of a stored record: numbers to three decimals, short words, yes or no. */
function factsOf(stored: Row): Facts {
  const facts: Facts = {};
  for (const [key, value] of Object.entries(stored)) {
    if (NOT_FACTS.has(key) || Object.keys(facts).length >= MAX_FACTS) continue;
    if (typeof value === 'number' && Number.isFinite(value)) facts[key] = Math.round(value * 1000) / 1000;
    else if (typeof value === 'boolean') facts[key] = value;
    else if (typeof value === 'string' && value.trim() !== '' && value.length <= 60) facts[key] = value.trim();
  }
  return facts;
}

/**
 * A catalog feature type as words, in the plural: "SimpleHole" is "Simple holes", "PocketV2" is "Pockets". The same rule as the
 * part page's Geometry tab (lib/features/geometry-feature-rows.ts), so a feature has one name in the application.
 */
export function featureTypeWords(type: string): string {
  const words = type.replace(/V\d+$/, '').replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase();
  if (!words) return type;
  const plural = /(s|x|z|ch|sh)$/.test(words) ? `${words}es` : `${words}s`;
  return plural.charAt(0).toUpperCase() + plural.slice(1);
}

/** A recognised feature in words: the analysis's own label when it gives one, else its type with the size and variant it was measured with. */
function labelOf(feature: Row): string {
  const own = typeof feature['label'] === 'string' ? feature['label'].trim() : '';
  if (own) return own;
  const radius = positive(row(list(feature['occurrences'])[0])['radius_mm']), diameter = positive(feature['diameter_mm']);
  const size = radius !== null ? `R${radius.toFixed(1)} mm` : diameter !== null ? `Ø${diameter.toFixed(1)} mm` : '';
  const variant = typeof feature['variant'] === 'string' && feature['variant'].trim() !== '' && feature['variant'] !== 'default' ? feature['variant'].trim() : '';
  const type = typeof feature['feature_type'] === 'string' ? feature['feature_type'] : 'Feature';
  return [[featureTypeWords(type), size].filter(Boolean).join(' '), variant].filter(Boolean).join(', ');
}

/** The faces the part's 3D model draws, by the number the model gives each (its face map). None: nothing of the part can be pointed at. */
export function drawnFaces(featureGraph: unknown): Set<number> {
  const graph = row(featureGraph), v2 = row(graph['feature_graph_v2']);
  const map = list(row(v2['metadata'])['face_map']).length > 0 ? list(row(v2['metadata'])['face_map']) : list(row(graph['machining_features'])['face_map']);
  return new Set(map.map(entry => row(entry)['face_id']).filter((id): id is number => Number.isInteger(id)));
}

/** The entries of the part with what the analysis says of each: see partFeatures for which there are. */
function entriesOf(featureGraph: unknown): Entry[] {
  const graph = row(featureGraph), v2 = row(graph['feature_graph_v2']);
  const drawn = drawnFaces(featureGraph);
  if (drawn.size === 0) return [];

  const byLabel = new Map<string, { occurrences: number[][]; facts: Facts[]; sources: (OccurrenceSource | null)[]; detail: string | null }>();
  for (const feature of list(v2['features']).map(row)) {
    const featureId = typeof feature['id'] === 'string' ? feature['id'] : null;
    const found = list(feature['occurrences']).map(row)
      .map((occurrence, occurrenceIndex) => ({
        faces: list(occurrence['face_ids']).filter((id): id is number => typeof id === 'number' && drawn.has(id)), facts: factsOf(occurrence),
        source: featureId === null ? null : { featureId, occurrenceIndex },
      }))
      .filter(occurrence => occurrence.faces.length > 0);
    if (found.length === 0) continue;
    const label = labelOf(feature), was = byLabel.get(label);
    const detail = typeof feature['description'] === 'string' && feature['description'].trim() !== '' ? feature['description'].trim().slice(0, 300) : null;
    byLabel.set(label, {
      occurrences: [...(was?.occurrences ?? []), ...found.map(o => o.faces)], facts: [...(was?.facts ?? []), ...found.map(o => o.facts)],
      sources: [...(was?.sources ?? []), ...found.map(o => o.source)], detail: was?.detail ?? detail,
    });
  }
  const features = [...byLabel].sort((a, b) => b[1].occurrences.length - a[1].occurrences.length).slice(0, MAX_PART_FEATURES).sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, entry], index): Entry => ({ id: `f${index + 1}`, kind: 'feature', label, ...entry }));

  // Each face is one occurrence of its kind of surface; a face's number is its place in the analysis's list of faces.
  const byKind = new Map<string, { occurrences: number[][]; facts: Facts[] }>();
  list(row(graph['face_graph'])['face_attributes']).forEach((face, id) => {
    if (!drawn.has(id)) return;
    const stated = row(face)['surface_type'];
    const kind = typeof stated === 'string' ? stated.trim().toLowerCase() : '';
    if (!kind) return;
    const key = SURFACES.some(([known]) => known === kind) ? kind : FREE_FORM[0], was = byKind.get(key);
    byKind.set(key, { occurrences: [...(was?.occurrences ?? []), [id]], facts: [...(was?.facts ?? []), factsOf(row(face))] });
  });
  const surfaces = [...SURFACES, FREE_FORM].flatMap(([kind, label]): Entry[] => {
    const entry = byKind.get(kind);
    return entry ? [{ id: `s:${kind}`, kind: 'surface', label, detail: null, sources: entry.occurrences.map(() => null), ...entry }] : [];
  });
  return [...features, ...surfaces];
}

/**
 * The part's features and surfaces that its 3D model can show. Only faces the model draws count (its face map): a part with no face
 * map has nothing to point at, and an occurrence none of whose faces is drawn is left out. Features the analysis lists under one
 * name are one entry.
 */
export function partFeatures(featureGraph: unknown): PartFeature[] {
  return entriesOf(featureGraph).map(({ id, kind, label, occurrences }) => ({ id, kind, label, occurrences }));
}

/**
 * Which of the analysis's own features each occurrence of a recognised feature is, by the entry's id: how an engine's record of a
 * feature (its tolerances) is found for an entry, exactly, and never by a face two features share. A surface is no feature and is not here.
 */
export function featureSources(featureGraph: unknown): Map<string, (OccurrenceSource | null)[]> {
  return new Map(entriesOf(featureGraph).filter(entry => entry.kind === 'feature').map(entry => [entry.id, entry.sources]));
}

/**
 * The entries that hold any of these faces: what a set of faces is of, in the part's own list. Recognised features where one holds a
 * face, else the kinds of surface the faces are. At most MAX_SELECTED, the entries holding the most of the faces first.
 */
export function entriesHolding(features: readonly PartFeature[], faces: readonly number[]): string[] {
  const wanted = new Set(faces);
  const holding = features.map(feature => ({ feature, held: feature.occurrences.reduce((n, occurrence) => n + occurrence.filter(face => wanted.has(face)).length, 0) })).filter(entry => entry.held > 0);
  const recognised = holding.filter(entry => entry.feature.kind === 'feature');
  return (recognised.length > 0 ? recognised : holding).sort((a, b) => b.held - a.held).slice(0, MAX_SELECTED).map(entry => entry.feature.id);
}

/** How long the name of a selection may be: the title of the card's entry it was chosen from. */
export const MAX_SELECTION_NAME = 160;

/**
 * What the person has selected in the 3D model, in words for the chat: each selected entry with how many there are and what the
 * analysis says of it, and for one occurrence what was measured of it. `occurrence` counts from 0 and needs exactly one id. An id
 * the part does not have (the part was analysed again since) is left out; null when nothing of the selection is the part's.
 * `named` is what the selection is called where the person chose it (the title of an entry of a card in the chat): said as well when
 * it is not the entries' own name, so "this" can be matched to the card.
 */
export function selectionWords(featureGraph: unknown, ids: readonly string[], occurrence: number | null, named: string | null = null): string | null {
  const entries = entriesOf(featureGraph);
  const selected = [...new Set(ids)].slice(0, MAX_SELECTED).flatMap(id => entries.filter(entry => entry.id === id));
  if (selected.length === 0) return null;
  const one = selected.length === 1 ? selected[0] : undefined;
  const at = one && occurrence !== null && Number.isInteger(occurrence) && occurrence >= 0 && occurrence < one.occurrences.length ? occurrence : null;
  // One line, with nothing that could close the quotation it is written in.
  const name = (named ?? '').replace(/["\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SELECTION_NAME);
  const own = selected.map(entry => entry.label);
  const card = name !== '' && name !== own.join(', ') && !own.includes(name) ? `Chosen from a card in the chat, where it is named "${name}". It is of:\n` : '';
  return card + selected.map(entry => {
    const facts = entry === one && at !== null ? Object.entries(entry.facts[at] ?? {}).map(([key, value]) => `${key} ${String(value)}`).join(', ') : '';
    return [
      `${entry.label} (id ${entry.id}; ${entry.occurrences.length} in the part).`,
      entry.detail ? `The analysis says: ${entry.detail}` : '',
      entry === one && at !== null ? `Selected: number ${at + 1} of ${entry.occurrences.length}${facts ? `, measured as: ${facts}` : ''}.` : '',
    ].filter(Boolean).join(' ');
  }).join('\n');
}
