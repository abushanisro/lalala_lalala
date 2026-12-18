import { requiredMilledClassFromToolAxes, type SetupAxisRule } from '../setup-axis-rule';

export type DfmSeverity = 'critical' | 'major' | 'minor';

export interface MachiningDfmReference {
  sizeRanges: ReadonlyArray<Record<string, unknown>> | null;
  variables: Readonly<Record<string, number | null | undefined>>;
  drillSizesMm: readonly number[] | null;
  setupRule: SetupAxisRule | null;
  minWall: { recommendedMm: number; feasibleMm: number } | null;
}

export interface MachiningDfmPart {
  accessMeasured: boolean;
  unmeasuredReason?: string;
  dimensionsMm: ReadonlyArray<number | null | undefined>;
  weightKg: number | null | undefined;
}

export interface MachiningDfmFinding {
  rule: string;
  severity: DfmSeverity;
  label: string;
  limit: string;
  source: string;
  recommendation: string;
  featureIds: string[];
  occurrences: Array<{ featureId: string; occurrenceIndex: number }>;
  faces: number[];
  check?: string;
}

export interface MachiningDfmCheck {
  rule: string;
  name: string;
  limit: string;
  source: string;
  status: 'passed' | 'failed' | 'not_evaluated';
  detail: string;
}

export interface MachiningDfmResult {
  findings: MachiningDfmFinding[];
  checks: MachiningDfmCheck[];
}

interface Instance {
  featureId: string;
  occurrenceIndex: number;
  faces: number[];
  value: number;
}
interface Feature {
  id?: string;
  feature_type?: string;
  variant?: string;
  diameter_mm?: number;
  occurrences?: Array<Record<string, unknown>>;
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
const fmt = (v: number, digits = 2) => String(Number(v.toFixed(digits)));
const SEVERITY_ORDER: DfmSeverity[] = ['critical', 'major', 'minor'];

const WALL_TYPES: readonly string[] = [
  'SimpleHole',
  'MultiStepHole',
  'PocketV2',
  'Slot',
  'Keyway',
  'Cutout',
  'PlanarFace',
  'CurvedWall',
];

export function measuredWalls(
  features: readonly unknown[] | null | undefined,
): Array<{ featureId: string; occurrenceIndex: number; faces: number[]; value: number }> {
  return ((features ?? []) as Feature[])
    .filter(
      (f) =>
        f.id &&
        f.feature_type &&
        WALL_TYPES.includes(f.feature_type) &&
        f.variant !== 'groove',
    )
    .flatMap((f) =>
      (f.occurrences ?? []).flatMap((o, i) => {
        const value = num(o.min_wall_mm);
        return value == null
          ? []
          : [
              {
                featureId: f.id!,
                occurrenceIndex: i,
                faces: Array.isArray(o.face_ids) ? (o.face_ids as number[]) : [],
                value,
              },
            ];
      }),
    );
}

export const MAX_DISTINCT_TOOL_LINES = 400;

function obliqueInstances(features: Feature[], rule: SetupAxisRule): Instance[] {
  const tol = rule.allowedAngleDeviationDeg + 0.02;
  const withAxis = features.flatMap((f) =>
    (f.occurrences ?? []).flatMap((o, i) => {
      const a =
        Array.isArray(o.tool_axis) && o.tool_axis.length === 3
          ? (o.tool_axis as number[])
          : null;
      return a
        ? [
            {
              featureId: f.id!,
              occurrenceIndex: i,
              faces: Array.isArray(o.face_ids) ? (o.face_ids as number[]) : [],
              axis: a,
            },
          ]
        : [];
    }),
  );
  const angle = (a: number[], b: number[]) => {
    const d =
      Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!) /
      (Math.hypot(...a) * Math.hypot(...b));
    return (Math.acos(Math.min(1, d)) * 180) / Math.PI;
  };
  const lines = new Map<string, { axis: number[]; n: number }>();
  for (const x of withAxis) {
    const key = x.axis.map((v) => v.toFixed(4)).join(',');
    const seen = lines.get(key);
    if (seen) seen.n++;
    else lines.set(key, { axis: x.axis, n: 1 });
  }
  const candidates = [...lines.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, MAX_DISTINCT_TOOL_LINES);
  const main = candidates
    .map((c) => ({
      axis: c.axis,
      n: candidates.reduce((sum, y) => sum + (angle(c.axis, y.axis) <= tol ? y.n : 0), 0),
    }))
    .sort((a, b) => b.n - a.n)[0]?.axis;
  if (!main) return [];
  return withAxis
    .filter((x) => {
      const a = angle(x.axis, main);
      return a > tol && Math.abs(a - 90) > tol;
    })
    .map((x) => ({
      featureId: x.featureId,
      occurrenceIndex: x.occurrenceIndex,
      faces: x.faces,
      value: 0,
    }));
}

