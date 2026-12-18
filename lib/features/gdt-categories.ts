import type { GtolCategory, HeldTolerance } from '@/lib/api/hooks/useFeatureTolerances';

export type GdtCategoryGroup = 'coordinate' | 'surface' | 'geometric';

export interface GdtCategoryMeta {
  key: GtolCategory;
  label: string;
  unit: 'mm' | 'µm' | 'deg';
  symbol: string;
  group: GdtCategoryGroup;
  plusMinus?: boolean;
  note?: string;
}

export const GDT_CATEGORIES: readonly GdtCategoryMeta[] = [
  {
    key: 'tolerance',
    label: 'Tolerance (coordinate)',
    unit: 'mm',
    symbol: '←→±',
    group: 'coordinate',
    plusMinus: true,
  },
  { key: 'roughness', label: 'Roughness Ra', unit: 'µm', symbol: 'Ra', group: 'surface' },
  {
    key: 'roughnessRz',
    label: 'Roughness Rz',
    unit: 'µm',
    symbol: 'Rz',
    group: 'surface',
  },
  {
    key: 'diamTolerance',
    label: 'Diam Tolerance',
    unit: 'mm',
    symbol: '⌀±',
    group: 'coordinate',
    plusMinus: true,
  },
  {
    key: 'positionTolerance',
    label: 'True Position',
    unit: 'mm',
    symbol: '⌖',
    group: 'geometric',
  },
  {
    key: 'bendAngleTolerance',
    label: 'Bend Angle Tolerance',
    unit: 'deg',
    symbol: '∠±',
    group: 'coordinate',
    plusMinus: true,
    note: 'Bar and tube only',
  },
  {
    key: 'circularity',
    label: 'Circularity',
    unit: 'mm',
    symbol: '○',
    group: 'geometric',
  },
  {
    key: 'concentricity',
    label: 'Concentricity',
    unit: 'mm',
    symbol: '◎',
    group: 'geometric',
  },
  {
    key: 'cylindricity',
    label: 'Cylindricity',
    unit: 'mm',
    symbol: '⌭',
    group: 'geometric',
  },
  { key: 'flatness', label: 'Flatness', unit: 'mm', symbol: '⏥', group: 'geometric' },
  {
    key: 'parallelism',
    label: 'Parallelism',
    unit: 'mm',
    symbol: '∥',
    group: 'geometric',
  },
  {
    key: 'perpendicularity',
    label: 'Perpendicularity',
    unit: 'mm',
    symbol: '⟂',
    group: 'geometric',
  },
  {
    key: 'profileOfSurface',
    label: 'Profile of Surface',
    unit: 'mm',
    symbol: '⌓',
    group: 'geometric',
  },
  { key: 'runout', label: 'Runout', unit: 'mm', symbol: '↗', group: 'geometric' },
  {
    key: 'totalRunout',
    label: 'Total Runout',
    unit: 'mm',
    symbol: '⌰',
    group: 'geometric',
  },
  {
    key: 'straightness',
    label: 'Straightness',
    unit: 'mm',
    symbol: '⏤',
    group: 'geometric',
  },
  { key: 'symmetry', label: 'Symmetry', unit: 'mm', symbol: '⌯', group: 'geometric' },
  { key: 'angularity', label: 'Angularity', unit: 'mm', symbol: '∠', group: 'geometric' },
];

export const GDT_CATEGORY_BY_KEY: ReadonlyMap<GtolCategory, GdtCategoryMeta> = new Map(
  GDT_CATEGORIES.map((c) => [c.key, c]),
);

export function formatRequirement(category: GtolCategory, value: number): string {
  const m = GDT_CATEGORY_BY_KEY.get(category);
  if (!m) return `${category} ${value}`;
  return `${m.label} ${m.plusMinus ? '±' : ''}${value} ${m.unit}`;
}

const written = (value: number): string => String(Number(value.toPrecision(4)));

export function heldText(
  meta: GdtCategoryMeta,
  held: HeldTolerance,
  process: string,
): string {
  const sign = meta.plusMinus ? '±' : '';
  const assumed = `${sign}${written(held.worst)} ${meta.unit}`;
  const grade = held.grade ? `, IT${held.grade.worst}` : '';
  if (held.best === held.worst) return `${assumed} (${process}${grade})`;
  return `${assumed} (${process}${grade}; down to ${sign}${written(held.best)} needs no other operation)`;
}

export function heldStart(held: HeldTolerance): string {
  return written(held.worst);
}

export function typedAgainstHeld(
  typed: string,
  held: HeldTolerance,
): 'held' | 'finer' | null {
  const value = typed.trim() === '' ? Number.NaN : Number(typed);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value < held.best ? 'finer' : 'held';
}

export function finerEffect(cost: 'priced' | 'none'): { rule: string; typed: string } {
  if (cost === 'priced')
    return {
      rule: 'selects a finishing operation, and the cost follows.',
      typed: 'a finishing operation is selected for this feature.',
    };
  return {
    rule: 'is listed for review. It adds no cost for this process yet.',
    typed: 'it is listed for review, and adds no cost yet.',
  };
}
