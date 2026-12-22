import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';
import type { FieldCommit } from '@/lib/costing/sand-scenario';
import { partProcessGroup } from '@/lib/features/part-status';
import type { FeatureNodeV2 } from '@/lib/types/manufacturing';

export type StockMachiningSummary = NonNullable<CostSummaryDto['stockMachining']>;
export type StockMachiningStock = NonNullable<StockMachiningSummary['stock']>;
export type StockMachiningOption = StockMachiningSummary['options'][number];
export type StockMachiningSaw = NonNullable<StockMachiningSummary['saw']>;
export type StockMachiningRoughing = NonNullable<StockMachiningSummary['roughing']>;
export type RoughingOption = StockMachiningRoughing['options'][number];
export type PlateCutOption = RoughingOption['processes'][number];

export const STOCK_MACHINING_PROCESS_GROUP = 'Stock Machining';

export function isStockMachiningItem(item: BOMItem | null | undefined): boolean {
  return !!item && partProcessGroup(item, null) === STOCK_MACHINING_PROCESS_GROUP;
}

export const STOCK_MACHINING_SCENARIO_KEYS = {
  form: 'stockForm',
  allowanceMm: 'stockAllowanceMm',
  barEndMm: 'stockRemnantMm',
  scrapCredit: 'stockScrapCredit',
  roughingTechnique: 'stockRoughingTechnique',
} as const;

export const STOCK_FORM_LABELS: Readonly<Record<string, string>> = {
  round_bar: 'Round bar',
  hex_bar: 'Hex bar',
  rectangular_bar: 'Rectangular bar',
  square_bar: 'Square bar',
  plate: 'Plate',
  round_tube: 'Round tube',
  billet: 'Billet',
};
export const stockFormLabel = (form: string): string => STOCK_FORM_LABELS[form] ?? form;

export const ROUGHING_TECHNIQUE_LABELS: Readonly<Record<string, string>> = {
  all_bulk_milling: 'All Bulk Milling',
  perimeter_milling_dropoff: 'Perimeter Milling with Drop-off',
  plate_cutting_dropoff: 'Plate Cutting with Drop-off',
};
export const roughingTechniqueLabel = (technique: string): string =>
  ROUGHING_TECHNIQUE_LABELS[technique] ?? technique;

export interface StockMachiningOverrides {
  form: string | null;
  allowanceMm: number | null;
  barEndMm: number | null;
  scrapCredit: boolean | null;
  roughingTechnique: string | null;
}

const nonNegative = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const flag = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

export function stockMachiningOverridesOf(
  overrides: Record<string, unknown> | null | undefined,
): StockMachiningOverrides {
  const form = overrides?.[STOCK_MACHINING_SCENARIO_KEYS.form];
  const technique = overrides?.[STOCK_MACHINING_SCENARIO_KEYS.roughingTechnique];
  return {
    form: typeof form === 'string' && form in STOCK_FORM_LABELS ? form : null,
    allowanceMm: nonNegative(overrides?.[STOCK_MACHINING_SCENARIO_KEYS.allowanceMm]),
    barEndMm: nonNegative(overrides?.[STOCK_MACHINING_SCENARIO_KEYS.barEndMm]),
    scrapCredit: flag(overrides?.[STOCK_MACHINING_SCENARIO_KEYS.scrapCredit]),
    roughingTechnique:
      typeof technique === 'string' && technique in ROUGHING_TECHNIQUE_LABELS
        ? technique
        : null,
  };
}

export function parseNonNegative(text: string): FieldCommit {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : 'invalid';
}

export const flagValue = (v: boolean | null): '' | 'on' | 'off' =>
  v == null ? '' : v ? 'on' : 'off';
export const flagOf = (value: string): boolean | null =>
  value === 'on' ? true : value === 'off' ? false : null;

const num = (n: number) =>
  Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
const mm = (n: number) => `${num(n)} mm`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export const isPlateStock = (stock: StockMachiningStock): boolean =>
  stock.stockWidthMm != null;

