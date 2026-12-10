/**
 * The CAD engine's request to plan a part's NC programs from its 2D drawing (cad-engine POST /cam/generate-from-drawing, cam/drawing_cam.py),
 * made from what the drawing reading kept with the part: its overall form, its holes and its machined features (the machining reading).
 * A part with no 3D model is then timed like one with a model (user decision 2026-12-08: the drawing's CAM time sets its machining cost).
 * Pure: nothing here reads the database.
 *
 * What the engine cannot take is left out and said, never guessed into a size: a feature with no size, a groove or a flat (a turned
 * part's), anything "other". Where the drawing does not show the face a hole or a feature is machined from, the top is taken and said.
 * A through feature that breaks into the part's cavity is cut through the wall to it, as the measurement takes it (drawing-cavities.ts).
 * The reader's open questions are not answered here: the estimate is made from what the drawing states, and each open question is said.
 */
import { throughHoleDepth, throughWalls } from '../../../drawing-readings/drawing-cavities';
import { nominalThreadDiameterMm, unifiedThreadSize } from '../machining/thread-size';
import { isoCoarsePitchMm } from '../shared/core/default-rates.constants';

import type { DrawingFeature, DrawingHole, DrawingQuestion, DrawingShape } from '../../../drawing-readings/drawing-reading';

/** The faces the engine plans (cam/drawing_cam.py FACES). */
const ENGINE_FACES = ['top', 'bottom', 'front', 'back', 'left', 'right'] as const;
type EngineFace = (typeof ENGINE_FACES)[number];

/** The engine's limits (cam/drawing_cam.py LIMITS and read_request's bounds). */
const MAX_FEATURES = 60;
const HOLE_DIAMETER_MM = { min: 0.5, max: 500 } as const;
const SIZE_MM = { min: 0.5, max: 5000 } as const;
/** The deepest a standard drill goes, in diameters: long-series carbide drills are made to 12 x D (Sandvik CoroDrill 860, Guhring RT 100);
 *  deeper is gun drilling, which a drawing calls out. A hole with no depth stated that would go deeper is a blind hole of unstated depth. */
const MAX_THROUGH_DRILL_DIAMETERS = 12;

export interface DrawingCamForm {
  kind: 'block' | 'turned';
  length_mm?: number; width_mm?: number; height_mm?: number;
  segments?: { diameter_mm: number; length_mm: number }[];
  bore_diameter_mm?: number; bore_depth_mm?: number;
}

export interface DrawingCamFeature {
  kind: 'pocket' | 'slot' | 'step' | 'hole';
  face: EngineFace;
  count: number;
  length_mm?: number; width_mm?: number; depth_mm?: number; corner_radius_mm?: number; diameter_mm?: number;
  thread?: { size: string; nominal_mm: number; pitch_mm: number };
}

export type DrawingCamRequest =
  | { ok: true; form: DrawingCamForm; features: DrawingCamFeature[]; assumptions: string[] }
  | { ok: false; why: string };

