// A part measured from its 2D drawing: the volume, surface area and size worked out by hand from the dimensions the drawing states (the
// overall form and the holes its reading gives), the way a cost engineer measures a drawing. No 3D model is made: the figures are
// formulas on the drawing's own numbers, and each is kept with its working so the person can check it. Pure: no I/O.
//
// What the reading does not give is not in the figures: a pocket, slot, notch, fillet or chamfer that is not part of the overall form
// is left out, and the reading names it in its `unsure` list. Where a hole sits does not change its volume, so it is not needed.
import type { DrawingHole, DrawingShape } from './drawing-reading';

/** The version of this measurement: a part measured by an earlier one is measured again (analysis-status.ts). */
export const DRAWING_MEASURE_VERSION = 'dm_v1';

export interface DrawingHoleMeasure {
  diameterMm: number;
  count: number;
  /** The depth each hole is drilled to: the stated one, or the stock it runs through. */
  depthMm: number;
  through: boolean;
  thread: string | null;
}

/** One line of the working: what it is, the formula with the drawing's numbers in it, and its value. */
export interface DrawingWorking {
  label: string;
  formula: string;
  value: number;
  unit: 'mm³' | 'mm²' | 'mm';
}

export interface DrawingMeasure {
  extractionVersion: typeof DRAWING_MEASURE_VERSION;
  shape: DrawingShape;
  volumeMm3: number;
  surfaceAreaMm2: number;
  /** The length of every edge where two faces meet at a corner (outer and inner): what deburring is priced on. */
  sharpEdgeLengthMm: number;
  /** The overall size: length along the part (a turned part's axis), then the two sides across it, largest first. */
  box: { lengthMm: number; widthMm: number; heightMm: number };
  holes: DrawingHoleMeasure[];
  working: DrawingWorking[];
  /** What was taken where the drawing does not say (a through hole's length). */
  assumptions: string[];
}

const QUARTER_PI = Math.PI / 4;
const round = (v: number, places = 1): number => Number(v.toFixed(places));
const n = (v: number): string => (Number.isInteger(v) ? String(v) : String(round(v, 3)));
const disc = (d: number): number => QUARTER_PI * d * d;

/** The length a through hole runs in the part, and what that is: a hole not dimensioned for depth is taken as through. */
function throughLength(shape: DrawingShape): { lengthMm: number; what: string } {
  if (shape.kind === 'sheet') return { lengthMm: shape.thicknessMm, what: `the ${n(shape.thicknessMm)} mm sheet` };
  if (shape.kind === 'block') {
    const thinnest = Math.min(shape.lengthMm, shape.widthMm, shape.heightMm);
    return { lengthMm: thinnest, what: `the block's ${n(thinnest)} mm thickness` };
  }
  // A turned part's holes are taken through its largest step (its flange), along the axis.
  const flange = shape.segments.reduce((best, s) => (s.diameterMm > best.diameterMm ? s : best));
  return { lengthMm: flange.lengthMm, what: `the ${n(flange.lengthMm)} mm length of the Ø${n(flange.diameterMm)} step` };
}

