import { partSetups, type SetupAxisRule } from '../machining/setup-axis-rule';

export type GuidanceSeverity = 'critical' | 'major' | 'minor';

export interface ReviewItem {
  label: string;
  detail: string | null;
  severity: GuidanceSeverity | null;
  occurrences: Array<{ featureId: string; occurrenceIndex: number }>;
  faces: number[];
}

export interface RangedValue {
  value: number | null;
  min: number | null;
  max: number | null;
}

export type GuidanceGap =
  | 'costDrivers'
  | 'materialRange'
  | 'materialValue'
  | 'thicknessMeasured'
  | 'thicknessRecommendedMin'
  | 'thicknessRecommendedMax'
  | 'lifters'
  | 'cores'
  | 'routing'
  | 'machiningScrap'
  | 'machinedFeatures'
  | 'tolerances'
  | 'drivingMachining'
  | 'drivingFinishing'
  | 'setups'
  | 'nonStandardTools';

export interface DesignGuidance {
  family: string;
  processGroup: string | null;
  costDrivers: { count: number | null; items: ReviewItem[] };
  material: {
    name: string | null;
    currency: string;
    costPerCm3: RangedValue;
    massKg: RangedValue;
    comparedWith: number;
    comparedGroups: string[];
  };
  thickness: {
    recommendedMinMm: number | null;
    recommendedMaxMm: number | null;
    partMinMm: number | null;
    partMaxMm: number | null;
    maxMinRatio: number | null;
    source: string | null;
    items: ReviewItem[];
  };
  moldTooling: {
    slides: number | null;
    lifters: number | null;
    cores: number | null;
    items: ReviewItem[];
  } | null;
  machining: {
    routing: string | null;
    scrapPct: number | null;
    machinedFeatures: number | null;
    items: ReviewItem[];
  } | null;
  tolerances: {
    withTolerances: number | null;
    drivingMachining: number | null;
    drivingFinishing: number | null;
    items: ReviewItem[];
    machiningItems: ReviewItem[];
    finishingItems: ReviewItem[];
    heldByOperations: number | null;
    heldItems: ReviewItem[];
    needsReview: number | null;
    reviewItems: ReviewItem[];
  };
  setups: {
    count: number | null;
    perpendicular: number | null;
    oblique: number | null;
    fewFeatureSetups: number | null;
    fewFeatureLimit: number;
    items: ReviewItem[];
  } | null;
  holesAndFillets: {
    holeDiametersMm: number[];
    filletRadiiMm: number[];
    nonStandardTools: number | null;
    holeItems: ReviewItem[];
    filletItems: ReviewItem[];
    nonStandardItems: ReviewItem[];
  } | null;
  notModelled: Partial<Record<GuidanceGap, string>>;
}

export interface GuidanceFeature {
  id: string;
  feature_type: string;
  variant?: string | null;
  diameter_mm?: number | null;
  occurrences?: Array<{
    face_ids?: number[];
    tool_axis?: number[] | null;
    tool_axis_bidirectional?: boolean | null;
    radius_mm?: number | null;
    min_wall_mm?: number | null;
  }>;
  inScope?: boolean[];
}

export interface DesignGuidanceInput {
  family: string;
  processGroup: string | null;
  features: readonly GuidanceFeature[];
  machined: boolean;
  findings: ReviewItem[] | null;
  findingsReason: string | null;
  material: {
    name: string | null;
    currency: string;
    row: { pricePerKg: number | null; densityKgM3: number | null } | null;
    volumeMm3: number | null;
    comparables: ReadonlyArray<{ pricePerKg: number | null; densityKgM3: number | null }>;
    comparedGroups: string[];
  };
  thickness: {
    partMinMm: number | null;
    partMaxMm: number | null;
    recommendedMinMm: number | null;
    recommendedMaxMm: number | null;
    source: string | null;
    reasons: Partial<Record<'measured' | 'min' | 'max', string>>;
    items: ReviewItem[];
  };
  moldTooling: {
    slides: number | null;
    lifters: number | null;
    cores: number | null;
    liftersReason?: string;
    coresReason?: string;
    items: ReviewItem[];
  } | null;
  routing: string[] | null;
  utilizationPct: number | null;
  secondaryMachining: {
    items: ReviewItem[];
    finishingItems: ReviewItem[];
    heldItems: ReviewItem[];
  } | null;
  secondaryMachiningReason: string | null;
  toleranced: ReviewItem[] | null;
  toleranceReview: ReviewItem[] | null;
  setupRule: SetupAxisRule | null;
  nonStandardHoles: ReviewItem | null | 'none';
}