const isBlockLike = (form: string) => form === 'plate' || form === 'billet';

export function neededLine(stock: StockMachiningStock): string {
  const a = num(stock.requiredAMm);
  const b = stock.requiredBMm;
  const length = stock.requiredLengthMm;
  if (isBlockLike(stock.form))
    return `needs ${length != null ? `${num(length)} × ` : ''}${b != null ? `${num(b)} × ` : ''}${mm(stock.requiredAMm)}`;
  const section =
    stock.form === 'round_bar'
      ? `Ø${a} mm`
      : stock.form === 'round_tube'
        ? `Ø${a} mm${b != null ? ` over a ${mm(b)} bore` : ''}`
        : stock.form === 'hex_bar'
          ? `${a} mm across flats`
          : b != null
            ? `${a} × ${mm(b)}`
            : `${a} mm a side`;
  return `needs ${section}${length != null ? `, ${mm(length)} long` : ''}`;
}

export function allowanceLine(stock: StockMachiningStock): string {
  const a = stock.allowance;
  if (!a) return `${mm(stock.endAllowanceMm)} each end`;
  const end = `${mm(a.endMm)} each end`;
  if (stock.form === 'round_bar' || stock.form === 'round_tube')
    return `${mm(a.widthMm)} a side on the diameter · ${end}`;
  if (stock.form === 'hex_bar') return `${mm(a.widthMm)} a side on the flats · ${end}`;
  if (a.widthMm === a.heightMm) return `${mm(a.widthMm)} a side · ${end}`;
  return `${mm(a.widthMm)} a side on the width · ${mm(a.heightMm)} a side on the ${isBlockLike(stock.form) ? 'thickness' : 'height'} · ${end}`;
}

export function allowanceRulePlaceholder(stock: StockMachiningStock | null): string {
  const a = stock?.allowance;
  if (!a || a.setInCostGuide) return 'the stock rule';
  return a.widthMm === a.heightMm
    ? `${num(a.widthMm)} (the stock rule)`
    : `${num(a.widthMm)} and ${num(a.heightMm)} (the stock rule)`;
}

export function pieceLine(stock: StockMachiningStock): string {
  const { lengthMm, widthMm, thicknessMm } = stock.piece;
  return widthMm != null && thicknessMm != null
    ? `${num(lengthMm)} × ${num(widthMm)} × ${mm(thicknessMm)}`
    : `${mm(lengthMm)} long`;
}

export function yieldLine(
  stock: StockMachiningStock,
  technique: string | null = null,
): string {
  if (!isPlateStock(stock))
    return `${plural(stock.partsPerStock, 'piece')} per ${mm(stock.stockLengthMm)} bar`;
  if (stock.virtualPlate)
    return 'A plate cut to the blank (larger than the standard plate)';
  const made =
    technique === 'perimeter_milling_dropoff'
      ? 'outline'
      : technique === 'plate_cutting_dropoff'
        ? 'cut blank'
        : 'blank';
  return `${plural(stock.partsPerStock, made)} per ${num(stock.stockLengthMm)} × ${mm(stock.stockWidthMm ?? 0)} plate`;
}

export function lossLine(
  stock: StockMachiningStock,
  technique: string | null = null,
): string {
  if (technique === 'perimeter_milling_dropoff')
    return `${mm(stock.cutWidthMm)} cutter width between parts and to the plate's edge`;
  if (technique === 'plate_cutting_dropoff')
    return `${mm(stock.cutWidthMm)} between cut parts`;
  const cut = `${mm(stock.cutWidthMm)} ${stock.cutOff === 'parting' ? 'parting cut' : 'saw kerf'} between pieces`;
  return stock.barEndMm != null ? `${cut} · ${mm(stock.barEndMm)} bar end` : cut;
}

