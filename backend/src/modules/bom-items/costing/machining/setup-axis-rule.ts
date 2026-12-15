// Minimum milling machine class a part needs, from its features' real tool
// axes and the reference setup rule. Never from a feature-count threshold.
//
// Source: memory/Machining/variables.csv (staged by migration 639 as
// machining_reference_data category 'variable', source_version '2026-03'):
//   perpendicularCountFor3AM              4  "Maximum no of perpendicular setups for 3AM"
//   maxOblique4AMSetups                   0  (oblique setups a 4 axis mill may take)
//   allowedAngleDeviationSetupAxisToolAxis 0  "Allowed angle deviation between setup
//                                             axis and tool axis when selecting setup axis"
//
// Replaces requiredMilledMachineClass(difficultyLevel, pocketCount), which read
// a "difficulty" made of hole + 2 x bend + pocket counts against 5/15/30 and a
// classification confidence, plus pockets > 12 / > 25: invented thresholds
// that decided whether a quote was allowed on a 3, 4 or 5 axis mill.
//
// Tool-axis contract (cad-engine feature_graph_v2 occurrences):
//   tool_axis                 unit APPROACH vector (from the material toward the
//                             spindle); a blind feature is reachable only along it
//   tool_axis_bidirectional   true when the feature is reachable from either side
//                             (through holes, cutouts, slots): +axis or -axis
//   omitted                   no single tool axis (generic surface regions,
//                             lathe-spindle features, stock-derived features)

import { MACHINING_REFERENCE_SOURCE_VERSION } from './lookup/machining-lookup-tables';
export const SETUP_AXIS_VARIABLE_KEYS = [
  'perpendicularCountFor3AM',
  'maxOblique4AMSetups',
  'allowedAngleDeviationSetupAxisToolAxis',
] as const;

export interface SetupAxisRule {
  perpendicularCountFor3AM: number;
  maxOblique4AMSetups: number;
  allowedAngleDeviationDeg: number;
}

type MilledClass = '3_axis_mill' | '4_axis_mill' | '5_axis_mill';

interface RequiredMilledClass {
  /** null = not derivable (no rule staged, or no feature carries a tool axis):
   *  no class is excluded, and `reason` says why. */
  required: MilledClass | null;
  reason: string;
  principalSetups: number;
  obliqueSetups: number;
}

export function resolveSetupAxisRule(
  rows: ReadonlyArray<{ key: string; value: string | number | null }> | null | undefined,
): { rule: SetupAxisRule | null; missing: string[] } {
  const byKey = new Map((rows ?? []).map((r) => [r.key, Number(r.value)]));
  const missing = SETUP_AXIS_VARIABLE_KEYS.filter((k) => !Number.isFinite(byKey.get(k)));
  if (missing.length > 0) return { rule: null, missing: [...missing] };
  return {
    rule: {
      perpendicularCountFor3AM: byKey.get('perpendicularCountFor3AM')!,
      maxOblique4AMSetups: byKey.get('maxOblique4AMSetups')!,
      allowedAngleDeviationDeg: byKey.get('allowedAngleDeviationSetupAxisToolAxis')!,
    },
    missing: [],
  };
}

type Vec = [number, number, number];

interface AxisFeatureLike {
  id?: string;
  occurrences?: ReadonlyArray<{ tool_axis?: readonly number[] | null; tool_axis_bidirectional?: boolean | null }>;
}

/** One setup: the direction the part is approached from, whether it is one of the part's perpendicular directions, and the feature instances reached in it. */
export interface PartSetup {
  axis: [number, number, number];
  principal: boolean;
  members: Array<{ featureId: string | null; occurrenceIndex: number }>;
}


function unit(v: readonly number[]): Vec | null {
  if (v.length !== 3 || !v.every(Number.isFinite)) return null;
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return n > 0 ? [v[0]! / n, v[1]! / n, v[2]! / n] : null;
}

function angleDeg(a: Vec, b: Vec): number {
  const d = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return (Math.acos(d) * 180) / Math.PI;
}

/** Whether two directions are within `tolDeg` of each other: the same test as angleDeg(a, b) <= tolDeg, without the arc cosine. */
function withinDeg(a: Vec, b: Vec, tolDeg: number): boolean {
  const d = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return d >= Math.cos((tolDeg * Math.PI) / 180);
}