export const FEW_FEATURE_SETUP_LIMIT = 5;

const HOLE_TYPES = new Set(['SimpleHole', 'MultiStepHole']);
const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
const distinct = (values: number[]) =>
  [...new Set(values.map((v) => round(v, 2)))].sort((a, b) => a - b);

function ranged(value: number | null, others: number[], digits: number): RangedValue {
  const all = others.filter((v) => Number.isFinite(v) && v > 0);
  return {
    value: value != null ? round(value, digits) : null,
    min: all.length ? round(Math.min(...all), digits) : null,
    max: all.length ? round(Math.max(...all), digits) : null,
  };
}

const inScope = (f: GuidanceFeature, i: number) => f.inScope?.[i] !== false;
const occurrencesOf = (f: GuidanceFeature) =>
  (f.occurrences ?? []).flatMap((_, occurrenceIndex) =>
    inScope(f, occurrenceIndex) ? [{ featureId: f.id, occurrenceIndex }] : [],
  );
const facesOf = (f: GuidanceFeature) =>
  (f.occurrences ?? []).flatMap((o, i) => (inScope(f, i) ? (o.face_ids ?? []) : []));
const countOf = (f: GuidanceFeature) => occurrencesOf(f).length;

const axisLabel = (a: readonly number[]) => {
  const names = ['X', 'Y', 'Z'];
  const i = a.findIndex((c) => Math.abs(Math.abs(c) - 1) < 1e-3);
  return i >= 0
    ? `${a[i]! > 0 ? '+' : '-'}${names[i]}`
    : `(${a.map((c) => round(c, 2)).join(', ')})`;
};

