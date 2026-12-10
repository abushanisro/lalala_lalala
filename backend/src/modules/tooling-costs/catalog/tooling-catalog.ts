import { MEMORY_DOMAINS } from '../../processes/reference-domains';

/**
 * The tooling catalog: which staged reference tables list priced tooling items, per domain.
 *
 * Nothing is copied into code. Each entry names a table already staged from memory/
 * (machining_reference_data, under the domain's source version) or the sheet-metal
 * component table, and the columns that hold the item's name and price. The service
 * reads the rows; catalogItems turns them into one shape for the Add Tooling dialog.
 *
 * Left out on purpose: 2026-Casting coreboxMaterial_lookup and stockCores_lookup are
 * staged transposed (one column per material), and the stock cores have no price;
 * toolingHeatTreatCost is a service rate per kg, not an item.
 */
export type CatalogUnit = 'each' | 'kg' | 'cavity';

export interface CatalogTableDef {
  /** The staged table: a machining_reference_data lookup key, or the sheet-metal component table. */
  table: string;
  kind: string;
  nameColumn: string;
  costColumn: string;
  unit: CatalogUnit;
  /** Columns shown after the name to tell items apart (model, size, ...). */
  detailColumns: string[];
  /** The typical quantity per tool, when the table records one. */
  quantityColumn?: string;
  /** The column that holds the price's currency, for a table priced in the seller's own currency; without one every price is USD. */
  currencyColumn?: string;
  /** The name column holds a key (vise_soft_jaws): it is shown as words (Vise soft jaws). */
  nameIsKey?: boolean;
  /** What tells items of one name apart, in words, where listing columns by their names would not read well. */
  describe?: (row: Record<string, unknown>) => string;
}

export const SHEET_METAL_COMPONENT_TABLE = 'sm_lookup_tooling_component_costs';

const dieComponents = (kind: string): CatalogTableDef => ({
  table: 'componentStandardCosts', kind, nameColumn: 'Name', costColumn: 'Cost (USD)', unit: 'each',
  detailColumns: ['Model', 'Size (mm)', 'Weight (kg)'],
});

const corebox = (table: string): CatalogTableDef => ({
  table, kind: 'Corebox', nameColumn: 'Type', costColumn: 'One Cavity Cost (USD)', unit: 'cavity', detailColumns: [],
});

/** The staged table of the workholding items bought for one part (soft jaws, locators, clamps): one published price a row. */
export const WORKHOLDING_PRICE_TABLE = 'tblWorkholdingItemPrices';

/** A workholding item by its maker's part, the piece it holds, how many make a set and whose price it is. */
function workholdingDetails(row: Record<string, unknown>): string {
  const text = (column: string) => (present(row[column]) ? String(row[column]).trim() : '');
  const maxMm = parseCatalogNumber(row['SizeMaxMm']), pack = parseCatalogNumber(row['PackQty']);
  return [
    [text('Brand'), text('PartNumber')].filter(Boolean).join(' '),
    maxMm !== null && maxMm > 0 ? `for a piece up to ${maxMm} mm` : '',
    pack !== null && pack > 1 ? `set of ${pack}` : '',
    text('Region') ? `${text('Region')} price` : '',
  ].filter(Boolean).join(', ');
}

export const TOOLING_CATALOGS: Readonly<Record<string, readonly CatalogTableDef[]>> = {
  injection_molding: [
    { table: 'cmStandardToolingComponents', kind: 'Mold component', nameColumn: 'name', costColumn: 'unit_cost_usd', unit: 'each', detailColumns: ['notes'], quantityColumn: 'quantity' },
    { table: 'digital_factory_tool_materials_usa', kind: 'Tool steel', nameColumn: 'name', costColumn: 'materialCostUsdPerKg', unit: 'kg', detailColumns: ['hardness'] },
  ],
  die_casting: [dieComponents('Die component'), corebox('coreboxMaterial')],
  sand_casting: [corebox('lookupTables_Component_tblCoreboxMaterial')],
  sheet_plastic: [
    { table: 'standardToolingComponents', kind: 'Tooling component', nameColumn: 'Name', costColumn: 'Unit Cost (USD)', unit: 'each', detailColumns: [] },
  ],
  sheet_transfer_die: [dieComponents('Die component')],
  hydroforming: [dieComponents('Die component')],
  sheet_roll_forming: [dieComponents('Roll-form component')],
  machining: [
    { table: 'tblToolCost', kind: 'Cutting tool', nameColumn: 'ToolType', costColumn: 'ToolCostUSD', unit: 'each', detailColumns: ['DiameterMm', 'ToolSeries', 'Construction'] },
    // What the machining engine prices a part's own workholding from: the same rows, so a tool it writes names its row here.
    { table: WORKHOLDING_PRICE_TABLE, kind: 'Workholding', nameColumn: 'Item', costColumn: 'Price', currencyColumn: 'Currency', unit: 'each', detailColumns: [], nameIsKey: true, describe: workholdingDetails },
  ],
  sheet_metal: [
    { table: SHEET_METAL_COMPONENT_TABLE, kind: 'Die component', nameColumn: 'component_name', costColumn: 'cost_usd', unit: 'each', detailColumns: ['model', 'size_mm', 'weight_kg'] },
  ],
};

