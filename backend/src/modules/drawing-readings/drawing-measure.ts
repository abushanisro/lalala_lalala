import { MACHINING_STOCK_EXTRACTION_VERSION } from '../bom-items/costing/stock/stock-envelope';
import { throughWalls, type ThroughWall } from './drawing-cavities';
import { sheetSummaryKeys, type KeptSheetReading } from './drawing-sheet-metal';

import type {
  DrawingFeature,
  DrawingHole,
  DrawingShape,
  DrawingSource,
} from './drawing-reading';

export const DRAWING_MEASURE_VERSION = 'dm_v6';

export interface DrawingHoleMeasure {
  diameterMm: number;
  count: number;
  depthMm: number;
  through: boolean;
  thread: string | null;
}

export interface DrawingWorking {
  label: string;
  formula: string;
  value: number;
  unit: 'mm³' | 'mm²' | 'mm';
  source?: string;
}

export function sourceText(from: DrawingSource): { source?: string } {
  const said = [
    from.sheet != null ? `Sheet ${from.sheet}` : null,
    from.view ?? null,
  ].filter((part): part is string => part != null);
  return said.length > 0 ? { source: said.join(', ') } : {};
}

export interface DrawingMeasure {
  extractionVersion: typeof DRAWING_MEASURE_VERSION;
  shape: DrawingShape;
  volumeMm3: number;
  surfaceAreaMm2: number;
  sharpEdgeLengthMm: number;
  box: { lengthMm: number; widthMm: number; heightMm: number };
  holes: DrawingHoleMeasure[];
  features: DrawingFeature[];
  working: DrawingWorking[];
  assumptions: string[];
  unmeasured: DrawingUnmeasured[];
  volumeBasis: DrawingVolumeBasis;
  status: 'complete' | 'incomplete' | 'weight';
  volumeRangeMm3: DrawingVolumeRange;
  checks: string[];
}

export interface DrawingVolumeRange {
  minMm3: number | null;
  maxMm3: number;
}

export interface KnownWeight {
  weightG: number;
  source: 'person' | 'drawing';
  densityKgM3: number | null;
  materialGrade: string | null;
}

export const FINISHED_WEIGHT_KEY = 'finishedWeightKg';

export function knownWeightOf(
  overrides: unknown,
  statedG: number | null | undefined,
): Pick<KnownWeight, 'weightG' | 'source'> | null {
  const entered = Number(
    (overrides as Record<string, unknown> | null | undefined)?.[FINISHED_WEIGHT_KEY],
  );
  if (Number.isFinite(entered) && entered > 0)
    return { weightG: entered * 1000, source: 'person' };
  return typeof statedG === 'number' && Number.isFinite(statedG) && statedG > 0
    ? { weightG: statedG, source: 'drawing' }
    : null;
}

export function knownWeightChanged(
  measure: { volumeBasis?: DrawingVolumeBasis | null } | null | undefined,
  overrides: unknown,
  materialGrade: string | null | undefined,
): boolean {
  const basis = measure?.volumeBasis?.known ?? null;
  const entered = knownWeightOf(overrides, null);
  const grade = (materialGrade ?? '').trim() || null;
  if (entered)
    return !(
      basis?.source === 'person' &&
      Math.abs(basis.weightG - entered.weightG) < 1e-6 &&
      basis.materialGrade === grade
    );
  if (basis?.source === 'person') return true;
  return basis != null && basis.materialGrade !== grade;
}

export interface DrawingVolumeBasis {
  from: 'weight' | 'features';
  known: Pick<KnownWeight, 'weightG' | 'source' | 'materialGrade'> | null;
  formAndFeaturesMm3: number;
}

export interface DrawingUnmeasured {
  feature: string;
  upToMm3: number | null;
}

const QUARTER_PI = Math.PI / 4;
const round = (v: number, places = 1): number => Number(v.toFixed(places));
const n = (v: number): string => (Number.isInteger(v) ? String(v) : String(round(v, 3)));
const disc = (d: number): number => QUARTER_PI * d * d;

