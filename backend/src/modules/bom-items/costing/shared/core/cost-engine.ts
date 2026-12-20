import {
  MATERIAL_OVERHEAD_PCT,
  UTILIZATION_ADVISORY_THRESHOLD_PCT,
  RATES_SOURCE_LABEL,
  resolveYieldPct,
} from './default-rates.constants';
import type { InspectionResult } from '../process/inspection-engine';
import {
  ENERGY_KWH_PER_HR,
  DEFAULT_ENERGY_KWH_PER_HR,
  GRID_CO2_KG_PER_KWH,
  MATERIAL_CO2_KG_PER_KG,
  MATERIAL_RECYCLABILITY_PCT,
  SUSTAINABILITY_FACTORS_LABEL,
} from '../physics/sustainability-factors.constants';
import type { NestingResult } from '../../sheet-metal/machine/sheet-metal-nesting.engine';
import type {
  CostSummaryDto,
  ProcessLineCost,
  ProcessCO2,
  SustainabilitySummaryDto,
  PhysicsGap,
  ConfidenceLevel,
} from '../../../dto/cost-breakdown.dto';
import type { SurfaceTreatmentDbRate } from './default-rates.constants';
import { NO_COST_FEATURE, isPerPartCharge } from './engine-kernel';

export { eMithranTerms } from './engine-kernel';
export type { EMithranTermsArgs, EMithranTermsResult } from './engine-kernel';
import { computePressBrakeCost } from '../../sheet-metal/process/press-brake-engine';
import {
  composeFeatureDrivenOperations,
  composeOperationSequence,
} from '../../sheet-metal/operation/feature-driven-operations';
import { computeLaserCuttingCost } from '../../sheet-metal/process/laser-cutting-engine';
import {
  overlayRejectionReason,
  type PersistedCostCurrencyBasis,
} from './persisted-currency-contract';
import { calculationOfRow } from '../calculator-run';
import type { WireEdmTech } from '../../machining/operation/wire-edm-time';

export type LhrRateSource = 'mhr_machine_specific' | 'no_lhr_rate';

export interface MHRRateInput {
  rate: number;
  source: 'mhr_database' | 'no_db_rate';
  machineClass: string;
  hostMachineClass?: string;
  machineName: string | null;
  commodityCode: string | null;
  selection?: import('../../../dto/machine-selection.dto').MachineSelectionResult;
  labourRate?: number | null;
  labourRateSource?: LhrRateSource | null;
  operators?: number | null;
  pressCycleTimeS?: number | null;
  handlingConstS?: number | null;
  handlingMassCoeffSPerKg?: number | null;
  cutToLengthCycleConstS?: number | null;
  cutToLengthCycleMassCoeffSPerKg?: number | null;
  cutToLengthCutSpeedS?: number | null;
  numberSpindles?: number | null;
  drumIndexTimeS?: number | null;
  transferTimeS?: number | null;
  stockFeedTimeS?: number | null;
  speedSynchronizationTimeS?: number | null;
  maxSpindleRpm?: number | null;
  liveToolingMaxRpm?: number | null;
  wireEdmTech?: WireEdmTech | null;
  maxTiltDeg?: number | null;
  rapidTraverseMmPerMin?: number | null;
  setupTimeHr?: number | null;
  directOverheadRate?: number | null;
  indirectOverheadRate?: number | null;
  machineLaborRateUsdHr?: number | null;
  mhrRecordId?: string | null;
  referenceSetupTimeHr?: number | null;
  benchmarkMhrId?: string | null;
}

export interface CostEngineInput {
  sheetThicknessMm: number;
  cutLengthMm: number;
  pierceCount: number;
  bendCount: number;
  flatPatternAreaMm2: number;
  holeCount: number;

  flatPatternLengthMm?: number;
  flatPatternWidthMm?: number;

  bendLengthMm?: number;
  shoulderWidthMm?: number;

  partComplexity?: 'simple' | 'medium' | 'complex';

