// What the part's files say about tolerances, and which of it can be read as a requirement on one feature. Pure, and the same for every manufacturing process:
// nothing here knows what a process holds or what an operation costs (that is process-profile.ts and the engines behind it).
//
// Sources, never merged:
//   model PMI records   feature graph pmi.records (pmi-records.ts): dimensions with limits and geometric tolerances, each with its validation and review state and
//                       the faces the engine tied it to
//   model callouts      feature graph pmi.gdt_callouts with a STEP face link (gdt-callouts.ts), on an analysis that predates the records
//   drawing callouts    drawing_intelligence.gdt_callouts: a type and a value with no tie to the 3D model
//   general tolerance   drawing_intelligence.general_tolerances (ISO 2768-m, ISO 8062-3 DCTG ...): a note about every untoleranced dimension
//   surface finish      drawing_intelligence.surface_finish_ra: the drawing's finish note ("all machined surfaces Ra 1.6")
//
// The drawing's surface finish is a requirement on every surface of a machined part, by itself (user decision 2026-12-03: what the drawing states
// applies automatically, and a value entered on a feature always governs). On a part of another process the note is about the surfaces machined
// after the primary process, which nothing here knows: it is listed for review.
//
// A record becomes a requirement ('interpretable') only when all of this holds:
//   - it may drive a decision: native verified PMI, or a decoded value an engineer approved for this content and this file;
//   - it states one of the interpretations below, in millimetres, with no modifier on its zone;
//   - the engine tied it to at least one detected feature of the type the interpretation is about;
//   - no second record states a different value of the same category on the same feature, and the drawing does not state another value of it.
//
//   diameter with limits (not basic)          hole            diamTolerance = half the band
//   position zone                             hole            positionTolerance
//   circularity, cylindricity zone            hole            the same category
//   flatness, parallelism, perpendicularity   planar face     the same category
//
// Everything else is 'review' with its code and a sentence, or 'not_a_requirement' (a basic dimension, a nominal with no tolerance, a datum). Nothing is inferred
// from geometry, and a general tolerance is reported, never spread onto features: no table of it is staged.

import type { GdtCallout } from '../physics/gdt-callouts';
import { PMI_CATEGORY, type FeatureInstance } from './feature-tolerances';
import type { PmiRecord } from './pmi-records';
import type { GtolCategory } from './process-capability';

/**
 * The coarsest surface roughness a drawing states, in micrometres Ra: roughness grade N12 of ISO 1302, the top of the series (0.025
 * to 50 µm). A finish note read as more than this is not a roughness. The drawing analysis took the 2768 of a general tolerance note
 * ("ISO 2768-mH") for one, and it became the required roughness of every surface of the part (2026-12-16).
 */
export const COARSEST_STATED_RA_UM = 50;

export type ToleranceReviewCode =
  | 'drawing_only' | 'not_associated' | 'unsupported_feature' | 'unsupported_characteristic' | 'modifier_not_modelled'
  | 'decoded_unapproved' | 'stale_or_rejected' | 'record_conflict' | 'unresolved' | 'duplicate_differs' | 'drawing_cad_conflict' | 'non_mm_unit'
  | 'uncertain_reading';

export interface DetectedTolerance {
  /** The PMI record id, or `callout:<n>` / `drawing:<n>` for a callout. */
  recordId: string;
  /** The annotation as the file names it (the callout's type for a drawing). */
  annotationRef: string;
  origin: 'model_pmi' | 'drawing';
  /** diameter | position | flatness | ... as the file states it. */
  characteristic: string;
  /** The capability category and value it amounts to (+/- mm for a size, zone width in mm otherwise); null when it has no interpretation. */
  category: GtolCategory | null;
  value: number | null;
  /** What the file states, for display: "Ø5.5 5.35 to 5.65", "position 0.15". */
  stated: string;
  /**
   * Why it may drive a decision; null when it may not. `drawing_note`: the drawing states it of every machined surface. `drawing_reading`:
   * the drawing's reading states it of holes of one diameter, and the model has exactly that many of them.
   */
  basis: 'native_pmi' | 'engineer_approved' | 'drawing_note' | 'drawing_reading' | null;
  /** The detected features it applies to (stable keys and labels, same order). */
  featureKeys: string[];
  labels: string[];
  /** How the engine tied it to those features, in its own words. */
  association: string;
  status: 'interpretable' | 'review' | 'not_a_requirement';
  reviewCode: ToleranceReviewCode | null;
  reason: string;
}