const inRange = (v: number | null | undefined, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toString()} ${n === 1 ? one : many}`;

/** A thread callout ("M6x1", "M8", "1/4-20 UNC") as the engine taps it; null when its size cannot be read. */
export function threadOf(callout: string): { size: string; nominal_mm: number; pitch_mm: number } | null {
  const size = callout.trim();
  const nominal = nominalThreadDiameterMm(size);
  if (nominal == null) return null;
  const written = /^M\s*\d+(?:\.\d+)?\s*[xX×]\s*(\d+(?:\.\d+)?)/.exec(size.toUpperCase());
  const pitch = written ? Number(written[1]) : (unifiedThreadSize(size)?.pitchMm ?? isoCoarsePitchMm(nominal));
  if (pitch == null || !(pitch > 0) || pitch >= nominal) return null;
  return { size: size.slice(0, 40), nominal_mm: nominal, pitch_mm: pitch };
}

/**
 * The engine's request from a part's kept drawing reading, or why there is none: no overall form (nothing to plan from), or a sheet part
 * (cut and bent, not milled).
 */
export function drawingCamRequest(reading: { shape: DrawingShape | null; holes: readonly DrawingHole[]; features: readonly DrawingFeature[]; questions?: readonly DrawingQuestion[] }): DrawingCamRequest {
  const { shape } = reading;
  if (!shape) return { ok: false, why: "The part's drawing does not give its overall size, so there is nothing to plan the machining from. Give the size, or add its STEP file." };
  if (shape.kind === 'sheet') return { ok: false, why: 'A sheet part is cut and formed, not milled: no machining toolpaths are planned for it.' };

  const assumptions: string[] = [];
  let form: DrawingCamForm;
  if (shape.kind === 'block') {
    form = { kind: 'block', length_mm: shape.lengthMm, width_mm: shape.widthMm, height_mm: shape.heightMm };
  } else {
    form = {
      kind: 'turned', segments: shape.segments.map((s) => ({ diameter_mm: s.diameterMm, length_mm: s.lengthMm })),
      ...(shape.boreDiameterMm ? { bore_diameter_mm: shape.boreDiameterMm } : {}),
      ...(shape.boreDiameterMm && shape.boreDepthMm ? { bore_depth_mm: shape.boreDepthMm } : {}),
    };
  }

  const features: DrawingCamFeature[] = [];
  let facesTaken = 0;
  const faceOf = (face: string | null | undefined): EngineFace => {
    if (face && (ENGINE_FACES as readonly string[]).includes(face)) return face as EngineFace;
    facesTaken += 1;
    return 'top';
  };

  // Holes: each specification as the drawing states it, its thread tapped when the callout's size can be read.
  const unreadThreads: string[] = [];
  const blindUnstated: string[] = [];
  const holeWalls: string[] = [];
  let holesOut = 0;
  for (const h of reading.holes) {
    if (!inRange(h.diameterMm, HOLE_DIAMETER_MM.min, HOLE_DIAMETER_MM.max)) { holesOut += h.count; continue; }
    const thread = h.thread ? threadOf(h.thread) : null;
    if (h.thread && !thread) unreadThreads.push(h.thread);
    const count = Math.max(1, Math.round(h.count));
    let depth = inRange(h.depthMm, 0.05, SIZE_MM.max) ? h.depthMm : undefined;
    if (depth === undefined) {
      // Through (the reading states no depth): through the wall to the cavity it breaks into, as a through feature is; and only as far as
      // a drill reaches. Deeper, it is a blind hole whose depth the drawing does not state: left out, and said.
      const through = throughHoleDepth(shape, reading.features, h.face ?? null, h.diameterMm);
      if (through && through.depthMm <= 0) { holeWalls.push(`${plural(count, `Ø${h.diameterMm} hole`)} on the ${h.face} ${through.wall!.reason}`); continue; }
      if (through && through.depthMm > MAX_THROUGH_DRILL_DIAMETERS * h.diameterMm) {
        blindUnstated.push(`${plural(count, `Ø${h.diameterMm} hole`)} on the ${h.face} (through would be ${through.depthMm} mm, ${Math.round(through.depthMm / h.diameterMm)} x its diameter)`);
        continue;
      }
      if (through?.wall) { holeWalls.push(`${plural(count, `Ø${h.diameterMm} hole`)} on the ${h.face} ${through.wall.reason}`); depth = through.depthMm; }
    }
    features.push({
      kind: 'hole', face: faceOf(h.face), count, diameter_mm: h.diameterMm,
      ...(depth !== undefined ? { depth_mm: depth } : {}),
      ...(thread ? { thread } : {}),
    });
  }
  if (blindUnstated.length > 0) {
    assumptions.push(`holes with no depth on the drawing that no standard drill (to ${MAX_THROUGH_DRILL_DIAMETERS} x its diameter) goes through are blind holes of unstated depth, not in the estimate: ${blindUnstated.join('; ')}`);
  }
  if (holeWalls.length > 0) assumptions.push(...holeWalls);

  // Machined features: a pocket, a step and a slot as they are; a keyway as a slot; a bore as a round pocket.
  const leftOut: string[] = [];
  const walls = throughWalls(shape, reading.features);
  const intoCavity: string[] = [];
  for (const [index, f] of reading.features.entries()) {
    const size = (v: number | null): v is number => inRange(v, SIZE_MM.min, SIZE_MM.max);
    const wall = f.through ? walls.get(index) : undefined;
    if (wall && !(wall.depthMm > 0)) { intoCavity.push(`${f.stated || f.kind} ${wall.reason}`); continue; }
    if (wall) intoCavity.push(`${f.stated || f.kind} ${wall.reason}`);
    // Cut through the wall to the cavity: as deep as the wall, and no further.
    const depth = wall ? wall.depthMm : f.through ? undefined : inRange(f.depthMm, 0.05, SIZE_MM.max) ? f.depthMm : undefined;
    const count = Math.max(1, Math.round(f.count));
    if (f.kind === 'bore') {
      // A round recess: milled as a round pocket (its corner radius half its diameter), whatever its size: a main bore can be wider than
      // any hole the engine drills.
      const d = f.lengthMm ?? f.widthMm;
      if (!size(d) || ((!f.through || wall) && depth === undefined)) { leftOut.push(f.stated || 'a bore without its diameter or depth'); continue; }
      features.push({ kind: 'pocket', face: faceOf(f.face), count, length_mm: d, width_mm: d, corner_radius_mm: d / 2, ...(depth !== undefined ? { depth_mm: depth } : {}) });
      continue;
    }
    const kind = f.kind === 'keyway' ? 'slot' : f.kind;
    if (kind !== 'pocket' && kind !== 'slot' && kind !== 'step') { leftOut.push(f.stated || f.kind); continue; }
    if (!size(f.lengthMm) || !size(f.widthMm) || (kind === 'step' && depth === undefined) || ((!f.through || wall) && depth === undefined)) {
      leftOut.push(f.stated || `a ${f.kind} without its sizes`);
      continue;
    }
    features.push({
      kind, face: faceOf(f.face), count, length_mm: f.lengthMm, width_mm: f.widthMm,
      ...(depth !== undefined ? { depth_mm: depth } : {}),
      ...(f.cornerRadiusMm != null && f.cornerRadiusMm >= 0 ? { corner_radius_mm: f.cornerRadiusMm } : {}),
    });
  }
  const kept = features.slice(0, MAX_FEATURES);

  if (shape.kind === 'turned' && kept.length > 0) {
    assumptions.push(`the drawing's ${plural(kept.length, 'hole or feature specification')} across or off the axis of this turned part are not turned: they are not in this estimate`);
  }
  if (facesTaken > 0) assumptions.push(`${plural(facesTaken, 'hole or feature specification')} show no face on the drawing: machined from the top`);
  if (holesOut > 0) assumptions.push(`${plural(holesOut, 'hole')} with a diameter outside ${HOLE_DIAMETER_MM.min.toString()}-${HOLE_DIAMETER_MM.max.toString()} mm not drilled`);
  if (unreadThreads.length > 0) assumptions.push(`threads whose size could not be read, drilled and not tapped: ${unreadThreads.join(', ')}`);
  if (leftOut.length > 0) assumptions.push(`machined features the estimate cannot plan (no size, or a groove, flat or other): ${leftOut.join('; ')}`);
  for (const said of intoCavity) assumptions.push(said);
  if (features.length > MAX_FEATURES) assumptions.push(`only the first ${MAX_FEATURES.toString()} of ${features.length.toString()} hole and feature specifications are planned`);
  const open = reading.questions ?? [];
  if (open.length > 0) {
    assumptions.push(`${plural(open.length, 'question')} on the drawing still open, planned from what the drawing states: ${open.map((q) => q.question).join(' ')}`);
  }
  return { ok: true, form, features: shape.kind === 'turned' ? [] : kept, assumptions };
}
