import {
  catalogPairs,
  type CatalogOperation,
} from '../../sheet-metal/operation/catalog-operation-resolver';
import type { FeatureRules } from '../plastic-reference';

export interface PlasticFeature {
  id: string;
  feature_type: string;
  variant: string | null;
  diameter_mm?: number | null;
  attributes?: {
    angle_to_pull_deg?: number | null;
    steps?: ReadonlyArray<{ diameter_mm: number }>;
    faces?: number;
    count?: number;
    slide_alternative?: boolean;
    exceeds_max_action_length?: boolean;
    exceeds_max_stroke?: boolean;
    width_mm?: number;
    stroke_mm?: number;
    size_class?: string;
    member_ids?: ReadonlyArray<string>;
    ribs?: ReadonlyArray<{ height_mm: number; length_mm: number; thickness_mm: number }>;
    heights_mm?: ReadonlyArray<number>;
    internal_cutouts?: number;
    length_mm?: number;
  } | null;
  occurrences: ReadonlyArray<{ face_ids?: ReadonlyArray<number> | null }>;
}

const HOLE_TYPES: ReadonlySet<string> = new Set(['SimpleHole', 'MultiStepHole']);
const VOID_TYPES: ReadonlySet<string> = new Set(['Void', 'ComboVoid']);
const FLASH_TRIMMING = 'Manual Flash Trimming';
const AS_MOLDED = 'As Molded';
const NO_COST = 'No Cost Feature';

const endsWith = (candidates: readonly string[], suffix: string): string | undefined =>
  candidates.find((op) => op.endsWith(suffix));

export function resolvePlasticCatalogOperations(input: {
  catalogRaw: readonly string[];
  features: readonly PlasticFeature[];
  rules: FeatureRules | null;
}): CatalogOperation[] {
  const { catalogRaw, features } = input;
  const rules = input.rules ?? {
    maxNoCoreInsertDiameterMm: null,
    slideEpsilonDeg: null,
    lifterEpsilonDeg: null,
    autoManualFlashTrimming: null,
  };

  const byType = new Map<string, Set<string>>();
  const add = (pair: { operation: string; featureType: string }) =>
    (
      byType.get(pair.featureType) ??
      byType.set(pair.featureType, new Set()).get(pair.featureType)!
    ).add(pair.operation);
  for (const raw of catalogRaw) {
    const [top, inner] = catalogPairs(raw);
    if (!top) continue;
    add(top);
    if (top.featureType === 'Stage' && inner) add(inner);
  }
  const formedBy = new Map<string, { id: string; type: string }>();
  for (const f of features) {
    if (
      (f.feature_type === 'SlideBundle' || f.feature_type === 'LifterBundle') &&
      byType.has(f.feature_type)
    ) {
      for (const m of f.attributes?.member_ids ?? [])
        formedBy.set(m, { id: f.id, type: f.feature_type });
    }
  }
  const sideActions = byType.has('LifterBundle') || byType.has('SlideBundle');

  const results: CatalogOperation[] = [];
  for (const f of features) {
    const all = byType.get(f.feature_type);
    if (!all) continue;
    const candidates = [...all].filter((op) => op !== NO_COST).sort();
    if (candidates.length === 0) continue;

    const decided =
      HOLE_TYPES.has(f.feature_type) || VOID_TYPES.has(f.feature_type)
        ? decideHole(f, candidates, rules, {
            formedBy: formedBy.get(f.id) ?? null,
            sideActions,
          })
        : f.feature_type === 'SlideBundle' || f.feature_type === 'LifterBundle'
          ? decideBundle(f, candidates, byType)
          : f.feature_type === 'PartingLine'
            ? decideParting(f, candidates, rules)
            : decideMolded(candidates);
    const diameter = f.diameter_mm ?? null;
    results.push({
      operations: decided.operations,
      featureType: f.feature_type,
      variant: f.variant ?? '',
      diameterMm: diameter,
      count:
        f.attributes?.faces ?? f.attributes?.count ?? Math.max(1, f.occurrences.length),
      featureIds: [f.id],
      status: decided.status,
      children: [],
      ...(decided.reason ? { reason: decided.reason } : {}),
    });
  }
  return groupAlike(results).sort(
    (a, b) =>
      a.featureType.localeCompare(b.featureType) ||
      (a.diameterMm ?? 0) - (b.diameterMm ?? 0),
  );
}

