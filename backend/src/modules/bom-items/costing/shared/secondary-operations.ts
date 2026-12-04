// Secondary operations every part can carry, whatever its family and route:
// heat treatment, surface treatment and the other secondary processes
// (memory/Heat treatment, memory/SurfaceTreatment, memory/Secondary process,
// priced by SecondaryProcessService). Pure.
//
// One mechanism (user decision 2026-10-04): the engineer picks them per part
// (Cost Guide / Workflow Builder), saved on the scenario as
// secondaryOperations = { heat, surface, other } (process names). Until a
// choice is saved, the drawing decides: its heat-treatment callout and its
// surface-treatment callout pre-select their reference processes. Each
// selected process is a line on the quote, after the route's own lines; a
// selected process the reference cannot cost is a named, uncosted line.

import type { ProcessLineCost } from '../../dto/cost-breakdown.dto';

export type SecondaryGroup = 'heat' | 'surface' | 'other';
const SECONDARY_GROUPS: readonly SecondaryGroup[] = ['heat', 'surface', 'other'];

/** HR Rates process group of each kind (migrations 818 / 820 / 826). */
export const SECONDARY_GROUP_LABEL: Record<SecondaryGroup, string> = {
  heat: 'Heat Treatment',
  surface: 'Surface Treatment',
  other: 'Other Secondary Processes',
};

export type SecondarySelection = Record<SecondaryGroup, string[]>;

/** One secondary result in the item's location currency (SecondaryProcessLine). */
export interface SecondaryResultLike {
  process: string;
  machineClass: string;
  status: 'costed' | 'not_applicable' | 'gap';
  reason: string;
  machine: { id: string; name: string; operators: number; mhrUsd?: number; lhrUsd?: number } | null;
  cycleTimeSec: number | null;
  setupMin: number | null;
  provisional?: boolean;
  /** The engine's own figures in USD: the whole charge for one part, and the materials or service price inside it. */
  costPerPartUsd?: number | null;
  materialUsdPerPart?: number;
  /** Set when the line is charged at a least amount instead of its own time (SecondaryProcessResult.chargedAtLeast). */
  chargedAtLeast?: string;
  local: { machineRate: number | null; laborRate: number | null; costPerPart: number | null };
}

/**
 * A line's charge in USD as the three things a saved row is read back from: the setup spread over the batch and the cycle, each at the
 * line's own machine and crew rate (what every reader re-derives from the row's minutes, seconds and rates), and what the line charges
 * beyond that time: materials or a service price, and the part of a minimum batch cost or a market price above the line's own time.
 * `costPerPartUsd` is rounded to four decimals by the engines, so a remainder under that rounding is none.
 *
 * Null when the line states no machine rate, no USD charge or no machine time: there is then nothing to split.
 */
export function secondaryChargeSplit(r: SecondaryResultLike, batchSize: number): { setupUsd: number; timeUsd: number; otherUsd: number } | null {
  const total = r.costPerPartUsd, mhr = r.machine?.mhrUsd, lhr = r.machine?.lhrUsd;
  // A priced service has no machine time (its charge is per part, and is saved as one): there is no time to take off it.
  if (total == null || !(total > 0) || mhr == null || lhr == null || r.cycleTimeSec == null) return null;
  const hourly = mhr + lhr * Math.max(r.machine?.operators ?? 1, 0);
  const setupUsd = r.setupMin != null && batchSize > 0 ? ((r.setupMin / 60) * hourly) / batchSize : 0;
  const timeUsd = (r.cycleTimeSec / 3600) * hourly;
  const rest = total - setupUsd - timeUsd;
  // The charge is its own time: nothing beyond it. The cycle takes the rounding, so setup and cycle add up to the charge exactly.
  if (Math.abs(rest) <= ROUNDING_USD) return { setupUsd, timeUsd: total - setupUsd, otherUsd: 0 };
  // A charge under the line's own time cannot be said as a charge beyond it: the whole charge is then the cycle's, as it was.
  if (rest < 0) return { setupUsd: 0, timeUsd: total, otherUsd: 0 };
  return { setupUsd, timeUsd, otherUsd: rest };
}
/** Half a unit of the fourth decimal the engines round a charge to, twice: the charge and what is taken off it. */
const ROUNDING_USD = 0.00015;

