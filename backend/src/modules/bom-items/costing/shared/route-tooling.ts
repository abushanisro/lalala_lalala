// The tooling a priced route needs, as the tooling items the Cost Guide lists: pure, from the engine's own cost summary. The record is a snapshot of
// what the engine already computed (the mold's cost and its amortisation over the job); nothing is priced here.
import type { CostSummaryDto } from '../../dto/cost-breakdown.dto';

/** Marks a tooling record as written by an apply: the apply replaces these and never touches one the user added. */
export { ROUTE_TOOLING_NOTE_PREFIX } from '../../../tooling-costs/route-tooling-note';
/**
 * The currency every route tooling item is in: each is read from a figure of the engine's cost summary that is in US dollars by
 * construction (moldCostUsd, totalToolingUsd, costUsd). The record written from it says so, and so can be added into the part's total.
 */
export const ROUTE_TOOLING_CURRENCY = 'USD';

export interface RouteToolingItem {
  /** Stable per kind of tool, so a re-apply finds and replaces the same record. */
  key: string;
  toolingType: string;
  description: string;
  specifications: string;
  /** The whole investment, USD. */
  investmentUsd: number;
  /** Parts the investment is spread over: annual volume x production life. */
  amortizationParts: number;
  /**
   * The process the tool belongs to, as a tooling catalog domain (tooling-costs/catalog TOOLING_CATALOGS), so the Cost Guide shows it
   * under its process. Null for a tool of a process that has no tooling catalog.
   */
  manufacturingProcess: string | null;
  /** The catalog row the engine priced the tool from (dataset:table:row). Null for a tool the engine worked out itself (a mold, a die). */
  catalogSource: string | null;
}

/** Where a tool belongs: its process, and its catalog row when the engine priced it from one. */
interface Belongs { process?: string | null; source?: string | null }

/**
 * A tool the engine reports as an investment and a cost per part. When the engine also reports the part count it amortised over, that count is
 * written. Otherwise the count is investment / per part: the per-part figure is rounded to 4 decimals, so the count is exact to that rounding (a
 * tool worth under 0.05 USD a part is not written: the count would be off by more than 0.1%).
 */
function fromPerPart(
  key: string, toolingType: string, description: string, specifications: string,
  investmentUsd: number | null | undefined, perPartUsd: number | null | undefined, parts?: number | null, belongs: Belongs = {},
): RouteToolingItem[] {
  if (!(investmentUsd != null && investmentUsd > 0)) return [];
  const where = { manufacturingProcess: belongs.process ?? null, catalogSource: belongs.source ?? null };
  if (parts != null && parts >= 1) return [{ key, toolingType, description, specifications, investmentUsd, amortizationParts: Math.round(parts), ...where }];
  if (!(perPartUsd != null && perPartUsd >= 0.05)) return [];
  return [{ key, toolingType, description, specifications, investmentUsd, amortizationParts: Math.round(investmentUsd / perPartUsd), ...where }];
}

/**
 * The tools of the summary's route: the injection mold (every mold the job wears out, one investment), the die casting die, the coreboxes of the
 * cores (die casting and sand casting), and the wax pattern die of an investment casting.
 */