  materialGrade: string | null;
  materialCostPerKg: number;
  materialDensityKgM3: number;
  materialSource: 'db' | 'default';
  utsMpa?: number | null;
  shearStrengthMpa?: number | null;
  scrapPricePerKg?: number;

  directLaborRatePerHr?: number;
  qaInspectorRatePerHr?: number;

  yieldPct?: number;

  laserPowerW?: number;
  machineOperators?: number;

  handlingTimeMin?: number;
  toolSetupPressMin?: number;
  toolSetupBrakeMin?: number;
  samplingRate?: number;
  inspectionTimeMin?: number;
  /**
   * Real per-operation setup minutes from sm_lookup_op_setup_time, or `null`
   * for an operation with no row. Null, not 0 — resolveSetupMinutes treats 0 as
   * "never populated" and falls through, and encoding the absence as a real
   * quantity is what let a press line charge $0.00 setup.
   */
  opSetupMinByOp?: Partial<
    Record<
      'tapping' | 'counterbore' | 'countersink' | 'pem_insertion' | 'burring' | 'ream',
      number | null
    >
  >;

  laserCycleTimeSecFromCalculator?: number;
  laserCalculatorId?: string | null;
  laserCalculatorVersion?: number | null;
  laserPhysicsGap?: PhysicsGap | null;
  laserConfidence?: ConfidenceLevel;
  pressBrakeCycleTimeSecFromCalculator?: number;
  pressBrakeSetupTimeMinFromCalculator?: number;
  pressBrakeCalculatorId?: string | null;
  pressBrakeCalculatorVersion?: number | null;
  pressBrakePhysicsGap?: PhysicsGap | null;
  pressBrakeConfidence?: ConfidenceLevel;
  tappingCycleTimeSecFromCalculator?: number;
  tappingCalculatorId?: string | null;
  tappingCalculatorVersion?: number | null;
  tappingPhysicsGap?: PhysicsGap | null;
  tappingConfidence?: ConfidenceLevel;
  deburrCycleTimeSecFromCalculator?: number;
  deburrCalculatorId?: string | null;
  deburrCalculatorVersion?: number | null;
  deburrPhysicsGap?: PhysicsGap | null;
  deburrConfidence?: ConfidenceLevel;
  counterboreCycleTimeSecFromCalculator?: number;
  counterboreCalculatorId?: string | null;
  counterboreCalculatorVersion?: number | null;
  counterborePhysicsGap?: PhysicsGap | null;
  counterboreConfidence?: ConfidenceLevel;
  countersinkCycleTimeSecFromCalculator?: number;
  countersinkCalculatorId?: string | null;
  countersinkCalculatorVersion?: number | null;
  countersinkPhysicsGap?: PhysicsGap | null;
  countersinkConfidence?: ConfidenceLevel;

  nestingResult?: NestingResult;

  threads: Array<{
    size: string;
    count: number;
    pitchMm?: number;
    depthMm?: number;
    isThrough?: boolean;
  }>;
  batchSize: number;
  family: string;

  counterboreCount?: number;
  countersinkCount?: number;
  pemCount?: number;
  pemCycleTimeSecFromCalculator?: number;
  pemCalculatorId?: string | null;
  pemCalculatorVersion?: number | null;
  pemPhysicsGap?: PhysicsGap | null;
  pemConfidence?: ConfidenceLevel;
  pemPartSpecs?: string[];
  extrudedFlangeCount?: number;
  burringCycleTimeSecFromCalculator?: number;
  burringCalculatorId?: string | null;
  burringCalculatorVersion?: number | null;
  burringPhysicsGap?: PhysicsGap | null;
  burringConfidence?: ConfidenceLevel;
  tightestToleranceMm?: number | null;
  reamCycleTimeSecFromCalculator?: number;
  reamCalculatorId?: string | null;
  reamCalculatorVersion?: number | null;
  reamPhysicsGap?: PhysicsGap | null;
  reamConfidence?: ConfidenceLevel;

