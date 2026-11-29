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

/** A longer list is one nobody reads: the features with the most occurrences stay. */
export const MAX_PART_FEATURES = 60;

/** The kinds of surface an analysis names, in the order they are listed; any other kind (a spline, a swept or revolved face) is free-form. */
const SURFACES: readonly (readonly [string, string])[] = [
  ['plane', 'Flat faces'], ['cylinder', 'Cylindrical faces'], ['cone', 'Conical faces'], ['sphere', 'Spherical faces'], ['torus', 'Toroidal faces'],
];
const FREE_FORM = ['free', 'Free-form faces'] as const;

const row = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const positive = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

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

/**
 * The part's features and surfaces that its 3D model can show. Only faces the model draws count (its face map): a part with no face
 * map has nothing to point at, and an occurrence none of whose faces is drawn is left out. Features the analysis lists under one
 * name are one entry.
 */
export function partFeatures(featureGraph: unknown): PartFeature[] {
  const graph = row(featureGraph), v2 = row(graph['feature_graph_v2']);
  const map = list(row(v2['metadata'])['face_map']).length > 0 ? list(row(v2['metadata'])['face_map']) : list(row(graph['machining_features'])['face_map']);
  const drawn = new Set(map.map(entry => row(entry)['face_id']).filter((id): id is number => Number.isInteger(id)));
  if (drawn.size === 0) return [];

  const byLabel = new Map<string, number[][]>();
  for (const feature of list(v2['features']).map(row)) {
    const occurrences = list(feature['occurrences'])
      .map(occurrence => list(row(occurrence)['face_ids']).filter((id): id is number => typeof id === 'number' && drawn.has(id)))
      .filter(faces => faces.length > 0);
    if (occurrences.length === 0) continue;
    const label = labelOf(feature);
    byLabel.set(label, [...(byLabel.get(label) ?? []), ...occurrences]);
  }
  const features = [...byLabel].sort((a, b) => b[1].length - a[1].length).slice(0, MAX_PART_FEATURES).sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, occurrences], index): PartFeature => ({ id: `f${index + 1}`, kind: 'feature', label, occurrences }));

  // Each face is one occurrence of its kind of surface; a face's number is its place in the analysis's list of faces.
  const byKind = new Map<string, number[][]>();
  list(row(graph['face_graph'])['face_attributes']).forEach((face, id) => {
    if (!drawn.has(id)) return;
    const stated = row(face)['surface_type'];
    const kind = typeof stated === 'string' ? stated.trim().toLowerCase() : '';
    if (!kind) return;
    const key = SURFACES.some(([known]) => known === kind) ? kind : FREE_FORM[0];
    byKind.set(key, [...(byKind.get(key) ?? []), [id]]);
  });
  const surfaces = [...SURFACES, FREE_FORM].flatMap(([kind, label]): PartFeature[] => {
    const occurrences = byKind.get(kind);
    return occurrences ? [{ id: `s:${kind}`, kind: 'surface', label, occurrences }] : [];
  });
  return [...features, ...surfaces];
}