export interface ToolingCatalogItem {
  /** dataset:table:row, stable while the staged rows are unchanged. */
  id: string;
  kind: string;
  name: string;
  details: string;
  unitCostUsd: number;
  unit: CatalogUnit;
  typicalQuantity: number | null;
  source: { dataset: string; table: string; row: number };
  /** The price as its table states it, when that is not in US dollars: unitCostUsd is this, converted. */
  listPrice?: { amount: number; currency: string };
}

/** The id of a catalog item: its staged data set, table and row. */
export const catalogItemId = (dataset: string, table: string, row: number): string => `${dataset}:${table}:${row}`;

/** A key as words: vise_soft_jaws is "Vise soft jaws". */
const keyAsWords = (key: string): string => { const words = key.replace(/_/g, ' ').trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

/** A staged cell as a number: numbers as-is, text with thousands separators parsed; blank or text is null, never 0. */
export function parseCatalogNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/,/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const present = (v: unknown) => v !== null && v !== undefined && v !== '';

/**
 * The priced items of one staged table; rows with no name or price are listed as unpriced, not costed at zero. A price in another
 * currency than the US dollar is converted with `toUsd` (the caller's exchange rates) and keeps its own figure as listPrice; with
 * no rate on file it is unpriced too, never passed on as dollars.
 */
export function catalogItems(
  def: CatalogTableDef,
  dataset: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  toUsd?: (amount: number, currency: string) => number | null,
): { items: ToolingCatalogItem[]; unpriced: string[] } {
  const items: ToolingCatalogItem[] = [];
  const unpriced: string[] = [];
  rows.forEach((r, row) => {
    const raw = present(r[def.nameColumn]) ? String(r[def.nameColumn]).trim() : '';
    const name = raw && def.nameIsKey ? keyAsWords(raw) : raw;
    const price = parseCatalogNumber(r[def.costColumn]);
    if (!name || price === null) {
      unpriced.push(name || `(row ${row}: no name)`);
      return;
    }
    const currency = def.currencyColumn && present(r[def.currencyColumn]) ? String(r[def.currencyColumn]).trim().toUpperCase() : 'USD';
    const cost = currency === 'USD' ? price : (toUsd?.(price, currency) ?? null);
    if (cost === null) {
      unpriced.push(`${name} (priced in ${currency}, with no rate to the US dollar on file)`);
      return;
    }
    items.push({
      id: catalogItemId(dataset, def.table, row),
      kind: def.kind,
      name,
      details: def.describe ? def.describe(r) : def.detailColumns.filter((c) => present(r[c])).map((c) => `${c} ${r[c]}`).join(', '),
      unitCostUsd: cost,
      unit: def.unit,
      typicalQuantity: def.quantityColumn ? parseCatalogNumber(r[def.quantityColumn]) : null,
      source: { dataset, table: def.table, row },
      ...(currency === 'USD' ? {} : { listPrice: { amount: price, currency } }),
    });
  });
  return { items, unpriced };
}

const DOMAIN_LABELS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(MEMORY_DOMAINS.map((d) => [d.key, d.label])),
  machining: 'Machining',
  sheet_metal: 'Sheet Metal',
};

/** The domains that have a tooling catalog, with their display labels. */
export const catalogDomains = () => Object.keys(TOOLING_CATALOGS).map((key) => ({ key, label: DOMAIN_LABELS[key] ?? key }));

/** The staged source version of a memory/ domain (null for machining and sheet metal, which have their own). */
export const memorySourceVersion = (domain: string) => MEMORY_DOMAINS.find((d) => d.key === domain)?.sourceVersion ?? null;

/** Why a tooling row's catalog source cannot be saved, or null when it can: it must name an item of its own process's catalog, and a custom item has none. */
export function catalogSourceProblem(
  row: { process: string | null; source: string | null; isCustom: boolean },
  catalog: { label: string; items: ReadonlyArray<{ id: string }> } | null,
): string | null {
  if (!row.source) return null;
  if (row.isCustom) return 'A custom item has no catalog source';
  if (!row.process || !catalog) return 'A catalog item needs its manufacturing process';
  if (!catalog.items.some((i) => i.id === row.source)) return `${row.source} is not an item of the ${catalog.label} tooling catalog`;
  return null;
}
