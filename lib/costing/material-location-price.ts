/**
 * The price a raw material record gives at a pricing location, as the Material Cost dialog reads it (GET /raw-materials).
 *
 * Every price on a record is US dollars per kg: the price at each location (costIndia, costChina, costGermany, ...) and the general
 * price (unitCost / cost), whatever the location's own currency. The database holds them so (the backend's
 * costing/shared/core/material-location-price.ts; mirrored here because the two are separate builds). Reading the India price as
 * rupees showed a 2.50 USD/kg material at 2.50 rupees per kg and saved a unit cost many times too low. So a price is never read in a
 * location's currency: it is used and saved as the dollar figure it is, and converted once, to the currency a cost is shown in.
 */

/** The currency of every price on a material record, and its symbol. */
export const MATERIAL_PRICE_CURRENCY = 'USD';
export const MATERIAL_PRICE_SYMBOL = '$';

type LocationPriceField =
  | 'costIndia' | 'costUsa' | 'costChina' | 'costGermany' | 'costFrance' | 'costWEurope' | 'costEEurope' | 'costMexico';

/** The price fields of a material record, each in USD per kg. The general price is `unitCost`, then `cost` (the API fills both alike). */
export type MaterialPrices = { unitCost?: number; cost?: number } & Partial<Record<LocationPriceField, number>>;

/** The locations a record can carry a price for, in the order they are listed to choose from. */
const LISTED_LOCATIONS: readonly { label: string; field: LocationPriceField }[] = [
  { label: 'India', field: 'costIndia' },
  { label: 'USA', field: 'costUsa' },
  { label: 'China', field: 'costChina' },
  { label: 'Germany', field: 'costGermany' },
  { label: 'France', field: 'costFrance' },
  { label: 'W. Europe', field: 'costWEurope' },
  { label: 'E. Europe', field: 'costEEurope' },
  { label: 'Mexico', field: 'costMexico' },
];

/**
 * The price field a pricing location reads. A location's name can come from a saved record or a catalog row, so it is matched by what
 * it contains, in this order. Mexico is listed with its price but is not here: choosing it has always priced the part at the general
 * price, and that is kept.
 */
const PRICED_LOCATIONS: readonly { names: readonly string[]; field: LocationPriceField }[] = [
  { names: ['india'], field: 'costIndia' },
  { names: ['usa', 'united states'], field: 'costUsa' },
  { names: ['germany'], field: 'costGermany' },
  { names: ['france'], field: 'costFrance' },
  { names: ['w. europe', 'western europe'], field: 'costWEurope' },
  { names: ['e. europe', 'eastern europe'], field: 'costEEurope' },
  { names: ['china'], field: 'costChina' },
];

function priceFieldOf(location: string | null | undefined): LocationPriceField | null {
  const name = (location ?? '').toLowerCase();
  return PRICED_LOCATIONS.find((priced) => priced.names.some((part) => name.includes(part)))?.field ?? null;
}

/** The first of the figures that is a price: a missing or zero figure is none. 0 where none is. */
function firstPrice(...figures: (number | undefined)[]): number {
  return figures.find(Boolean) ?? 0;
}

/** The general price of a record, USD per kg; 0 when it has none. */
function generalPriceUsdPerKg(material: MaterialPrices): number {
  return firstPrice(material.unitCost, material.cost);
}

/**
 * The unit cost a material gives at a pricing location, USD per kg: the figure the cost breakdown is worked with, and the one saved.
 * A location with a price field gives that price or none (0), never another location's price, which would price the part somewhere
 * it is not made. Any other location gives the general price. 0 reads as "no price on file": the caller then takes a unit cost typed
 * by hand.
 */
export function materialUnitCostUsd(material: MaterialPrices | null | undefined, location: string | null | undefined): number {
  if (!material) return 0;
  const field = priceFieldOf(location);
  return firstPrice(field ? material[field] : generalPriceUsdPerKg(material));
}

/**
 * The price shown as the unit cost of the chosen location, USD per kg. Where the location has no price of its own the general price
 * is shown in its place, and `isLocationPrice` is false so the dialog can say so.
 */
export function shownUnitPrice(material: MaterialPrices, location: string | null | undefined): { usdPerKg: number; isLocationPrice: boolean } {
  const field = priceFieldOf(location);
  const general = generalPriceUsdPerKg(material);
  const local = field ? (material[field] ?? 0) : general;
  const isLocationPrice = !!location && local > 0;
  return { usdPerKg: isLocationPrice ? local : general, isLocationPrice };
}

/** The location prices a record has, to choose a pricing location from; a location with no price is left out. */
export function listedLocationPrices(material: MaterialPrices): { label: string; usdPerKg: number }[] {
  return LISTED_LOCATIONS.flatMap(({ label, field }) => {
    const usdPerKg = material[field];
    return usdPerKg && usdPerKg > 0 ? [{ label, usdPerKg }] : [];
  });
}

/**
 * A stored price (USD per kg) in the currency a cost is shown in. `usdToDisplayRate` is what one dollar is in that currency (the cost
 * summary's rate; 1 where the cost is shown in dollars). The one conversion a price goes through, whichever location it is for.
 */
export function priceInDisplayCurrency(usdPerKg: number, usdToDisplayRate: number): number {
  return usdPerKg * usdToDisplayRate;
}

/** A stored price as it is written beside a converted one: "$2.50 USD per kg". */
export function storedPriceText(usdPerKg: number): string {
  return `${MATERIAL_PRICE_SYMBOL}${usdPerKg.toFixed(2)} ${MATERIAL_PRICE_CURRENCY} per kg`;
}
