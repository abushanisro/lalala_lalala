// The tolerance categories of the GD&T tab, in the order the Edit Tolerances
// dialog lists them. `key` is the tblGtolProcessCapabilities GtolCategory the
// backend stores and grades (costing/shared/tolerance/process-capability.ts
// GTOL_CATEGORIES); everything else is display. Units follow the backend
// convention: +/- value for coordinate and diameter tolerances, zone width
// for geometric tolerances, um for roughness, degrees for bend angle.
import type { GtolCategory, HeldTolerance } from '@/lib/api/hooks/useFeatureTolerances';

export type GdtCategoryGroup = 'coordinate' | 'surface' | 'geometric';

export interface GdtCategoryMeta {
  key: GtolCategory;
  label: string;
  unit: 'mm' | 'µm' | 'deg';
  symbol: string;
  group: GdtCategoryGroup;
  /** Entered as a +/- value (the band is twice it). */
  plusMinus?: boolean;
  note?: string;
}

export const GDT_CATEGORIES: readonly GdtCategoryMeta[] = [
  { key: 'tolerance', label: 'Tolerance (coordinate)', unit: 'mm', symbol: '←→±', group: 'coordinate', plusMinus: true },
  { key: 'roughness', label: 'Roughness Ra', unit: 'µm', symbol: 'Ra', group: 'surface' },
  { key: 'roughnessRz', label: 'Roughness Rz', unit: 'µm', symbol: 'Rz', group: 'surface' },
  { key: 'diamTolerance', label: 'Diam Tolerance', unit: 'mm', symbol: '⌀±', group: 'coordinate', plusMinus: true },
  { key: 'positionTolerance', label: 'True Position', unit: 'mm', symbol: '⌖', group: 'geometric' },
  { key: 'bendAngleTolerance', label: 'Bend Angle Tolerance', unit: 'deg', symbol: '∠±', group: 'coordinate', plusMinus: true, note: 'Bar and tube only' },
  { key: 'circularity', label: 'Circularity', unit: 'mm', symbol: '○', group: 'geometric' },
  { key: 'concentricity', label: 'Concentricity', unit: 'mm', symbol: '◎', group: 'geometric' },
  { key: 'cylindricity', label: 'Cylindricity', unit: 'mm', symbol: '⌭', group: 'geometric' },
  { key: 'flatness', label: 'Flatness', unit: 'mm', symbol: '⏥', group: 'geometric' },
  { key: 'parallelism', label: 'Parallelism', unit: 'mm', symbol: '∥', group: 'geometric' },
  { key: 'perpendicularity', label: 'Perpendicularity', unit: 'mm', symbol: '⟂', group: 'geometric' },
  { key: 'profileOfSurface', label: 'Profile of Surface', unit: 'mm', symbol: '⌓', group: 'geometric' },
  { key: 'runout', label: 'Runout', unit: 'mm', symbol: '↗', group: 'geometric' },
  { key: 'totalRunout', label: 'Total Runout', unit: 'mm', symbol: '⌰', group: 'geometric' },
  { key: 'straightness', label: 'Straightness', unit: 'mm', symbol: '⏤', group: 'geometric' },
  { key: 'symmetry', label: 'Symmetry', unit: 'mm', symbol: '⌯', group: 'geometric' },
  { key: 'angularity', label: 'Angularity', unit: 'mm', symbol: '∠', group: 'geometric' },
];

export const GDT_CATEGORY_BY_KEY: ReadonlyMap<GtolCategory, GdtCategoryMeta> = new Map(GDT_CATEGORIES.map((c) => [c.key, c]));

/** "Diam Tolerance ±0.01 mm", "Flatness 0.05 mm", "Roughness Ra 3.2 µm". */
export function formatRequirement(category: GtolCategory, value: number): string {
  const m = GDT_CATEGORY_BY_KEY.get(category);
  if (!m) return `${category} ${value}`;
  return `${m.label} ${m.plusMinus ? '±' : ''}${value} ${m.unit}`;
}

// ── What Auto amounts to ─────────────────────────────────────────────────────
// Under the policy "the tolerance achieved by the feature's operation is sufficient", a category left on Auto requires nothing: the
// feature comes out as its operation makes it. What that is, is what the backend states the process holds (machining-need `assumed`).
// Nothing here is worked out but how a figure is written.

/** A figure as it is written: at most four significant digits, no trailing zeros ("0.0375", "28.35", "6.3"). */
const written = (value: number): string => String(Number(value.toPrecision(4)));

/** What the process holds in one category, in words: "±0.0375 to ±0.24 mm (Drilling holds IT11 to IT15)". */
export function heldText(meta: GdtCategoryMeta, held: HeldTolerance, process: string): string {
  const sign = meta.plusMinus ? '±' : '';
  const range = held.best === held.worst ? `${sign}${written(held.best)}` : `${sign}${written(held.best)} to ${sign}${written(held.worst)}`;
  const grades = held.grade ? (held.grade.best === held.grade.worst ? ` IT${held.grade.best}` : ` IT${held.grade.best} to IT${held.grade.worst}`) : ' it';
  return `${range} ${meta.unit} (${process} holds${grades})`;
}

/** What a Manual field starts from when it is chosen with nothing in it: the coarsest value the process holds, which is what Auto assumes. */
export function heldStart(held: HeldTolerance): string {
  return written(held.worst);
}

/**
 * A typed requirement against what the process holds: 'finer' when it is finer than the finest the process holds, so a finishing
 * operation is called for; 'held' when the process holds it. Null while nothing usable is typed.
 */
export function typedAgainstHeld(typed: string, held: HeldTolerance): 'held' | 'finer' | null {
  const value = typed.trim() === '' ? Number.NaN : Number(typed);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value < held.best ? 'finer' : 'held';
}

/**
 * What a requirement finer than the process holds leads to, by how the part's process treats tolerances (backend process-profile.ts
 * `cost`): a finishing operation that is priced, a finer operation that is only named, or a listing for review. `rule` completes
 * "Choose Manual to require a value: one finer than it holds ..."; `typed` follows "Finer than <process> holds: ".
 */
export function finerEffect(cost: 'priced' | 'reported' | 'none'): { rule: string; typed: string } {
  if (cost === 'priced') return { rule: 'selects a finishing operation, and the cost follows.', typed: 'a finishing operation is selected for this feature.' };
  if (cost === 'reported') return { rule: 'names the finer operation it needs. That operation is not added to the cost yet.', typed: 'the finer operation it needs is named; it is not added to the cost yet.' };
  return { rule: 'is listed for review. It adds no cost for this process yet.', typed: 'it is listed for review, and adds no cost yet.' };
}