const neg = (v: Vec): Vec => [-v[0], -v[1], -v[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * The part's own principal directions, read from its tool axes: the line most features are reached along, the
 * commonest line square to it, and the line square to both. "Perpendicular" setups are perpendicular to each other,
 * not to the axes the part happens to be modelled in: a part drawn tilted in its CAD file needs no oblique setup.
 */
function principalDirections(axes: Vec[], tolDeg: number): Vec[] {
  const sameLine = (a: Vec, b: Vec) => withinDeg(a, b, tolDeg) || withinDeg(a, neg(b), tolDeg);
  const lines: Array<{ dir: Vec; count: number }> = [];
  const exact = new Map<string, { dir: Vec; count: number }>();
  for (const v of axes) {
    const key = v.map((c) => c.toFixed(4)).join(',');
    const seen = exact.get(key);
    if (seen) { seen.count += 1; continue; }
    // Only the first MAX_SETUP_AXES different directions are compared with each other.
    const line = exact.size < MAX_SETUP_AXES ? lines.find((l) => sameLine(l.dir, v)) : lines[0];
    if (line) { line.count += 1; exact.set(key, line); } else { const fresh = { dir: v, count: 1 }; lines.push(fresh); exact.set(key, fresh); }
  }
  const byCount = [...lines].sort((a, b) => b.count - a.count);
  const first = byCount[0]?.dir;
  if (!first) return [];
  const second = byCount.find((l) => Math.abs(angleDeg(l.dir, first) - 90) <= tolDeg)?.dir;
  const frame = second ? [first, second, unit(cross(first, second))!] : [first];
  return frame.flatMap((d) => [d, neg(d)]);
}

/** Most tool directions read from one part, and most setups kept: far above any real part, and what keeps the work for a crafted feature graph small. */
export const MAX_SETUP_AXES = 2000;
export const MAX_SETUPS = 300;

/** The engine rounds tool_axis components to this step (feature contract). */
const ENGINE_AXIS_ROUNDING = 1e-4;
const ENGINE_ROUNDING_NOISE_DEG = (Math.sqrt(3) * ENGINE_AXIS_ROUNDING * 180) / Math.PI;

/**
 * The setups the features need, each with the feature instances reached in it. One-sided features open a setup along
 * their approach; a two-sided feature joins any setup at +axis or -axis and opens its own only when neither exists.
 * Features with no tool axis (surface regions, edges) belong to no setup and are not listed.
 *
 * Axes are collapsed with the rule's own angular tolerance, plus the angle the engine's own rounding can introduce:
 * it rounds each component to 1e-4, so two roundings of one direction differ by at most sqrt(3) x 1e-4 rad. Without
 * that an exact-match rule (0 deg) would split one direction in two.
 */
export function partSetups(features: ReadonlyArray<AxisFeatureLike> | null | undefined, rule: SetupAxisRule): PartSetup[] {
  type Ref = { v: Vec; featureId: string | null; occurrenceIndex: number };
  const one: Ref[] = [];
  const both: Ref[] = [];
  for (const f of features ?? []) {
    (f.occurrences ?? []).forEach((o, occurrenceIndex) => {
      const v = o.tool_axis ? unit(o.tool_axis) : null;
      if (v) (o.tool_axis_bidirectional ? both : one).push({ v, featureId: f.id ?? null, occurrenceIndex });
    });
  }
  const tol = rule.allowedAngleDeviationDeg + ENGINE_ROUNDING_NOISE_DEG;
  const same = (a: Vec, b: Vec) => withinDeg(a, b, tol);
  const setups: Array<{ axis: Vec; members: PartSetup['members'] }> = [];
  // Instances on one and the same line (to the engine's rounding) go to the same setup, found once: the work grows with the number of
  // different directions, which is kept to MAX_SETUPS, and not with the number of instances.
  const placed = new Map<string, { axis: Vec; members: PartSetup['members'] } | null>();
  const join = (r: Ref, kind: 'one' | 'both', fits: (axis: Vec) => boolean) => {
    const key = `${kind}:${r.v.map((c) => c.toFixed(4)).join(',')}`;
    let setup = placed.get(key);
    if (setup === undefined) {
      setup = setups.find((s) => fits(s.axis)) ?? null;
      if (!setup && setups.length < MAX_SETUPS) { setup = { axis: r.v, members: [] }; setups.push(setup); }
      placed.set(key, setup);
    }
    setup?.members.push({ featureId: r.featureId, occurrenceIndex: r.occurrenceIndex });
  };
  for (const r of one) join(r, 'one', (axis) => same(axis, r.v));
  for (const r of both) join(r, 'both', (axis) => same(axis, r.v) || same(axis, neg(r.v)));

  const principal = principalDirections([...one, ...both].map((r) => r.v), tol);
  // With one principal line only, a setup square to it is perpendicular too (it would have defined the second line).
  return setups.map((s) => ({ axis: s.axis, principal: principal.some((p) => same(s.axis, p)), members: s.members }));
}

/**
 * The setups a mill of this class cannot take by the reference rule, the ones with the least work in them: on a 3 or 4 axis mill every
 * oblique setup beyond maxOblique4AMSetups, and on a 3 axis mill the perpendicular setups beyond perpendicularCountFor3AM. A 5 axis mill
 * leaves none, and neither does a class the rule does not rank (a lathe). What is reached in these setups is made on a machine that takes them.
 */
export function setupsBeyondClass(setups: readonly PartSetup[], machineClass: string, rule: SetupAxisRule): PartSetup[] {
  if (machineClass !== '3_axis_mill' && machineClass !== '4_axis_mill') return [];
  const leastWorkFirst = (list: PartSetup[]) => [...list].sort((a, b) => a.members.length - b.members.length);
  const beyond = (list: PartSetup[], taken: number) => leastWorkFirst(list).slice(0, Math.max(0, list.length - taken));
  return [
    ...beyond(setups.filter((s) => !s.principal), rule.maxOblique4AMSetups),
    ...(machineClass === '3_axis_mill' ? beyond(setups.filter((s) => s.principal), rule.perpendicularCountFor3AM) : []),
  ];
}

/** An approach direction a machine is given to cut along (a PartSetup without its members). */
export type SetupApproach = Pick<PartSetup, 'axis' | 'principal'>;

/** The angle within which two directions are one, for the rule: its own allowance plus what the engine's rounding can add. */
export const setupAngleToleranceDeg = (rule: SetupAxisRule): number => rule.allowedAngleDeviationDeg + ENGINE_ROUNDING_NOISE_DEG;

/** How many times a part is clamped on a mill to be cut along its approach directions, and why, in words. */
export interface MillClampings { clampings: number; basis: string }

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sides = (n: number) => `${n} side${n === 1 ? '' : 's'}`;

/**
 * How many times the part is clamped on a mill of this class to be cut along `approaches`, read from the machine's axes and not from a
 * figure per class:
 *   - 3 axis: its spindle has one line, so each side is a clamping of its own;
 *   - 4 axis: the sides square to its rotary axis are reached in one clamping, by indexing; each other side is a clamping of its own.
 *     The part is laid with the rotary axis along the line that leaves the fewest clampings;
 *   - 5 axis: every side is reached in one clamping except one that looks into the fixture. One clamping when the part can be held on
 *     a side with no work (all its approaches lie in one half of space), two otherwise.
 * Null for a class the setup rule does not rank (a lathe), and with no approach to read: the count is then not taken from tool axes.
 * Whether a fixture exists that holds the part so is not read here.
 */
export function clampingsOnMill(approaches: readonly SetupApproach[], machineClass: string, toleranceDeg: number): MillClampings | null {
  const axes = approaches.slice(0, MAX_SETUPS).map((a) => unit(a.axis)).filter((v): v is Vec => v !== null);
  // The line square to two sides, once per pair that is not on one line.
  const squareLines = axes.flatMap((a, i) => axes.slice(i + 1).flatMap((b) => { const line = unit(cross(a, b)); return line ? [line] : []; }));
  const n = axes.length;
  if (n === 0) return null;
  // Two directions are square when the angle between them is within the tolerance of 90 degrees.
  const slack = Math.sin((toleranceDeg * Math.PI) / 180) + 1e-9;
  if (machineClass === '3_axis_mill') return { clampings: n, basis: `${sides(n)} to cut, each a clamping of its own on a 3 axis mill` };
  if (machineClass === '4_axis_mill') {
    // Rotary lines worth trying: the line square to each pair of sides (squareLines); sides all on one line index round any line square to it.
    const squareTo = (line: Vec) => axes.filter((a) => Math.abs(dot(a, line)) <= slack).length;
    const indexed = squareLines.length > 0 ? Math.max(...squareLines.map(squareTo)) : n;
    const alone = n - indexed;
    return {
      clampings: 1 + alone,
      basis: alone === 0
        ? `${sides(n)} to cut, all square to the rotary axis of a 4 axis mill: reached in one clamping by indexing`
        : `${sides(n)} to cut: ${indexed} square to the rotary axis of a 4 axis mill share one clamping, the other ${alone === 1 ? 'one is a clamping of its own' : `${alone} are a clamping each`}`,
    };
  }
  if (machineClass === '5_axis_mill') {
    // The part is held on a side with outward normal `hold`; a side is reached unless its approach looks into the fixture.
    const holds = [...axes.map(neg), ...squareLines.flatMap((line) => [line, neg(line)])];
    const oneClamping = holds.some((hold) => axes.every((a) => dot(a, hold) <= slack));
    return oneClamping
      ? { clampings: 1, basis: `${sides(n)} to cut, all reached in one clamping on a 5 axis mill: the part is held on a side with no work` }
      : { clampings: 2, basis: `${sides(n)} to cut, on every side of the part: a 5 axis mill reaches all but the side it is held on, so the part is turned over once` };
  }
  return null;
}

/**
 * The features with only the occurrences reached in these setups ('only'), or with every other occurrence ('rest'). A feature left with
 * no occurrence is dropped. One that lists no occurrences, or is reached in no setup (an edge, a surface region), is of the rest.
 */
export function featuresBySetups<F extends { id?: string; occurrences?: readonly unknown[] }>(features: readonly F[], setups: readonly PartSetup[], keep: 'only' | 'rest'): F[] {
  const reached = new Set(setups.flatMap((s) => s.members.map((m) => `${m.featureId}#${m.occurrenceIndex}`)));
  return features.flatMap((f) => {
    const all = f.occurrences ?? [];
    if (all.length === 0) return keep === 'rest' ? [f] : [];
    const occurrences = all.filter((_, index) => reached.has(`${f.id}#${index}`) === (keep === 'only'));
    return occurrences.length > 0 ? [{ ...f, occurrences }] : [];
  });
}

/** A face of the part as the CAD engine describes it (face_graph.face_attributes, by face id): a plane's outward normal, a cylinder's or a cone's axis. */
export interface FaceDirection { surface_type?: string | null; normal?: readonly number[] | null; axis?: readonly number[] | null }

/** The engine rounds a face's normal and axis to this step (face_attributes.py). */
const ENGINE_FACE_ROUNDING = 1e-3;
/** Feature types that are edges: an edge is broken wherever the part happens to be held, and is placed in no setup. */
const EDGE_FEATURES: ReadonlySet<string> = new Set(['Edge', 'SharpEdge']);

/**
 * Whether a setup reaches a face, by direction alone. A plane that looks at the spindle (its outward normal along the setup's approach) is face
 * milled; one that stands along the approach (its normal square to it) is milled with the cutter's side. A cylinder or a cone whose axis is the
 * setup's line is milled round. A face of another kind, or one with no direction on file, is not said to be reached. Whether anything stands in
 * the cutter's way is not read here.
 */
export function setupReachesFace(setupAxis: readonly number[], face: FaceDirection | null | undefined, rule: SetupAxisRule): boolean {
  const approach = unit(setupAxis);
  if (!approach || !face) return false;
  const tol = rule.allowedAngleDeviationDeg + (Math.sqrt(3) * ENGINE_FACE_ROUNDING * 180) / Math.PI;
  if (face.surface_type === 'plane') {
    const normal = face.normal ? unit(face.normal) : null;
    if (!normal) return false;
    const angle = angleDeg(approach, normal);
    return angle <= tol || Math.abs(angle - 90) <= tol;
  }
  if (face.surface_type === 'cylinder' || face.surface_type === 'cone') {
    const line = face.axis ? unit(face.axis) : null;
    return line !== null && (angleDeg(approach, line) <= tol || angleDeg(approach, neg(line)) <= tol);
  }
  return false;
}

interface FaceFeatureLike {
  id?: string;
  feature_type?: string;
  occurrences?: ReadonlyArray<{ tool_axis?: readonly number[] | null; face_ids?: readonly number[] | null }>;
}

/**
 * The part's setups with the faces that state no approach of their own placed in them (flat faces, walls), so featuresBySetups moves each
 * with the setup that reaches it. A face goes to the first setup that reaches every face of it by direction (setupReachesFace), the `preferred`
 * setups first; `unreached` are the faces no setup reaches. Edges, and features that carry their own approach, are left as they are.
 */
export function placeFaces(
  setups: readonly PartSetup[], features: readonly FaceFeatureLike[], faces: ReadonlyArray<FaceDirection | null | undefined>, rule: SetupAxisRule,
  preferred: (setup: PartSetup, index: number) => boolean = () => true,
): { setups: PartSetup[]; unreached: PartSetup['members'] } {
  const placed = setups.map((s) => ({ ...s, members: [...s.members] }));
  const order = [...placed.keys()].sort((a, b) => Number(preferred(setups[b]!, b)) - Number(preferred(setups[a]!, a)) || a - b);
  const unreached: PartSetup['members'] = [];
  for (const feature of features) {
    if (EDGE_FEATURES.has(feature.feature_type ?? '')) continue;
    (feature.occurrences ?? []).forEach((occurrence, occurrenceIndex) => {
      const ids = occurrence.face_ids ?? [];
      if (occurrence.tool_axis || ids.length === 0) return;
      const member = { featureId: feature.id ?? null, occurrenceIndex };
      const at = order.find((index) => ids.every((id) => setupReachesFace(placed[index]!.axis, faces[id], rule)));
      if (at === undefined) unreached.push(member); else placed[at]!.members.push(member);
    });
  }
  return { setups: placed, unreached };
}

/**
 * Distinct setup directions the features need, then the least machine class
 * that can take them: any oblique setup beyond maxOblique4AMSetups needs a
 * 5 axis mill; more principal (perpendicular) setups than
 * perpendicularCountFor3AM need a 4 axis mill; otherwise a 3 axis mill.
 *
 * Axes are collapsed with the rule's own angular tolerance, plus the angle
 * the engine's own rounding can introduce: it rounds each component to 1e-4,
 * so two roundings of one direction differ by at most sqrt(3) x 1e-4 rad.
 * Without that an exact-match rule (0 deg) would split one direction in two.
 */
export function requiredMilledClassFromToolAxes(
  features: ReadonlyArray<AxisFeatureLike> | null | undefined,
  rule: SetupAxisRule | null,
): RequiredMilledClass {
  const none = (reason: string): RequiredMilledClass => ({ required: null, reason, principalSetups: 0, obliqueSetups: 0 });
  if (!rule) return none('Machine axis requirement not derived: the reference setup-axis variables are not staged.');

  const setups = partSetups(features, rule);
  if (setups.length === 0) {
    return none('Machine axis requirement not derived: the CAD analysis carries no feature tool axes, so no mill class is excluded.');
  }
  const principalSetups = setups.filter((s) => s.principal).length;
  const obliqueSetups = setups.length - principalSetups;

  if (obliqueSetups > rule.maxOblique4AMSetups) {
    return {
      required: '5_axis_mill', principalSetups, obliqueSetups,
      reason: `${obliqueSetups} oblique setup${obliqueSetups === 1 ? '' : 's'} (a 3 or 4 axis mill takes ${rule.maxOblique4AMSetups === 0 ? 'none' : `at most ${rule.maxOblique4AMSetups}`}).`,
    };
  }
  if (principalSetups > rule.perpendicularCountFor3AM) {
    return {
      required: '4_axis_mill', principalSetups, obliqueSetups,
      reason: `${principalSetups} perpendicular setups (a 3 axis mill takes at most ${rule.perpendicularCountFor3AM}).`,
    };
  }
  return {
    required: '3_axis_mill', principalSetups, obliqueSetups,
    reason: `${principalSetups} perpendicular setup${principalSetups === 1 ? '' : 's'}, no oblique setup.`,
  };
}
