/**
 * What the 3D viewer shows beside a feature picked on the model: the CAD engine's own extraction of it, so a costing engineer can check
 * it against the part (is this really a Ø3.2 threaded hole, 6 mm deep, two of them?) before trusting the cost built on it.
 *
 * Built only from feature_graph_v2 (featureInstances) and the priced process lines (operationCosts); a value the engine did not report
 * is left out, never estimated. Pure: no React, no fetch.
 */
import type { ReviewablePmiRecord } from '@/lib/api/hooks/usePmiReview';
import { featureInstances, operationCosts, type FeatureInstance, type PricedLine } from '@/lib/features/machining-feature-detail';
import { featureSelectionKey, resolveFeatureSelection } from '@/lib/features/machining-feature-tree';
import { facesOfPicks, instancePicks, loosePickedFaces, picksHighlight, type ModelPick } from '@/lib/features/multi-pick';
import { pmiOfFaces, type SelectionPmi } from '@/lib/features/selection-pmi';
import { featuresOfHighlight } from '@/lib/features/tree-feature-path';
import type { FaceGraph, FeatureNodeV2 } from '@/lib/types/manufacturing';

export interface SelectedFeatureFact {
  label: string;
  /** One value when every instance agrees, else "min – max". */
  value: string;
}

export interface SelectedFeatureCard {
  /** "Simple hole", "Pockets", "Simple holes, Edges". */
  title: string;
  /** The variant when all instances share one that says something ("threaded"), else null. */
  variant: string | null;
  /** Instances shown (one picked on the model, or all of a selected group). */
  count: number;
  /** B-Rep faces those instances own: what the model highlights. */
  faceCount: number;
  facts: SelectedFeatureFact[];
  /** The catalog operations the engine attached. */
  operations: string[];
  /** Cutting time and cost of the operations that machine these features; null when no priced line names them. */
  cost: { timeSec: number; cost: number; allInstances: number } | null;
  /** A line under the facts, e.g. that a face belongs to no extracted feature. */
  note?: string;
  /** The PMI stated on the faces shown (dimensions with limits, geometric tolerances, datums); absent while the part's PMI is not loaded. */
  pmi?: SelectionPmi;
  /** Shown under the title in place of the instance and face counts. */
  subtitle?: string;
}

interface Highlight {
  id: string;
  occurrences?: readonly { face_ids?: readonly number[] }[];
}

/** "SimpleHole" -> "Simple hole"; "PocketV2" -> "Pocket"; plural when more than one. */
function typeWords(type: string, plural: boolean): string {
  const words = type.replace(/V\d+$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase() || type;
  const text = plural ? (/(s|x|z|ch|sh)$/.test(words) ? `${words}es` : `${words}s`) : words;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const num = (v: number, digits: number) => v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits === 1 ? 1 : 2 });

/** Every instance's value of one measurement: one when they agree (to the shown precision), else the range. */
function numericFact(rows: readonly FeatureInstance[], key: keyof FeatureInstance, label: string, unit: string, digits = 2): SelectedFeatureFact | null {
  const values = rows.map((r) => r[key]).filter((v): v is number => typeof v === 'number');
  if (values.length === 0) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const a = num(lo, digits);
  const b = num(hi, digits);
  return { label, value: `${a === b ? a : `${a} – ${b}`}${unit}` };
}

/** The sum over the instances shown, when there is more than one to add up: two edges removing 258.4 mm³ each remove 516.8 mm³. */
function totalFact(rows: readonly FeatureInstance[], key: 'removedMm3' | 'areaMm2', label: string, unit: string): SelectedFeatureFact | null {
  const values = rows.map((r) => r[key]).filter((v): v is number => typeof v === 'number');
  if (rows.length < 2 || values.length === 0) return null;
  return { label, value: `${num(values.reduce((s, v) => s + v, 0), 1)}${unit}` };
}

function textFact(rows: readonly FeatureInstance[], key: 'thread' | 'toolAxis', label: string): SelectedFeatureFact | null {
  const values = [...new Set(rows.map((r) => r[key]).filter((v): v is string => typeof v === 'string' && v !== ''))];
  if (values.length === 0) return null;
  // "; " between values: a tool axis is itself "0, -1, 0".
  return { label, value: values.length <= 2 ? values.join('; ') : `${values.slice(0, 2).join('; ')} +${values.length - 2}` };
}

