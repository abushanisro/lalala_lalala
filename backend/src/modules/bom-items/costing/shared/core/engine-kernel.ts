import type { MHRRateInput } from './cost-engine';
import type {
  LookupResolution,
  LookupTableRow,
  ProcessLineCost,
} from '../../../dto/cost-breakdown.dto';

export function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function noRateFallback(machineClass: string): MHRRateInput {
  return {
    rate: 0,
    source: 'no_db_rate',
    machineClass,
    machineName: null,
    commodityCode: null,
  };
}

// invents a rate: falls through to `generic` whenever `specific` isn't a
export function preferRealRate(
  specific: MHRRateInput,
  generic: MHRRateInput,
): MHRRateInput {
  return specific.source === 'mhr_database' ? specific : generic;
}

export function shouldAddSeparatePressBrakeLine(
  processFamily: 'cutting' | 'forming',
): boolean {
  return processFamily !== 'forming';
}

export interface EMithranTermsArgs {
  mhrPerHr: number;
  dlrPerHr: number;
  qairPerHr: number;
  setupNDL: number;
  cycleNDL: number;
  cycleTimeMin: number;
  setupTimeMin: number;
  inspTimeMin: number;
  samplingRate: number;
  yieldPct: number;
  netMatCost: number;
  netWeightKg: number;
  scrapPricePerKg: number;
}

export interface EMithranTermsResult {
  machineCost: number;
  setupCost: number;
  laborCost: number;
  inspCost: number;
  yieldCost: number;
  total: number;
}

export function eMithranTerms(args: EMithranTermsArgs): EMithranTermsResult {
  const {
    mhrPerHr,
    dlrPerHr,
    qairPerHr,
    setupNDL,
    cycleNDL,
    cycleTimeMin,
    setupTimeMin,
    inspTimeMin,
    samplingRate,
    yieldPct,
    netMatCost,
    netWeightKg,
    scrapPricePerKg,
  } = args;

  const mhrMin = mhrPerHr / 60;
  const dlrMin = dlrPerHr / 60;
  const qairMin = qairPerHr / 60;

  const machineCost = mhrMin * cycleTimeMin;
  const setupCost = (mhrMin + dlrMin * setupNDL) * setupTimeMin;
  const laborCost = dlrMin * cycleNDL * cycleTimeMin;
  const inspCost = qairMin * inspTimeMin * samplingRate;

  const scrapValue = netWeightKg * scrapPricePerKg;
  const yieldBase = Math.max(
    0,
    netMatCost - scrapValue + machineCost + setupCost + laborCost + inspCost,
  );
  const yieldCost = (1 - yieldPct) * yieldBase;

  const total = machineCost + setupCost + laborCost + inspCost + yieldCost;
  return { machineCost, setupCost, laborCost, inspCost, yieldCost, total };
}

type SetupTimeSource =
  'calculator' | 'machine' | 'operation_lookup' | 'workholder' | 'none';

export interface SetupTimeResolution {
  setupMin: number;
  source: SetupTimeSource;
  warning?: string;
}

export function resolveSetupMinutes(args: {
  process: string;
  calculatorSetupMin?: number | null;
  referenceSetupTimeHr?: number | null;
  machineSetupTimeHr?: number | null;
  operationSetupMin?: number | null;
  machineName?: string | null;
}): SetupTimeResolution {
  const {
    process,
    calculatorSetupMin,
    referenceSetupTimeHr,
    machineSetupTimeHr,
    operationSetupMin,
    machineName,
  } = args;

  if (
    typeof calculatorSetupMin === 'number' &&
    Number.isFinite(calculatorSetupMin) &&
    calculatorSetupMin > 0
  ) {
    return { setupMin: calculatorSetupMin, source: 'calculator' };
  }

  if (
    typeof referenceSetupTimeHr === 'number' &&
    Number.isFinite(referenceSetupTimeHr) &&
    referenceSetupTimeHr >= 0
  ) {
    return { setupMin: referenceSetupTimeHr * 60, source: 'machine' };
  }

  if (
    typeof machineSetupTimeHr === 'number' &&
    Number.isFinite(machineSetupTimeHr) &&
    machineSetupTimeHr > 0
  ) {
    return { setupMin: machineSetupTimeHr * 60, source: 'machine' };
  }

  if (
    typeof operationSetupMin === 'number' &&
    Number.isFinite(operationSetupMin) &&
    operationSetupMin > 0
  ) {
    return { setupMin: operationSetupMin, source: 'operation_lookup' };
  }

  return {
    setupMin: 0,
    source: 'none',
    warning:
      `${process}: setup not costed — no calculator setup time, no real per-machine setup_time_hr` +
      `${machineName ? ` for ${machineName}` : ''} in HR Rates, and no sm_lookup_op_setup_time row.`,
  };
}