export function buildDesignGuidance(input: DesignGuidanceInput): DesignGuidance {
  const { material, thickness } = input;
  const notModelled: DesignGuidance['notModelled'] = {};
  const needed = new Set(
    (input.secondaryMachining?.items ?? []).flatMap((i) =>
      i.occurrences.map((o) => `${o.featureId}:${o.occurrenceIndex}`),
    ),
  );
  const features: GuidanceFeature[] = input.machined
    ? [...input.features]
    : input.features
        .map((f) => ({
          ...f,
          occurrences: (f.occurrences ?? []).map((o, i) =>
            needed.has(`${f.id}:${i}`) ? o : null,
          ),
        }))
        .filter((f) => f.occurrences.some((o) => o != null))
        .map((f) => ({
          ...f,
          occurrences: f.occurrences.map((o) => o ?? {}),
          inScope: f.occurrences.map((o) => o != null),
        }));
  const hasFeatures = features.length > 0;

  if (input.findings == null)
    notModelled.costDrivers =
      input.findingsReason ?? "The part's process has no design check on file.";

  const perCm3 = (r: { pricePerKg: number | null; densityKgM3: number | null }) =>
    positive(r.pricePerKg) != null && positive(r.densityKgM3) != null
      ? (r.pricePerKg! * r.densityKgM3!) / 1e6
      : null;
  const volumeMm3 = positive(material.volumeMm3);
  const massOf = (densityKgM3: number | null) =>
    volumeMm3 != null && positive(densityKgM3) != null
      ? (volumeMm3 * densityKgM3!) / 1e9
      : null;
  const costs = material.comparables.flatMap((r) => {
    const c = perCm3(r);
    return c != null ? [c] : [];
  });
  const masses = material.comparables.flatMap((r) => {
    const m = massOf(r.densityKgM3);
    return m != null ? [m] : [];
  });
  if (material.comparables.length === 0)
    notModelled.materialRange = `No library material is linked to ${input.processGroup ?? "the part's process"}: there is nothing to compare with.`;
  if (!material.row)
    notModelled.materialValue = material.name
      ? `"${material.name}" is not one row of the material library: its price and density are not read.`
      : 'The part has no material.';

  const partMin = positive(thickness.partMinMm);
  const partMax = positive(thickness.partMaxMm);
  if (partMin == null || partMax == null)
    notModelled.thicknessMeasured =
      thickness.reasons.measured ?? 'The analysis did not measure the wall thickness.';
  if (thickness.recommendedMinMm == null)
    notModelled.thicknessRecommendedMin =
      thickness.reasons.min ?? 'No minimum wall is staged for this process and material.';
  if (thickness.recommendedMaxMm == null)
    notModelled.thicknessRecommendedMax =
      thickness.reasons.max ?? 'No maximum wall is staged for this process and material.';

  if (input.moldTooling) {
    if (input.moldTooling.lifters == null)
      notModelled.lifters =
        input.moldTooling.liftersReason ?? 'Lifters are not counted for this process.';
    if (input.moldTooling.cores == null)
      notModelled.cores =
        input.moldTooling.coresReason ?? 'Cores are not counted for this process.';
  }

  const anyMachining =
    input.machined || (input.secondaryMachining?.items.length ?? 0) > 0;
  let machining: DesignGuidance['machining'] = null;
  if (anyMachining) {
    const machinedItems: ReviewItem[] = input.machined
      ? features.map((f) => ({
          label: `${f.feature_type}${f.variant && f.variant !== 'default' ? ` (${f.variant})` : ''} × ${countOf(f)}`,
          detail: null,
          severity: null,
          occurrences: occurrencesOf(f),
          faces: facesOf(f),
        }))
      : (input.secondaryMachining?.items ?? []);
    const machinedFeatures = input.machined
      ? features.reduce((n, f) => n + countOf(f), 0)
      : input.secondaryMachining
        ? input.secondaryMachining.items.length
        : null;
    if (machinedFeatures == null)
      notModelled.machinedFeatures =
        input.secondaryMachiningReason ??
        'Which features need machining after the primary process was not assessed.';
    if (input.routing == null)
      notModelled.routing =
        'No cost is applied: apply the scenario to record the routing.';
    else if (input.routing.length === 0)
      notModelled.routing = 'The applied cost has no machining operation.';
    const scrapPct =
      input.machined && input.utilizationPct != null
        ? round(100 - input.utilizationPct, 1)
        : null;
    if (scrapPct == null) {
      notModelled.machiningScrap = input.machined
        ? 'No cost is applied: the stock, and so the share of it cut away, is recorded when the scenario is applied.'
        : 'The material cut away by machining after the primary process is not recorded as a share of the part.';
    }
    machining = {
      routing:
        input.routing && input.routing.length > 0 ? input.routing.join(' → ') : null,
      scrapPct,
      machinedFeatures,
      items: machinedItems,
    };
  }

  if (input.toleranced == null)
    notModelled.tolerances =
      'The tolerance requirements of the features could not be read.';
  if (input.secondaryMachining == null) {
    const why =
      input.secondaryMachiningReason ??
      'Which tolerances the operations cannot hold was not assessed.';
    notModelled.drivingMachining = why;
    notModelled.drivingFinishing = why;
  }

  let setups: DesignGuidance['setups'] = null;
  if (hasFeatures) {
    if (!input.setupRule) {
      notModelled.setups =
        'The setup-axis variables of the machining reference are not staged.';
      setups = {
        count: null,
        perpendicular: null,
        oblique: null,
        fewFeatureSetups: null,
        fewFeatureLimit: FEW_FEATURE_SETUP_LIMIT,
        items: [],
      };
    } else {
      const list = partSetups(features, input.setupRule);
      if (list.length === 0) {
        notModelled.setups =
          'The analysis carries no tool axis for the features, so the setups are not derived.';
        setups = {
          count: null,
          perpendicular: null,
          oblique: null,
          fewFeatureSetups: null,
          fewFeatureLimit: FEW_FEATURE_SETUP_LIMIT,
          items: [],
        };
      } else {
        const byId = new Map(features.map((f) => [f.id, f]));
        const items = list.map((s, i): ReviewItem => {
          const members = s.members.flatMap((m) =>
            m.featureId
              ? [{ featureId: m.featureId, occurrenceIndex: m.occurrenceIndex }]
              : [],
          );
          return {
            label: `Setup ${i + 1}: ${axisLabel(s.axis)} · ${s.members.length} feature${s.members.length === 1 ? '' : 's'}`,
            detail: s.principal
              ? 'Perpendicular setup'
              : "Oblique setup: not square to the part's main directions",
            severity: s.principal ? null : 'major',
            occurrences: members,
            faces: members.flatMap(
              (m) =>
                byId.get(m.featureId)?.occurrences?.[m.occurrenceIndex]?.face_ids ?? [],
            ),
          };
        });
        const perpendicular = list.filter((s) => s.principal).length;
        setups = {
          count: list.length,
          perpendicular,
          oblique: list.length - perpendicular,
          fewFeatureSetups: list.filter((s) => s.members.length < FEW_FEATURE_SETUP_LIMIT)
            .length,
          fewFeatureLimit: FEW_FEATURE_SETUP_LIMIT,
          items,
        };
      }
    }
  }

  let holesAndFillets: DesignGuidance['holesAndFillets'] = null;
  if (hasFeatures) {
    const holes = features.filter(
      (f) => HOLE_TYPES.has(f.feature_type) && positive(f.diameter_mm) != null,
    );
    const holeDiametersMm = distinct(holes.map((f) => f.diameter_mm!));
    const holeItems = holeDiametersMm.map((d): ReviewItem => {
      const group = holes.filter((f) => round(f.diameter_mm!, 2) === d);
      const n = group.reduce((s, f) => s + countOf(f), 0);
      return {
        label: `Ø${d} mm × ${n}`,
        detail: null,
        severity: null,
        occurrences: group.flatMap(occurrencesOf),
        faces: group.flatMap(facesOf),
      };
    });
    const rounds = features
      .filter((f) => f.feature_type === 'Edge' && f.variant === 'round')
      .flatMap((f) =>
        (f.occurrences ?? []).flatMap((o, occurrenceIndex) =>
          inScope(f, occurrenceIndex) && positive(o.radius_mm) != null
            ? [
                {
                  r: round(o.radius_mm!, 2),
                  ref: { featureId: f.id, occurrenceIndex },
                  faces: o.face_ids ?? [],
                },
              ]
            : [],
        ),
      );
    const filletRadiiMm = distinct(rounds.map((x) => x.r));
    const filletItems = filletRadiiMm.map((r): ReviewItem => {
      const group = rounds.filter((x) => x.r === r);
      return {
        label: `R${r} mm × ${group.length}`,
        detail: null,
        severity: null,
        occurrences: group.map((x) => x.ref),
        faces: group.flatMap((x) => x.faces),
      };
    });
    let nonStandardTools: number | null = null;
    let nonStandardItems: ReviewItem[] = [];
    if (input.nonStandardHoles == null)
      notModelled.nonStandardTools =
        'The standard drill chart check did not run on this part.';
    else if (input.nonStandardHoles === 'none') nonStandardTools = 0;
    else {
      const ids = new Set(input.nonStandardHoles.occurrences.map((o) => o.featureId));
      nonStandardTools = distinct(
        holes.filter((f) => ids.has(f.id)).map((f) => f.diameter_mm!),
      ).length;
      nonStandardItems = [input.nonStandardHoles];
    }
    holesAndFillets = {
      holeDiametersMm,
      filletRadiiMm,
      nonStandardTools,
      holeItems,
      filletItems,
      nonStandardItems,
    };
  }

  const ownCost = material.row ? perCm3(material.row) : null;
  const ownMass = material.row ? massOf(material.row.densityKgM3) : null;
  return {
    family: input.family,
    processGroup: input.processGroup,
    costDrivers: {
      count: input.findings ? input.findings.length : null,
      items: input.findings ?? [],
    },
    material: {
      name: material.name,
      currency: material.currency,
      costPerCm3: ranged(ownCost, costs, 4),
      massKg: ranged(ownMass, masses, 4),
      comparedWith: material.comparables.length,
      comparedGroups: material.comparedGroups,
    },
    thickness: {
      recommendedMinMm: thickness.recommendedMinMm,
      recommendedMaxMm: thickness.recommendedMaxMm,
      partMinMm: partMin != null ? round(partMin, 3) : null,
      partMaxMm: partMax != null ? round(partMax, 3) : null,
      maxMinRatio:
        partMin != null && partMax != null ? round(partMax / partMin, 3) : null,
      source: thickness.source,
      items: thickness.items,
    },
    moldTooling: input.moldTooling
      ? {
          slides: input.moldTooling.slides,
          lifters: input.moldTooling.lifters,
          cores: input.moldTooling.cores,
          items: input.moldTooling.items,
        }
      : null,
    machining,
    tolerances: {
      withTolerances: input.toleranced ? input.toleranced.length : null,
      drivingMachining: input.secondaryMachining
        ? input.secondaryMachining.items.length
        : null,
      drivingFinishing: input.secondaryMachining
        ? input.secondaryMachining.finishingItems.length
        : null,
      items: input.toleranced ?? [],
      machiningItems: input.secondaryMachining?.items ?? [],
      finishingItems: input.secondaryMachining?.finishingItems ?? [],
      heldByOperations: input.secondaryMachining
        ? input.secondaryMachining.heldItems.length
        : null,
      heldItems: input.secondaryMachining?.heldItems ?? [],
      needsReview: input.toleranceReview ? input.toleranceReview.length : null,
      reviewItems: input.toleranceReview ?? [],
    },
    setups,
    holesAndFillets,
    notModelled,
  };
}
