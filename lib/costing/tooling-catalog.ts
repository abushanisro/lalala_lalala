import type { ToolingCatalogDomain, ToolingCatalogItem } from "@/lib/api/tooling-catalogs";

/** The Add Tooling form fields a catalog item fills. A per-kg or per-cavity item starts at one unit for the user to set. */
export function catalogItemFields(item: ToolingCatalogItem) {
  return {
    toolingType: item.kind,
    description: item.name,
    specifications: item.details,
    unitCost: String(item.unitCostUsd),
    quantity: String(item.typicalQuantity ?? 1),
  };
}

const UNIT_TEXT: Record<ToolingCatalogItem["unit"], string> = { each: "each", kg: "per kg", cavity: "per cavity" };

/**
 * Where the price came from: the staged table and its row (numbered from 1, as the table shows it). A price its table states in
 * another currency is given as stated, with what it is in US dollars.
 */
export function catalogSourceLine(item: ToolingCatalogItem): string {
  const { dataset, table, row } = item.source;
  const usd = Math.round(item.unitCostUsd * 10000) / 10000;
  const price = item.listPrice ? `${item.listPrice.amount} ${item.listPrice.currency} (${usd} USD)` : `${usd} USD`;
  return `${price} ${UNIT_TEXT[item.unit]}, from ${table} row ${row + 1} (${dataset})`;
}

/** Tooling spread over the part's lifetime volume: annual volume x production life. None without a real annual volume. */
export function defaultAmortization(
  inputs: { annualVolume: number | null; productionLifeYears: number } | undefined,
): { parts: number; why: string } | null {
  if (!inputs?.annualVolume || !(inputs.productionLifeYears > 0)) return null;
  return {
    parts: Math.round(inputs.annualVolume * inputs.productionLifeYears),
    why: `${inputs.annualVolume.toLocaleString("en-US")} parts a year x ${inputs.productionLifeYears} years of production life`,
  };
}

/** A saved tooling record, as far as where it came from goes. */
export interface ToolingOrigin { isCustom?: boolean | null; catalogSource?: string | null; fromAppliedRoute?: boolean | null }

/**
 * Where a saved tooling row came from, in a few words for its line in the list: a row of the catalog, the applied route's cost
 * engine, or a custom item; nothing for a row saved before the catalog. The table and row are in the item's own dialog.
 */
export function catalogSourceLabel(r: ToolingOrigin): string | null {
  if (r.catalogSource && /^[^:]+:[^:]+:[0-9]+$/.test(r.catalogSource)) return "from the catalog";
  if (r.fromAppliedRoute) return "costed by the route";
  return r.isCustom ? "custom item" : null;
}

/** The item picker's value for an item that is not in the catalog: it needs a tooling type and a reason. */
export const CUSTOM_ITEM = "__custom__";
/** The item picker's value for a tool the applied route's cost engine worked out itself (a mold, a die): no catalog row holds it. */
export const ROUTE_ITEM = "__route__";

/**
 * What the item picker shows for a saved record: its catalog row, the route's own tool, a custom item, or nothing chosen (a record
 * saved before the catalog). A record the route wrote is never shown as a custom item, whatever its custom flag says.
 */
export function savedItemChoice(r: ToolingOrigin | null | undefined): string {
  if (!r) return "";
  if (r.catalogSource) return r.catalogSource;
  if (r.fromAppliedRoute) return ROUTE_ITEM;
  return r.isCustom ? CUSTOM_ITEM : "";
}

/** The tooling types a custom item can be: the kinds its process's catalog holds, and the record's own type when it is none of them. */
export function toolingTypeOptions(items: readonly Pick<ToolingCatalogItem, "kind">[] | undefined, current: string | null | undefined): string[] {
  const kinds = [...new Set((items ?? []).map((i) => i.kind))].sort((a, b) => a.localeCompare(b));
  const own = current?.trim();
  return own && !kinds.some((k) => k.toLowerCase() === own.toLowerCase()) ? [...kinds, own] : kinds;
}

/** A tooling type as it is read: "test_program" is "Test program". */
export function toolingTypeLabel(type: string | null | undefined): string {
  const words = (type ?? "").replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The tooling catalog of the part's process group (the Cost Guide's Process Group), matched on its label; null when that process has none. */
export function domainForProcessGroup(group: string | null | undefined, domains: readonly ToolingCatalogDomain[]): string | null {
  const g = group?.trim().toLowerCase();
  if (!g) return null;
  return domains.find((d) => d.label.trim().toLowerCase() === g)?.key ?? null;
}

/** A process's display name: its catalog domain label, else the saved key made readable (records saved before the catalog). */
export function processLabel(key: string | null | undefined, domains: readonly ToolingCatalogDomain[]): string {
  if (!key) return "";
  return domains.find((d) => d.key === key)?.label ?? key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
