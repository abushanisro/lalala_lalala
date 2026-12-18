import type { MHRRateInput } from '../core/cost-engine';
import type {
  ProcessLineCost,
  FeatureOp,
  PhysicsGap,
  ConfidenceLevel,
} from '../../../dto/cost-breakdown.dto';
import type { GdtCallout } from '../physics/gdt-callouts';
import {
  type InspectionMethod,
  type InspectionRuleRow,
  resolveInspectionRule,
} from '../physics/gdt-severity';
import { resolveSetupMinutes } from '../core/engine-kernel';

interface HoleInspectionCandidate {
  diameterMm?: number;
  toleranceMm?: number;
  isThreaded?: boolean;
  isCritical?: boolean;
}

interface BendInspectionCandidate {
  lengthMm?: number;
  radiusMm?: number;
  angleDeg?: number;
  isCritical?: boolean;
}

type InspectionStrategy = '100pct' | 'first_article' | 'sampling' | 'skip';

export interface InspectionOperationDefaultRow {
  feature: 'hole' | 'bend' | 'thickness' | 'dimension' | 'thread' | 'visual_base';
  method: InspectionMethod;
  cycle_time_sec: number;
  sampling_default: InspectionStrategy | null;
  equipment: string | null;
  source?: string | null;
}

export interface InspectionInput {
  holes: HoleInspectionCandidate[];
  bends: BendInspectionCandidate[];
  sheetThicknessMm: number;
  hasOverallDimensions: boolean;
  threads: Array<{ size: string; count: number }>;
  generalTolerances: string | null;
  toleranceConfidence: number;
  gdtCallouts: GdtCallout[];
  inspectionRules: InspectionRuleRow[];
  operationDefaults: InspectionOperationDefaultRow[];
  inspectionStrategy: InspectionStrategy;
  samplingRate: number;
  batchSize: number;
  rate: MHRRateInput;
  cmmRate?: MHRRateInput;
  qaInspectorRatePerHr: number | null;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
}

export interface InspectionResult {
  processLines: ProcessLineCost[];
  inspectionMethod: InspectionMethod | null;
  featuresInspected: { holes: number; bends: number; threads: number };
  warnings: string[];
}

export interface InspectionPlan {
  skip: boolean;
  method: InspectionMethod;
  holesToInspect: number;
  bendsToInspect: number;
  threadsToInspect: number;
  visualPassBaseSec: number;
  holeCheckSec: number;
  bendCheckSec: number;
  threadGaugeSec: number;
  hasThicknessCheck: boolean;
  thicknessCheckSec: number;
  hasDimensionCheck: boolean;
  dimensionCheckSec: number;
  amortizeDivisor: number;
  featureBreakdown: FeatureOp[];
  rate: MHRRateInput;
  warnings: string[];
  sourceRows: Partial<
    Record<
      InspectionOperationDefaultRow['feature'],
      {
        feature: InspectionOperationDefaultRow['feature'];
        method: InspectionMethod;
        source?: string | null;
      }
    >
  >;
}

export interface InspectionResolvedTime {
  cycleTimeSec?: number;
  calculatorId?: string | null;
  calculatorVersion?: number | null;
  gap?: PhysicsGap | null;
  confidence?: ConfidenceLevel;
}

