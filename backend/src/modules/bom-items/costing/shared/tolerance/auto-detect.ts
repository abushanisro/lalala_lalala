import type { GdtCallout } from '../physics/gdt-callouts';
import { PMI_CATEGORY, type FeatureInstance } from './feature-tolerances';
import type { PmiRecord } from './pmi-records';
import type { GtolCategory } from './process-capability';

export const COARSEST_STATED_RA_UM = 50;

export type ToleranceReviewCode =
  | 'drawing_only'
  | 'not_associated'
  | 'unsupported_feature'
  | 'unsupported_characteristic'
  | 'modifier_not_modelled'
  | 'decoded_unapproved'
  | 'stale_or_rejected'
  | 'record_conflict'
  | 'unresolved'
  | 'duplicate_differs'
  | 'drawing_cad_conflict'
  | 'non_mm_unit'
  | 'uncertain_reading';

export interface DetectedTolerance {
  recordId: string;
  annotationRef: string;
  origin: 'model_pmi' | 'drawing';
  characteristic: string;
  category: GtolCategory | null;
  value: number | null;
  stated: string;
  basis: 'native_pmi' | 'engineer_approved' | 'drawing_note' | 'drawing_reading' | null;
  featureKeys: string[];
  labels: string[];
  association: string;
  status: 'interpretable' | 'review' | 'not_a_requirement';
  reviewCode: ToleranceReviewCode | null;
  reason: string;
}

export interface GeneralTolerance {
  text: string;
  standard: 'ISO 2768' | 'ISO 8062-3' | 'unsupported';
  applied: false;
  reason: string;
}

export interface ToleranceConflict {
  characteristic: string;
  drawingMm: number;
  modelMm: number[];
  detail: string;
}

export interface ToleranceDetection {
  detected: DetectedTolerance[];
  general: GeneralTolerance | null;
  conflicts: ToleranceConflict[];
}

export const EMPTY_DETECTION: ToleranceDetection = {
  detected: [],
  general: null,
  conflicts: [],
};

const HOLE_TYPES: ReadonlySet<string> = new Set(['SimpleHole', 'MultiStepHole']);
const EDGE_TYPES: ReadonlySet<string> = new Set(['Edge', 'SharpEdge']);
const FACE_TYPES: ReadonlySet<string> = new Set(['PlanarFace']);

const FEATURE_TYPES_OF: Partial<
  Record<GtolCategory, { types: ReadonlySet<string>; noun: string }>
> = {
  diamTolerance: { types: HOLE_TYPES, noun: 'hole' },
  positionTolerance: { types: HOLE_TYPES, noun: 'hole' },
  circularity: { types: HOLE_TYPES, noun: 'hole' },
  cylindricity: { types: HOLE_TYPES, noun: 'hole' },
  flatness: { types: FACE_TYPES, noun: 'planar face' },
  parallelism: { types: FACE_TYPES, noun: 'planar face' },
  perpendicularity: { types: FACE_TYPES, noun: 'planar face' },
};

const HOLE_TYPES_OF_READING: ReadonlySet<GtolCategory> = new Set<GtolCategory>([
  'diamTolerance',
  'positionTolerance',
  'circularity',
  'cylindricity',
]);

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

function generalTolerance(text: string | null | undefined): GeneralTolerance | null {
  const t = text?.trim();
  if (!t) return null;
  const standard = /2768/.test(t)
    ? 'ISO 2768'
    : /8062/.test(t)
      ? 'ISO 8062-3'
      : 'unsupported';
  return {
    text: t,
    standard,
    applied: false,
    reason:
      standard === 'unsupported'
        ? 'This general-tolerance note is not one of the standards read (ISO 2768, ISO 8062-3): not applied.'
        : `${standard} applies to every dimension with no tolerance of its own. Its table is not staged, so it is reported and not applied to features.`,
  };
}

export interface ConfirmedReading {
  stated: string;
  category: GtolCategory;
  value: number;
  featureKeys: string[];
}

