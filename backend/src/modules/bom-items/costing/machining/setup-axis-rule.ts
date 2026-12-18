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
  occurrences?: ReadonlyArray<{
    tool_axis?: readonly number[] | null;
    tool_axis_bidirectional?: boolean | null;
  }>;
}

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

function withinDeg(a: Vec, b: Vec, tolDeg: number): boolean {
  const d = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return d >= Math.cos((tolDeg * Math.PI) / 180);
}

const neg = (v: Vec): Vec => [0 - v[0], 0 - v[1], 0 - v[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

function principalDirections(axes: Vec[], tolDeg: number): Vec[] {
  const sameLine = (a: Vec, b: Vec) =>
    withinDeg(a, b, tolDeg) || withinDeg(a, neg(b), tolDeg);
  const lines: Array<{ dir: Vec; count: number }> = [];
  const exact = new Map<string, { dir: Vec; count: number }>();
  for (const v of axes) {
    const key = v.map((c) => c.toFixed(4)).join(',');
    const seen = exact.get(key);
    if (seen) {
      seen.count += 1;
      continue;
    }
    const line =
      exact.size < MAX_SETUP_AXES ? lines.find((l) => sameLine(l.dir, v)) : lines[0];
    if (line) {
      line.count += 1;
      exact.set(key, line);
    } else {
      const fresh = { dir: v, count: 1 };
      lines.push(fresh);
      exact.set(key, fresh);
    }
  }
  const byCount = [...lines].sort((a, b) => b.count - a.count);
  const first = byCount[0]?.dir;
  if (!first) return [];
  const second = byCount.find(
    (l) => Math.abs(angleDeg(l.dir, first) - 90) <= tolDeg,
  )?.dir;
  const frame = second ? [first, second, unit(cross(first, second))!] : [first];
  return frame.flatMap((d) => [d, neg(d)]);
}

export const MAX_SETUP_AXES = 2000;
export const MAX_SETUPS = 300;

const ENGINE_AXIS_ROUNDING = 1e-4;
const ENGINE_ROUNDING_NOISE_DEG = (Math.sqrt(3) * ENGINE_AXIS_ROUNDING * 180) / Math.PI;

export function partSetups(
  features: ReadonlyArray<AxisFeatureLike> | null | undefined,
  rule: SetupAxisRule,
): PartSetup[] {
  type Ref = { v: Vec; featureId: string | null; occurrenceIndex: number };
  const one: Ref[] = [];
  const both: Ref[] = [];
  for (const f of features ?? []) {
    (f.occurrences ?? []).forEach((o, occurrenceIndex) => {
      const v = o.tool_axis ? unit(o.tool_axis) : null;
      if (v)
        (o.tool_axis_bidirectional ? both : one).push({
          v,
          featureId: f.id ?? null,
          occurrenceIndex,
        });
    });
  }
  const tol = rule.allowedAngleDeviationDeg + ENGINE_ROUNDING_NOISE_DEG;
  const same = (a: Vec, b: Vec) => withinDeg(a, b, tol);
  const setups: Array<{ axis: Vec; members: PartSetup['members'] }> = [];
  const placed = new Map<string, { axis: Vec; members: PartSetup['members'] } | null>();
  const join = (r: Ref, kind: 'one' | 'both', fits: (axis: Vec) => boolean) => {
    const key = `${kind}:${r.v.map((c) => c.toFixed(4)).join(',')}`;
    let setup = placed.get(key);
    if (setup === undefined) {
      setup = setups.find((s) => fits(s.axis)) ?? null;
      if (!setup && setups.length < MAX_SETUPS) {
        setup = { axis: r.v, members: [] };
        setups.push(setup);
      }
      placed.set(key, setup);
    }
    setup?.members.push({ featureId: r.featureId, occurrenceIndex: r.occurrenceIndex });
  };
  for (const r of one) join(r, 'one', (axis) => same(axis, r.v));
  for (const r of both)
    join(r, 'both', (axis) => same(axis, r.v) || same(axis, neg(r.v)));

  const principal = principalDirections(
    [...one, ...both].map((r) => r.v),
    tol,
  );
  return setups.map((s) => ({
    axis: s.axis,
    principal: principal.some((p) => same(s.axis, p)),
    members: s.members,
  }));
}

export function setupsBeyondClass(
  setups: readonly PartSetup[],
  machineClass: string,
  rule: SetupAxisRule,
): PartSetup[] {
  if (machineClass !== '3_axis_mill' && machineClass !== '4_axis_mill') return [];
  const leastWorkFirst = (list: PartSetup[]) =>
    [...list].sort((a, b) => a.members.length - b.members.length);
  const beyond = (list: PartSetup[], taken: number) =>
    leastWorkFirst(list).slice(0, Math.max(0, list.length - taken));
  return [
    ...beyond(
      setups.filter((s) => !s.principal),
      rule.maxOblique4AMSetups,
    ),
    ...(machineClass === '3_axis_mill'
      ? beyond(
          setups.filter((s) => s.principal),
          rule.perpendicularCountFor3AM,
        )
      : []),
  ];
}

export type SetupApproach = Pick<PartSetup, 'axis' | 'principal'>;

export const setupAngleToleranceDeg = (rule: SetupAxisRule): number =>
  rule.allowedAngleDeviationDeg + ENGINE_ROUNDING_NOISE_DEG;

export interface MillClampings {
  clampings: number;
  basis: string;
}

export interface MillAxes {
  maxTiltDeg?: number | null;
}

export interface PlannedSetup {
  planes: number[];
  hold: [number, number, number];
  oblique: boolean;
}

export interface SetupPlan {
  setups: PlannedSetup[];
  basis: string;
  assumed: string | null;
}

export const UNSTATED_TILT_DEG = 90;

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sides = (n: number) => `${n} side${n === 1 ? '' : 's'}`;
const listed = (counts: readonly number[]) =>
  counts.length <= 1
    ? counts.join('')
    : `${counts.slice(0, -1).join(', ')} and ${String(counts[counts.length - 1])}`;

function partFrame(
  cut: ReadonlyArray<{ v: Vec; principal: boolean }>,
  slack: number,
): Vec[] {
  const first = (cut.find((c) => c.principal) ?? cut[0]!).v;
  const squareTo = (v: Vec): Vec | null =>
    Math.abs(dot(v, first)) >= 1 - 1e-9
      ? null
      : unit([
          v[0] - dot(v, first) * first[0],
          v[1] - dot(v, first) * first[1],
          v[2] - dot(v, first) * first[2],
        ]);
  const second =
    cut.find((c) => c.principal && Math.abs(dot(c.v, first)) <= slack)?.v ??
    cut.map((c) => squareTo(c.v)).find((v): v is Vec => v !== null);
  return second ? [first, second, unit(cross(first, second))!] : [first];
}

function fewestHolds(reach: readonly boolean[][], count: number): number[] {
  const reachable = Array.from({ length: count }, (_, s) => reach.some((r) => r[s]));
  if (!reachable.some(Boolean)) return [];
  let best: number[] | null = null;
  for (let mask = 1; mask < 1 << reach.length; mask += 1) {
    const chosen = reach.map((_, h) => h).filter((h) => (mask & (1 << h)) !== 0);
    if (best && chosen.length >= best.length) continue;
    if (reachable.every((can, s) => !can || chosen.some((h) => reach[h]![s])))
      best = chosen;
  }
  return best ?? [];
}

const RANKED_MILLS: ReadonlySet<string> = new Set([
  '3_axis_mill',
  '4_axis_mill',
  '5_axis_mill',
]);

export function planSetups(
  approaches: readonly SetupApproach[],
  machineClass: string,
  toleranceDeg: number,
  axes: MillAxes = {},
): SetupPlan | null {
  if (!RANKED_MILLS.has(machineClass)) return null;
  const cut = approaches.slice(0, MAX_SETUPS).flatMap((a, at) => {
    const v = unit(a.axis);
    return v ? [{ at, v, principal: a.principal }] : [];
  });
  const n = cut.length;
  if (n === 0) return null;
  const slack = Math.sin((toleranceDeg * Math.PI) / 180) + 1e-9;
  const alone = (c: { at: number; v: Vec; principal: boolean }): PlannedSetup => ({
    planes: [c.at],
    hold: c.v,
    oblique: !c.principal,
  });
  const inOrder = (setups: PlannedSetup[]) =>
    setups.sort((a, b) => a.planes[0]! - b.planes[0]!);
  const heldBy = (holds: readonly Vec[], reach: readonly boolean[][]) => {
    const shared: PlannedSetup[] = holds.map((hold) => ({
      planes: [],
      hold,
      oblique: false,
    }));
    const left: PlannedSetup[] = [];
    cut.forEach((c, s) => {
      const at = holds.findIndex((_, h) => reach[h]![s]);
      if (at >= 0) shared[at]!.planes.push(c.at);
      else left.push(alone(c));
    });
    return { shared, left };
  };

  if (machineClass === '3_axis_mill') {
    return {
      setups: cut.map(alone),
      basis: `${sides(n)} to cut, each a clamping of its own on a 3 axis mill`,
      assumed: null,
    };
  }

  const squareLines = cut.flatMap((a, i) =>
    cut.slice(i + 1).flatMap((b) => {
      const line = unit(cross(a.v, b.v));
      return line ? [line] : [];
    }),
  );

  if (machineClass === '4_axis_mill') {
    const square = (line: Vec) => cut.map((c) => Math.abs(dot(c.v, line)) <= slack);
    let rotary: { line: Vec; reach: boolean[] } | null = null;
    for (const line of squareLines) {
      const reach = square(line);
      if (!rotary || reach.filter(Boolean).length > rotary.reach.filter(Boolean).length)
        rotary = { line, reach };
    }
    if (!rotary) {
      const first = cut[0]!.v;
      const off = (
        [
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ] as Vec[]
      ).sort((a, b) => Math.abs(dot(a, first)) - Math.abs(dot(b, first)))[0]!;
      rotary = { line: unit(cross(first, off))!, reach: cut.map(() => true) };
    }
    const { shared, left } = heldBy([rotary.line], [rotary.reach]);
    const indexed = shared[0]!.planes.length;
    return {
      setups: inOrder([...shared, ...left]),
      basis:
        left.length === 0
          ? `${sides(n)} to cut, all square to the rotary axis of a 4 axis mill: reached in one clamping by indexing`
          : `${sides(n)} to cut: ${indexed} square to the rotary axis of a 4 axis mill share one clamping, the other ${left.length === 1 ? 'one is a clamping of its own' : `${left.length} are a clamping each`}`,
      assumed: null,
    };
  }

  const stated =
    typeof axes.maxTiltDeg === 'number' &&
    Number.isFinite(axes.maxTiltDeg) &&
    axes.maxTiltDeg > 0 &&
    axes.maxTiltDeg <= 180;
  const tiltDeg = stated ? axes.maxTiltDeg! : UNSTATED_TILT_DEG;
  const assumed = stated
    ? null
    : `the machine record states no tilt limit: ${String(UNSTATED_TILT_DEG)} degrees is taken, a side being reached unless it looks into the fixture`;
  const tilts = `tilts its tool ${String(tiltDeg)} degrees from the table`;
  const within = Math.cos((Math.min(tiltDeg + toleranceDeg, 180) * Math.PI) / 180) - 1e-9;
  const reachedFrom = (normal: Vec) => cut.map((c) => dot(c.v, normal) >= within);
  const one = [
    ...cut.map((c) => c.v),
    ...squareLines.flatMap((line) => [line, neg(line)]),
  ].find((normal) => reachedFrom(normal).every(Boolean));
  if (one) {
    return {
      setups: [{ planes: cut.map((c) => c.at), hold: one, oblique: false }],
      basis: `${sides(n)} to cut, all reached in one clamping on a 5 axis mill that ${tilts}: the part is held on a side with no work`,
      assumed,
    };
  }
  const holds = partFrame(cut, slack).flatMap((line) => [line, neg(line)]);
  const reach = holds.map(reachedFrom);
  const chosen = fewestHolds(reach, n);
  const held = heldBy(
    chosen.map((h) => holds[h]!),
    chosen.map((h) => reach[h]!),
  );
  const shared = inOrder(held.shared);
  const left = held.left;
  const counts = shared.map((s) => s.planes.length);
  const turnedOver =
    shared.length === 2 && dot(shared[0]!.hold, shared[1]!.hold) < -1 + 1e-9;
  return {
    setups: inOrder([...shared, ...left]),
    basis: `${sides(n)} to cut on a 5 axis mill that ${tilts}: ${
      shared.length === 0
        ? 'none is reached with the part held on one of its own sides'
        : turnedOver
          ? `${String(counts[0])} are reached in one clamping and ${String(counts[1])} after the part is turned over`
          : `${listed(counts)} are reached in ${shared.length === 1 ? 'one clamping' : `${shared.length} clampings`}`
    }${
      left.length === 0
        ? ''
        : `; ${left.length === 1 ? 'one more is' : `${left.length} more are`} held square to the spindle, a clamping each`
    }`,
    assumed,
  };
}

export function clampingsOnMill(
  approaches: readonly SetupApproach[],
  machineClass: string,
  toleranceDeg: number,
  axes: MillAxes = {},
): MillClampings | null {
  const plan = planSetups(approaches, machineClass, toleranceDeg, axes);
  return plan ? { clampings: plan.setups.length, basis: plan.basis } : null;
}

export function featuresBySetups<
  F extends { id?: string; occurrences?: readonly unknown[] },
>(features: readonly F[], setups: readonly PartSetup[], keep: 'only' | 'rest'): F[] {
  const reached = new Set(
    setups.flatMap((s) => s.members.map((m) => `${m.featureId}#${m.occurrenceIndex}`)),
  );
  return features.flatMap((f) => {
    const all = f.occurrences ?? [];
    if (all.length === 0) return keep === 'rest' ? [f] : [];
    const occurrences = all.filter(
      (_, index) => reached.has(`${f.id}#${index}`) === (keep === 'only'),
    );
    return occurrences.length > 0 ? [{ ...f, occurrences }] : [];
  });
}

export interface FaceDirection {
  surface_type?: string | null;
  normal?: readonly number[] | null;
  axis?: readonly number[] | null;
}

const ENGINE_FACE_ROUNDING = 1e-3;
const EDGE_FEATURES: ReadonlySet<string> = new Set(['Edge', 'SharpEdge']);

export function setupReachesFace(
  setupAxis: readonly number[],
  face: FaceDirection | null | undefined,
  rule: SetupAxisRule,
): boolean {
  const approach = unit(setupAxis);
  if (!approach || !face) return false;
  const tol =
    rule.allowedAngleDeviationDeg + (Math.sqrt(3) * ENGINE_FACE_ROUNDING * 180) / Math.PI;
  if (face.surface_type === 'plane') {
    const normal = face.normal ? unit(face.normal) : null;
    if (!normal) return false;
    const angle = angleDeg(approach, normal);
    return angle <= tol || Math.abs(angle - 90) <= tol;
  }
  if (face.surface_type === 'cylinder' || face.surface_type === 'cone') {
    const line = face.axis ? unit(face.axis) : null;
    return (
      line !== null &&
      (angleDeg(approach, line) <= tol || angleDeg(approach, neg(line)) <= tol)
    );
  }
  return false;
}

interface FaceFeatureLike {
  id?: string;
  feature_type?: string;
  occurrences?: ReadonlyArray<{
    tool_axis?: readonly number[] | null;
    face_ids?: readonly number[] | null;
  }>;
}

export function placeFaces(
  setups: readonly PartSetup[],
  features: readonly FaceFeatureLike[],
  faces: ReadonlyArray<FaceDirection | null | undefined>,
  rule: SetupAxisRule,
  preferred: (setup: PartSetup, index: number) => boolean = () => true,
): { setups: PartSetup[]; unreached: PartSetup['members'] } {
  const placed = setups.map((s) => ({ ...s, members: [...s.members] }));
  const order = [...placed.keys()].sort(
    (a, b) =>
      Number(preferred(setups[b]!, b)) - Number(preferred(setups[a]!, a)) || a - b,
  );
  const unreached: PartSetup['members'] = [];
  for (const feature of features) {
    if (EDGE_FEATURES.has(feature.feature_type ?? '')) continue;
    (feature.occurrences ?? []).forEach((occurrence, occurrenceIndex) => {
      const ids = occurrence.face_ids ?? [];
      if (occurrence.tool_axis || ids.length === 0) return;
      const member = { featureId: feature.id ?? null, occurrenceIndex };
      const at = order.find((index) =>
        ids.every((id) => setupReachesFace(placed[index]!.axis, faces[id], rule)),
      );
      if (at === undefined) unreached.push(member);
      else placed[at]!.members.push(member);
    });
  }
  return { setups: placed, unreached };
}

export function requiredMilledClassFromToolAxes(
  features: ReadonlyArray<AxisFeatureLike> | null | undefined,
  rule: SetupAxisRule | null,
): RequiredMilledClass {
  const none = (reason: string): RequiredMilledClass => ({
    required: null,
    reason,
    principalSetups: 0,
    obliqueSetups: 0,
  });
  if (!rule)
    return none(
      'Machine axis requirement not derived: the reference setup-axis variables are not staged.',
    );

  const setups = partSetups(features, rule);
  if (setups.length === 0) {
    return none(
      'Machine axis requirement not derived: the CAD analysis carries no feature tool axes, so no mill class is excluded.',
    );
  }
  const principalSetups = setups.filter((s) => s.principal).length;
  const obliqueSetups = setups.length - principalSetups;

  if (obliqueSetups > rule.maxOblique4AMSetups) {
    return {
      required: '5_axis_mill',
      principalSetups,
      obliqueSetups,
      reason: `${obliqueSetups} oblique setup${obliqueSetups === 1 ? '' : 's'} (a 3 or 4 axis mill takes ${rule.maxOblique4AMSetups === 0 ? 'none' : `at most ${rule.maxOblique4AMSetups}`}).`,
    };
  }
  if (principalSetups > rule.perpendicularCountFor3AM) {
    return {
      required: '4_axis_mill',
      principalSetups,
      obliqueSetups,
      reason: `${principalSetups} perpendicular setups (a 3 axis mill takes at most ${rule.perpendicularCountFor3AM}).`,
    };
  }
  return {
    required: '3_axis_mill',
    principalSetups,
    obliqueSetups,
    reason: `${principalSetups} perpendicular setup${principalSetups === 1 ? '' : 's'}, no oblique setup.`,
  };
}
