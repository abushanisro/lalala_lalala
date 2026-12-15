// The 2D path's facts: a drawing reading (drawing-readings/drawing-reading.ts) in the shared representation (dfm-report.ts), with what
// the drawing leaves open and where its own dimensions disagree. Pure.
//
// Every value is the reader's, as written on the drawing (converted to mm): `drawing_reading`, inferred, since the reading is not traced
// to sheet tokens. Two values are worked out here, and only where they are certain (`drawing_derived`): a through hole's depth in a
// sheet is the sheet's thickness, and a turned part's bore through it is its length. A block's or a turned part's overall size is not the
// material at a hole (a box section, a hollow frame, a flange): a through hole there has no depth the drawing gives, and it is listed as
// missing rather than taken as the whole part. A size the drawing does not give stays absent and is listed as missing.

import { PMI_CATEGORY } from '../bom-items/costing/shared/tolerance/feature-tolerances';

import type { DfmEvidence, EngDimension, EngFacts, EngFeature, EngFeatureKind, EngTolerance, MissingInfo } from './dfm-report';
import type { GtolCategory } from '../bom-items/costing/shared/tolerance/process-capability';
import type { DrawingFeature, DrawingHole, DrawingQuestion, DrawingShape, DrawingTolerance } from '../drawing-readings/drawing-reading';

/**
 * The parts of a drawing reading the 2D path reads. A full reading (DrawingReading) has them all; a kept one (bom_items.drawing_reading)
 * lacks some. A field that is absent (undefined) is not known to this input and is never reported missing; null is the drawing not giving it.
 */
export interface DrawingFactsInput {
  units?: 'mm' | 'inch' | null;
  material?: string | null;
  shape?: DrawingShape | null;
  holes?: readonly DrawingHole[];
  features?: readonly DrawingFeature[];
  /** As the reader returns them, or as the part keeps them (a kept reading's characteristic is plain text). */
  tolerances?: readonly (Omit<DrawingTolerance, 'characteristic'> & { characteristic: string | null })[];
  generalTolerance?: string | null;
  surfaceFinishRaUm?: number | null;
  weightG?: number | null;
  unsure?: readonly string[];
  questions?: readonly DrawingQuestion[];
}

/** A reading's geometric characteristics the capability table names differently from the model's PMI (feature-tolerances.ts PMI_CATEGORY). */
const READING_CATEGORY: Readonly<Partial<Record<string, GtolCategory>>> = { ...PMI_CATEGORY, profile_of_a_surface: 'profileOfSurface' };

/** A drawing writes a nominal to this many mm at the least: a hole within this of a toleranced diameter is that diameter. */
const NOMINAL_STEP_MM = 0.005;

const fmt = (n: number) => String(Number(n.toFixed(3)));
const read = (ref: string, says: string): DfmEvidence => ({ source: 'drawing_reading', ref, says, knowledge: 'inferred' });
const dim = (valueMm: number, ref: string, says: string): EngDimension => ({ valueMm, evidence: read(ref, says) });

/** The part's thickness along a face's normal, and the two sizes in that face's plane, from the overall form; null when the form does not give it. */
function across(shape: DrawingShape | null | undefined, face: string | null | undefined): { thicknessMm: number; planeMm: [number, number]; says: string } | null {
  if (!shape || !face) return null;
  if (shape.kind === 'sheet') return { thicknessMm: shape.thicknessMm, planeMm: [shape.lengthMm, shape.widthMm], says: `the sheet's thickness ${fmt(shape.thicknessMm)} mm` };
  if (shape.kind === 'block') {
    const { lengthMm: l, widthMm: w, heightMm: h } = shape;
    if (face === 'top' || face === 'bottom') return { thicknessMm: h, planeMm: [l, w], says: `the block's height ${fmt(h)} mm` };
    if (face === 'front' || face === 'back') return { thicknessMm: w, planeMm: [l, h], says: `the block's width ${fmt(w)} mm` };
    if (face === 'left' || face === 'right') return { thicknessMm: l, planeMm: [w, h], says: `the block's length ${fmt(l)} mm` };
    return null;
  }
  // A turned part: along the axis from an end face its whole length; across it the diameter differs step to step, so it is not worked out.
  if (face !== 'axis' || shape.segments.length === 0) return null;
  const length = shape.segments.reduce((s, x) => s + x.lengthMm, 0);
  const dia = Math.max(...shape.segments.map((s) => s.diameterMm));
  return { thicknessMm: length, planeMm: [dia, dia], says: `the part's length ${fmt(length)} mm` };
}