/**
 * The card for a viewer highlight. `occurrenceIndex` (an instance picked inside the highlight) narrows it to that instance.
 * Null when the highlight is no feature of the graph (unclaimed faces, an operation's own highlight).
 */
export function buildSelectedFeatureCard(
  highlight: Highlight | null | undefined,
  features: readonly FeatureNodeV2[],
  occurrenceIndex: number | null,
  lines: readonly PricedLine[],
  pmiRecords?: readonly ReviewablePmiRecord[] | null,
): SelectedFeatureCard | null {
  if (!highlight) return null;
  const shownOccurrences = occurrenceIndex != null && highlight.occurrences?.[occurrenceIndex]
    ? [highlight.occurrences[occurrenceIndex]]
    : (highlight.occurrences ?? []);
  const shown = new Set(shownOccurrences.flatMap((o) => o.face_ids ?? []));
  const ids = new Set(featuresOfHighlight({ id: highlight.id, occurrences: shownOccurrences }, features));
  const matched = features
    .filter((f) => ids.has(f.id))
    .map((f) => ({ ...f, occurrences: f.occurrences.filter((o) => o.face_ids.some((id) => shown.has(id))) }))
    .filter((f) => f.occurrences.length > 0);
  if (matched.length === 0) return null;

  const rows = featureInstances(matched);
  const types = [...new Set(matched.map((f) => f.feature_type))];
  const variants = [...new Set(matched.map((f) => f.variant ?? 'default'))];
  const onlyVariant = variants.length === 1 ? variants[0] : undefined;
  const hasDiameter = rows.some((r) => r.diameterMm !== undefined);

  const facts = [
    numericFact(rows, 'diameterMm', 'Ø', ' mm'),
    textFact(rows, 'thread', 'Thread'),
    numericFact(rows, 'depthMm', 'Depth', ' mm'),
    numericFact(rows, 'depthToDiameter', 'Depth : Ø', '', 1),
    // A hole's bounding size repeats its diameter; a length and width say something only for what has no diameter.
    hasDiameter ? null : numericFact(rows, 'lengthMm', 'Length', ' mm'),
    hasDiameter ? null : numericFact(rows, 'widthMm', 'Width', ' mm'),
    numericFact(rows, 'radiusMm', 'Radius', ' mm'),
    numericFact(rows, 'cornerRadiusMm', 'Corner R', ' mm'),
    numericFact(rows, 'minWallMm', 'Min wall', ' mm'),
    numericFact(rows, 'areaMm2', 'Area', ' mm²', 1),
    totalFact(rows, 'areaMm2', 'Total area', ' mm²'),
    numericFact(rows, 'removedMm3', 'Removed', ' mm³', 1),
    totalFact(rows, 'removedMm3', 'Total removed', ' mm³'),
    textFact(rows, 'toolAxis', 'Tool axis'),
  ].filter((f): f is SelectedFeatureFact => f !== null);

  // The priced lines name whole feature entries, not single instances: the cost is that of every instance of the entries shown.
  const ops = operationCosts(lines, matched.map((f) => f.id));
  const allInstances = features.filter((f) => ids.has(f.id)).reduce((s, f) => s + f.occurrences.length, 0);

  return {
    title: types.map((t) => typeWords(t, rows.length > 1)).join(', '),
    variant: onlyVariant && onlyVariant !== 'default' ? onlyVariant : null,
    count: rows.length,
    faceCount: new Set(matched.flatMap((f) => f.occurrences.flatMap((o) => o.face_ids))).size,
    facts,
    // The catalog writes "Tapping // SimpleHole" (operation // the feature type it machines); the type is already the title.
    operations: [...new Set(matched.map((f) => f.canonical_operation?.split(' // ')[0]?.trim()).filter((o): o is string => !!o))],
    cost: ops.length > 0
      ? { timeSec: ops.reduce((s, o) => s + o.timeSec, 0), cost: ops.reduce((s, o) => s + o.cost, 0), allInstances }
      : null,
    ...(pmiRecords ? { pmi: pmiOfFaces(pmiRecords, matched.flatMap((f) => f.occurrences.flatMap((o) => o.face_ids))) } : {}),
  };
}

