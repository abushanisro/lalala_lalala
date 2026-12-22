import type { WorkholdingSelection } from '../costing/machining/workholding/workholding-selection';
import type { MachiningWorkholdingItem } from '../costing/machining/workholding/workholding-tooling';
import type { NearNetBlankSummary } from '../costing/near-net/near-net-blank';
import type { LhrRateSource } from '../costing/shared/core/cost-engine';
import type { CostingInputs } from '../costing/shared/physics/costing-inputs';
import type { CatalogOperation } from '../costing/sheet-metal/operation/catalog-operation-resolver';
import type { GdtCallout } from '../costing/shared/physics/gdt-callouts';
import type { FactMismatch } from '../costing/shared/physics/drawing-cad-consistency';
import type { RouteFeatureRecognition } from '../costing/plastic-molding/operation/route-feature-recognition';

export type ResolvedCostingInputsDto = CostingInputs;

export interface ProcessCO2 {
  process: string;
  machineClass: string;
  energyKwh: number;
  co2Kg: number;
  energySource: 'machine' | 'lookup' | 'default';
}

interface CO2Contributor {
  label: string;
  co2Kg: number;
  pct: number;
}

interface ScoreBreakdown {
  materialEfficiency: number;
  carbonIntensity: number;
  recyclability: number;
  processEnergy: number;
}

export interface SustainabilitySummaryDto {
  netWeightKg: number;
  scrapKg: number;
  wasteCostInr: number;
  materialUtilizationPct: number;
  materialCo2Kg: number;
  materialCo2PerKg: number;
  materialCo2Source: 'lookup' | 'default';
  processCo2Breakdown: ProcessCO2[];
  totalProcessEnergyKwh: number;
  totalProcessCo2Kg: number;
  totalCo2Kg: number;
  co2PerKgPart: number;
  co2Contributors: CO2Contributor[];
  recyclabilityPct: number;
  sustainabilityScore: number;
  scoreBreakdown: ScoreBreakdown;
  opportunities: string[];
  factorsSource: string;
}

export interface RouteResultSustainability {
  totalCo2Kg: number;
  totalProcessEnergyKwh: number;
  wasteCostInr: number;
  sustainabilityScore: number;
}

import type { CapabilityCheck, MachineSelectionResult } from './machine-selection.dto';
import type { BlankSpecDto } from './blank-spec.dto';
import type { CadEvidenceKey } from '../costing/shared/cad-evidence';

export interface FeatureOp {
  name: string;
  timeSec: number;
  featureType: string;
  count: number;
  featureIds?: string[];
  occurrenceRefs?: Array<{ featureId: string; occurrenceIndex: number }>;
  faceIds?: number[];
  componentIds?: string[];
  basis?: { requirement: string; source: string; reason: string };
}

export type SourceRef =
  | { kind: 'variable'; domain: string; name: string }
  | {
      kind: 'lookup';
      domain: string;
      table: string;
      column: string;
      row: Record<string, string | number> | null;
    }
  | {
      kind: 'machine';
      machineId: string;
      machineName: string;
      machineClass?: string;
      location?: string | null;
      column: string;
    }
  | { kind: 'material'; materialId: string; materialName: string; column: string }
  | { kind: 'cad'; evidence: CadEvidenceKey }
  | {
      kind: 'features';
      label: string;
      features: Array<{ featureId: string; occurrenceIndex?: number }>;
    }
  | { kind: 'faces'; label: string; faceIds: number[] }
  | {
      kind: 'calculation';
      name: string;
      evidence: CadEvidenceKey | null;
      steps: CalculationTraceStep[];
    }
  | {
      kind: 'smTable';
      table: SheetMetalSourceTable;
      column: string;
      row: Record<string, string | number> | null;
    }
  | {
      kind: 'calculatorField';
      calculator: string;
      field: string;
      defaults: CalculatorFieldDefault[];
    }
  | { kind: 'costingInput'; field: CostingInputField };

export type CostingInputField =
  'batchSize' | 'annualVolume' | 'productionLifeYears' | 'location';

export interface CalculatorFieldDefault {
  field: string;
  value: number | string | null;
  unit: string | null;
  source: string | null;
}

export const SHEET_METAL_LIBRARY_TABLES = [
  'turret_machines',
  'waterjet_machines',
  'deslag_allowance',
  'stroke_rate_factor',
  'press_brake_machines',
] as const;
export type SheetMetalSourceTable =
  | (typeof SHEET_METAL_LIBRARY_TABLES)[number]
  | 'inspection_operation_defaults'
  | `sm_lookup_${string}`;

export interface CalculationTraceStep {
  fieldName: string;
  displayLabel: string;
  kind: 'input' | 'calculated';
  value: number | string | null;
  unit?: string | null;
  source?: string;
  formula?: string;
  stepType?: 'physics' | 'lookup';
  evidence?: CadEvidenceKey;
  ref?: SourceRef;
  group?: string;
  groupField?: string;
  formulaId?: string;
  formulaVersion?: number;
  state?: 'VALIDATED' | 'ASSUMED' | 'UNSUPPORTED';
  override?: { original: number | null; reason: string };
  sumOf?: SummedOperation[];
  operation?: number;
  settable?: { calculator: string; field: string };
}

