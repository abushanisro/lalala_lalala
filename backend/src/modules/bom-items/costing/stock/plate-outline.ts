import type { MachiningStockSummary } from './stock-envelope';

export const PLATE_OUTLINE_VERSION = 'plt_v1';

export const PLATE_OUTLINE_MISSING =
  "the part's analysis holds no plate outline: the next analysis measures the plate outline, and it starts by itself";

export interface OutlineShape {
  perimeterMm: number;
  areaMm2: number;
  rect: { lengthMm: number; widthMm: number };
}

export interface PlateOutline extends OutlineShape {
  thicknessMm: number;
  openings: { count: number; perimeterMm: number; areaMm2: number };
}

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag | null =>
  v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Bag) : null;
const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

export function plateOutlineOf(
  machiningStock: MachiningStockSummary | null | undefined,
): PlateOutline | null {
  const plate = bag(bag(machiningStock)?.plate);
  if (!plate || plate.version !== PLATE_OUTLINE_VERSION) return null;
  const outline = bag(plate.outline);
  const rect = bag(outline?.rect);
  const openings = bag(outline?.openings);
  const thicknessMm = positive(plate.thickness_mm);
  const perimeterMm = positive(outline?.perimeter_mm);
  const areaMm2 = positive(outline?.area_mm2);
  const lengthMm = positive(rect?.length_mm);
  const widthMm = positive(rect?.width_mm);
  if (
    thicknessMm == null ||
    perimeterMm == null ||
    areaMm2 == null ||
    lengthMm == null ||
    widthMm == null
  )
    return null;
  return {
    thicknessMm,
    perimeterMm,
    areaMm2,
    rect: { lengthMm: Math.max(lengthMm, widthMm), widthMm: Math.min(lengthMm, widthMm) },
    openings: {
      count: count(openings?.count),
      perimeterMm: count(openings?.perimeter_mm),
      areaMm2: count(openings?.area_mm2),
    },
  };
}

export function grownOutline(outline: OutlineShape, a: number): OutlineShape {
  return {
    perimeterMm: outline.perimeterMm + 2 * Math.PI * a,
    areaMm2: outline.areaMm2 + outline.perimeterMm * a + Math.PI * a ** 2,
    rect: {
      lengthMm: outline.rect.lengthMm + 2 * a,
      widthMm: outline.rect.widthMm + 2 * a,
    },
  };
}