  inspectionResult?: InspectionResult;

  mhrRates?: {
    laser: MHRRateInput;
    pressBrake: MHRRateInput;
    deburring: MHRRateInput;
    tapping: MHRRateInput;
    drillPress?: MHRRateInput;
    pemPress?: MHRRateInput;
    holeForming?: MHRRateInput;
    inspection?: MHRRateInput;
  };

  location?: string;

  surfaceAreaMm2?: number;
  surfaceTreatment?: string | null;
  surfaceTreatmentDbRate?: SurfaceTreatmentDbRate | null;

  processIdentityByMachineClass?: Record<
    string,
    { processGroup: string; processRoute: string; operation: string }
  >;
}

const ASSUMED_PARTS_PER_SHEET = 4;

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}
function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
function rTime(n: number): number {
  return r3(n);
}

export function computeSustainability(
  materialGrade: string | null,
  materialCostPerKg: number,
  netWeightKg: number,
  grossWeightKg: number,
  batchSize: number,
  processLines: ProcessLineCost[],
): SustainabilitySummaryDto {
  const grade = (materialGrade ?? '__default__').toUpperCase();

  const scrapKg = r3(grossWeightKg - netWeightKg);
  const wasteCostInr = r2(scrapKg * materialCostPerKg);
  const materialUtilizationPct = r2(
    grossWeightKg > 0 ? (netWeightKg / grossWeightKg) * 100 : 0,
  );

  const embodiedCo2PerKg =
    MATERIAL_CO2_KG_PER_KG[grade] ?? MATERIAL_CO2_KG_PER_KG['__default__']!;
  const materialCo2Kg = r3(grossWeightKg * embodiedCo2PerKg);
  const materialCo2PerKg = r3(embodiedCo2PerKg);
  const materialCo2Source: 'lookup' | 'default' =
    MATERIAL_CO2_KG_PER_KG[grade] != null ? 'lookup' : 'default';

  const processCo2Breakdown: ProcessCO2[] = processLines.map((l) => {
    const looked = ENERGY_KWH_PER_HR[l.machineClass];
    const kwhPerHr = looked ?? DEFAULT_ENERGY_KWH_PER_HR;
    const energyKwh = r3((l.cycleTimeMin / 60) * kwhPerHr);
    const co2Kg = r3(energyKwh * GRID_CO2_KG_PER_KWH);
    const energySource: 'lookup' | 'default' = looked != null ? 'lookup' : 'default';
    return {
      process: l.process,
      machineClass: l.machineClass,
      energyKwh,
      co2Kg,
      energySource,
    };
  });

  const totalProcessEnergyKwh = r3(
    processCo2Breakdown.reduce((s, p) => s + p.energyKwh, 0),
  );
  const totalProcessCo2Kg = r3(processCo2Breakdown.reduce((s, p) => s + p.co2Kg, 0));
  const totalCo2Kg = r3(materialCo2Kg + totalProcessCo2Kg);
  const co2PerKgPart = r3(netWeightKg > 0 ? totalCo2Kg / netWeightKg : 0);
  const recyclabilityPct =
    MATERIAL_RECYCLABILITY_PCT[grade] ?? MATERIAL_RECYCLABILITY_PCT['__default__']!;

  const allContributors = [
    { label: 'Material Production', co2Kg: materialCo2Kg },
    ...processCo2Breakdown.map((p) => ({ label: p.process, co2Kg: p.co2Kg })),
  ];
  const co2Contributors = allContributors
    .sort((a, b) => b.co2Kg - a.co2Kg)
    .map((c) => ({
      label: c.label,
      co2Kg: r3(c.co2Kg),
      pct: r2(totalCo2Kg > 0 ? (c.co2Kg / totalCo2Kg) * 100 : 0),
    }));

  const matScore = (materialUtilizationPct / 100) * 30;
  const co2Score = Math.max(0, 30 - co2PerKgPart * 3);
  const recyclScore = (recyclabilityPct / 100) * 20;
  const energyScore = Math.max(0, 20 - totalProcessEnergyKwh * 4);
  const sustainabilityScore = Math.round(
    Math.min(100, matScore + co2Score + recyclScore + energyScore),
  );
  const scoreBreakdown = {
    materialEfficiency: Math.round(matScore * 10) / 10,
    carbonIntensity: Math.round(co2Score * 10) / 10,
    recyclability: Math.round(recyclScore * 10) / 10,
    processEnergy: Math.round(energyScore * 10) / 10,
  };

  const opportunities: string[] = [];
  if (materialUtilizationPct < 90) {
    opportunities.push(
      `Improve nesting layout — ${(100 - materialUtilizationPct).toFixed(0)}% scrap overhead currently`,
    );
  }
  if (totalCo2Kg > 0 && materialCo2Kg / totalCo2Kg > 0.6) {
    opportunities.push(
      `Material production is ${Math.round((materialCo2Kg / totalCo2Kg) * 100)}% of total CO₂ — consider recycled-content steel`,
    );
  }
  if (totalProcessEnergyKwh > 2.0) {
    opportunities.push(
      `High process energy (${totalProcessEnergyKwh.toFixed(2)} kWh) — review process sequence for consolidation`,
    );
  }
  if (batchSize < 10) {
    opportunities.push(
      `Small batch (${batchSize} pcs) spreads setup energy across fewer parts — increase batch size`,
    );
  }
  if (!opportunities.length) {
    opportunities.push(
      'No significant improvement opportunities identified at current parameters',
    );
  }

  return {
    netWeightKg: r3(netWeightKg),
    scrapKg,
    wasteCostInr,
    materialUtilizationPct,
    materialCo2Kg,
    materialCo2PerKg,
    materialCo2Source,
    processCo2Breakdown,
    totalProcessEnergyKwh,
    totalProcessCo2Kg,
    totalCo2Kg,
    co2PerKgPart,
    co2Contributors,
    recyclabilityPct,
    sustainabilityScore,
    scoreBreakdown,
    opportunities,
    factorsSource: SUSTAINABILITY_FACTORS_LABEL,
  };
}

