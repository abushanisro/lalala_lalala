import type { BlankSpecDto } from '../../dto/blank-spec.dto';

export type MaterialUsageSource =
  | 'sheet_nesting'
  | 'stock_blank'
  | 'casting_charge'
  | 'molding_allowance'
  | 'scrap_allowance_fallback'
  | 'none';

export interface MaterialUsage {
  grossUsage: number;
  netUsage: number;
  scrapPct: number;
  source: MaterialUsageSource;
}

export const FALLBACK_SCRAP_PCT = 10;

const STOCK_DRIVEN_FORMS: ReadonlyArray<BlankSpecDto['form']> = [
  'round_bar',
  'hex_bar',
  'rectangular_bar',
  'square_bar',
  'plate',
  'round_tube',
  'billet',
  'extrusion',
];

export function isStockDrivenBlank(
  blankSpec:
    Pick<BlankSpecDto, 'form' | 'grossWeightKg' | 'netWeightKg'> | null | undefined,
): boolean {
  if (!blankSpec) return false;
  if (!STOCK_DRIVEN_FORMS.includes(blankSpec.form)) return false;
  return (
    blankSpec.grossWeightKg > 0 &&
    blankSpec.netWeightKg > 0 &&
    blankSpec.grossWeightKg >= blankSpec.netWeightKg
  );
}

const r6 = (n: number) => parseFloat(n.toFixed(6));
const r2 = (n: number) => parseFloat(n.toFixed(2));

export interface DeriveMaterialUsageInput {
  blankSpec: BlankSpecDto | null | undefined;
  isSheetMetal: boolean;
  engineGrossKg: number | null;
  engineNetKg: number | null;
  itemVolumeMm3: number | null | undefined;
  densityKgM3: number | null | undefined;
  cadWeightKg: number | null | undefined;
  castingMetal?: { partKg: number; chargedKg: number } | null;
  moldingGrossKg?: number | null;
}

const r4 = (n: number) => parseFloat(n.toFixed(4));
const GRAM_KG = 0.001;

export function usageAtEngineCost(
  usage: Pick<MaterialUsage, 'grossUsage' | 'netUsage'>,
  pricePerKg: number,
  engineCost: number,
): { grossUsage: number; reclaimRate: number } {
  const { grossUsage, netUsage } = usage;
  if (!(pricePerKg > 0) || !(engineCost > 0) || !(grossUsage > 0))
    return { grossUsage, reclaimRate: 0 };
  const credit = grossUsage * pricePerKg - engineCost,
    scrapKg = grossUsage - netUsage;
  if (credit > GRAM_KG * pricePerKg && scrapKg > 0)
    return { grossUsage, reclaimRate: r6(credit / scrapKg) };
  return { grossUsage: r4(Math.max(engineCost / pricePerKg, netUsage)), reclaimRate: 0 };
}

export function deriveMaterialUsage(input: DeriveMaterialUsageInput): MaterialUsage {
  const {
    blankSpec,
    isSheetMetal,
    engineGrossKg,
    engineNetKg,
    itemVolumeMm3,
    densityKgM3,
    cadWeightKg,
  } = input;

  if (isSheetMetal && engineGrossKg !== null && engineNetKg !== null) {
    const grossUsage = r6(engineGrossKg);
    const netUsage = r6(engineNetKg);
    return {
      grossUsage,
      netUsage,
      scrapPct: grossUsage > 0 ? r2(((grossUsage - netUsage) / grossUsage) * 100) : 0,
      source: 'sheet_nesting',
    };
  }

  const metal = input.castingMetal;
  if (metal && metal.partKg > 0 && metal.chargedKg >= metal.partKg) {
    const grossUsage = r6(metal.chargedKg);
    const netUsage = r6(metal.partKg);
    return {
      grossUsage,
      netUsage,
      scrapPct: r2(((grossUsage - netUsage) / grossUsage) * 100),
      source: 'casting_charge',
    };
  }

  if (blankSpec && isStockDrivenBlank(blankSpec)) {
    const grossUsage = r6(blankSpec.grossWeightKg);
    const netUsage = r6(blankSpec.netWeightKg);
    return {
      grossUsage,
      netUsage,
      scrapPct: r2(((grossUsage - netUsage) / grossUsage) * 100),
      source: 'stock_blank',
    };
  }

  const partKg = itemVolumeMm3 && densityKgM3 ? (itemVolumeMm3 * densityKgM3) / 1e9 : 0;
  if (input.moldingGrossKg != null && partKg > 0 && input.moldingGrossKg >= partKg) {
    const grossUsage = r6(input.moldingGrossKg);
    const netUsage = r6(partKg);
    return {
      grossUsage,
      netUsage,
      scrapPct: r2(((grossUsage - netUsage) / grossUsage) * 100),
      source: 'molding_allowance',
    };
  }

  const fromNet = (net: number): MaterialUsage => ({
    netUsage: r6(net),
    grossUsage: r6(net / (1 - FALLBACK_SCRAP_PCT / 100)),
    scrapPct: FALLBACK_SCRAP_PCT,
    source: 'scrap_allowance_fallback',
  });

  if (itemVolumeMm3 && densityKgM3) return fromNet((itemVolumeMm3 * densityKgM3) / 1e9);
  if (cadWeightKg != null && cadWeightKg > 0) return fromNet(cadWeightKg);
  if (engineGrossKg != null) {
    const grossUsage = r6(engineGrossKg);
    return {
      grossUsage,
      netUsage: r6(grossUsage * (1 - FALLBACK_SCRAP_PCT / 100)),
      scrapPct: FALLBACK_SCRAP_PCT,
      source: 'scrap_allowance_fallback',
    };
  }

  return { grossUsage: 0, netUsage: 0, scrapPct: 0, source: 'none' };
}
