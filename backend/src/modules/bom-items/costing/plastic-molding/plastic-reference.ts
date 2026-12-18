import type { RibInsertReference } from './process/rib-inserts';
import MANIFEST from '../../../processes/memory-reference-domains.json';
import { fingerprintRows } from './reference-fingerprint';
import { REFERENCE_TOOL_SHOP_LOCATION, toolShopLocationSlug } from '../casting/tool-shop';

export const PLASTIC_REFERENCE_DOMAIN = 'injection_molding';
export const PLASTIC_REFERENCE_SOURCE_VERSION: string = MANIFEST.domains.find(
  (d) => d.key === PLASTIC_REFERENCE_DOMAIN,
)!.sourceVersion;

export const PLASTIC_VARIABLE_KEYS = [
  'clampForceSafetyFactor',
  'shotSizeSafetyFactor',
  'defaultToolLife',
  'cycleTimeAdjustmentFactor',
  'defaultMoldTemperatureIncrease',
  'defaultRunnerSystem',
  'GPPSMeltTemperature',
  'defaultNumCavities',
  'defaultNumberOfGatesPerCavity',
  'flowRatioThresholdEasyFlow',
  'flowRatioThresholdMediumFlow',
  'minimumPercentClampForceEasyFlow',
  'minimumPercentClampForceMediumFlow',
  'minimumPercentClampForceHardFlow',
  'conventionalRunnerMaxPressureReductionFactor',
  'hotRunnerMaxPressureReductionFactor',
  'minInjectionPressure',
  'maxNoCoreInsertDiameter',
  'drawDirectionOrthogonalEpsilonForSlides',
  'drawDirectionOrthogonalEpsilonForLifters',
  'cmAutoIncludeManualFlashTrimming',
  'cmManualFlashTrimmingRate',
  'slideCycleRate',
  'manualTrimRate',
  'aPlateFlatCavityRatio',
  'aPlateMinThickness',
  'bPlateMinThickness',
  'betweenPartsMoldBorder',
  'topClampPlateThickness',
  'bottomClampPlateThickness',
  'supportPlateThickness',
  'useMetricOrImperialValues',
  'defaultCavityFinishIM',
  'cmMoldSurfaceCountThresholdSimple',
  'cmMoldSurfaceCountThresholdAverage',
  'areaCoveredPerEjectorPin',
  'sprueBushingCost',
  'locatingRingsCost',
  'timePerTryoutBase',
  'defaultNumTryOuts',
  'cavityTexture_IM',
  'smallSlideVolume',
  'mediumSlideVolume',
  'largeSlideVolume',
  'smallLifterVolume',
  'mediumLifterVolume',
  'largeLifterVolume',
  'cmmInspectionMultiplier',
  'cmmInspectionAdder',
  'defaultWaterLineDiameter',
  'waterHosesCost',
  'waterManifoldFittingsCost',
  'waterManifoldsCost',
  'machinedRibThreshold',
  'smallInsertArea',
  'mediumInsertArea',
  'largeInsertArea',
  'smallCalcRibInsertElectrodeSize',
  'mediumCalcRibInsertElectrodeSize',
  'largeCalcRibInsertElectrodeSize',
  'numSmallInsertsBurns',
  'numMediumInsertsBurns',
  'numLargeInsertsBurns',
  'cmDesignHrsRibInsertSmall',
  'cmDesignHrsRibInsertMedium',
  'cmDesignHrsRibInsertLarge',
  'cutterPathHrsPerInsert',
  'spottingHrsPerInsert',
  'edmElectrodeVolumeBurn',
  'costPerStandardHotDrop',
  'costPerSVGHotDrop',
  'defaultHotDropType',
] as const;
export const SECONDARY_PROCESS_DOMAIN = 'secondary_process';
export const SECONDARY_PROCESS_SOURCE_VERSION: string = MANIFEST.domains.find(
  (d) => d.key === SECONDARY_PROCESS_DOMAIN,
)!.sourceVersion;
export const SECONDARY_VARIABLE_KEYS = [
  'visualInspectTimeStandard',
  'defaultPercentToBeTested',
  'defaultCMMInspection',
] as const;
export const SECONDARY_LOOKUP_KEYS = ['CMMInspection'] as const;