export interface SummedOperation {
  operation: number;
  name: string;
  seconds: number;
  count?: number;
  factor?: number;
}

export type LookupPolicyType = 'EXACT_MATCH' | 'INTERPOLATE' | 'RANGE' | 'FORMULA';

export interface LookupQueryParam {
  column: string;
  value: string | number;
  unit?: string;
}

export interface LookupTableRow {
  columns: Record<string, string | number>;
  matchedDimensions?: number;
  totalDimensions?: number;
}

export interface LookupResolution {
  table: string;
  policy: LookupPolicyType;
  queryParams: LookupQueryParam[];
  matchedRow: LookupTableRow | null;
  nearestRows: LookupTableRow[];
}

export interface ValidatedInput {
  fieldName: string;
  value: string | number;
  source: string;
}

export interface LookupGap {
  gapType: 'missing_lookup';
  process: string;
  machineClass: string;
  inputValidation: ValidatedInput[];
  lookupResolution: LookupResolution;
  requiredAction: string;
  suggestedSources?: string[];
  priority: 'low' | 'medium' | 'high';
}
export interface UnsupportedOperationGap {
  gapType: 'unsupported_operation';
  process: string;
  machineClass: string;
  reason: string;
  requiredCapability?: string;
  requiredAction?: string;
}
export type PhysicsGap = LookupGap | UnsupportedOperationGap;

export type ConfidenceLevel = 'verified' | 'derived' | 'unsupported';

export type ResolutionStatus =
  | 'resolved'
  | 'nearest_match'
  | 'missing_lookup'
  | 'unsupported_operation'
  | 'invalid_input';

export interface ManufacturingPhysicsResult {
  calculatorId: string | null;
  calculatorVersion: number | null;
  formulaVersion: number | null;
  inputs: CalculationTraceStep[];
  lookupTrace: CalculationTraceStep[];
  formulas: CalculationTraceStep[];
  intermediateResults: Record<string, number>;
  outputs: Record<string, number | undefined>;
  warnings: string[];
  provenance: Record<string, string>;
  trace: CalculationTraceStep[];
  gap: PhysicsGap | null;
  confidence: ConfidenceLevel;
  resolutionStatus: ResolutionStatus;
}

export interface ProcessLineCost {
  process: string;
  processGroup?: string;
  processRoute?: string;
  operation?: string;
  hostMachineClass?: string;
  catalogOperations?: CatalogOperation[];
  actsOnWholePart?: boolean;
  setups?: { count: number; basis: string };
  formsPartFeatures?: boolean;
  gdtCallouts?: GdtCallout[];
  setupCost: number;
  runCost: number;
  totalCost: number;
  cycleTimeMin: number;
  setupTimeMin?: number;
  setupTimeSource?: 'calculator' | 'machine' | 'operation_lookup' | 'workholder' | 'none';
  operators?: number | null;
  machineCostPerPart?: number;
  laborCostPerPart?: number;
  otherCostPerPartUsd?: number;
  otherCostPerPart?: number;
  otherCostDetail?: string;
  hourlyRate: number;
  rateSource:
    | 'mhr_database'
    | 'no_db_rate'
    | 'tooling_amortization'
    | 'consumable_allowance'
    | 'no_cost_feature';
  machineClass: string;
  machineName: string | null;
  commodityCode: string | null;
  labourRate?: number | null;
  labourRateSource?: LhrRateSource | null;
  machineSelection?: MachineSelectionResult;
  machineChoice?: MachineChoiceDto;
  mhrId?: string | null;
  benchmarkMhrId?: string | null;
  stockStep?: boolean;
  featureBreakdown?: FeatureOp[];
  camTime?: {
    source: 'uploaded' | 'generated';
    programs: string[];
    machineName: string | null;
    operations: Array<{
      name: string;
      program: string;
      timeSec: number;
      holes: number;
      operation?: string;
      faceIds?: number[];
      place?: number;
      setup?: { number: number; index: number };
      split?: {
        cuttingS: number;
        rapidS: number;
        retractS: number;
        toolChangeS: number;
        turnS: number;
        threadS: number;
      };
    }>;
    calculatorMin: number | null;
    unreachedPct: number;
  };
  wirePlan?: {
    machineName: string | null;
    wire: string;
    threadingS: number;
    slots: {
      key: string;
      label: string;
      featureId: string;
      occurrenceIndex: number;
      thicknessMm: number;
      passes: { name: string; feedMmMin: number }[];
    }[];
  };
  featureOperations?: Array<{
    operation: string | null;
    featureType: string;
    instances: Array<{
      label: string;
      featureId: string | null;
      occurrenceIndex: number;
    }>;
    reason: string;
  }>;
  calculationTrace?: CalculationTraceStep[];
  calculationSnapshot?: import('../costing/plastic-molding/calculation-snapshot').CalculationSnapshot;
  lookupMatches?: Record<string, { table: string; row: Record<string, string | number> }>;
  calculatorId?: string;
  calculatorName?: string;
  calculatorVersion?: number;
  physicsGap?: PhysicsGap;
  confidence?: ConfidenceLevel;
  capabilityConfidence?: ConfidenceLevel;
  savedMachineExplanations?: Record<
    string,
    { reasons: string[]; capabilityCheck: CapabilityCheck | null }
  >;
}

