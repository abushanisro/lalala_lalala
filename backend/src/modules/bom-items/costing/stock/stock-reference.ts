import {
  partingRingsOf,
  preferredSizesOf,
  type AllowanceRule,
  type PreferredSize,
  type UnitSystem,
} from './stock-sizing';

import type { SandReference } from '../casting/sand/sand-reference';

export interface StockAllowanceRule {
  lengthWidthMm: number;
  thicknessMm: number;
}

export interface StockReference {
  allowance: StockAllowanceRule;
  hexAllowance: AllowanceRule;
  idTrimAllowanceMm: number;
  barLengthMm: number;
  plate: {
    lengthMm: number;
    widthMm: number;
    triggerWidthMm: number;
    triggerHeightOverWidth: number;
  };
  kerfMm: number;
  maxBundle: number;
  scrapCredit: boolean;
  barEndMm: number | null;
  scrapRecoveryPercent: number | null;
  roughingTechnique: string;
  preferredSizes: Readonly<Record<UnitSystem, readonly PreferredSize[]>>;
  partingRings: readonly { diameterMm: number; ringWidthMm: number }[];
}

const NUMBERS = [
  'stockLengthWidthAllowance',
  'stockThicknessAllowance',
  'maxStockAllowance',
  'hexPercentStockAllowance',
  'hexMinStockWidthAllowance',
  'idStockTrimAllowance',
  'standardStockLength',
  'standardPlateLength',
  'standardPlateWidth',
  'minPlateTriggerWidth',
  'maxPlateTriggerHeightOverWidth',
  'bandSawKerf',
  'maxPartsPerBundleBandSaw',
] as const;
const FLAGS = ['enableScrapMaterialCredit'] as const;
const positive = (v: number | null | undefined): number | null =>
  v != null && Number.isFinite(v) && v > 0 ? v : null;
const TEXTS = ['defaultRoughingTechnique'] as const;
const ALLOWANCE_RULE = ['stockLengthWidthAllowance', 'stockThicknessAllowance'] as const;
export const STOCK_ALLOWANCE_RULE_MIGRATION = 1280;
const TABLES = ['tblPreferredSizes', 'tblPartingRingWidth'] as const;

export function stockReference(ref: SandReference): {
  reference: StockReference | null;
  missing: string[];
} {
  const missing = [
    ...NUMBERS.filter((n) => ref.number(n) == null).map(
      (n) => `Stock Machining variable ${n}`,
    ),
    ...FLAGS.filter((n) => ref.flag(n) == null).map(
      (n) => `Stock Machining variable ${n} (true or false)`,
    ),
    ...TEXTS.filter((n) => !ref.text(n)?.trim()).map(
      (n) => `Stock Machining variable ${n}`,
    ),
    ...TABLES.filter((t) => ref.table(t).length === 0).map(
      (t) => `Stock Machining lookup ${t} (migration 1114)`,
    ),
  ].map((m) =>
    ALLOWANCE_RULE.some((n) => m === `Stock Machining variable ${n}`)
      ? `${m} (migration ${STOCK_ALLOWANCE_RULE_MIGRATION})`
      : m,
  );
  if (missing.length) return { reference: null, missing };
  const n = (name: (typeof NUMBERS)[number]) => ref.number(name)!;
  return {
    reference: {
      allowance: {
        lengthWidthMm: n('stockLengthWidthAllowance'),
        thicknessMm: n('stockThicknessAllowance'),
      },
      hexAllowance: {
        percent: n('hexPercentStockAllowance'),
        minMm: n('hexMinStockWidthAllowance'),
        maxMm: n('maxStockAllowance'),
      },
      idTrimAllowanceMm: n('idStockTrimAllowance'),
      barLengthMm: n('standardStockLength'),
      plate: {
        lengthMm: n('standardPlateLength'),
        widthMm: n('standardPlateWidth'),
        triggerWidthMm: n('minPlateTriggerWidth'),
        triggerHeightOverWidth: n('maxPlateTriggerHeightOverWidth'),
      },
      kerfMm: n('bandSawKerf'),
      maxBundle: n('maxPartsPerBundleBandSaw'),
      scrapCredit: ref.flag('enableScrapMaterialCredit')!,
      barEndMm: positive(ref.number('stockBarEndRemnant')),
      scrapRecoveryPercent: positive(ref.number('scrapRecoveryPercent')),
      roughingTechnique: ref.text('defaultRoughingTechnique')!.trim(),
      preferredSizes: {
        US: preferredSizesOf(ref, 'US'),
        metric: preferredSizesOf(ref, 'metric'),
      },
      partingRings: partingRingsOf(ref),
    },
    missing: [],
  };
}