export const MOLD_COMPONENT_DOMAIN = 'assembly_plastic_molding';
export const MOLD_COMPONENT_SOURCE_VERSION: string = MANIFEST.domains.find(
  (d) => d.key === MOLD_COMPONENT_DOMAIN,
)!.sourceVersion;
export const INJECTION_MOLD_COMPONENTS = [
  {
    name: 'Leader Pins And Shoulder Bushings',
    cost: 'leaderPinsShoulderBushingsCost',
    quantity: 'leaderPinsAndShoulderBushings',
    hours: 'assemblyTimeHrsLeaderPinsAndShoulderBushings',
    replaces: ['Guide Pin', 'Guide Bush', 'Leader Pins And Shoulder Bushings'],
  },
  {
    name: 'Return Pins And Shoulder Bushings',
    cost: 'returnPinsShoulderBushingsCost',
    quantity: 'returnPinsAndShoulderBushings',
    hours: 'assemblyTimeHrsReturnPinsAndShoulderBushings',
    replaces: ['Return Pin And Shoulder Bushing'],
  },
  {
    name: 'Ejector Guide Pins And Bushings',
    cost: 'ejectorGuidePinsBushingsCost',
    quantity: 'ejectorGuidePinsAndBushings',
    hours: 'assemblyTimeHrsEjectorGuidePinsAndBushings',
    replaces: ['Ejector Guide Pin Bushing'],
  },
  {
    name: 'Side Locks',
    cost: 'sideLocksCost',
    quantity: 'sideLocksTotal',
    hours: 'assemblyTimeHrsSideLocks',
    replaces: ['Side Lock'],
  },
] as const;
export const INJECTION_ASSEMBLY_HOURS = [
  { name: 'Hydraulic Cylinder', hours: 'assemblyTimeHrsHydraulicCylinder' },
] as const;
export const WATER_BAFFLE_VARIABLE_KEYS = [
  'waterBafflesCost',
  'baffleSpacing',
  'assemblyTimeHrsWaterBaffles',
  'baffleTappingTimeHrs',
  'baffleTapSetup',
] as const;
export const MOLD_COMPONENT_VARIABLE_KEYS = [
  ...INJECTION_MOLD_COMPONENTS.flatMap((c) => [c.cost, c.quantity, c.hours]),
  ...INJECTION_ASSEMBLY_HOURS.map((a) => a.hours),
  ...WATER_BAFFLE_VARIABLE_KEYS,
];

export const PLASTIC_LOOKUP_KEYS = [
  'tblSpiType',
  'cmStandardToolingComponents',
  'cmToolAssemblyTimes',
  'cmToolAssemblyNumOperators',
  'cmMoldBaseDesignHours',
  'cmToolMachiningRates',
  'cmToolMachiningSetups',
  'tblToolLife',
  'digital_factory_settings_usa',
  'injectionTimeAdjustmentFactors',
  'layoutNumCav',
  'tblStandardMoldBaseSizes',
  'tblEdgeMoldBorderX',
  'tblEdgeMoldBorderY',
  'tblCavityPlateDepthBorder',
  'tblCorePlateDepthBorder',
  'digital_factory_tool_materials_usa',
  'tblHrsPerSqInchSimple',
  'tblHrsPerSqInchAverage',
  'tblHrsPerSqInchComplex',
  'SPIFinishes',
] as const;

export const GPPS_REFERENCE_MATERIAL = 'Polystyrene';

export type MoldClass = 'Class101' | 'Class102' | 'Class103' | 'Class104' | 'Class105';

export interface MoldToolingTables {
  components: Array<{
    name: string;
    unitCostUsd: number | null;
    quantity: number | null;
    source?: 'injection' | 'compression';
  }>;
  assemblyTimes: Array<{ name: string; hours: number }>;
  operatorsByArea: Array<{ areaM2: number; operators: number }>;
  designHoursByArea: Array<{ areaMm2: number; hours: number }>;
  plateMachiningRateM2PerHr: number;
  cavityPlateSetupHr: number;
  corePlateSetupHr: number;
}

export interface ClampModel {
  clampForceSafetyFactor: number;
  easyFlowRatio: number;
  mediumFlowRatio: number;
  percentClampForce: { easy: number; medium: number; hard: number };
  runnerPressureReduction: { cold: number; hot: number };
  minInjectionPressureMpa: number;
}

export interface CycleModel {
  cycleTimeAdjustmentFactor: number;
  moldTemperatureIncreaseC: number;
  defaultRunner: 'hot' | 'cold';
  fillFactorByCavities: Array<{ upTo: number; factor: number }>;
  fillFactorByGates: Array<{ upTo: number; factor: number }>;
  gppsMeltDensityKgM3: number;
}

export interface MoldBaseReference {
  bases: Array<{ name: string; widthMm: number; lengthMm: number }>;
  system: 'Metric' | 'Imperial';
  edgeBorderXByKn: Array<{ maxKn: number; mm: number }>;
  edgeBorderYByKn: Array<{ maxKn: number; mm: number }>;
  cavityDepthBorderByKn: Array<{ maxKn: number; mm: number }>;
  coreDepthBorderByKn: Array<{ maxKn: number; mm: number }>;
  layouts: Array<{
    cavities: number;
    widthWise: number;
    lengthWise: number;
    runnerCoefficient: number;
  }>;
  betweenPartsMm: number;
  aPlateCavityRatio: number;
  aPlateMinMm: number;
  bPlateMinMm: number;
  topClampMm: number;
  bottomClampMm: number;
  supportPlateMm: number;
  steel: {
    name: string;
    densityKgM3: number;
    priceUsdPerKg: number;
    moldBaseCostFactor: number;
  };
  cavityHoursPerSqInByComplexity: Record<
    MoldComplexity,
    Array<{ upToSqIn: number; hoursPerSqIn: number }>
  >;
  complexityFaceThresholds: { simple: number; average: number };
  finish: { name: string; hoursPerSqM: number };
}