export type CostStatus = 'complete' | 'incomplete';

export interface QuoteValidationDto {
  state: 'VALIDATED' | 'ASSUMED' | 'UNSUPPORTED';
  complete: boolean;
  formulas: Array<{
    id: string;
    version: number;
    name: string;
    state: 'VALIDATED' | 'ASSUMED' | 'UNSUPPORTED';
  }>;
  assumptions: string[];
  unsupported: Array<{ id: string; name: string; stagedData: string }>;
}

export interface VacuumCastingToolDto {
  key: string;
  description: string;
  detail: string;
  costUsd: number | null;
  perPartUsd: number | null;
  amortizationParts: number;
}

export interface VacuumCastingBreakdown {
  resin: {
    name: string;
    imitates: string | null;
    basis: string | null;
    priceBasis: string | null;
    perCastingKg: number;
  };
  cavities: number;
  layout: { columns: number; rows: number };
  mould: {
    lengthMm: number;
    widthMm: number;
    heightMm: number;
    siliconeKg: number;
    costUsd: number;
  };
  mouldComplexity: string;
  mouldComplexityReason: string;
  castingsPerMould: number;
  moulds: number;
  mouldsCuredTogether: number | null;
  quantity: number;
  quantitySource: 'annual_volume' | 'batch';
  timeInMouldMin: number;
  toolingUsd: number | null;
  costPerPartWithTooling: number | null;
  tooling: VacuumCastingToolDto[];
  estimates: string[];
}

export interface MachineSetupPlan {
  from: 'cam' | 'features';
  setups: {
    sides: number;
    programs: string[];
    oblique: boolean;
  }[];
  basis: string;
  assumed: string | null;
  maxTiltDeg: number | null;
}

export interface RouteMachineSetups {
  machineClass: string;
  label: string;
  setups: number;
  plan?: MachineSetupPlan;
}

export interface CostSummaryDto {
  scenarioReady?: boolean;
  missingInputs?: string[];

  costStatus?: CostStatus;
  incompleteProcesses?: string[];
  uncostedOperations?: string[];
  uncostedReasons?: Record<string, string>;
  costGaps?: string[];

  drawingCadConsistency?: FactMismatch[];

  featureRecognition?: RouteFeatureRecognition | null;

  materialCost: number;
  materialGrade: string;
  grossWeightKg: number;
  materialCostPerKg: number;
  materialSource: 'db' | 'default';

  processLines: ProcessLineCost[];
  totalProcessCost: number;

  totalCost: number;

  cycleTimes: {
    laserMin: number;
    pressBrakeMin: number;
    tappingMin: number;
    deburrMin: number;
    totalMin: number;
  };

  batchSize: number;
  family: string;
  setupCount?: number;
  setupPlan?: MachineSetupPlan;
  setupsByMachine?: RouteMachineSetups[];
  machiningWorkholding?: WorkholdingSelection;
  machiningTooling?: MachiningWorkholdingItem[];
  nearNetBlank?: NearNetBlankSummary;

  blankSpec?: BlankSpecDto;

  materialRemoval?: {
    billetWeightKg: number;
    finishedWeightKg: number;
    utilizationPct: number;
    chipScrapPct: number;
  };

  warnings: string[];
  ratesSource: string;

  geometryProvenance?: {
    bendSource: 'cad' | 'drawing';
  };

  currency?: string;
  currencySymbol?: string;
  toUsdRate?: number;
  usdToDisplayRate?: number;

  costOverrides?: Record<string, number>;

  sustainability: SustainabilitySummaryDto;

  processTree?: import('../costing/plastic-molding/process/process-tree').IMProcessTree;

  injectionMolding?: InjectionMoldingBreakdown;
  validation?: QuoteValidationDto;