export function computeCostSummary(input: CostEngineInput): CostSummaryDto {
  const {
    sheetThicknessMm,
    cutLengthMm,
    pierceCount,
    bendCount,
    flatPatternAreaMm2,
    materialGrade,
    materialCostPerKg,
    materialDensityKgM3,
    materialSource,
    threads,
    batchSize,
    family,
    nestingResult,
    handlingTimeMin = 0.25,
    toolSetupBrakeMin,
    samplingRate = 0,
    inspectionTimeMin = 0.5,
    opSetupMinByOp,
    directLaborRatePerHr,
    qaInspectorRatePerHr,
    machineOperators = 1,
    scrapPricePerKg = 0,
  } = input;

  const warnings: string[] = [];
  const processLines: ProcessLineCost[] = [];
  const yieldPct = resolveYieldPct(input.yieldPct, 'Yield', warnings);

  const location = input.location;
  if (!location) {
    warnings.push(
      'No factory location set — rates cannot be location-adjusted; configure your digital factory location in Settings',
    );
  }

  const dlrPerHr = directLaborRatePerHr ?? 0;
  const qairPerHr = qaInspectorRatePerHr ?? 0;

  if (qaInspectorRatePerHr == null) {
    warnings.push(
      `No QA inspector rate in DB for ${location ?? 'this location'} — inspection labor excluded from quote; add rows to lhr_records`,
    );
  }

  const laserRate = input.mhrRates?.laser ?? {
    rate: 0,
    source: 'no_db_rate' as const,
    machineClass: 'fiber_laser',
    machineName: null,
    commodityCode: null,
  };
  const pbRate = input.mhrRates?.pressBrake ?? {
    rate: 0,
    source: 'no_db_rate' as const,
    machineClass: 'press_brake',
    machineName: null,
    commodityCode: null,
  };
  const deburrRate = input.mhrRates?.deburring ?? {
    rate: 0,
    source: 'no_db_rate' as const,
    machineClass: 'deburring',
    machineName: null,
    commodityCode: null,
  };
  const tappingRate = input.mhrRates?.tapping ?? {
    rate: 0,
    source: 'no_db_rate' as const,
    machineClass: 'tapping',
    machineName: null,
    commodityCode: null,
  };

  if (!materialGrade)
    warnings.push('Material grade not set — default mild steel rates applied');
  if (flatPatternAreaMm2 === 0)
    warnings.push('Flat pattern area is 0 — material cost may be inaccurate');
  if (sheetThicknessMm === 0)
    warnings.push('Sheet thickness is 0 — cycle time lookups may be inaccurate');

  const volumeMm3 = flatPatternAreaMm2 * sheetThicknessMm;
  const netWeightKg = (volumeMm3 / 1e9) * materialDensityKgM3;

  let materialCost: number;
  let grossWeightKg: number;

  if (nestingResult) {
    materialCost = nestingResult.netMaterialCost;
    grossWeightKg = nestingResult.grossWeightPerPartKg;
    if (nestingResult.utilisationPct < UTILIZATION_ADVISORY_THRESHOLD_PCT) {
      warnings.push(
        `Material utilisation ${nestingResult.utilisationPct}% (${nestingResult.partsPerSheet} parts/sheet on ` +
          `${nestingResult.sheetWidthMm}×${nestingResult.sheetLengthMm}mm, true-shape nest) -- below the ` +
          `${UTILIZATION_ADVISORY_THRESHOLD_PCT}% guideline. This can be normal for an irregular flat pattern ` +
          `and is already reflected in the material cost; panel nesting may improve yield if the geometry allows it.`,
      );
    }
  } else {
    grossWeightKg = netWeightKg * (1 + MATERIAL_OVERHEAD_PCT / 100);
    materialCost = grossWeightKg * materialCostPerKg;
  }

  const netMatCost = materialCost;

  const nestedPartsPerSheet = nestingResult?.partsPerSheet;
  const partsPerSheet = nestedPartsPerSheet ?? ASSUMED_PARTS_PER_SHEET;
  if (nestedPartsPerSheet == null) {
    warnings.push(
      `Laser setup: nesting has not run — ${ASSUMED_PARTS_PER_SHEET} parts per sheet ASSUMED for sheet-handling setup time; run nesting for the real count`,
    );
  }
  const sheetsPerLot = Math.ceil(batchSize / partsPerSheet);
  const laserSetupMin = handlingTimeMin * sheetsPerLot;

  const laserResult = computeLaserCuttingCost({
    cutLengthMm,
    pierceCount,
    batchSize,
    grade: materialGrade,
    laserRate,
    sheetThicknessMm,
    cuttingSecFromCalculator: input.laserCycleTimeSecFromCalculator,
    calculatorId: input.laserCalculatorId,
    calculatorVersion: input.laserCalculatorVersion,
    physicsGap: input.laserPhysicsGap,
    confidence: input.laserConfidence,
    processIdentity: input.processIdentityByMachineClass?.[laserRate.machineClass],
    setupMin: laserSetupMin,
    dlrPerHr,
    qairPerHr,
    inspTimeMin: inspectionTimeMin,
    samplingRate,
    yieldPct,
    netMatCost,
    netWeightKg,
    scrapPricePerKg,
  });
  warnings.push(...laserResult.warnings);
  processLines.push(...laserResult.processLines);
  const laserMin = laserResult.cuttingMin;

  const featureDriven = composeFeatureDrivenOperations(input, {
    dlrPerHr,
    qairPerHr,
    inspTimeMin: inspectionTimeMin,
    samplingRate,
    yieldPct,
    netMatCost,
    netWeightKg,
    scrapPricePerKg,
  });
  warnings.push(...featureDriven.warnings);
  const tappingMin = featureDriven.cycleMinutes.tappingMin;
  const deburrMin = featureDriven.cycleMinutes.deburrMin;

  const pressBrakeResult = computePressBrakeCost({
    bendCount,
    batchSize,
    rate: pbRate,
    processIdentity: input.processIdentityByMachineClass?.[pbRate.machineClass],
    cycleTimeSecFromCalculator: input.pressBrakeCycleTimeSecFromCalculator,
    setupTimeMinFromCalculator: input.pressBrakeSetupTimeMinFromCalculator,
    operationSetupMin: toolSetupBrakeMin ?? null,
    calculatorId: input.pressBrakeCalculatorId,
    calculatorVersion: input.pressBrakeCalculatorVersion,
    physicsGap: input.pressBrakePhysicsGap,
    confidence: input.pressBrakeConfidence,
    dlrPerHr,
    qairPerHr,
    inspTimeMin: inspectionTimeMin,
    samplingRate,
    yieldPct,
    netMatCost,
    netWeightKg,
    scrapPricePerKg,
  });
  warnings.push(...pressBrakeResult.warnings);
  const pressBrakeMin = pressBrakeResult.cycleTimeMin;

  processLines.push(
    ...composeOperationSequence({
      coreCutting: [],
      coreForming: pressBrakeResult.processLines,
      featureDriven,
    }),
  );

  if (directLaborRatePerHr == null) {
    const unpaid = processLines.filter(
      (l) => l.process !== NO_COST_FEATURE && l.labourRate == null,
    );
    if (unpaid.length > 0)
      warnings.push(
        `No labour rate for ${unpaid.map((l) => l.process).join(', ')} in ${location ?? 'this location'}: the machine's record has none, so that labour is not costed; set the machine's labour rate (LHR) on the HR Rates page`,
      );
  }

  const totalProcessCost = processLines.reduce((s, l) => s + l.totalCost, 0);
  const totalCost = materialCost + totalProcessCost;

  const roundedLines = processLines.map((l) => ({
    ...l,
    setupCost: r2(l.setupCost),
    runCost: r2(l.runCost),
    totalCost: r2(l.totalCost),
    hourlyRate: r2(l.hourlyRate),
    rateSource: l.rateSource,
  }));

  const sustainability = computeSustainability(
    materialGrade,
    materialCostPerKg,
    netWeightKg,
    grossWeightKg,
    batchSize,
    roundedLines,
  );

  return {
    materialCost: r2(materialCost),
    materialGrade: materialGrade ?? 'Unknown',
    grossWeightKg: r3(grossWeightKg),
    materialCostPerKg,
    materialSource,
    processLines: roundedLines,
    totalProcessCost: r2(totalProcessCost),
    totalCost: r2(totalCost),
    cycleTimes: {
      laserMin: rTime(laserMin),
      pressBrakeMin: rTime(pressBrakeMin),
      tappingMin: rTime(tappingMin),
      deburrMin: rTime(deburrMin),
      totalMin: rTime(laserMin + pressBrakeMin + tappingMin + deburrMin),
    },
    batchSize,
    family,
    warnings,
    ratesSource: RATES_SOURCE_LABEL,
    sustainability,
  };
}