function bound(
  ref: MachiningDfmReference,
  operation: string,
  side: 'LowerBound' | 'UpperBound',
  comment?: string,
): number | null {
  const row = (ref.sizeRanges ?? []).find(
    (r) => r.OperationName === operation && (!comment || r.Comment === comment),
  );
  const v = Number(row?.[side]);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

export function evaluateMachiningDfm(
  features: readonly unknown[] | null | undefined,
  part: MachiningDfmPart,
  ref: MachiningDfmReference,
): MachiningDfmResult {
  const all = ((features ?? []) as Feature[]).filter((f) => f.id && f.feature_type);
  const findings: MachiningDfmFinding[] = [];
  const checks: MachiningDfmCheck[] = [];

  const instances = (
    types: readonly string[],
    measure: (f: Feature, o: Record<string, unknown>) => number | null,
    variant?: string,
  ): Instance[] =>
    all
      .filter(
        (f) => types.includes(f.feature_type!) && (!variant || f.variant === variant),
      )
      .flatMap((f) =>
        (f.occurrences ?? []).flatMap((o, i) => {
          const value = measure(f, o);
          return value == null
            ? []
            : [
                {
                  featureId: f.id!,
                  occurrenceIndex: i,
                  faces: Array.isArray(o.face_ids) ? (o.face_ids as number[]) : [],
                  value,
                },
              ];
        }),
      );

  const check = (c: {
    rule: string;
    name: string;
    unit: string;
    source: string;
    what: string;
    recommendation: string;
    judged: Instance[];
    nothing: string;
    worst: 'highest' | 'lowest';
    nothingPasses?: boolean;
    levels: Array<{
      severity: DfmSeverity;
      limit: number | null;
      exceeds: (value: number, limit: number) => boolean;
      says: string;
    }>;
  }) => {
    const levels = c.levels.filter(
      (l): l is typeof l & { limit: number } => l.limit != null,
    );
    const limit = levels
      .map((l) => `${l.says} ${fmt(l.limit)}${c.unit} (${l.severity})`)
      .join(', ');
    const base = {
      rule: c.rule,
      name: c.name,
      limit: limit || 'not staged',
      source: c.source,
    };
    if (levels.length === 0) {
      checks.push({
        ...base,
        status: 'not_evaluated',
        detail: `The limit is not staged (${c.source}).`,
      });
      return;
    }
    if (c.judged.length === 0) {
      checks.push({
        ...base,
        status: c.nothingPasses ? 'passed' : 'not_evaluated',
        detail: c.nothing,
      });
      return;
    }
    const worstOf = (xs: Instance[]) =>
      xs.reduce((a, b) =>
        (c.worst === 'highest' ? b.value > a.value : b.value < a.value) ? b : a,
      ).value;
    let remaining = c.judged;
    let failed = false;
    for (const level of levels) {
      const hit = remaining.filter((x) => level.exceeds(x.value, level.limit));
      remaining = remaining.filter((x) => !level.exceeds(x.value, level.limit));
      if (hit.length === 0) continue;
      failed = true;
      findings.push({
        rule: c.rule,
        severity: level.severity,
        label: `${hit.length} of ${c.judged.length} ${c.what}: ${c.worst} ${fmt(worstOf(hit))}${c.unit}`,
        limit: `${level.says} ${fmt(level.limit)}${c.unit}`,
        source: c.source,
        recommendation: c.recommendation,
        featureIds: [...new Set(hit.map((x) => x.featureId))],
        occurrences: hit.map((x) => ({
          featureId: x.featureId,
          occurrenceIndex: x.occurrenceIndex,
        })),
        faces: [...new Set(hit.flatMap((x) => x.faces))],
      });
    }
    checks.push({
      ...base,
      status: failed ? 'failed' : 'passed',
      detail: `${c.worst} ${fmt(worstOf(c.judged))}${c.unit} over ${c.judged.length} measured`,
    });
  };
  const above = (value: number, limit: number) => value > limit;
  const below = (value: number, limit: number) => value < limit;

  const holeRatio = (f: Feature, o: Record<string, unknown>) => {
    const d = num(f.diameter_mm);
    const depth = num(o.depth_mm);
    return num(o.ld_ratio) ?? (d && depth ? depth / d : null);
  };
  check({
    rule: 'HoleDepthToDiameter',
    name: 'Hole depth to diameter',
    unit: ' : 1',
    worst: 'highest',
    source: 'tblOperationSizeRanges: Standard Drilling and Gun Drilling, ratio of L/D',
    what: 'holes are deeper than standard drilling reaches',
    nothing: 'The part has no hole with a measured depth.',
    recommendation:
      'Shorten the hole or enlarge its diameter. Past the standard ratio the hole is peck drilled; past the gun drilling ratio it moves to a gun drill.',
    judged: instances(['SimpleHole'], holeRatio),
    levels: [
      {
        severity: 'major',
        limit: bound(ref, 'Gun Drilling', 'LowerBound'),
        exceeds: above,
        says: 'above',
      },
      {
        severity: 'minor',
        limit: bound(ref, 'Standard Drilling', 'UpperBound'),
        exceeds: above,
        says: 'above',
      },
    ],
  });

  const drills = ref.drillSizesMm;
  const drillMax = bound(ref, 'Drilling', 'UpperBound', 'Straight Drill');
  const offStandard = (f: Feature) => {
    const d = num(f.diameter_mm);
    if (!d || !drills?.length || (drillMax != null && d > drillMax)) return null;
    return Math.min(...drills.map((s) => Math.abs(s - d)));
  };
  check({
    rule: 'NonStandardHoleDiameter',
    name: 'Hole diameter is a standard drill size',
    unit: ' mm off',
    worst: 'highest',
    source: 'tblDrillSizeChart',
    what: 'holes are not a standard drill size',
    nothing: 'The part has no hole in the drilling range.',
    recommendation:
      'Use the nearest standard drill diameter, or expect the hole to be bored or milled to size.',
    judged: instances(['SimpleHole'], offStandard),
    levels: [
      {
        severity: 'minor',
        limit: drills?.length ? 0.01 : null,
        exceeds: above,
        says: 'more than',
      },
    ],
  });

  const tapped = instances(['SimpleHole'], (f) => num(f.diameter_mm), 'threaded');
  check({
    rule: 'ThreadBelowTappingRange',
    name: 'Tapped hole diameter, smallest',
    unit: ' mm',
    worst: 'lowest',
    source: 'tblOperationSizeRanges: Tapping, hole diameter',
    what: 'tapped holes are smaller than the tapping range',
    nothing: 'The part has no tapped hole.',
    recommendation: 'Use a larger thread, or a thread-forming fastener.',
    judged: tapped,
    levels: [
      {
        severity: 'major',
        limit: bound(ref, 'Tapping', 'LowerBound'),
        exceeds: below,
        says: 'below',
      },
    ],
  });
  check({
    rule: 'ThreadAboveTappingRange',
    name: 'Tapped hole diameter, largest',
    unit: ' mm',
    worst: 'highest',
    source: 'tblOperationSizeRanges: Tapping, hole diameter',
    what: 'tapped holes are larger than the tapping range',
    nothing: 'The part has no tapped hole.',
    recommendation: 'A thread this large is thread milled or turned, not tapped.',
    judged: tapped,
    levels: [
      {
        severity: 'minor',
        limit: bound(ref, 'Tapping', 'UpperBound'),
        exceeds: above,
        says: 'above',
      },
    ],
  });

  const size = (o: Record<string, unknown>) => {
    const [lengthMm, widthMm] = (
      Array.isArray(o.extents_mm) ? (o.extents_mm as unknown[]).map(num) : []
    )
      .filter((v): v is number => v != null)
      .sort((a, b) => b - a);
    const width = num(o.width_mm) ?? widthMm ?? null;
    const removed = num(o.material_removed_mm3);
    const depth =
      num(o.depth_mm) ??
      (removed && lengthMm && widthMm ? removed / (lengthMm * widthMm) : null);
    return o.width_confined === false ? { width: null, depth: null } : { width, depth };
  };
  const MILLED = ['PocketV2', 'Slot', 'Keyway'];
  const notGroove = (f: Feature) => f.variant !== 'groove';
  check({
    rule: 'ToolReach',
    name: 'Pocket and slot depth to width (cutter reach)',
    unit: ' : 1',
    worst: 'highest',
    source: 'variables: easyL2DRatio, maxMillingLToDRatio, difficultL2DRatio',
    what: 'pockets or slots are deep for their width',
    nothing:
      'The part has no pocket or slot walled on both sides with a measured width and depth.',
    recommendation:
      'Widen the feature or make it shallower. The cutter can be no wider than the feature, so its reach over its diameter is at least this ratio; a long thin cutter deflects and is run slowly.',
    judged: instances(MILLED, (f, o) => {
      const s = size(o);
      return notGroove(f) && s.width && s.depth ? s.depth / s.width : null;
    }),
    levels: [
      {
        severity: 'critical',
        limit: ref.variables.difficultL2DRatio ?? null,
        exceeds: above,
        says: 'above',
      },
      {
        severity: 'major',
        limit: ref.variables.maxMillingLToDRatio ?? null,
        exceeds: above,
        says: 'above',
      },
      {
        severity: 'minor',
        limit: ref.variables.easyL2DRatio ?? null,
        exceeds: above,
        says: 'above',
      },
    ],
  });
  check({
    rule: 'NarrowMilledFeature',
    name: 'Pocket and slot width (smallest cutter)',
    unit: ' mm',
    worst: 'lowest',
    source:
      'variables: imposedLowerToolDiameterLimitForMilling; tblOperationSizeRanges: Groove Milling, keyseat mill width',
    what: 'pockets or slots are narrower than the smallest standard cutter',
    nothing: 'The part has no pocket or slot walled on both sides with a measured width.',
    recommendation:
      'Widen the feature. A cutter this small is fragile, slow, and a special tool.',
    judged: instances(MILLED, (f, o) => (notGroove(f) ? size(o).width : null)),
    levels: [
      {
        severity: 'critical',
        limit: bound(ref, 'Groove Milling', 'LowerBound', 'Keyseat Mill, Width'),
        exceeds: below,
        says: 'below',
      },
      {
        severity: 'major',
        limit: ref.variables.imposedLowerToolDiameterLimitForMilling ?? null,
        exceeds: below,
        says: 'below',
      },
    ],
  });

  const dims = part.dimensionsMm
    .map(num)
    .filter((v): v is number => v != null)
    .sort((a, b) => b - a);
  const whole = (value: number | null): Instance[] =>
    value == null ? [] : [{ featureId: 'part', occurrenceIndex: 0, faces: [], value }];
  const [maxDim, midDim, minDim] = dims.length === 3 ? dims : [null, null, null];
  check({
    rule: 'DelicatePart',
    name: 'Part middle to smallest dimension',
    unit: ' : 1',
    worst: 'highest',
    source: 'variables: delicatePartRatio',
    what: 'part is thin for its size',
    nothing: 'The part has no three bounding dimensions on file.',
    recommendation:
      'A thin part deflects under the cutter and the clamp: add thickness, or expect supported fixturing and lighter cuts.',
    judged: whole(midDim && minDim ? midDim / minDim : null),
    levels: [
      {
        severity: 'minor',
        limit: ref.variables.delicatePartRatio ?? null,
        exceeds: above,
        says: 'above',
      },
    ],
  });
  check({
    rule: 'HighAspectRatio',
    name: 'Part longest to middle dimension',
    unit: ' : 1',
    worst: 'highest',
    source: 'variables: aspectRatioLimitRatio',
    what: 'part is long for its section',
    nothing: 'The part has no three bounding dimensions on file.',
    recommendation:
      'A long slender part needs extra support (steady rest, multiple vises) and limits the cutter size.',
    judged: whole(maxDim && midDim ? maxDim / midDim : null),
    levels: [
      {
        severity: 'minor',
        limit: ref.variables.aspectRatioLimitRatio ?? null,
        exceeds: above,
        says: 'above',
      },
    ],
  });
  check({
    rule: 'HeavyPart',
    name: 'Part weight (manual loading)',
    unit: ' kg',
    worst: 'highest',
    source: 'variables: pickWeight',
    what: 'part is too heavy to load by hand',
    nothing: 'The part has no weight on file.',
    recommendation:
      'Above this weight the part is loaded with a lifting device: loading takes longer on every setup.',
    judged: whole(num(part.weightKg)),
    levels: [
      {
        severity: 'minor',
        limit: ref.variables.pickWeight ?? null,
        exceeds: above,
        says: 'above',
      },
    ],
  });

  const STALE = part.unmeasuredReason ?? 'This analysis is from before the measurement.';
  const measured = part.accessMeasured;
  const pocketDepth = (o: Record<string, unknown>) => size(o).depth;
  const corners = instances(['PocketV2'], (_f, o) =>
    typeof o.corner_radius_mm === 'number' && o.corner_radius_mm >= 0
      ? o.corner_radius_mm
      : null,
  );
  check({
    rule: 'SharpInternalCorner',
    name: 'Pocket internal corners are rounded',
    unit: ' mm radius',
    worst: 'lowest',
    source: 'geometry: a rotating cutter leaves its own radius in an inside corner',
    what: 'pockets have a sharp inside corner',
    nothing: measured ? 'No pocket has an inside corner between its walls.' : STALE,
    nothingPasses: measured,
    recommendation:
      'Add a corner radius (a third of the pocket depth or more), or a relief at the corner. A sharp inside corner cannot be milled: it needs EDM or a broach.',
    judged: corners,
    levels: [{ severity: 'critical', limit: 0.01, exceeds: below, says: 'below' }],
  });
  check({
    rule: 'CornerCutterReach',
    name: 'Pocket depth to corner cutter diameter',
    unit: ' : 1',
    worst: 'highest',
    source: 'variables: easyL2DRatio, maxMillingLToDRatio, difficultL2DRatio',
    what: 'pockets have corners too tight for their depth',
    nothing: measured
      ? 'No pocket has a rounded inside corner with a measured depth.'
      : STALE,
    nothingPasses: measured,
    recommendation:
      'Enlarge the corner radius or make the pocket shallower. The cutter that finishes the corner is no larger than twice the radius and must reach the pocket depth.',
    judged: instances(['PocketV2'], (_f, o) => {
      const r = num(o.corner_radius_mm);
      const depth = pocketDepth(o);
      return r && depth ? depth / (2 * r) : null;
    }),
    levels: [
      {
        severity: 'critical',
        limit: ref.variables.difficultL2DRatio ?? null,
        exceeds: above,
        says: 'above',
      },
      {
        severity: 'major',
        limit: ref.variables.maxMillingLToDRatio ?? null,
        exceeds: above,
        says: 'above',
      },
      {
        severity: 'minor',
        limit: ref.variables.easyL2DRatio ?? null,
        exceeds: above,
        says: 'above',
      },
    ],
  });
  check({
    rule: 'ThinWall',
    name: 'Wall thickness behind features',
    unit: ' mm',
    worst: 'lowest',
    source:
      'tblMachiningMinWall (eMithran baseline: recommended and feasible minimum wall for the material)',
    what: 'features have a thin wall behind them',
    nothing: measured ? 'No feature has a measured wall.' : STALE,
    recommendation:
      'Thicken the wall. A thin wall deflects and chatters under the cutter: it is cut in light passes and may not hold tolerance.',
    judged: measuredWalls(all),
    levels: [
      {
        severity: 'critical',
        limit: ref.minWall?.feasibleMm ?? null,
        exceeds: below,
        says: 'below',
      },
      {
        severity: 'major',
        limit: ref.minWall?.recommendedMm ?? null,
        exceeds: below,
        says: 'below',
      },
    ],
  });

  const access = {
    rule: 'ToolAccess',
    name: 'Tool access and number of setups',
    source: 'variables: perpendicularCountFor3AM, maxOblique4AMSetups',
  };
  const axes = requiredMilledClassFromToolAxes(
    all as Parameters<typeof requiredMilledClassFromToolAxes>[0],
    ref.setupRule,
  );
  if (!ref.setupRule || !measured || axes.required == null) {
    checks.push({
      ...access,
      limit: ref.setupRule
        ? `up to ${ref.setupRule.perpendicularCountFor3AM} perpendicular setups, ${ref.setupRule.maxOblique4AMSetups} oblique`
        : 'not staged',
      status: 'not_evaluated',
      detail: !ref.setupRule
        ? 'The setup rule is not staged.'
        : !measured
          ? STALE
          : 'No feature has a tool axis.',
    });
  } else {
    const limit = `up to ${ref.setupRule.perpendicularCountFor3AM} perpendicular setups and ${ref.setupRule.maxOblique4AMSetups} oblique on a 3 axis mill`;
    const detail = `${axes.principalSetups} perpendicular, ${axes.obliqueSetups} oblique setup${axes.obliqueSetups === 1 ? '' : 's'}`;
    const needs =
      axes.required === '3_axis_mill'
        ? null
        : axes.required === '4_axis_mill'
          ? '4 axis mill'
          : '5 axis mill';
    checks.push({ ...access, limit, status: needs ? 'failed' : 'passed', detail });
    if (needs) {
      const oblique = axes.obliqueSetups > 0 ? obliqueInstances(all, ref.setupRule) : [];
      findings.push({
        rule: 'ToolAccess',
        severity: axes.required === '5_axis_mill' ? 'major' : 'minor',
        label: `The part needs a ${needs}: ${axes.reason}`,
        limit,
        source: access.source,
        recommendation:
          'Bring the features onto fewer directions, square to each other, so the part is finished in fewer setups on a 3 axis mill.',
        featureIds: [...new Set(oblique.map((x) => x.featureId))],
        occurrences: oblique.map((x) => ({
          featureId: x.featureId,
          occurrenceIndex: x.occurrenceIndex,
        })),
        faces: [...new Set(oblique.flatMap((x) => x.faces))],
      });
    }
  }

  findings.sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  for (const f of findings) {
    if (f.featureIds.length === 1 && f.featureIds[0] === 'part') {
      f.featureIds = [];
      f.occurrences = [];
      f.label = `The ${f.label.replace(/^1 of 1 /, '')}`;
    }
  }
  return { findings, checks };
}
