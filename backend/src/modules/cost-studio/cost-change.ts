import type { CostRow, CostTable } from '../bom-items/costing/shared/cost-table';
import type { OperationChange } from '../bom-items/excluded-operations';

export const CHANGE_SETTINGS = [
  'cavityCount',
  'sheetThicknessMm',
  'stockForm',
  'stockAllowanceMm',
  'stockSnap',
  'stockRemnantMm',
  'stockScrapCredit',
  'stockRoughingTechnique',
  'requiresSecondaryMachining',
  'moldingInsertPullTest',
  'moldingWeightCheck',
] as const;
export type ChangeSetting = (typeof CHANGE_SETTINGS)[number];
export type SettingValue = number | string | boolean | null;

export interface CostChange {
  reason: string;
  scenario?: {
    materialGrade?: string;
    annualVolume?: number;
    productionLifeYears?: number;
    batchSize?: number | null;
    location?: string;
    region?: string | null;
  };
  settings?: { key: ChangeSetting; value: SettingValue }[];
  calculatorInputs?: { calculator: string; field: string; value: number | null }[];
  processGroup?: string;
  routeId?: string;
  tolerances?: { featureKey: string; category: string; value: number | null }[];
  recalculate?: boolean;
  operations?: OperationChange[];
}

export interface KeptCalculatorValue {
  calculator: string;
  field: string;
  value: number;
  reason: string;
}

export interface KeptTolerance {
  featureKey: string;
  category: string;
  value: number;
}

export interface CostInputs {
  annualVolume: number | null;
  materialGrade: string | null;
  materialSource: string | null;
  scenario: Record<string, unknown>;
  calculatorValues: KeptCalculatorValue[];
  routeId?: string | null;
  tolerances?: KeptTolerance[];
}

const APPLIED = 'appliedScenario';

export const DISPLAY_SETTINGS = ['scenarioCurrency', 'fxSnapshot'] as const;
const NOT_KEPT: ReadonlySet<string> = new Set([APPLIED, ...DISPLAY_SETTINGS]);

export function keptScenario(
  overrides: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(overrides ?? {}).filter(([key]) => !NOT_KEPT.has(key)),
  );
}

export function appliedRevision(
  overrides: Record<string, unknown> | null | undefined,
): number {
  const applied = overrides?.[APPLIED];
  const revision =
    typeof applied === 'object' && applied !== null
      ? (applied as { revision?: unknown }).revision
      : null;
  return typeof revision === 'number' && Number.isInteger(revision) && revision >= 0
    ? revision
    : 0;
}

export function isEmpty(change: CostChange): boolean {
  return (
    Object.values(change.scenario ?? {}).every((v) => v === undefined) &&
    (change.settings ?? []).length === 0 &&
    (change.calculatorInputs ?? []).length === 0 &&
    change.processGroup === undefined &&
    change.routeId === undefined &&
    (change.tolerances ?? []).length === 0 &&
    change.recalculate !== true &&
    (change.operations ?? []).length === 0
  );
}

export function routeMoved(kept: CostInputs, now: CostInputs): boolean {
  return kept.routeId !== undefined && kept.routeId !== (now.routeId ?? null);
}

export function changedFields(change: CostChange): string[] {
  return [
    ...Object.entries(change.scenario ?? {}).flatMap(([key, value]) =>
      value === undefined ? [] : [key],
    ),
    ...(change.settings ?? []).map((s) => s.key),
    ...(change.calculatorInputs ?? []).map((c) => `${c.calculator}.${c.field}`),
    ...(change.processGroup !== undefined ? ['processGroup'] : []),
    ...(change.routeId !== undefined ? ['route'] : []),
    ...[...new Set((change.tolerances ?? []).map((t) => `tolerance.${t.category}`))],
    ...(change.recalculate === true ? ['recalculate'] : []),
    ...(change.operations ?? []).map(
      (o) => `${o.excluded ? 'removed' : 'restored'} operation ${o.operation}`,
    ),
  ];
}

