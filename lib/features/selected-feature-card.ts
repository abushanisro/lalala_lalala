import type { ReviewablePmiRecord } from '@/lib/api/hooks/usePmiReview';
import {
  featureInstances,
  operationCosts,
  type FeatureInstance,
  type PricedLine,
} from '@/lib/features/machining-feature-detail';
import {
  featureSelectionKey,
  resolveFeatureSelection,
} from '@/lib/features/machining-feature-tree';
import {
  facesOfPicks,
  instancePicks,
  loosePickedFaces,
  picksHighlight,
  type ModelPick,
} from '@/lib/features/multi-pick';
import { pmiOfFaces, type SelectionPmi } from '@/lib/features/selection-pmi';
import { featuresOfHighlight } from '@/lib/features/tree-feature-path';
import type { FaceGraph, FeatureNodeV2 } from '@/lib/types/manufacturing';

export interface SelectedFeatureFact {
  label: string;
  value: string;
}

export interface SelectedFeatureCard {
  title: string;
  variant: string | null;
  count: number;
  faceCount: number;
  facts: SelectedFeatureFact[];
  operations: string[];
  cost: { timeSec: number; cost: number; allInstances: number } | null;
  note?: string;
  pmi?: SelectionPmi;
  subtitle?: string;
}

interface Highlight {
  id: string;
  occurrences?: readonly { face_ids?: readonly number[] }[];
}

