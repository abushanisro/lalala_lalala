import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

export interface SecondaryTraceStep {
  label: string;
  value: string | number;
  unit?: string;
  source: string;
}

export interface SecondaryProcessLine {
  process: string;
  machineClass: string;
  status: 'costed' | 'not_applicable' | 'gap';
  reason: string;
  machine: {
    id: string;
    name: string;
    mhrUsd: number;
    lhrUsd: number;
    operators: number;
    setupHr: number;
    goodPartYield: number;
  } | null;
  cycleTimeSec: number | null;
  setupMin: number | null;
  materialUsdPerPart: number;
  costPerPartUsd: number | null;
  highlight: 'features' | 'whole_part' | 'none';
  featureIds: string[];
  trace: SecondaryTraceStep[];
  warnings: string[];
  provisional?: boolean;
  local: {
    currency: string;
    machineRate: number | null;
    laborRate: number | null;
    costPerPart: number | null;
  };
}

export interface SecondaryProcessesResponse {
  location: string;
  batchSize: number | null;
  materialCutCode: number | null;
  materialTypeName: string | null;
  lines: SecondaryProcessLine[];
  surfaceLines: SecondaryProcessLine[];
  heatTreatmentLines: SecondaryProcessLine[];
  heatTreatmentCalloutProcess: string | null;
  chemicalMillingLines: SecondaryProcessLine[];
  chemicalMillingCallout: string | null;
  dataWarnings: string[];
}

export function useSecondaryProcesses(
  itemId: string | undefined,
  batchSize: number | undefined,
  location: string,
) {
  return useQuery({
    queryKey: ['secondary-processes', itemId, batchSize ?? null, location],
    queryFn: () => {
      const params = new URLSearchParams({ location });
      if (batchSize != null) params.set('batchSize', String(batchSize));
      return apiClient.get<SecondaryProcessesResponse>(
        `/bom-items/${itemId}/secondary-processes?${params}`,
      );
    },
    enabled: useAuthEnabledWith(!!itemId && !!location),
    staleTime: 1000 * 60 * 5,
  });
}

export interface NreItem {
  item: string;
  status: 'costed' | 'gap';
  usd: number | null;
  detail: string;
  source: string;
}
export interface NreResponse {
  items: NreItem[];
  totalUsd: number;
  gaps: number;
  amortization: {
    enabled: boolean;
    lifetimeVolume: number | null;
    perUnitUsd: number | null;
    reason: string;
  };
}

export function useNre(
  itemId: string | undefined,
  batchSize: number | undefined,
  location: string,
  productionLifeYears: number | null,
) {
  return useQuery({
    queryKey: ['nre', itemId, batchSize ?? null, location, productionLifeYears],
    queryFn: () => {
      const params = new URLSearchParams({ location });
      if (batchSize != null) params.set('batchSize', String(batchSize));
      if (productionLifeYears != null)
        params.set('productionLifeYears', String(productionLifeYears));
      return apiClient.get<NreResponse>(`/bom-items/${itemId}/nre?${params}`, {
        timeout: 180000,
      });
    },
    enabled: useAuthEnabledWith(!!itemId && !!location),
    staleTime: 1000 * 60 * 5,
  });
}
