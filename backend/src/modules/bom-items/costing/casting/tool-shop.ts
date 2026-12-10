// A tool shop of the Digital Factory (memory Plastic Modeling/process, staged with source_version 2026-Plastic): its hourly rates and the
// tool steel it builds with by default. The die-casting and forging dies are priced at its rates (die-tooling.ts); so is a hydroform tool.
// Pure: the caller loads the staged rows.
//
// A location can have a tool shop of its own: its two tables are staged beside the reference's under keys of their own
// (digital_factory_settings_india, digital_factory_tool_materials_india: India's tool room, migration 1227), so no reader of the
// reference's keys ever picks them up by accident, and the caller chooses them with toolShopRowsFor. Every figure is in USD whatever
// the location, as the field names say. A location with none is priced at the reference's (USA) shop, as before.

/** The reference's own location: the tool shop every location without one of its own is priced at. */
export const REFERENCE_TOOL_SHOP_LOCATION = 'USA';

/** The two staged tables of the reference's tool shop. */
export const TOOL_SHOP_SETTINGS_KEY = 'digital_factory_settings_usa';
export const TOOL_SHOP_MATERIALS_KEY = 'digital_factory_tool_materials_usa';

/** A location as it is written in a staged key: lower case, anything but letters and digits as an underscore ("W. Europe" -> "w_europe"). */
export function toolShopLocationSlug(location: string): string {
  return location.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** The staged keys of a location's own tool shop; null for the reference's location and for no location. */
export function toolShopKeysOf(location: string | null | undefined): { settings: string; materials: string } | null {
  const slug = location ? toolShopLocationSlug(location) : '';
  if (!slug || slug === toolShopLocationSlug(REFERENCE_TOOL_SHOP_LOCATION)) return null;
  return { settings: `digital_factory_settings_${slug}`, materials: `digital_factory_tool_materials_${slug}` };
}

export interface StagedToolShopRow { key: string; raw: unknown }

/**
 * The tool shop tables for a costing location, under the reference's key names (so every reader finds them where it always did):
 * the location's own table where one is staged, else the reference's. `location` is the costing location's own only when its
 * settings (the rates) are: a location with only the reference's rates is the reference's shop.
 */
export function toolShopRowsFor(staged: readonly StagedToolShopRow[], location: string | null | undefined): {
  rows: Record<string, Record<string, unknown>[] | undefined>; location: string;
} {
  const tableRows = (key: string): Record<string, unknown>[] | undefined => {
    const raw = staged.find((r) => r.key === key)?.raw;
    const inner: unknown = raw != null && typeof raw === 'object' && 'rows' in raw ? raw.rows : raw;
    return Array.isArray(inner) && inner.length > 0 ? (inner as Record<string, unknown>[]) : undefined;
  };
  const own = toolShopKeysOf(location);
  const ownSettings = own ? tableRows(own.settings) : undefined;
  const ownMaterials = own ? tableRows(own.materials) : undefined;
  return {
    rows: { [TOOL_SHOP_SETTINGS_KEY]: ownSettings ?? tableRows(TOOL_SHOP_SETTINGS_KEY), [TOOL_SHOP_MATERIALS_KEY]: ownMaterials ?? tableRows(TOOL_SHOP_MATERIALS_KEY) },
    location: ownSettings && location ? location : REFERENCE_TOOL_SHOP_LOCATION,
  };
}

export interface ToolShop {
  name: string;
  /**
   * The location whose tool shop this is: the costing location where a tool shop is staged for it, else the reference's (USA).
   * Absent on a shop resolved without a location: the reference's.
   */
  location?: string;
  designUsdPerHr: number;
  machiningUsdPerHr: number;
  assemblyUsdPerHr: number;
  tryoutUsdPerHr: number;
  /** Its default tool material (defaultToolMaterialName), priced from the tool materials table, with its density (kg/m³) when the table gives one. */
  toolSteel: { name: string; usdPerKg: number; densityKgM3?: number | null };
}

type Rows = Readonly<Record<string, readonly Record<string, unknown>[] | undefined>>;
const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** The tool shop `name` from the staged digital_factory_settings_usa and digital_factory_tool_materials_usa rows; what it lacks, named. */
export function resolveToolShop(rows: Rows, name = 'Default', location: string = REFERENCE_TOOL_SHOP_LOCATION): { shop: ToolShop | null; missing: string[] } {
  const settings = (rows.digital_factory_settings_usa ?? []).find((r) => r.name === name);
  if (!settings) return { shop: null, missing: [`tool shop ${name} (digital_factory_settings_usa)`] };
  const missing: string[] = [];
  const rate = (field: string) => {
    const n = num(settings[field]);
    if (n == null || n <= 0) missing.push(`tool shop ${name}: ${field}`);
    return n ?? NaN;
  };
  const steelName = typeof settings.defaultToolMaterialName === 'string' ? settings.defaultToolMaterialName.trim() : '';
  const steel = (rows.digital_factory_tool_materials_usa ?? []).find((r) => r.name === steelName);
  const steelPrice = num(steel?.materialCostUsdPerKg);
  if (!steelName || steelPrice == null || steelPrice <= 0) missing.push(`tool shop ${name}: the price of its default tool material ${steelName || '(none named)'}`);
  const shop: ToolShop = {
    name, location, designUsdPerHr: rate('designRateUsdPerHr'), machiningUsdPerHr: rate('machiningRateUsdPerHr'),
    assemblyUsdPerHr: rate('assemblyRateUsdPerHr'), tryoutUsdPerHr: rate('tryoutRateUsdPerHr'),
    toolSteel: { name: steelName, usdPerKg: steelPrice ?? NaN, densityKgM3: num(steel?.densityKgPerM3) },
  };
  return missing.length ? { shop: null, missing } : { shop, missing: [] };
}