export interface ReadTolerance {
  kind: 'size' | 'geometric';
  stated: string;
  characteristic: string | null;
  nominalMm: number | null;
  diameter: boolean;
  bandMm: number | null;
  fit: string | null;
  count: number;
  unsure: boolean;
}

const NOMINAL_STEP_MM = 0.005;

function fromReading(
  t: ReadTolerance,
  n: number,
  instances: readonly FeatureInstance[],
  bandOfGrade?: (grade: number, sizeMm: number) => number | null,
  confirmed?: readonly ConfirmedReading[],
): DetectedTolerance {
  const characteristic =
    t.kind === 'size'
      ? t.diameter
        ? 'diameter'
        : 'size'
      : (t.characteristic ?? 'geometric');
  const category: GtolCategory | null =
    t.kind === 'size'
      ? t.diameter
        ? 'diamTolerance'
        : 'tolerance'
      : (PMI_CATEGORY[t.characteristic ?? ''] ?? null);
  const grade =
    t.kind === 'size' && t.bandMm == null && t.fit
      ? Number(/\d+$/.exec(t.fit)?.[0])
      : NaN;
  const band =
    t.bandMm ??
    (Number.isFinite(grade) && t.nominalMm != null
      ? (bandOfGrade?.(grade, t.nominalMm) ?? null)
      : null);
  const value = band == null ? null : r4(t.kind === 'size' ? band / 2 : band);
  const d: Draft = {
    recordId: `reading:${n}`,
    annotationRef: 'drawing reading',
    origin: 'drawing',
    characteristic,
    category,
    value,
    stated: t.stated,
    basis: 'drawing_reading',
    association: 'the diameter and the number of holes the drawing states',
    owners: [],
  };
  const unplaced = (reviewCode: ToleranceReviewCode, reason: string) =>
    review({ ...d, basis: null }, reviewCode, reason);
  const said = confirmed?.find((c) => c.stated === t.stated);
  if (said) {
    const owners = instances.filter((i) => i.key && said.featureKeys.includes(i.key));
    if (owners.length > 0 && owners.length === new Set(said.featureKeys).size) {
      return finish(
        {
          ...d,
          category: said.category,
          value: said.value,
          basis: 'drawing_reading',
          association: 'the features a person confirmed it on',
          owners,
        },
        'interpretable',
        null,
        `${t.stated} on ${owners.map((o) => o.label).join(', ')}: confirmed by a person.`,
      );
    }
  }
  if (t.unsure)
    return unplaced(
      'uncertain_reading',
      'The drawing reader was not sure of this tolerance: check it on the drawing, and enter it on the feature it applies to.',
    );
  if (!category)
    return unplaced(
      'unsupported_characteristic',
      `No validated interpretation of a ${characteristic} tolerance yet: enter it on the feature if it matters.`,
    );
  if (value == null)
    return unplaced(
      'unresolved',
      `The drawing gives the fit class ${t.fit ?? ''} and no deviation, and its ISO 286 grade could not be read at this size: enter the tolerance on the feature.`,
    );
  if (!t.diameter || t.nominalMm == null || !HOLE_TYPES_OF_READING.has(category)) {
    return unplaced(
      'drawing_only',
      'The drawing ties it to no feature of the model that can be found by its size: enter it on the feature it applies to.',
    );
  }
  const within = Math.max(band ?? 0, NOMINAL_STEP_MM);
  const holes = instances.filter(
    (i) =>
      HOLE_TYPES.has(i.featureType) &&
      i.key &&
      i.sizeMm != null &&
      Math.abs(i.sizeMm - t.nominalMm!) <= within + 1e-9,
  );
  if (holes.length !== t.count) {
    return unplaced(
      'not_associated',
      holes.length === 0
        ? `The model has no hole of Ø${t.nominalMm} mm to put it on: enter it on the feature it applies to.`
        : `The drawing states it of ${t.count} hole${t.count === 1 ? '' : 's'} of Ø${t.nominalMm} mm and the model has ${holes.length}: enter it on the ${t.count === 1 ? 'one' : 'ones'} it applies to.`,
    );
  }
  return finish(
    { ...d, owners: holes },
    'interpretable',
    null,
    `${t.stated} on ${holes.map((o) => o.label).join(', ')}: the model's ${holes.length === 1 ? 'hole' : `${holes.length} holes`} of Ø${t.nominalMm} mm.`,
  );
}