/**
 * The feature instance clicked on the model, as a highlight of its own, while the model still lights every one of its faces; else null.
 * A click also selects whatever stands for the instance elsewhere (its row in the Manufacturing Process tree lights the row's whole group,
 * an operation row lights every feature), and the card must still be about what was clicked.
 */
export function shownPickedInstance(
  picked: { featureId: string; occurrenceIndex: number } | null,
  shown: Highlight | null | undefined,
  features: readonly FeatureNodeV2[],
): FeatureNodeV2 | null {
  if (!picked || !shown) return null;
  const instance = resolveFeatureSelection(featureSelectionKey.occurrence(picked.featureId, picked.occurrenceIndex), features, null);
  if (!instance) return null;
  const lit = new Set((shown.occurrences ?? []).flatMap((o) => o.face_ids ?? []));
  return instance.occurrences.every((o) => o.face_ids.every((f) => lit.has(f))) ? instance : null;
}

interface RoundEdge { diameterMm: number; label: string; coaxial: boolean }

/**
 * A flat face's circular boundaries, from the faces it meets (face_graph.edge_graph): a neighbour that is a round feature (a chamfer, a hole,
 * a turned diameter) by that feature's measured diameter; else a cylinder or cone running along the face's normal by its own radius, since
 * the two meet in a circle of that radius. Each says whether it runs around the face's own centre (an end face's outside edge does; a hole
 * through it off centre does not). Facts: the outer diameter (the largest boundary, when it is around the centre) and every round edge.
 */
function roundEdgeFacts(faceId: number, faceGraph: FaceGraph, features: readonly FeatureNodeV2[]): SelectedFeatureFact[] {
  const face = faceGraph.face_attributes[faceId];
  const normal = face?.normal;
  if (!face || !normal) return [];
  const featureOf = new Map<number, FeatureNodeV2>();
  for (const f of features) for (const o of f.occurrences) for (const id of o.face_ids) if (!featureOf.has(id)) featureOf.set(id, f);
  const neighbours = new Set(faceGraph.edge_graph.flatMap((e) => (e.a === faceId ? [e.b] : e.b === faceId ? [e.a] : [])));
  const edges: RoundEdge[] = [];
  for (const id of neighbours) {
    const n = faceGraph.face_attributes[id];
    if (!n?.axis || !['cylinder', 'cone'].includes(n.surface_type.toLowerCase())) continue;
    const along = Math.abs(n.axis[0] * normal[0] + n.axis[1] * normal[1] + n.axis[2] * normal[2]) > 0.999;
    if (!along) continue;
    const feature = featureOf.get(id);
    const featureDiameter = typeof feature?.diameter_mm === 'number' && feature.diameter_mm > 0 ? feature.diameter_mm : null;
    const ownDiameter = typeof n.radius_mm === 'number' && n.radius_mm > 0 && n.surface_type.toLowerCase() === 'cylinder' ? n.radius_mm * 2 : null;
    const diameterMm = featureDiameter ?? ownDiameter;
    if (diameterMm === null) continue;
    // Off the axis: the face's centre, from the neighbour's axis line (through the neighbour's own centre), relative to its radius.
    const [dx, dy, dz] = [face.centroid[0] - n.centroid[0], face.centroid[1] - n.centroid[1], face.centroid[2] - n.centroid[2]];
    const t = dx * n.axis[0] + dy * n.axis[1] + dz * n.axis[2];
    const off = Math.sqrt(Math.max(0, dx ** 2 + dy ** 2 + dz ** 2 - t * t));
    const variant = feature?.variant && feature.variant !== 'default' ? feature.variant.replace(/_/g, ' ') : null;
    const label = feature ? (variant ?? typeWords(feature.feature_type, false).toLowerCase()) : 'edge';
    edges.push({ diameterMm, label, coaxial: off <= Math.max(0.5, 0.15 * (diameterMm / 2)) });
  }
  if (edges.length === 0) return [];
  edges.sort((a, b) => b.diameterMm - a.diameterMm);
  const outer = edges[0];
  const listed = [...new Set(edges.map((e) => `Ø${num(e.diameterMm, 2)} ${e.label}`))];
  return [
    ...(outer?.coaxial ? [{ label: 'Outer Ø', value: `${num(outer.diameterMm, 2)} mm (R ${num(outer.diameterMm / 2, 2)})` }] : []),
    { label: 'Round edges', value: listed.join(', ') },
  ];
}

