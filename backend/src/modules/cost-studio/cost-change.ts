/**
 * A change to the inputs of a part's cost, made from the chat beside the part, and what is kept so it can be undone.
 *
 * A change holds inputs only: the material grade, how many are made and for how long, where (the country and its region), the batch, a few process settings, a
 * part's own values for calculator fields, and the tolerances entered on its features. It has no cost, price or rate in it: after the inputs are written one Apply runs and the
 * cost engines compute the cost. What a change shows of the cost (before and after) is read from the stored cost table.
 *
 * Pure: no database, no engine.
 */
import type { CostRow, CostTable } from '../bom-items/costing/shared/cost-table';
import type { OperationChange } from '../bom-items/excluded-operations';

/**
 * The process settings a change may set, by their key in the part's scenario settings. A setting that is not here is not changed from
 * the chat: each of these is read by the cost engines on every Apply, so the change lasts.
 */
export const CHANGE_SETTINGS = [
  'cavityCount', 'sheetThicknessMm', 'stockForm', 'stockAllowanceMm', 'stockSnap', 'stockRemnantMm', 'stockScrapCredit', 'stockRoughingTechnique',
  'requiresSecondaryMachining', 'moldingInsertPullTest', 'moldingWeightCheck',
] as const;
export type ChangeSetting = (typeof CHANGE_SETTINGS)[number];
export type SettingValue = number | string | boolean | null;

export interface CostChange {
  /** Why, in the person's words: kept with the checkpoint, the audit event and any calculator value that is set. */
  reason: string;
  /** `region`: the region of the factory's country the part is costed in, by its key (cost_regions); null returns it to the country's default region. */
  scenario?: { materialGrade?: string; annualVolume?: number; productionLifeYears?: number; batchSize?: number | null; location?: string; region?: string | null };
  /** null returns a setting to the engine's own. */
  settings?: { key: ChangeSetting; value: SettingValue }[];
  /** null returns a field to its calculator. */
  calculatorInputs?: { calculator: string; field: string; value: number | null }[];
  /**
   * The process the part is made by: a process group with a cost model. The part is analysed for it and costed on the route its
   * engine recommends, unless `routeId` names another.
   */
  processGroup?: string;
  /** One of the routes the part's process offers: the part is costed on it. */
  routeId?: string;
  /**
   * What is required of features of the part, as the Tolerance Editor enters it: a feature by its key, a category of tolerance, and its
   * value (mm; µm for a roughness; degrees for a bend angle). null returns it to what the drawing or the model states.
   */
  tolerances?: { featureKey: string; category: string; value: number | null }[];
  /** Cost the part again with its inputs as they are: no input changes, the cost engines compute it once more on the route applied. */
  recalculate?: boolean;
  /**
   * Operations of the part's route to remove from its cost (excluded: true), or to put back (false), by the engine's name for each
   * ("Tapping"). A removed operation stays out of every later Apply until it is put back (bom-items/excluded-operations.ts).
   */
  operations?: OperationChange[];
}

/** One of the part's own calculator values, as it is kept and written back. */
export interface KeptCalculatorValue { calculator: string; field: string; value: number; reason: string }

/** A tolerance entered on one of the part's features, as it is kept and written back. */
export interface KeptTolerance { featureKey: string; category: string; value: number }

/** The inputs a part's cost was applied with. Never a cost. */
export interface CostInputs {
  annualVolume: number | null;
  materialGrade: string | null;
  materialSource: string | null;
  /** The scenario settings, without the applied state (the Apply owns that). */
  scenario: Record<string, unknown>;
  calculatorValues: KeptCalculatorValue[];
  /** The engine route the part was costed on; null when none was applied. Absent in a checkpoint made before a route could be changed. */
  routeId?: string | null;
  /** The tolerances entered on the part's features. Absent in a checkpoint made before a tolerance could be changed: those are left as they are. */
  tolerances?: KeptTolerance[];
}