export interface AppliedProcessCostRecord {
  machine_class: string;
  machine_name: string | null;
  mhr_id: string | null;
  operation: string | null;
  process_group: string | null;
  process_route: string | null;
  cycle_time: number;
  setup_time: number;
  direct_rate: number;
  setup_cost_per_part: number;
  total_cycle_cost_per_part: number;
  total_cost_per_part: number;
  op_nbr?: number | null;
  currency?: string | null;
  cost_currency_basis?: PersistedCostCurrencyBasis | null;
  batch_size?: number | string | null;
  location?: string | null;
  notes?: string | null;
  line_hourly_rate?: number | string | null;
  line_labour_rate?: number | string | null;
  engine_version?: string | null;
  setup_time_source?: ProcessLineCost['setupTimeSource'] | null;
  charge_basis?: string | null;
  calculator_id?: string | null;
  calculator_version?: number | null;
  calculator_run?: unknown;
}

interface AppliedGenerationContext {
  summaryCurrency: string;
  resolvedBatchSize: number;
  resolvedLocation: string;
}

type AppliedGenerationVerdict =
  | { usable: true; rows: AppliedProcessCostRecord[]; tag: string }
  | { usable: false; reason: string };

const appliedRouteTag = (notes: string | null | undefined): string | null =>
  typeof notes === 'string' && /^auto_fill_from_(custom_)?route:/.test(notes)
    ? notes
    : null;