const SURFACE_WORD: Readonly<Record<string, string>> = {
  plane: 'Flat', cylinder: 'Cylindrical', cone: 'Conical', sphere: 'Spherical', torus: 'Toroidal',
  bspline: 'Freeform', bsplinesurface: 'Freeform', bezier: 'Freeform', beziersurface: 'Freeform',
  surfaceofrevolution: 'Revolved', surfaceofextrusion: 'Extruded',
};

/** A direction as words when it lies on an axis ("+X", "−Y"), else its rounded components. */
function direction(v: readonly number[]): string {
  const axis = v.findIndex((c) => Math.abs(Math.abs(c) - 1) < 1e-6);
  if (axis >= 0 && v.every((c, i) => i === axis || Math.abs(c) < 1e-6)) return `${(v[axis] ?? 0) > 0 ? '+' : '−'}${['X', 'Y', 'Z'][axis] ?? ''}`;
  return v.map((c) => Number(c.toFixed(2))).join(', ');
}

/**
 * The card for a single B-Rep face clicked outside every extracted feature (a turned part's end face, a keyway flat): what the CAD
 * engine measured on that face (face_graph.face_attributes), so the click still shows something real. Null when the face has no attributes
 * (an analysis from before face_graph, or a part past the engine's face limit).
 */
export function buildFaceCard(
  faceId: number,
  faceGraph: FaceGraph | null | undefined,
  features: readonly FeatureNodeV2[] = [],
): SelectedFeatureCard | null {
  const face = faceGraph?.face_attributes[faceId];
  if (!faceGraph || !face) return null;
  const type = face.surface_type.toLowerCase().replace(/[^a-z]/g, '');
  const word = SURFACE_WORD[type] ?? (face.surface_type.charAt(0).toUpperCase() + face.surface_type.slice(1).toLowerCase());
  const radius = typeof face.radius_mm === 'number' && face.radius_mm > 0 ? face.radius_mm : null;
  const facts: SelectedFeatureFact[] = [
    ...(radius !== null && type === 'cylinder' ? [{ label: 'Ø', value: `${num(radius * 2, 2)} mm` }] : []),
    ...(radius !== null && type !== 'cylinder' ? [{ label: 'Radius', value: `${num(radius, 2)} mm` }] : []),
    { label: 'Area', value: `${num(face.area_mm2, 1)} mm²` },
    ...roundEdgeFacts(faceId, faceGraph, features),
    ...(face.normal ? [{ label: 'Faces', value: direction(face.normal) }] : []),
    ...(face.axis ? [{ label: 'Axis', value: direction(face.axis) }] : []),
    { label: 'Centre', value: `${face.centroid.map((c) => num(c, 1)).join(', ')} mm` },
  ];
  return {
    title: `${word} face`,
    variant: null,
    count: 1,
    faceCount: 1,
    facts,
    operations: [],
    cost: null,
    note: 'In no extracted feature. If it is a hole, pocket, slot or thread, the extraction missed it.',
    subtitle: `Face ${faceId}`,
  };
}

/** One face in no extracted feature, as the Selected tab lists it. */
export interface LooseFaceRow {
  faceId: number;
  /** "Flat", "Cylindrical", "Freeform". */
  surface: string;
  areaMm2: number;
  diameterMm?: number;
  radiusMm?: number;
  /** Where a flat face points ("+X"), or the axis a round one runs along ("axis +Z"). */
  direction?: string;
}

/** What the CAD engine measured on each of the given faces (face_graph.face_attributes); a face it has no attributes for is left out. */
export function looseFaceRows(faceIds: readonly number[], faceGraph: FaceGraph | null | undefined): LooseFaceRow[] {
  return faceIds.flatMap((faceId) => {
    const face = faceGraph?.face_attributes[faceId];
    if (!face) return [];
    const type = face.surface_type.toLowerCase().replace(/[^a-z]/g, '');
    const radius = typeof face.radius_mm === 'number' && face.radius_mm > 0 ? face.radius_mm : null;
    return [{
      faceId,
      surface: SURFACE_WORD[type] ?? (face.surface_type.charAt(0).toUpperCase() + face.surface_type.slice(1).toLowerCase()),
      areaMm2: face.area_mm2,
      ...(radius !== null && type === 'cylinder' ? { diameterMm: radius * 2 } : {}),
      ...(radius !== null && type !== 'cylinder' ? { radiusMm: radius } : {}),
      ...(face.normal ? { direction: direction(face.normal) } : face.axis ? { direction: `axis ${direction(face.axis)}` } : {}),
    }];
  });
}