function throughLength(shape: DrawingShape): { lengthMm: number; what: string } {
  if (shape.kind === 'sheet')
    return { lengthMm: shape.thicknessMm, what: `the ${n(shape.thicknessMm)} mm sheet` };
  if (shape.kind === 'block') {
    const thinnest = Math.min(shape.lengthMm, shape.widthMm, shape.heightMm);
    return { lengthMm: thinnest, what: `the block's ${n(thinnest)} mm thickness` };
  }
  const flange = shape.segments.reduce((best, s) =>
    s.diameterMm > best.diameterMm ? s : best,
  );
  return {
    lengthMm: flange.lengthMm,
    what: `the ${n(flange.lengthMm)} mm length of the Ø${n(flange.diameterMm)} step`,
  };
}

function formOf(shape: DrawingShape): {
  volume: number;
  area: number;
  edges: number;
  edgeFormula: string;
  box: DrawingMeasure['box'];
  working: DrawingWorking[];
} {
  if (shape.kind === 'block' || shape.kind === 'sheet') {
    const [a, b, c] =
      shape.kind === 'block'
        ? [shape.lengthMm, shape.widthMm, shape.heightMm]
        : [shape.lengthMm, shape.widthMm, shape.thicknessMm];
    const volume = a * b * c;
    const area = 2 * (a * b + a * c + b * c);
    const [l, w, h] = [a, b, c].sort((x, y) => y - x);
    return {
      volume,
      area,
      edges: 4 * (a + b + c),
      edgeFormula: `4 × (${n(a)} + ${n(b)} + ${n(c)})`,
      box: { lengthMm: l!, widthMm: w!, heightMm: h! },
      working: [
        {
          label: shape.kind === 'block' ? 'Block' : 'Sheet',
          formula: `${n(a)} × ${n(b)} × ${n(c)}`,
          value: round(volume),
          unit: 'mm³',
        },
        {
          label: 'Six faces',
          formula: `2 × (${n(a)}×${n(b)} + ${n(a)}×${n(c)} + ${n(b)}×${n(c)})`,
          value: round(area),
          unit: 'mm²',
        },
      ],
    };
  }
  const steps = shape.segments;
  const bore = shape.boreDiameterMm ?? 0;
  const length = steps.reduce((sum, s) => sum + s.lengthMm, 0);
  const boreLength =
    shape.boreDepthMm != null && shape.boreDepthMm < length ? shape.boreDepthMm : length;
  const largest = Math.max(...steps.map((s) => s.diameterMm));
  const working: DrawingWorking[] = [];
  let volume = 0;
  let area = 0;
  for (const s of steps) {
    const v = disc(s.diameterMm) * s.lengthMm;
    volume += v;
    working.push({
      label: `Ø${n(s.diameterMm)} step`,
      formula: `π/4 × ${n(s.diameterMm)}² × ${n(s.lengthMm)}`,
      value: round(v),
      unit: 'mm³',
    });
  }
  if (bore > 0) {
    const v = disc(bore) * boreLength;
    volume -= v;
    working.push({
      label: `Ø${n(bore)} bore${boreLength < length ? `, ${n(boreLength)} deep` : ''}`,
      formula: `− π/4 × ${n(bore)}² × ${n(boreLength)}`,
      value: round(-v),
      unit: 'mm³',
    });
  }
  const sides = steps.reduce((sum, s) => sum + Math.PI * s.diameterMm * s.lengthMm, 0);
  working.push({
    label: 'Turned diameters',
    formula: steps.map((s) => `π × ${n(s.diameterMm)} × ${n(s.lengthMm)}`).join(' + '),
    value: round(sides),
    unit: 'mm²',
  });
  area += sides;
  const first = steps[0]!.diameterMm;
  const last = steps[steps.length - 1]!.diameterMm;
  const boreDiscs = bore > 0 ? (boreLength < length ? 0 : 2) : 0;
  const ends = disc(first) + disc(last) - boreDiscs * disc(bore);
  working.push({
    label: 'End faces',
    formula: `π/4 × (${n(first)}² + ${n(last)}²${boreDiscs ? ` − 2 × ${n(bore)}²` : ''})`,
    value: round(ends),
    unit: 'mm²',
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
    working.push({
      label: 'Shoulders',
      formula: `π/4 × (${shoulderTerms.join(' + ')})`,
      value: round(shoulders),
      unit: 'mm²',
    });
    area += shoulders;
  }
  if (bore > 0) {
    const wall = Math.PI * bore * boreLength;
    working.push({
      label: 'Bore wall',
      formula: `π × ${n(bore)} × ${n(boreLength)}`,
      value: round(wall),
      unit: 'mm²',
    });
    area += wall;
  }
  const circles = [
    first,
    last,
    ...steps
      .slice(1)
      .flatMap((s, i) =>
        s.diameterMm === steps[i]!.diameterMm ? [] : [steps[i]!.diameterMm, s.diameterMm],
      ),
    ...(bore > 0 ? [bore, bore] : []),
  ];
  if (bore > 0 && boreLength < length)
    working.push({
      label: 'Bore floor',
      formula: `π/4 × ${n(bore)}²`,
      value: round(disc(bore)),
      unit: 'mm²',
    });
  if (bore > 0 && boreLength < length) area += disc(bore);
  const edges = Math.PI * circles.reduce((sum, d) => sum + d, 0);
  return {
    volume,
    area,
    edges,
    edgeFormula: `π × (${circles.map(n).join(' + ')})`,
    box: { lengthMm: length, widthMm: largest, heightMm: largest },
    working,
  };
}

export function measureDrawing(
  shape: DrawingShape,
  holes: readonly DrawingHole[],
  features: readonly DrawingFeature[] = [],
  known: KnownWeight | null = null,
): DrawingMeasure | null {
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
  const checks: string[] = [];
  const footprints: Footprint[] = [];
  for (const hole of holes) {
    const isThrough = hole.depthMm === null || hole.depthMm >= through.lengthMm;
    const depth = isThrough ? through.lengthMm : hole.depthMm!;
    if (hole.depthMm === null)
      assumptions.push(
        `The Ø${n(hole.diameterMm)} hole${hole.count > 1 ? 's' : ''} ${hole.count > 1 ? 'are' : 'is'} taken through ${through.what}.`,
      );
    const removed = disc(hole.diameterMm) * depth * hole.count;
    const added =
      (Math.PI * hole.diameterMm * depth - (isThrough ? 2 : 0) * disc(hole.diameterMm)) *
      hole.count;
    const label = `${hole.count > 1 ? `${hole.count} × ` : ''}Ø${n(hole.diameterMm)} hole${hole.count > 1 ? 's' : ''}${hole.thread ? ` (${hole.thread})` : ''}`;
    working.push({
      label,
      formula: `− ${hole.count > 1 ? `${hole.count} × ` : ''}π/4 × ${n(hole.diameterMm)}² × ${n(depth)}`,
      value: round(-removed),
      unit: 'mm³',
      ...sourceText(hole),
    });
    const times = hole.count > 1 ? `${hole.count} × ` : '';
    working.push({
      label: `${label} walls`,
      formula: `${times}π × ${n(hole.diameterMm)} × ${n(depth)}`,
      value: round(Math.PI * hole.diameterMm * depth * hole.count),
      unit: 'mm²',
    });
    if (isThrough)
      working.push({
        label: `${label} openings`,
        formula: `− ${times}2 × π/4 × ${n(hole.diameterMm)}²`,
        value: round(-2 * disc(hole.diameterMm) * hole.count),
        unit: 'mm²',
      });
    volume -= removed;
    area += added;
    edges += 2 * Math.PI * hole.diameterMm * hole.count;
    edgeTerms.push(
      `${hole.count > 1 ? `${hole.count} × ` : ''}2 × π × ${n(hole.diameterMm)}`,
    );
    measured.push({
      diameterMm: hole.diameterMm,
      count: hole.count,
      depthMm: depth,
      through: isThrough,
      thread: hole.thread,
    });
    if (hole.face)
      footprints.push({
        name: label,
        face: hole.face,
        a: hole.diameterMm,
        b: hole.diameterMm,
        depth,
        each: disc(hole.diameterMm) * depth,
        count: hole.count,
        holds: false,
      });
  }
  const cut: DrawingFeature[] = [];
  const unmeasured: DrawingUnmeasured[] = [];
  const before = {
    volume,
    area,
    edges,
    working: working.length,
    edgeTerms: edgeTerms.length,
    assumptions: assumptions.length,
  };
  const walls = throughWalls(shape, features);
  for (const [index, feature] of features.entries()) {
    const misfit = doesNotFit(feature, shape);
    if (misfit) {
      checks.push(misfit);
      assumptions.push(misfit);
      unmeasured.push({ feature: featureName(feature), upToMm3: null });
      continue;
    }
    const taken = featureVolume(feature, shape, walls.get(index));
    if (typeof taken === 'string') {
      assumptions.push(taken);
      unmeasured.push({
        feature: featureName(feature),
        upToMm3: mostItTakes(feature, shape, walls.get(index)),
      });
      continue;
    }
    const label = `${feature.count > 1 ? `${feature.count} × ` : ''}${feature.kind}${feature.count > 1 ? 's' : ''}${feature.stated ? ` (${feature.stated})` : ''}`;
    working.push({
      label,
      formula: `− ${feature.count > 1 ? `${feature.count} × ` : ''}${taken.formula}`,
      value: round(-taken.volume * feature.count),
      unit: 'mm³',
      ...sourceText(feature),
    });
    const times = feature.count > 1 ? `${feature.count} × ` : '';
    if (taken.walls !== 0)
      working.push({
        label: `${label} walls`,
        formula: `${times}${taken.wallsFormula}`,
        value: round(taken.walls * feature.count),
        unit: 'mm²',
      });
    if (taken.openings !== 0)
      working.push({
        label: `${label} openings`,
        formula: `− ${times}${taken.openingsFormula}`,
        value: round(-taken.openings * feature.count),
        unit: 'mm²',
      });
    volume -= taken.volume * feature.count;
    area += taken.area * feature.count;
    edges += taken.edges * feature.count;
    edgeTerms.push(
      `${feature.count > 1 ? `${feature.count} × ` : ''}${n(round(taken.edges))}`,
    );
    if (taken.assumption) assumptions.push(taken.assumption);
    cut.push({ ...feature, depthMm: taken.depth });
    if (feature.face && feature.lengthMm != null && feature.widthMm != null) {
      footprints.push({
        name: label,
        face: feature.face,
        a: Math.max(feature.lengthMm, feature.widthMm),
        b: Math.min(feature.lengthMm, feature.widthMm),
        depth: taken.depth,
        each: taken.volume,
        count: feature.count,
        holds: feature.kind === 'pocket' || feature.kind === 'bore',
      });
    }
  }
  if (cut.length > 0 && !(volume > 0.1 * before.volume)) {
    volume = before.volume;
    area = before.area;
    edges = before.edges;
    working.splice(before.working);
    edgeTerms.splice(before.edgeTerms);
    assumptions.splice(before.assumptions);
    assumptions.push(
      `The ${cut.length} machined features read off the drawing would take out ${before.volume > 0 ? 'nearly all' : 'more than all'} of the part: they overlap or are misread, so the part is measured without them. Check them on the drawing.`,
    );
    checks.push(
      `The machined features read off the drawing take out ${before.volume > 0 ? 'nearly all' : 'more than all'} of the part: none of them is in the volume.`,
    );
    unmeasured.splice(
      0,
      unmeasured.length,
      ...features.map((f) => ({ feature: featureName(f), upToMm3: null })),
    );
    cut.length = 0;
    footprints.length = 0;
  }
  const shared = mayShare(footprints);
  if (shared.volume > 0) {
    const note = `${shared.pairs.length === 1 ? 'One feature' : `${shared.pairs.length} features`} may lie inside a larger one on the same face (${shared.pairs.slice(0, 3).join('; ')}${shared.pairs.length > 3 ? '; …' : ''}): each is taken out in full, so the part could be up to ${n(round(shared.volume))} mm³ more.`;
    checks.push(note);
    assumptions.push(note);
  }
  if (!(area > 0.25 * form.area))
    checks.push(
      `The surface area worked out (${n(round(area))} mm²) is under a quarter of the overall form's (${n(round(form.area))} mm²): the through features take more face away than a part of this form has. Check their sizes on the drawing.`,
    );
  const calculated = volume;
  const leftOut = unmeasured.length;
  const leastTaken = unmeasured.every((u) => u.upToMm3 != null)
    ? unmeasured.reduce((sum, u) => sum + (u.upToMm3 ?? 0), 0)
    : null;
  const formAndFeatures = volume;
  let from: DrawingVolumeBasis['from'] = 'features';
  if (known) {
    const kg = known.weightG / 1000;
    const whose =
      known.source === 'person'
        ? 'finished weight entered for the part'
        : 'weight the drawing states';
    if (known.densityKgM3 == null || !(known.densityKgM3 > 0)) {
      assumptions.push(
        `The ${whose} (${n(kg)} kg) is not used yet: the part has no material with a density. Set its material and the weight sets the volume.`,
      );
    } else {
      const byWeight = (kg / known.densityKgM3) * 1e9;
      if (byWeight > form.volume) {
        assumptions.push(
          `The ${whose} (${n(kg)} kg) is not used: at ${n(known.densityKgM3)} kg/m³ it is more than the part's overall form can weigh (${n(round((form.volume * known.densityKgM3) / 1e9, 3))} kg).`,
        );
      } else {
        volume = byWeight;
        from = 'weight';
        working.push({
          label: `Volume from the ${whose}`,
          formula: `${n(kg)} kg ÷ ${n(known.densityKgM3)} kg/m³ × 10⁹`,
          value: round(byWeight),
          unit: 'mm³',
        });
        if (unmeasured.length > 0) {
          assumptions.push(
            `${unmeasured.length === 1 ? 'One feature is' : `${unmeasured.length} features are`} not measured one by one: what ${unmeasured.length === 1 ? 'it takes' : 'they take'} out is in the weight.`,
          );
          unmeasured.length = 0;
        }
      }
    }
  }
  if (!(volume > 0)) return null;
  const range: DrawingVolumeRange =
    from === 'weight'
      ? { minMm3: round(volume, 2), maxMm3: round(volume, 2) }
      : {
          minMm3:
            leastTaken == null ? null : round(Math.max(0, calculated - leastTaken), 2),
          maxMm3: round(Math.min(form.volume, calculated + shared.volume), 2),
        };
  working.push({
    label: 'Sharp edges',
    formula: edgeTerms.join(' + '),
    value: round(edges),
    unit: 'mm',
  });
  return {
    extractionVersion: DRAWING_MEASURE_VERSION,
    shape,
    volumeMm3: round(volume, 2),
    surfaceAreaMm2: round(area, 2),
    sharpEdgeLengthMm: round(edges, 2),
    box: form.box,
    holes: measured,
    features: cut,
    working,
    assumptions,
    unmeasured,
    status: from === 'weight' ? 'weight' : leftOut > 0 ? 'incomplete' : 'complete',
    volumeRangeMm3: range,
    checks,
    volumeBasis: {
      from,
      known: known
        ? {
            weightG: known.weightG,
            source: known.source,
            materialGrade: known.materialGrade,
          }
        : null,
      formAndFeaturesMm3: round(formAndFeatures, 2),
    },
  };
}

interface Footprint {
  name: string;
  face: NonNullable<DrawingFeature['face']>;
  a: number;
  b: number;
  depth: number;
  each: number;
  count: number;
  holds: boolean;
}

function mayShare(footprints: readonly Footprint[]): { volume: number; pairs: string[] } {
  let volume = 0;
  const pairs: string[] = [];
  for (const [i, inner] of footprints.entries()) {
    const holder = footprints.find(
      (outer, j) =>
        j !== i &&
        outer.holds &&
        outer.face === inner.face &&
        (outer.a > inner.a || outer.b > inner.b) &&
        outer.a >= inner.a &&
        outer.b >= inner.b,
    );
    if (!holder) continue;
    volume += inner.each * inner.count * Math.min(1, holder.depth / inner.depth);
    pairs.push(`${inner.name} inside ${holder.name}`);
  }
  return { volume, pairs };
}

function faceSize(
  shape: DrawingShape,
  face: DrawingFeature['face'],
): [number, number] | null {
  if (shape.kind !== 'block' || face == null || face === 'axis') return null;
  const [x, y] =
    face === 'top' || face === 'bottom'
      ? [shape.lengthMm, shape.widthMm]
      : face === 'front' || face === 'back'
        ? [shape.lengthMm, shape.heightMm]
        : [shape.widthMm, shape.heightMm];
  return [Math.max(x, y), Math.min(x, y)];
}

function doesNotFit(f: DrawingFeature, shape: DrawingShape): string | null {
  const on = faceSize(shape, f.face);
  if (!on || f.kind === 'other' || f.kind === 'groove') return null;
  const FIT = 1.001;
  if (f.lengthMm != null && f.widthMm != null) {
    const [a, b] = [Math.max(f.lengthMm, f.widthMm), Math.min(f.lengthMm, f.widthMm)];
    if (a > on[0] * FIT || b > on[1] * FIT)
      return `${featureName(f)}: not measured, its ${n(a)} × ${n(b)} mm outline is larger than the ${n(on[0])} × ${n(on[1])} mm ${f.face} face it is read on. Check its sizes on the drawing.`;
  }
  const thick = thicknessAcross(shape, f.face);
  if (!f.through && f.depthMm != null && thick != null && f.depthMm > thick * FIT)
    return `${featureName(f)}: not measured, its ${n(f.depthMm)} mm depth is more than the part's ${n(thick)} mm across the ${f.face} face. Check its depth on the drawing.`;
  return null;
}

function thicknessAcross(
  shape: DrawingShape,
  face: DrawingFeature['face'],
): number | null {
  if (shape.kind === 'sheet') return shape.thicknessMm;
  if (shape.kind === 'turned') return null;
  if (face === 'top' || face === 'bottom') return shape.heightMm;
  if (face === 'front' || face === 'back') return shape.widthMm;
  if (face === 'left' || face === 'right') return shape.lengthMm;
  return null;
}

const featureName = (f: DrawingFeature): string =>
  `${f.count > 1 ? `${f.count} ` : 'A '}${f.kind}${f.count > 1 ? 's' : ''}${f.stated ? ` (${f.stated})` : ''}`;

function mostItTakes(
  f: DrawingFeature,
  shape: DrawingShape,
  wall?: ThroughWall,
): number | null {
  if (
    f.kind === 'other' ||
    f.kind === 'groove' ||
    f.lengthMm == null ||
    f.widthMm == null ||
    f.depthMm != null
  )
    return null;
  const through = featureVolume({ ...f, through: true }, shape, wall);
  return typeof through === 'string' ? null : round(through.volume * f.count);
}

function featureVolume(
  f: DrawingFeature,
  shape: DrawingShape,
  wall?: ThroughWall,
):
  | {
      volume: number;
      formula: string;
      area: number;
      walls: number;
      wallsFormula: string;
      openings: number;
      openingsFormula: string;
      edges: number;
      depth: number;
      assumption: string | null;
    }
  | string {
  const what = featureName(f);
  if (f.kind === 'other')
    return `${what}: not measured, it is not a pocket, bore, slot, step, keyway, flat or groove.`;
  let depth = f.depthMm;
  let assumption: string | null = null;
  if (f.through && wall) {
    if (!(wall.depthMm > 0)) return `${what} ${wall.reason}`;
    depth = wall.depthMm;
    assumption = `${what} ${wall.reason}`;
  } else if (f.through) {
    const thick = thicknessAcross(shape, f.face);
    const thinnest =
      shape.kind === 'block'
        ? Math.min(shape.lengthMm, shape.widthMm, shape.heightMm)
        : null;
    depth = thick ?? thinnest;
    if (thick == null && thinnest != null)
      assumption = `${what} is taken through the block's ${n(thinnest)} mm thickness: the drawing does not show its face.`;
  }
  if (f.kind === 'groove') {
    if (shape.kind !== 'turned' || f.widthMm == null || depth == null)
      return `${what}: not measured, its width or depth is not dimensioned.`;
    const d = Math.max(...shape.segments.map((s) => s.diameterMm));
    const volume = Math.PI * (d - depth) * depth * f.widthMm;
    return {
      volume,
      formula: `π × (${n(d)} − ${n(depth)}) × ${n(depth)} × ${n(f.widthMm)}`,
      area: 2 * Math.PI * (d - depth) * depth,
      walls: 2 * Math.PI * (d - depth) * depth,
      wallsFormula: `2 × π × (${n(d)} − ${n(depth)}) × ${n(depth)}`,
      openings: 0,
      openingsFormula: '',
      edges: 2 * Math.PI * d + 2 * Math.PI * (d - 2 * depth),
      depth,
      assumption: `${what} is taken round the largest diameter, Ø${n(d)}.`,
    };
  }
  if (
    shape.kind === 'turned' &&
    f.kind === 'bore' &&
    (f.face === 'axis' || f.face == null) &&
    f.lengthMm != null &&
    f.widthMm != null &&
    depth != null
  ) {
    const d = Math.min(f.lengthMm, f.widthMm);
    const own = shape.boreDiameterMm ?? 0;
    if (d <= own) {
      return {
        volume: 0,
        formula: '0',
        area: 0,
        walls: 0,
        wallsFormula: '',
        openings: 0,
        openingsFormula: '',
        edges: 0,
        depth,
        assumption: `${what} is no wider than the part's own Ø${n(own)} bore: it is that bore, and takes nothing more.`,
      };
    }
    return {
      volume: (disc(d) - disc(own)) * depth,
      formula:
        own > 0
          ? `π/4 × (${n(d)}² − ${n(own)}²) × ${n(depth)}`
          : `π/4 × ${n(d)}² × ${n(depth)}`,
      area: Math.PI * d * depth,
      walls: Math.PI * d * depth,
      wallsFormula: `π × ${n(d)} × ${n(depth)}`,
      openings: 0,
      openingsFormula: '',
      edges: 2 * Math.PI * d,
      depth,
      assumption:
        own > 0
          ? `${what} is taken round the part's own Ø${n(own)} bore, on the axis: only the ring between them is cut.`
          : assumption,
    };
  }
  if (f.lengthMm == null || f.widthMm == null || depth == null)
    return `${what}: not measured, its ${[f.lengthMm == null ? 'length' : '', f.widthMm == null ? 'width' : '', depth == null ? 'depth' : ''].filter(Boolean).join(' and ')} ${depth == null && (f.lengthMm == null || f.widthMm == null) ? 'are' : 'is'} not dimensioned.`;
  const [a, b] = [Math.max(f.lengthMm, f.widthMm), Math.min(f.lengthMm, f.widthMm)];
  const r =
    f.kind === 'slot' || f.kind === 'bore'
      ? b / 2
      : Math.min(f.cornerRadiusMm ?? 0, b / 2);
  const corners = (4 - Math.PI) * r * r;
  const plan = a * b - corners;
  const perimeter = 2 * (a + b) - 8 * r + 2 * Math.PI * r;
  const volume = plan * depth;
  const formula =
    r > 0
      ? `(${n(a)} × ${n(b)} − (4 − π) × ${n(r)}²) × ${n(depth)}`
      : `${n(a)} × ${n(b)} × ${n(depth)}`;
  if (f.kind === 'step' || f.kind === 'flat') {
    return {
      volume,
      formula,
      area: 0,
      walls: 0,
      wallsFormula: '',
      openings: 0,
      openingsFormula: '',
      edges: 2 * a,
      depth,
      assumption,
    };
  }
  const [wallArea, opened] = [perimeter * depth, f.through ? 2 * plan : 0];
  return {
    volume,
    formula,
    area: wallArea - opened,
    walls: wallArea,
    wallsFormula: `${n(round(perimeter, 2))} × ${n(depth)}`,
    openings: opened,
    openingsFormula: f.through ? `2 × ${n(round(plan, 2))}` : '',
    edges: 2 * perimeter,
    depth,
    assumption,
  };
}

export function familyOfForm(shape: DrawingShape): 'turned' | 'sheet_metal' | 'milled' {
  return shape.kind === 'turned'
    ? 'turned'
    : shape.kind === 'sheet'
      ? 'sheet_metal'
      : 'milled';
}

export function drawingAnalysis(
  m: DrawingMeasure,
  family: string,
  sheetReading: KeptSheetReading | null = null,
): { featureGraph: Record<string, unknown>; holeCount: number } {
  const { shape, box } = m;
  const bore = shape.kind === 'turned' ? shape.boreDiameterMm : null;
  const boreDepth =
    shape.kind === 'turned' &&
    shape.boreDepthMm != null &&
    shape.boreDepthMm < box.lengthMm
      ? shape.boreDepthMm
      : box.lengthMm;
  const holes = [
    ...m.holes,
    ...(bore
      ? [
          {
            diameterMm: bore,
            count: 1,
            depthMm: boreDepth,
            through: boreDepth >= box.lengthMm,
            thread: null,
          },
        ]
      : []),
  ];
  const holeCount = holes.reduce((sum, h) => sum + h.count, 0);
  const holeGroups = holes.map((h) => ({
    id: `hole_d${h.diameterMm}_c${h.count}`,
    diameter_mm: h.diameterMm,
    count: h.count,
    depth_mm: h.depthMm,
  }));
  const [planLength, planWidth] =
    shape.kind === 'turned' ? [box.widthMm, box.widthMm] : [box.lengthMm, box.widthMm];
  const holeDiscs = m.holes
    .filter((h) => h.through)
    .reduce((sum, h) => sum + disc(h.diameterMm) * h.count, 0);
  const projected =
    shape.kind === 'turned'
      ? disc(box.widthMm) - disc(bore ?? 0)
      : box.lengthMm * box.widthMm - holeDiscs;
  const perimeter =
    shape.kind === 'turned' ? Math.PI * box.widthMm : 2 * (box.lengthMm + box.widthMm);
  const depth = shape.kind === 'turned' ? box.lengthMm : box.heightMm;
  const sheet =
    shape.kind === 'sheet'
      ? {
          sheetThicknessMm: shape.thicknessMm,
          flatPatternAreaMm2: round(shape.lengthMm * shape.widthMm - holeDiscs, 2),
          flatPatternBoundingLengthMm: box.lengthMm,
          flatPatternBoundingWidthMm: box.widthMm,
          cutLengthMm: round(
            2 * (shape.lengthMm + shape.widthMm) +
              m.holes.reduce((sum, h) => sum + Math.PI * h.diameterMm * h.count, 0),
            2,
          ),
          pierceCount: holeCount,
          bendCount: 0,
        }
      : {};
  const read = sheetReading && family === 'sheet_metal' ? sheetSummaryKeys(sheetReading) : {};
  return {
    holeCount,
    featureGraph: {
      classification: {
        family,
        confidence: 1,
        source: 'drawing',
        classificationReasons: [`measured from the 2D drawing: a ${shape.kind} form`],
      },
      summary: {
        drawingMeasure: m,
        holeGroups,
        holeCount,
        holeDiameters: m.holes.map((h) => h.diameterMm),
        machiningStock: {
          extractionVersion: MACHINING_STOCK_EXTRACTION_VERSION,
          axisSource: shape.kind === 'turned' ? 'turned' : 'box',
          lengthMm: box.lengthMm,
          round: {
            od_mm:
              shape.kind === 'turned'
                ? box.widthMm
                : round(Math.hypot(box.widthMm, box.heightMm), 3),
          },
          rect: { width_mm: box.widthMm, height_mm: box.heightMm },
          hex: null,
          bore: bore ? { diameter_mm: bore } : null,
          endFaces: { min: [], max: [] },
          stockSurface: { round: [], rect: [], hex: [] },
        },
        forgingProjectedAreaMm2: round(projected, 2),
        forgingPartingPerimeterMm: round(perimeter, 2),
        forgingDieDepthMm: depth,
        forgingPlanLengthMm: planLength,
        forgingPlanWidthMm: planWidth,
        castingProjectedAreaMm2: round(projected, 2),
        castingPartingFootprintMm: [planLength, planWidth],
        ...sheet,
        ...read,
      },
      machining_features: {
        edges: {
          sharp_edge_length_mm: m.sharpEdgeLengthMm,
          total_edge_length_mm: m.sharpEdgeLengthMm,
        },
        ...(bore
          ? { stock: { bore: { diameter_mm: bore }, axis_source: 'turned' } }
          : {}),
      },
    },
  };
}

export function sheetMeasureOf(
  m: DrawingMeasure,
  sheet: KeptSheetReading | null,
): DrawingMeasure {
  const flat = sheet?.flat;
  const t = sheet?.thicknessMm;
  if (!flat || !t || m.shape.kind !== 'sheet') return m;
  const volume = round(flat.netAreaMm2 * t);
  return {
    ...m,
    volumeMm3: volume,
    working: [
      ...m.working,
      {
        label: 'Flat blank from the drawing',
        formula: `${n(flat.netAreaMm2)} × ${n(t)}`,
        value: volume,
        unit: 'mm³',
      },
    ],
    assumptions: [...m.assumptions, flat.note],
  };
}

export function sheetShapeOf(
  shape: DrawingShape | null,
  sheet: KeptSheetReading | null,
): DrawingShape | null {
  const flat = sheet?.flat;
  const t = sheet?.thicknessMm ?? (shape?.kind === 'sheet' ? shape.thicknessMm : null);
  if (!flat || !t) return shape;
  return {
    kind: 'sheet',
    lengthMm: Math.max(flat.lengthMm, flat.widthMm),
    widthMm: Math.min(flat.lengthMm, flat.widthMm),
    thicknessMm: t,
  };
}
