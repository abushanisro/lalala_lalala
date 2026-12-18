import type { ApplyCustomRouteStep } from '@/lib/api/hooks/useBOMItems';
import type { RoutePickKey, RoutePicks } from '@/lib/routing/route-pick';

export interface StagedManualRoute {
  label: string;
  dynamicCuttingRouteId?: string;
  dynamicCuttingStep?: { process: string };
  dynamicSteps?: {
    process: string;
    machineClass: string;
    isReal: boolean;
    processGroup?: string;
    processRoute?: string;
  }[];
  directApplyRouteId?: string;
  routePicks?: RoutePicks;
  machineOverrides?: { processKey: string; mhrRecordId: string }[];
}

export interface StagedScenario {
  location: string;
  batchSizeDraft: number | null;
  batchSizeAuto: boolean;
  productionLife: number | null;
  annualVolumeDraft: number | null;
  annualVolumeSaved: number | null;
  materialGrade: string;
  processRouting: 'auto' | 'manual';
  manualRoute: StagedManualRoute | null;
  routePickKey: RoutePickKey | null;
  scenarioPatch?: Record<string, unknown>;
  expectedRevision?: number;
}

export interface ApplyScenarioRequest {
  location: string;
  expectedRevision?: number;
  batchSize?: number | null;
  annualVolume?: number;
  productionLifeYears?: number;
  materialGrade?: string;
  scenarioPatch: Record<string, unknown>;
  route:
    | { mode: 'keep' }
    | { mode: 'route'; routeId: string }
    | { mode: 'custom'; baseCuttingRouteId: string; steps: ApplyCustomRouteStep[] };
  machineOverrides?: { processKey: string; mhrRecordId: string }[];
}

export type BuiltRequest =
  { ok: true; request: ApplyScenarioRequest } | { ok: false; reason: string };

function customSteps(route: StagedManualRoute): ApplyCustomRouteStep[] {
  return [
    ...(route.dynamicCuttingStep ? [{ process: route.dynamicCuttingStep.process }] : []),
    ...(route.dynamicSteps ?? []).map((s): ApplyCustomRouteStep =>
      s.isReal
        ? { process: s.process }
        : {
            process: s.process,
            machineClass: s.machineClass,
            ...(s.processGroup !== undefined ? { processGroup: s.processGroup } : {}),
            ...(s.processRoute !== undefined ? { processRoute: s.processRoute } : {}),
          },
    ),
  ];
}

export function buildApplyScenarioRequest(s: StagedScenario): BuiltRequest {
  const manual = s.processRouting === 'manual' ? s.manualRoute : null;

  let route: ApplyScenarioRequest['route'];
  if (manual?.dynamicCuttingRouteId)
    route = {
      mode: 'custom',
      baseCuttingRouteId: manual.dynamicCuttingRouteId,
      steps: customSteps(manual),
    };
  else if (manual?.directApplyRouteId)
    route = { mode: 'route', routeId: manual.directApplyRouteId };
  else if (manual)
    return {
      ok: false,
      reason: `"${manual.label}" cannot be applied: no real route target was resolved for it. Reopen the Workflow Builder and pick a route again.`,
    };
  else route = { mode: 'keep' };

  const volume = s.annualVolumeDraft;
  return {
    ok: true,
    request: {
      location: s.location,
      ...(s.expectedRevision !== undefined
        ? { expectedRevision: s.expectedRevision }
        : {}),
      ...(s.batchSizeDraft !== null
        ? { batchSize: s.batchSizeDraft }
        : s.batchSizeAuto
          ? { batchSize: null }
          : {}),
      ...(volume !== null && volume > 0 && volume !== s.annualVolumeSaved
        ? { annualVolume: volume }
        : {}),
      ...(s.productionLife !== null ? { productionLifeYears: s.productionLife } : {}),
      ...(s.materialGrade.trim() ? { materialGrade: s.materialGrade.trim() } : {}),
      scenarioPatch: {
        processRouting: s.processRouting,
        ...(s.routePickKey
          ? { [s.routePickKey]: manual?.routePicks?.[s.routePickKey] ?? null }
          : {}),
        ...(s.scenarioPatch ?? {}),
      },
      route,
      ...(manual?.machineOverrides?.length
        ? { machineOverrides: manual.machineOverrides }
        : {}),
    },
  };
}