export function routeToolingItems(summary: Pick<CostSummaryDto, 'tooling' | 'family' | 'dieTooling' | 'coreboxTooling' | 'patternTooling' | 'forgingDies' | 'firstArticleInspection' | 'barTubeTooling' | 'rotoBlowTooling' | 'vacuumCastingTooling' | 'hydroformingTooling' | 'rollFormingTooling' | 'pcbTooling' | 'machiningTooling'>): RouteToolingItem[] {
  const items: RouteToolingItem[] = [];
  const die = summary.dieTooling;
  if (die?.ok) {
    items.push(...fromPerPart(
      'die', 'die', `Die casting die (${die.complexity})`,
      `${die.diesRequired ?? 1} die(s)${die.dieSizeMm ? `, ${die.dieSizeMm.map((v) => Math.round(v)).join(' x ')} mm` : ''}${die.shotsPerDie != null ? `; one lasts ${die.shotsPerDie.toLocaleString('en-US')} shots` : ''}.`,
      die.totalToolingUsd ?? die.dieCostUsd, die.perPartUsd, null, { process: 'die_casting' },
    ));
  }
  const box = summary.coreboxTooling;
  // A corebox is a sand casting's or a die casting's: the summary's own family says which.
  if (box) items.push(...fromPerPart('corebox', 'die', `Corebox (${box.boxes})`, box.detail, box.costUsd, box.perPartUsd, null, { process: summary.family === 'sand_cast' ? 'sand_casting' : 'die_casting' }));
  const pattern = summary.patternTooling;
  if (pattern) items.push(...fromPerPart('wax-pattern-die', 'die', `Wax pattern die (${pattern.tools})`, pattern.detail, pattern.costUsd, pattern.perPartUsd));
  const dies = summary.forgingDies;
  if (dies) items.push(...fromPerPart('forging-dies', 'die', `Forging dies (${dies.sets} set${dies.sets === 1 ? '' : 's'})`, dies.detail, dies.costUsd, dies.perPartUsd));
  for (const t of summary.barTubeTooling ?? []) items.push(...fromPerPart(`bar-tube-${t.key}`, 'die', t.description, t.detail, t.costUsd, t.perPartUsd));
  for (const t of summary.rotoBlowTooling ?? []) items.push(...fromPerPart(`roto-blow-${t.key}`, 'mold', t.description, t.detail, t.costUsd, t.perPartUsd));
  // A vacuum casting's master patterns and silicone moulds, each spread over the whole quantity the engine counted the moulds for.
  for (const t of summary.vacuumCastingTooling ?? []) {
    items.push(...fromPerPart(`vacuum-casting-${t.key}`, t.key === 'master-pattern' ? 'pattern' : 'mold', t.description, t.detail, t.costUsd, t.perPartUsd, t.amortizationParts));
  }
  // A printed circuit board's stamping die, bed-of-nails fixture or flying-probe program.
  const PCB_TOOL_TYPE: Readonly<Record<string, string>> = {
    'stamp-die': 'die', 'bed-of-nails-fixture': 'fixture', 'flying-probe-program': 'test_program',
    'smt-stencils': 'stencil', 'ict-fixture': 'fixture', 'pcba-test-program': 'test_program',
  };
  for (const t of summary.pcbTooling ?? []) items.push(...fromPerPart(`pcb-${t.key}`, PCB_TOOL_TYPE[t.key] ?? 'fixture', t.description, t.detail, t.costUsd, t.perPartUsd, t.amortizationParts));
  // The hydroform tools the job wears out (its costUsd is that whole investment, over the parts the engine spread it); the blanking die, not
  // costed, is not written.
  for (const t of summary.hydroformingTooling ?? []) {
    items.push(...fromPerPart(`hydroforming-${t.key}`, 'die', t.description, t.detail, t.costUsd, t.perPartUsd, t.amortizationParts, { process: 'hydroforming' }));
  }
  // The mill's rolls and the press dies the roll forming job wears out (costUsd: that whole investment, over the parts the engine spread it).
  for (const t of summary.rollFormingTooling ?? []) {
    items.push(...fromPerPart(`roll-forming-${t.key}`, 'die', t.description, t.detail, t.costUsd, t.perPartUsd, t.amortizationParts, { process: 'sheet_roll_forming' }));
  }
  // The workholding made for a machined part: its soft jaws and its mandrel (an item not costed has no investment, and is not written).
  for (const t of summary.machiningTooling ?? []) {
    // Soft jaws are a row of the workholding prices, which the machining catalog lists: the record names that row.
    items.push(...fromPerPart(`machining-${t.key}`, 'fixture', t.description, t.detail, t.costUsd, t.perPartUsd, t.amortizationParts, { process: 'machining', source: t.catalogSource ?? null }));
  }
  const fai = summary.firstArticleInspection;
  if (fai) items.push(...fromPerPart('first-article-inspection', 'inspection', 'First article inspection (CMM)', fai.detail, fai.costUsd, fai.perPartUsd));
  const t = summary.tooling;
  if (t && t.moldCostUsd > 0) {
    const parts = Math.round(t.annualVolume * t.productionLifeYears);
    if (parts >= 1) {
      items.push({
        key: 'mold',
        toolingType: 'die',
        description: `Injection mold (SPI ${t.moldClass})`,
        specifications: `${t.moldsRequired ?? 1} mold(s); one lasts ${(t.moldToolLifeShots ?? 0).toLocaleString('en-US')} shots. Components ${(t.moldBomSubtotalUsd ?? 0).toFixed(2)} USD plus toolroom labour; excludes mold-base steel (no price table on file).`,
        investmentUsd: t.moldCostUsd,
        amortizationParts: parts,
        manufacturingProcess: 'injection_molding',
        catalogSource: null,
      });
    }
  }
  return items;
}