function envelopeOf(shape: DrawingShape | null | undefined): EngFacts['envelopeMm'] {
  if (!shape) return null;
  const sizes: [number, string][] = shape.kind === 'block'
    ? [[shape.lengthMm, 'length'], [shape.widthMm, 'width'], [shape.heightMm, 'height']]
    : shape.kind === 'sheet'
      ? [[shape.lengthMm, 'length'], [shape.widthMm, 'width'], [shape.thicknessMm, 'thickness']]
      : (() => {
        if (shape.segments.length === 0) return [];
        const dia = Math.max(...shape.segments.map((s) => s.diameterMm));
        const length = shape.segments.reduce((s, x) => s + x.lengthMm, 0);
        return [[dia, 'largest diameter'], [dia, 'largest diameter'], [length, 'overall length']] as [number, string][];
      })();
  if (sizes.length !== 3 || sizes.some(([v]) => !(v > 0))) return null;
  const [a, b, c] = [...sizes].sort((x, y) => y[0] - x[0]).map(([v, what]) => dim(v, 'overall form', `${what} ${fmt(v)} mm`));
  return [a, b, c];
}

const FEATURE_KIND: Readonly<Record<string, EngFeatureKind>> = {
  pocket: 'pocket', bore: 'bore', slot: 'slot', step: 'step', keyway: 'keyway', flat: 'flat', groove: 'groove', other: 'other',
};

export interface DrawingFacts { facts: EngFacts; missing: MissingInfo[] }

/**
 * The 2D path's facts and open points from a drawing reading. `bandOfGrade`: the ISO 286 band of an IT grade at a size (process-capability.ts
 * itBandMm over the staged table), to read a fit class (H7) as a tolerance; absent, a fit with no deviation stays unread and is listed.
 */