function groupAlike(results: readonly CatalogOperation[]): CatalogOperation[] {
  const groups = new Map<string, CatalogOperation>();
  for (const r of results) {
    const key = [
      r.featureType,
      r.variant,
      r.diameterMm == null ? '' : r.diameterMm.toFixed(1),
      r.status,
      r.operations.join('|'),
      r.reason ?? '',
    ].join('//');
    const g = groups.get(key);
    if (g && g.children.length === 0 && r.children.length === 0) {
      g.count += r.count;
      g.featureIds = [...g.featureIds, ...r.featureIds];
    } else if (!g) {
      groups.set(key, { ...r, featureIds: [...r.featureIds] });
    } else {
      groups.set(`${key}//${groups.size}`, r);
    }
  }
  return [...groups.values()];
}

type Decision = {
  operations: string[];
  status: CatalogOperation['status'];
  reason?: string;
};

function decideMolded(candidates: readonly string[]): Decision {
  return candidates.includes(AS_MOLDED)
    ? { operations: [AS_MOLDED], status: 'resolved' }
    : {
        operations: [...candidates],
        status: candidates.length === 1 ? 'resolved' : 'undecided',
        reason:
          'The catalog has no As Molded operation for this feature on this process.',
      };
}

export const ALONG_PULL_MAX_DEG = 5;

function decideHole(
  f: PlasticFeature,
  candidates: readonly string[],
  rules: FeatureRules,
  side: { formedBy: { id: string; type: string } | null; sideActions: boolean } = {
    formedBy: null,
    sideActions: false,
  },
): Decision {
  const angle = f.attributes?.angle_to_pull_deg ?? null;
  const isHole = HOLE_TYPES.has(f.feature_type);
  const undecided = (reason: string): Decision => ({
    operations: [...candidates],
    status: 'undecided',
    reason,
  });
  if (angle == null) {
    return undecided(
      isHole
        ? "The hole's direction against the pull is not known."
        : 'No axis the engine tested sees this region (it is enclosed or covered every way), so there is no direction a core could be pulled along: not decided.',
    );
  }

  if (angle <= ALONG_PULL_MAX_DEG) {
    return candidates.includes(AS_MOLDED)
      ? {
          operations: [AS_MOLDED],
          status: 'resolved',
          reason: `Axis ${angle.toFixed(1)}° from the pull: formed by the mold halves.`,
        }
      : undecided('The catalog has no As Molded operation for holes on this process.');
  }

  const noCore = endsWith(candidates, 'NoCore');
  const sideCore = endsWith(candidates, 'SideCore');
  const lifter = endsWith(candidates, 'Lifter');
  const widest = !isHole
    ? Number.POSITIVE_INFINITY
    : Math.max(
        f.diameter_mm ?? 0,
        ...(f.attributes?.steps ?? []).map((s) => s.diameter_mm),
      );
  const size = isHole ? `Ø${widest} mm` : 'The region';
  const limit = rules.maxNoCoreInsertDiameterMm;
  const what = HOLE_TYPES.has(f.feature_type) ? 'hole' : 'region';
  const why = `The ${what}'s axis is ${angle.toFixed(1)}° from the pull, so the mold halves cannot form it`;
  if (!noCore && !sideCore && !lifter) {
    if (side.formedBy)
      return {
        operations: [],
        status: 'resolved',
        reason: `${why}: formed by its ${side.formedBy.type} (${side.formedBy.id}).`,
      };
    if (side.sideActions)
      return {
        operations: [],
        status: 'undecided',
        reason: `${why}; this process forms it with one of its stage's lifters or slides, which one is not decided from the CAD.`,
      };
    const others = candidates.filter((op) => op !== AS_MOLDED);
    if (others.length === 0)
      return {
        operations: [],
        status: 'infeasible',
        reason: `${why}, and this process's catalog has no core, lifter or insert operation for it.`,
      };
    return {
      operations: others,
      status: 'undecided',
      reason: `${why}; this process's catalog offers only ${others.join(', ')} for it, and whether that applies is not decided from the CAD.`,
    };
  }
  if (isHole && limit != null && noCore && widest > 0 && widest <= limit) {
    return {
      operations: [noCore],
      status: 'resolved',
      reason: `${why}; ${size} is within maxNoCoreInsertDiameter (${limit} mm): made with an insert, no core.`,
    };
  }
  if (isHole && limit == null && noCore)
    return undecided(
      `${why}; maxNoCoreInsertDiameter is not staged, so an insert cannot be told from a core.`,
    );

  const fromSquare = 90 - angle;
  const slideEps = rules.slideEpsilonDeg;
  const lifterEps = rules.lifterEpsilonDeg;
  if (sideCore && slideEps == null)
    return undecided(
      `${why}; drawDirectionOrthogonalEpsilonForSlides is not staged, so a side core cannot be ruled in or out.`,
    );
  if (lifter && lifterEps == null)
    return undecided(
      `${why}; drawDirectionOrthogonalEpsilonForLifters is not staged, so a lifter cannot be ruled in or out.`,
    );
  const fits: string[] = [];
  if (sideCore && slideEps != null && fromSquare <= slideEps) fits.push(sideCore);
  if (lifter && lifterEps != null && fromSquare <= lifterEps) fits.push(lifter);
  if (fits.length === 0) {
    const reach = [
      sideCore && `a side core (within ${slideEps}° of square)`,
      lifter && `a lifter (within ${lifterEps}°)`,
    ]
      .filter(Boolean)
      .join(' or ');
    return {
      operations: candidates.filter((op) => op !== AS_MOLDED),
      status: 'undecided',
      reason: `${why}, and it is ${fromSquare.toFixed(1)}° from square to the pull, outside what ${reach} serves: it is oblique and would need an angled core, which is not decided here.`,
    };
  }
  return {
    operations: fits.sort(),
    status: fits.length === 1 ? 'resolved' : 'undecided',
    reason:
      fits.length === 1
        ? `${why}; ${size} is above maxNoCoreInsertDiameter (${limit} mm) and ${fromSquare.toFixed(1)}° from square to the pull: ${fits[0]}.`
        : `${why}; ${size} needs a core and the axis is ${fromSquare.toFixed(1)}° from square to the pull, so a side core or a lifter serves it. Which one depends on the clearance beside the part in the tool, which is not assessed yet.`,
  };
}