const numOrNull = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
};

export function selectAppliedGeneration(
  rows: readonly AppliedProcessCostRecord[],
  ctx: AppliedGenerationContext,
): AppliedGenerationVerdict {
  if (rows.length === 0)
    return { usable: false, reason: 'no active process cost records' };

  const tags = rows.map((r) => appliedRouteTag(r.notes));
  const manual = tags.filter((t) => t === null).length;
  if (manual > 0) {
    return {
      usable: false,
      reason:
        `${manual} of ${rows.length} active operations were not written by applying a route ` +
        `(no auto_fill_from_route tag) -- not a route snapshot`,
    };
  }
  const distinctTags = [...new Set(tags as string[])];
  if (distinctTags.length > 1) {
    return {
      usable: false,
      reason: `active rows span ${distinctTags.length} generations: ${distinctTags.join(', ')}`,
    };
  }

  const uncosted = rows.filter((r) => numOrNull(r.total_cost_per_part) === null);
  if (uncosted.length > 0) {
    return {
      usable: false,
      reason:
        `${uncosted.length} of ${rows.length} operations have no persisted cost ` +
        `(${uncosted.map((r) => r.machine_class).join(', ')})`,
    };
  }

  const batches = [...new Set(rows.map((r) => numOrNull(r.batch_size)))];
  if (batches.length > 1) {
    return {
      usable: false,
      reason: `rows disagree on batch size (${batches.join(', ')})`,
    };
  }
  if (batches[0] === null) {
    return { usable: false, reason: 'snapshot records no batch size' };
  }
  if (batches[0] !== ctx.resolvedBatchSize) {
    return {
      usable: false,
      reason: `snapshot was costed at batch ${batches[0]}, this request resolves batch ${ctx.resolvedBatchSize}`,
    };
  }

  const locations = [...new Set(rows.map((r) => r.location ?? null))];
  if (locations.length > 1) {
    return {
      usable: false,
      reason: `rows disagree on location (${locations.join(', ')})`,
    };
  }
  if (locations[0] !== ctx.resolvedLocation) {
    return {
      usable: false,
      reason: `snapshot location ${locations[0] ?? 'null'} differs from the requested ${ctx.resolvedLocation}`,
    };
  }

  for (const r of rows) {
    const rejection = overlayRejectionReason(
      {
        currency: r.currency ?? null,
        cost_currency_basis: r.cost_currency_basis ?? null,
      },
      ctx.summaryCurrency,
    );
    if (rejection) {
      return {
        usable: false,
        reason: `op${r.op_nbr ?? '?'} (${r.machine_class}): ${rejection}`,
      };
    }
  }

  const ordered = [...rows].sort(
    (a, b) => (numOrNull(a.op_nbr) ?? 0) - (numOrNull(b.op_nbr) ?? 0),
  );
  return { usable: true, rows: ordered, tag: distinctTags[0] };
}