type Draft = Omit<
  DetectedTolerance,
  'featureKeys' | 'labels' | 'status' | 'reviewCode' | 'reason'
> & { owners: FeatureInstance[] };

const review = (
  d: Draft,
  reviewCode: ToleranceReviewCode,
  reason: string,
): DetectedTolerance => finish(d, 'review', reviewCode, reason);
function finish(
  d: Draft,
  status: DetectedTolerance['status'],
  reviewCode: ToleranceReviewCode | null,
  reason: string,
): DetectedTolerance {
  const { owners, ...rest } = d;
  return {
    ...rest,
    featureKeys: owners.map((o) => o.key!),
    labels: owners.map((o) => o.label),
    status,
    reviewCode,
    reason,
  };
}

function settle(d: Draft, tied: readonly FeatureInstance[]): DetectedTolerance {
  const rule = d.category ? FEATURE_TYPES_OF[d.category] : undefined;
  if (!d.category || !rule || d.value == null) {
    return review(
      d,
      'unsupported_characteristic',
      `No validated interpretation of a ${d.characteristic} tolerance yet: enter it on the feature if it matters.`,
    );
  }
  if (tied.length === 0)
    return review(
      d,
      'not_associated',
      `Tied to no detected feature (${d.association || 'the file links it to no face'}).`,
    );
  const owners = tied.filter((i) => rule.types.has(i.featureType) && i.key);
  if (owners.length === 0) {
    const kinds = [...new Set(tied.map((i) => i.featureType))].join(', ');
    return review(
      d,
      'unsupported_feature',
      `A ${d.characteristic} tolerance is read on a ${rule.noun}; this one is tied to ${kinds}${tied.some((i) => !i.key) ? ' (no stable id: re-run analysis)' : ''}.`,
    );
  }
  return finish(
    { ...d, owners },
    'interpretable',
    null,
    `${d.stated} on ${owners.map((o) => o.label).join(', ')}.`,
  );
}

function fromRecord(
  r: PmiRecord,
  instances: readonly FeatureInstance[],
): DetectedTolerance | null {
  if (r.recordType === 'datum') return null;
  const dimension = r.recordType === 'dimension';
  const characteristic = (dimension ? r.dimensionType : r.characteristic) ?? 'unknown';
  const category: GtolCategory | null = dimension
    ? characteristic === 'diameter'
      ? 'diamTolerance'
      : null
    : (PMI_CATEGORY[characteristic] ?? null);
  const value = dimension
    ? r.limits
      ? r4((r.limits.maxMm - r.limits.minMm) / 2)
      : null
    : r.zoneMm;
  const stated = dimension
    ? `${characteristic === 'diameter' ? 'Ø' : `${characteristic} `}${r.nominalMm ?? '?'}${r.limits ? ` ${r.limits.minMm} to ${r.limits.maxMm}` : ''}`
    : `${characteristic} ${r.zoneMm ?? '?'}`;
  const faces = new Set(r.faceIds);
  const tied = instances.filter((i) => i.faceIds.some((f) => faces.has(f)));
  const d: Draft = {
    recordId: r.id,
    annotationRef: r.annotationRef,
    origin: 'model_pmi',
    characteristic,
    category,
    value,
    stated,
    basis: r.automationBasis,
    association: r.association,
    owners: [],
  };
  if (dimension && r.basic)
    return finish(
      d,
      'not_a_requirement',
      null,
      'A basic (theoretically exact) dimension: it carries no tolerance of its own.',
    );
  if (dimension && !r.limits)
    return finish(d, 'not_a_requirement', null, 'The dimension states no tolerance.');
  if (r.reviewState === 'conflict')
    return review(
      d,
      'record_conflict',
      "The model's value and its drawn annotation disagree: resolve it in the PMI panel.",
    );
  if (r.reviewState === 'unresolved' || (!dimension && r.zoneMm == null))
    return review(d, 'unresolved', 'The annotation could not be read.');
  if (r.reviewState === 'rejected' || r.reviewState === 'stale') {
    return review(
      d,
      'stale_or_rejected',
      r.reviewState === 'stale'
        ? 'Approved for an earlier version of the record or the file: review it again.'
        : 'An engineer rejected this value.',
    );
  }
  if (!r.automationReady)
    return review(
      d,
      'decoded_unapproved',
      'Read from drawn text, not from a model value: an engineer must approve it in the PMI panel first.',
    );
  if (r.unit !== 'mm')
    return review(d, 'non_mm_unit', `Stated in ${r.unit}, not millimetres.`);
  if (r.modifiers.length > 0)
    return review(
      d,
      'modifier_not_modelled',
      `The zone carries a modifier (${r.modifiers.join(', ')}): its effect on the tolerance is not modelled.`,
    );
  return settle(d, tied);
}

