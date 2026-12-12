/**
 * The stock envelope a Stock Machining part is priced from: the cad-engine's "stock" result for a machined part (machining/stock_envelope.py,
 * in machining_features), stored as feature_graph.summary.machiningStock (auto-fill.service machiningStock()). An analysis carrying another
 * version (or none) is measured again by the part's next analysis, which starts by itself.
 */
export const MACHINING_STOCK_EXTRACTION_VERSION = 'stk_v3';

/**
 * The stock measurements the costing reads. stk_v2 (2026-12-11) changed only which axis is chosen where stocks of one size tie: the one with
 * a bore through the whole part, so tube is weighed (a block holding a ring's bore). stk_v3 (2026-12-12) keeps that only where a tube round
 * the bore is no more stock than the block: stk_v2 measured a plate with a hole through its middle along the hole. An older measurement is
 * right for every other part, so it is still read: a Stock Machining part is measured again by its next analysis (analysis-status
 * PROCESS_MEASUREMENT), and any other machined part when it is next analysed.
 */
export const READABLE_MACHINING_STOCK_VERSIONS: readonly string[] = ['stk_v1', 'stk_v2', MACHINING_STOCK_EXTRACTION_VERSION];

/**
 * The summary's stock measurement, as stored: its top-level keys camelCase (extractionVersion, axis, axisSource, lengthMm, round, rect, hex,
 * bore, endFaces, stockSurface, plate), the objects inside as the cad-engine writes them, snake_case.
 *
 * plate is the part as a piece cut out of plate (the engine's "plate" block, with its own version, plt_v1): normal, thickness_mm and the
 * outline seen along the normal (perimeter_mm, area_mm2, rect { length_mm, width_mm, angle_deg }, openings { count, perimeter_mm,
 * area_mm2 }). It was added to stk_v1 without a new stock version: null on an analysis made before it, and when the engine could not
 * measure it.
 */
export type MachiningStockSummary = Readonly<Record<string, unknown>>;