export type MoldComplexity = 'Simple' | 'Average' | 'Complex';

export interface PlasticReference {
  sourceVersion: string;
  datasetFingerprint: string;
  clampForceSafetyFactor: number;
  clampModel: ClampModel;
  cycleModel: CycleModel;
  defaultNumCavities: number;
  cavityLayouts: number[];
  defaultGatesPerCavity: number;
  aqlSamples: {
    inspectionType: string;
    rows: Array<{ batch: number; sample: number }>;
  } | null;
  shotSizeSafetyFactor: number;
  spiClasses: Array<{
    moldClass: MoldClass;
    cycleRating: number;
    useInsert: boolean | null;
  }>;
  tooling: MoldToolingTables;
  toolLifeShotsByType: Array<{ materialType: string; shots: number }>;
  defaultToolLifeShots: number;
  toolroomRatesUsa: ToolroomRates;
  toolroomRatesByLocation: Readonly<Record<string, ToolroomRates>>;
  moldExtras: MoldExtrasReference;
  moldBase: MoldBaseReference;
  featureRules: FeatureRules;
}

export function toolroomRatesFor(
  reference: Pick<PlasticReference, 'toolroomRatesByLocation'>,
  location: string | null | undefined,
): ToolroomRates | null {
  return location
    ? (reference.toolroomRatesByLocation[toolShopLocationSlug(location)] ?? null)
    : null;
}

export interface ToolroomRates {
  designUsdPerHr: number;
  machiningUsdPerHr: number;
  assemblyUsdPerHr: number;
  tryoutUsdPerHr: number;
  edmUsdPerHr: number;
  heatTreatUsdPerKg: number;
  stressReliefUsdPerKg: number;
}

export interface MoldExtrasReference {
  areaPerEjectorPinMm2: number;
  ejectorPinUsd: number;
  ejectorPinAssemblyHours: number;
  sprueBushingUsd: number;
  locatingRingUsd: number;
  tryoutBaseHours: number;
  tryouts: number;
  cavityTexture: string;
  slideVolumeIn3: { small: number; medium: number; large: number };
  lifterVolumeIn3: { small: number; medium: number; large: number };
  cmmHoursPerSideAction: number;
  cmmBaseHours: number;
  waterLineDiameterMm: number;
  waterHoseUsd: number;
  waterFittingUsd: number;
  waterManifoldUsd: number;
  lineDrillingMmPerMin: number;
  baffle: {
    usd: number;
    spacingMm: number;
    assemblyHours: number;
    tappingHours: number;
    tapSetupHours: number;
  };
  ribInsert: RibInsertReference;
  hotDrop: { type: string; usd: number };
}

export interface FeatureRules {
  maxNoCoreInsertDiameterMm: number | null;
  slideEpsilonDeg: number | null;
  lifterEpsilonDeg: number | null;
  autoManualFlashTrimming: boolean | null;
  manualFlashTrimmingRateMmPerS?: number | null;
  manualTrimRateMmPerS?: number | null;
  slideCycleRateMmPerS?: number | null;
  visualInspectMinPerM2?: number | null;
  inspectedPercent?: number | null;
}

export interface PlasticReferenceRows {
  variables: ReadonlyArray<{ key: string; value: string | number | null }>;
  gppsMaterial?: Record<string, unknown>;
  lookups: Readonly<Record<string, ReadonlyArray<Record<string, unknown>> | undefined>>;
}

export interface CanonicalReferenceRows {
  variables: Array<{ key: string; value: string | number | null }>;
  lookups: Record<string, ReadonlyArray<Record<string, unknown>> | undefined>;
  gppsMaterial: Record<string, unknown> | null;
}
export function canonicalReferenceRows(
  rows: PlasticReferenceRows,
): CanonicalReferenceRows {
  return {
    variables: [...rows.variables].sort((a, b) =>
      a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
    ),
    lookups: { ...rows.lookups },
    gppsMaterial: rows.gppsMaterial ?? null,
  };
}
export function restoreReferenceRows(c: CanonicalReferenceRows): PlasticReferenceRows {
  return {
    variables: c.variables,
    lookups: c.lookups,
    ...(c.gppsMaterial ? { gppsMaterial: c.gppsMaterial } : {}),
  };
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function componentNameKey(name: string): string {
  return name
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && w !== 'and')
    .map((w) =>
      /(ch|sh|x|ss)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w,
    )
    .join(' ');
}