export function quotedDropoff(s: Pick<StockMachiningSummary, 'roughing'>): string | null {
  const technique = s.roughing?.technique ?? null;
  return technique != null && technique !== 'all_bulk_milling' ? technique : null;
}

export function batchLine(stock: StockMachiningStock): string {
  return `${plural(stock.stocksForBatch, isPlateStock(stock) ? 'plate' : 'bar')} for the batch`;
}

export function bundleLine(
  saw: StockMachiningSaw,
  stock: StockMachiningStock | null,
): string {
  return stock && isPlateStock(stock)
    ? 'one plate at a time'
    : `${plural(saw.bundleBars, 'bar')} a cut`;
}

export function sawTimesLine(saw: StockMachiningSaw): string {
  return `cut ${num(saw.cutSec)} s · feed ${num(saw.feedSec)} s · load ${num(saw.loadSec)} s · unload ${num(saw.unloadSec)} s = ${num(saw.cycleSec)} s a piece`;
}

export function optionCostLine(
  option: StockMachiningOption,
  currencySymbol: string,
): string | null {
  if (option.materialCost == null) return null;
  const stock = `${currencySymbol}${option.materialCost.toFixed(2)}`;
  return option.sawCost != null && option.sawCost > 0
    ? `${stock} + ${currencySymbol}${option.sawCost.toFixed(2)} saw`
    : stock;
}

export function roughingCostLine(
  option: RoughingOption,
  currencySymbol: string,
): string | null {
  if (option.materialCost == null) return null;
  const plate = `${currencySymbol}${option.materialCost.toFixed(2)} plate`;
  const cut = option.separation;
  return cut?.cost != null
    ? `${plate} + ${currencySymbol}${cut.cost.toFixed(2)} ${cut.process}`
    : plate;
}

export function roughingYieldLine(option: RoughingOption): string | null {
  const parts = [
    ...(option.partsPerPlate != null ? [`${option.partsPerPlate} per plate`] : []),
    ...(option.bulkVolumeMm3 != null
      ? [
          `${option.bulkVolumeMm3.toLocaleString('en-US', { maximumFractionDigits: 2 })} mm³ left for the mill`,
        ]
      : []),
  ];
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function plateCutLine(process: PlateCutOption, currencySymbol: string): string {
  if (process.unavailable) return `${process.process}: ${process.unavailable}`;
  const cost =
    process.materialCost != null && process.cutCost != null
      ? ` · ${currencySymbol}${process.materialCost.toFixed(2)} plate + ${currencySymbol}${process.cutCost.toFixed(2)} cut`
      : '';
  return `${process.process}${process.chosen ? ' (quoted)' : ''}${process.partsPerPlate != null ? ` · ${process.partsPerPlate} per plate` : ''}${cost}`;
}

export const MATERIAL_STOCK_STEP = 'Material Stock';

export interface MaterialStockFeature {
  key: 'curved' | 'planar';
  label: string;
  featureType: string;
  faceIds: number[];
}

export function materialStockFeatures(
  s: Pick<StockMachiningSummary, 'asSuppliedFaceIds'>,
): MaterialStockFeature[] {
  const all: MaterialStockFeature[] = [
    {
      key: 'curved',
      label: 'As Supplied // CurvedWall',
      featureType: 'CurvedWall',
      faceIds: [...s.asSuppliedFaceIds.curvedWall],
    },
    {
      key: 'planar',
      label: 'As Supplied // PlanarFace',
      featureType: 'PlanarFace',
      faceIds: [...s.asSuppliedFaceIds.planarFace],
    },
  ];
  return all.filter((f) => f.faceIds.length > 0);
}

export function facesHighlight(
  id: string,
  featureType: string,
  faceIds: readonly number[],
): FeatureNodeV2 | null {
  if (faceIds.length === 0) return null;
  return {
    id,
    feature_type: featureType as FeatureNodeV2['feature_type'],
    occurrences: [{ centroid: [0, 0, 0], face_ids: [...faceIds] }],
    centroidFromFaces: true,
  };
}