function toleranceClassImpliesCaliper(generalTolerances: string | null): boolean {
  if (!generalTolerances) return false;
  return /ISO\s*2768[\s\-]*[fm]/i.test(generalTolerances);
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

function methodRank(m: InspectionMethod): number {
  return { visual: 0, caliper: 1, height_gauge: 2, cmm: 3 }[m];
}

export function planInspection(input: InspectionInput): InspectionPlan {
  const warnings: string[] = [];

  if (input.inspectionStrategy === 'skip') {
    warnings.push(
      'Inspection explicitly skipped for this quote — no inspection line included',
    );
    return {
      skip: true,
      method: 'visual',
      holesToInspect: 0,
      bendsToInspect: 0,
      threadsToInspect: 0,
      visualPassBaseSec: 0,
      holeCheckSec: 0,
      bendCheckSec: 0,
      threadGaugeSec: 0,
      hasThicknessCheck: false,
      thicknessCheckSec: 0,
      hasDimensionCheck: false,
      dimensionCheckSec: 0,
      amortizeDivisor: 1,
      featureBreakdown: [],
      rate: input.rate,
      warnings,
      sourceRows: {},
    };
  }

  const sampleCount = (candidates: unknown[]): number => {
    if (candidates.length === 0) return 0;
    switch (input.inspectionStrategy) {
      case '100pct':
      case 'first_article':
        return candidates.length;
      case 'sampling':
      default:
        return Math.max(1, Math.ceil(candidates.length * input.samplingRate));
    }
  };
  const holesToInspect = sampleCount(input.holes);
  const bendsToInspect = sampleCount(input.bends);
  const threadCount = input.threads.reduce((s, t) => s + (t.count ?? 0), 0);
  const threadsToInspect =
    input.inspectionStrategy === '100pct' || input.inspectionStrategy === 'first_article'
      ? threadCount
      : Math.max(threadCount > 0 ? 1 : 0, Math.ceil(threadCount * input.samplingRate));

  const amortizeDivisor =
    input.inspectionStrategy === 'first_article' ? Math.max(input.batchSize, 1) : 1;

  const defaultsByKey = new Map<string, InspectionOperationDefaultRow>();
  for (const row of input.operationDefaults)
    defaultsByKey.set(`${row.feature}:${row.method}`, row);

  let method: InspectionMethod = 'visual';
  if (
    toleranceClassImpliesCaliper(input.generalTolerances) ||
    input.toleranceConfidence >= 0.7
  ) {
    method = 'caliper';
  }

  for (const callout of input.gdtCallouts) {
    const rule = resolveInspectionRule(
      input.inspectionRules,
      callout.type,
      callout.toleranceMm,
    );
    if (methodRank(rule.inspectionMethod) > methodRank(method))
      method = rule.inspectionMethod;
  }
  for (const hole of input.holes) {
    if (hole.toleranceMm != null && hole.toleranceMm > 0 && hole.toleranceMm < 0.05) {
      method = methodRank('cmm') > methodRank(method) ? 'cmm' : method;
    }
  }

  const sourceRows: InspectionPlan['sourceRows'] = {};
  const getSec = (
    feature: InspectionOperationDefaultRow['feature'],
    m: InspectionMethod,
  ): { sec: number; dataFound: boolean } => {
    const row =
      defaultsByKey.get(`${feature}:${m}`) ?? defaultsByKey.get(`${feature}:visual`);
    if (row) {
      sourceRows[feature] = {
        feature: row.feature,
        method: row.method,
        ...(row.source ? { source: row.source } : {}),
      };
      return { sec: row.cycle_time_sec, dataFound: true };
    }
    return { sec: FALLBACK_SEC[feature] ?? 0, dataFound: false };
  };

  const featureBreakdown: FeatureOp[] = [
    { name: `Method: ${method}`, timeSec: 0, featureType: 'inspection_method', count: 1 },
  ];

  let missingSeed = false;
  const resolveSec = (
    feature: InspectionOperationDefaultRow['feature'],
    count: number,
    label: string,
  ): number => {
    if (count <= 0) return 0;
    const { sec, dataFound } = getSec(feature, method);
    if (!dataFound) missingSeed = true;
    featureBreakdown.push({
      name: `${label} (${method})`,
      timeSec: sec,
      featureType: feature,
      count,
    });
    return sec;
  };

  const holeCheckSec = resolveSec('hole', holesToInspect, 'Hole check');
  const bendCheckSec = resolveSec('bend', bendsToInspect, 'Bend check');
  const threadGaugeSec = resolveSec('thread', threadsToInspect, 'Thread gauge check');
  const hasThicknessCheck = input.sheetThicknessMm > 0;
  const thicknessCheckSec = resolveSec(
    'thickness',
    hasThicknessCheck ? 1 : 0,
    'Thickness check',
  );
  const hasDimensionCheck = input.hasOverallDimensions;
  const dimensionCheckSec = resolveSec(
    'dimension',
    hasDimensionCheck ? 1 : 0,
    'Overall dimension check',
  );

  const visualBase = getSec('visual_base', 'visual');
  if (!visualBase.dataFound) missingSeed = true;
  featureBreakdown.push({
    name: 'Visual pass (base)',
    timeSec: visualBase.sec,
    featureType: 'visual_base',
    count: 1,
  });

  if (missingSeed) {
    warnings.push(
      'Inspection cycle-time from fallback estimate — seed inspection_operation_defaults for accurate times',
    );
  }

  const rate: MHRRateInput =
    method === 'cmm'
      ? (input.cmmRate ?? {
          rate: 0,
          source: 'no_db_rate',
          machineClass: 'cmm',
          machineName: null,
          commodityCode: null,
        })
      : input.rate;

  return {
    skip: false,
    method,
    holesToInspect,
    bendsToInspect,
    threadsToInspect,
    visualPassBaseSec: visualBase.sec,
    holeCheckSec,
    bendCheckSec,
    threadGaugeSec,
    hasThicknessCheck,
    thicknessCheckSec,
    hasDimensionCheck,
    dimensionCheckSec,
    amortizeDivisor,
    featureBreakdown,
    rate,
    warnings,
    sourceRows,
  };
}

export function finalizeInspectionLine(
  input: InspectionInput,
  plan: InspectionPlan,
  resolved: InspectionResolvedTime,
): InspectionResult {
  const warnings = [...plan.warnings];

  if (plan.skip) {
    return {
      processLines: [],
      inspectionMethod: null,
      featuresInspected: { holes: 0, bends: 0, threads: 0 },
      warnings,
    };
  }

  let totalSec = 0;
  if (
    typeof resolved.cycleTimeSec === 'number' &&
    Number.isFinite(resolved.cycleTimeSec)
  ) {
    totalSec = resolved.cycleTimeSec;
  } else if (resolved.gap) {
    const gap = resolved.gap;
    warnings.push(
      gap.gapType === 'missing_lookup'
        ? `Inspection cycle time unavailable — ${gap.requiredAction}`
        : `Inspection cycle time unavailable — ${gap.reason}`,
    );
  } else {
    warnings.push(
      'Inspection cycle time unavailable — no calculator result and no reported gap (unexpected; check resolvePhysicsQuantity).',
    );
  }

  const cycleTimeMin = totalSec / 60 / plan.amortizeDivisor;
  const rate = plan.rate;
  if (rate.source === 'no_db_rate') {
    warnings.push(
      plan.method === 'cmm'
        ? 'No CMM MHR rate in DB — inspection process cost is $0 (machine) + labor only; add a row to mhr_records'
        : `${plan.method} inspection has no dedicated machine/resource rate on file — no such class is registered (visual/caliper/height_gauge inspection has no capital-equipment fleet in mhr_records) — costed at labor-only, machine cost is a genuine $0, not a guess`,
    );
  }
  const runCost = r2((totalSec / 3600 / plan.amortizeDivisor) * rate.rate);
  const qairPerHr = input.qaInspectorRatePerHr ?? 0;
  const laborCost = r2((totalSec / 3600 / plan.amortizeDivisor) * qairPerHr);

  let setupMinRaw = 0;
  let setupTimeSource: ProcessLineCost['setupTimeSource'];
  let setupCost = 0;
  if (plan.method === 'cmm') {
    const setupResolution = resolveSetupMinutes({
      process: 'Inspection (CMM)',
      machineSetupTimeHr: rate.setupTimeHr,
      machineName: rate.machineName,
    });
    if (setupResolution.warning) warnings.push(setupResolution.warning);
    setupMinRaw = setupResolution.setupMin;
    setupTimeSource = setupResolution.source;
    setupCost = r2(((setupMinRaw / 60) * rate.rate) / Math.max(input.batchSize, 1));
  }

  const processLines: ProcessLineCost[] = [
    {
      process: 'Inspection',
      ...(input.processIdentity
        ? {
            processGroup: input.processIdentity.processGroup,
            processRoute: input.processIdentity.processRoute,
            operation: input.processIdentity.operation,
          }
        : {}),
      setupTimeMin: setupMinRaw,
      ...(setupTimeSource ? { setupTimeSource } : {}),
      setupCost,
      runCost: r2(runCost + laborCost),
      totalCost: r2(setupCost + runCost + laborCost),
      cycleTimeMin: Math.round(cycleTimeMin * 1000) / 1000,
      hourlyRate: rate.rate,
      rateSource: rate.source,
      machineClass: rate.machineClass,
      machineName: rate.machineName,
      commodityCode: rate.commodityCode,
      labourRate: qairPerHr || null,
      mhrId: rate.mhrRecordId ?? null,
      benchmarkMhrId: rate.benchmarkMhrId ?? null,
      featureBreakdown: plan.featureBreakdown,
      ...(input.gdtCallouts.length > 0 ? { gdtCallouts: input.gdtCallouts } : {}),
      ...(resolved.calculatorId ? { calculatorId: resolved.calculatorId } : {}),
      ...(resolved.calculatorVersion != null
        ? { calculatorVersion: resolved.calculatorVersion }
        : {}),
      ...(resolved.gap ? { physicsGap: resolved.gap } : {}),
      ...(resolved.confidence ? { confidence: resolved.confidence } : {}),
    },
  ];

  return {
    processLines,
    inspectionMethod: plan.method,
    featuresInspected: {
      holes: plan.holesToInspect,
      bends: plan.bendsToInspect,
      threads: plan.threadsToInspect,
    },
    warnings,
  };
}

const FALLBACK_SEC: Record<InspectionOperationDefaultRow['feature'], number> = {
  visual_base: 5,
  hole: 5.76,
  bend: 3.6,
  thickness: 15.12,
  dimension: 5.76,
  thread: 8.64,
};

const FALLBACK_SOURCE: Record<InspectionOperationDefaultRow['feature'], string> = {
  visual_base:
    "no published source found for a visual pass (5 s, migration 423's estimate)",
  hole: 'closest published basis: BasicMOST M16, plug gauge go/no-go, 5.76 s',
  bend: 'BasicMOST M10, profile gauge, 3.60 s',
  thickness: 'BasicMOST M42, micrometer, outside diameter, 15.12 s',
  dimension: 'BasicMOST M16, calipers < 12 in, 5.76 s',
  thread: 'BasicMOST M24, thread gauge go/no-go, 8.64 s',
};

const INSPECTION_TIME_FIELDS: readonly [
  string,
  InspectionOperationDefaultRow['feature'],
  string,
][] = [
  ['Visual Pass Base', 'visual_base', 'visual_base cycle time'],
  ['Hole Check Time', 'hole', 'hole check time'],
  ['Bend Check Time', 'bend', 'bend check time'],
  ['Thread Gauge Time', 'thread', 'thread gauge time'],
  ['Thickness Check Time', 'thickness', 'thickness check time'],
  ['Dimension Check Time', 'dimension', 'dimension check time'],
];

export function inspectionSeedProvenance(
  plan: Pick<InspectionPlan, 'method' | 'sourceRows'>,
): Record<string, string> {
  const times = Object.fromEntries(
    INSPECTION_TIME_FIELDS.map(([field, feature, label]) => {
      const row = plan.sourceRows[feature];
      const which =
        feature === 'visual_base'
          ? `inspection_operation_defaults — ${label}`
          : `inspection_operation_defaults — ${label} for ${row?.method ?? plan.method} method`;
      if (!row)
        return [
          field,
          `${which}: no row on file, the fallback ${FALLBACK_SEC[feature]} s (${FALLBACK_SOURCE[feature]})`,
        ];
      return [field, row.source ? `${which}: ${row.source}` : which];
    }),
  );
  return {
    ...times,
    'Holes to Inspect': 'Real sampling plan — feature count × AQL/strategy fraction',
    'Bends to Inspect': 'Real sampling plan — feature count × AQL/strategy fraction',
    'Threads to Inspect': 'Real sampling plan — feature count × AQL/strategy fraction',
    'Has Thickness Check': 'Real geometry — sheet thickness known',
    'Has Dimension Check': 'Real geometry — overall dimensions known',
  };
}
