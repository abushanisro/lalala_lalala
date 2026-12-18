export const REFERENCE_TOOL_SHOP_LOCATION = 'USA';

export const TOOL_SHOP_SETTINGS_KEY = 'digital_factory_settings_usa';
export const TOOL_SHOP_MATERIALS_KEY = 'digital_factory_tool_materials_usa';

export function toolShopLocationSlug(location: string): string {
  return location
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function toolShopKeysOf(
  location: string | null | undefined,
): { settings: string; materials: string } | null {
  const slug = location ? toolShopLocationSlug(location) : '';
  if (!slug || slug === toolShopLocationSlug(REFERENCE_TOOL_SHOP_LOCATION)) return null;
  return {
    settings: `digital_factory_settings_${slug}`,
    materials: `digital_factory_tool_materials_${slug}`,
  };
}

export interface StagedToolShopRow {
  key: string;
  raw: unknown;
}

export function toolShopRowsFor(
  staged: readonly StagedToolShopRow[],
  location: string | null | undefined,
): {
  rows: Record<string, Record<string, unknown>[] | undefined>;
  location: string;
} {
  const tableRows = (key: string): Record<string, unknown>[] | undefined => {
    const raw = staged.find((r) => r.key === key)?.raw;
    const inner: unknown =
      raw != null && typeof raw === 'object' && 'rows' in raw ? raw.rows : raw;
    return Array.isArray(inner) && inner.length > 0
      ? (inner as Record<string, unknown>[])
      : undefined;
  };
  const own = toolShopKeysOf(location);
  const ownSettings = own ? tableRows(own.settings) : undefined;
  const ownMaterials = own ? tableRows(own.materials) : undefined;
  return {
    rows: {
      [TOOL_SHOP_SETTINGS_KEY]: ownSettings ?? tableRows(TOOL_SHOP_SETTINGS_KEY),
      [TOOL_SHOP_MATERIALS_KEY]: ownMaterials ?? tableRows(TOOL_SHOP_MATERIALS_KEY),
    },
    location: ownSettings && location ? location : REFERENCE_TOOL_SHOP_LOCATION,
  };
}

export interface ToolShop {
  name: string;
  location?: string;
  designUsdPerHr: number;
  machiningUsdPerHr: number;
  assemblyUsdPerHr: number;
  tryoutUsdPerHr: number;
  toolSteel: { name: string; usdPerKg: number; densityKgM3?: number | null };
}

type Rows = Readonly<Record<string, readonly Record<string, unknown>[] | undefined>>;
const num = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);

export function resolveToolShop(
  rows: Rows,
  name = 'Default',
  location: string = REFERENCE_TOOL_SHOP_LOCATION,
): { shop: ToolShop | null; missing: string[] } {
  const settings = (rows.digital_factory_settings_usa ?? []).find((r) => r.name === name);
  if (!settings)
    return { shop: null, missing: [`tool shop ${name} (digital_factory_settings_usa)`] };
  const missing: string[] = [];
  const rate = (field: string) => {
    const n = num(settings[field]);
    if (n == null || n <= 0) missing.push(`tool shop ${name}: ${field}`);
    return n ?? NaN;
  };
  const steelName =
    typeof settings.defaultToolMaterialName === 'string'
      ? settings.defaultToolMaterialName.trim()
      : '';
  const steel = (rows.digital_factory_tool_materials_usa ?? []).find(
    (r) => r.name === steelName,
  );
  const steelPrice = num(steel?.materialCostUsdPerKg);
  if (!steelName || steelPrice == null || steelPrice <= 0)
    missing.push(
      `tool shop ${name}: the price of its default tool material ${steelName || '(none named)'}`,
    );
  const shop: ToolShop = {
    name,
    location,
    designUsdPerHr: rate('designRateUsdPerHr'),
    machiningUsdPerHr: rate('machiningRateUsdPerHr'),
    assemblyUsdPerHr: rate('assemblyRateUsdPerHr'),
    tryoutUsdPerHr: rate('tryoutRateUsdPerHr'),
    toolSteel: {
      name: steelName,
      usdPerKg: steelPrice ?? NaN,
      densityKgM3: num(steel?.densityKgPerM3),
    },
  };
  return missing.length ? { shop: null, missing } : { shop, missing: [] };
}
