import { apiClient } from './client';

export interface SandVariableOverride {
  variable: string;
  value: string;
  plantValue: string | null;
  unit: string | null;
  reason: string;
  setBy: string;
  setAt: string;
}

export const sandVariableOverridesApi = {
  list(bomItemId: string): Promise<{ overrides: SandVariableOverride[] }> {
    return apiClient.get<{ overrides: SandVariableOverride[] }>(
      `/bom-items/${encodeURIComponent(bomItemId)}/sand-variable-overrides`,
    );
  },
  set(
    bomItemId: string,
    variable: string,
    body: { value: string; reason: string },
  ): Promise<{ overrides: SandVariableOverride[] }> {
    return apiClient.put(
      `/bom-items/${encodeURIComponent(bomItemId)}/sand-variable-overrides/${encodeURIComponent(variable)}`,
      body,
    );
  },
  clear(
    bomItemId: string,
    variable: string,
  ): Promise<{ overrides: SandVariableOverride[] }> {
    return apiClient.delete(
      `/bom-items/${encodeURIComponent(bomItemId)}/sand-variable-overrides/${encodeURIComponent(variable)}`,
    );
  },
};
