import type { RoutePicks } from '@/lib/routing/route-pick';

export type PanelId = 'left' | 'center' | 'right' | 'process' | 'drivers';

export interface ManualRouteOption {
  id: string;
  label: string;
  complexityLevel: 'simple' | 'standard' | 'complex';
  isRecommended: boolean;
  processes: string[];
  rationale: string;
  machineOverrides?: { processKey: string; mhrRecordId: string }[];
  dynamicCuttingRouteId?: string;
  dynamicSteps?: {
    process: string;
    machineClass: string;
    isReal: boolean;
    processGroup?: string;
    processRoute?: string;
  }[];
  dynamicCuttingStep?: { process: string; machineClass: string };
  routePicks?: RoutePicks;
  directApplyRouteId?: string;
}

export interface AddProcessRequest {
  key: number;
  processRoute: string;
  operation: string;
  machineClass: string | null;
  category: string | null;
}