export interface RouteDataGap {
  process: string;
  machineClass: string;
  reason: string;
  nearestRows?: LookupTableRow[];
}

export interface RouteDataGapLine {
  process: string;
  machineClass?: string | null;
  cycleTimeMin: number;
  setupTimeMin?: number | null;
  rateSource?: string | null;
  totalCost?: number | null;
  physicsGap?:
    | {
        gapType: 'missing_lookup';
        requiredAction: string;
        lookupResolution?: LookupResolution;
      }
    | { gapType: 'unsupported_operation'; reason: string }
    | null
    | undefined;
}

export function formatNearestRowsDisclosure(
  rows: readonly LookupTableRow[] | undefined,
): string {
  if (!rows || rows.length === 0) return '';
  return (
    ' Nearest real rows on file: ' +
    rows
      .map((row) =>
        Object.entries(row.columns)
          .map(([col, val]) => `${col}=${val}`)
          .join(', '),
      )
      .join(' | ') +
    '.'
  );
}

const MIN_PERSISTABLE_CYCLE_SEC = 0.0001;

export function persistableCycleSec(cycleTimeMin: number): number {
  return Math.round(cycleTimeMin * 60 * 10000) / 10000;
}

export function isPerPartCharge(line: { rateSource?: string | null }): boolean {
  return line.rateSource === 'consumable_allowance';
}

export const NO_COST_FEATURE = 'No Cost Feature';

export const NO_COST_FEATURE_CLASS = 'no_cost_feature';

export function isNoCostFeature(line: { rateSource?: string | null }): boolean {
  return line.rateSource === 'no_cost_feature';
}

export function noCostFeatureLine(input: {
  reason: string;
  processGroup: string;
}): ProcessLineCost {
  return {
    process: NO_COST_FEATURE,
    processGroup: input.processGroup,
    processRoute: NO_COST_FEATURE,
    operation: input.reason,
    setupCost: 0,
    runCost: 0,
    totalCost: 0,
    cycleTimeMin: 0,
    setupTimeMin: 0,
    hourlyRate: 0,
    rateSource: 'no_cost_feature',
    machineClass: NO_COST_FEATURE_CLASS,
    machineName: null,
    commodityCode: null,
    labourRate: null,
  };
}

export function lineDataGap(line: RouteDataGapLine): RouteDataGap | null {
  if (isNoCostFeature(line)) return null;
  const cycleTimeSec = persistableCycleSec(line.cycleTimeMin);
  let reason: string | null = null;
  let nearestRows: LookupTableRow[] | undefined;

  if (line.physicsGap) {
    if (line.physicsGap.gapType === 'missing_lookup') {
      reason = line.physicsGap.requiredAction;
      nearestRows = line.physicsGap.lookupResolution?.nearestRows;
    } else {
      reason = line.physicsGap.reason;
    }
  } else if (isPerPartCharge(line)) {
    if (!(line.totalCost != null && line.totalCost > 0)) {
      reason =
        'no per-part charge was resolved for this line, so it cannot be costed or persisted';
    }
  } else if (cycleTimeSec < MIN_PERSISTABLE_CYCLE_SEC) {
    reason =
      'no cycle time was resolved for this operation, so it cannot be costed or persisted';
  } else if (line.setupTimeMin == null) {
    reason =
      'setup time was not resolved, and this system will not persist a substituted one';
  }

  if (reason === null) return null;
  return {
    process: line.process,
    machineClass: line.machineClass ?? '',
    reason,
    ...(nearestRows && nearestRows.length > 0 ? { nearestRows } : {}),
  };
}