export function detectTolerances(input: {
  instances: readonly FeatureInstance[];
  records: readonly PmiRecord[];
  callouts: readonly GdtCallout[];
  drawingCallouts: readonly GdtCallout[];
  generalTolerances?: string | null;
  drawingSurfaceFinish?: {
    raUm: number;
    machinedPart: boolean;
    threaded?: ReadonlySet<string>;
  } | null;
  drawingReading?: {
    tolerances: readonly ReadTolerance[];
    generalTolerance?: string | null;
    bandOfGrade?: (grade: number, sizeMm: number) => number | null;
    confirmed?: readonly ConfirmedReading[];
  } | null;
}): ToleranceDetection {
  const detected: DetectedTolerance[] = [];
  for (const r of input.records) {
    const d = fromRecord(r, input.instances);
    if (d) detected.push(d);
  }
  if (input.records.length === 0) {
    const ownersOf = new Map<string, FeatureInstance[]>();
    for (const inst of input.instances)
      for (const s of inst.stableFaceIds)
        ownersOf.set(s, [...(ownersOf.get(s) ?? []), inst]);
    input.callouts
      .filter((c) => c.source === 'step_pmi')
      .forEach((c, n) => {
        const tied = [...new Set(c.faceIds.flatMap((f) => ownersOf.get(f) ?? []))];
        detected.push(
          settle(
            {
              recordId: `callout:${n}`,
              annotationRef: c.type,
              origin: 'model_pmi',
              characteristic: c.type,
              category: PMI_CATEGORY[c.type] ?? null,
              value: c.toleranceMm,
              stated: `${c.type} ${c.toleranceMm}`,
              basis: 'native_pmi',
              association: c.faceIds.length
                ? 'the STEP face link of the tolerance'
                : 'the STEP links this tolerance to no face',
              owners: [],
            },
            tied,
          ),
        );
      });
  }

  const read = input.drawingReading?.tolerances ?? [];
  read.forEach((t, n) => {
    detected.push(
      fromReading(
        t,
        n,
        input.instances,
        input.drawingReading?.bandOfGrade,
        input.drawingReading?.confirmed,
      ),
    );
  });

  const byFeatureCategory = new Map<string, DetectedTolerance[]>();
  for (const d of detected)
    if (d.status === 'interpretable')
      for (const k of d.featureKeys) {
        const key = `${k}|${d.category}`;
        byFeatureCategory.set(key, [...(byFeatureCategory.get(key) ?? []), d]);
      }
  const differing = new Set<DetectedTolerance>();
  for (const group of byFeatureCategory.values())
    if (group.some((d) => !same(d.value!, group[0]!.value!)))
      for (const d of group) differing.add(d);
  for (const d of differing) {
    Object.assign(d, {
      status: 'review',
      reviewCode: 'duplicate_differs',
      reason: `Two annotations state different ${d.characteristic} values on one feature: enter the governing one on the feature.`,
    });
  }

  const conflicts: ToleranceConflict[] = [];
  const model = detected.filter(
    (d) =>
      d.origin === 'model_pmi' &&
      d.category &&
      d.value != null &&
      d.status !== 'not_a_requirement',
  );
  input.drawingCallouts.forEach((c, n) => {
    const category = PMI_CATEGORY[c.type] ?? null;
    if (
      read.some(
        (t) =>
          t.kind === 'geometric' &&
          (PMI_CATEGORY[t.characteristic ?? ''] ?? null) === category &&
          t.bandMm != null &&
          same(t.bandMm, c.toleranceMm),
      )
    )
      return;
    const sameKind = model.filter((d) => d.category === category);
    if (category && sameKind.some((d) => same(d.value!, c.toleranceMm))) return;
    if (category && sameKind.length > 0) {
      const modelMm = [...new Set(sameKind.map((d) => d.value!))];
      conflicts.push({
        characteristic: c.type,
        drawingMm: c.toleranceMm,
        modelMm,
        detail: `The drawing states ${c.type} ${c.toleranceMm} mm; the model states ${modelMm.join(', ')} mm.`,
      });
      for (const d of sameKind)
        if (d.status === 'interpretable') {
          Object.assign(d, {
            status: 'review',
            reviewCode: 'drawing_cad_conflict',
            reason: `The drawing states ${c.type} ${c.toleranceMm} mm, the model ${d.value} mm: enter the governing value on the feature.`,
          });
        }
      return;
    }
    detected.push({
      recordId: `drawing:${n}`,
      annotationRef: c.type,
      origin: 'drawing',
      characteristic: c.type,
      category,
      value: c.toleranceMm,
      stated: `${c.type} ${c.toleranceMm}`,
      basis: null,
      featureKeys: [],
      labels: [],
      association: 'a drawing callout names no model face',
      status: 'review',
      reviewCode: 'drawing_only',
      reason:
        'Read from the drawing, which ties it to no feature of the model: enter it on the feature it applies to.',
    });
  });

  const note = input.drawingSurfaceFinish;
  if (note && note.raUm > 0) {
    const surfaces = input.instances.filter(
      (i) => i.key && !EDGE_TYPES.has(i.featureType) && !note.threaded?.has(i.key),
    );
    const d: Draft = {
      recordId: 'drawing:finish',
      annotationRef: 'surface finish note',
      origin: 'drawing',
      characteristic: 'roughness',
      category: 'roughness',
      value: note.raUm,
      stated: `Ra ${note.raUm} µm`,
      basis: 'drawing_note',
      association:
        "the drawing's surface finish note, which is about every machined surface",
      owners: [],
    };
    if (note.raUm > COARSEST_STATED_RA_UM) {
      detected.push(
        review(
          { ...d, basis: null },
          'uncertain_reading',
          `${d.stated} is not a surface roughness (the coarsest a drawing states is Ra ${COARSEST_STATED_RA_UM} µm): the finish note was misread. Check it on the drawing and enter the roughness on the features it applies to.`,
        ),
      );
    } else if (!note.machinedPart) {
      detected.push(
        review(
          { ...d, basis: null },
          'drawing_only',
          'The note is about the surfaces machined after the primary process: enter it on the features that are machined.',
        ),
      );
    } else if (surfaces.length === 0) {
      detected.push(
        review(d, 'not_associated', 'The part has no detected surface to state it of.'),
      );
    } else {
      detected.push(
        finish(
          { ...d, owners: surfaces },
          'interpretable',
          null,
          `${d.stated} on every machined surface: the part's ${surfaces.length} surface feature${surfaces.length === 1 ? '' : 's'}.`,
        ),
      );
    }
  }

  return {
    detected,
    general: generalTolerance(
      input.generalTolerances?.trim()
        ? input.generalTolerances
        : input.drawingReading?.generalTolerance,
    ),
    conflicts,
  };
}
