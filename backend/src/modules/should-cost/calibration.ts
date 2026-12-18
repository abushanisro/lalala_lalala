export const MIN_SAMPLES = 5;
export const MIN_ORGANIZATIONS = 2;
export const RIDGE_ALPHA = 1.0;
export const MAX_MULTIPLIER = 2.0;
export const MIN_MULTIPLIER = 0.5;

export interface CalibrationPolicy {
  minSamples: number;
  minOrganizations: number;
}

export const DEFAULT_POLICY: CalibrationPolicy = {
  minSamples: MIN_SAMPLES,
  minOrganizations: MIN_ORGANIZATIONS,
};

export interface CalibrationPair {
  actualId: string;
  actualTotalCostUsd: number | string | null;
  predictedTotalCostUsd: number | string | null;
  processFamily: string | null;
  location: string | null;
  organizationId: string | null;
  consumed: boolean;
}

export interface CellCalibration {
  processFamily: string;
  location: string;
  sampleCount: number;
  organizationCount: number;
  multiplier: number | null;
  rawMultiplier: number | null;
  baselineMultiplier: number | null;
  consumedActualIds: string[];
  mapeBefore: number;
  mapeAfter: number;
  biasBefore: number;
  biasAfter: number;
  pctWithin10Before: number;
  pctWithin10After: number;
  skippedReason?: string;
}

export function cellKey(processFamily: string, location: string): string {
  return `${processFamily}::${location.toLowerCase()}`;
}

export function planCalibration(
  pairs: readonly CalibrationPair[],
  policy: CalibrationPolicy = DEFAULT_POLICY,
  previousBaselineMultipliers: ReadonlyMap<string, number> = new Map(),
): CellCalibration[] {
  const cells = new Map<
    string,
    {
      processFamily: string;
      location: string;
      ids: string[];
      orgs: Set<string>;
      logRatios: number[];
    }
  >();
  for (const pair of pairs) {
    if (pair.consumed) continue;
    const actual = Number(pair.actualTotalCostUsd);
    const predicted = Number(pair.predictedTotalCostUsd);
    if (!pair.processFamily || !pair.location || !pair.organizationId) continue;
    if (
      !(actual > 0) ||
      !(predicted > 0) ||
      !Number.isFinite(actual) ||
      !Number.isFinite(predicted)
    )
      continue;
    const key = cellKey(pair.processFamily, pair.location);
    const cell = cells.get(key) ?? {
      processFamily: pair.processFamily,
      location: pair.location,
      ids: [],
      orgs: new Set<string>(),
      logRatios: [],
    };
    cell.ids.push(pair.actualId);
    cell.orgs.add(pair.organizationId);
    cell.logRatios.push(Math.log(actual / predicted));
    cells.set(key, cell);
  }

  return [...cells.entries()].map(([key, cell]) => {
    const n = cell.logRatios.length;
    const ratiosBefore = cell.logRatios.map(Math.exp);
    const before = {
      mapeBefore: round2(mape(ratiosBefore)),
      biasBefore: round2(meanBias(ratiosBefore)),
      pctWithin10Before: round2(pctWithin10(ratiosBefore)),
    };
    const skippedReason =
      n < policy.minSamples
        ? `only ${n} unconsumed samples (need ${policy.minSamples})`
        : cell.orgs.size < policy.minOrganizations
          ? `pairs from only ${cell.orgs.size} organization(s) (need ${policy.minOrganizations})`
          : undefined;
    if (skippedReason) {
      return {
        processFamily: cell.processFamily,
        location: cell.location,
        sampleCount: n,
        organizationCount: cell.orgs.size,
        multiplier: null,
        rawMultiplier: null,
        baselineMultiplier: null,
        consumedActualIds: [],
        ...before,
        mapeAfter: before.mapeBefore,
        biasAfter: before.biasBefore,
        pctWithin10After: before.pctWithin10Before,
        skippedReason,
      };
    }
    const rawMultiplier = Math.exp(
      cell.logRatios.reduce((s, r) => s + r, 0) / (n + RIDGE_ALPHA),
    );
    const previous = previousBaselineMultipliers.get(key) ?? 1;
    const baselineMultiplier = Math.min(
      MAX_MULTIPLIER,
      Math.max(MIN_MULTIPLIER, previous * rawMultiplier),
    );
    const multiplier = baselineMultiplier / previous;
    const ratiosAfter = ratiosBefore.map((r) => r / multiplier);
    return {
      processFamily: cell.processFamily,
      location: cell.location,
      sampleCount: n,
      organizationCount: cell.orgs.size,
      multiplier,
      rawMultiplier,
      baselineMultiplier,
      consumedActualIds: [...cell.ids],
      ...before,
      mapeAfter: round2(mape(ratiosAfter)),
      biasAfter: round2(meanBias(ratiosAfter)),
      pctWithin10After: round2(pctWithin10(ratiosAfter)),
    };
  });
}

export function calibratedRate(baseline: number, baselineMultiplier: number): number {
  return Number((baseline * baselineMultiplier).toFixed(2));
}

export function minOrganizationsSetting(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return MIN_ORGANIZATIONS;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 2) {
    throw new Error(
      `SHOULD_COST_CALIBRATION_MIN_ORGANIZATIONS must be an integer of at least 2 (got "${value}")`,
    );
  }
  return n;
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}
function mape(ratios: number[]): number {
  return ratios.length
    ? ratios.reduce((s, r) => s + Math.abs(r - 1) * 100, 0) / ratios.length
    : 0;
}
function meanBias(ratios: number[]): number {
  return ratios.length
    ? ratios.reduce((s, r) => s + (r - 1) * 100, 0) / ratios.length
    : 0;
}
function pctWithin10(ratios: number[]): number {
  return ratios.length
    ? (ratios.filter((r) => Math.abs(r - 1) <= 0.1).length / ratios.length) * 100
    : 0;
}