  dieCasting?: DieCastingBreakdown;
  castingMetal?: { partKg: number; chargedKg: number };
  sandCasting?: SandCastingBreakdown;
  forging?: ForgingBreakdown;
  forgingDies?: {
    sets: number;
    costUsd: number;
    perPartUsd: number | null;
    detail: string;
  };
  firstArticleInspection?: {
    costUsd: number | null;
    perPartUsd: number | null;
    detail: string;
    machineName: string | null;
  };
  investmentCasting?: InvestmentCastingBreakdown;
  powderMetal?: PowderMetalBreakdown;
  sourceComponent?: {
    itemId: string;
    name: string;
    basis: 'fully_burdened' | 'piece_part';
    materialCost: number;
    processCost: number;
    toolingCost: number;
    totalCost: number;
    asSuppliedFeatures: number;
    removedVolumeMm3: number | null;
    derived?: boolean;
    blankProcess?: string;
    allowanceVolumeMm3?: number;
    asSuppliedFaceIds?: number[];
  };
  composites?: CompositesBreakdown;
  compositesTooling?: {
    key: string;
    description: string;
    detail: string;
    costUsd: number;
    perPartUsd: number;
    amortizationParts: number;
  }[];
  additive?: AdditiveBreakdown;
  barTube?: BarTubeBreakdown;
  multiSpindle?: MultiSpindleBreakdown;
  stockMachining?: StockMachiningBreakdown;
  rotoBlow?: RotoBlowBreakdown;
  pcb?: PcbBreakdown;
  pcbTooling?: Array<{
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    perPartUsd: number | null;
    amortizationParts: number | null;
  }>;
  rotoBlowTooling?: Array<{
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    perPartUsd: number | null;
  }>;
  vacuumCasting?: VacuumCastingBreakdown;
  vacuumCastingTooling?: VacuumCastingToolDto[];
  hydroforming?: HydroformingBreakdown;
  hydroformingTooling?: {
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    toolCostUsd: number | null;
    perPartUsd: number | null;
    amortizationParts: number | null;
  }[];
  rollForming?: RollFormingBreakdown;
  rollFormingTooling?: {
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    toolCostUsd: number | null;
    perPartUsd: number | null;
    amortizationParts: number | null;
  }[];
  barTubeTooling?: Array<{
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    perPartUsd: number | null;
  }>;
  assembly?: AssemblyBreakdown;
  materialOfParts?: boolean;
  materialNotCosted?: string;
  partAssembly?: PartAssemblyBreakdown;
  insertMolding?: InsertMoldingBreakdown;
  multiShot?: MultiShotBreakdown;
  patternTooling?: {
    tools: number;
    costUsd: number;
    perPartUsd: number | null;
    detail: string;
  };

  dieTooling?: DieToolingDto;

  secondaryOperations?: SecondaryOperationsDto;

  coreboxTooling?: {
    boxes: number;
    costUsd: number;
    perPartUsd: number | null;
    detail: string;
  };

  calculatorRuns?: Record<string, CalculatorRunDto>;

  dieCastingProcess?: DieCastingProcessChoiceDto;

  driverImpacts?: Array<{
    driver: string;
    step: string;
    unit: string;
    baselineValue: number;
    variantValue: number;
    deltaPerPart: number;
    lines: Array<{ line: string; deltaPerPart: number }>;
  }>;

  tooling?: ToolingCostDto;
}

export interface CalculatorRunDto {
  calculatorId: string | null;
  calculatorVersion: number | null;
  name: string;
  output: string;
  value: number | null;
  trace: CalculationTraceStep[];
  lookupMatches: Record<string, { table: string; row: Record<string, string | number> }>;
  missing: string[];
}

export interface SandGatingLayout {
  sprueDiameterMm: number;
  sprueHeightMm: number;
  wellDiameterMm: number;
  wellDepthMm: number;
  runnerWidthMm: number;
  runnerHeightMm: number;
  runnerLengthMm: number;
  ingates: number;
  ingateWidthMm: number;
  ingateHeightMm: number;
  ingateLengthMm: number;
  risers: number;
  riserDiameterMm: number;
  riserHeightMm: number;
}

export interface ForgingBreakdown {
  route: string;
  routeLabel: string;
  complexity: number;
  barDiameterMm: number;
  multLengthMm: number;
  heating: 'induction' | 'furnace';
  hits: number;
  forming: { quantity: 'force_kn' | 'energy_j'; value: number };
  trimForceKn: number | null;
  flash: { thicknessMm: number; widthMm: number; volumeMm3: number } | null;
  complete: boolean;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
}

export interface MultiShotBreakdown {
  route: string;
  routeLabel: string;
  complete: boolean;
  shots: Array<{
    name: string;
    source: 'bom' | 'part' | 'cost_guide';
    itemId: string | null;
    grade: string | null;
    volumePct: number | null;
    volumeMm3: number;
    cycleSec: number | null;
    clampT: number | null;
    shotGppsG: number | null;
  }>;
  components: Array<{
    id: string | null;
    name: string;
    perPart: number;
    massKg: number | null;
  }>;
  press: {
    name: string | null;
    orientation: string | null;
    units: number | null;
    stations: number | null;
    rotatingStack: boolean;
    indexSec: number | null;
    reasons: string[];
  };
  cycleSec: number | null;
  loaderName: string | null;
  loadSecPerPart: number | null;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
}

export interface InsertMoldingBreakdown {
  route: string;
  routeLabel: string;
  complete: boolean;
  inserts: Array<{
    id: string | null;
    name: string;
    perPart: number;
    massKg: number | null;
    source: 'bom' | 'cost_guide' | 'cad';
  }>;
  cadInsertCandidates: number | null;
  loaderName: string | null;
  loadSecPerPart: number | null;
  press: {
    name: string | null;
    tableConfiguration: string | null;
    tablePress: boolean;
    reasons: string[];
  };
  moldingCycleSec: number | null;
  shotSec: number | null;
  toolingNote: string | null;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
}

