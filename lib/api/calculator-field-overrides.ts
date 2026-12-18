import { apiClient } from './client';

export interface CalculatorFieldOverride {
  calculator: string;
  field: string;
  value: number;
  reason: string;
  setBy: string;
  setAt: string;
}

const path = (bomItemId: string) =>
  `/bom-items/${encodeURIComponent(bomItemId)}/calculator-field-overrides`;

export const calculatorFieldOverridesApi = {
  list(bomItemId: string): Promise<{ overrides: CalculatorFieldOverride[] }> {
    return apiClient.get(path(bomItemId));
  },
  set(
    bomItemId: string,
    body: { calculator: string; field: string; value: number; reason: string },
  ): Promise<{ overrides: CalculatorFieldOverride[] }> {
    return apiClient.put(path(bomItemId), body);
  },
  clear(
    bomItemId: string,
    calculator: string,
    field: string,
  ): Promise<{ overrides: CalculatorFieldOverride[] }> {
    return apiClient.delete(
      `${path(bomItemId)}?calculator=${encodeURIComponent(calculator)}&field=${encodeURIComponent(field)}`,
    );
  },
};
