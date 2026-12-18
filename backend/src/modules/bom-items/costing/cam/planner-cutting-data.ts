import type { CuttingGroup } from './cutting-group';

export const ROUGHING_END_MILLS_MM: readonly number[] = [25, 20, 16, 12, 10, 8, 6];

export const AP_MAX_MM = 25;

export const AP_SHARE: Readonly<Record<CuttingGroup, number>> = {
  aluminium: 1.0,
  steel: 1.0,
  stainless: 0.7,
  titanium: 0.5,
  cast_iron: 1.0,
  composite: 0.93,
};

export function widestRoughingEndMill(widthMm: number): number | null {
  return ROUGHING_END_MILLS_MM.find((d) => d <= widthMm + 1e-9) ?? null;
}

export function roughingDepthOfCutMm(group: CuttingGroup, diameterMm: number): number {
  return Math.round(Math.min(AP_MAX_MM, AP_SHARE[group] * diameterMm) * 1000) / 1000;
}