/** The key of the applied state inside the scenario settings: never kept, never written back. */
const APPLIED = 'appliedScenario';

/**
 * The scenario settings that say how the cost is SHOWN: the currency, and the exchange rate taken for it. They are not inputs of the
 * cost, so a checkpoint does not keep them and undoing a change never moves them: a person who asked for rupees keeps rupees.
 * When a change or its undoing moves the part to a factory of another currency, the rate is taken again (CostChangeService).
 */
export const DISPLAY_SETTINGS = ['scenarioCurrency', 'fxSnapshot'] as const;
const NOT_KEPT: ReadonlySet<string> = new Set([APPLIED, ...DISPLAY_SETTINGS]);

/** A part's scenario settings as a checkpoint keeps them. */
export function keptScenario(overrides: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(overrides ?? {}).filter(([key]) => !NOT_KEPT.has(key)));
}

/** The revision of the applied cost: how many Applies succeeded. 0 before the first. */
export function appliedRevision(overrides: Record<string, unknown> | null | undefined): number {
  const applied = overrides?.[APPLIED];
  const revision = typeof applied === 'object' && applied !== null ? (applied as { revision?: unknown }).revision : null;
  return typeof revision === 'number' && Number.isInteger(revision) && revision >= 0 ? revision : 0;
}

/** True when the change changes nothing: no scenario field, no setting, no calculator value, no process, no route, no tolerance. */
export function isEmpty(change: CostChange): boolean {
  return Object.values(change.scenario ?? {}).every(v => v === undefined) && (change.settings ?? []).length === 0 && (change.calculatorInputs ?? []).length === 0
    && change.processGroup === undefined && change.routeId === undefined && (change.tolerances ?? []).length === 0 && change.recalculate !== true
    && (change.operations ?? []).length === 0;
}

/** True when the route a checkpoint kept is not the route the part is costed on now. */
export function routeMoved(kept: CostInputs, now: CostInputs): boolean {
  return kept.routeId !== undefined && kept.routeId !== (now.routeId ?? null);
}

/** What the change sets, by name, for the audit event: names only, no values. */
export function changedFields(change: CostChange): string[] {
  return [
    ...Object.entries(change.scenario ?? {}).flatMap(([key, value]) => (value === undefined ? [] : [key])),
    ...(change.settings ?? []).map(s => s.key),
    ...(change.calculatorInputs ?? []).map(c => `${c.calculator}.${c.field}`),
    ...(change.processGroup !== undefined ? ['processGroup'] : []),
    ...(change.routeId !== undefined ? ['route'] : []),
    ...[...new Set((change.tolerances ?? []).map(t => `tolerance.${t.category}`))],
    ...(change.recalculate === true ? ['recalculate'] : []),
    ...(change.operations ?? []).map(o => `${o.excluded ? 'removed' : 'restored'} operation ${o.operation}`),
  ];
}

/**
 * What must be written to bring the part's inputs back to what a checkpoint kept: the scenario settings to set (null removes one that
 * was added since), the calculator values to set and to clear, the tolerances to enter again and to return to Auto (value null), and
 * the scenario fields the Apply takes.
 */
