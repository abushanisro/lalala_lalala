export const MACHINING_STOCK_EXTRACTION_VERSION = 'stk_v3';

export const READABLE_MACHINING_STOCK_VERSIONS: readonly string[] = [
  'stk_v1',
  'stk_v2',
  MACHINING_STOCK_EXTRACTION_VERSION,
];

export type MachiningStockSummary = Readonly<Record<string, unknown>>;
