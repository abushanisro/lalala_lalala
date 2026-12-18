import { STOCK_MACHINING_PROCESS_GROUP } from '@/lib/costing/stock-machining-view';

const CATALOG_FAMILIES: ReadonlySet<string> = new Set([
  'sheet_metal',
  'plastic_molded',
  'sand_cast',
]);

export function showsCatalogOperations(family: string): boolean {
  return CATALOG_FAMILIES.has(family);
}

export function isMachiningTreeFamily(family: string): boolean {
  return family !== '' && !CATALOG_FAMILIES.has(family);
}

export function showsStepTextRows(family: string): boolean {
  return !FEATURE_ONLY_FAMILIES.has(family);
}

const FEATURE_ONLY_FAMILIES: ReadonlySet<string> = new Set([
  'sand_cast',
  'forged',
  'powder_metal',
  'composite',
  'additive',
  'bar_tube',
  'roto_blow',
  'plastic_molded',
]);

export function wholePartLabel(family: string): string {
  return family === 'sand_cast' || family === 'die_cast' || family === 'investment_cast'
    ? 'Whole casting'
    : 'Whole part';
}

const MACHINED_FAMILIES: ReadonlySet<string> = new Set(['milled', 'turned', 'mill_turn']);

export function firstStepHoldsUnclaimedFeatures(family: string): boolean {
  return MACHINED_FAMILIES.has(family);
}

export function isStockStep(
  line: { processGroup?: string | null; stockStep?: boolean } | null | undefined,
): boolean {
  return line?.processGroup === STOCK_MACHINING_PROCESS_GROUP || line?.stockStep === true;
}

export const PART_SETUP_STEP = 'Part Setup';

export function makesNoFeature(
  step: { process: string },
  line: Parameters<typeof isStockStep>[0],
): boolean {
  return isStockStep(line) || step.process === PART_SETUP_STEP;
}