/** The saved choice, else the drawing defaults. */
export function resolveSecondarySelection(
  scenarioOverrides: Record<string, unknown> | null | undefined,
  drawingDefaults: SecondarySelection,
): { selection: SecondarySelection; source: 'scenario' | 'drawing' } {
  const raw = scenarioOverrides?.['secondaryOperations'] as Record<string, unknown> | null | undefined;
  if (raw && typeof raw === 'object' && SECONDARY_GROUPS.every((g) => Array.isArray(raw[g]))) {
    const selection = Object.fromEntries(SECONDARY_GROUPS.map((g) => [
      g, (raw[g] as unknown[]).filter((p): p is string => typeof p === 'string'),
    ])) as SecondarySelection;
    return { selection, source: 'scenario' };
  }
  return { selection: drawingDefaults, source: 'drawing' };
}

/**
 * What a line charges beyond its machine and crew time, in words: the materials or the service price the engine added, and what a least
 * charge (a minimum batch cost, a market price) puts on top of the line's own time.
 */
function otherChargeSaid(r: SecondaryResultLike, otherUsd: number): string {
  const materials = Math.min(Math.max(r.materialUsdPerPart ?? 0, 0), otherUsd);
  const said: string[] = [];
  if (r.chargedAtLeast) said.push(`charged at ${r.chargedAtLeast}: ${otherUsd.toFixed(4)} USD per part above the line's own time`);
  else if (materials > ROUNDING_USD) said.push(`materials or service price ${materials.toFixed(4)} USD per part`);
  if (!r.chargedAtLeast && otherUsd - materials > ROUNDING_USD) said.push(`${(otherUsd - materials).toFixed(4)} USD per part beyond machine and crew time`);
  return said.join('; ');
}

/**
 * A selected secondary result as a quote line, converted by `conv` (location -> display currency). `batchSize` is the batch the result
 * was costed for: the line's setup is its setup minutes at its own rate spread over it, its cycle the seconds at that rate, and the rest
 * of the charge is said as charged beyond time, so the line's minutes, seconds, rates and that amount add up to its cost. A reader that
 * works the cost out from them (the Cost Guide, which spreads setup over the batch being viewed) then shows what the engine charged.
 */
export function secondaryProcessLine(r: SecondaryResultLike, group: SecondaryGroup, conv: number, batchSize: number): ProcessLineCost {
  const processGroup = SECONDARY_GROUP_LABEL[group];
  if (r.status !== 'costed' || r.local.costPerPart == null) {
    return {
      process: r.process, processGroup, processRoute: r.process, operation: r.process,
      setupCost: 0, runCost: 0, totalCost: 0, cycleTimeMin: 0, hourlyRate: 0, rateSource: 'no_db_rate',
      machineClass: r.machineClass, machineName: r.machine?.name ?? null, commodityCode: null, labourRate: null,
      physicsGap: {
        gapType: 'unsupported_operation', process: r.process, machineClass: r.machineClass,
        reason: r.status === 'not_applicable' ? `not applicable to this part: ${r.reason}` : r.reason,
      },
    };
  }
  const total = r.local.costPerPart * conv;
  // The charge said as setup, cycle and what is beyond them, in the line's currency by the one rate the whole charge was converted at.
  const split = secondaryChargeSplit(r, batchSize);
  const perUsd = split && r.costPerPartUsd ? total / r.costPerPartUsd : 0;
  const setupCost = split ? split.setupUsd * perUsd : 0;
  const other = split && split.otherUsd > 0 ? { usd: split.otherUsd, local: split.otherUsd * perUsd } : null;
  return {
    process: r.process, processGroup, processRoute: r.process, operation: r.process,
    // `runCost` holds the cycle and what is charged beyond time, as on every line (ProcessLineCost.otherCostPerPartUsd).
    setupCost, runCost: total - setupCost, totalCost: total,
    ...(other ? { otherCostPerPartUsd: other.usd, otherCostPerPart: other.local, otherCostDetail: otherChargeSaid(r, other.usd) } : {}),
    cycleTimeMin: r.cycleTimeSec != null ? r.cycleTimeSec / 60 : 0,
    ...(r.setupMin != null ? { setupTimeMin: r.setupMin, setupTimeSource: 'machine' as const } : {}),
    operators: r.machine?.operators ?? null,
    hourlyRate: r.local.machineRate != null ? r.local.machineRate * conv : 0,
    // A priced service (plating, bead blast: a price per m2) has no machine time. It is a per-part
    // charge, which a route can be applied with; labelled as a machine-time line it was refused
    // for having no cycle time.
    rateSource: r.cycleTimeSec == null ? 'consumable_allowance' : 'mhr_database',
    machineClass: r.machineClass, machineName: r.machine?.name ?? null, commodityCode: null,
    labourRate: r.local.laborRate != null ? r.local.laborRate * conv : null,
    ...(r.machine?.id ? { mhrId: r.machine.id } : {}),
  };
}