export interface AssemblyBreakdown {
  route: string | null;
  routeLabel: string | null;
  complete: boolean;
  components: Array<{
    id: string;
    name: string;
    quantity: number;
    massKg: number | null;
    massSource: 'weight' | 'volume' | null;
    massAtMostKg: number | null;
    maxDimensionMm: number | null;
    threadedHoles: number;
  }>;
  joints: Array<{
    id: string;
    process: string;
    routeProcess: string | null;
    operation: string | null;
    label: string;
    count: number;
    source: 'derived' | 'engineer';
    enabled: boolean;
    componentId: string | null;
    featureIds: string[];
    lengthMm: number | null;
    throatMm: number | null;
    depthMm: number | null;
    areaMm2: number | null;
    weldMaterial: string | null;
    gas: string | null;
    position: string | null;
    wireDiameterMm: number | null;
    timeS: number | null;
    prep: boolean;
    cleanUp: boolean;
    cycleSec: number | null;
    consumablesCost: number | null;
    reason: string | null;
  }>;
  operationTimes?: { operation: string; timeS: number | null }[];
  consumablesCost: number;
  adhesiveKg: number;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
}

export interface PartAssemblyBreakdown {
  route: string | null;
  routeLabel: string | null;
  complete: boolean;
  components: {
    id: string;
    name: string;
    quantity: number;
    massKg: number | null;
    massSource: 'weight' | 'volume' | null;
    maxDimensionMm: number | null;
  }[];
  weldmentMassKg: number | null;
  thicknessMm: number | null;
  thicknessSource: string;
  material: string | null;
  cutCodeFamily: string | null;
  welds: {
    id: string;
    process: string;
    routeProcess: string | null;
    operation: string;
    feature: string;
    label: string;
    count: number | null;
    lengthMm: number | null;
    sizeMm: number | null;
    thicknessMm: number | null;
    areaMm2: number | null;
    depthMm: number | null;
    bevel: boolean;
    grind: boolean;
    finishGrind: boolean;
    wireBrush: boolean;
    enabled: boolean;
    cycleSec: number | null;
    wireKg: number | null;
    reason: string | null;
  }[];
  wireCost: number;
  options: {
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }[];
}

export interface HydroformingBreakdown {
  route: string;
  routeLabel: string;
  rule: {
    route: string;
    ratio: number;
    depthMm: number;
    widthMm: number;
    threshold: number;
    basis: string;
  };
  draws: number;
  drawRatiosPct: number[];
  blank: { method: string; areaMm2: number; addendumMm: number; massKg: number };
  nest: {
    method: string;
    partsPerSheet: number;
    utilizationPct: number;
    sheetLengthMm: number;
    sheetWidthMm: number;
  } | null;
  press: { name: string; formingCycleTimeS: number } | null;
  partsPerTray: { value: number; requested: number | null; max: number | null } | null;
  handAdjustingLengthMm: number;
  throwPadAreaMm2: number;
  cappingTools: number;
  holes: { pierced: number; inFormedWalls: number };
  intensifier: boolean;
  complete: boolean;
  options: {
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }[];
}

export interface RollFormingBreakdown {
  route: string;
  routeLabel: string;
  rule: { route: string; closed: boolean; basis: string };
  section: {
    heightMm: number;
    widthMm: number;
    closed: boolean;
    bends: number;
    curveRadiusMm: number | null;
    tube: {
      outerDiameterMm: number | null;
      outerWidthMm: number | null;
      outerHeightMm: number | null;
      wallMm: number | null;
    } | null;
    sharpBends: {
      count: number;
      pricedRadiusMm: number | null;
      stripChangeMm: number;
      basis: string;
    } | null;
  };
  materialPriceSource: string | null;
  strip: {
    widthMm: number;
    measuredWidthMm: number;
    thicknessMm: number;
    lengthMm: number;
    feedLengthMm: number;
    slugMm: number;
    massKg: number;
    partMassKg: number;
  };
  stations: {
    forming: number;
    leadIn: number;
    finishing: number;
    rule: number;
    total: number;
    override: number | null;
    panel: boolean;
    levelSource: string;
    flangeSource: string;
    standSpacingMm: number | null;
    groups: {
      firstBend: number;
      lastBend: number;
      rib: boolean;
      level: number | null;
      spanMm: number | null;
      signedTurnDeg: number | null;
    }[];
    directionsMeasured: boolean;
    levels: {
      level: number;
      bends: number;
      maxAngleDeg: number;
      flangeCarriedMm: number | null;
      passes: number;
      degreesPerPass: number;
      governedBy: 'lift angle' | 'flange length';
    }[];
  };
  mill: {
    name: string;
    stands: number | null;
    shaftDiameterMm: number | null;
    type: string | null;
    curveUnit: boolean;
    requiredShaftMm: number | null;
  } | null;
  lineSpeed: {
    mmPerS: number;
    limiting: string | null;
    multiplier: number;
    speedsTried: number;
    caps: { name: string; mmPerS: number }[];
  } | null;
  coil: {
    massKg: number;
    partsPerCoil: number;
    changeTimeS: number;
    perPartS: number;
    method: string;
    setupMethod: string;
  } | null;
  dieSharpeningPerPartS: number;
  flattener: { needed: boolean; reason: string };
  punching: {
    dieStations: string[];
    punched: number;
    notPunched: { featureType: string; count: number; reason: string }[];
    minHoleMm: number | null;
  } | null;
  welding: {
    process: string;
    machine: string | null;
    source: 'rule' | 'cost guide';
  } | null;
  forcesKn: { punch: number | null; cutOff: number | null };
  feasible: boolean;
  complete: boolean;
  options: {
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }[];
}