export function resolvePlasticReference(rows: PlasticReferenceRows): {
  reference: PlasticReference | null;
  missing: string[];
} {
  const missing: string[] = [];
  const vars = new Map(rows.variables.map((v) => [v.key, num(v.value)]));
  const text = new Map(
    rows.variables.map((v) => [v.key, v.value == null ? null : String(v.value)]),
  );
  const variable = (k: string) => {
    const v = vars.get(k);
    if (v == null || v <= 0) {
      missing.push(`variables: ${k}`);
      return NaN;
    }
    return v;
  };
  const optionalPositive = (k: string): number | null => {
    const v = vars.get(k);
    return v != null && v > 0 ? v : null;
  };
  const table = (k: string) => {
    const t = rows.lookups[k];
    if (!t || t.length === 0) missing.push(`${k} (not staged)`);
    return t ?? [];
  };
  const named = (
    t: ReadonlyArray<Record<string, unknown>>,
    tableKey: string,
    rowName: string,
    field: string,
  ) => {
    const v = num(t.find((r) => r['name'] === rowName)?.[field]);
    if (v == null) missing.push(`${tableKey}: ${rowName} ${field}`);
    return v ?? NaN;
  };

  const clampForceSafetyFactor = variable('clampForceSafetyFactor');
  const clampModel: ClampModel = {
    clampForceSafetyFactor,
    easyFlowRatio: variable('flowRatioThresholdEasyFlow'),
    mediumFlowRatio: variable('flowRatioThresholdMediumFlow'),
    percentClampForce: {
      easy: variable('minimumPercentClampForceEasyFlow'),
      medium: variable('minimumPercentClampForceMediumFlow'),
      hard: variable('minimumPercentClampForceHardFlow'),
    },
    runnerPressureReduction: {
      cold: variable('conventionalRunnerMaxPressureReductionFactor'),
      hot: variable('hotRunnerMaxPressureReductionFactor'),
    },
    minInjectionPressureMpa: variable('minInjectionPressure'),
  };
  const shotSizeSafetyFactor = variable('shotSizeSafetyFactor');

  const spiClasses = table('tblSpiType').map((r) => ({
    moldClass: `Class${num(r['Spi Type'])}` as MoldClass,
    cycleRating: num(r['Num Annual Mold Cycles']),
    useInsert: ((v) => (v === 'true' ? true : v === 'false' ? false : null))(
      String(r['Use Insert'] ?? '')
        .trim()
        .toLowerCase(),
    ),
  }));
  if (spiClasses.some((c) => c.cycleRating == null))
    missing.push('tblSpiType: Num Annual Mold Cycles');

  const injection = INJECTION_MOLD_COMPONENTS.map((c) => ({
    name: c.name,
    unitCostUsd: variable(c.cost),
    quantity: variable(c.quantity),
    hours: variable(c.hours),
  }));
  const replaced = new Set(
    INJECTION_MOLD_COMPONENTS.flatMap((c) => c.replaces.map(componentNameKey)),
  );
  const notReplaced = (r: Record<string, unknown>) =>
    !replaced.has(componentNameKey(String(r['name'])));
  const components = [
    ...injection.map(({ name, unitCostUsd, quantity }) => ({
      name,
      unitCostUsd,
      quantity,
      source: 'injection' as const,
    })),
    ...table('cmStandardToolingComponents')
      .filter(notReplaced)
      .map((r) => ({
        name: String(r['name']),
        unitCostUsd: num(r['unit_cost_usd']),
        quantity: num(r['quantity']),
        source: 'compression' as const,
      })),
  ];
  const injectionHours = INJECTION_ASSEMBLY_HOURS.map((a) => ({
    name: a.name,
    hours: variable(a.hours),
  }));
  const hoursReplaced = new Set(injectionHours.map((a) => componentNameKey(a.name)));
  const assemblyTimes = [
    ...injection.map(({ name, hours }) => ({ name, hours })),
    ...injectionHours,
    ...table('cmToolAssemblyTimes')
      .filter(
        (r) => notReplaced(r) && !hoursReplaced.has(componentNameKey(String(r['name']))),
      )
      .map((r) => ({
        name: String(r['name']),
        hours: num(r['assembly_time_hr']) ?? NaN,
      })),
  ];
  const operatorsByArea = table('cmToolAssemblyNumOperators')
    .map((r) => ({
      areaM2: num(r['mold_base_area_m2']) ?? NaN,
      operators: num(r['num_operators_required']) ?? NaN,
    }))
    .sort((a, b) => a.areaM2 - b.areaM2);
  const designHoursByArea = table('cmMoldBaseDesignHours')
    .map((r) => ({
      areaMm2: num(r['mold_base_area_mm2']) ?? NaN,
      hours: num(r['base_design_hrs_hr']) ?? NaN,
    }))
    .sort((a, b) => a.areaMm2 - b.areaMm2);
  if (
    [
      ...assemblyTimes.map((a) => a.hours),
      ...operatorsByArea.flatMap((o) => [o.areaM2, o.operators]),
      ...designHoursByArea.flatMap((d) => [d.areaMm2, d.hours]),
    ].some((v) => !Number.isFinite(v))
  ) {
    missing.push(
      'cmToolAssemblyTimes / cmToolAssemblyNumOperators / cmMoldBaseDesignHours: non-numeric cell',
    );
  }

  const rates = table('cmToolMachiningRates');
  const setups = table('cmToolMachiningSetups');
  const plateMachiningRateM2PerHr = named(
    rates,
    'cmToolMachiningRates',
    'Cavity Core Plate General Machining',
    'rate',
  );
  const setupHr = (rowName: string) =>
    named(setups, 'cmToolMachiningSetups', rowName, 'number_of_setups') *
    named(setups, 'cmToolMachiningSetups', rowName, 'setup_time_hr');
  const cavityPlateSetupHr = setupHr('Cavity Plate General Machining');
  const corePlateSetupHr = setupHr('Core Plate General Machining');

  const toolLifeShotsByType = table('tblToolLife').map((r) => ({
    materialType: String(r['Material Type']),
    shots: num(r['Num Shots Per Tool']) ?? NaN,
  }));
  if (toolLifeShotsByType.some((t) => !Number.isFinite(t.shots)))
    missing.push('tblToolLife: Num Shots Per Tool');
  const defaultToolLifeShots = variable('defaultToolLife');
  const settings = table('digital_factory_settings_usa').find(
    (r) => r['name'] === 'Default',
  );
  const rate = (field: string) => {
    const v = num(settings?.[field]);
    if (v == null || v <= 0) {
      missing.push(`digital_factory_settings_usa: Default ${field}`);
      return NaN;
    }
    return v;
  };
  const toolroomRatesUsa = {
    designUsdPerHr: rate('designRateUsdPerHr'),
    machiningUsdPerHr: rate('machiningRateUsdPerHr'),
    assemblyUsdPerHr: rate('assemblyRateUsdPerHr'),
    tryoutUsdPerHr: rate('tryoutRateUsdPerHr'),
    heatTreatUsdPerKg: rate('heatTreatRateUsdPerKg'),
    stressReliefUsdPerKg: rate('stressReliefRateUsdPerKg'),
    edmUsdPerHr: rate('edmRateUsdPerHr'),
  };
  const toolroomRatesByLocation: Record<string, ToolroomRates> = {
    [toolShopLocationSlug(REFERENCE_TOOL_SHOP_LOCATION)]: toolroomRatesUsa,
  };
  for (const [key, staged] of Object.entries(rows.lookups)) {
    const location = /^digital_factory_settings_([a-z0-9_]+)$/.exec(key)?.[1];
    const own = staged?.find((r) => r['name'] === 'Default');
    if (!location || key === 'digital_factory_settings_usa' || !own) continue;
    const figure = (field: string) => num(own[field]) ?? NaN;
    const rates: ToolroomRates = {
      designUsdPerHr: figure('designRateUsdPerHr'),
      machiningUsdPerHr: figure('machiningRateUsdPerHr'),
      assemblyUsdPerHr: figure('assemblyRateUsdPerHr'),
      tryoutUsdPerHr: figure('tryoutRateUsdPerHr'),
      heatTreatUsdPerKg: figure('heatTreatRateUsdPerKg'),
      stressReliefUsdPerKg: figure('stressReliefRateUsdPerKg'),
      edmUsdPerHr: figure('edmRateUsdPerHr'),
    };
    if (Object.values(rates).every((v) => Number.isFinite(v) && v > 0))
      toolroomRatesByLocation[location] = rates;
  }
  const ribInsertAssemblyHours = assemblyTimes.find(
    (a) => componentNameKey(a.name) === componentNameKey('Rib Insert'),
  )?.hours;
  if (!(ribInsertAssemblyHours != null && ribInsertAssemblyHours > 0))
    missing.push('cmToolAssemblyTimes: Rib Insert assembly_time_hr');
  const byClass = (small: string, medium: string, large: string) => ({
    small: variable(small),
    medium: variable(medium),
    large: variable(large),
  });
  const ribInsert: RibInsertReference = {
    thresholdMm: variable('machinedRibThreshold'),
    areaIn2: byClass('smallInsertArea', 'mediumInsertArea', 'largeInsertArea'),
    electrodeIn3: byClass(
      'smallCalcRibInsertElectrodeSize',
      'mediumCalcRibInsertElectrodeSize',
      'largeCalcRibInsertElectrodeSize',
    ),
    burns: byClass(
      'numSmallInsertsBurns',
      'numMediumInsertsBurns',
      'numLargeInsertsBurns',
    ),
    designHours: byClass(
      'cmDesignHrsRibInsertSmall',
      'cmDesignHrsRibInsertMedium',
      'cmDesignHrsRibInsertLarge',
    ),
    cutterPathHours: variable('cutterPathHrsPerInsert'),
    spottingHours: variable('spottingHrsPerInsert'),
    assemblyHours: ribInsertAssemblyHours ?? NaN,
    electrodeBurnFraction: variable('edmElectrodeVolumeBurn'),
    electrodeUsdPerIn3: rate('edmMaterialCostCarbonUsdPerIn3'),
    burnRateMm3PerMin: named(rates, 'cmToolMachiningRates', 'EDM Electrode Burn', 'rate'),
    pocketRateMm3PerMin: named(
      rates,
      'cmToolMachiningRates',
      'Insert Pocket Machining',
      'rate',
    ),
    pocketSetupHours: setupHr('Insert Pocket'),
  };
  const ejectorPin = components.find(
    (c) => componentNameKey(c.name) === componentNameKey('Ejector Pin'),
  );
  const ejectorPinHours = assemblyTimes.find(
    (a) => componentNameKey(a.name) === componentNameKey('Ejector Pin'),
  )?.hours;
  if (!(ejectorPin?.unitCostUsd != null && ejectorPin.unitCostUsd > 0))
    missing.push('cmStandardToolingComponents: Ejector Pin unit_cost_usd');
  if (!(ejectorPinHours != null && ejectorPinHours > 0))
    missing.push('cmToolAssemblyTimes: Ejector Pin assembly_time_hr');
  const texture = text.get('cavityTexture_IM')?.trim() || null;
  if (!texture) missing.push('variables: cavityTexture_IM');
  const moldExtras: MoldExtrasReference = {
    areaPerEjectorPinMm2: variable('areaCoveredPerEjectorPin'),
    ejectorPinUsd: ejectorPin?.unitCostUsd ?? NaN,
    ejectorPinAssemblyHours: ejectorPinHours ?? NaN,
    sprueBushingUsd: variable('sprueBushingCost'),
    locatingRingUsd: variable('locatingRingsCost'),
    tryoutBaseHours: variable('timePerTryoutBase'),
    tryouts: variable('defaultNumTryOuts'),
    cavityTexture: texture ?? '',
    slideVolumeIn3: {
      small: variable('smallSlideVolume'),
      medium: variable('mediumSlideVolume'),
      large: variable('largeSlideVolume'),
    },
    lifterVolumeIn3: {
      small: variable('smallLifterVolume'),
      medium: variable('mediumLifterVolume'),
      large: variable('largeLifterVolume'),
    },
    cmmHoursPerSideAction: variable('cmmInspectionMultiplier'),
    cmmBaseHours: variable('cmmInspectionAdder'),
    waterLineDiameterMm: variable('defaultWaterLineDiameter'),
    waterHoseUsd: variable('waterHosesCost'),
    waterFittingUsd: variable('waterManifoldFittingsCost'),
    waterManifoldUsd: variable('waterManifoldsCost'),
    lineDrillingMmPerMin: named(
      rates,
      'cmToolMachiningRates',
      'Heater Line Drilling',
      'rate',
    ),
    baffle: {
      usd: variable('waterBafflesCost'),
      spacingMm: variable('baffleSpacing'),
      assemblyHours: variable('assemblyTimeHrsWaterBaffles'),
      tappingHours: variable('baffleTappingTimeHrs'),
      tapSetupHours: variable('baffleTapSetup'),
    },
    ribInsert,
    hotDrop: ((type) => ({
      type: type ?? '',
      usd:
        type === 'SVG'
          ? variable('costPerSVGHotDrop')
          : type === 'Standard'
            ? variable('costPerStandardHotDrop')
            : (missing.push('variables: defaultHotDropType (Standard or SVG)'), NaN),
    }))(text.get('defaultHotDropType')?.trim()),
  };

  const system =
    text.get('useMetricOrImperialValues') === 'Imperial'
      ? 'Imperial'
      : text.get('useMetricOrImperialValues') === 'Metric'
        ? 'Metric'
        : null;
  if (!system) missing.push('variables: useMetricOrImperialValues');
  const IN = 25.4;
  const bases = table('tblStandardMoldBaseSizes')
    .filter((r) =>
      system === 'Imperial'
        ? r['Reference Uom'] === 'inches'
        : r['Reference Uom'] === 'mm',
    )
    .map((r) => {
      const k = r['Reference Uom'] === 'inches' ? IN : 1;
      return {
        name: String(r['Mold Base Name']),
        widthMm: (num(r['Actual Width']) ?? NaN) * k,
        lengthMm: (num(r['Actual Length']) ?? NaN) * k,
      };
    })
    .sort((a, b) => a.widthMm * a.lengthMm - b.widthMm * b.lengthMm);
  if (bases.length === 0 || bases.some((b) => !(b.widthMm > 0 && b.lengthMm > 0)))
    missing.push('tblStandardMoldBaseSizes: Actual Width / Actual Length');
  const byForce = (key: string, col: string, factor = 1) =>
    table(key)
      .map((r) => ({
        maxKn: num(r['Max Press Force (kN)']) ?? NaN,
        mm: (num(r[col]) ?? NaN) * factor,
      }))
      .sort((a, b) => a.maxKn - b.maxKn);
  const edgeBorderXByKn = byForce('tblEdgeMoldBorderX', 'Edge Mold Border X (mm)');
  const edgeBorderYByKn = byForce('tblEdgeMoldBorderY', 'Edge Mold Border Y (mm)');
  const cavityDepthBorderByKn = byForce(
    'tblCavityPlateDepthBorder',
    'Cavity Plate Depth Border (in)',
    IN,
  );
  const coreDepthBorderByKn = byForce(
    'tblCorePlateDepthBorder',
    'Core Plate Depth Border (in)',
    IN,
  );
  if (
    [
      ...edgeBorderXByKn,
      ...edgeBorderYByKn,
      ...cavityDepthBorderByKn,
      ...coreDepthBorderByKn,
    ].some((r) => !Number.isFinite(r.maxKn + r.mm))
  ) {
    missing.push(
      'tblEdgeMoldBorderX/Y, tblCavity/CorePlateDepthBorder: non-numeric cell',
    );
  }
  const layouts = table('layoutNumCav').map((r) => ({
    cavities: num(r['number_of_cavities']) ?? NaN,
    widthWise: num(r['cavities_width_wise']) ?? NaN,
    lengthWise: num(r['cavities_length_wise']) ?? NaN,
    runnerCoefficient: num(r['coefficient_runner_region_width']) ?? NaN,
  }));
  if (
    layouts.some(
      (l) =>
        !Number.isFinite(l.cavities + l.widthWise + l.lengthWise + l.runnerCoefficient),
    )
  )
    missing.push('layoutNumCav: non-numeric cell');
  const steelName =
    typeof settings?.['defaultToolMaterialName'] === 'string'
      ? settings['defaultToolMaterialName']
      : null;
  const steelRow = table('digital_factory_tool_materials_usa').find(
    (r) => r['name'] === steelName,
  );
  if (!steelRow)
    missing.push(
      `digital_factory_tool_materials_usa: the default tool material ${steelName ?? '(defaultToolMaterialName not set)'}`,
    );
  const hoursByArea = (key: string, label: string) =>
    table(key)
      .map((r) => ({
        upToSqIn: num(r[`Surface Area ${label} (in^2)`]) ?? NaN,
        hoursPerSqIn: num(r[`Hrs Per Sq Inch ${label} (hr)`]) ?? NaN,
      }))
      .sort((a, b) => a.upToSqIn - b.upToSqIn);
  const cavityHoursPerSqInByComplexity = {
    Simple: hoursByArea('tblHrsPerSqInchSimple', 'Simple'),
    Average: hoursByArea('tblHrsPerSqInchAverage', 'Average'),
    Complex: hoursByArea('tblHrsPerSqInchComplex', 'Complex'),
  };
  if (
    Object.values(cavityHoursPerSqInByComplexity).some(
      (rows) =>
        rows.length === 0 || rows.some((r) => !(r.upToSqIn > 0 && r.hoursPerSqIn > 0)),
    )
  ) {
    missing.push('tblHrsPerSqInch{Simple,Average,Complex}: non-numeric cell');
  }
  const finishName = text.get('defaultCavityFinishIM') ?? null;
  const finishRow = table('SPIFinishes').find((r) => r['Finish Name'] === finishName);
  if (!finishRow)
    missing.push(
      `SPIFinishes: the default cavity finish ${finishName ?? '(defaultCavityFinishIM not set)'}`,
    );
  const moldBase: MoldBaseReference = {
    bases,
    system: system ?? 'Metric',
    edgeBorderXByKn,
    edgeBorderYByKn,
    cavityDepthBorderByKn,
    coreDepthBorderByKn,
    layouts,
    betweenPartsMm: variable('betweenPartsMoldBorder'),
    aPlateCavityRatio: variable('aPlateFlatCavityRatio'),
    aPlateMinMm: variable('aPlateMinThickness'),
    bPlateMinMm: variable('bPlateMinThickness'),
    topClampMm: variable('topClampPlateThickness'),
    bottomClampMm: variable('bottomClampPlateThickness'),
    supportPlateMm: variable('supportPlateThickness'),
    steel: {
      name: steelName ?? '',
      densityKgM3: num(steelRow?.['densityKgPerM3']) ?? NaN,
      priceUsdPerKg: num(steelRow?.['materialCostUsdPerKg']) ?? NaN,
      moldBaseCostFactor: num(steelRow?.['moldBaseCostFactor']) ?? NaN,
    },
    cavityHoursPerSqInByComplexity,
    complexityFaceThresholds: {
      simple: variable('cmMoldSurfaceCountThresholdSimple'),
      average: variable('cmMoldSurfaceCountThresholdAverage'),
    },
    finish: {
      name: finishName ?? '',
      hoursPerSqM: num(finishRow?.['Hrs Per Sq Meter (hr / m^2)']) ?? NaN,
    },
  };

  const fillFactors = (attribute: string) =>
    table('injectionTimeAdjustmentFactors')
      .filter((r) => r['attribute'] === attribute)
      .map((r) => ({
        upTo: num(r['number']) ?? NaN,
        factor: num(r['adjustment_factor']) ?? NaN,
      }))
      .sort((a, b) => a.upTo - b.upTo);
  const fillFactorByCavities = fillFactors('Cavities Per Mold');
  const fillFactorByGates = fillFactors('Gates Per Cavity');
  if (
    fillFactorByCavities.length === 0 ||
    fillFactorByGates.length === 0 ||
    [...fillFactorByCavities, ...fillFactorByGates].some(
      (f) => !Number.isFinite(f.upTo + f.factor),
    )
  ) {
    missing.push(
      'injectionTimeAdjustmentFactors: Cavities Per Mold / Gates Per Cavity rows',
    );
  }
  const runnerText = text.get('defaultRunnerSystem');
  const defaultRunner =
    runnerText === 'Hot Runner' ? 'hot' : runnerText === 'Cold Runner' ? 'cold' : null;
  if (!defaultRunner) missing.push('variables: defaultRunnerSystem');
  const moldIncrease = vars.get('defaultMoldTemperatureIncrease');
  if (moldIncrease == null) missing.push('variables: defaultMoldTemperatureIncrease');
  const gppsMelt = num(rows.gppsMaterial?.['physicalProperties.densityOfMeltKgM3']);
  const gppsTemp = num(rows.gppsMaterial?.['thermalProperties.meltingTempC']);
  if (gppsMelt == null)
    missing.push(`material ${GPPS_REFERENCE_MATERIAL}: densityOfMeltKgM3`);
  else if (gppsTemp !== vars.get('GPPSMeltTemperature')) {
    missing.push(
      `material ${GPPS_REFERENCE_MATERIAL}: melting temperature ${gppsTemp} is not the reference GPPSMeltTemperature`,
    );
  }
  const cycleModel: CycleModel = {
    cycleTimeAdjustmentFactor: variable('cycleTimeAdjustmentFactor'),
    moldTemperatureIncreaseC: moldIncrease ?? NaN,
    defaultRunner: defaultRunner as 'hot' | 'cold',
    fillFactorByCavities,
    fillFactorByGates,
    gppsMeltDensityKgM3: gppsMelt ?? NaN,
  };
  const defaultNumCavities = variable('defaultNumCavities');
  const cavityLayouts = [
    ...new Set(
      table('layoutNumCav')
        .map((r) => num(r['number_of_cavities']))
        .filter((n): n is number => n != null && n > 0),
    ),
  ].sort((a, b) => a - b);
  if (cavityLayouts.length === 0) missing.push('layoutNumCav: number_of_cavities');
  const defaultGatesPerCavity = variable('defaultNumberOfGatesPerCavity');

  if (missing.length > 0) return { reference: null, missing };
  return {
    reference: {
      sourceVersion: PLASTIC_REFERENCE_SOURCE_VERSION,
      datasetFingerprint: fingerprintRows(canonicalReferenceRows(rows)),
      clampForceSafetyFactor,
      clampModel,
      cycleModel,
      defaultNumCavities,
      cavityLayouts,
      defaultGatesPerCavity,
      aqlSamples: ((type) => {
        const aql = (rows.lookups['CMMInspection'] ?? [])
          .filter((r) => r['Inspection Type'] === type)
          .map((r) => ({ batch: num(r['Batch Size']), sample: num(r['Sample Size']) }))
          .filter(
            (r): r is { batch: number; sample: number } =>
              r.batch != null && r.sample != null,
          )
          .sort((x, y) => x.batch - y.batch);
        return type && aql.length > 0 ? { inspectionType: type, rows: aql } : null;
      })(text.get('defaultCMMInspection')?.trim() ?? ''),
      shotSizeSafetyFactor,
      spiClasses: (
        spiClasses as Array<{
          moldClass: MoldClass;
          cycleRating: number;
          useInsert: boolean | null;
        }>
      ).sort((a, b) => a.cycleRating - b.cycleRating),
      tooling: {
        components,
        assemblyTimes,
        operatorsByArea,
        designHoursByArea,
        plateMachiningRateM2PerHr,
        cavityPlateSetupHr,
        corePlateSetupHr,
      },
      toolLifeShotsByType,
      defaultToolLifeShots,
      toolroomRatesUsa,
      toolroomRatesByLocation,
      moldExtras,
      moldBase,
      featureRules: {
        maxNoCoreInsertDiameterMm: optionalPositive('maxNoCoreInsertDiameter'),
        slideEpsilonDeg: optionalPositive('drawDirectionOrthogonalEpsilonForSlides'),
        lifterEpsilonDeg: optionalPositive('drawDirectionOrthogonalEpsilonForLifters'),
        autoManualFlashTrimming: ((v) =>
          v === 'true' ? true : v === 'false' ? false : null)(
          text.get('cmAutoIncludeManualFlashTrimming')?.trim().toLowerCase(),
        ),
        manualFlashTrimmingRateMmPerS: optionalPositive('cmManualFlashTrimmingRate'),
        manualTrimRateMmPerS: optionalPositive('manualTrimRate'),
        slideCycleRateMmPerS: optionalPositive('slideCycleRate'),
        visualInspectMinPerM2: optionalPositive('visualInspectTimeStandard'),
        inspectedPercent: optionalPositive('defaultPercentToBeTested'),
      },
    },
    missing: [],
  };
}
