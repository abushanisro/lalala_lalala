import type {
  ProcessLineCost,
  ResolvedCostingInputsDto,
  RouteMachineSetups,
  RouteResultSustainability,
  ToolingCostDto,
  VacuumCastingBreakdown,
} from './cost-breakdown.dto';
import type { CapabilityReasonCode } from '../costing/shared/capability/machine-capability';
import type { RouteDataGap } from '../costing/shared/core/engine-kernel';
import type { FactMismatch } from '../costing/shared/physics/drawing-cad-consistency';
import type { RouteFeatureRecognition } from '../costing/plastic-molding/operation/route-feature-recognition';
import type { RouteCompatibility } from '../costing/plastic-molding/operation/route-compatibility';

export type RouteId = string;

export interface RouteCapability {
  cuttingCapable: boolean;
  pressBrakeCapable: boolean;
  overallCapable: boolean;
  confidence: 'high' | 'medium' | 'low';
  estimatedTonnage: number | null;
  reasonCodes: CapabilityReasonCode[];
  warnings: string[];
}

interface RouteInjectionMoldingDetail {
  clampRequiredT: number | null;
  clampMachineT: number | null;
  clampUtilPct: number | null;
  shotRequiredG: number | null;
  shotMachineG: number | null;
  shotUtilPct: number | null;
  cavityCount: number;
  gateType: string;
  machineDataSource: 'imported' | 'synthetic';
}

export interface RouteResultDto {
  routeId: RouteId;
  routeLabel: string;
  processFamily: 'cutting' | 'forming';
  toolingVolumeNote: string | null;
  autoRoutable: boolean;
  processLines: ProcessLineCost[];
  materialCost: number;
  abrasiveCost: number;
  totalProcessCost: number;
  totalCost: number | null;
  costPerPartWithTooling?: number | null;
  isFeasible: boolean;
  producesBlank?: boolean;
  dataComplete: boolean;
  dataGaps: RouteDataGap[];
  cycleTimes: {
    cuttingMin: number;
    pressBrakeMin: number;
    tappingMin: number;
    deburrMin: number;
    totalMin: number;
  };
  badges: { lowestCost: boolean; fastest: boolean; bestQuality: boolean };
  capability: RouteCapability;
  warnings: string[];
  ratesSource: string;
  sustainability?: RouteResultSustainability;
  tooling?: ToolingCostDto;
  setupCount?: number;
  setupsByMachine?: RouteMachineSetups[];
  machineCapabilityWarnings?: string[];
  routeComplexityScore?: number;
  injectionMolding?: RouteInjectionMoldingDetail;
  vacuumCasting?: VacuumCastingBreakdown;
  featureRecognition?: RouteFeatureRecognition | null;
  compatibility?: RouteCompatibility | null;
}

export interface RouteComparisonDto {
  bomItemId: string;
  batchSize: number;
  recommendedRouteId: RouteId | null;
  rankingBasis?: 'with_tooling' | 'piece_cost' | 'chosen';
  noCompatibleProcessMessage?: string | null;
  materialCost: number;
  materialGrade: string;
  grossWeightKg: number;
  materialCostPerKg: number;
  materialSource: 'db' | 'default';
  routes: RouteResultDto[];
  comparisonWarnings: string[];
  materialNote?: {
    kind:
      | 'metal'
      | 'additive_feedstock'
      | 'casting_resin'
      | 'not_molding_feedstock'
      | 'no_injection_data';
    reason: string;
    missing: string[];
  } | null;
  drawingCadConsistency?: FactMismatch[];
  currency: string;
  currencySymbol: string;
  toUsdRate?: number;
  usdToDisplayRate?: number;
}

export interface RouteComparisonResponseDto extends RouteComparisonDto {
  resolvedInputs: ResolvedCostingInputsDto;
}
