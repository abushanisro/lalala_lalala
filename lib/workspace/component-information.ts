// The part's Component Information as the preview beside the chat writes it: the seven figures of the part page's Summary tab
// (components/features/manufacturing-intelligence/PartSummaryTab.tsx), under the same names and to the same decimals, so a figure
// reads the same in both places. Read from the part summary the backend returns: nothing is measured or computed here. Pure.
import type { PartSummary } from "@/lib/api/hooks/useBOMItems";

export interface ComponentFigure { label: string; value: string }

/** What a figure the part summary does not hold is written as. */
export const NO_FIGURE = "—";

/** A figure to two decimals, its thousands separated. */
const figure = (value: number | null | undefined): string =>
  value == null || !Number.isFinite(value) ? NO_FIGURE : value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The figures in the order they are read: the two masses, the three sizes, then the surface and the volume. */
export function componentInformation(component: PartSummary["component"]): ComponentFigure[] {
  return [
    { label: "Rough Mass (kg)", value: figure(component.roughMassKg) },
    { label: "Finish Mass (kg)", value: figure(component.finishMassKg) },
    { label: "Length (mm)", value: figure(component.lengthMm) },
    { label: "Width (mm)", value: figure(component.widthMm) },
    { label: "Height (mm)", value: figure(component.heightMm) },
    { label: "Surface Area (mm^2)", value: figure(component.surfaceAreaMm2) },
    { label: "Volume (mm^3)", value: figure(component.volumeMm3) },
  ];
}
