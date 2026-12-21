import type { PartSummary } from '@/lib/api/hooks/useBOMItems';

export interface ComponentFigure {
  label: string;
  value: string;
}

export const NO_FIGURE = 'Not set';

const figure = (value: number | null | undefined): string =>
  value == null || !Number.isFinite(value)
    ? NO_FIGURE
    : value.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });

export function componentInformation(
  component: PartSummary['component'],
): ComponentFigure[] {
  return [
    { label: 'Rough Mass (kg)', value: figure(component.roughMassKg) },
    { label: 'Finish Mass (kg)', value: figure(component.finishMassKg) },
    { label: 'Length (mm)', value: figure(component.lengthMm) },
    { label: 'Width (mm)', value: figure(component.widthMm) },
    { label: 'Height (mm)', value: figure(component.heightMm) },
    { label: 'Surface Area (mm^2)', value: figure(component.surfaceAreaMm2) },
    { label: 'Volume (mm^3)', value: figure(component.volumeMm3) },
  ];
}