export function findRouteDataGaps(lines: readonly RouteDataGapLine[]): RouteDataGap[] {
  return lines.map(lineDataGap).filter((g): g is RouteDataGap => g !== null);
}

export function isRouteDataComplete(lines: readonly RouteDataGapLine[]): boolean {
  return findRouteDataGaps(lines).length === 0;
}

const MISSING_INPUT_REASON: Readonly<Partial<Record<string, string>>> = {
  materialGrade:
    'the part has no material grade (choose one in Material Grade, then Apply)',
  materialRecord:
    'its scenario has not been applied yet (press Apply Scenario: the material and the cost are then committed)',
};

export function unpricedReason(summary: {
  scenarioReady?: boolean;
  missingInputs?: readonly string[];
  warnings?: readonly string[];
}): string | null {
  if (summary.scenarioReady !== false) return null;
  const named = (summary.missingInputs ?? [])
    .map((k) => MISSING_INPUT_REASON[k])
    .find((r) => r !== undefined);
  return named ?? summary.warnings?.[0] ?? 'an input the quote needs is missing';
}

export interface RouteCompatibilityVerdict {
  status: 'compatible' | 'incompatible';
}

export interface RankableRoute {
  routeId: string;
  totalCost: number | null;
  cycleTimes: { totalMin: number };
  capability: { overallCapable: boolean };
  dataComplete: boolean;
  isFeasible: boolean;
  producesBlank?: boolean;
  compatibility?: RouteCompatibilityVerdict | null;
  costPerPartWithTooling?: number | null;
}

export function rankedWithTooling(
  routes: readonly Pick<RankableRoute, 'costPerPartWithTooling'>[],
): boolean {
  return (
    routes.length > 0 && routes.every((r) => typeof r.costPerPartWithTooling === 'number')
  );
}

export function rankingCost(
  route: Pick<RankableRoute, 'totalCost' | 'costPerPartWithTooling'>,
  withTooling: boolean,
): number {
  return withTooling
    ? (route.costPerPartWithTooling as number)
    : (route.totalCost as number);
}

export function recommendableRoutes<T extends RankableRoute>(routes: readonly T[]): T[] {
  return routes.filter(
    (r) =>
      r.capability.overallCapable &&
      r.isFeasible &&
      r.producesBlank !== false &&
      r.compatibility?.status !== 'incompatible' &&
      r.dataComplete &&
      typeof r.totalCost === 'number',
  );
}

export function selectRecommendedRoute<T extends RankableRoute>(
  routes: readonly T[],
): T | null {
  const eligible = recommendableRoutes(routes);
  if (eligible.length === 0) return null;
  const withTooling = rankedWithTooling(eligible);

  return eligible.reduce((best, r) => {
    const a = rankingCost(r, withTooling);
    const b = rankingCost(best, withTooling);
    if (a !== b) return a < b ? r : best;
    if (r.cycleTimes.totalMin !== best.cycleTimes.totalMin) {
      return r.cycleTimes.totalMin < best.cycleTimes.totalMin ? r : best;
    }
    return r.routeId < best.routeId ? r : best;
  });
}

export function routesTakingSecondary(
  routes: readonly { processLines: readonly unknown[] }[],
): (route: { processLines: readonly unknown[] }) => boolean {
  const anyOwn = routes.some((r) => r.processLines.length > 0);
  return (route) => !anyOwn || route.processLines.length > 0;
}

export function selectAppliableRoute<
  T extends RankableRoute & {
    dataGaps?: readonly unknown[] | null;
    processLines?: readonly unknown[] | null;
  },