function typeWords(type: string, plural: boolean): string {
  const words =
    type
      .replace(/V\d+$/, '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .trim()
      .toLowerCase() || type;
  const text = plural
    ? /(s|x|z|ch|sh)$/.test(words)
      ? `${words}es`
      : `${words}s`
    : words;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const num = (v: number, digits: number) =>
  v.toLocaleString('en-US', {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits === 1 ? 1 : 2,
  });

function numericFact(
  rows: readonly FeatureInstance[],
  key: keyof FeatureInstance,
  label: string,
  unit: string,
  digits = 2,
): SelectedFeatureFact | null {
  const values = rows
    .map((r) => r[key])
    .filter((v): v is number => typeof v === 'number');
  if (values.length === 0) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const a = num(lo, digits);
  const b = num(hi, digits);
  return { label, value: `${a === b ? a : `${a} – ${b}`}${unit}` };
}

function totalFact(
  rows: readonly FeatureInstance[],
  key: 'removedMm3' | 'areaMm2',
  label: string,
  unit: string,
): SelectedFeatureFact | null {
  const values = rows
    .map((r) => r[key])
    .filter((v): v is number => typeof v === 'number');
  if (rows.length < 2 || values.length === 0) return null;
  return {
    label,
    value: `${num(
      values.reduce((s, v) => s + v, 0),
      1,
    )}${unit}`,
  };
}

function textFact(
  rows: readonly FeatureInstance[],
  key: 'thread' | 'toolAxis',
  label: string,
): SelectedFeatureFact | null {
  const values = [
    ...new Set(
      rows
        .map((r) => r[key])
        .filter((v): v is string => typeof v === 'string' && v !== ''),
    ),
  ];
  if (values.length === 0) return null;
  return {
    label,
    value:
      values.length <= 2
        ? values.join('; ')
        : `${values.slice(0, 2).join('; ')} +${values.length - 2}`,
  };
}

export function buildSelectedFeatureCard(
  highlight: Highlight | null | undefined,
  features: readonly FeatureNodeV2[],
  occurrenceIndex: number | null,
  lines: readonly PricedLine[],
  pmiRecords?: readonly ReviewablePmiRecord[] | null,
): SelectedFeatureCard | null {
  if (!highlight) return null;
  const shownOccurrences =
    occurrenceIndex != null && highlight.occurrences?.[occurrenceIndex]
      ? [highlight.occurrences[occurrenceIndex]]
      : (highlight.occurrences ?? []);
  const shown = new Set(shownOccurrences.flatMap((o) => o.face_ids ?? []));
  const ids = new Set(
    featuresOfHighlight({ id: highlight.id, occurrences: shownOccurrences }, features),
  );
  const matched = features
    .filter((f) => ids.has(f.id))
    .map((f) => ({
      ...f,
      occurrences: f.occurrences.filter((o) => o.face_ids.some((id) => shown.has(id))),
    }))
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
    hasDiameter ? null : numericFact(rows, 'lengthMm', 'Length', ' mm'),
    hasDiameter ? null : numericFact(rows, 'widthMm', 'Width', ' mm'),
    numericFact(rows, 'radiusMm', 'Radius', ' mm'),
    numericFact(rows, 'cornerRadiusMm', 'Corner R', ' mm'),
    numericFact(rows, 'minWallMm', 'Min wall', ' mm'),
    numericFact(rows, 'areaMm2', 'Area', ' mm²', 1),
    totalFact(rows, 'areaMm2', 'Total area', ' mm²'),
    numericFact(rows, 'removedMm3', 'Removed', ' mm³', 1),
    totalFact(rows, 'removedMm3', 'Total removed', ' mm³'),
  ].filter((f): f is SelectedFeatureFact => f !== null);

  const ops = operationCosts(
    lines,
    matched.map((f) => f.id),
  );
  const allInstances = features
    .filter((f) => ids.has(f.id))
    .reduce((s, f) => s + f.occurrences.length, 0);

  return {
    title: types.map((t) => typeWords(t, rows.length > 1)).join(', '),
    variant: onlyVariant && onlyVariant !== 'default' ? onlyVariant : null,
    count: rows.length,
    faceCount: new Set(matched.flatMap((f) => f.occurrences.flatMap((o) => o.face_ids)))
      .size,
    facts,
    operations: [
      ...new Set(
        matched
          .map((f) => f.canonical_operation?.split(' // ')[0]?.trim())
          .filter((o): o is string => !!o),
      ),
    ],
    cost:
      ops.length > 0
        ? {
            timeSec: ops.reduce((s, o) => s + o.timeSec, 0),
            cost: ops.reduce((s, o) => s + o.cost, 0),
            allInstances,
          }
        : null,
    ...(pmiRecords
      ? {
          pmi: pmiOfFaces(
            pmiRecords,
            matched.flatMap((f) => f.occurrences.flatMap((o) => o.face_ids)),
          ),
        }
      : {}),
  };
}

export function shownPickedInstance(
  picked: { featureId: string; occurrenceIndex: number } | null,
  shown: Highlight | null | undefined,
  features: readonly FeatureNodeV2[],
): FeatureNodeV2 | null {
  if (!picked || !shown) return null;
  const instance = resolveFeatureSelection(
    featureSelectionKey.occurrence(picked.featureId, picked.occurrenceIndex),
    features,
    null,
  );
  if (!instance) return null;
  const lit = new Set((shown.occurrences ?? []).flatMap((o) => o.face_ids ?? []));
  return instance.occurrences.every((o) => o.face_ids.every((f) => lit.has(f)))
    ? instance
    : null;
}

interface RoundEdge {
  diameterMm: number;
  label: string;
  coaxial: boolean;
}

function roundEdgeFacts(
  faceId: number,
  faceGraph: FaceGraph,
  features: readonly FeatureNodeV2[],
): SelectedFeatureFact[] {
  const face = faceGraph.face_attributes[faceId];
  const normal = face?.normal;
  if (!face || !normal) return [];
  const featureOf = new Map<number, FeatureNodeV2>();
  for (const f of features)
    for (const o of f.occurrences)
      for (const id of o.face_ids) if (!featureOf.has(id)) featureOf.set(id, f);
  const neighbours = new Set(
    faceGraph.edge_graph.flatMap((e) =>
      e.a === faceId ? [e.b] : e.b === faceId ? [e.a] : [],
    ),
  );
  const edges: RoundEdge[] = [];
  for (const id of neighbours) {
    const n = faceGraph.face_attributes[id];
    if (!n?.axis || !['cylinder', 'cone'].includes(n.surface_type.toLowerCase()))
      continue;
    const along =
      Math.abs(n.axis[0] * normal[0] + n.axis[1] * normal[1] + n.axis[2] * normal[2]) >
      0.999;
    if (!along) continue;
    const feature = featureOf.get(id);
    const featureDiameter =
      typeof feature?.diameter_mm === 'number' && feature.diameter_mm > 0
        ? feature.diameter_mm
        : null;
    const ownDiameter =
      typeof n.radius_mm === 'number' &&
      n.radius_mm > 0 &&
      n.surface_type.toLowerCase() === 'cylinder'
        ? n.radius_mm * 2
        : null;
    const diameterMm = featureDiameter ?? ownDiameter;
    if (diameterMm === null) continue;
    const [dx, dy, dz] = [
      face.centroid[0] - n.centroid[0],
      face.centroid[1] - n.centroid[1],
      face.centroid[2] - n.centroid[2],
    ];
    const t = dx * n.axis[0] + dy * n.axis[1] + dz * n.axis[2];
    const off = Math.sqrt(Math.max(0, dx ** 2 + dy ** 2 + dz ** 2 - t * t));
    const variant =
      feature?.variant && feature.variant !== 'default'
        ? feature.variant.replace(/_/g, ' ')
        : null;
    const label = feature
      ? (variant ?? typeWords(feature.feature_type, false).toLowerCase())
      : 'edge';
    edges.push({
      diameterMm,
      label,
      coaxial: off <= Math.max(0.5, 0.15 * (diameterMm / 2)),
    });
  }
  if (edges.length === 0) return [];
  edges.sort((a, b) => b.diameterMm - a.diameterMm);
  const outer = edges[0];
  const listed = [...new Set(edges.map((e) => `Ø${num(e.diameterMm, 2)} ${e.label}`))];
  return [
    ...(outer?.coaxial
      ? [
          {
            label: 'Outer Ø',
            value: `${num(outer.diameterMm, 2)} mm (R ${num(outer.diameterMm / 2, 2)})`,
          },
        ]
      : []),
    { label: 'Round edges', value: listed.join(', ') },
  ];
}

const SURFACE_WORD: Readonly<Record<string, string>> = {
  plane: 'Flat',
  cylinder: 'Cylindrical',
  cone: 'Conical',
  sphere: 'Spherical',
  torus: 'Toroidal',
  bspline: 'Freeform',
  bsplinesurface: 'Freeform',
  bezier: 'Freeform',
  beziersurface: 'Freeform',
  surfaceofrevolution: 'Revolved',
  surfaceofextrusion: 'Extruded',
};

function direction(v: readonly number[]): string {
  const axis = v.findIndex((c) => Math.abs(Math.abs(c) - 1) < 1e-6);
  if (axis >= 0 && v.every((c, i) => i === axis || Math.abs(c) < 1e-6))
    return `${(v[axis] ?? 0) > 0 ? '+' : '−'}${['X', 'Y', 'Z'][axis] ?? ''}`;
  return v.map((c) => Number(c.toFixed(2))).join(', ');
}

export function buildFaceCard(
  faceId: number,
  faceGraph: FaceGraph | null | undefined,
  features: readonly FeatureNodeV2[] = [],
): SelectedFeatureCard | null {
  const face = faceGraph?.face_attributes[faceId];
  if (!faceGraph || !face) return null;
  const type = face.surface_type.toLowerCase().replace(/[^a-z]/g, '');
  const word =
    SURFACE_WORD[type] ??
    face.surface_type.charAt(0).toUpperCase() + face.surface_type.slice(1).toLowerCase();
  const radius =
    typeof face.radius_mm === 'number' && face.radius_mm > 0 ? face.radius_mm : null;
  const facts: SelectedFeatureFact[] = [
    ...(radius !== null && type === 'cylinder'
      ? [{ label: 'Ø', value: `${num(radius * 2, 2)} mm` }]
      : []),
    ...(radius !== null && type !== 'cylinder'
      ? [{ label: 'Radius', value: `${num(radius, 2)} mm` }]
      : []),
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

export interface LooseFaceRow {
  faceId: number;
  surface: string;
  areaMm2: number;
  diameterMm?: number;
  radiusMm?: number;
  direction?: string;
}

export function looseFaceRows(
  faceIds: readonly number[],
  faceGraph: FaceGraph | null | undefined,
): LooseFaceRow[] {
  return faceIds.flatMap((faceId) => {
    const face = faceGraph?.face_attributes[faceId];
    if (!face) return [];
    const type = face.surface_type.toLowerCase().replace(/[^a-z]/g, '');
    const radius =
      typeof face.radius_mm === 'number' && face.radius_mm > 0 ? face.radius_mm : null;
    return [
      {
        faceId,
        surface:
          SURFACE_WORD[type] ??
          face.surface_type.charAt(0).toUpperCase() +
            face.surface_type.slice(1).toLowerCase(),
        areaMm2: face.area_mm2,
        ...(radius !== null && type === 'cylinder' ? { diameterMm: radius * 2 } : {}),
        ...(radius !== null && type !== 'cylinder' ? { radiusMm: radius } : {}),
        ...(face.normal
          ? { direction: direction(face.normal) }
          : face.axis
            ? { direction: `axis ${direction(face.axis)}` }
            : {}),
      },
    ];
  });
}

function spread(values: readonly number[], digits: number, unit: string): string {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  return num(low, digits) === num(high, digits)
    ? `${num(low, digits)}${unit}`
    : `${num(low, digits)} – ${num(high, digits)}${unit}`;
}

export function buildLooseFacesCard(
  faceIds: readonly number[],
  faceGraph: FaceGraph | null | undefined,
  features: readonly FeatureNodeV2[] = [],
): SelectedFeatureCard | null {
  const rows = looseFaceRows(faceIds, faceGraph);
  const only = rows[0];
  if (!only) return null;
  if (rows.length === 1) return buildFaceCard(only.faceId, faceGraph, features);
  const diameters = rows
    .map((r) => r.diameterMm)
    .filter((v): v is number => v !== undefined);
  const directions = [
    ...new Set(rows.map((r) => r.direction).filter((d): d is string => !!d)),
  ];
  return {
    title: `${[...new Set(rows.map((r) => r.surface))].join(', ')} faces`,
    variant: null,
    count: rows.length,
    faceCount: rows.length,
    facts: [
      ...(diameters.length > 0
        ? [{ label: 'Ø', value: spread(diameters, 2, ' mm') }]
        : []),
      {
        label: 'Area',
        value: spread(
          rows.map((r) => r.areaMm2),
          1,
          ' mm²',
        ),
      },
      {
        label: 'Total area',
        value: `${num(
          rows.reduce((s, r) => s + r.areaMm2, 0),
          1,
        )} mm²`,
      },
      ...(directions.length > 0
        ? [
            {
              label: 'Faces',
              value:
                directions.length <= 4
                  ? directions.join('; ')
                  : `${String(directions.length)} directions`,
            },
          ]
        : []),
    ],
    operations: [],
    cost: null,
    note: 'In no extracted feature. If they belong to a hole, pocket, slot or thread, the extraction missed it.',
    subtitle: `${String(rows.length)} faces`,
  };
}

export function buildPicksCard(
  picks: readonly ModelPick[],
  features: readonly FeatureNodeV2[],
  faceGraph: FaceGraph | null | undefined,
  lines: readonly PricedLine[],
  pmiRecords?: readonly ReviewablePmiRecord[] | null,
): SelectedFeatureCard | null {
  const loose = looseFaceRows(loosePickedFaces(picks), faceGraph);
  const instances = instancePicks(picks);
  const featureCard =
    instances.length > 0
      ? buildSelectedFeatureCard(
          picksHighlight(instances, features),
          features,
          null,
          lines,
        )
      : null;
  const facesCard = buildLooseFacesCard(
    loose.map((r) => r.faceId),
    faceGraph,
    features,
  );
  const pmi = pmiRecords
    ? { pmi: pmiOfFaces(pmiRecords, facesOfPicks(picks, features)) }
    : {};
  if (featureCard && facesCard) {
    const n = loose.length;
    return {
      ...featureCard,
      title: `${featureCard.title} + ${String(n)} ${n === 1 ? 'face' : 'faces'}`,
      faceCount: featureCard.faceCount + n,
      facts: [
        ...featureCard.facts,
        {
          label:
            n === 1
              ? 'Area of the face in no feature'
              : `Area of ${String(n)} faces in no feature`,
          value: `${num(
            loose.reduce((s, r) => s + r.areaMm2, 0),
            1,
          )} mm²`,
        },
      ],
      note: `${String(n)} of the faces ${n === 1 ? 'is' : 'are'} in no extracted feature.`,
      ...pmi,
    };
  }
  const card = featureCard ?? facesCard;
  return card ? { ...card, ...pmi } : null;
}
