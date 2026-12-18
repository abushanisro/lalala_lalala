import type { ProcessLineCost } from '../../dto/cost-breakdown.dto';

export type SecondaryGroup = 'heat' | 'surface' | 'other';
const SECONDARY_GROUPS: readonly SecondaryGroup[] = ['heat', 'surface', 'other'];

export const SECONDARY_GROUP_LABEL: Record<SecondaryGroup, string> = {
  heat: 'Heat Treatment',
  surface: 'Surface Treatment',
  other: 'Other Secondary Processes',
};

export type SecondarySelection = Record<SecondaryGroup, string[]>;

export interface SecondaryResultLike {
  process: string;
  machineClass: string;
  status: 'costed' | 'not_applicable' | 'gap';
  reason: string;
  machine: {
    id: string;
    name: string;
    operators: number;
    mhrUsd?: number;
    lhrUsd?: number;
  } | null;
  cycleTimeSec: number | null;
  setupMin: number | null;
  provisional?: boolean;
  costPerPartUsd?: number | null;
  materialUsdPerPart?: number;
  chargedAtLeast?: string;
  local: {
    machineRate: number | null;
    laborRate: number | null;
    costPerPart: number | null;
  };
}

export function secondaryChargeSplit(
  r: SecondaryResultLike,
  batchSize: number,
): { setupUsd: number; timeUsd: number; otherUsd: number } | null {
  const total = r.costPerPartUsd,
    mhr = r.machine?.mhrUsd,
    lhr = r.machine?.lhrUsd;
  if (
    total == null ||
    !(total > 0) ||
    mhr == null ||
    lhr == null ||
    r.cycleTimeSec == null
  )
    return null;
  const hourly = mhr + lhr * Math.max(r.machine?.operators ?? 1, 0);
  const setupUsd =
    r.setupMin != null && batchSize > 0 ? ((r.setupMin / 60) * hourly) / batchSize : 0;
  const timeUsd = (r.cycleTimeSec / 3600) * hourly;
  const rest = total - setupUsd - timeUsd;
  if (Math.abs(rest) <= ROUNDING_USD)
    return { setupUsd, timeUsd: total - setupUsd, otherUsd: 0 };
  if (rest < 0) return { setupUsd: 0, timeUsd: total, otherUsd: 0 };
  return { setupUsd, timeUsd, otherUsd: rest };
}
const ROUNDING_USD = 0.00015;

export function resolveSecondarySelection(
  scenarioOverrides: Record<string, unknown> | null | undefined,
  drawingDefaults: SecondarySelection,
): { selection: SecondarySelection; source: 'scenario' | 'drawing' } {
  const raw = scenarioOverrides?.['secondaryOperations'] as
    Record<string, unknown> | null | undefined;
  if (
    raw &&
    typeof raw === 'object' &&
    SECONDARY_GROUPS.every((g) => Array.isArray(raw[g]))
  ) {
    const selection = Object.fromEntries(
      SECONDARY_GROUPS.map((g) => [
        g,
        (raw[g] as unknown[]).filter((p): p is string => typeof p === 'string'),
      ]),
    ) as SecondarySelection;
    return { selection, source: 'scenario' };
  }
  return { selection: drawingDefaults, source: 'drawing' };
}

function otherChargeSaid(r: SecondaryResultLike, otherUsd: number): string {
  const materials = Math.min(Math.max(r.materialUsdPerPart ?? 0, 0), otherUsd);
  const said: string[] = [];
  if (r.chargedAtLeast)
    said.push(
      `charged at ${r.chargedAtLeast}: ${otherUsd.toFixed(4)} USD per part above the line's own time`,
    );
  else if (materials > ROUNDING_USD)
    said.push(`materials or service price ${materials.toFixed(4)} USD per part`);
  if (!r.chargedAtLeast && otherUsd - materials > ROUNDING_USD)
    said.push(
      `${(otherUsd - materials).toFixed(4)} USD per part beyond machine and crew time`,
    );
  return said.join('; ');
}

export function secondaryProcessLine(
  r: SecondaryResultLike,
  group: SecondaryGroup,
  conv: number,
  batchSize: number,
): ProcessLineCost {
  const processGroup = SECONDARY_GROUP_LABEL[group];
  if (r.status !== 'costed' || r.local.costPerPart == null) {
    return {
      process: r.process,
      processGroup,
      processRoute: r.process,
      operation: r.process,
      setupCost: 0,
      runCost: 0,
      totalCost: 0,
      cycleTimeMin: 0,
      hourlyRate: 0,
      rateSource: 'no_db_rate',
      machineClass: r.machineClass,
      machineName: r.machine?.name ?? null,
      commodityCode: null,
      labourRate: null,
      physicsGap: {
        gapType: 'unsupported_operation',
        process: r.process,
        machineClass: r.machineClass,
        reason:
          r.status === 'not_applicable'
            ? `not applicable to this part: ${r.reason}`
            : r.reason,
      },
    };
  }
  const total = r.local.costPerPart * conv;
  const split = secondaryChargeSplit(r, batchSize);
  const perUsd = split && r.costPerPartUsd ? total / r.costPerPartUsd : 0;
  const setupCost = split ? split.setupUsd * perUsd : 0;
  const other =
    split && split.otherUsd > 0
      ? { usd: split.otherUsd, local: split.otherUsd * perUsd }
      : null;
  return {
    process: r.process,
    processGroup,
    processRoute: r.process,
    operation: r.process,
    setupCost,
    runCost: total - setupCost,
    totalCost: total,
    ...(other
      ? {
          otherCostPerPartUsd: other.usd,
          otherCostPerPart: other.local,
          otherCostDetail: otherChargeSaid(r, other.usd),
        }
      : {}),
    cycleTimeMin: r.cycleTimeSec != null ? r.cycleTimeSec / 60 : 0,
    ...(r.setupMin != null
      ? { setupTimeMin: r.setupMin, setupTimeSource: 'machine' as const }
      : {}),
    operators: r.machine?.operators ?? null,
    hourlyRate: r.local.machineRate != null ? r.local.machineRate * conv : 0,
    rateSource: r.cycleTimeSec == null ? 'consumable_allowance' : 'mhr_database',
    machineClass: r.machineClass,
    machineName: r.machine?.name ?? null,
    commodityCode: null,
    labourRate: r.local.laborRate != null ? r.local.laborRate * conv : null,
    ...(r.machine?.id ? { mhrId: r.machine.id } : {}),
  };
}
