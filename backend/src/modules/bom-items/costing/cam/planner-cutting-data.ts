/**
 * The roughing data of the CAM planner's end mills (cad-engine cam/generate.py: END_MILLS, AP_MAX_MM and each CUTTING group's `ap`),
 * for the calculators that time a cut the planner would also make. A part with a 3D model is timed by its CAM programs; a calculator
 * that roughs the same pocket with another cutter and another depth of cut gives another time for the same work (measured 2026-12-15
 * on the milled model parts: the calculators' Rough Milling ran 2 to 50 times the programs' roughing on large pockets, cutting 2 mm
 * deep with a 10 mm end mill where the planner takes a cutter's own diameter in depth with the widest cutter that fits).
 *
 * One source: planner-cutting-data.spec.ts reads these values out of cam/generate.py and fails when the two differ.
 */
import type { CuttingGroup } from './cutting-group';

/** The planner's solid end mills that rough (D6 and wider), widest first. */
export const ROUGHING_END_MILLS_MM: readonly number[] = [25, 20, 16, 12, 10, 8, 6];

/** An end mill's axial depth of cut is at most its usual flute length (mm). */
export const AP_MAX_MM = 25;

/** The axial depth of cut of a roughing end mill, as a share of its diameter, by cutting group. */
export const AP_SHARE: Readonly<Record<CuttingGroup, number>> = { aluminium: 1.0, steel: 1.0, stainless: 0.7, titanium: 0.5, cast_iron: 1.0 };

/**
 * The widest roughing end mill that goes into a cut `widthMm` wide; null when the cut is narrower than the smallest of them (it is
 * then cut by a cutter of its own width).
 */
export function widestRoughingEndMill(widthMm: number): number | null {
  return ROUGHING_END_MILLS_MM.find((d) => d <= widthMm + 1e-9) ?? null;
}

/** The depth one roughing pass of an end mill of `diameterMm` takes in a material of `group` (mm): the planner's ap x D, at most AP_MAX_MM. */
export function roughingDepthOfCutMm(group: CuttingGroup, diameterMm: number): number {
  return Math.round(Math.min(AP_MAX_MM, AP_SHARE[group] * diameterMm) * 1000) / 1000;
}