export function drawingFacts(reading: DrawingFactsInput, bandOfGrade?: (grade: number, sizeMm: number) => number | null): DrawingFacts {
  const missing: MissingInfo[] = [];
  const open = (kind: MissingInfo['kind'], what: string, why: string, holds: string[]) => missing.push({ what, why, path: '2d', kind, holds });
  const shape = reading.shape ?? null;

  // ── Units ──
  const units: EngFacts['units'] = reading.units === undefined
    ? { unit: null, knowledge: 'unavailable', why: 'This reading does not keep the unit the drawing is dimensioned in.' }
    : reading.units === null
      ? { unit: null, knowledge: 'unavailable', why: 'The drawing does not state its unit.' }
      : { unit: reading.units, knowledge: 'inferred', why: `Read as ${reading.units === 'mm' ? 'millimetres' : 'inches'} by the drawing reader (not traced to a sheet token); every length is in mm.` };
  if (reading.units === null) {
    open('missing', 'The unit the drawing is dimensioned in', 'Every size depends on it: a size read in the wrong unit is 25.4 times off.', ['ToleranceCapability', 'HoleDepthToDiameter', 'ToolReach', 'PartShape']);
  }

  // ── Overall form, material, weight ──
  const envelopeMm = envelopeOf(shape);
  if (shape === null) open('missing', 'The overall size of the part', 'The drawing reader found no overall length, width and height (or diameters and lengths).', ['PartShape', 'HoleDepthToDiameter']);
  const material = reading.material ? { stated: reading.material, evidence: read('material', reading.material) } : null;
  if (reading.material === null) open('missing', 'The material', 'No material is stated: whether the process can use it, and the minimum wall for it, cannot be judged.', ['MaterialForProcess', 'ThinWall']);
  const weightKg = reading.weightG != null && reading.weightG > 0 ? dim(reading.weightG / 1000, 'weight', `${fmt(reading.weightG)} g`) : null;

  // ── Holes and machined features ──
  const features: EngFeature[] = [];
  (reading.holes ?? []).forEach((h, i) => {
    const id = `hole ${i + 1}`;
    const says = `${h.count > 1 ? `${h.count}X ` : ''}${h.thread ?? `Ø${fmt(h.diameterMm)}`}${h.depthMm == null ? ' through' : ` × ${fmt(h.depthMm)} deep`}`;
    const f: EngFeature = {
      id, kind: h.thread ? 'threaded_hole' : 'hole', count: h.count, through: h.depthMm == null, thread: h.thread,
      diameter: dim(h.diameterMm, id, `Ø${fmt(h.diameterMm)}`), evidence: read(id, says),
    };
    const at = across(shape, h.face);
    if (h.depthMm != null) {
      f.depth = dim(h.depthMm, id, `${fmt(h.depthMm)} deep`);
      if (at && h.depthMm > at.thicknessMm + 1e-6) {
        open('conflict', `${says}: deeper than the part`, `The hole is ${fmt(h.depthMm)} mm deep from the ${h.face} face, and ${at.says} is less.`, ['HoleDepthToDiameter']);
      }
    } else if (at && shape?.kind === 'sheet') {
      f.depth = { valueMm: at.thicknessMm, evidence: { source: 'drawing_derived', ref: id, says: `through: ${at.says}`, knowledge: 'inferred' } };
    } else {
      open('missing', `The depth of ${says}`, 'It is through, and the drawing gives no material thickness where it is drilled (the overall size is not the wall it goes through).', ['HoleDepthToDiameter']);
    }
    if (at && h.diameterMm >= Math.min(...at.planeMm) - 1e-6) {
      open('conflict', `${says}: wider than the face`, `Its diameter is not less than the ${fmt(Math.min(...at.planeMm))} mm of the ${h.face} face it is drilled into.`, ['HoleDepthToDiameter']);
    }
    features.push(f);
  });
  if (shape?.kind === 'turned' && shape.boreDiameterMm != null) {
    const length = shape.segments.reduce((s, x) => s + x.lengthMm, 0);
    const deep = shape.boreDepthMm ?? null;
    const f: EngFeature = {
      id: 'bore', kind: 'bore', count: 1, through: deep == null, thread: null,
      diameter: dim(shape.boreDiameterMm, 'bore', `bore Ø${fmt(shape.boreDiameterMm)}`),
      depth: deep != null ? dim(deep, 'bore', `${fmt(deep)} deep`) : { valueMm: length, evidence: { source: 'drawing_derived', ref: 'bore', says: `through: the part's length ${fmt(length)} mm`, knowledge: 'inferred' } },
      evidence: read('bore', `bore Ø${fmt(shape.boreDiameterMm)}${deep == null ? ' through' : ` × ${fmt(deep)} deep`}`),
    };
    features.push(f);
  }
  (reading.features ?? []).forEach((m, i) => {
    const id = `feature ${i + 1}`;
    const f: EngFeature = { id, kind: FEATURE_KIND[m.kind] ?? 'other', count: m.count, through: m.through, thread: null, evidence: read(id, m.stated) };
    if (m.unsure) open('unsure', m.stated, 'The drawing reader was not sure of this feature: its sizes are not judged.', ['ToolReach', 'NarrowMilledFeature', 'CornerCutterReach']);
    else {
      if (m.widthMm != null) f.width = dim(m.widthMm, id, `width ${fmt(m.widthMm)} mm`);
      if (m.lengthMm != null) f.length = dim(m.lengthMm, id, `length ${fmt(m.lengthMm)} mm`);
      if (m.depthMm != null) f.depth = dim(m.depthMm, id, `depth ${fmt(m.depthMm)} mm`);
      if (m.cornerRadiusMm != null) f.cornerRadius = dim(m.cornerRadiusMm, id, `corner R${fmt(m.cornerRadiusMm)}`);
      const at = across(shape, m.face);
      if (m.depthMm != null && at && m.depthMm > at.thicknessMm + 1e-6) {
        open('conflict', `${m.stated}: deeper than the part`, `It is ${fmt(m.depthMm)} mm deep from the ${m.face} face, and ${at.says} is less.`, ['ToolReach']);
      }
      if ((m.kind === 'pocket' || m.kind === 'slot' || m.kind === 'keyway') && (m.widthMm == null || (m.depthMm == null && !m.through))) {
        open('missing', `The ${m.widthMm == null ? 'width' : 'depth'} of ${m.stated}`, 'Without it the cutter reach of this feature is not judged.', ['ToolReach', 'NarrowMilledFeature']);
      }
      if (m.kind === 'pocket' && m.cornerRadiusMm == null) {
        open('missing', `The inside corner radius of ${m.stated}`, 'Without it the corner cutter is not judged.', ['SharpInternalCorner', 'CornerCutterReach']);
      }
    }
    features.push(f);
  });

  // ── Tolerances and finish ──
  const holeDiameters = features.filter((f) => f.kind === 'hole' || f.kind === 'threaded_hole' || f.kind === 'bore').flatMap((f) => (f.diameter ? [f.diameter.valueMm] : []));
  const outsideDiameters = shape?.kind === 'turned' ? shape.segments.map((s) => s.diameterMm) : [];
  const tolerances: EngTolerance[] = [];
  (reading.tolerances ?? []).forEach((t, i) => {
    const id = `tolerance ${i + 1}`;
    if (t.unsure) { open('unsure', t.stated, 'The drawing reader was not sure of this tolerance or of what it is on: it is not judged.', ['ToleranceCapability']); return; }
    const category: GtolCategory | null = t.kind === 'size' ? (t.diameter ? 'diamTolerance' : 'tolerance') : READING_CATEGORY[t.characteristic ?? ''] ?? null;
    if (!category) { open('missing', t.stated, `The capability tables have no ${t.characteristic?.replace(/_/g, ' ') ?? 'such'} tolerance: it is not judged.`, ['ToleranceCapability']); return; }
    // A size is +/- half its band; a fit class is the band of its ISO grade at the dimension (as auto-detect.ts reads it). A geometric tolerance is its zone.
    const grade = t.kind === 'size' && t.bandMm == null && t.fit ? Number(/\d+$/.exec(t.fit)?.[0]) : NaN;
    const band = t.bandMm ?? (Number.isFinite(grade) && t.nominalMm != null ? bandOfGrade?.(grade, t.nominalMm) ?? null : null);
    if (band == null || !(band > 0)) {
      open('missing', t.stated, t.fit ? `The fit ${t.fit} could not be read as a tolerance at this size (ISO 286).` : 'No tolerance value could be read from it.', ['ToleranceCapability']);
      return;
    }
    const value = Math.round((t.kind === 'size' ? band / 2 : band) * 1e6) / 1e6;
    const near = (xs: number[]) => t.nominalMm != null && xs.some((d) => Math.abs(d - t.nominalMm!) <= Math.max(band, NOMINAL_STEP_MM) + 1e-9);
    const on: EngTolerance['on'] = t.diameter && near(holeDiameters) ? 'hole' : t.diameter && near(outsideDiameters) ? 'outside_diameter' : 'other';
    tolerances.push({ id, category, value, sizeMm: t.nominalMm, on, count: t.count, evidence: read(id, t.stated) });
  });
  if (reading.surfaceFinishRaUm != null && reading.surfaceFinishRaUm > 0) {
    tolerances.push({ id: 'surface finish', category: 'roughness', value: reading.surfaceFinishRaUm, sizeMm: null, on: 'other', count: 1, evidence: read('surface finish', `Ra ${fmt(reading.surfaceFinishRaUm)} µm`) });
  } else if (reading.surfaceFinishRaUm === null) {
    open('missing', 'The surface finish', 'No surface roughness (Ra) is stated: the finish each process leaves is not judged against it.', ['SurfaceFinishCapability']);
  }
  if (reading.generalTolerance === null && reading.tolerances !== undefined) {
    open('missing', 'A general tolerance note', 'Dimensions without a tolerance of their own have no stated limit (ISO 2768 or a "±" note).', ['ToleranceCapability']);
  }

  // ── What the reader itself left open ──
  for (const u of reading.unsure ?? []) open('unsure', u, 'The drawing reader could not read this clearly or had to interpret it.', []);
  for (const q of reading.questions ?? []) open('missing', q.question, 'The drawing leaves this open, and it changes how the part is made.', []);

  return {
    facts: { path: '2d', units, envelopeMm, material, weightKg, features, tolerances, generalTolerance: reading.generalTolerance ?? null },
    missing,
  };
}