function decideBundle(
  f: PlasticFeature,
  candidates: readonly string[],
  byType: ReadonlyMap<string, ReadonlySet<string>>,
): Decision {
  const own = candidates.filter((op) => op !== AS_MOLDED);
  const a = f.attributes ?? {};
  const members = a.count ?? 1;
  const limits = [
    a.exceeds_max_action_length ? `${a.width_mm} mm wide, over maxActionLength` : null,
    a.exceeds_max_stroke ? `${a.stroke_mm} mm deep, over maxCorePullStrokeLength` : null,
  ].filter((x): x is string => !!x);
  if (limits.length > 0) {
    return {
      operations: own,
      status: 'undecided',
      reason: `This bundle of ${members} is ${limits.join(' and ')}: it would have to be split across more than one action, which is not decided here.`,
    };
  }
  if (f.feature_type === 'LifterBundle' && a.slide_alternative) {
    const slides = [...(byType.get('SlideBundle') ?? [])].filter(
      (op) => op !== AS_MOLDED && op !== NO_COST,
    );
    if (slides.length > 0) {
      return {
        operations: [...own, ...slides].sort(),
        status: 'undecided',
        reason: `A bundle of ${members} square enough to the pull for a lifter, which a slide can serve too. Which one depends on the clearance beside the part in the tool, which is not assessed yet.`,
      };
    }
  }
  return own.length === 1
    ? {
        operations: own,
        status: 'resolved',
        reason: `A bundle of ${members} side action${members === 1 ? '' : 's'} sharing one axis.`,
      }
    : {
        operations: own,
        status: 'undecided',
        reason: 'The catalog lists more than one operation for this bundle.',
      };
}

function decideParting(
  f: PlasticFeature,
  candidates: readonly string[],
  rules: FeatureRules,
): Decision {
  const trimming = candidates.find((op) => op === FLASH_TRIMMING);
  if (!trimming)
    return {
      operations: [...candidates],
      status: 'undecided',
      reason:
        'The catalog has no manual flash trimming operation for the parting line on this process.',
    };
  if (rules.autoManualFlashTrimming == null)
    return {
      operations: [trimming],
      status: 'undecided',
      reason:
        'cmAutoIncludeManualFlashTrimming is not staged: whether flash trimming is included is not decided.',
    };
  const cutouts = f.attributes?.internal_cutouts ?? 0;
  if (rules.autoManualFlashTrimming && cutouts === 0) {
    return {
      operations: [trimming],
      status: 'resolved',
      reason:
        'Included by default (cmAutoIncludeManualFlashTrimming) for a part with no internal cutouts.',
    };
  }
  return {
    operations: [trimming],
    status: 'undecided',
    reason: rules.autoManualFlashTrimming
      ? `The default inclusion of flash trimming is for parts with no internal cutouts; this one has ${cutouts} through hole${cutouts === 1 ? '' : 's'}, so it is not decided here.`
      : 'cmAutoIncludeManualFlashTrimming is off: flash trimming is not included by default.',
  };
}