/** The form alone: its volume and surface area, with the working, and its overall size. */
function formOf(shape: DrawingShape): { volume: number; area: number; edges: number; edgeFormula: string; box: DrawingMeasure['box']; working: DrawingWorking[] } {
  if (shape.kind === 'block' || shape.kind === 'sheet') {
    const [a, b, c] = shape.kind === 'block' ? [shape.lengthMm, shape.widthMm, shape.heightMm] : [shape.lengthMm, shape.widthMm, shape.thicknessMm];
    const volume = a * b * c;
    const area = 2 * (a * b + a * c + b * c);
    const [l, w, h] = [a, b, c].sort((x, y) => y - x);
    return {
      volume, area, edges: 4 * (a + b + c), edgeFormula: `4 × (${n(a)} + ${n(b)} + ${n(c)})`, box: { lengthMm: l!, widthMm: w!, heightMm: h! },
      working: [
        { label: shape.kind === 'block' ? 'Block' : 'Sheet', formula: `${n(a)} × ${n(b)} × ${n(c)}`, value: round(volume), unit: 'mm³' },
        { label: 'Six faces', formula: `2 × (${n(a)}×${n(b)} + ${n(a)}×${n(c)} + ${n(b)}×${n(c)})`, value: round(area), unit: 'mm²' },
      ],
    };
  }
  const steps = shape.segments;
  const bore = shape.boreDiameterMm ?? 0;
  const length = steps.reduce((sum, s) => sum + s.lengthMm, 0);
  const largest = Math.max(...steps.map(s => s.diameterMm));
  const working: DrawingWorking[] = [];
  let volume = 0;
  let area = 0;
  for (const s of steps) {
    const v = disc(s.diameterMm) * s.lengthMm;
    volume += v;
    working.push({ label: `Ø${n(s.diameterMm)} step`, formula: `π/4 × ${n(s.diameterMm)}² × ${n(s.lengthMm)}`, value: round(v), unit: 'mm³' });
  }
  if (bore > 0) {
    const v = disc(bore) * length;
    volume -= v;
    working.push({ label: `Ø${n(bore)} bore`, formula: `− π/4 × ${n(bore)}² × ${n(length)}`, value: round(-v), unit: 'mm³' });
  }
  // Outside: each step's cylinder; the two end faces (each less the bore); a shoulder where one step meets the next; the bore's wall.
  const sides = steps.reduce((sum, s) => sum + Math.PI * s.diameterMm * s.lengthMm, 0);
  working.push({ label: 'Turned diameters', formula: steps.map(s => `π × ${n(s.diameterMm)} × ${n(s.lengthMm)}`).join(' + '), value: round(sides), unit: 'mm²' });
  area += sides;
  const first = steps[0]!.diameterMm;
  const last = steps[steps.length - 1]!.diameterMm;
  const ends = disc(first) + disc(last) - 2 * disc(bore);
  working.push({
    label: 'End faces', formula: `π/4 × (${n(first)}² + ${n(last)}²${bore > 0 ? ` − 2 × ${n(bore)}²` : ''})`, value: round(ends), unit: 'mm²',
  });
  area += ends;
  let shoulders = 0;
  const shoulderTerms: string[] = [];
  for (let i = 1; i < steps.length; i++) {
    const [d1, d2] = [steps[i - 1]!.diameterMm, steps[i]!.diameterMm];
    if (d1 === d2) continue;
    shoulders += Math.abs(disc(d1) - disc(d2));
    shoulderTerms.push(`|${n(d1)}² − ${n(d2)}²|`);
  }
  if (shoulders > 0) {
    working.push({ label: 'Shoulders', formula: `π/4 × (${shoulderTerms.join(' + ')})`, value: round(shoulders), unit: 'mm²' });
    area += shoulders;
  }
  if (bore > 0) {
    const wall = Math.PI * bore * length;
    working.push({ label: 'Bore wall', formula: `π × ${n(bore)} × ${n(length)}`, value: round(wall), unit: 'mm²' });
    area += wall;
  }
  // Edges: the rim of each end face, both circles of each shoulder, and both ends of the bore.
  const circles = [first, last, ...steps.slice(1).flatMap((s, i) => (s.diameterMm === steps[i]!.diameterMm ? [] : [steps[i]!.diameterMm, s.diameterMm])), ...(bore > 0 ? [bore, bore] : [])];
  const edges = Math.PI * circles.reduce((sum, d) => sum + d, 0);
  return { volume, area, edges, edgeFormula: `π × (${circles.map(n).join(' + ')})`, box: { lengthMm: length, widthMm: largest, heightMm: largest }, working };
}

/**
 * The part's volume, surface area and size, worked from the drawing's overall form and holes. Null when the form leaves nothing (a
 * bore as large as the part).
 */
export function measureDrawing(shape: DrawingShape, holes: readonly DrawingHole[]): DrawingMeasure | null {
  const form = formOf(shape);
  if (!(form.volume > 0)) return null;
  const working = [...form.working];
  const assumptions: string[] = [];
  let volume = form.volume;
  let area = form.area;
  let edges = form.edges;
  const edgeTerms = [form.edgeFormula];
  const through = throughLength(shape);
  const measured: DrawingHoleMeasure[] = [];
  for (const hole of holes) {
    const isThrough = hole.depthMm === null || hole.depthMm >= through.lengthMm;
    const depth = isThrough ? through.lengthMm : hole.depthMm!;
    if (hole.depthMm === null) assumptions.push(`The Ø${n(hole.diameterMm)} hole${hole.count > 1 ? 's' : ''} ${hole.count > 1 ? 'are' : 'is'} taken through ${through.what}.`);
    const removed = disc(hole.diameterMm) * depth * hole.count;
    // A through hole takes a disc out of both faces and adds its wall; a blind one takes a disc from the face and adds its wall and floor.
    const added = (Math.PI * hole.diameterMm * depth - (isThrough ? 2 : 0) * disc(hole.diameterMm)) * hole.count;
    const label = `${hole.count > 1 ? `${hole.count} × ` : ''}Ø${n(hole.diameterMm)} hole${hole.count > 1 ? 's' : ''}${hole.thread ? ` (${hole.thread})` : ''}`;
    working.push({ label, formula: `− ${hole.count > 1 ? `${hole.count} × ` : ''}π/4 × ${n(hole.diameterMm)}² × ${n(depth)}`, value: round(-removed), unit: 'mm³' });
    working.push({
      label: `${label} walls`, formula: `${hole.count > 1 ? `${hole.count} × ` : ''}(π × ${n(hole.diameterMm)} × ${n(depth)}${isThrough ? ` − 2 × π/4 × ${n(hole.diameterMm)}²` : ''})`,
      value: round(added), unit: 'mm²',
    });
    volume -= removed;
    area += added;
    // A through hole has a rim at each face; a blind one a rim and the corner of its floor.
    edges += 2 * Math.PI * hole.diameterMm * hole.count;
    edgeTerms.push(`${hole.count > 1 ? `${hole.count} × ` : ''}2 × π × ${n(hole.diameterMm)}`);
    measured.push({ diameterMm: hole.diameterMm, count: hole.count, depthMm: depth, through: isThrough, thread: hole.thread });
  }
  if (!(volume > 0)) return null;
  working.push({ label: 'Sharp edges', formula: edgeTerms.join(' + '), value: round(edges), unit: 'mm' });
  return {
    extractionVersion: DRAWING_MEASURE_VERSION, shape, volumeMm3: round(volume, 2), surfaceAreaMm2: round(area, 2), sharpEdgeLengthMm: round(edges, 2), box: form.box, holes: measured,
    working, assumptions,
  };
}

