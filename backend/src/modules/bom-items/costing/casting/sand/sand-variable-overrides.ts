import type { SandReference } from './sand-reference';

export interface SandVariableOverrideRow {
  variable: string;
  value: string;
  reason: string;
  set_by: string;
  set_at: string;
}

export interface SandVariableOverrideView {
  variable: string;
  value: string;
  plantValue: string | null;
  unit: string | null;
  reason: string;
  setBy: string;
  setAt: string;
}

export function checkOverride(
  ref: SandReference,
  variable: string,
  raw: string,
): { value: string } | { error: string } {
  const plant = ref.plantOrSharedValue(variable);
  if (plant === undefined) return { error: `${variable} is not a sand casting variable` };
  const value = raw.trim();
  if (value === '') return { error: 'The value is empty' };
  const plantIsNumber =
    plant != null && plant.trim() !== '' && Number.isFinite(Number(plant));
  if (plantIsNumber && !Number.isFinite(Number(value)))
    return {
      error: `${variable} is a number (the plant value is ${plant}); "${value}" is not`,
    };
  return { value };
}

export function overridesMap(
  rows: readonly Pick<SandVariableOverrideRow, 'variable' | 'value'>[],
): Map<string, string> {
  return new Map(rows.map((r) => [r.variable, r.value]));
}

export function overrideViews(
  ref: SandReference,
  rows: readonly SandVariableOverrideRow[],
): SandVariableOverrideView[] {
  return rows.map((r) => ({
    variable: r.variable,
    value: r.value,
    plantValue: ref.plantOrSharedValue(r.variable) ?? null,
    unit: ref.unit(r.variable),
    reason: r.reason,
    setBy: r.set_by,
    setAt: r.set_at,
  }));
}
