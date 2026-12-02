/**
 * The researched cutting tool prices (tblToolPrice, memory/machining/tooling/tblToolPrice.csv, migration 1184): the price of a tool the
 * reference export does not price, read on its seller's own page, for the USA and for India.
 *
 * One tool life costs (Price + Regrinds x RegrindPrice) / (LivesPerTool x (1 + Regrinds)): an insert has LivesPerTool cutting edges; a
 * solid tool has one life, and more only where a regrind count and a regrind price are both on file. A row covers the diameters
 * DiameterMinMm to DiameterMaxMm (0 to 0: any size). Prices are in the row's own currency.
 */
export interface ToolPriceRow {
  Region: string;
  ToolType: string;
  ToolSeries: string;
  ToolMaterial: string;
  Construction: string;
  DiameterMinMm: number;
  DiameterMaxMm: number;
  ListedSizeMm: number;
  Price: number;
  Currency: string;
  LivesPerTool: number;
  Regrinds: number;
  RegrindPrice: number | null;
  ToolLifeMin: number | null;
  LifeBasis: string | null;
  Brand: string | null;
  PartNumber: string | number | null;
  Seller: string;
  Source: string;
  RetrievedOn: string;
  Basis: string;
}

export const TOOL_PRICE_TABLE = 'tblToolPrice';

/** The regions the price table is kept for, by the costing location's name. A location with no rows of its own reads the USA's. */
export function toolPriceRegion(location: string | null | undefined): 'USA' | 'India' {
  return /^\s*(india|in)\s*$/i.test(location ?? '') ? 'India' : 'USA';
}

/** What one tool life costs, in the row's currency. */
export function oneToolLife(row: Pick<ToolPriceRow, 'Price' | 'LivesPerTool' | 'Regrinds' | 'RegrindPrice'>): number {
  const regrinds = row.Regrinds > 0 && row.RegrindPrice != null ? row.Regrinds : 0;
  return (row.Price + regrinds * (row.RegrindPrice ?? 0)) / (row.LivesPerTool * (1 + regrinds));
}

export interface ToolPriceWant {
  region: 'USA' | 'India';
  toolType: string;
  toolSeries?: string | null;
  construction?: string | null;
  /** The tool's size; null for a tool priced for any size (an insert). */
  diameterMm: number | null;
}

/**
 * The price row of a tool in a region: of its type (and series and construction when the caller names them), whose diameter band holds
 * the tool's size, or the row priced for any size. Null when the region has none: nothing is read from another tool, and a size
 * outside every band has no price.
 */
export function findToolPrice(rows: readonly ToolPriceRow[], want: ToolPriceWant): ToolPriceRow | null {
  const own = rows.filter((r) => r.Region === want.region && r.ToolType === want.toolType
    && (want.toolSeries == null || r.ToolSeries === want.toolSeries)
    && (want.construction == null || r.Construction === want.construction));
  const anySize = own.find((r) => r.DiameterMinMm === 0 && r.DiameterMaxMm === 0);
  const size = want.diameterMm;
  if (size == null) return anySize ?? null;
  return own.find((r) => !(r.DiameterMinMm === 0 && r.DiameterMaxMm === 0) && size >= r.DiameterMinMm && size <= r.DiameterMaxMm) ?? anySize ?? null;
}

/** The largest size a tool is priced at in a region (the top of its widest band); null when it has no sized row there. */
export function largestPricedSize(rows: readonly ToolPriceRow[], want: Omit<ToolPriceWant, 'diameterMm'>): number | null {
  const tops = rows.filter((r) => r.Region === want.region && r.ToolType === want.toolType
    && (want.toolSeries == null || r.ToolSeries === want.toolSeries)
    && (want.construction == null || r.Construction === want.construction)
    && !(r.DiameterMinMm === 0 && r.DiameterMaxMm === 0)).map((r) => r.DiameterMaxMm);
  return tops.length > 0 ? Math.max(...tops) : null;
}

/** The row as the lookup-table viewer finds it. */
export function toolPriceKey(row: ToolPriceRow): Record<string, string | number> {
  return { Region: row.Region, ToolType: row.ToolType, ToolSeries: row.ToolSeries, Construction: row.Construction, DiameterMinMm: row.DiameterMinMm, DiameterMaxMm: row.DiameterMaxMm };
}