const isPerPartRow = (row: AppliedProcessCostRecord): boolean =>
  row.charge_basis === 'per_part';

function buildLineFromAppliedRecord(
  row: AppliedProcessCostRecord,
  processLabelForClass: Readonly<Record<string, string>>,
): ProcessLineCost {
  return {
    process:
      row.process_route === NO_COST_FEATURE
        ? NO_COST_FEATURE
        : isPerPartRow(row) && row.operation
          ? row.operation
          : (processLabelForClass[row.machine_class] ??
            row.process_route ??
            row.operation ??
            row.machine_class),
    processGroup: row.process_group ?? undefined,
    processRoute: row.process_route ?? undefined,
    operation: row.operation ?? undefined,
    setupCost: Number(row.setup_cost_per_part ?? 0),
    runCost: Number(row.total_cycle_cost_per_part ?? 0),
    totalCost: Number(row.total_cost_per_part ?? 0),
    cycleTimeMin: Number(row.cycle_time ?? 0) / 60,
    setupTimeMin: Number(row.setup_time ?? 0),
    hourlyRate:
      row.line_hourly_rate != null
        ? Number(row.line_hourly_rate)
        : r2(Number(row.direct_rate ?? 0)),
    labourRate: row.line_labour_rate != null ? Number(row.line_labour_rate) : undefined,
    setupTimeSource: row.setup_time_source ?? undefined,
    rateSource: isPerPartRow(row)
      ? 'consumable_allowance'
      : row.mhr_id
        ? 'mhr_database'
        : 'no_db_rate',
    machineClass: row.machine_class,
    machineName: row.machine_name ?? null,
    commodityCode: null,
    ...calculationOfRow(row),
  };
}

