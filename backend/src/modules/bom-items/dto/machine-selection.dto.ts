import { IsOptional, IsString, IsUUID } from 'class-validator';
import type { MachineClass } from '../costing/shared/core/default-rates.constants';
import type { MachineCapability } from '../costing/shared/capability/machine-selection/seed-registry';
import type { MachineRequirement } from '../costing/shared/capability/machine-selection/physics';
import type { WireEdmTech } from '../costing/machining/operation/wire-edm-time';

type CapabilitySource = 'imported' | 'seed' | 'default_class';
export type AvailabilityStatus =
  'available' | 'maintenance' | 'down' | 'retired' | 'commissioning';

export interface MachineCandidate {
  machineId: string | null;
  machineName: string | null;
  commodityCode: string | null;
  processGroup: string | null;
  machineClass: MachineClass;
  hourlyRate: number;
  utilizationPct: number;
  utilizationKnown: boolean;
  scheduledLoadPct: number | null;
  availabilityStatus: AvailabilityStatus;
  nextAvailableAt: string | null;
  maintenanceWindowStart: string | null;
  maintenanceWindowEnd: string | null;
  capability: MachineCapability;
  capabilitySource: CapabilitySource;
  capabilityVersion: number | null;
  operators: number | null;
  laborRateUsdHr: number | null;
  pressCycleTimeS: number | null;
  handlingConstS: number | null;
  handlingMassCoeffSPerKg: number | null;
  cutToLengthCycleConstS: number | null;
  cutToLengthCycleMassCoeffSPerKg: number | null;
  cutToLengthCutSpeedS: number | null;
  numberSpindles: number | null;
  drumIndexTimeS: number | null;
  transferTimeS: number | null;
  stockFeedTimeS: number | null;
  speedSynchronizationTimeS: number | null;
  maxSpindleRpm: number | null;
  liveToolingMaxRpm: number | null;
  wireEdmTech?: WireEdmTech | null;
  maxTiltDeg?: number | null;
  rapidTraverseMmPerMin: number | null;
  setupTimeHr: number | null;
  machinePowerKw: number | null;
  directOverheadRate: number | null;
  indirectOverheadRate: number | null;
  preferred: boolean | null;
  virtual: boolean | null;
  own: boolean;
  spindlePowerKw: number | null;
}

export interface CapabilityCheck {
  parameter: string;
  materialGrade: string | null;
  value: number;
  limit: number | null;
  unit: string;
  supported: boolean;
}

export interface MachineRecommendation {
  candidate: MachineCandidate;
  score: number;
  reasons: string[];
  capabilityCheck?: CapabilityCheck | null;
}

export interface MachineRankEntry {
  machineId: string | null;
  machineName: string | null;
  hourlyRate: number;
  preferred: boolean | null;
  virtual: boolean | null;
  own: boolean;
  inPool: boolean;
  fit: number;
  costPerPart?: number;
}

export interface MachineSelectionStep {
  rule: 'capable' | 'own' | 'virtual' | 'preferred' | 'spindle' | 'cheapest';
  count: number;
  text: string;
}

export interface MachineSelectionDecision {
  winnerId: string | null;
  runnerUpId: string | null;
  decidingFactor: 'cost' | 'fit' | 'name' | 'only_capable' | 'only_in_pool' | 'override';
}

export interface MachineSelectionResult {
  balanced: MachineRecommendation;
  cheapest: MachineRecommendation;
  alternatives: MachineCandidate[];
  confidence: number;
  requirement: MachineRequirement;
  allowOverride: true;
  overridden: boolean;
  availabilityWarning?: string;
  ranking?: MachineRankEntry[];
  rejected?: Array<{
    machineId: string | null;
    machineName: string | null;
    reasons: string[];
  }>;
  steps?: MachineSelectionStep[];
  decision?: MachineSelectionDecision;
}

export class MachineOverrideDto {
  @IsString()
  processKey!: string;

  @IsOptional()
  @IsUUID()
  mhrRecordId?: string | null;

  @IsOptional()
  @IsString()
  location?: string;
}