/** One value when all agree, else "min – max". */
function spread(values: readonly number[], digits: number, unit: string): string {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  return num(low, digits) === num(high, digits) ? `${num(low, digits)}${unit}` : `${num(low, digits)} – ${num(high, digits)}${unit}`;
}

/**
 * The card for several faces picked together outside every extracted feature (the flats of a pin): what kind they are, each one's area
 * as one value or a range, and their area added up. One face alone is buildFaceCard's card.
 */
export function buildLooseFacesCard(
  faceIds: readonly number[],
  faceGraph: FaceGraph | null | undefined,
  features: readonly FeatureNodeV2[] = [],
): SelectedFeatureCard | null {
  const rows = looseFaceRows(faceIds, faceGraph);
  const only = rows[0];
  if (!only) return null;
  if (rows.length === 1) return buildFaceCard(only.faceId, faceGraph, features);
  const diameters = rows.map((r) => r.diameterMm).filter((v): v is number => v !== undefined);
  const directions = [...new Set(rows.map((r) => r.direction).filter((d): d is string => !!d))];
  return {
    title: `${[...new Set(rows.map((r) => r.surface))].join(', ')} faces`,
    variant: null,
    count: rows.length,
    faceCount: rows.length,
    facts: [
      ...(diameters.length > 0 ? [{ label: 'Ø', value: spread(diameters, 2, ' mm') }] : []),
      { label: 'Area', value: spread(rows.map((r) => r.areaMm2), 1, ' mm²') },
      { label: 'Total area', value: `${num(rows.reduce((s, r) => s + r.areaMm2, 0), 1)} mm²` },
      ...(directions.length > 0 ? [{ label: 'Faces', value: directions.length <= 4 ? directions.join('; ') : `${String(directions.length)} directions` }] : []),
    ],
    operations: [],
    cost: null,
    note: 'In no extracted feature. If they belong to a hole, pocket, slot or thread, the extraction missed it.',
    subtitle: `${String(rows.length)} faces`,
  };
}

/**
 * The card for what is picked together on the model: feature instances (counted, measured and totalled as one selection), faces in no
 * feature, or both. With both, the features' facts lead and the other faces add their count and area. The PMI is that of every face picked.
 */
export function buildPicksCard(
  picks: readonly ModelPick[],
  features: readonly FeatureNodeV2[],
  faceGraph: FaceGraph | null | undefined,
  lines: readonly PricedLine[],
  pmiRecords?: readonly ReviewablePmiRecord[] | null,
): SelectedFeatureCard | null {
  const loose = looseFaceRows(loosePickedFaces(picks), faceGraph);
  const instances = instancePicks(picks);
  const featureCard = instances.length > 0 ? buildSelectedFeatureCard(picksHighlight(instances, features), features, null, lines) : null;
  const facesCard = buildLooseFacesCard(loose.map((r) => r.faceId), faceGraph, features);
  const pmi = pmiRecords ? { pmi: pmiOfFaces(pmiRecords, facesOfPicks(picks, features)) } : {};
  if (featureCard && facesCard) {
    const n = loose.length;
    return {
      ...featureCard,
      title: `${featureCard.title} + ${String(n)} ${n === 1 ? 'face' : 'faces'}`,
      faceCount: featureCard.faceCount + n,
      facts: [
        ...featureCard.facts,
        { label: n === 1 ? 'Area of the face in no feature' : `Area of ${String(n)} faces in no feature`, value: `${num(loose.reduce((s, r) => s + r.areaMm2, 0), 1)} mm²` },
      ],
      note: `${String(n)} of the faces ${n === 1 ? 'is' : 'are'} in no extracted feature.`,
      ...pmi,
    };
  }
  const card = featureCard ?? facesCard;
  return card ? { ...card, ...pmi } : null;
}