>(routes: readonly T[]): T | null {
  const empty = (r: T) => Number(r.processLines?.length === 0);
  const fit = (r: T) =>
    Number(
      !(
        r.capability.overallCapable &&
        r.isFeasible &&
        r.producesBlank !== false &&
        r.compatibility?.status !== 'incompatible'
      ),
    );
  const timed = (r: T) =>
    (r.processLines ?? []).some(
      (l) => (l as { camTime?: unknown } | null)?.camTime != null,
    );
  const anyTimed = routes.some(timed);
  const untimed = (r: T) => Number(anyTimed && !timed(r));
  const gaps = (r: T) => r.dataGaps?.length ?? (r.dataComplete ? 0 : 1);
  const cost = (r: T) => (typeof r.totalCost === 'number' ? r.totalCost : Infinity);
  const compare = (a: T, b: T) =>
    empty(a) - empty(b) ||
    fit(a) - fit(b) ||
    untimed(a) - untimed(b) ||
    gaps(a) - gaps(b) ||
    (cost(a) === cost(b) ? 0 : cost(a) - cost(b)) ||
    a.cycleTimes.totalMin - b.cycleTimes.totalMin ||
    (a.routeId < b.routeId ? -1 : a.routeId > b.routeId ? 1 : 0);
  return routes.length === 0
    ? null
    : routes.reduce((best, r) => (compare(r, best) < 0 ? r : best));
}

export function selectQuotedRoute<
  T extends RankableRoute & {
    dataGaps?: readonly unknown[] | null;
    processLines?: readonly unknown[] | null;
  },
>(routes: readonly T[], recommendable: (route: T) => boolean = () => true): T | null {
  return (
    selectRecommendedRoute(routes.filter(recommendable)) ?? selectAppliableRoute(routes)
  );
}

const ROLL_BENDING_CLASSES = new Set([
  'roll_bending_2',
  'roll_bending_3',
  'roll_bending_4',
]);

interface HardToolingVolumeLimits {
  progressiveDie: number | null;
  stageTooling: number | null;
}

export function hardToolingVolumeCapability(
  machineClass: string,
  annualVolume: number | null,
  limits: HardToolingVolumeLimits,
): {
  capable: boolean;
  reason: string | null;
  note: string | null;
  volumeChecked: boolean;
} {
  const entry =
    machineClass === 'progressive_die_press'
      ? { limit: limits.progressiveDie, label: 'progressive die tooling' }
      : machineClass === 'tandem_press'
        ? { limit: limits.stageTooling, label: 'stage tooling' }
        : null;
  if (!entry) return { capable: true, reason: null, note: null, volumeChecked: false };
  if (entry.limit === null) {
    return {
      capable: true,
      reason: null,
      note: `No minimum annual volume on file for ${entry.label} — volume not checked.`,
      volumeChecked: false,
    };
  }
  const limit = entry.limit.toLocaleString();
  if (annualVolume === null) {
    return {
      capable: true,
      reason: null,
      note: `Annual volume not set — cannot check the ${limit}/yr minimum for ${entry.label}.`,
      volumeChecked: false,
    };
  }
  const vol = annualVolume.toLocaleString();
  if (annualVolume >= entry.limit) {
    return {
      capable: true,
      reason: null,
      note: `Economical at this volume — ${vol}/yr meets the ${limit}/yr minimum for ${entry.label}.`,
      volumeChecked: true,
    };
  }
  const reason = `${vol}/yr is below the ${limit}/yr minimum annual volume for ${entry.label} — use a tool-less route at this volume.`;
  return { capable: false, reason, note: reason, volumeChecked: true };
}

export function isAutoRoutable(
  processFamily: 'cutting' | 'forming',
  toolingVolume: { capable: boolean; volumeChecked: boolean },
): boolean {
  return (
    processFamily === 'cutting' || (toolingVolume.volumeChecked && toolingVolume.capable)
  );
}