export function restorePlan(
  kept: CostInputs,
  now: CostInputs,
): {
  scenarioPatch: Record<string, unknown>;
  setValues: KeptCalculatorValue[];
  clearValues: { calculator: string; field: string }[];
  tolerances: { featureKey: string; category: string; value: number | null }[];
  changed: boolean;
} {
  const same = (a: unknown, b: unknown): boolean =>
    JSON.stringify(a) === JSON.stringify(b);
  const scenarioPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(kept.scenario))
    if (!NOT_KEPT.has(key) && !same(value, now.scenario[key])) scenarioPatch[key] = value;
  for (const key of Object.keys(now.scenario))
    if (!NOT_KEPT.has(key) && !(key in kept.scenario)) scenarioPatch[key] = null;
  const keyOf = (v: { calculator: string; field: string }): string =>
    `${v.calculator}\u0000${v.field}`;
  const before = new Map(kept.calculatorValues.map((v) => [keyOf(v), v])),
    current = new Map(now.calculatorValues.map((v) => [keyOf(v), v]));
  const setValues = [...before.values()].filter(
    (v) => current.get(keyOf(v))?.value !== v.value,
  );
  const clearValues = [...current.values()]
    .filter((v) => !before.has(keyOf(v)))
    .map(({ calculator, field }) => ({ calculator, field }));
  const toleranceKey = (t: { featureKey: string; category: string }): string =>
    `${t.featureKey}\u0000${t.category}`;
  const entered = new Map((kept.tolerances ?? []).map((t) => [toleranceKey(t), t])),
    enteredNow = new Map((now.tolerances ?? []).map((t) => [toleranceKey(t), t]));
  const tolerances =
    kept.tolerances === undefined
      ? []
      : [
          ...[...entered.values()].filter(
            (t) => enteredNow.get(toleranceKey(t))?.value !== t.value,
          ),
          ...[...enteredNow.values()]
            .filter((t) => !entered.has(toleranceKey(t)))
            .map(({ featureKey, category }) => ({ featureKey, category, value: null })),
        ];
  const changed =
    Object.keys(scenarioPatch).length > 0 ||
    setValues.length > 0 ||
    clearValues.length > 0 ||
    tolerances.length > 0 ||
    kept.annualVolume !== now.annualVolume ||
    kept.materialGrade !== now.materialGrade ||
    kept.materialSource !== now.materialSource;
  return { scenarioPatch, setValues, clearValues, tolerances, changed };
}

export interface CostTotals {
  total: number | null;
  material: number | null;
  process: number | null;
  setup: number | null;
  tooling: number | null;
  quote: number | null;
}
export interface CostRowChange {
  id: string;
  name: string;
  kind: CostRow['kind'];
  before: number | null;
  after: number | null;
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function totalsOf(table: CostTable): CostTotals {
  const part = table.rows.find((r) => r.kind === 'part');
  const costed = table.rows.some(
    (r) => r.kind !== 'part' && r.kind !== 'group' && r.kind !== 'phase',
  );
  const value = (
    column:
      'pieceCost' | 'materialCost' | 'processCost' | 'amortizedBatchSetup' | 'tooling',
  ): number | null => (costed ? num(part?.values[column]) : null);
  return {
    total: value('pieceCost'),
    material: value('materialCost'),
    process: value('processCost'),
    setup: value('amortizedBatchSetup'),
    tooling: value('tooling'),
    quote: costed ? (table.quote?.total ?? null) : null,
  };
}

export function changedRows(before: CostTable, after: CostTable): CostRowChange[] {
  const leaves = (table: CostTable) =>
    table.rows.filter(
      (r) => r.kind !== 'part' && r.kind !== 'group' && r.kind !== 'phase',
    );
  const keyOf = (row: CostRow): string => `${row.kind}\u0000${row.name}`;
  const was = new Map(leaves(before).map((r) => [keyOf(r), r]));
  const out: CostRowChange[] = [];
  const seen = new Set<string>();
  for (const row of leaves(after)) {
    const key = keyOf(row),
      old = was.get(key);
    seen.add(key);
    const a = num(row.values.pieceCost),
      b = old ? num(old.values.pieceCost) : null;
    if (!old || a === null || b === null || Math.abs(a - b) > 1e-9)
      out.push({ id: row.id, name: row.name, kind: row.kind, before: b, after: a });
  }
  for (const [key, row] of was)
    if (!seen.has(key))
      out.push({
        id: row.id,
        name: row.name,
        kind: row.kind,
        before: num(row.values.pieceCost),
        after: null,
      });
  return out;
}