interface AppliedGenerationDrift {
  machineClass: string;
  process: string;
  persistedTotalCost: number;
  liveTotalCost: number;
}

export function detectAppliedGenerationDrift(
  appliedRows: readonly AppliedProcessCostRecord[],
  liveLines: readonly ProcessLineCost[],
  processLabelForClass: Readonly<Record<string, string>>,
): AppliedGenerationDrift[] {
  const drift: AppliedGenerationDrift[] = [];
  for (const row of appliedRows) {
    const perPart = isPerPartRow(row);
    const live = liveLines.find(
      (l) =>
        l.machineClass === row.machine_class &&
        isPerPartCharge(l) === perPart &&
        (!perPart || l.process === row.operation),
    );
    if (!live) continue;
    const persisted = Number(row.total_cost_per_part ?? 0);
    const current = Number(live.totalCost ?? 0);
    const tolerance = Math.max(1e-9, Math.abs(persisted) * 0.01);
    if (Math.abs(current - persisted) > tolerance) {
      drift.push({
        machineClass: row.machine_class,
        process:
          perPart && row.operation
            ? row.operation
            : (processLabelForClass[row.machine_class] ??
              row.operation ??
              row.machine_class),
        persistedTotalCost: persisted,
        liveTotalCost: current,
      });
    }
  }
  return drift;
}

export function applyPersistedRouteToSummary(
  summary: CostSummaryDto,
  appliedRows: AppliedProcessCostRecord[],
  processLabelForClass: Readonly<Record<string, string>>,
): CostSummaryDto {
  if (appliedRows.length === 0) return summary;

  const processLines = appliedRows.map((r) =>
    buildLineFromAppliedRecord(r, processLabelForClass),
  );

  const minutesFor = (pred: (cls: string) => boolean): number =>
    processLines
      .filter((l) => pred(l.machineClass))
      .reduce((s, l) => s + l.cycleTimeMin, 0);

  const totalProcessCost = processLines.reduce((s, l) => s + l.totalCost, 0);
  return {
    ...summary,
    processLines,
    totalProcessCost,
    totalCost: summary.materialCost + totalProcessCost,
    cycleTimes: {
      ...summary.cycleTimes,
      laserMin: minutesFor((c) => c === 'fiber_laser' || c === 'co2_laser'),
      pressBrakeMin: minutesFor((c) => c === 'press_brake'),
      tappingMin: minutesFor((c) => c === 'tapping'),
      deburrMin: minutesFor((c) => c === 'deburring'),
      totalMin: r2(processLines.reduce((s, l) => s + l.cycleTimeMin, 0)),
    },
  };
}
