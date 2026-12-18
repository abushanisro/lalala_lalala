import type { MHRRateInput } from './cost-engine';
import type {
  ProcessLineCost,
  PhysicsGap,
  ConfidenceLevel,
} from '../../../dto/cost-breakdown.dto';
import type {
  CapabilityCheck,
  PartGeometryForCapability,
} from '../capability/machine-capability';
import type { MachineCapability } from '../capability/machine-selection/seed-registry';
import type { MachineClass } from './default-rates.constants';

export interface OxyfuelParams {
  feedRateLargeFeaturesMmPerMin: number;
  pierceTimeSec: number;
  dataFound: boolean;
}

export interface TurretPunchMachineParams {
  nibbleMmPerMin: number;
  toolChangeSec: number;
  dataFound: boolean;
  punchRateCyclesPerMin: number;
  strokeRateFactor: number | null;
  machineTonnageT: number | null;
  strokeRateFactorRow: {
    tonnageT: number;
    column: 'simple' | 'intermediate' | 'complex';
  } | null;
}

export interface LaserPunchParams {
  punchRateCyclesPerMin: number;
  nibbleMmPerMin: number;
  toolChangeSec: number;
  dataFound: boolean;
}

export interface PlasmaCutParams {
  feedRateLargeFeaturesMmPerMin: number;
  pierceTimeSec: number;
  dataFound: boolean;
  source?: string;
}
export interface PlasmaPunchParams {
  feedRateLargeFeaturesMmPerMin: number;
  pierceTimeSec: number;
  dataFound: boolean;
  source?: string;
}

interface RollBendingParams {
  rollingSpeedMmPerSec: number;
  prebendTimeSec: number;
  dataFound: boolean;
}

interface RouterParams {
  cuttingSpeedMmPerMin: number;
  dataFound: boolean;
}

export interface CuttingProcessContext {
  sheetThicknessMm: number;
  cutLengthMm: number;
  pierceCount: number;
  holeCount: number;
  batchSize: number;
  grade: string | null;
  rate: MHRRateInput;
  processIdentity?: { processGroup: string; processRoute: string; operation: string };
  abrasivePricePerKg?: number | null;
  oxyfuelParams?: OxyfuelParams | null;
  routerParams?: RouterParams | null;
  laserPunchParams?: LaserPunchParams | null;
  plasmaCutParams?: PlasmaCutParams | null;
  plasmaPunchParams?: PlasmaPunchParams | null;
  rollBendingParams?: RollBendingParams | null;
  flatPatternLengthMm?: number | null;
  flatPatternWidthMm?: number | null;
  progressiveDieSetupMinFromMachine?: number | null;
  cuttingSecFromCalculator?: number;
  activeCuttingSecFromCalculator?: number;
  calculatorId?: string | null;
  calculatorVersion?: number | null;
  physicsGap?: PhysicsGap | null;
  confidence?: ConfidenceLevel;
  abrasiveKgPerMin?: number;
  opSetupMin?: number;
  partWeightKg?: number;
  handlingAllowance?: { allowanceUsd: number; dataFound: boolean; usdToLocal?: number };
  nozzleRate?: { costPerHr: number; dataFound: boolean };
  qairPerHr?: number;
  inspTimeMin?: number;
  samplingRate?: number;
  yieldPct?: number;
  netMatCost?: number;
  netWeightKg?: number;
  scrapPricePerKg?: number;
  dlrPerHr?: number;
}

export interface CuttingProcessResult {
  processLines: ProcessLineCost[];
  cuttingMin: number;
  abrasiveCost: number;
  warnings: string[];
}

export interface ManufacturingProcessEngine<
  TContext = CuttingProcessContext,
  TResult = CuttingProcessResult,
  TGeometry = PartGeometryForCapability,
  TCapabilityResult = CapabilityCheck,
> {
  readonly machineClass: MachineClass;
  readonly processFamily: string;
  readonly processLabel?: string;
  checkCapability(
    geometry: TGeometry,
    commodityCode: string | null,
    realCapability?: MachineCapability | null,
    capabilitySource?: 'imported' | 'seed' | 'default_class',
  ): TCapabilityResult;
  computeCost(context: TContext): TResult;
}