export interface PcbFactDto<T> {
  value: T;
  basis: 'board_files' | 'cad_model' | 'cost_guide' | 'reference_default' | 'derived';
  source: string;
}

export interface PcbBreakdown {
  route: string | null;
  routeLabel: string | null;
  board: {
    lengthMm: PcbFactDto<number>;
    widthMm: PcbFactDto<number>;
    areaMm2: PcbFactDto<number>;
    thicknessMm: PcbFactDto<number>;
    layers: PcbFactDto<number>;
    outerCopperOz: PcbFactDto<number>;
    innerCopperOz: PcbFactDto<number> | null;
    finish: PcbFactDto<string>;
    soldermaskSides: PcbFactDto<number>;
    silkscreenSides: PcbFactDto<number>;
    testPoints: PcbFactDto<number> | null;
    holes: Array<{ diameterMm: number; plated: boolean; count: number }>;
    holesSource: string;
  };
  finishLabel: string;
  stackup: {
    sequence: string[];
    cores: number;
    foils: number;
    innerCores: number;
    prepregSpaces: number;
    coreDielectricMm: number | null;
    laminated: boolean;
  } | null;
  nest: {
    boardsPerPanel: number;
    arraysPerPanel: number;
    boardsPerArray: number;
    panelMm: number[];
    utilization: number;
    note: string;
  } | null;
  materials: Array<{ name: string; count: number; usdPerM2: number; detail: string }>;
  finishOptions: Array<{
    finish: string;
    label: string;
    totalCost: number | null;
    reason: string | null;
  }>;
  complete: boolean;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
  assembly: PcbAssemblyBreakdown | null;
}

export interface PcbAssemblyBreakdown {
  included: boolean;
  mode: 'auto' | 'include' | 'bare';
  basis: string;
  processes: Array<{ group: string; steps: string[]; basis: 'auto' | 'user' }>;
  counts: {
    placements: number;
    placementsTop: number;
    placementsBottom: number;
    feeders: number;
    sides: string[];
    thtParts: number;
    joints: number;
    nets: number | null;
    bomComponents: number;
  };
  smtLine: { placers: number; maxPlacers: number; taktSec: number } | null;
  thtSolder: {
    chosen: string | null;
    basis: 'auto' | 'user';
    options: Array<{
      key: string;
      label: string;
      costPerBoard: number | null;
      reason: string | null;
    }>;
  } | null;
  test: {
    chosen: string | null;
    basis: 'auto' | 'user';
    options: Array<{
      key: string;
      label: string;
      costPerBoard: number | null;
      reason: string | null;
    }>;
  } | null;
}

export interface RotoBlowBreakdown {
  route: string;
  routeLabel: string;
  envelopeMm: number[];
  wallMm: number;
  insideVolumeMm3: number;
  partingLineMm: number | null;
  spouts: Array<{ id: string; diameterMm: number }>;
  partsPerCycle: number | null;
  coolingTimeS: number | null;
  materialMassKg: number;
  partMassKg: number;
  features: Array<{
    id: string;
    featureType: string;
    operation: string;
    process: string;
    reason: string;
  }>;
  complete: boolean;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
}

export interface BarTubeBreakdown {
  route: string;
  routeLabel: string;
  stockForm: string;
  sectionWidthMm: number;
  sectionHeightMm: number;
  wallMm: number | null;
  sectionAreaMm2: number;
  developedLengthMm: number;
  partsPerStock: number | null;
  materialMassKg: number;
  partMassKg: number;
  stockPricePerKg: number | null;
  stockMissing: string | null;
  bends: Array<{ clrMm: number; angleDeg: number }>;
  holeCount: number;
  openingCount: number;
  ends: Array<{ end: string; variant: string; cutAngleDeg: number | null }>;
  forms: Array<{ end: string; variant: string }>;
  bendPlan: Array<{
    index: number;
    clrMm: number;
    angleDeg: number;
    method: string | null;
    toolKey: string | null;
    mandrel: boolean;
    reason: string | null;
  }>;
  plate: {
    thicknessMm: number;
    blankLengthMm: number;
    blankWidthMm: number;
    cutLengthMm: number;
  } | null;
  complete: boolean;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
}

export interface MultiSpindleBreakdown {
  route: string;
  routeLabel: string;
  machineName: string | null;
  spindles: number;
  cycleSec: number | null;
  indexSec: number | null;
  stations: Array<{
    spindle: number;
    backWork: boolean;
    seconds: number;
    slowest: boolean;
    operations: Array<{ name: string; slide: string; seconds: number }>;
  }>;
  splits: string[];
  bar: {
    form: string;
    sizeMm: number;
    sizeLabel: string;
    unitSystem: string;
    snapped: boolean;
    requiredMm: number;
    allowancePerSideMm: number;
    partingWidthMm: number;
    facingStockMm: number;
    lengthPerPartMm: number;
    barLengthMm: number;
    remnantMm: number;
  };
  partsPerBar: number | null;
  materialMassKg: number | null;
  partMassKg: number | null;
  stockPricePerKg: number | null;
  stockMissing: string | null;
  complete: boolean;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
}

