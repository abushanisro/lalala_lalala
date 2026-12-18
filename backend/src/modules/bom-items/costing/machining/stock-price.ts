import { isTurnedFamily } from '../../../../domain/part-family';
import {
  closestProcessMaterial,
  type OwnMaterial,
  type ProcessMaterial,
} from '../shared/core/process-materials';

export type StockPriceForm =
  'round_bar' | 'hex_bar' | 'rectangular_bar' | 'square_bar' | 'round_tube' | 'plate';
export const STOCK_PRICE_FORMS: readonly StockPriceForm[] = [
  'round_bar',
  'hex_bar',
  'rectangular_bar',
  'square_bar',
  'round_tube',
  'plate',
];

export interface StockPriceRow {
  raw_material_name: string | null;
  stock_form: string;
  location: string;
  price_per_kg: number | string;
  currency_code: string;
  source: string;
}

export function machiningStockPriceForm(
  family: string,
  chosenForm?: string | null,
): StockPriceForm | null {
  if (chosenForm && (family === 'milled' || isTurnedFamily(family))) {
    return chosenForm === 'billet' || chosenForm === 'round_tube'
      ? 'plate'
      : (chosenForm as StockPriceForm);
  }
  if (family === 'milled') return 'plate';
  if (isTurnedFamily(family)) return 'round_bar';
  return null;
}

export function stockPriceFormOf(stockForm: string): StockPriceForm | null {
  if (stockForm === 'billet') return 'plate';
  return (STOCK_PRICE_FORMS as readonly string[]).includes(stockForm)
    ? (stockForm as StockPriceForm)
    : null;
}

export interface StockPrice {
  form: StockPriceForm;
  pricePerKg: number;
  currencyCode: string;
  source: string;
  borrowed?: { from: string; by: string };
}

export const REFERENCE_STOCK_PRICE_LOCATION = 'USA';

export function resolveStockPrice(
  rows: readonly StockPriceRow[],
  materialName: string | null | undefined,
  family: string,
  location: string,
  chosenForm?: string | null,
): StockPrice | null {
  return stockPriceOfForm(
    rows,
    materialName,
    machiningStockPriceForm(family, chosenForm),
    location,
  );
}

export function stockPriceOfForm(
  rows: readonly StockPriceRow[],
  materialName: string | null | undefined,
  form: StockPriceForm | null,
  location: string,
): StockPrice | null {
  if (!form || !materialName) return null;
  const row = rows.find(
    (r) =>
      r.raw_material_name != null &&
      r.raw_material_name.toLowerCase() === materialName.toLowerCase() &&
      r.stock_form === form &&
      r.location === location,
  );
  const price = row ? Number(row.price_per_kg) : NaN;
  if (!row || !(price > 0)) return null;
  return { form, pricePerKg: price, currencyCode: row.currency_code, source: row.source };
}

export function closestStockPrice(
  rows: readonly StockPriceRow[],
  own: OwnMaterial | null,
  form: StockPriceForm | null,
  location: string,
  properties: ReadonlyMap<
    string,
    { materialType: string | null; densityKgM3: number | null }
  >,
): StockPrice | null {
  if (!form || !own || location === REFERENCE_STOCK_PRICE_LOCATION) return null;
  const priced = rows.filter(
    (r) =>
      r.raw_material_name != null &&
      r.stock_form === form &&
      r.location === location &&
      Number(r.price_per_kg) > 0,
  );
  const named = (name: string | null) =>
    !!name &&
    priced.some((r) => r.raw_material_name!.toLowerCase() === name.toLowerCase());
  if (named(own.grade) || named(own.name)) return null;
  const materials: ProcessMaterial[] = priced.map((r) => ({
    name: r.raw_material_name!,
    grade: null,
    materialType:
      properties.get(r.raw_material_name!.toLowerCase())?.materialType ?? null,
    densityKgM3: properties.get(r.raw_material_name!.toLowerCase())?.densityKgM3 ?? null,
  }));
  const closest = closestProcessMaterial([own], materials);
  if (!closest || closest.by === 'unplaced' || closest.by === 'nearest density')
    return null;
  const price = stockPriceOfForm(priced, closest.material.name, form, location);
  if (!price) return null;
  const by =
    closest.by === 'material type'
      ? `the same material type, ${closest.material.materialType}`
      : closest.by === 'grade'
        ? 'the same grade'
        : `a variant of "${own.name ?? own.grade ?? ''}"`;
  return { ...price, borrowed: { from: closest.material.name, by } };
}