export interface GeneralTolerance {
  text: string;
  standard: 'ISO 2768' | 'ISO 8062-3' | 'unsupported';
  /** Always false: a general tolerance is reported, not applied to features. */
  applied: false;
  reason: string;
}

export interface ToleranceConflict { characteristic: string; drawingMm: number; modelMm: number[]; detail: string }

export interface ToleranceDetection {
  detected: DetectedTolerance[];
  general: GeneralTolerance | null;
  conflicts: ToleranceConflict[];
}

export const EMPTY_DETECTION: ToleranceDetection = { detected: [], general: null, conflicts: [] };

const HOLE_TYPES: ReadonlySet<string> = new Set(['SimpleHole', 'MultiStepHole']);
/** Features that are edges, not surfaces: a surface finish is not stated of them. */
const EDGE_TYPES: ReadonlySet<string> = new Set(['Edge', 'SharpEdge']);
const FACE_TYPES: ReadonlySet<string> = new Set(['PlanarFace']);

/** The feature types each interpretable category is about. */
const FEATURE_TYPES_OF: Partial<Record<GtolCategory, { types: ReadonlySet<string>; noun: string }>> = {
  diamTolerance: { types: HOLE_TYPES, noun: 'hole' },
  positionTolerance: { types: HOLE_TYPES, noun: 'hole' },
  circularity: { types: HOLE_TYPES, noun: 'hole' },
  cylindricity: { types: HOLE_TYPES, noun: 'hole' },
  flatness: { types: FACE_TYPES, noun: 'planar face' },
  parallelism: { types: FACE_TYPES, noun: 'planar face' },
  perpendicularity: { types: FACE_TYPES, noun: 'planar face' },
};

/** The categories a tolerance stated of a hole's diameter is about. */
const HOLE_TYPES_OF_READING: ReadonlySet<GtolCategory> = new Set<GtolCategory>(['diamTolerance', 'positionTolerance', 'circularity', 'cylindricity']);

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

function generalTolerance(text: string | null | undefined): GeneralTolerance | null {
  const t = text?.trim();
  if (!t) return null;
  const standard = /2768/.test(t) ? 'ISO 2768' : /8062/.test(t) ? 'ISO 8062-3' : 'unsupported';
  return {
    text: t, standard, applied: false,
    reason: standard === 'unsupported'
      ? 'This general-tolerance note is not one of the standards read (ISO 2768, ISO 8062-3): not applied.'
      : `${standard} applies to every dimension with no tolerance of its own. Its table is not staged, so it is reported and not applied to features.`,
  };
}

/**
 * One tolerance as the drawing's reading states it (drawing-readings/drawing-reading.ts DrawingTolerance): on a dimension (its band, or a
 * fit class), or in a feature control frame (its zone). `unsure`: the reader could not read it clearly or place it.
 */
/**
 * A callout of the drawing's reading that a person confirmed: the callout as it was read (`stated`, what it is known by), the category
 * and the value it is a requirement of (the value read, or the person's correction, in the category's unit), and the features it is on.
 * It is kept with the part for the drawing and the model it was confirmed on (feature-tolerance.service.ts), so it is asked once.
 */
export interface ConfirmedReading { stated: string; category: GtolCategory; value: number; featureKeys: string[] }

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

/** A drawing writes a nominal to this many mm at the least: a model's diameter this close to it is that diameter. */
const NOMINAL_STEP_MM = 0.005;