export interface StockMachiningBreakdown {
  rule: { form: string; basis: string };
  stock: {
    form: string;
    sizeLabel: string;
    boughtAMm: number;
    boughtBMm: number | null;
    requiredAMm: number;
    requiredBMm: number | null;
    requiredLengthMm: number;
    allowance: { endMm: number; widthMm: number; heightMm: number; setInCostGuide: boolean };
    endAllowanceMm: number;
    unitSystem: string;
    piece: { lengthMm: number; widthMm: number | null; thicknessMm: number | null };
    cutWidthMm: number;
    cutOff: 'saw' | 'parting';
    partsPerStock: number;
    stocksForBatch: number;
    stockLengthMm: number;
    stockWidthMm: number | null;
    virtualPlate: boolean;
    barEndMm: number | null;
    utilizationPct: number;
    purchasedKg: number | null;
    pieceKg: number | null;
    partKg: number | null;
  } | null;
  fallback: string | null;
  options: {
    form: string;
    sizeLabel: string | null;
    unavailable: string | null;
    materialCost: number | null;
    sawCost: number | null;
    chosen: boolean;
  }[];
  roughing?: {
    technique: string;
    label: string;
    source: 'cost_guide' | 'default';
    defaultTechnique: string;
    fallback: string | null;
    options: {
      technique: string;
      label: string;
      chosen: boolean;
      unavailable: string | null;
      partsPerPlate: number | null;
      materialCost: number | null;
      separation: {
        process: string;
        machineClass: string | null;
        machineName: string | null;
        cost: number | null;
        timeSec: number | null;
      } | null;
      bulkVolumeMm3: number | null;
      processes: {
        process: string;
        chosen: boolean;
        unavailable: string | null;
        machineClass: string | null;
        machineName: string | null;
        partsPerPlate: number | null;
        materialCost: number | null;
        cutCost: number | null;
      }[];
    }[];
  };
  saw: {
    machineName: string;
    bundleBars: number;
    bundleBasis: string;
    cuttingRateMm2Min: number;
    cutSec: number;
    feedSec: number;
    loadSec: number;
    unloadSec: number;
    cycleSec: number;
  } | null;
  sawMissing: string | null;
  scrapCredit: { enabled: boolean; percent: number | null; credit: number };
  partSource: 'measured' | 'bounding box';
  asSuppliedFaceIds: { curvedWall: number[]; planarFace: number[] };
  endFaceIds: number[];
  stockLabel: string | null;
  notes: string[];
}

export interface AdditiveBreakdown {
  processGroup: string;
  route: string;
  routeLabel: string;
  buildDirection: string;
  buildDirectionSource: 'engineer' | 'least_support';
  selfSupportingDeg: number;
  buildHeightMm: number;
  footprintMm: number[];
  overhangAreaMm2: number;
  supportVolumeMm3: number;
  plateContactAreaMm2: number;
  partsPerBuild: number | null;
  layers: number | null;
  materialMassKg: number;
  complete: boolean;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
  }>;
  cleaning: Array<{
    id: string;
    type: string;
    label: string;
    measure: 'diameter' | 'volume';
    size: number;
    depthMm: number;
    timeSec: number;
  }>;
}

export interface CompositesBreakdown {
  route: string;
  routeLabel: string;
  laminateMm: number;
  plyThicknessMm: number;
  plySource: 'geometry' | 'scenario';
  plies: Array<{ index: number; areaMm2: number; perimeterMm: number; level: number }>;
  core: { areaMm2: number; perimeterMm: number; depthMm: number } | null;
  partsPerLoad: number | null;
  boughtAreaM2: number;
  plyMassKg: number;
  complete: boolean;
  options: Array<{
    route: string;
    label: string;
    complete: boolean;
    totalCost: number | null;
    reason: string | null;
    plies?: number;
    layupMin?: number | null;
    layupMachine?: string | null;
    totalMin?: number | null;
    materialCost?: number | null;
  }>;
}

export interface PowderMetalBreakdown {
  routeLabel: string;
  greenDensityKgM3: number;
  greenDensitySource: 'material' | 'scenario';
  compactionPressureMpa: number;
  pressForceKn: number;
  fillHeightMm: number;
  compressionRatio: number;
  belt: { speedMmPerMin: number; partsAcross: number; partsPerMetre: number } | null;
  complete: boolean;
}

export interface InvestmentCastingBreakdown {
  patternsPerTree: number;
  layers: number;
  treeHeightMm: number;
  treeWidthMm: number;
  treesInBatch: number;
  primaryDips: number;
  backupDips: number;
  gatesPerPattern: number;
  dryingHoursPerTree: number | null;
  complete: boolean;
}

export interface SandCastingBreakdown {
  mouldingProcess: string;
  mouldingMachine: string;
  cavities: number;
  coresMade: number;
  coresLeftSolid: number;
  complete: boolean;
  measuredBy: 'casting analysis' | 'cad-engine';
  gating: SandGatingLayout;
  flask: { lengthMm: number; widthMm: number; heightMm: number };
}

export interface MachineChoiceDto {
  rule: string;
  criteria: string[];
  chosen: string | null;
  capableCount: number;
  checkedCount: number;
  candidates: Array<{
    name: string;
    status: 'chosen' | 'capable' | 'rejected';
    perPartCost: number | null;
    reasons: string[];
  }>;
}

