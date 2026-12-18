import { cutCodeFamilyOf } from '../shared/core/cut-code';

import type { KitRow } from '../shared/calculators/route-kit';

export interface SawStock {
  widthMm: number;
  heightMm: number;
  diameterMm: number | null;
  plate: boolean;
}

export interface SawLimits {
  maxWidthMm: number | null;
  maxHeightMm: number | null;
  maxDiameterMm: number | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function sawFit(stock: SawStock, limits: SawLimits): string | null {
  if (
    stock.diameterMm != null &&
    limits.maxDiameterMm != null &&
    stock.diameterMm > limits.maxDiameterMm + 1e-9
  )
    return `cuts round stock up to ${limits.maxDiameterMm} mm, the bar is Ø${r2(stock.diameterMm)}`;
  if (limits.maxWidthMm != null && stock.widthMm > limits.maxWidthMm + 1e-9)
    return `takes stock up to ${limits.maxWidthMm} mm wide, the cut is ${r2(stock.widthMm)} mm`;
  if (limits.maxHeightMm != null && stock.heightMm > limits.maxHeightMm + 1e-9)
    return `takes stock up to ${limits.maxHeightMm} mm high, the stock is ${r2(stock.heightMm)} mm`;
  return null;
}

export interface SawBundle {
  bars: number;
  widthMm: number;
  fits: number;
  barsForBatch: number;
  basis: string;
}

export function sawBundle(
  stock: SawStock,
  limits: SawLimits,
  maxBundle: number,
  batchSize: number,
  partsPerStock: number,
): SawBundle {
  const barsForBatch = Math.max(1, Math.ceil(batchSize / Math.max(1, partsPerStock)));
  if (stock.plate)
    return {
      bars: 1,
      widthMm: stock.widthMm,
      fits: 1,
      barsForBatch,
      basis: 'plate is cut one at a time',
    };
  const across =
    limits.maxWidthMm != null
      ? Math.max(1, Math.floor((limits.maxWidthMm + 1e-9) / stock.widthMm))
      : 1;
  const up =
    limits.maxHeightMm != null
      ? Math.max(1, Math.floor((limits.maxHeightMm + 1e-9) / stock.heightMm))
      : 1;
  const fits = across * up;
  const bars = Math.max(1, Math.min(fits, Math.floor(maxBundle), barsForBatch));
  return {
    bars,
    widthMm: Math.min(bars, across) * stock.widthMm,
    fits,
    barsForBatch,
    basis: `${bars} bar${bars === 1 ? '' : 's'} a cut: the saw holds ${fits}, maxPartsPerBundleBandSaw ${maxBundle}, the batch needs ${barsForBatch}`,
  };
}

export function sawRateRow(
  rows: readonly KitRow[],
  cutCode: number | null,
  widthMm: number,
): { row: KitRow; family: string } | { why: string } {
  const families = new Set(rows.map((r) => String(r['Material Cut Code Family'])));
  const family = cutCodeFamilyOf(families, cutCode);
  if (!family)
    return {
      why: `bandSawCutting lists no cut-code family for the material (cut code ${cutCode ?? 'none'})`,
    };
  const own = rows
    .filter(
      (r) =>
        String(r['Material Cut Code Family']) === family &&
        Number.isFinite(Number(r['Material Width (mm)'])),
    )
    .sort((a, b) => Number(a['Material Width (mm)']) - Number(b['Material Width (mm)']));
  const row =
    own.find((r) => Number(r['Material Width (mm)']) >= widthMm - 1e-9) ?? own.at(-1);
  return row
    ? { row, family }
    : { why: `bandSawCutting has no rate for cut-code family ${family}` };
}

export function sawHandlingRow(rows: readonly KitRow[], weightKg: number): KitRow | null {
  return (
    [...rows]
      .filter((r) => Number.isFinite(Number(r['Weight (kg)'])))
      .sort((a, b) => Number(a['Weight (kg)']) - Number(b['Weight (kg)']))
      .find((r) => Number(r['Weight (kg)']) >= weightKg - 1e-9) ?? null
  );
}