/**
 * A tolerance of the drawing's reading on the model. It is tied only to holes, and only by what the drawing itself states: a diameter and how
 * many holes carry it. The model must have exactly that many holes of that diameter (within the tolerance's own band); anything else is left
 * for a person to place, with why. A tolerance the reader was unsure of is never applied.
 */
function fromReading(
  t: ReadTolerance, n: number, instances: readonly FeatureInstance[], bandOfGrade?: (grade: number, sizeMm: number) => number | null,
  confirmed?: readonly ConfirmedReading[],
): DetectedTolerance {
  const characteristic = t.kind === 'size' ? (t.diameter ? 'diameter' : 'size') : t.characteristic ?? 'geometric';
  const category: GtolCategory | null = t.kind === 'size' ? (t.diameter ? 'diamTolerance' : 'tolerance') : PMI_CATEGORY[t.characteristic ?? ''] ?? null;
  // A size is +/- half its band; a fit class is the band of its ISO grade at the dimension. A geometric tolerance is its zone.
  const grade = t.kind === 'size' && t.bandMm == null && t.fit ? Number(/\d+$/.exec(t.fit)?.[0]) : NaN;
  const band = t.bandMm ?? (Number.isFinite(grade) && t.nominalMm != null ? bandOfGrade?.(grade, t.nominalMm) ?? null : null);
  const value = band == null ? null : r4(t.kind === 'size' ? band / 2 : band);
  const d: Draft = {
    recordId: `reading:${n}`, annotationRef: 'drawing reading', origin: 'drawing', characteristic, category, value, stated: t.stated, basis: 'drawing_reading',
    association: 'the diameter and the number of holes the drawing states', owners: [],
  };
  const unplaced = (reviewCode: ToleranceReviewCode, reason: string) => review({ ...d, basis: null }, reviewCode, reason);
  // A person confirmed this callout: its value as they confirmed or corrected it, on the features they named. It is then a requirement
  // like any the drawing states, whatever kept it from being placed (an unsure reading, a size that finds no feature, a count that
  // differs). A feature that is gone (another model) leaves the callout to be looked at again.
  const said = confirmed?.find((c) => c.stated === t.stated);
  if (said) {
    const owners = instances.filter((i) => i.key && said.featureKeys.includes(i.key));
    if (owners.length > 0 && owners.length === new Set(said.featureKeys).size) {
      return finish({ ...d, category: said.category, value: said.value, basis: 'drawing_reading', association: 'the features a person confirmed it on', owners },
        'interpretable', null, `${t.stated} on ${owners.map((o) => o.label).join(', ')}: confirmed by a person.`);
    }
  }
  if (t.unsure) return unplaced('uncertain_reading', 'The drawing reader was not sure of this tolerance: check it on the drawing, and enter it on the feature it applies to.');
  if (!category) return unplaced('unsupported_characteristic', `No validated interpretation of a ${characteristic} tolerance yet: enter it on the feature if it matters.`);
  if (value == null) return unplaced('unresolved', `The drawing gives the fit class ${t.fit ?? ''} and no deviation, and its ISO 286 grade could not be read at this size: enter the tolerance on the feature.`);
  if (!t.diameter || t.nominalMm == null || !HOLE_TYPES_OF_READING.has(category)) {
    return unplaced('drawing_only', 'The drawing ties it to no feature of the model that can be found by its size: enter it on the feature it applies to.');
  }
  const within = Math.max(band ?? 0, NOMINAL_STEP_MM);
  const holes = instances.filter((i) => HOLE_TYPES.has(i.featureType) && i.key && i.sizeMm != null && Math.abs(i.sizeMm - t.nominalMm!) <= within + 1e-9);
  if (holes.length !== t.count) {
    return unplaced('not_associated', holes.length === 0
      ? `The model has no hole of Ø${t.nominalMm} mm to put it on: enter it on the feature it applies to.`
      : `The drawing states it of ${t.count} hole${t.count === 1 ? '' : 's'} of Ø${t.nominalMm} mm and the model has ${holes.length}: enter it on the ${t.count === 1 ? 'one' : 'ones'} it applies to.`);
  }
  return finish({ ...d, owners: holes }, 'interpretable', null, `${t.stated} on ${holes.map((o) => o.label).join(', ')}: the model's ${holes.length === 1 ? 'hole' : `${holes.length} holes`} of Ø${t.nominalMm} mm.`);
}