export interface SecondaryOptionDto {
  process: string;
  status: 'costed' | 'not_applicable' | 'gap';
  costPerPart: number | null;
  reason: string;
  fromDrawing: boolean;
  selected: boolean;
  machineName: string | null;
  cycleTimeSec: number | null;
  provisional?: boolean;
}

export interface SecondaryOperationsDto {
  source: 'scenario' | 'drawing';
  heat: SecondaryOptionDto[];
  surface: SecondaryOptionDto[];
  other: SecondaryOptionDto[];
  dataWarnings: string[];
}

export interface DieCastingProcessOptionDto {
  process: string;
  feasible: boolean | null;
  detail: string;
  pieceCost: number | null;
  toolingPerPart: number | null;
  total: number | null;
}

export interface DieCastingProcessChoiceDto {
  chosen: string;
  chosenBy: 'user' | 'auto' | 'none_feasible';
  basis: 'piece_and_tooling' | 'piece_only';
  options: DieCastingProcessOptionDto[];
}

export interface DieToolingDto {
  ok: boolean;
  reason: string | null;
  dieSizeMm: [number, number, number] | null;
  pressForceKn: number | null;
  complexity: 'Simple' | 'Average' | 'Complex';
  featureCount: number;
  steelKg: number | null;
  steelUsd: number | null;
  designHr: number | null;
  machiningHr: number | null;
  assemblyHr: number | null;
  ejectorPins: number | null;
  ejectorPinsUsd: number | null;
  labourUsd: number | null;
  markupPct: number;
  dieCostUsd: number | null;
  shotsPerDie: number | null;
  diesRequired: number | null;
  totalToolingUsd: number | null;
  perPartUsd: number | null;
  trace: Array<{ label: string; value: string }>;
}

interface DieCastingBreakdown {
  cavityCount: number;
  cavityConstrainedBy: 'user' | 'default' | 'large_part' | 'unverified';
  cavityLayouts: number[];
  defaultCavityCount: number;
  requiredClampKn: number | null;
  shotVolumeMm3: number | null;
  metal: {
    partKg: number;
    chargedKg: number;
    yieldLossFactor: number | null;
    meltedKg: number | null;
    returnedKg: number | null;
  };
}

export interface CavityOption {
  cavityCount: number;
  machineName: string | null;
  clampMachineT: number;
  pieceCostUsd: number;
  moldCostPerPartUsd: number | null;
  costPerPartUsd: number;
  chosen: boolean;
}

export interface InjectionMoldingBreakdown {
  moldingSubtype:
    | 'standard'
    | 'lsr'
    | 'insert'
    | 'overmold'
    | 'gas_assisted'
    | 'two_shot'
    | 'unscrewing';
  cavityCount: number;
  cavityConstrainedBy:
    | 'clamp'
    | 'shot_capacity'
    | 'economic'
    | 'default'
    | 'user'
    | 'lowest_cost'
    | 'unverified';
  cavityLayouts: number[];
  cavityOptions?: CavityOption[];
  cavityNote?: string;
  defaultCavityCount: number | null;
  runnerSystemType: 'hot' | 'cold';
  runnerScrapKg: number;
  gateType: string;
  undercutCount: number | null;
  partingComplexity: number | null;
  cycleTimeSec: number;
  cavityCycleTimeSec: number;
  costConfidence: number;

  projectedAreaCm2?: number | null;
  flowClass?: 'easy' | 'medium' | 'hard' | null;
  cavityPressureMpa?: number | null;
  clampTrace?: string | null;
  clampRequiredT?: number | null;
  clampMachineT?: number | null;
  clampUtilPct?: number | null;
  shotRequiredG?: number | null;
  shotMachineG?: number | null;
  shotUtilPct?: number | null;
}

export interface ToolingCostDto {
  moldClass: 'Class101' | 'Class102' | 'Class103' | 'Class104' | 'Class105';
  moldLifeShotRating: number;
  moldCostUsd: number;
  moldCostPerPartUsd: number;
  annualVolume: number;
  productionLifeYears: number;
  moldBomSubtotalUsd?: number;
  moldMissingComponents?: string[];
  moldEstimatedDesignHrs?: number;
  moldEstimatedMachiningHrs?: number;
  moldEstimatedAssemblyHrs?: number;
  moldEstimatedAssemblyOperators?: number;
  moldLabourCostUsd?: number | null;
  moldToolLifeShots?: number;
  moldsRequired?: number;
  moldBaseSteelUsd?: number;
  moldCavityMachiningUsd?: number;
  moldPolishUsd?: number;
  moldEjectorSystemUsd?: number;
  moldSprueAndLocatingRingUsd?: number;
  moldTryoutUsd?: number;
  moldSideActionUsd?: number;
  moldHeatTreatmentUsd?: number;
  moldCoolingUsd?: number;
  moldRibInsertUsd?: number;
  moldHotDropUsd?: number;
  moldBaffleUsd?: number;
  calculationTrace?: CalculationTraceStep[];
  calculatorName?: string;
}

export interface CostSummaryResponseDto extends CostSummaryDto {
  resolvedInputs: ResolvedCostingInputsDto;
}