/** The CAD families a drawing's form is costed as when the chosen process does not say: a turned form turned, a sheet as sheet metal, a block milled. */
export function familyOfForm(shape: DrawingShape): 'turned' | 'sheet_metal' | 'milled' {
  return shape.kind === 'turned' ? 'turned' : shape.kind === 'sheet' ? 'sheet_metal' : 'milled';
}

/**
 * The analysis a part measured from its drawing is stored as: the summary keys the cost engines read from a CAD analysis (holes, the
 * stock the part is cut from, the sheet's flat pattern, the projected area a die closes on), each worked from the measurement. `family`
 * is the CAD family the part is costed as (the chosen process's, else familyOfForm).
 */
export function drawingAnalysis(m: DrawingMeasure, family: string): { featureGraph: Record<string, unknown>; holeCount: number } {
  const { shape, box } = m;
  const bore = shape.kind === 'turned' ? shape.boreDiameterMm : null;
  // A turned part's bore is a hole through it, as the CAD analysis counts it: it is bored with the others.
  const holes = [...m.holes, ...(bore ? [{ diameterMm: bore, count: 1, depthMm: box.lengthMm, through: true, thread: null }] : [])];
  const holeCount = holes.reduce((sum, h) => sum + h.count, 0);
  const holeGroups = holes.map(h => ({ id: `hole_d${h.diameterMm}_c${h.count}`, diameter_mm: h.diameterMm, count: h.count, depth_mm: h.depthMm }));
  // The outline a die closes on, seen along the part's shortest side (a turned part: along its axis).
  const [planLength, planWidth] = shape.kind === 'turned' ? [box.widthMm, box.widthMm] : [box.lengthMm, box.widthMm];
  const holeDiscs = m.holes.filter(h => h.through).reduce((sum, h) => sum + disc(h.diameterMm) * h.count, 0);
  const projected = shape.kind === 'turned' ? disc(box.widthMm) - disc(bore ?? 0) : box.lengthMm * box.widthMm - holeDiscs;
  const perimeter = shape.kind === 'turned' ? Math.PI * box.widthMm : 2 * (box.lengthMm + box.widthMm);
  const depth = shape.kind === 'turned' ? box.lengthMm : box.heightMm;
  const sheet = shape.kind === 'sheet'
    ? {
      sheetThicknessMm: shape.thicknessMm, flatPatternAreaMm2: round(shape.lengthMm * shape.widthMm - holeDiscs, 2),
      flatPatternBoundingLengthMm: box.lengthMm, flatPatternBoundingWidthMm: box.widthMm,
      cutLengthMm: round(2 * (shape.lengthMm + shape.widthMm) + m.holes.reduce((sum, h) => sum + Math.PI * h.diameterMm * h.count, 0), 2),
      pierceCount: holeCount, bendCount: 0,
    }
    : {};
  return {
    holeCount,
    featureGraph: {
      classification: { family, confidence: 1, source: 'drawing', classificationReasons: [`measured from the 2D drawing: a ${shape.kind} form`] },
      summary: {
        drawingMeasure: m,
        holeGroups, holeCount, holeDiameters: m.holes.map(h => h.diameterMm),
        machiningStock: {
          extractionVersion: 'stk_v1', axisSource: shape.kind === 'turned' ? 'turned' : 'box', lengthMm: box.lengthMm,
          round: { od_mm: shape.kind === 'turned' ? box.widthMm : round(Math.hypot(box.widthMm, box.heightMm), 3) },
          rect: { width_mm: box.widthMm, height_mm: box.heightMm }, hex: null, bore: bore ? { diameter_mm: bore } : null,
          endFaces: { min: [], max: [] }, stockSurface: { round: [], rect: [], hex: [] },
        },
        forgingProjectedAreaMm2: round(projected, 2), forgingPartingPerimeterMm: round(perimeter, 2), forgingDieDepthMm: depth,
        forgingPlanLengthMm: planLength, forgingPlanWidthMm: planWidth,
        castingProjectedAreaMm2: round(projected, 2), castingPartingFootprintMm: [planLength, planWidth],
        ...sheet,
      },
      // The edges deburring is priced on, and a turned part's through bore, where the engines read them from a CAD analysis.
      machining_features: {
        edges: { sharp_edge_length_mm: m.sharpEdgeLengthMm, total_edge_length_mm: m.sharpEdgeLengthMm },
        ...(bore ? { stock: { bore: { diameter_mm: bore }, axis_source: 'turned' } } : {}),
      },
    },
  };
}