type Draft = Omit<DetectedTolerance, 'featureKeys' | 'labels' | 'status' | 'reviewCode' | 'reason'> & { owners: FeatureInstance[] };

const review = (d: Draft, reviewCode: ToleranceReviewCode, reason: string): DetectedTolerance => finish(d, 'review', reviewCode, reason);
function finish(d: Draft, status: DetectedTolerance['status'], reviewCode: ToleranceReviewCode | null, reason: string): DetectedTolerance {
  const { owners, ...rest } = d;
  return { ...rest, featureKeys: owners.map((o) => o.key!), labels: owners.map((o) => o.label), status, reviewCode, reason };
}

/** A category's owners among the features a record is tied to, or why it has none. */
function settle(d: Draft, tied: readonly FeatureInstance[]): DetectedTolerance {
  const rule = d.category ? FEATURE_TYPES_OF[d.category] : undefined;
  if (!d.category || !rule || d.value == null) {
    return review(d, 'unsupported_characteristic', `No validated interpretation of a ${d.characteristic} tolerance yet: enter it on the feature if it matters.`);
  }
  if (tied.length === 0) return review(d, 'not_associated', `Tied to no detected feature (${d.association || 'the file links it to no face'}).`);
  const owners = tied.filter((i) => rule.types.has(i.featureType) && i.key);
  if (owners.length === 0) {
    const kinds = [...new Set(tied.map((i) => i.featureType))].join(', ');
    return review(d, 'unsupported_feature', `A ${d.characteristic} tolerance is read on a ${rule.noun}; this one is tied to ${kinds}${tied.some((i) => !i.key) ? ' (no stable id: re-run analysis)' : ''}.`);
  }
  return finish({ ...d, owners }, 'interpretable', null, `${d.stated} on ${owners.map((o) => o.label).join(', ')}.`);
}

function fromRecord(r: PmiRecord, instances: readonly FeatureInstance[]): DetectedTolerance | null {
  if (r.recordType === 'datum') return null;
  const dimension = r.recordType === 'dimension';
  const characteristic = (dimension ? r.dimensionType : r.characteristic) ?? 'unknown';
  const category: GtolCategory | null = dimension ? (characteristic === 'diameter' ? 'diamTolerance' : null) : PMI_CATEGORY[characteristic] ?? null;
  const value = dimension ? (r.limits ? r4((r.limits.maxMm - r.limits.minMm) / 2) : null) : r.zoneMm;
  const stated = dimension
    ? `${characteristic === 'diameter' ? 'Ø' : `${characteristic} `}${r.nominalMm ?? '?'}${r.limits ? ` ${r.limits.minMm} to ${r.limits.maxMm}` : ''}`
    : `${characteristic} ${r.zoneMm ?? '?'}`;
  const faces = new Set(r.faceIds);
  const tied = instances.filter((i) => i.faceIds.some((f) => faces.has(f)));
  const d: Draft = {
    recordId: r.id, annotationRef: r.annotationRef, origin: 'model_pmi', characteristic, category, value, stated,
    basis: r.automationBasis, association: r.association, owners: [],
  };
  if (dimension && r.basic) return finish(d, 'not_a_requirement', null, 'A basic (theoretically exact) dimension: it carries no tolerance of its own.');
  if (dimension && !r.limits) return finish(d, 'not_a_requirement', null, 'The dimension states no tolerance.');
  if (r.reviewState === 'conflict') return review(d, 'record_conflict', 'The model\'s value and its drawn annotation disagree: resolve it in the PMI panel.');
  if (r.reviewState === 'unresolved' || (!dimension && r.zoneMm == null)) return review(d, 'unresolved', 'The annotation could not be read.');
  if (r.reviewState === 'rejected' || r.reviewState === 'stale') {
    return review(d, 'stale_or_rejected', r.reviewState === 'stale' ? 'Approved for an earlier version of the record or the file: review it again.' : 'An engineer rejected this value.');
  }
  if (!r.automationReady) return review(d, 'decoded_unapproved', 'Read from drawn text, not from a model value: an engineer must approve it in the PMI panel first.');
  if (r.unit !== 'mm') return review(d, 'non_mm_unit', `Stated in ${r.unit}, not millimetres.`);
  if (r.modifiers.length > 0) return review(d, 'modifier_not_modelled', `The zone carries a modifier (${r.modifiers.join(', ')}): its effect on the tolerance is not modelled.`);
  return settle(d, tied);
}