export function rollBendingGeometryCapability(
  machineClass: string,
  bendCount: number,
  rolledFormCount = 0,
): { capable: true } | { capable: false; reason: string } {
  if (!ROLL_BENDING_CLASSES.has(machineClass)) return { capable: true };

  if (rolledFormCount > 0) return { capable: true };

  if (bendCount <= 0) return { capable: true };
  return {
    capable: false,
    reason:
      `Roll bending imposes one continuous curvature by feeding the blank between rolls, so it cannot ` +
      `produce the ${bendCount} discrete bend${bendCount === 1 ? '' : 's'} extracted from this part, ` +
      `and no rolled form was detected in its geometry. ` +
      `Discrete bends at a specified radius and angle are press-brake work.`,
  };
}

export function drawnShellNeedsDrawing(
  drawnShell: { depthMm: number; openingWidthMm: number } | null,
): string | null {
  if (!drawnShell) return null;
  return (
    `This part is a drawn shell (${drawnShell.depthMm} mm deep, ${drawnShell.openingWidthMm} mm wide opening) ` +
    `— it cannot be produced by cutting a blank and bending it. This route does not include a drawing operation: ` +
    `set its Process to Sheet Metal - Hydroforming to cost it drawn.`
  );
}

export function drawnShellFromFeatures(
  features: readonly Record<string, any>[] | null | undefined,
): { depthMm: number; openingWidthMm: number; developedAreaMm2: number } | null {
  const entry = (features ?? []).find(
    (f) => f.feature_type === 'Form' && f.variant === 'drawn',
  );
  const occ = entry?.occurrences?.[0];
  if (!occ) return null;
  const depthMm = Number(occ.depth_mm);
  const openingWidthMm = Number(occ.opening_width_mm);
  const developedAreaMm2 = Number(occ.developed_area_mm2);
  return [depthMm, openingWidthMm, developedAreaMm2].every(
    (n) => Number.isFinite(n) && n > 0,
  )
    ? { depthMm, openingWidthMm, developedAreaMm2 }
    : null;
}

export function rolledFormNeedsRollBender(
  processFamily: 'cutting' | 'forming',
  machineClass: string,
  rolledFormCount: number,
): string | null {
  if (rolledFormCount <= 0) return null;
  if (ROLL_BENDING_CLASSES.has(machineClass)) return null;
  if (processFamily !== 'cutting') return null;
  return (
    `${rolledFormCount} continuous rolled form${rolledFormCount === 1 ? '' : 's'} detected in this part's ` +
    `geometry (a cylindrical face sweeping past the 180 degrees a press brake can form in one hit). ` +
    `A press brake cannot produce that curvature — this route does not include or price a roll-bending operation.`
  );
}

export function routeProducesBlank(
  machineClass: string,
  blankCapableClasses: ReadonlySet<string> | null,
): boolean {
  if (blankCapableClasses === null) return true;
  return blankCapableClasses.has(machineClass);
}

export type CutFeatureType = 'SimpleHole' | 'ComplexHole';
export const CUT_FEATURE_TYPES: readonly CutFeatureType[] = ['SimpleHole', 'ComplexHole'];

export function requiredCutFeatures(
  features:
    ReadonlyArray<{ feature_type?: string; occurrences?: unknown[] }> | null | undefined,
): CutFeatureType[] {
  const present = new Set(
    (features ?? [])
      .filter((f) => (f.occurrences?.length ?? 0) > 0)
      .map((f) => f.feature_type),
  );
  return CUT_FEATURE_TYPES.filter((t) => present.has(t));
}

export function cuttingFeatureCoverage(
  machineClass: string,
  required: readonly CutFeatureType[],
  coverage: ReadonlyMap<string, ReadonlySet<string>> | null,
): { capable: true } | { capable: false; missing: CutFeatureType[]; reason: string } {
  const catalogued = coverage?.get(machineClass);
  if (!catalogued) return { capable: true };
  const missing = required.filter((t) => !catalogued.has(t));
  if (missing.length === 0) return { capable: true };
  return {
    capable: false,
    missing,
    reason: `This process is catalogued for ${[...catalogued].sort().join(', ')} only, but the part has ${missing.join(' and ')} that it cannot produce, so the route does not make this part.`,
  };
}