export function restorePlan(kept: CostInputs, now: CostInputs): {
  scenarioPatch: Record<string, unknown>; setValues: KeptCalculatorValue[]; clearValues: { calculator: string; field: string }[];
  tolerances: { featureKey: string; category: string; value: number | null }[]; changed: boolean;
} {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const scenarioPatch: Record<string, unknown> = {};
  // A checkpoint made before the display settings were left out may hold them: they are not put back either way.
  for (const [key, value] of Object.entries(kept.scenario)) if (!NOT_KEPT.has(key) && !same(value, now.scenario[key])) scenarioPatch[key] = value;
  for (const key of Object.keys(now.scenario)) if (!NOT_KEPT.has(key) && !(key in kept.scenario)) scenarioPatch[key] = null;
  const keyOf = (v: { calculator: string; field: string }): string => `${v.calculator}\u0000${v.field}`;
  const before = new Map(kept.calculatorValues.map(v => [keyOf(v), v])), current = new Map(now.calculatorValues.map(v => [keyOf(v), v]));
  const setValues = [...before.values()].filter(v => current.get(keyOf(v))?.value !== v.value);
  const clearValues = [...current.values()].filter(v => !before.has(keyOf(v))).map(({ calculator, field }) => ({ calculator, field }));
  // A checkpoint that kept no tolerances (made before one could be changed) leaves them as they are.
  const toleranceKey = (t: { featureKey: string; category: string }): string => `${t.featureKey}\u0000${t.category}`;
  const entered = new Map((kept.tolerances ?? []).map(t => [toleranceKey(t), t])), enteredNow = new Map((now.tolerances ?? []).map(t => [toleranceKey(t), t]));
  const tolerances = kept.tolerances === undefined ? [] : [
    ...[...entered.values()].filter(t => enteredNow.get(toleranceKey(t))?.value !== t.value),
    ...[...enteredNow.values()].filter(t => !entered.has(toleranceKey(t))).map(({ featureKey, category }) => ({ featureKey, category, value: null })),
  ];
  const changed = Object.keys(scenarioPatch).length > 0 || setValues.length > 0 || clearValues.length > 0 || tolerances.length > 0
    || kept.annualVolume !== now.annualVolume || kept.materialGrade !== now.materialGrade || kept.materialSource !== now.materialSource;
  return { scenarioPatch, setValues, clearValues, tolerances, changed };
}

// ── The cost before and after, read from the stored cost table ─────────────────────────────────────────────────────────────────

/** `quote`: the ex-works quote, the total with what the part's factory adds to it; null when that factory has no quote rates on file. */
export interface CostTotals { total: number | null; material: number | null; process: number | null; setup: number | null; tooling: number | null; quote: number | null }
export interface CostRowChange { id: string; name: string; kind: CostRow['kind']; before: number | null; after: number | null }

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** The part's totals, in USD as stored. All null when no cost is applied. */
export function totalsOf(table: CostTable): CostTotals {
  const part = table.rows.find(r => r.kind === 'part');
  const costed = table.rows.some(r => r.kind !== 'part' && r.kind !== 'group' && r.kind !== 'phase');
  const value = (column: 'pieceCost' | 'materialCost' | 'processCost' | 'amortizedBatchSetup' | 'tooling'): number | null => (costed ? num(part?.values[column]) : null);
  return {
    total: value('pieceCost'), material: value('materialCost'), process: value('processCost'), setup: value('amortizedBatchSetup'), tooling: value('tooling'),
    quote: costed ? table.quote?.total ?? null : null,
  };
}

/**
 * The cost rows that are not the same before and after: one whose cost moved, one that is new, one that is gone. Rows are matched by
 * kind and name, as an Apply writes its process rows anew (their ids change with every Apply).
 */
export function changedRows(before: CostTable, after: CostTable): CostRowChange[] {
  const leaves = (table: CostTable) => table.rows.filter(r => r.kind !== 'part' && r.kind !== 'group' && r.kind !== 'phase');
  const keyOf = (row: CostRow): string => `${row.kind}\u0000${row.name}`;
  const was = new Map(leaves(before).map(r => [keyOf(r), r]));
  const out: CostRowChange[] = [];
  const seen = new Set<string>();
  for (const row of leaves(after)) {
    const key = keyOf(row), old = was.get(key);
    seen.add(key);
    const a = num(row.values.pieceCost), b = old ? num(old.values.pieceCost) : null;
    if (!old || a === null || b === null || Math.abs(a - b) > 1e-9) out.push({ id: row.id, name: row.name, kind: row.kind, before: b, after: a });
  }
  for (const [key, row] of was) if (!seen.has(key)) out.push({ id: row.id, name: row.name, kind: row.kind, before: num(row.values.pieceCost), after: null });
  return out;
}