export function detectTolerances(input: {
  instances: readonly FeatureInstance[];
  /** resolvePmiRecords(featureGraph, current reviews). */
  records: readonly PmiRecord[];
  /** resolveGdtCallouts(featureGraph, drawing): read only when the analysis carries no records. */
  callouts: readonly GdtCallout[];
  /** drawingGdtCallouts(drawing). */
  drawingCallouts: readonly GdtCallout[];
  generalTolerances?: string | null;
  /**
   * The drawing's surface finish note (Ra, micrometres), and whether the part is machined all over (every surface of it is a machined
   * surface). `threaded`: the keys of its threaded holes, which are cut to their thread's form and are no surface the note speaks of.
   */
  drawingSurfaceFinish?: { raUm: number; machinedPart: boolean; threaded?: ReadonlySet<string> } | null;
  /**
   * What the drawing's reading states (the vision reader, kept with the part's drawing): its tolerances and its general tolerance note.
   * `bandOfGrade`: the width of an ISO 286 grade at a size, for a dimension given as a fit class.
   */
  drawingReading?: {
    tolerances: readonly ReadTolerance[]; generalTolerance?: string | null; bandOfGrade?: (grade: number, sizeMm: number) => number | null;
    /** The callouts a person confirmed, for the drawing and the model the part has now (ConfirmedReading). */
    confirmed?: readonly ConfirmedReading[];
  } | null;
}): ToleranceDetection {
  const detected: DetectedTolerance[] = [];
  for (const r of input.records) {
    const d = fromRecord(r, input.instances);
    if (d) detected.push(d);
  }
  if (input.records.length === 0) {
    // An analysis from before the records: the model's callouts, tied by their STEP face link.
    const ownersOf = new Map<string, FeatureInstance[]>();
    for (const inst of input.instances) for (const s of inst.stableFaceIds) ownersOf.set(s, [...(ownersOf.get(s) ?? []), inst]);
    input.callouts.filter((c) => c.source === 'step_pmi').forEach((c, n) => {
      const tied = [...new Set(c.faceIds.flatMap((f) => ownersOf.get(f) ?? []))];
      detected.push(settle({
        recordId: `callout:${n}`, annotationRef: c.type, origin: 'model_pmi', characteristic: c.type, category: PMI_CATEGORY[c.type] ?? null,
        value: c.toleranceMm, stated: `${c.type} ${c.toleranceMm}`, basis: 'native_pmi',
        association: c.faceIds.length ? 'the STEP face link of the tolerance' : 'the STEP links this tolerance to no face', owners: [],
      }, tied));
    });
  }

  // The drawing's reading, before values are compared: what it states of a feature counts beside what the model states of it.
  const read = input.drawingReading?.tolerances ?? [];
  read.forEach((t, n) => { detected.push(fromReading(t, n, input.instances, input.drawingReading?.bandOfGrade, input.drawingReading?.confirmed)); });

  // Two different values of one category on one feature: neither is chosen.
  const byFeatureCategory = new Map<string, DetectedTolerance[]>();
  for (const d of detected) if (d.status === 'interpretable') for (const k of d.featureKeys) {
    const key = `${k}|${d.category}`;
    byFeatureCategory.set(key, [...(byFeatureCategory.get(key) ?? []), d]);
  }
  const differing = new Set<DetectedTolerance>();
  for (const group of byFeatureCategory.values()) if (group.some((d) => !same(d.value!, group[0]!.value!))) for (const d of group) differing.add(d);
  for (const d of differing) {
    Object.assign(d, { status: 'review', reviewCode: 'duplicate_differs', reason: `Two annotations state different ${d.characteristic} values on one feature: enter the governing one on the feature.` });
  }

  // The drawing against the model, characteristic by characteristic (a drawing callout names no feature).
  const conflicts: ToleranceConflict[] = [];
  const model = detected.filter((d) => d.origin === 'model_pmi' && d.category && d.value != null && d.status !== 'not_a_requirement');
  input.drawingCallouts.forEach((c, n) => {
    const category = PMI_CATEGORY[c.type] ?? null;
    // The same callout as the drawing's reading states it is listed once, by the reading.
    if (read.some((t) => t.kind === 'geometric' && (PMI_CATEGORY[t.characteristic ?? ''] ?? null) === category && t.bandMm != null && same(t.bandMm, c.toleranceMm))) return;
    const sameKind = model.filter((d) => d.category === category);
    if (category && sameKind.some((d) => same(d.value!, c.toleranceMm))) return; // the two sources agree
    if (category && sameKind.length > 0) {
      const modelMm = [...new Set(sameKind.map((d) => d.value!))];
      conflicts.push({ characteristic: c.type, drawingMm: c.toleranceMm, modelMm, detail: `The drawing states ${c.type} ${c.toleranceMm} mm; the model states ${modelMm.join(', ')} mm.` });
      for (const d of sameKind) if (d.status === 'interpretable') {
        Object.assign(d, { status: 'review', reviewCode: 'drawing_cad_conflict', reason: `The drawing states ${c.type} ${c.toleranceMm} mm, the model ${d.value} mm: enter the governing value on the feature.` });
      }
      return;
    }
    detected.push({
      recordId: `drawing:${n}`, annotationRef: c.type, origin: 'drawing', characteristic: c.type, category, value: c.toleranceMm, stated: `${c.type} ${c.toleranceMm}`,
      basis: null, featureKeys: [], labels: [], association: 'a drawing callout names no model face', status: 'review', reviewCode: 'drawing_only',
      reason: 'Read from the drawing, which ties it to no feature of the model: enter it on the feature it applies to.',
    });
  });

  const note = input.drawingSurfaceFinish;
  if (note && note.raUm > 0) {
    const surfaces = input.instances.filter((i) => i.key && !EDGE_TYPES.has(i.featureType) && !note.threaded?.has(i.key));
    const d: Draft = {
      recordId: 'drawing:finish', annotationRef: 'surface finish note', origin: 'drawing', characteristic: 'roughness', category: 'roughness', value: note.raUm,
      stated: `Ra ${note.raUm} µm`, basis: 'drawing_note', association: "the drawing's surface finish note, which is about every machined surface", owners: [],
    };
    if (note.raUm > COARSEST_STATED_RA_UM) {
      // Not a roughness: a number read from beside the finish note (a standard's number, a size). It is never a requirement.
      detected.push(review({ ...d, basis: null }, 'uncertain_reading',
        `${d.stated} is not a surface roughness (the coarsest a drawing states is Ra ${COARSEST_STATED_RA_UM} µm): the finish note was misread. Check it on the drawing and enter the roughness on the features it applies to.`));
    } else if (!note.machinedPart) {
      detected.push(review({ ...d, basis: null }, 'drawing_only', 'The note is about the surfaces machined after the primary process: enter it on the features that are machined.'));
    } else if (surfaces.length === 0) {
      detected.push(review(d, 'not_associated', 'The part has no detected surface to state it of.'));
    } else {
      detected.push(finish({ ...d, owners: surfaces }, 'interpretable', null, `${d.stated} on every machined surface: the part's ${surfaces.length} surface feature${surfaces.length === 1 ? '' : 's'}.`));
    }
  }

  return { detected, general: generalTolerance(input.generalTolerances?.trim() ? input.generalTolerances : input.drawingReading?.generalTolerance), conflicts };
}
