import {
  latheMillingLines,
  milledFeatureRows,
  type LatheMillingOp,
} from './lathe-milling';
import {
  prefixTrace,
  sumRuns,
  traceCalc,
  traceHasAssumption,
  traceInput,
} from './machining-trace';
import {
  sameWireSlot,
  wirePlanOf,
  wireSlotKey,
  type RecordedWire,
} from '../../cam/wire-program';
import { measuredFromDrawing } from '../../shared/core/measured-from-drawing';
import { burrEdgeLength, type BurrEdges } from '../deburr-edges';
import {
  inspectionTime,
  type CheckTime,
  type InspectionTime,
  type InspectionWork,
} from '../../shared/inspection/inspection-time';
import {
  planSetups,
  type MillClampings,
  type SetupApproach,
  type SetupPlan,
} from '../setup-axis-rule';
import { nominalThreadDiameterMm, unifiedThreadSize } from '../thread-size';
import {
  cylindersToTurn,
  cylindersToTurnFromBlank,
  ringLabel,
  type BlankTurningStock,
  type TurnedCylinder,
  type TurnedRing,
} from './turned-diameters';
import {
  selectWorkholding,
  type WorkholdingReference,
  type WorkholdingSelection,
} from '../workholding/workholding-selection';
import {
  workholdingTooling,
  type MachiningWorkholdingItem,
  type WorkholdingCutTimer,
  type WorkholdingItemPrice,
  type WorkholdingShop,
} from '../workholding/workholding-tooling';
import type { ExternalThread, KnurlOp } from '../external-threads';
import {
  RATES_SOURCE_LABEL,
  isoCoarsePitchMm,
  HOLE_OP_UNLOAD_SEC,
  TIGHT_TOLERANCE_REAM_THRESHOLD_MM,
  MACHINE_REGISTRY,
  type SurfaceTreatmentDbRate,
} from '../../shared/core/default-rates.constants';
import {
  findRouteDataGaps,
  persistableCycleSec,
  resolveSetupMinutes,
  type RankableRoute,
  type RouteCompatibilityVerdict,
  type RouteDataGap,
  type SetupTimeResolution,
} from '../../shared/core/engine-kernel';
import type { DeepHoleCandidate } from '../operation/deep-hole-routing';
import { isRealHeatTreatmentCallout } from '../operation/wire-edm-routing';
import { wireEdmTime } from '../operation/wire-edm-time';
import {
  checkMachineCapability,
  type PartGeometryForCapability,
} from '../../shared/capability/machine-capability';
import type { MachineCapability } from '../../shared/capability/machine-selection/seed-registry';
import { liveToolingVerdict, type LiveToolWork } from '../capability/live-tooling';
import type { MHRRateInput } from '../../shared/core/cost-engine';
import { computeSustainability } from '../../shared/core/cost-engine';
import type {
  CalculationTraceStep,
  CostSummaryDto,
  FeatureOp,
  MachineSetupPlan,
  ProcessLineCost,
  SourceRef,
} from '../../../dto/cost-breakdown.dto';
import type { MachiningCapabilityRules } from '../capability-rules';
import {
  surfaceGrindTime,
  traverseGrindTime,
  type GrindingCamRules,
} from '../operation/grinding-time';
import {
  MACHINING_REFERENCE_DOMAIN,
  variableSeed,
} from '../calculators/machining-source-refs';
import type { StockFacing } from '../../stock/stock-facing';
import { featuresRef, type FeatureOccurrenceRef } from '../feature-occurrences';
import type { GearRoute } from '../operation/gear-routing';
import {
  cutterRunSeeds,
  finishingTableSeed,
  meanStockDepthSeed,
  removalRateSeed,
  stockFacingSeeds,
  type MillingFinishingRow,
  type OperationLine,
} from '../operation/operation-sequencer';
import type { TurnedGroove } from '../operation/turned-grooves';
import { timeOperations } from '../operation/time-operations';
import {
  runMachiningCalculator,
  runPlanned,
  type CalcRun,
  type CalcSeed,
  type MachiningCalculators,
  type PlannedRun,
} from '../calculators/machining-calculator';
import { CURRENCY_SYMBOLS } from '../../shared/core/default-rates.constants';
import {
  calculationRef,
  inputStep,
  lookupSeed,
  resultStep,
  seedStep,
} from '../calculators/machining-source-refs';
import {
  calculatorDefaultSeed,
  type ReferenceCalcRun,
} from '../../shared/calculators/reference-calculator';
import { loadMachiningCalculatorSpec } from '../calculators/machining-calculator-spec';
import {
  keywayBroachingLookupSeeds,
  deburringLookupSeeds,
  deepBoreLookupSeeds,
  isWorkbookField,
  specLookupSeeds,
  grindingLookupSeeds,
  gunDrillingLookupSeeds,
  surfaceGrindingLookupSeeds,
  hobbingLookupSeeds,
  shavingLookupSeeds,
  rotaryBroachingLookupSeeds,
  jigBoringLookupSeeds,
  partingLookupSeeds,
  groovingLookupSeeds,
  rechuckLookupSeeds,
  wireEdmLookupSeeds,
  type LookupSeeds,
  type KeywayBroachReference,
  type SurfaceGrindingParams,
  type HobbingReference,
  type RotaryBroachReference,
} from '../calculators/machining-lookup-seeds';
import { rememberedMaterialClass } from '../material-class';
import {
  LATHE_CAM_LINES,
  type CamCatalogOperation,
  type CamOperation,
  type CamTime,
  type LatheCamLine,
  type LatheCamTime,
} from '../../cam/cam-time';

export type MaterialClass =
  | 'aluminum'
  | 'mild_steel'
  | 'stainless'
  | 'titanium'
  | 'copper_alloy'
  | 'tool_steel'
  | 'plastic'
  | 'gray_iron_ferritic'
  | 'gray_iron_pearlitic'
  | 'ductile_iron_ferritic'
  | 'ductile_iron_martensitic'
  | 'malleable_iron_ferritic'
  | 'malleable_iron_martensitic'
  | 'magnesium'
  | 'composite';

export type MachineClassId = string & {
  readonly __machineClassIdBrand: 'MachineClassId';
};

class UnknownMachineClassError extends Error {
  constructor(value: string) {
    super(
      `Unknown machine class "${value}" — not present in the current, DB-discovered set of valid machine classes.`,
    );
    this.name = 'UnknownMachineClassError';
  }
}

export function assertKnownMachineClass(
  value: string,
  knownClasses: ReadonlySet<string>,
): MachineClassId {
  if (!knownClasses.has(value)) {
    throw new UnknownMachineClassError(value);
  }
  return value as MachineClassId;
}

export const NO_CAM_PROGRAM =
  "no CAM program: the cutting is timed from the part's CAM programs only, generated from its 3D model or its drawing";
export const CAM_NOT_GENERATED =
  'the CAM programs generated from the 3D model do not cut';
export const NO_CAM_TAPPING =
  'the CAM programs do not tap these threads (they were planned without them), and the cutting is timed from CAM only';

export interface MachiningCostInput {
  volume: number;
  surfaceArea: number;
  maxLength: number;
  maxWidth: number;
  maxHeight: number;
  holeCount: number;
  holeGroups: Array<{
    diameter_mm: number;
    count: number;
    depth_mm?: number;
    occurrences?: FeatureOccurrenceRef[];
  }>;
  pocketCount: number;
  materialGrade: string | null;
  materialCostPerKg: number;
  materialDensityKgM3: number;
  materialSource: 'db' | 'default';
  threads: Array<{
    size: string;
    count: number;
    pitchMm?: number;
    depthMm?: number;
    isThrough?: boolean;
    occurrences?: FeatureOccurrenceRef[];
    liveCount?: number;
  }>;
  externalThreads?: ExternalThread[];
  knurls?: KnurlOp[];
  tightestToleranceMm: number | null;
  gdtFeatureCount: number;
  batchSize: number;
  family: string;
  finishedWeightKg: number;
  mhrRate: MHRRateInput;
  tappingRate: MHRRateInput;
  deburrRate: MHRRateInput;
  inspectionRate: MHRRateInput;
  surfaceTreatment: string | null;
  location?: string;
  turnedGeometry?: {
    diameterMm: number;
    lengthMm: number;
    diameterSource: string;
    lengthSource: string;
    rings?: TurnedRing[];
    throughBoreMm?: number | null;
  } | null;
  partoffTable?: any[] | null;
  turnedGrooves?: readonly TurnedGroove[];
  groovingTable?: any[] | null;
  blankResult?: {
    form: string;
    sizeLabel: string;
    billetVolMm3: number;
    utilizationPct: number | null;
    barDiameterMm?: number;
    purchasedVolMm3?: number;
    sizeSource?: string;
    endAllowanceMm?: number;
    tubeIdMm?: number;
    facing?: StockFacing;
    barDiameterRef?: SourceRef;
    endAllowanceRef?: SourceRef;
    turningStock?: BlankTurningStock;
  };
  stockCutOff?: 'saw' | 'parting';
  machinabilityRating?: number;
  partSetup?: {
    loadTable: any[] | null;
    setups: number | null;
    approaches?: readonly SetupApproach[] | null;
    angleToleranceDeg?: number | null;
    clampingSec?: number | null;
    unclampingSec?: number | null;
    blowDownSec?: number | null;
  } | null;
  millingRemovalRateMm3PerMin?: number | null;
  millingFinishing?: MillingFinishingRow | null;
  rapidTransferDistanceFactor?: number | null;
  featureOps?: OperationLine[];
  cam?: CamTime | null;
  latheCam?: LatheCamTime | null;
  camOnly?: boolean;
  fromDrawing?: boolean;
  latheMilling?: LatheMillingOp[];
  surfaceTreatmentDbRate?: SurfaceTreatmentDbRate | null;
  workholding?: MachiningWorkholdingInput | null;
  processIdentityByMachineClass?: Record<
    string,
    { processGroup: string; processRoute: string; operation: string }
  >;
  deburrLinearSpeedMmPerSec?: number | null;
  deburrMatch?: { table: string; row: Record<string, string | number> } | null;
  toothForms?: Array<{
    tooth_count: number;
    tip_diameter_mm: number;
    root_diameter_mm?: number;
    face_width_mm: number;
  }>;
  hobRate?: MHRRateInput;
  hobbing?: HobbingReference | null;
  gearRoute?: GearRoute | null;
  shaving?: { rows: any[]; maxWorkpieceRpm: number | null } | null;
  shaverRate?: MHRRateInput;
  polygons?: Array<{
    kind: 'socket' | 'boss';
    sides: number;
    acrossFlatsMm: number;
    depthMm: number;
    count: number;
  }>;
  rotaryBroach?: RotaryBroachReference | null;
  sharpEdgeLengthMm?: number | null;
  sharpEdgeFaceIds?: number[] | null;
  burrEdges?: BurrEdges | null;
  deburr?: {
    passes: number | null;
    setups: number | null;
    angleCutOffDeg: number | null;
    loadTable: readonly ComponentLoadRow[] | null;
  } | null;
  machiningCalculators?: MachiningCalculators | null;
  workholderTable?: Array<{
    Name?: string;
    'Install And Remove Time (min)'?: number;
  }> | null;
  gunDrillCandidates?: DeepHoleCandidate[];
  deepBoreCandidates?: DeepHoleCandidate[];
  gunDrillTable?: any[] | null;
  deepBoreMaterials?: any[] | null;
  gunDrillRate?: MHRRateInput;
  deepBoreRate?: MHRRateInput;
  tightestRaMicron?: number | null;
  cylindricalGrindingParams?: {
    workSpeedMMin: number;
    roughInfeedMm: number;
    finishInfeedMm: number;
    roughAxialFeedRevMm: number;
    finishAxialFeedRevMm: number;
    dataFound: boolean;
    materialCutCode?: string;
    toolType?: string;
  } | null;
  cylindricalGrindingRate?: MHRRateInput;
  jigBoreTable?: any[] | null;
  jigBoreRate?: MHRRateInput;
  capabilityRules?: MachiningCapabilityRules | null;
  inspectedFeatures?: Array<{ featureId: string; occurrenceIndex: number }>;
  inspection?: InspectionWork | null;
  capabilityRulesMissing?: string[];
  heatTreatment?: string | null;
  jigGrindRate?: MHRRateInput;
  internalGrindingParams?: GrindingParams | null;
  internalGrindingRate?: MHRRateInput;
  planarFaces?: Array<{ lengthMm: number; widthMm: number; count: number }>;
  surfaceGrindingParams?: SurfaceGrindingParams | null;
  surfaceGrindingRate?: MHRRateInput;
  keywayCandidates?: Array<{
    lengthMm: number;
    widthMm: number;
    depthMm: number;
    count: number;
  }>;
  keywayBroach?: KeywayBroachReference | null;
  broachRate?: MHRRateInput;
  wireEdmCandidates?: Array<{
    lengthMm: number;
    widthMm?: number | null;
    thicknessMm?: number | null;
    opening?: string | null;
    count: number;
    occurrences?: FeatureOccurrenceRef[];
  }>;
  wireEdmParams?: {
    roughFeedRateMmPerMin: number;
    finishFeedRateMmPerMin: number;
    dataFound: boolean;
    materialCutCode?: string;
    toolType?: string;
  } | null;
  wireEdmRate?: MHRRateInput;
  wireRecorded?: RecordedWire | null;
  workbook?: MachiningWorkbookInput | null;
  realOperationCategories?: Record<string, string[]> | null;
  roughTurningOpSplit?: {
    shouldSplit: boolean;
    numberOfOperations: number;
    thresholdRatio: number | null;
    dataFound: boolean;
  } | null;
}

export interface MachiningCapabilityResult {
  overallCapable: boolean;
  machineCapabilityWarnings: string[];
}

export function detectMaterialClass(grade: string | null): MaterialClass {
  return rememberedMaterialClass(grade) ?? materialClassFromName(grade);
}

export function materialClassFromName(grade: string | null): MaterialClass {
  if (!grade) return 'mild_steel';
  const g = grade.toUpperCase();
  if (/PREPREG|\bCFRP\b|\bGFRP\b|\bCOMPOSITE\b/.test(g)) return 'composite';
  if (
    /ALUMIN|\bAL\s?\d|\bAL\b|\bAA\s?\d|6061|6063|6082|7075|7050|5052|5083|5754|2024|2011|3003|1100/.test(
      g,
    )
  )
    return 'aluminum';
  if (
    /\bSS\b|\bSS\s?\d|STAINLESS|\b30[34]L?\b|\b316L?\b|17-4|17-7|INCONEL|DUPLEX/.test(g)
  )
    return 'stainless';
  if (/\bTI\b|TI-6|GRADE 5|GRADE 2/.test(g)) return 'titanium';
  if (/BRASS|BRONZE|C36|C26|COPPER/.test(g)) return 'copper_alloy';
  if (/P20|H13|D2\b|M2\b|TOOL STEEL/.test(g)) return 'tool_steel';
  if (
    /DELRIN|POM|ACETAL|\bPA6\b|\bPA66\b|\bPA\d|\bNYLON\b|\bABS\b|\bPEEK\b|\bPTFE\b|\bULTEM\b|POLYCARBONATE|\bPC\b|\bPP\b|\bPE\b|\bHDPE\b|\bLDPE\b|PLASTIC/.test(
      g,
    )
  )
    return 'plastic';
  return 'mild_steel';
}

export const MILLING_DOUBLE_BILLED_ELSEWHERE = new Set(['Tapping', 'Deburr']);

export const MILLING_DRILLING_OPERATIONS = new Set([
  'Center Drilling',
  'Drilling',
  'Step Drilling',
]);

export function realProcessName(machineClass: MachineClassId): string {
  const entry = (
    MACHINE_REGISTRY as Record<string, { machineClassKeywords: readonly string[] }>
  )[machineClass as unknown as string];
  return entry?.machineClassKeywords?.[0] ?? (machineClass as unknown as string);
}

const MILLING_TIME_INPUT: Record<string, string> = {
  Facing: 'Facing Time',
  'Rough Milling': 'Rough Milling Time',
  'Bulk Milling': 'Rough Milling Time',
  'Fine Finish Milling': 'Finish Milling Time',
  Contouring: 'Contouring Time',
  'Perimeter Milling': 'Contouring Time',
  'Slot Milling': 'Slot and Groove Milling Time',
  'Groove Milling': 'Slot and Groove Milling Time',
  'Obround Slot Milling': 'Slot and Groove Milling Time',
  'Center Drilling': 'Hole Making Time',
  Drilling: 'Hole Making Time',
  'Step Drilling': 'Hole Making Time',
  Boring: 'Hole Making Time',
  Countersinking: 'Hole Making Time',
  Chamfering: 'Edge Treatment Time',
  Filleting: 'Edge Treatment Time',
  'Concave Fillet Milling': 'Edge Treatment Time',
};

export interface MillingMoves {
  mhrRate: MHRRateInput;
  location?: string | null;
  partBoxLengthMm: number | null;
  partBox?: { lengthMm: number; widthMm: number; heightMm: number } | null;
  rapidTransferDistanceFactor: number | null;
}

const ONE_TOOL_OPERATIONS: ReadonlySet<string> = new Set([
  'Center Drilling',
  'Countersinking',
]);

const CUTTER_FIELDS = [
  'Cutter Diameter',
  'Tool Diameter',
  'Hole Diameter',
  'Step Diameter',
  'Thread Diameter',
  'Keyway Width',
  'Initial Diameter',
  'Final Diameter',
];

function cuttersOf(o: NonNullable<MachiningCostInput['featureOps']>[number]): string[] {
  if (ONE_TOOL_OPERATIONS.has(o.name)) return [`${o.name}|`];
  if (!o.plan?.length) return [`${o.name}|${o.diameterMm ?? ''}`];
  return o.plan.map((p) => {
    const field = CUTTER_FIELDS.find((f) => p.seeds[f] != null);
    return `${o.name}|${field ? p.seeds[field]!.value : ''}`;
  });
}

export function rapidTraverseSeed(
  rate: MHRRateInput,
  location: string | null | undefined,
): Record<string, CalcSeed> {
  if (rate.rapidTraverseMmPerMin == null) return {};
  const column = 'specs.rapid_traverse_mm_per_min';
  const machineId = machineRecordId(rate);
  return {
    'Rapid Traverse Rate': {
      value: rate.rapidTraverseMmPerMin,
      source: `Machine: ${rate.machineName ?? 'selected machine'} ${column} (mhr_records)`,
      ...(machineId
        ? {
            ref: {
              kind: 'machine' as const,
              machineId,
              machineName: rate.machineName ?? '',
              machineClass: rate.machineClass,
              location: location ?? null,
              column,
            },
          }
        : {}),
    },
  };
}

function millingSeeds(
  featureOps: NonNullable<MachiningCostInput['featureOps']>,
  moves: MillingMoves,
): Record<string, CalcSeed> {
  const groups = new Map<
    string,
    { sec: number; ops: Set<string>; featureIds: Set<string> }
  >(
    [...new Set(Object.values(MILLING_TIME_INPUT)), 'Other Operations Time'].map((g) => [
      g,
      { sec: 0, ops: new Set<string>(), featureIds: new Set<string>() },
    ]),
  );
  for (const o of featureOps) {
    if (MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name)) continue;
    const g = groups.get(MILLING_TIME_INPUT[o.name] ?? 'Other Operations Time')!;
    g.sec += o.timeSec;
    g.ops.add(o.name);
    for (const id of o.featureIds ?? []) g.featureIds.add(id);
  }
  const sequenced = featureOps.filter(
    (o) => !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name),
  );
  const sequenceRef = (field: string): SourceRef =>
    calculationRef(`${field}: the operation sequence`, [
      ...sequenced.map((o) =>
        inputStep(
          o.name,
          's',
          o.timeSec,
          `Counts toward ${MILLING_TIME_INPUT[o.name] ?? 'Other Operations Time'}`,
        ),
      ),
      resultStep(
        field,
        's',
        groups.get(field)?.sec ?? 0,
        `Sum of the operations that count toward ${field} (none on this part: 0)`,
      ),
    ]);
  const groupSeeds = Object.fromEntries(
    [...groups].map(([field, g]) => [
      field,
      {
        value: g.sec,
        source:
          g.ops.size > 0
            ? `CAD features: ${[...g.ops].join(', ')} (operation sequence)`
            : 'CAD features: none of this group on the part',
        sumOf: sequenced.flatMap((o, operation) =>
          (MILLING_TIME_INPUT[o.name] ?? 'Other Operations Time') === field
            ? [
                {
                  operation,
                  name: o.name,
                  seconds: Math.round(o.timeSec * 1e4) / 1e4,
                  ...(o.count != null ? { count: o.count } : {}),
                  ...(o.timeFactor != null && o.timeFactor !== 1
                    ? { factor: o.timeFactor }
                    : {}),
                },
              ]
            : [],
        ),
        ref:
          g.featureIds.size > 0
            ? {
                kind: 'features' as const,
                label: field,
                features: [...g.featureIds].map((featureId) => ({ featureId })),
              }
            : sequenceRef(field),
      },
    ]),
  );
  const cutting = featureOps.filter(
    (o) => !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name) && o.timeSec > 0,
  );
  const tools = new Set(cutting.flatMap(cuttersOf));
  const visits = cutting.reduce((n, o) => n + (o.count ?? 1), 0);
  const toolsRef = calculationRef('Tools: one per operation and cutter size', [
    ...cutting.map((o) =>
      inputStep(
        o.name,
        null,
        [...new Set(cuttersOf(o))].map((c) => c.split('|')[1] || 'one tool').join(', '),
        `Cutter size${cuttersOf(o).length === 1 ? '' : 's'} its calculator runs state`,
      ),
    ),
    resultStep('Tools', null, tools.size, 'The distinct operation and cutter size pairs'),
  ]);
  const visitsRef = calculationRef('Feature Visits: the features the operations cut', [
    ...cutting.map((o) =>
      inputStep(
        o.name,
        null,
        o.count ?? 1,
        'CAD: the features (or holes) the operation cuts',
      ),
    ),
    resultStep(
      'Feature Visits',
      null,
      visits,
      'Sum of the features each cutting operation visits',
    ),
  ]);
  const box = moves.partBox;
  const boxRef: SourceRef | undefined = box
    ? calculationRef('Part Box Length', [
        inputStep(
          'Bounding box length',
          'mm',
          box.lengthMm,
          "CAD: the part's bounding box",
        ),
        inputStep(
          'Bounding box width',
          'mm',
          box.widthMm,
          "CAD: the part's bounding box",
        ),
        inputStep(
          'Bounding box height',
          'mm',
          box.heightMm,
          "CAD: the part's bounding box",
        ),
        resultStep(
          'Part Box Length',
          'mm',
          moves.partBoxLengthMm ?? 0,
          'The bounding box length',
        ),
      ])
    : undefined;
  return {
    ...groupSeeds,
    Tools: {
      value: tools.size,
      source: `Operation sequence: the cutters of ${[...new Set(cutting.map((o) => o.name))].join(', ') || 'no operation'}, one per operation and cutter size`,
      ref: toolsRef,
    },
    'Feature Visits': {
      value: visits,
      source: 'Operation sequence: the features the operations cut',
      ref: visitsRef,
    },
    ...(moves.partBoxLengthMm != null && moves.partBoxLengthMm > 0
      ? {
          'Part Box Length': {
            value: moves.partBoxLengthMm,
            source: "CAD: the part's bounding box length",
            ...(boxRef ? { ref: boxRef } : {}),
          },
        }
      : {}),
    ...(moves.rapidTransferDistanceFactor != null && moves.rapidTransferDistanceFactor > 0
      ? {
          'Rapid Transfer Distance Factor': variableSeed(
            moves.rapidTransferDistanceFactor,
            'rapidTransferDistanceFactor',
          ),
        }
      : {}),
    ...rapidTraverseSeed(moves.mhrRate, moves.location),
  };
}

function sequencedSteps(
  ops: NonNullable<MachiningCostInput['featureOps']>,
): CalculationTraceStep[] {
  return ops
    .filter((o) => !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name))
    .flatMap((o, operation) =>
      prefixTrace(`${o.name} ·`, o.trace ?? []).map((s) => ({ ...s, operation })),
    );
}

const DRILL_DEPTH_TO_DIAMETER_RATIO = 2.5;

export function computeRotaryCycleSec(
  diameterMm: number,
  surfaceSpeedMMin: number,
  feedMmPerRev: number,
  depthMm: number,
): number {
  if (diameterMm <= 0) return 0;
  const rpm = (surfaceSpeedMMin * 1000) / (Math.PI * diameterMm);
  const feedMmPerMin = rpm * feedMmPerRev;
  const machiningTimeSec = feedMmPerMin > 0 ? (depthMm / feedMmPerMin) * 60 : 0;
  return machiningTimeSec + HOLE_OP_UNLOAD_SEC;
}

interface DrillCycle {
  sec: number | null;
  plan?: PlannedRun;
  trace: CalculationTraceStep[];
  missing: string[];
  calculatorId: string | null;
  calculatorVersion: number | null;
  lookups: CalcRun['lookups'];
  outputs?: Record<string, number>;
}

export function computeDrillCycle(
  diameterMm: number,
  materialGrade: string | null | undefined,
  depthMm: number | null | undefined,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  holes = 1,
  occurrences?: readonly FeatureOccurrenceRef[],
  machine: Record<string, CalcSeed> = {},
): DrillCycle {
  return workbookCycle(
    'Drilling',
    workbook,
    calculators,
    detectMaterialClass(materialGrade ?? null),
    holeSeeds(diameterMm, depthMm, holes, occurrences),
    machine,
  );
}

export function workbookCycle(
  operation: string,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  matClass: MaterialClass,
  seeds: Record<string, CalcSeed>,
  machine: Record<string, CalcSeed>,
): DrillCycle {
  const lookup = workbookSeeds(workbook, operation, null, matClass, seeds);
  const plan: PlannedRun = {
    operation,
    seeds: { ...seeds, ...lookup.seeds },
    ...(lookup.missing.length > 0 ? { lookupMissing: lookup.missing } : {}),
  };
  return cycleOf(runPlanned(calculators, plan, machine), plan);
}

export function largestDrillMm(
  workbook: MachiningWorkbookInput | null | undefined,
  matClass: MaterialClass,
): number | null {
  const groups = (workbook?.tables.tblCuttingMaterialGroup ?? []) as Array<{
    MaterialClass?: string;
    DrillReamMaterial?: string;
  }>;
  const group = groups.find((r) => r.MaterialClass === matClass)?.DrillReamMaterial;
  const rows = (workbook?.tables.tblDrillReamData ?? []) as Array<{
    WorkMaterial?: string;
    Operation?: string;
    DiameterMaxMm?: number | string;
  }>;
  const bands = rows
    .filter((r) => r.WorkMaterial === group && r.Operation === 'Drilling')
    .map((r) => Number(r.DiameterMaxMm))
    .filter(Number.isFinite);
  return bands.length > 0 ? Math.max(...bands) : null;
}

export function largestDrillRef(
  workbook: MachiningWorkbookInput | null | undefined,
  matClass: MaterialClass,
  largestMm: number,
): SourceRef | undefined {
  const groups = (workbook?.tables.tblCuttingMaterialGroup ?? []) as Array<{
    MaterialClass?: string;
    DrillReamMaterial?: string;
  }>;
  const group = groups.find((r) => r.MaterialClass === matClass)?.DrillReamMaterial;
  if (!group) return undefined;
  return {
    kind: 'lookup',
    domain: MACHINING_REFERENCE_DOMAIN,
    table: 'tblDrillReamData',
    column: 'DiameterMaxMm',
    row: { WorkMaterial: group, Operation: 'Drilling', DiameterMaxMm: largestMm },
  };
}

export function computeBoreCycle(
  operation: 'ID Turning' | 'Boring',
  initialMm: number,
  finalMm: number,
  lengthMm: number | null | undefined,
  bores: number,
  matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  occurrences?: readonly FeatureOccurrenceRef[],
  machine: Record<string, CalcSeed> = {},
  fromBlank?: { source: string; stockMm: number } | null,
): DrillCycle {
  const ref = featuresRef(`Ø${finalMm} holes`, occurrences);
  const withRef = (seed: CalcSeed): CalcSeed => (ref ? { ...seed, ref } : seed);
  const seeds: Record<string, CalcSeed> = {
    'Initial Diameter': fromBlank
      ? {
          value: initialMm,
          source: `${fromBlank.source}: the blank's own bore, ${r3(fromBlank.stockMm)} mm of stock on the radius of the Ø${finalMm} mm hole`,
          ref: calculationRef('Initial Diameter', [
            inputStep('Hole diameter', 'mm', finalMm, 'CAD: hole diameter', ref),
            inputStep(
              'Stock on the radius',
              'mm',
              fromBlank.stockMm,
              `${fromBlank.source}: the greatest stock on the hole's wall`,
              ref,
            ),
            resultStep(
              'Initial Diameter',
              'mm',
              initialMm,
              'Hole diameter - 2 x Stock on the radius',
            ),
          ]),
        }
      : {
          value: initialMm,
          source: `The largest drill of the workbook's drilling table for the material (Ø${initialMm} mm)`,
          ...(largestDrillRef(workbook, matClass, initialMm)
            ? { lookup: true, ref: largestDrillRef(workbook, matClass, initialMm)! }
            : {}),
        },
    'Final Diameter': withRef({ value: finalMm, source: 'CAD: hole diameter' }),
    Bores: withRef({ value: bores, source: 'CAD: holes of this diameter' }),
    ...(lengthMm != null && lengthMm > 0
      ? { 'Bore Length': withRef({ value: lengthMm, source: 'CAD: hole depth' }) }
      : {}),
  };
  return workbookCycle(operation, workbook, calculators, matClass, seeds, machine);
}

function cycleOf(run: ReferenceCalcRun, plan: PlannedRun): DrillCycle {
  return {
    sec: run.sec,
    trace: run.trace,
    missing: run.missing,
    calculatorId: run.calculatorId,
    calculatorVersion: run.calculatorVersion,
    lookups: run.lookups,
    plan,
    outputs: run.outputs,
  };
}

export interface FacedEndBore {
  diameterMm: number;
  kind: 'tube' | 'blank' | 'part';
  partBoreMm?: number;
  stockMm?: number;
}

export function facedEndBores(args: {
  barDiameterMm: number;
  tubeBoreMm: number | null;
  partThroughBoreMm: number | null;
  blankBoreStockMm: number | null;
  fromBlank: boolean;
}): { first: FacedEndBore | null; second: FacedEndBore | null } {
  const usable = (mm: number | null): mm is number =>
    mm != null && mm > 0 && mm < args.barDiameterMm;
  const part: FacedEndBore | null = usable(args.partThroughBoreMm)
    ? { diameterMm: args.partThroughBoreMm, kind: 'part' }
    : null;
  if (!args.fromBlank && usable(args.tubeBoreMm)) {
    const tube: FacedEndBore = { diameterMm: args.tubeBoreMm, kind: 'tube' };
    return {
      first: tube,
      second: part && part.diameterMm > tube.diameterMm ? part : tube,
    };
  }
  if (args.fromBlank) {
    const blankBore =
      part && args.blankBoreStockMm != null && args.blankBoreStockMm >= 0
        ? part.diameterMm - 2 * args.blankBoreStockMm
        : null;
    const first: FacedEndBore | null =
      part && usable(blankBore)
        ? {
            diameterMm: Math.round(blankBore * 1000) / 1000,
            kind: 'blank',
            partBoreMm: part.diameterMm,
            stockMm: args.blankBoreStockMm ?? 0,
          }
        : null;
    return { first, second: part ?? first };
  }
  return { first: null, second: part };
}

export function holesByBlank(
  groups: readonly HoleGroup[],
  boreStockMm: Readonly<Record<string, number>> | null,
  source: string,
): {
  drilled: HoleGroup[];
  bored: (HoleGroup & { fromBlank: { source: string; stockMm: number } })[];
  carried: number;
} {
  if (!boreStockMm || Object.keys(boreStockMm).length === 0)
    return { drilled: [...groups], bored: [], carried: 0 };
  const drilled: HoleGroup[] = [];
  const bored = new Map<
    string,
    HoleGroup & { fromBlank: { source: string; stockMm: number } }
  >();
  let carried = 0;
  for (const g of groups) {
    const refs = g.occurrences ?? [];
    if (refs.length === 0) {
      drilled.push(g);
      continue;
    }
    const solid: FeatureOccurrenceRef[] = [];
    for (const ref of refs) {
      const hole = `${ref.featureId}#${ref.occurrenceIndex}`;
      if (!(hole in boreStockMm)) {
        solid.push(ref);
        continue;
      }
      const stock = boreStockMm[hole] ?? 0;
      carried += 1;
      if (stock <= 0) continue;
      const key = `${g.diameter_mm}|${stock}|${g.depth_mm ?? ''}`;
      const group = bored.get(key) ?? {
        diameter_mm: g.diameter_mm,
        count: 0,
        ...(g.depth_mm != null ? { depth_mm: g.depth_mm } : {}),
        occurrences: [],
        fromBlank: { source, stockMm: stock },
      };
      group.count += 1;
      group.occurrences = [...(group.occurrences ?? []), ref];
      bored.set(key, group);
    }
    if (solid.length > 0) drilled.push({ ...g, count: solid.length, occurrences: solid });
  }
  return { drilled, bored: [...bored.values()], carried };
}

function drillHoleGroups(
  holeGroups: Array<{
    diameter_mm: number;
    count: number;
    depth_mm?: number;
    occurrences?: FeatureOccurrenceRef[];
  }>,
  holeCount: number,
  materialGrade: string | null | undefined,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  machine: Record<string, CalcSeed>,
): {
  min: number;
  trace: CalculationTraceStep[];
  missing: string[];
  calculatorId: string | null;
  calculatorVersion: number | null;
  lookups: CalcRun['lookups'];
  oversize: HoleGroup[];
  largestDrillMm: number | null;
  rows: FeatureOp[];
} {
  const trace: CalculationTraceStep[] = [];
  const rows: FeatureOp[] = [];
  const missing: string[] = [];
  const lookups: CalcRun['lookups'] = {};
  let totalSec = 0;
  let calculatorId: string | null = null;
  let calculatorVersion: number | null = null;
  const largest = largestDrillMm(workbook, detectMaterialClass(materialGrade ?? null));
  const oversize =
    largest == null ? [] : holeGroups.filter((g) => g.diameter_mm > largest);
  if (holeGroups.length === 0) {
    if (holeCount > 0)
      missing.push(
        `per-diameter CAD hole data (${holeCount} hole${holeCount === 1 ? '' : 's'} counted, no diameters/depths)`,
      );
    return {
      min: 0,
      trace,
      missing,
      calculatorId,
      calculatorVersion,
      lookups,
      oversize,
      largestDrillMm: largest,
      rows,
    };
  }
  const multi = holeGroups.length > 1;
  for (const g of holeGroups) {
    const drillMm = oversize.includes(g) ? largest! : g.diameter_mm;
    const cycle = computeDrillCycle(
      drillMm,
      materialGrade,
      g.depth_mm,
      workbook,
      calculators,
      g.count,
      g.occurrences,
      machine,
    );
    calculatorId = cycle.calculatorId ?? calculatorId;
    calculatorVersion = cycle.calculatorVersion ?? calculatorVersion;
    Object.assign(lookups, cycle.lookups);
    if (cycle.sec == null) {
      missing.push(
        ...cycle.missing.map((m) => `${m} (Ø${g.diameter_mm} mm × ${g.count})`),
      );
      continue;
    }
    totalSec += cycle.sec;
    trace.push(
      ...(multi ? prefixTrace(`Ø${g.diameter_mm} mm ·`, cycle.trace) : cycle.trace),
    );
    if (cycle.sec > 0) {
      const refs = g.occurrences ?? [];
      rows.push({
        name: `Drilling // Hole Ø${g.diameter_mm} mm ×${g.count}`,
        timeSec: cycle.sec,
        featureType: 'drill',
        count: g.count,
        ...(refs.length > 0
          ? {
              featureIds: [...new Set(refs.map((o) => o.featureId))],
              occurrenceRefs: refs.map((o) => ({ ...o })),
            }
          : {}),
      });
    }
  }
  if (multi && trace.length > 0)
    trace.push(
      traceCalc(
        'Drilling cycle time',
        totalSec,
        's',
        'Sum of every hole-diameter group Cycle Time',
      ),
    );
  return {
    min: totalSec / 60,
    trace,
    missing,
    calculatorId,
    calculatorVersion,
    lookups,
    oversize,
    largestDrillMm: largest,
    rows,
  };
}

function boreHoleGroups(
  operation: 'ID Turning' | 'Boring',
  groups: readonly (HoleGroup & { fromBlank?: { source: string; stockMm: number } })[],
  largestDrillMm: number | null,
  matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  machine: Record<string, CalcSeed>,
): { run: CalcRun; rows: FeatureOp[] } {
  const runs = groups.map((g) => ({
    g,
    cycle: computeBoreCycle(
      operation,
      g.fromBlank
        ? Math.max(g.diameter_mm - 2 * g.fromBlank.stockMm, 0)
        : (largestDrillMm ?? 0),
      g.diameter_mm,
      g.depth_mm,
      g.count,
      matClass,
      workbook,
      calculators,
      g.occurrences,
      machine,
      g.fromBlank ?? null,
    ),
  }));
  const summed = sumRuns(
    runs.map(({ g, cycle }) => ({ label: `Ø${g.diameter_mm} mm`, run: cycle })),
    `${operation} cycle time`,
  );
  const rows: FeatureOp[] = runs
    .filter(({ cycle }) => cycle.sec != null && cycle.sec > 0)
    .map(({ g, cycle }) => ({
      name: `${operation} // Hole Ø${g.diameter_mm} mm ×${g.count}`,
      timeSec: cycle.sec!,
      featureType: 'boring',
      count: g.count,
      ...((g.occurrences ?? []).length > 0
        ? {
            featureIds: [...new Set(g.occurrences!.map((o) => o.featureId))],
            occurrenceRefs: g.occurrences!.map((o) => ({ ...o })),
          }
        : {}),
    }));
  return { run: summed, rows };
}

export { DRILL_DEPTH_TO_DIAMETER_RATIO };

type Identity =
  | Record<string, { processGroup: string; processRoute: string; operation: string }>
  | undefined;
type HoleGroup = {
  diameter_mm: number;
  count: number;
  depth_mm?: number;
  occurrences?: FeatureOccurrenceRef[];
};
type GrindingParams = {
  workSpeedMMin: number;
  roughInfeedMm: number;
  finishInfeedMm: number;
  roughAxialFeedRevMm: number;
  finishAxialFeedRevMm: number;
  dataFound: boolean;
  materialCutCode?: string;
  match?: { table: string; row: Record<string, string | number> };
};

const smallestGroup = (groups: HoleGroup[]): HoleGroup =>
  groups.reduce((a, b) => (b.diameter_mm < a.diameter_mm ? b : a), groups[0]!);

function secondaryLine(
  process: string,
  run: CalcRun,
  rate: MHRRateInput,
  batchSize: number,
  warnings: string[],
  identity: Identity,
  extraMissing: string[] = [],
  ownSetup = true,
  hostSetup?: TakeMachineSetup,
): ProcessLineCost {
  const gap = [...extraMissing, ...run.missing];
  if (gap.length > 0)
    warnings.push(`${process} not priced — missing real input: ${gap.join('; ')}.`);
  const runMin = (run.sec ?? 0) / 60;
  if (!ownSetup) {
    const setup = hostSetup?.(runMin) ?? null;
    return withRun(
      makeLine(
        process,
        setup?.cost ?? 0,
        (runMin / 60) * rate.rate,
        runMin,
        rate,
        identity,
        setup?.disclosure,
      ),
      run,
      [],
      extraMissing,
    );
  }
  const setupResolution = resolveSetupMinutes({
    process,
    machineSetupTimeHr: rate.setupTimeHr,
    machineName: rate.machineName,
  });
  if (setupResolution.warning) warnings.push(setupResolution.warning);
  const setupCost = (setupResolution.setupMin / Math.max(batchSize, 1) / 60) * rate.rate;
  const runCost = (runMin / 60) * rate.rate;
  return withRun(
    makeLine(process, setupCost, runCost, runMin, rate, identity, {
      setupTimeMin: setupResolution.setupMin,
      setupTimeSource: setupResolution.source,
    }),
    run,
    setupTraceSteps(setupResolution, rate, batchSize),
    extraMissing,
  );
}

function grindingSeeds(
  diameterMm: number,
  diameterSource: string,
  lengthMm: number | null | undefined,
  lengthSource: string,
  surfaces: number,
  lookup: LookupSeeds,
): Record<string, CalcSeed> {
  const seeds: Record<string, CalcSeed> = {
    'Grind Diameter': { value: diameterMm, source: diameterSource },
    Surfaces: { value: surfaces, source: 'CAD: surfaces to grind' },
    ...lookup.seeds,
  };
  if (lengthMm != null && lengthMm > 0)
    seeds['Grind Length'] = { value: lengthMm, source: lengthSource };
  return seeds;
}

function computeReamingLine(
  calculators: MachiningCalculators | null | undefined,
  holeGroups: HoleGroup[],
  matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined,
  rate: MHRRateInput,
  batchSize: number,
  warnings: string[],
  identity: Identity,
  hostSetup?: TakeMachineSetup,
  location?: string | null,
): ProcessLineCost {
  const g = smallestGroup(holeGroups);
  const run = workbookCycle(
    'Reaming',
    workbook,
    calculators,
    matClass,
    holeSeeds(g.diameter_mm, g.depth_mm, g.count, g.occurrences),
    spindleLimitSeed(rate, location),
  );
  const gap = run.missing;
  if (gap.length > 0)
    warnings.push(`Reaming not priced — missing real input: ${gap.join('; ')}.`);
  const min = (run.sec ?? 0) / 60;
  const setup = hostSetup?.(min) ?? null;
  return withRun(
    makeLine(
      'Reaming',
      setup?.cost ?? 0,
      (min / 60) * rate.rate,
      min,
      rate,
      identity,
      setup?.disclosure,
    ),
    run,
    [],
  );
}

function capabilityRulesOrWarn(
  input: MachiningCostInput,
  warnings: string[],
): MachiningCapabilityRules | null {
  if (input.capabilityRules) return input.capabilityRules;
  const w = `Grinding, jig boring and jig grinding not evaluated: capability reference data missing (${(input.capabilityRulesMissing ?? ['not loaded']).join('; ')}).`;
  if (!warnings.includes(w)) warnings.push(w);
  return null;
}

function computeJigBoreLine(
  calculators: MachiningCalculators | null | undefined,
  tightestToleranceMm: number | null | undefined,
  rules: MachiningCapabilityRules,
  holeGroups: HoleGroup[],
  matClass: MaterialClass,
  finishBoringTable: any[] | null | undefined,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (
    tightestToleranceMm == null ||
    tightestToleranceMm <= 0 ||
    tightestToleranceMm > rules.jigBorePositionToleranceMm
  )
    return null;
  if (holeGroups.length === 0 || !rate) return null;
  const g = smallestGroup(holeGroups);
  const seeds = {
    ...holeSeeds(g.diameter_mm, g.depth_mm, g.count, g.occurrences),
    ...jigBoringLookupSeeds(
      { matClass, finishBoringTable, capabilityRules: rules },
      { 'Hole Diameter': g.diameter_mm },
    ).seeds,
  };
  return secondaryLine(
    'Jig Boring',
    runMachiningCalculator(calculators, 'Jig Boring', seeds),
    rate,
    batchSize,
    warnings,
    identity,
  );
}

function computeDeepHoleLine(
  calculators: MachiningCalculators | null | undefined,
  processName: 'Gun Drilling' | 'Deep Bore Machine',
  candidates: DeepHoleCandidate[] | undefined,
  lookupSeeds: (diameterMm: number) => LookupSeeds,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (!candidates?.length || !rate) return null;
  const runs = candidates.map((c) => {
    const seeds = {
      ...holeSeeds(c.diameterMm, c.depthMm, c.count),
      ...lookupSeeds(c.diameterMm).seeds,
    };
    return {
      label: `Ø${c.diameterMm} mm × ${c.depthMm} mm`,
      run: runMachiningCalculator(calculators, processName, seeds),
    };
  });
  return secondaryLine(
    processName,
    sumRuns(runs, `${processName} cycle time`),
    rate,
    batchSize,
    warnings,
    identity,
  );
}

function computeCylindricalGrindingLine(
  calculators: MachiningCalculators | null | undefined,
  tightestRaMicron: number | null | undefined,
  rules: MachiningCapabilityRules,
  partDiameterMm: number,
  partDiameterSource: string,
  partLengthMm: number,
  partLengthSource: string,
  params: GrindingParams | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (
    tightestRaMicron == null ||
    tightestRaMicron <= 0 ||
    tightestRaMicron >= rules.grindingRaTriggerUm
  )
    return null;
  if (!rate) return null;
  const cam = rules.grindingCam ?? null;
  const lookup = withGrindingStock(
    grindingLookupSeeds({ matClass, grindingParams: params, capabilityRules: rules }),
    cam?.cylindricalStockMm,
    'cylindricalGrindingStock',
  );
  const run = runMachiningCalculator(
    calculators,
    'Cylindrical Grinding',
    grindingSeeds(
      partDiameterMm,
      partDiameterSource,
      partLengthMm,
      partLengthSource,
      1,
      lookup,
    ),
  );
  const calc = secondaryLine(
    'Cylindrical Grinding',
    run,
    rate,
    batchSize,
    warnings,
    identity,
  );
  return cam
    ? grindingCamLine(
        'Cylindrical Grinding',
        [traverseGroup(`Ø${partDiameterMm} mm × ${partLengthMm} mm`, run, cam)],
        calc,
        rate,
        batchSize,
        identity,
      )
    : calc;
}

function computeInternalGrindingLine(
  calculators: MachiningCalculators | null | undefined,
  tightestRaMicron: number | null | undefined,
  rules: MachiningCapabilityRules,
  holeGroups: HoleGroup[],
  params: GrindingParams | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (
    tightestRaMicron == null ||
    tightestRaMicron <= 0 ||
    tightestRaMicron >= rules.grindingRaTriggerUm
  )
    return null;
  if (holeGroups.length === 0 || !rate) return null;
  const cam = rules.grindingCam ?? null;
  const runs = holeGroups.map((g) => ({
    label: `Ø${g.diameter_mm} mm bore`,
    run: runMachiningCalculator(
      calculators,
      'Internal Grinding',
      grindingSeeds(
        g.diameter_mm,
        'CAD: bore diameter',
        g.depth_mm,
        'CAD: bore depth',
        g.count,
        withGrindingStock(
          grindingLookupSeeds(
            { matClass, internalGrindingParams: params, capabilityRules: rules },
            undefined,
            'tblInternalGrinding',
          ),
          cam?.internalStockMm,
          'internalGrindingStock',
        ),
      ),
    ),
  }));
  const calc = secondaryLine(
    'Internal Grinding',
    sumRuns(runs, 'Internal grinding cycle time'),
    rate,
    batchSize,
    warnings,
    identity,
  );
  return cam
    ? grindingCamLine(
        'Internal Grinding',
        runs.map((r) => traverseGroup(r.label, r.run, cam)),
        calc,
        rate,
        batchSize,
        identity,
      )
    : calc;
}

function computeRotaryBroachingLine(
  input: MachiningCostInput,
  machineClass: string,
  matClass: MaterialClass,
  warnings: string[],
  hostSetup?: TakeMachineSetup,
): ProcessLineCost | null {
  const polygons = input.polygons ?? [];
  for (const p of polygons.filter((x) => x.kind === 'boss')) {
    warnings.push(
      `Polygon turning (${p.sides}-sided, ${p.acrossFlatsMm} mm across flats) not priced — tblPolygonTurning gives cutter speed and feed but not the cutter-to-workpiece speed ratio a cycle time needs.`,
    );
  }
  const sockets = polygons.filter((x) => x.kind === 'socket');
  if (sockets.length === 0) return null;
  const ref = input.rotaryBroach;
  const runs = sockets.flatMap((p) => {
    const label = `${p.sides}-sided ${p.acrossFlatsMm} mm A/F socket`;
    const out: Array<{ label: string; run: CalcRun }> = [];
    const diaRatio = ref?.pilotDiameterRatio[p.sides];
    if (diaRatio == null || ref?.pilotLengthRatio == null) {
      out.push({
        label: `${label} pilot hole`,
        run: {
          sec: null,
          trace: [],
          calculatorId: null,
          calculatorVersion: null,
          lookups: {},
          missing: [
            `a pilot-hole ratio for a ${p.sides}-sided polygon (variables give hex and square only)`,
          ],
        },
      });
    } else {
      const pilot = computeDrillCycle(
        p.acrossFlatsMm * diaRatio,
        input.materialGrade,
        p.depthMm * ref.pilotLengthRatio,
        input.workbook,
        input.machiningCalculators,
        p.count,
        undefined,
        spindleLimitSeed(input.mhrRate, input.location),
      );
      out.push({
        label: `${label} pilot Ø${(p.acrossFlatsMm * diaRatio).toFixed(2)} x ${(p.depthMm * ref.pilotLengthRatio).toFixed(2)} mm`,
        run: {
          sec: pilot.sec,
          trace: pilot.trace,
          missing: pilot.missing,
          calculatorId: pilot.calculatorId,
          calculatorVersion: pilot.calculatorVersion,
          lookups: pilot.lookups,
        },
      });
    }
    const lookup = rotaryBroachingLookupSeeds(
      { matClass, rotaryBroach: ref },
      { 'Across Flats': p.acrossFlatsMm, 'Polygon Depth': p.depthMm },
    );
    const run = runMachiningCalculator(input.machiningCalculators, 'Rotary Broaching', {
      'Polygon Depth': {
        value: p.depthMm,
        source: 'CAD: polygon ring depth along its axis',
      },
      Polygons: { value: p.count, source: 'CAD: polygon sockets of this size' },
      ...lookup.seeds,
    });
    if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
    out.push({ label: `${label} broach`, run });
    return out;
  });
  return secondaryLine(
    'Rotary Broaching',
    sumRuns(runs, 'Rotary broaching cycle time'),
    { ...input.mhrRate, machineClass },
    input.batchSize,
    warnings,
    input.processIdentityByMachineClass,
    [],
    false,
    hostSetup,
  );
}

function computeSurfaceGrindingLine(
  calculators: MachiningCalculators | null | undefined,
  tightestRaMicron: number | null | undefined,
  rules: MachiningCapabilityRules,
  faces: Array<{ lengthMm: number; widthMm: number; count: number }> | undefined,
  params: SurfaceGrindingParams | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (
    tightestRaMicron == null ||
    tightestRaMicron <= 0 ||
    tightestRaMicron >= rules.grindingRaTriggerUm
  )
    return null;
  if (!faces?.length || !rate) return null;
  const cam = rules.grindingCam ?? null;
  const lookup = withGrindingStock(
    surfaceGrindingLookupSeeds({
      matClass,
      surfaceGrindingParams: params,
      capabilityRules: rules,
    }),
    cam?.surfaceStockMm,
    'surfaceGrindingStock',
  );
  const runs = faces.map((f) => {
    const run = runMachiningCalculator(calculators, 'Surface Grinding', {
      'Grind Length': { value: f.lengthMm, source: 'CAD: planar face, longest extent' },
      'Grind Width': {
        value: f.widthMm,
        source: 'CAD: planar face area / its longest extent',
      },
      Faces: { value: f.count, source: 'CAD: planar faces of this size' },
      ...lookup.seeds,
    });
    if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
    return { label: `${f.lengthMm} × ${f.widthMm} mm face`, run };
  });
  const calc = secondaryLine(
    'Surface Grinding',
    sumRuns(runs, 'Surface grinding cycle time'),
    rate,
    batchSize,
    warnings,
    identity,
  );
  return cam
    ? grindingCamLine(
        'Surface Grinding',
        runs.map((r) => surfaceGroup(r.label, r.run, cam, params?.wheelWidthMm ?? null)),
        calc,
        rate,
        batchSize,
        identity,
      )
    : calc;
}

function withGrindingStock<T extends { seeds: Record<string, CalcSeed> }>(
  lookup: T,
  stockMm: number | undefined,
  key: string,
): T {
  if (stockMm == null || !(stockMm > 0)) return lookup;
  return {
    ...lookup,
    seeds: { ...lookup.seeds, 'Grinding Allowance': variableSeed(stockMm, key) },
  };
}

interface GrindingCamGroup {
  label: string;
  run: CalcRun;
  count: number;
  eachS: number;
  steps: CalculationTraceStep[];
}

function runInputs(run: CalcRun): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of run.trace)
    if (s.kind === 'input' && typeof s.value === 'number') out[s.fieldName] = s.value;
  return out;
}

function needAll<K extends string>(
  v: Record<string, number>,
  keys: readonly K[],
): Record<K, number> | null {
  return keys.every((k) => Number.isFinite(v[k]) && v[k]! > 0)
    ? (v as Record<K, number>)
    : null;
}

const CAM_VARIABLES = "variables (migration 1246, the project's value of 2026-12-09)";

function surfaceGroup(
  label: string,
  run: CalcRun,
  cam: GrindingCamRules,
  wheelWidthMm: number | null,
): GrindingCamGroup | null {
  const v = needAll(runInputs(run), [
    'Grind Length',
    'Grind Width',
    'Faces',
    'Grinding Allowance',
    'Table Speed',
    'Rough Downfeed',
    'Finish Downfeed',
    'Crossfeed',
  ] as const);
  if (!v) return null;
  const t = surfaceGrindTime({
    lengthMm: v['Grind Length'],
    widthMm: v['Grind Width'],
    stockMm: v['Grinding Allowance'],
    roughDownfeedMm: v['Rough Downfeed'],
    finishDownfeedMm: v['Finish Downfeed'],
    crossfeedMm: v['Crossfeed'],
    tableSpeedMMin: v['Table Speed'],
    wheelWidthMm,
    overtravelMm: cam.overtravelMm,
    sparkOutPasses: cam.sparkOutPasses,
  });
  return {
    label,
    run,
    count: v['Faces'],
    eachS: t.eachS,
    steps: [
      inputStep(
        'Wheel Width',
        'mm',
        wheelWidthMm ?? 0,
        wheelWidthMm != null
          ? "tblGrinding: the wheel series' width"
          : 'tblGrinding gives none: the strokes cover the face alone',
      ),
      inputStep(
        'Overtravel',
        'mm',
        cam.overtravelMm,
        `grindingOvertravel, ${CAM_VARIABLES}`,
      ),
      inputStep(
        'Spark-out Passes',
        null,
        cam.sparkOutPasses,
        `grindingSparkOutPasses, ${CAM_VARIABLES}`,
      ),
      resultStep(
        'Rough Passes',
        null,
        t.plan.roughPasses,
        'ceil((Grinding Allowance - Finish Stock) / Rough Downfeed)',
      ),
      resultStep(
        'Finish Passes',
        null,
        t.plan.finishPasses,
        'ceil(Finish Stock / Finish Downfeed)',
      ),
      resultStep(
        'Strokes per Pass',
        null,
        t.strokes,
        'ceil((Grind Width + Wheel Width) / Crossfeed): the wheel starts and ends clear of the face',
      ),
      resultStep(
        'Stroke Time',
        's',
        t.strokeS,
        '(Grind Length + 2 x Overtravel) / Table Speed',
      ),
      resultStep(
        'Time per Face',
        's',
        t.eachS,
        '(Rough + Finish + Spark-out Passes) x Strokes per Pass x Stroke Time',
      ),
    ],
  };
}

function traverseGroup(
  label: string,
  run: CalcRun,
  cam: GrindingCamRules,
): GrindingCamGroup | null {
  const v = needAll(runInputs(run), [
    'Grind Diameter',
    'Grind Length',
    'Surfaces',
    'Grinding Allowance',
    'Work Speed',
    'Rough Infeed',
    'Finish Infeed',
    'Rough Axial Feed',
    'Finish Axial Feed',
  ] as const);
  if (!v) return null;
  const t = traverseGrindTime({
    diameterMm: v['Grind Diameter'],
    lengthMm: v['Grind Length'],
    stockMm: v['Grinding Allowance'],
    roughInfeedMm: v['Rough Infeed'],
    finishInfeedMm: v['Finish Infeed'],
    roughAxialFeedMmRev: v['Rough Axial Feed'],
    finishAxialFeedMmRev: v['Finish Axial Feed'],
    workSpeedMMin: v['Work Speed'],
    sparkOutPasses: cam.sparkOutPasses,
  });
  return {
    label,
    run,
    count: v['Surfaces'],
    eachS: t.eachS,
    steps: [
      inputStep(
        'Spark-out Passes',
        null,
        cam.sparkOutPasses,
        `grindingSparkOutPasses, ${CAM_VARIABLES}`,
      ),
      resultStep(
        'Rough Passes',
        null,
        t.plan.roughPasses,
        'ceil((Grinding Allowance - Finish Stock) / Rough Infeed)',
      ),
      resultStep(
        'Finish Passes',
        null,
        t.plan.finishPasses,
        'ceil(Finish Stock / Finish Infeed)',
      ),
      resultStep(
        'Work Speed (rpm)',
        'rpm',
        t.rpm,
        'Work Speed x 1000 / (pi x Grind Diameter)',
      ),
      resultStep(
        'Rough Pass Time',
        's',
        t.roughPassS,
        'Grind Length / (rpm x Rough Axial Feed)',
      ),
      resultStep(
        'Finish Pass Time',
        's',
        t.finishPassS,
        'Grind Length / (rpm x Finish Axial Feed)',
      ),
      resultStep(
        'Time per Surface',
        's',
        t.eachS,
        'Rough Passes x Rough Pass Time + (Finish + Spark-out Passes) x Finish Pass Time',
      ),
    ],
  };
}

function grindingCamLine(
  process: string,
  groups: ReadonlyArray<GrindingCamGroup | null>,
  calc: ProcessLineCost,
  rate: MHRRateInput,
  batchSize: number,
  identity: Identity,
): ProcessLineCost {
  if (groups.length === 0 || groups.some((g) => g == null)) return calc;
  const many = groups.length > 1;
  const lookups: CalcRun['lookups'] = {};
  const trace = groups.flatMap((g) => {
    Object.assign(lookups, g!.run.lookups);
    const at = many ? `${g!.label} ·` : '';
    return [
      ...prefixTrace(`${at}${many ? ' ' : ''}Calculator ·`.trim(), g!.run.trace),
      ...(many ? prefixTrace(at, g!.steps) : g!.steps),
      ...(many
        ? [
            resultStep(
              `${g!.label} · x ${g!.count}`,
              's',
              g!.eachS * g!.count,
              `each ${Math.round(g!.eachS)} s`,
            ),
          ]
        : []),
    ];
  });
  const totalS = groups.reduce((s, g) => s + g!.eachS * g!.count, 0);
  trace.push(
    resultStep(
      `${process} cycle time`,
      's',
      totalS,
      "The grinder's passes, strokes and spark-out for every surface",
    ),
  );
  const line = secondaryLine(
    process,
    {
      sec: totalS,
      trace,
      missing: [],
      calculatorId: null,
      calculatorVersion: null,
      lookups,
    },
    rate,
    batchSize,
    [],
    identity,
  );
  return {
    ...line,
    camTime: {
      source: 'generated',
      programs: [],
      machineName: rate.machineName ?? null,
      operations: groups.map((g) => ({
        name: g!.label,
        program: process,
        timeSec: g!.eachS * g!.count,
        holes: 0,
      })),
      calculatorMin: calc.cycleTimeMin > 0 ? calc.cycleTimeMin : null,
      unreachedPct: 0,
    },
  };
}

function computeJigGrindLine(
  calculators: MachiningCalculators | null | undefined,
  rules: MachiningCapabilityRules,
  holeGroups: HoleGroup[],
  params: GrindingParams | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (holeGroups.length === 0 || !rate) return null;
  const g = smallestGroup(holeGroups);
  const seeds = grindingSeeds(
    g.diameter_mm,
    'CAD: bore diameter',
    g.depth_mm,
    'CAD: bore depth',
    g.count,
    grindingLookupSeeds(
      { matClass, internalGrindingParams: params, capabilityRules: rules },
      'jig_grind',
      'tblInternalGrinding',
    ),
  );
  return secondaryLine(
    'Jig Grind',
    runMachiningCalculator(calculators, 'Jig Grind', seeds),
    rate,
    batchSize,
    warnings,
    identity,
  );
}

function computeKeywayBroachingLine(
  calculators: MachiningCalculators | null | undefined,
  candidates:
    | Array<{ lengthMm: number; widthMm: number; depthMm: number; count: number }>
    | undefined,
  keywayBroach: KeywayBroachReference | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (!candidates?.length || !rate) return null;
  const runs = candidates.map((c) => {
    const seeds: Record<string, CalcSeed> = {
      'Keyway Length': { value: c.lengthMm, source: 'CAD: keyway length' },
      'Keyway Width': { value: c.widthMm, source: 'CAD: keyway width' },
      Keyways: { value: c.count, source: 'CAD: keyways of this size' },
    };
    const lookup = keywayBroachingLookupSeeds(
      { matClass, keywayBroach },
      { 'Keyway Width': c.widthMm, 'Keyway Length': c.lengthMm },
    );
    const run = runMachiningCalculator(calculators, 'Keyway Broaching', {
      ...seeds,
      ...lookup.seeds,
    });
    if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
    return { label: `${c.lengthMm} × ${c.widthMm} mm keyway`, run };
  });
  return secondaryLine(
    'Keyway Broaching',
    sumRuns(runs, 'Keyway broaching cycle time'),
    rate,
    batchSize,
    warnings,
    identity,
  );
}

function computeWireEdmLine(
  calculators: MachiningCalculators | null | undefined,
  candidates:
    | {
        lengthMm: number;
        widthMm?: number | null;
        thicknessMm?: number | null;
        opening?: string | null;
        count: number;
        occurrences?: FeatureOccurrenceRef[];
      }[]
    | undefined,
  params:
    | {
        roughFeedRateMmPerMin: number;
        finishFeedRateMmPerMin: number;
        dataFound: boolean;
        materialCutCode?: string;
      }
    | null
    | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
  raUm?: number | null,
  recorded: RecordedWire | null = null,
): ProcessLineCost | null {
  if (!candidates?.length || !rate) return null;
  const calculatorLine = computeWireEdmCalculatorLine(
    calculators,
    candidates,
    params,
    matClass,
    rate,
    batchSize,
    warnings,
    identity,
  );
  const tech = rate.wireEdmTech ?? null;
  const known = candidates.every((c) => c.thicknessMm != null && c.thicknessMm > 0);
  if (!tech || !known) {
    if (!tech)
      warnings.push(
        `Wire EDM: ${rate.machineName ?? 'the machine'} has no technology table (HR Rates, wire_edm_tech): timed by the calculator.`,
      );
    else
      warnings.push(
        'Wire EDM: a slot does not state the wall it goes through: timed by the calculator.',
      );
    return calculatorLine;
  }
  const time = wireEdmTime(
    candidates.map((c) => ({
      label: `${c.lengthMm} mm slot${c.widthMm != null ? ` x ${c.widthMm} mm` : ''} through ${c.thicknessMm} mm`,
      lengthMm: c.lengthMm,
      widthMm: c.widthMm ?? null,
      thicknessMm: c.thicknessMm!,
      opening: c.opening ?? null,
      count: c.count,
    })),
    raUm,
    tech,
  );
  const what = `${rate.machineName ?? 'the wire EDM'}'s technology table (${tech.source}; ${tech.material}, ${tech.wire})`;
  if (
    matClass !== 'tool_steel' &&
    matClass !== 'mild_steel' &&
    matClass !== 'stainless'
  ) {
    warnings.push(
      `Wire EDM: timed on ${what}; the part is ${matClass.replace(/_/g, ' ')}, for which no published rate is on file.`,
    );
  }
  const steps: CalculationTraceStep[] = [
    inputStep('Cuts', null, time.cuts, time.cutsWhy),
    ...time.groups.flatMap((g) => [
      inputStep(`${g.label}: cut path`, 'mm', g.pathMm, `CAD: ${g.how}`),
      inputStep(
        `${g.label}: area rate at ${g.thicknessMm} mm`,
        'mm²/min',
        g.areaRate,
        what,
      ),
      resultStep(
        `${g.label}: rough cut`,
        's',
        g.roughS,
        'cut path x thickness / area rate',
      ),
      ...g.skimS.map((s, k) =>
        resultStep(
          `${g.label}: skim ${k + 1}`,
          's',
          s,
          `cut path / (rough feed x ${tech.skimFeedRatio[Math.min(k, tech.skimFeedRatio.length - 1)]}) (${what})`,
        ),
      ),
      ...(g.threadingS > 0
        ? [
            inputStep(
              `${g.label}: wire threading`,
              's',
              g.threadingS,
              `a closed slot: a start hole, the wire threaded (${what})`,
            ),
          ]
        : []),
      resultStep(
        `${g.label}: x ${g.count}`,
        's',
        g.eachS * g.count,
        `each ${Math.round(g.eachS)} s, ${g.count} slot${g.count === 1 ? '' : 's'}`,
      ),
    ]),
    ...(time.partThreadingS > 0
      ? [
          inputStep(
            'Wire threading, once for the part',
            's',
            time.partThreadingS,
            `every slot is open at an edge: the wire is threaded once (${what})`,
          ),
        ]
      : []),
  ];
  const tableResult = resultStep(
    'Wire EDM cycle time',
    's',
    time.totalS,
    "The slots' cuts, skims and threading",
  );
  const plan = wirePlanOf(
    time.groups,
    candidates.map((c) => c.occurrences),
    {
      machineName: rate.machineName ?? null,
      wire: tech.wire,
      threadingS: tech.threadingS,
    },
  );
  const operations: NonNullable<ProcessLineCost['camTime']>['operations'] = [];
  const recordedSteps: CalculationTraceStep[] = [];
  let totalS = 0;
  let recordedSlots = 0;
  let written = 0;
  time.groups.forEach((g, i) => {
    const slots = plan.slots.filter((slot) =>
      candidates[i]?.occurrences?.some(
        (o) => wireSlotKey(o.featureId, o.occurrenceIndex) === slot.key,
      ),
    );
    for (const slot of slots) {
      const kept = recorded?.slots.get(slot.key);
      if (kept) written += 1;
      if (kept && sameWireSlot(kept, slot)) {
        recordedSlots += 1;
        totalS += kept.totalS;
        operations.push({
          name: g.label,
          program: kept.program,
          place: kept.place,
          timeSec: kept.totalS,
          holes: 0,
        });
        recordedSteps.push(
          inputStep(
            `${g.label}: recorded outline`,
            'mm',
            kept.pathMm,
            `the wire EDM program ${kept.program}: the slot's own walls cut across the wire`,
          ),
          inputStep(
            `${g.label}: recorded cutting`,
            's',
            kept.cuttingS,
            `its ${String(kept.passes.length)} pass${kept.passes.length === 1 ? '' : 'es'} with their leads, at ${kept.passes.map((p) => `${String(p.feedMmMin)} mm/min`).join(', ')}`,
          ),
          ...(kept.threadS > 0
            ? [
                inputStep(
                  `${g.label}: recorded wire threading`,
                  's',
                  kept.threadS,
                  `the wire threaded for this slot (${what})`,
                ),
              ]
            : []),
          ...(kept.rapidS > 0
            ? [
                inputStep(
                  `${g.label}: recorded positioning`,
                  's',
                  kept.rapidS,
                  "the move to the slot, at the machine's rapid",
                ),
              ]
            : []),
        );
      } else {
        totalS += g.eachS;
        operations.push({
          name: g.label,
          program: 'wire EDM',
          timeSec: g.eachS,
          holes: 0,
        });
        const why = recorded?.notGenerated.get(slot.key);
        if (why)
          warnings.push(
            `Wire EDM: no path is recorded for ${g.label}: ${why}. It is timed on the length its feature states.`,
          );
      }
    }
    const unplaced = Math.max(g.count - slots.length, 0);
    if (unplaced > 0) {
      totalS += g.eachS * unplaced;
      operations.push({
        name: g.label,
        program: 'wire EDM',
        timeSec: g.eachS * unplaced,
        holes: 0,
      });
    }
  });
  if (recordedSlots === 0) totalS += time.partThreadingS;
  if (recordedSlots === 0) steps.push(tableResult);
  if (recordedSlots > 0) {
    steps.push(
      resultStep(
        'By the technology table, on the lengths the features state',
        's',
        time.totalS,
        'the cuts, skims and threading above: what the recorded program is compared with',
      ),
      ...recordedSteps,
      resultStep(
        'Wire EDM cycle time',
        's',
        totalS,
        recordedSlots === plan.slots.length && operations.length === recordedSlots
          ? "The recorded program's moves: each slot's cutting, wire threading and positioning"
          : "The recorded program's moves for the slots it cuts, the technology table's time for the others",
      ),
    );
  } else if (written > 0) {
    warnings.push(
      'Wire EDM: the recorded program was written for other feeds or another wall (another machine or finish): its time is not used until the program is written again.',
    );
  }
  const camRun = {
    sec: totalS,
    trace: steps,
    missing: [],
    calculatorId: null,
    calculatorVersion: null,
    lookups: {},
  };
  const line = secondaryLine('Wire EDM', camRun, rate, batchSize, warnings, identity);
  const calculatorMin = calculatorLine?.cycleTimeMin ?? 0;
  const camLine: ProcessLineCost = {
    ...line,
    camTime: {
      source: 'generated',
      programs:
        recordedSlots > 0
          ? [
              ...new Set(
                operations.flatMap((o) => (o.place !== undefined ? [o.program] : [])),
              ),
            ]
          : [],
      machineName: rate.machineName ?? null,
      operations,
      calculatorMin: calculatorMin > 0 ? calculatorMin : null,
      unreachedPct: 0,
    },
    ...(plan.slots.length > 0 ? { wirePlan: plan } : {}),
  };
  const rows: FeatureOp[] = candidates.flatMap((c, i) =>
    c.occurrences?.length
      ? [
          {
            name: `Wire EDM // ${time.groups[i]!.label} ×${c.count}`,
            timeSec: time.groups[i]!.eachS * c.count,
            featureType: 'wire_edm',
            count: c.count,
            featureIds: [...new Set(c.occurrences.map((o) => o.featureId))],
            occurrenceRefs: c.occurrences.map((o) => ({ ...o })),
          },
        ]
      : [],
  );
  return rows.length > 0 ? withFeatureGroups(camLine, rows) : camLine;
}

function computeWireEdmCalculatorLine(
  calculators: MachiningCalculators | null | undefined,
  candidates: { lengthMm: number; count: number; occurrences?: FeatureOccurrenceRef[] }[],
  params:
    | {
        roughFeedRateMmPerMin: number;
        finishFeedRateMmPerMin: number;
        dataFound: boolean;
        materialCutCode?: string;
      }
    | null
    | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  const runs = candidates.map((c) => {
    const seeds: Record<string, CalcSeed> = {
      'Cut Length': { value: c.lengthMm, source: 'CAD: slot cut path length' },
      Cuts: { value: c.count, source: 'CAD: slots of this length' },
      ...wireEdmLookupSeeds({ matClass, wireEdmParams: params }).seeds,
    };
    return {
      label: `${c.lengthMm} mm cut`,
      run: runMachiningCalculator(calculators, 'Wire EDM', seeds),
      candidate: c,
    };
  });
  const line = secondaryLine(
    'Wire EDM',
    sumRuns(runs, 'Wire EDM cycle time'),
    rate,
    batchSize,
    warnings,
    identity,
  );
  const rows: FeatureOp[] = runs.flatMap(({ label, run, candidate }) =>
    candidate.occurrences?.length
      ? [
          {
            name: `Wire EDM // ${label} ×${candidate.count}`,
            timeSec: run.sec ?? 0,
            featureType: 'wire_edm',
            count: candidate.count,
            featureIds: [...new Set(candidate.occurrences.map((o) => o.featureId))],
            occurrenceRefs: candidate.occurrences.map((o) => ({ ...o })),
          },
        ]
      : [],
  );
  return rows.length > 0 ? withFeatureGroups(line, rows) : line;
}

const SETUP_COUNT: Record<string, number> = {
  '3_axis_mill': 3,
  '4_axis_mill': 2,
  '5_axis_mill': 1,
  '2_axis_lathe': 2,
  '3_axis_lathe': 2,
  '2_axis_bar_feed_lathe_with_sub_spindle': 1,
  '3_axis_bar_feed_lathe_with_sub_spindle': 1,
  machining_millturn: 1,
  simultaneous_turning: 1,
};

const MACHINE_ENVELOPE: Record<
  string,
  { l: number; w: number; h: number; maxWeightKg: number }
> = {
  '3_axis_mill': { l: 600, w: 400, h: 400, maxWeightKg: 500 },
  '4_axis_mill': { l: 500, w: 400, h: 400, maxWeightKg: 400 },
  '5_axis_mill': { l: 400, w: 400, h: 400, maxWeightKg: 300 },
  '2_axis_lathe': { l: 600, w: 300, h: 300, maxWeightKg: 200 },
  '3_axis_lathe': { l: 600, w: 300, h: 300, maxWeightKg: 200 },
  '2_axis_bar_feed_lathe_with_sub_spindle': { l: 500, w: 250, h: 250, maxWeightKg: 150 },
  '3_axis_bar_feed_lathe_with_sub_spindle': { l: 500, w: 250, h: 250, maxWeightKg: 150 },
  machining_millturn: { l: 600, w: 350, h: 350, maxWeightKg: 300 },
  simultaneous_turning: { l: 70, w: 22, h: 22, maxWeightKg: 150 },
};

function r1(n: number): number {
  return Math.round(n * 10) / 10;
}
function r2(n: number): number {
  return Math.round(n * 100) / 100;
}
function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function resolveOperationName(
  machineClass: string,
  candidateName: string,
  realOperationCategories: Record<string, string[]> | null | undefined,
  warnings: string[],
): string {
  const realNames = realOperationCategories?.[machineClass];
  if (!realNames || realNames.length === 0) return candidateName;
  const match = realNames.find((n) => n === candidateName);
  if (match) return match;
  warnings.push(
    `"${candidateName}" has no matching real operation_category on file for machine class "${machineClass}" in process_taxonomy_operations — showing this engine's own name, not database-confirmed.`,
  );
  return candidateName;
}

function sidesToCut(
  input: MachiningCostInput,
): { approaches: readonly SetupApproach[]; from: 'cam' | 'features' } | null {
  if (input.cam?.approaches.length)
    return { approaches: input.cam.approaches, from: 'cam' };
  return input.partSetup?.approaches?.length
    ? { approaches: input.partSetup.approaches, from: 'features' }
    : null;
}

function millSetupPlan(
  input: MachiningCostInput,
  rate: MHRRateInput,
): { plan: SetupPlan; sides: NonNullable<ReturnType<typeof sidesToCut>> } | null {
  const sides = sidesToCut(input);
  const plan = sides
    ? planSetups(
        sides.approaches,
        rate.machineClass,
        input.partSetup?.angleToleranceDeg ?? 0,
        { maxTiltDeg: rate.maxTiltDeg },
      )
    : null;
  return sides && plan ? { plan, sides } : null;
}

function setupPlanOf(
  planned: NonNullable<ReturnType<typeof millSetupPlan>>,
  rate: MHRRateInput,
): MachineSetupPlan {
  const { plan, sides } = planned;
  const programOf = (at: number): string | null =>
    (sides.approaches[at] as { program?: string } | undefined)?.program ?? null;
  return {
    from: sides.from,
    setups: plan.setups.map((s) => ({
      sides: s.planes.length,
      oblique: s.oblique,
      programs: s.planes.map(programOf).filter((name): name is string => name !== null),
    })),
    basis: plan.basis,
    assumed: plan.assumed,
    maxTiltDeg: rate.maxTiltDeg ?? null,
  };
}

const clampingsOf = (plan: SetupPlan): MillClampings => ({
  clampings: plan.setups.length,
  basis: plan.assumed ? `${plan.basis} (${plan.assumed})` : plan.basis,
});

export interface ComponentLoadRow {
  equipment: string;
  weight_kg: number | string;
  part_max_dimension_mm: number | string;
  load_time_s: number | string;
}

export function componentLoadRow(
  rows: readonly any[] | null | undefined,
  weightKg: number,
  maxDimMm: number,
): any | null {
  return (
    [...(rows ?? [])]
      .filter(
        (r) =>
          Number(r.weight_kg) >= weightKg && Number(r.part_max_dimension_mm) >= maxDimMm,
      )
      .sort(
        (a, b) =>
          Number(a.weight_kg) - Number(b.weight_kg) ||
          Number(a.part_max_dimension_mm) - Number(b.part_max_dimension_mm),
      )[0] ?? null
  );
}

function partSetupSteps(
  setups: CalcSeed,
  handling: CalcSeed | null,
  each: readonly { name: string; seed: CalcSeed | null }[],
  sized: string | null,
): { steps: CalculationTraceStep[]; sec: number | null; missing: string[] } {
  const counted = seedStep('Setups', null, setups);
  const parts = [{ name: 'Handling Time', seed: handling }, ...each];
  const missing = parts.flatMap((p) => (p.seed ? [] : [p.name]));
  if (missing.length > 0 || !(setups.value > 0))
    return { steps: [counted], sec: null, missing };
  const average = parts.reduce((sum, p) => sum + (p.seed?.value ?? 0), 0);
  const sec = setups.value * average;
  const basis = `${sized ?? "The piece's weight and size"}: one handling of the piece, and clamping it, unclamping it and blowing the workholder down, each setup`;
  return {
    sec,
    missing,
    steps: [
      counted,
      inputStep(
        'Average Time per Setup',
        's',
        average,
        basis,
        calculationRef('Average Time per Setup', [
          ...parts.flatMap((p) => (p.seed ? [seedStep(p.name, 's', p.seed)] : [])),
          resultStep(
            'Average Time per Setup',
            's',
            average,
            parts.map((p) => `{${p.name}}`).join(' + '),
          ),
        ]),
      ),
      traceCalc('Cycle Time', sec, 's', '{Setups} * {Average Time per Setup}'),
    ],
  };
}

function computePartSetupLine(
  input: MachiningCostInput,
  rate: MHRRateInput,
  stockWeightKg: number,
  warnings: string[],
  hostSetup: TakeMachineSetup,
  clamp: MillClampings | null = null,
): ProcessLineCost | null {
  const ps = input.partSetup;
  if (!ps) return null;
  const sides = sidesToCut(input);
  const maxDim = Math.max(input.maxLength, input.maxWidth, input.maxHeight);
  const row =
    stockWeightKg > 0 && maxDim > 0
      ? componentLoadRow(ps.loadTable, stockWeightKg, maxDim)
      : null;
  let sized: string | null = null;
  const setupsRef = (value: number, why: string): SourceRef =>
    calculationRef('Setups', [
      inputStep(
        'Feature tool axes',
        null,
        why,
        "CAD: the tool axes of the part's machined features (setup-axis-rule.ts)",
      ),
      resultStep(
        'Setups',
        null,
        value,
        'One setup per side the tool axes need, at least one',
      ),
    ]);
  const clampingsRef = (found: MillClampings): SourceRef =>
    calculationRef('Setups', [
      inputStep(
        'Sides to cut',
        null,
        sides?.approaches.length ?? found.clampings,
        sides?.from === 'cam'
          ? "CAM: the side each of the part's generated programs is cut from"
          : "CAD: the approach directions of the part's machined features given to this machine (setup-axis-rule.ts)",
      ),
      resultStep('Setups', null, found.clampings, found.basis),
    ]);
  const setups: CalcSeed = clamp
    ? {
        value: clamp.clampings,
        source: `${sides?.from === 'cam' ? 'CAM programs' : 'CAD'} and the machine's axes: ${clamp.basis}`,
        ref: clampingsRef(clamp),
      }
    : ps.setups != null && ps.setups > 0
      ? {
          value: ps.setups,
          source: 'CAD: setups the feature tool axes need',
          ref: setupsRef(
            ps.setups,
            `${ps.setups} side${ps.setups === 1 ? '' : 's'} to cut`,
          ),
        }
      : {
          value: 1,
          source: 'Assumption: one setup (the CAD analysis carries no feature tool axes)',
          ref: setupsRef(
            1,
            'none on the analysis (re-analyse the part for its tool axes)',
          ),
        };
  let handling: CalcSeed | null = null;
  if (row) {
    const key = {
      equipment: row.equipment,
      weight_kg: row.weight_kg,
      part_max_dimension_mm: row.part_max_dimension_mm,
    };
    sized = `A ${r3(stockWeightKg)} kg, ${r2(maxDim)} mm piece is handled ${row.equipment === 'None' ? 'by hand' : `with ${row.equipment}`} (componentLoadTime: up to ${row.weight_kg} kg and ${row.part_max_dimension_mm} mm)`;
    handling = {
      value: Number(row.load_time_s),
      lookup: true,
      match: { table: 'componentLoadTime', row: key },
      source: `componentLoadTime: ${row.equipment === 'None' ? 'by hand' : row.equipment}, up to ${row.weight_kg} kg and ${row.part_max_dimension_mm} mm (stock ${r3(stockWeightKg)} kg, ${r2(maxDim)} mm)`,
      ref: {
        kind: 'lookup',
        domain: MACHINING_REFERENCE_DOMAIN,
        table: 'componentLoadTime',
        column: 'load_time_s',
        row: key,
      },
    };
  }
  const variable = (value: number | null | undefined, key: string): CalcSeed | null =>
    value != null ? variableSeed(value, key) : null;
  const each = [
    { name: 'Clamping Time', seed: variable(ps.clampingSec, 'clampingTime') },
    { name: 'Unclamping Time', seed: variable(ps.unclampingSec, 'unclampingTime') },
    { name: 'Blow-down Time', seed: variable(ps.blowDownSec, 'workHolderBlowDownTime') },
  ];
  const stated = partSetupSteps(setups, handling, each, sized);
  const missing = stated.missing.map((name) =>
    name === 'Handling Time'
      ? `a componentLoadTime row for a ${r3(stockWeightKg)} kg, ${r2(maxDim)} mm part`
      : `${name} (machining variables)`,
  );
  if (missing.length > 0)
    warnings.push(`Part Setup not priced — missing real input: ${missing.join('; ')}.`);
  const runMin = (stated.sec ?? 0) / 60;
  const setup = hostSetup(runMin);
  const line = withTrace(
    makeLine(
      'Part Setup',
      setup?.cost ?? 0,
      (runMin / 60) * rate.rate,
      runMin,
      { ...rate, hostMachineClass: rate.hostMachineClass ?? rate.machineClass },
      input.processIdentityByMachineClass,
      setup?.disclosure,
    ),
    stated.steps,
    missing,
  );
  if (line.confidence === 'verified' && /^Assumption/.test(setups.source))
    line.confidence = 'derived';
  const read = [{ name: 'Handling Time', seed: handling }, ...each].flatMap((p) =>
    p.seed?.match ? [[p.name, p.seed.match] as const] : [],
  );
  if (read.length > 0) line.lookupMatches = Object.fromEntries(read);
  return { ...line, actsOnWholePart: true };
}

function computeDeburringLine(
  input: MachiningCostInput,
  deburrRate: MHRRateInput,
  matClass: MaterialClass,
  warnings: string[],
): ProcessLineCost | null {
  const seeds: Record<string, CalcSeed> = {};
  const edgeFaces = input.sharpEdgeFaceIds?.length ? [...input.sharpEdgeFaceIds] : null;
  const onModel = edgeFaces
    ? { ref: { kind: 'faces' as const, label: 'sharp edges', faceIds: edgeFaces } }
    : {};
  const d = input.deburr ?? null;
  let travelled: number | null = null;
  if (input.burrEdges) {
    const edges = burrEdgeLength(input.burrEdges, d?.angleCutOffDeg ?? null);
    travelled = edges.deburredMm;
    const left = [
      edges.insideMm > 0 ? `${String(r1(edges.insideMm))} mm of inside corners` : null,
      edges.bluntMm > 0
        ? `${String(r1(edges.bluntMm))} mm of edges blunter than ${String(d?.angleCutOffDeg ?? '?')}°`
        : null,
    ].filter((x): x is string => x !== null);
    if (travelled > 0) {
      seeds['Burr Edge Length'] = {
        value: travelled,
        ...onModel,
        source:
          `CAD: outside edges${d?.angleCutOffDeg != null ? ` whose faces meet at up to ${String(d.angleCutOffDeg)}° (variables: deburrEdgeAngleCutOff)` : ''}` +
          (left.length ? `; ${left.join(' and ')} carry no burr` : ''),
      };
    }
  } else if (input.sharpEdgeLengthMm != null && input.sharpEdgeLengthMm > 0) {
    travelled = input.sharpEdgeLengthMm;
    seeds['Burr Edge Length'] = {
      value: travelled,
      ...onModel,
      source:
        'CAD: every sharp edge, inside corners included (analysed before outside edges were measured apart: analyse the part again)',
    };
  }
  if (seeds['Burr Edge Length']) seeds['Sharp Edge Length'] = seeds['Burr Edge Length'];
  Object.assign(
    seeds,
    deburringLookupSeeds({
      matClass,
      deburrParams:
        input.deburrLinearSpeedMmPerSec != null
          ? {
              linearSpeedMmPerSec: input.deburrLinearSpeedMmPerSec,
              dataFound: true,
              match: input.deburrMatch ?? undefined,
            }
          : null,
    }).seeds,
  );
  if (d?.passes != null)
    seeds.Passes = variableSeed(d.passes, 'defaultNumDeburrPassesEdge');
  if (d?.setups != null)
    seeds['Deburr Setups'] = variableSeed(d.setups, 'defaultNumberDeburrSetups');
  const maxDim = Math.max(input.maxLength, input.maxWidth, input.maxHeight);
  const row = (
    input.finishedWeightKg > 0 && maxDim > 0
      ? componentLoadRow(d?.loadTable, input.finishedWeightKg, maxDim)
      : null
  ) as ComponentLoadRow | null;
  if (row) {
    const key = {
      equipment: row.equipment,
      weight_kg: Number(row.weight_kg),
      part_max_dimension_mm: Number(row.part_max_dimension_mm),
    };
    seeds['Handling Time'] = {
      value: Number(row.load_time_s),
      lookup: true,
      match: { table: 'componentLoadTime', row: key },
      source: `componentLoadTime: ${row.equipment === 'None' ? 'by hand' : row.equipment}, up to ${String(key.weight_kg)} kg and ${String(key.part_max_dimension_mm)} mm (part ${String(r3(input.finishedWeightKg))} kg, ${String(r2(maxDim))} mm)`,
      ref: {
        kind: 'lookup',
        domain: MACHINING_REFERENCE_DOMAIN,
        table: 'componentLoadTime',
        column: 'load_time_s',
        row: key,
      },
    };
  }
  const run = runMachiningCalculator(input.machiningCalculators, 'Deburring', seeds);
  const needed: readonly (readonly [string, string])[] = [
    ['Burr Edge Length', 'CAD sharp-edge length (re-run CAD analysis to measure it)'],
    ['Edge Speed', `tblDeburring edge speed for ${matClass}`],
    [
      'Handling Time',
      `a componentLoadTime row for a ${String(r3(input.finishedWeightKg))} kg, ${String(r2(maxDim))} mm part`,
    ],
    ['Passes', 'variable defaultNumDeburrPassesEdge'],
    ['Deburr Setups', 'variable defaultNumberDeburrSetups'],
  ];
  const why = needed.filter(([field]) => !(field in seeds)).map(([, named]) => named);
  const missing = run.sec == null ? (why.length ? why : run.missing) : [];
  if (missing.length > 0)
    warnings.push(`Deburring not priced — missing real input: ${missing.join('; ')}.`);
  const min = (run.sec ?? 0) / 60;
  const setup = resolveSetupMinutes({
    process: 'Deburring',
    machineSetupTimeHr: deburrRate.setupTimeHr,
    machineName: deburrRate.machineName,
  });
  if (setup.warning) warnings.push(setup.warning);
  const setupCost =
    ((setup.setupMin / 60) * deburrRate.rate) / Math.max(input.batchSize, 1);
  const line = withRun(
    makeLine(
      'Deburring',
      setupCost,
      (min / 60) * deburrRate.rate,
      min,
      deburrRate,
      input.processIdentityByMachineClass,
      { setupTimeMin: setup.setupMin, setupTimeSource: setup.source },
    ),
    { ...run, missing },
    setup.setupMin > 0
      ? setupTraceSteps(setup, deburrRate, input.batchSize, input.location)
      : [],
  );
  return run.sec != null && travelled != null && travelled > 0
    ? withFeatureGroups(line, [
        {
          name: `Burr edges (${String(Math.round(travelled))} mm)`,
          timeSec: run.sec,
          featureType: 'deburring',
          count: 1,
          ...(edgeFaces ? { faceIds: edgeFaces } : {}),
        },
      ])
    : line;
}

const EMPTY_RUN: CalcRun = {
  sec: null,
  trace: [],
  missing: [],
  calculatorId: null,
  calculatorVersion: null,
  lookups: {},
};

type LineRun = Pick<
  CalcRun,
  'trace' | 'missing' | 'calculatorId' | 'calculatorVersion'
> & { lookups?: CalcRun['lookups'] };

function withRun(
  line: ProcessLineCost,
  run: LineRun,
  extraTrace: CalculationTraceStep[] = [],
  extraMissing: string[] = [],
): ProcessLineCost {
  const out = withTrace(
    line,
    [...run.trace, ...extraTrace],
    [...run.missing, ...extraMissing],
  );
  if (run.calculatorId) {
    out.calculatorId = run.calculatorId;
    out.calculatorVersion = run.calculatorVersion ?? 1;
  }
  if (run.lookups && Object.keys(run.lookups).length > 0) out.lookupMatches = run.lookups;
  return out;
}

export function machineRecordId(rate: MHRRateInput): string | null {
  return rate.selection?.balanced?.candidate?.machineId ?? rate.mhrRecordId ?? null;
}

function withFeatureGroups(
  line: ProcessLineCost,
  groups: readonly FeatureOp[],
): ProcessLineCost {
  return groups.length > 0
    ? { ...line, featureBreakdown: [...(line.featureBreakdown ?? []), ...groups] }
    : line;
}

function turnedCylinderSeeds(cylinder: TurnedCylinder): Record<string, CalcSeed> {
  const faceIds = cylinder.ring?.faceIds ?? [];
  const ref: SourceRef =
    faceIds.length > 0
      ? { kind: 'faces', label: cylinder.label, faceIds: [...faceIds] }
      : calculationRef(cylinder.label, [
          inputStep(
            'Turned Diameter',
            'mm',
            cylinder.diameterMm,
            cylinder.diameterSource,
          ),
          inputStep('Turned Length', 'mm', cylinder.lengthMm, cylinder.lengthSource),
        ]);
  return {
    'Turned Diameter': {
      value: cylinder.diameterMm,
      source: cylinder.diameterSource,
      ref,
    },
    'Turned Length': { value: cylinder.lengthMm, source: cylinder.lengthSource, ref },
  };
}

function approachSeed(
  calculators: MachiningCalculators | null | undefined,
  operation: string,
): Record<string, CalcSeed> {
  const seed = calculatorDefaultSeed(calculators, operation, 'Approach Length');
  return seed && seed.value > 0 ? { 'Approach Length': seed } : {};
}

export interface MachiningWorkbookInput {
  tables: Record<string, any[] | null | undefined>;
  inrToLocal: number | null;
  inrToUsd: number | null;
}

export function moneyIn(code: string, value: number): string {
  const symbol = CURRENCY_SYMBOLS[code] ?? `${code} `;
  const places = Math.abs(value) < 1 ? 4 : 2;
  return `${symbol}${value.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })}`;
}

export function workbookSeeds(
  workbook: MachiningWorkbookInput | null | undefined,
  operation: string,
  machineClass: string | null,
  matClass: MaterialClass,
  seeds: Record<string, CalcSeed | undefined>,
): LookupSeeds {
  const calc = loadMachiningCalculatorSpec().calculators.find(
    (c) =>
      c.operation === operation &&
      (machineClass == null || c.machineClasses.includes(machineClass)),
  );
  const fields = (calc?.fields ?? []).filter(isWorkbookField);
  if (fields.length === 0) return { seeds: {}, missing: [] };
  const keys: Record<string, number> = {};
  for (const f of calc!.fields)
    if (typeof f.default === 'number') keys[f.name] = f.default;
  for (const [name, s] of Object.entries(seeds)) if (s) keys[name] = s.value;
  return specLookupSeeds(
    fields,
    { matClass, tables: workbook?.tables ?? {}, variables: {}, cutCode: null },
    keys,
  );
}

export interface SpindleMachine {
  id: string | null;
  name: string | null;
  machineClass: string;
  maxSpindleRpm: number | null;
  liveToolingMaxRpm: number | null;
}

export const spindleColumn = (liveTool: boolean) =>
  liveTool ? 'specs.live_tooling_speed_rpm' : 'specs.spindle_speed_rpm';

export function machineSpindleSeed(
  machine: SpindleMachine,
  location: string | null | undefined,
  liveTool = false,
): Record<string, CalcSeed> {
  const value = liveTool ? machine.liveToolingMaxRpm : machine.maxSpindleRpm;
  if (value == null) return {};
  const column = spindleColumn(liveTool);
  return {
    'Max Spindle Speed': {
      value,
      source: `Machine: ${machine.name ?? 'selected machine'} ${column} (mhr_records)`,
      ...(machine.id
        ? {
            ref: {
              kind: 'machine' as const,
              machineId: machine.id,
              machineName: machine.name ?? '',
              machineClass: machine.machineClass,
              location: location ?? null,
              column,
            },
          }
        : {}),
    },
  };
}

export function spindleLimitSeed(
  rate: MHRRateInput,
  location: string | null | undefined,
  liveTool = false,
): Record<string, CalcSeed> {
  return machineSpindleSeed(
    {
      id: machineRecordId(rate),
      name: rate.machineName ?? null,
      machineClass: rate.machineClass,
      maxSpindleRpm: rate.maxSpindleRpm ?? null,
      liveToolingMaxRpm: rate.liveToolingMaxRpm ?? null,
    },
    location,
    liveTool,
  );
}

export interface MachiningWorkholdingInput {
  reference: WorkholdingReference;
  nearNet?: 'casting' | 'forging' | 'pressing' | null;
  thinWall?: boolean | null;
  cutCodeFamily?: number | null;
  tooling?: {
    location: string;
    prices: readonly WorkholdingItemPrice[];
    shop: WorkholdingShop;
    inrToUsd: number | null;
    amortizationParts: number | null;
  } | null;
}

export function workholdingCutTimer(
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  machine: Record<string, CalcSeed> = {},
): WorkholdingCutTimer {
  return (operation, material, seeds) => {
    const cycle = workbookCycle(
      operation,
      workbook,
      calculators,
      detectMaterialClass(material),
      { ...seeds, ...approachSeed(calculators, operation) },
      machine,
    );
    return { sec: cycle.sec, missing: cycle.missing };
  };
}

function workholdingOf(
  input: MachiningCostInput,
  machineClass: string,
  rate: MHRRateInput,
  setups: number | null | undefined,
  turned: { diameterMm: number; lengthMm: number; throughBoreMm?: number | null } | null,
): {
  machiningWorkholding?: WorkholdingSelection;
  machiningTooling?: MachiningWorkholdingItem[];
} {
  const w = input.workholding;
  if (!w) return {};
  const blank = input.blankResult;
  const box = [input.maxLength, input.maxWidth, input.maxHeight].filter(
    (v) => Number.isFinite(v) && v > 0,
  );
  const piece = {
    largestMm: box.length > 0 ? Math.max(...box) : null,
    barDiameterMm: blank?.barDiameterMm ?? null,
    tubeIdMm: blank?.tubeIdMm ?? null,
  };
  const selection = selectWorkholding(
    {
      machineClass,
      stock: blank ? { form: blank.form, ...piece } : null,
      nearNet: w.nearNet ?? null,
      setups: setups != null && setups > 0 ? setups : 1,
      turned,
      thinWall: w.thinWall ?? null,
      material: {
        cutCodeFamily: w.cutCodeFamily ?? null,
        grade: input.materialGrade ?? null,
      },
    },
    w.reference,
  );
  if (!w.tooling) return { machiningWorkholding: selection };
  const ownSetup = resolveSetupMinutes({
    process: machineClass,
    machineSetupTimeHr: rate.setupTimeHr,
    machineName: rate.machineName,
  });
  const machineId = machineRecordId(rate);
  const machineSetup =
    ownSetup.source === 'machine' && ownSetup.setupMin > 0
      ? {
          minutes: ownSetup.setupMin,
          source: `${rate.machineName ?? "the route's machine"} setup_time_hr (mhr_records)`,
          ...(machineId
            ? {
                ref: {
                  kind: 'machine' as const,
                  machineId,
                  machineName: rate.machineName ?? '',
                  machineClass: rate.machineClass,
                  location: input.location ?? null,
                  column: 'setup_time_hr',
                },
              }
            : {}),
        }
      : null;
  const items = workholdingTooling({
    selection,
    location: w.tooling.location,
    prices: w.tooling.prices,
    shop: w.tooling.shop,
    inrToUsd: w.tooling.inrToUsd,
    amortizationParts: w.tooling.amortizationParts,
    piece,
    turned,
    machineSetup,
    time: workholdingCutTimer(
      input.workbook,
      input.machiningCalculators,
      spindleLimitSeed(rate, input.location),
    ),
  });
  return {
    machiningWorkholding: selection,
    ...(items.length > 0 ? { machiningTooling: items } : {}),
  };
}

type HeldSetupResolution = SetupTimeResolution & {
  workholder?: { name: string; table: string | null; machineSetupMin: number };
};

function setupWithWorkholder(
  resolution: SetupTimeResolution,
  held: WorkholdingSelection | undefined,
): HeldSetupResolution {
  const first = held?.setups.find((s) => s.setup === 1);
  if (
    resolution.source === 'none' ||
    first?.workholder == null ||
    first.installMin == null ||
    !(first.installMin > resolution.setupMin)
  )
    return resolution;
  return {
    ...resolution,
    setupMin: first.installMin,
    source: 'workholder',
    workholder: {
      name: first.workholder,
      table: first.installTable,
      machineSetupMin: resolution.setupMin,
    },
  };
}

function camOperationsOf(cam: CamTime, kind: CamOperation['line']): CamOperation[] {
  return cam.operations.filter((o) => o.line === kind);
}

function camSteps(
  cam: CamTime,
  kind: CamOperation['line'],
  lineMin: number,
  process: string,
): CalculationTraceStep[] {
  const what =
    cam.source === 'uploaded'
      ? "the shop's NC program"
      : 'the NC program generated from the 3D model';
  const steps = camOperationsOf(cam, kind).map((o) =>
    inputStep(
      `${o.program} · ${o.name}`,
      's',
      o.timeSec,
      `CAM: ${what}${o.holes > 0 ? `, ${o.holes} hole${o.holes === 1 ? '' : 's'}` : ''}${cam.machineName ? `, timed on ${cam.machineName}` : ''}`,
    ),
  );
  return [
    ...steps,
    traceCalc(
      `${process} cycle time`,
      lineMin * 60,
      's',
      kind === 'mill'
        ? "The CAM programs' milling operations, with the program time outside any operation"
        : "The CAM programs' operations of this line",
    ),
  ];
}

function catalogGroupsOf(
  cam: CamTime,
  kind: CamOperation['line'],
): { operation: CamCatalogOperation; operations: CamOperation[] }[] | null {
  const ops = camOperationsOf(cam, kind);
  if (ops.length === 0) return null;
  const groups = new Map<CamCatalogOperation, CamOperation[]>();
  for (const o of ops) {
    if (!o.operation) return null;
    const list = groups.get(o.operation);
    if (list) list.push(o);
    else groups.set(o.operation, [o]);
  }
  return [...groups].map(([operation, operations]) => ({ operation, operations }));
}

function catalogCamLines(args: {
  cam: CamTime;
  groups: NonNullable<ReturnType<typeof catalogGroupsOf>>;
  outsideMin: number;
  estimates: CamEstimates;
  rate: MHRRateInput;
  machineClass: string;
  input: MachiningCostInput;
  warnings: string[];
  take: TakeMachineSetup;
}): ProcessLineCost[] {
  const { cam, input, rate } = args;
  const what =
    cam.source === 'uploaded'
      ? "the shop's NC program"
      : 'the NC program generated from the 3D model';
  const hosted = {
    ...rate,
    hostMachineClass: rate.hostMachineClass ?? rate.machineClass,
  };
  const first = args.groups[0]?.operation ?? null;
  const cut = new Set(args.groups.map((g) => g.operation));
  const estimatedAs = (operation: CamCatalogOperation) =>
    args.estimates.filter((e) => (e.operation ?? first) === operation);
  const onlyEstimated = [
    ...new Set(
      args.estimates.flatMap((e) =>
        e.operation && !cut.has(e.operation) ? [e.operation] : [],
      ),
    ),
  ];
  const lines: ProcessLineCost[] = [];
  for (const group of [
    ...args.groups,
    ...onlyEstimated.map((operation) => ({
      operation,
      operations: [] as CamOperation[],
    })),
  ]) {
    const estimates = estimatedAs(group.operation);
    const outsideMin = group.operation === first ? Math.max(0, args.outsideMin) : 0;
    const cutMin = group.operations.reduce((s, o) => s + o.timeSec, 0) / 60;
    const min = cutMin + outsideMin + estimatedMinutes(estimates);
    if (min <= 0) continue;
    const setup = args.take(min);
    const line = makeLine(
      resolveOperationName(
        args.machineClass,
        group.operation,
        input.realOperationCategories,
        args.warnings,
      ),
      setup?.cost ?? 0,
      (min / 60) * rate.rate,
      min,
      hosted,
      input.processIdentityByMachineClass,
      setup?.disclosure,
    );
    const steps: CalculationTraceStep[] = [
      ...group.operations.map((o) =>
        inputStep(
          `${o.program} · ${o.name}`,
          's',
          o.timeSec,
          `CAM: ${what}${o.holes > 0 ? `, ${o.holes} hole${o.holes === 1 ? '' : 's'}` : ''}${cam.machineName ? `, timed on ${cam.machineName}` : ''}`,
        ),
      ),
      ...(outsideMin > 0
        ? [
            inputStep(
              'Program time outside any operation',
              's',
              outsideMin * 60,
              "CAM: the programs' start, end and last retract",
            ),
          ]
        : []),
      ...estimateSteps(estimates),
      traceCalc(
        `${line.process} cycle time`,
        min * 60,
        's',
        estimates.length > 0
          ? "The CAM programs' operations of this catalog operation and the estimates of what they leave uncut of it, added"
          : "The CAM programs' operations of this catalog operation",
      ),
    ];
    const faceIds = [...new Set(group.operations.flatMap((o) => o.faceIds ?? []))].sort(
      (a, b) => a - b,
    );
    const costed: ProcessLineCost =
      group.operations.length === 0
        ? withTrace(line, steps)
        : {
            ...withTrace(line, steps),
            camTime: {
              source: cam.source,
              programs: [...new Set(group.operations.map((o) => o.program))],
              machineName: cam.machineName,
              operations: group.operations.map(
                ({
                  name,
                  program,
                  timeSec,
                  holes,
                  operation,
                  faceIds: faces,
                  place,
                  setup: runsIn,
                  split,
                }) => ({
                  name,
                  program,
                  timeSec,
                  holes,
                  ...(split ? { split } : {}),
                  ...(operation ? { operation } : {}),
                  ...(faces?.length ? { faceIds: faces } : {}),
                  place,
                  ...(runsIn ? { setup: runsIn } : {}),
                }),
              ),
              calculatorMin: null,
              unreachedPct: cam.unreachedPct,
            },
          };
    const holes = group.operations.reduce((n, o) => n + o.holes, 0);
    const count = holes > 0 ? holes : faceIds.length;
    const rows: FeatureOp[] = [
      ...(faceIds.length > 0
        ? [
            {
              name: `${count} ${holes > 0 ? 'hole' : 'face'}${count === 1 ? '' : 's'}`,
              timeSec: cutMin * 60,
              featureType: 'cam_operation',
              count,
              faceIds,
            },
          ]
        : []),
      ...estimateFeatures(estimates),
    ];
    lines.push(withFeatureGroups(costed, rows));
  }
  return lines;
}

export const CAM_ESTIMATED_EDM = 'EDM Electrode Burn, estimated';
export const CAM_WIRE_EDM_CORNERS = 'Wire EDM, inside corners';
export const isCamEdmLine = (process: string): boolean =>
  process.includes(CAM_ESTIMATED_EDM) || process.includes(CAM_WIRE_EDM_CORNERS);

type CamEstimates = CamTime['estimated'];
const estimatedMinutes = (list: CamEstimates): number =>
  list.reduce((s, e) => s + e.minutes, 0);
const estimateSteps = (list: CamEstimates): CalculationTraceStep[] =>
  list.map((e) =>
    traceInput(e.what, e.minutes * 60, 's', `Assumption: CAM estimate, ${e.basis}`),
  );
const estimateFeatures = (list: CamEstimates): FeatureOp[] =>
  list.flatMap((e) =>
    e.faceIds && e.faceIds.length > 0
      ? [
          {
            name: e.what,
            timeSec: e.minutes * 60,
            featureType: 'cam_estimate',
            count: 1,
            faceIds: [...e.faceIds],
          },
        ]
      : [],
  );
const estimatedMilling = (
  cam: Pick<CamTime, 'estimated'> | null | undefined,
): CamEstimates => (cam?.estimated ?? []).filter((e) => e.process === 'mill');

function camEstimateLines(
  cam: Pick<CamTime, 'estimated'>,
  millRate: MHRRateInput,
  edmRate: MHRRateInput | undefined,
  identity: MachiningCostInput['processIdentityByMachineClass'],
): ProcessLineCost[] {
  const lines: ProcessLineCost[] = [];
  const minutesOf = estimatedMinutes;
  const stepsOf = (
    list: CamEstimates,
    process: string,
    min: number,
  ): CalculationTraceStep[] => [
    ...estimateSteps(list),
    traceCalc(`${process} cycle time`, min * 60, 's', "The estimates' times added"),
  ];
  const featuresOf = estimateFeatures;
  const tech = edmRate?.wireEdmTech ?? null;
  const wired =
    edmRate && tech ? cam.estimated.filter((e) => e.process === 'edm' && e.wire) : [];
  if (edmRate && tech && wired.length > 0)
    lines.push(
      withFeatureGroups(
        wireCornerLine(wired, edmRate, tech, identity),
        featuresOf(wired),
      ),
    );
  const edm = cam.estimated.filter((e) => e.process === 'edm' && !wired.includes(e));
  if (edm.length > 0) {
    const min = minutesOf(edm);
    lines.push(
      withFeatureGroups(
        edmRate
          ? withTrace(
              makeLine(
                CAM_ESTIMATED_EDM,
                0,
                (min / 60) * edmRate.rate,
                min,
                edmRate,
                identity,
              ),
              stepsOf(edm, CAM_ESTIMATED_EDM, min),
            )
          : withTrace(
              makeLine(CAM_ESTIMATED_EDM, 0, 0, min, millRate, identity),
              stepsOf(edm, CAM_ESTIMATED_EDM, min),
              [
                `no EDM machine rate for this location to cost ${edm.map((e) => e.what).join('; ')}`,
              ],
            ),
        featuresOf(edm),
      ),
    );
  }
  return lines;
}

function wireCornerLine(
  wired: CamEstimates,
  rate: MHRRateInput,
  tech: NonNullable<MHRRateInput['wireEdmTech']>,
  identity: MachiningCostInput['processIdentityByMachineClass'],
): ProcessLineCost {
  const what = `${rate.machineName ?? 'the wire EDM'}'s technology table (${tech.source}; ${tech.material}, ${tech.wire})`;
  const time = wireEdmTime(
    wired.flatMap((e) =>
      (e.wire?.cuts ?? []).map((c) => ({
        label: `${c.count} corner${c.count === 1 ? '' : 's'} through ${c.thicknessMm} mm`,
        lengthMm: c.pathMm,
        widthMm: null,
        thicknessMm: c.thicknessMm,
        opening: null,
        count: c.count,
        path: {
          pathMm: c.pathMm,
          how: 'across one corner: in along one wall from where the smallest cutter leaves it, round the corner, out along the other',
        },
      })),
    ),
    null,
    tech,
  );
  const starts = wired.reduce((s, e) => s + (e.wire?.starts ?? 1), 0);
  const moreThreadingS = Math.max(0, starts - 1) * tech.threadingS;
  const totalS = time.totalS + moreThreadingS;
  const steps: CalculationTraceStep[] = [
    ...wired.map((e) => traceInput(e.what, e.minutes * 60, 's', `CAM: ${e.basis}`)),
    inputStep('Cuts', null, time.cuts, time.cutsWhy),
    ...time.groups.flatMap((g) => [
      inputStep(`${g.label}: cut path`, 'mm', g.pathMm, `CAM: ${g.how}`),
      inputStep(
        `${g.label}: area rate at ${g.thicknessMm} mm`,
        'mm²/min',
        g.areaRate,
        what,
      ),
      resultStep(
        `${g.label}: rough cut`,
        's',
        g.roughS,
        'cut path x thickness / area rate',
      ),
      ...g.skimS.map((s, k) =>
        resultStep(
          `${g.label}: skim ${k + 1}`,
          's',
          s,
          `cut path / (rough feed x ${tech.skimFeedRatio[Math.min(k, tech.skimFeedRatio.length - 1)]}) (${what})`,
        ),
      ),
      resultStep(
        `${g.label}: x ${g.count}`,
        's',
        g.eachS * g.count,
        `each ${Math.round(g.eachS)} s`,
      ),
    ]),
    inputStep(
      'Wire threading',
      's',
      time.partThreadingS + moreThreadingS,
      `${starts} opening${starts === 1 ? '' : 's'}, the wire threaded through each (${what})`,
    ),
    traceCalc(
      `${CAM_WIRE_EDM_CORNERS} cycle time`,
      totalS,
      's',
      "The corners' cuts, skims and threading",
    ),
  ];
  const min = totalS / 60;
  return withTrace(
    makeLine(CAM_WIRE_EDM_CORNERS, 0, (min / 60) * rate.rate, min, rate, identity),
    steps,
  );
}

function camTimeOfLine(
  cam: CamTime,
  kind: CamOperation['line'],
  calculatorMin: number,
): NonNullable<ProcessLineCost['camTime']> {
  return {
    source: cam.source,
    programs: [...cam.programs],
    machineName: cam.machineName,
    operations: camOperationsOf(cam, kind).map(
      ({ name, program, timeSec, holes, operation, faceIds, place, setup: runsIn }) => ({
        name,
        program,
        timeSec,
        holes,
        place,
        ...(runsIn ? { setup: runsIn } : {}),
        ...(operation ? { operation } : {}),
        ...(faceIds?.length ? { faceIds } : {}),
      }),
    ),
    calculatorMin: calculatorMin > 0 ? calculatorMin : null,
    unreachedPct: cam.unreachedPct,
  };
}

function latheCamSteps(
  cam: LatheCamTime,
  line: LatheCamLine,
  lineMin: number,
  process: string,
): CalculationTraceStep[] {
  const what =
    cam.source === 'uploaded'
      ? "the shop's lathe program"
      : 'the lathe program generated from the 3D model';
  return [
    ...cam.operations
      .filter((o) => o.line === line)
      .map((o) =>
        inputStep(
          `${o.program} · ${o.name}`,
          's',
          o.timeSec,
          `CAM: ${what}${cam.machineName ? `, timed on ${cam.machineName}` : ''}`,
        ),
      ),
    traceCalc(
      `${process} cycle time`,
      lineMin * 60,
      's',
      "The lathe programs' operations of this line, with the time of each program outside its operations on its first line",
    ),
  ];
}

function latheCamTimeOfLine(
  cam: LatheCamTime,
  line: LatheCamLine,
  calculatorMin: number,
): NonNullable<ProcessLineCost['camTime']> {
  return {
    source: cam.source,
    programs: [...cam.programs],
    machineName: cam.machineName,
    operations: cam.operations
      .filter((o) => o.line === line)
      .map(({ name, program, timeSec, place }) => ({
        name,
        program,
        timeSec,
        holes: 0,
        place,
      })),
    calculatorMin: calculatorMin > 0 ? calculatorMin : null,
    unreachedPct: 0,
  };
}

function turningWork(
  operation: string,
  runs: readonly { cylinder: TurnedCylinder; run: CalcRun }[],
): { run: CalcRun; rings: FeatureOp[] } {
  const hasTime = (run: CalcRun): run is CalcRun & { sec: number } =>
    run.sec != null && run.sec > 0;
  const worked = runs.filter(({ run }) => hasTime(run) || run.missing.length > 0);
  return {
    run:
      worked.length > 0
        ? sumRuns(
            worked.map(({ cylinder, run }) => ({ label: cylinder.label, run })),
            `${operation} cycle time`,
          )
        : EMPTY_RUN,
    rings: worked.flatMap(({ cylinder: { ring, label }, run }) =>
      ring && hasTime(run)
        ? [
            {
              name: `${operation} // ${label}`,
              timeSec: run.sec,
              featureType: 'Ring',
              count: 1,
              ...(ring.faceIds.length > 0 ? { faceIds: [...ring.faceIds] } : {}),
            },
          ]
        : [],
    ),
  };
}

function holeSeeds(
  diameterMm: number,
  depthMm: number | null | undefined,
  count: number,
  occurrences?: readonly FeatureOccurrenceRef[],
): Record<string, CalcSeed> {
  const ref = featuresRef(`Ø${diameterMm} holes`, occurrences);
  const withRef = (seed: CalcSeed): CalcSeed => (ref ? { ...seed, ref } : seed);
  const seeds: Record<string, CalcSeed> = {
    'Hole Diameter': withRef({ value: diameterMm, source: 'CAD: hole diameter' }),
    Holes: withRef({ value: count, source: 'CAD: holes of this diameter' }),
  };
  if (depthMm != null && depthMm > 0)
    seeds['Hole Depth'] = withRef({ value: depthMm, source: 'CAD: hole depth' });
  return seeds;
}

interface MachineSetup {
  cost: number;
  disclosure: { setupTimeMin: number; setupTimeSource: SetupTimeResolution['source'] };
}

type TakeMachineSetup = (
  cycleMin: number,
  evenWithoutTime?: boolean,
) => MachineSetup | null;

function machineSetupOnce(setup: MachineSetup): {
  take: TakeMachineSetup;
  charged: () => boolean;
} {
  let charged = false;
  return {
    take: (cycleMin, evenWithoutTime = false) => {
      if (charged || !(cycleMin > 0 || evenWithoutTime)) return null;
      charged = true;
      return setup;
    },
    charged: () => charged,
  };
}

export const BATCH_SIZE_REF: SourceRef = { kind: 'costingInput', field: 'batchSize' };

function setupTraceSteps(
  resolution: HeldSetupResolution,
  machine: MHRRateInput,
  batchSize: number,
  location?: string | null,
): CalculationTraceStep[] {
  const machineName = machine.machineName;
  const batch = Math.max(batchSize, 1);
  if (resolution.source === 'workholder' && resolution.workholder) {
    const h = resolution.workholder;
    const table = h.table ?? 'the workholder install table';
    return [
      {
        ...traceInput(
          'Setup time',
          resolution.setupMin,
          'min',
          `Workholder: ${h.name} install-and-remove time (${table}), longer than the ${r2(h.machineSetupMin)} min setup of ${machineName ?? 'the machine'}`,
        ),
        ...(h.table
          ? {
              ref: {
                kind: 'lookup' as const,
                domain: MACHINING_REFERENCE_DOMAIN,
                table: h.table,
                column: 'Install And Remove Time (min)',
                row: { Name: h.name },
              },
            }
          : {}),
      },
      {
        ...traceInput('Batch size', batch, null, 'BOM: batch size'),
        ref: BATCH_SIZE_REF,
      },
      traceCalc(
        'Setup per part',
        resolution.setupMin / batch,
        'min',
        'Setup time / Batch size',
      ),
    ];
  }
  const source =
    resolution.source === 'machine'
      ? `Machine: ${machineName ?? 'selected machine'} setup_time_hr (mhr_records)`
      : resolution.source === 'calculator'
        ? 'Calculator: setup modelled for this part'
        : resolution.source === 'operation_lookup'
          ? 'Lookup: per-operation setup time'
          : 'Assumption: class default setup (no setup time on the machine record)';
  const machineId = machineRecordId(machine);
  const setupRef: SourceRef = machineId
    ? {
        kind: 'machine',
        machineId,
        machineName: machineName ?? '',
        machineClass: machine.machineClass,
        location: location ?? null,
        column: 'setup_time_hr',
      }
    : calculationRef('Setup time', [
        inputStep(
          'Machine setup_time_hr',
          'min',
          resolution.setupMin,
          `${machineName ?? 'The machine'}: no HR Rates record is selected for this line, so no setup time is read (not costed)`,
        ),
        resultStep(
          'Setup time',
          'min',
          resolution.setupMin,
          "The machine's setup_time_hr x 60",
        ),
      ]);
  return [
    { ...traceInput('Setup time', resolution.setupMin, 'min', source), ref: setupRef },
    { ...traceInput('Batch size', batch, null, 'BOM: batch size'), ref: BATCH_SIZE_REF },
    traceCalc(
      'Setup per part',
      resolution.setupMin / batch,
      'min',
      'Setup time / Batch size',
    ),
  ];
}

function withTrace(
  line: ProcessLineCost,
  trace: CalculationTraceStep[],
  missing: string[] = [],
): ProcessLineCost {
  if (trace.length > 0) {
    line.calculationTrace = trace;
    line.confidence = traceHasAssumption(trace) ? 'derived' : 'verified';
  }
  if (missing.length > 0) {
    line.physicsGap = {
      gapType: 'unsupported_operation',
      process: line.process,
      machineClass: line.machineClass,
      reason: `Not priced — missing real input: ${missing.join('; ')}.`,
    };
    line.confidence = 'unsupported';
  }
  return line;
}

function makeLine(
  process: string,
  setupCost: number,
  runCost: number,
  cycleTimeMin: number,
  rate: MHRRateInput,
  processIdentityByMachineClass?: Record<
    string,
    { processGroup: string; processRoute: string; operation: string }
  >,
  setupDisclosure: {
    setupTimeMin: number;
    setupTimeSource: SetupTimeResolution['source'];
  } = { setupTimeMin: 0, setupTimeSource: 'none' },
): ProcessLineCost {
  const hostClass = rate.hostMachineClass;
  const hostIdentity = hostClass ? processIdentityByMachineClass?.[hostClass] : undefined;
  const identity = hostClass
    ? hostIdentity
      ? {
          processGroup: hostIdentity.processGroup,
          processRoute: hostIdentity.processRoute,
          operation: process,
        }
      : undefined
    : processIdentityByMachineClass?.[rate.machineClass];
  const labourPerHr =
    rate.operators != null && rate.labourRate != null
      ? rate.labourRate * rate.operators
      : 0;
  const setupLabour = rate.rate > 0 ? (setupCost / rate.rate) * labourPerHr : 0;
  const runLabour = rate.rate > 0 ? (runCost / rate.rate) * labourPerHr : 0;
  return {
    process,
    ...(identity
      ? {
          processGroup: identity.processGroup,
          processRoute: identity.processRoute,
          operation: identity.operation,
        }
      : {}),
    ...(hostClass ? { hostMachineClass: hostClass } : {}),
    setupCost: setupCost + setupLabour,
    runCost: runCost + runLabour,
    totalCost: setupCost + setupLabour + runCost + runLabour,
    machineCostPerPart: runCost,
    laborCostPerPart: runLabour,
    operators: rate.operators ?? null,
    cycleTimeMin: persistableCycleSec(cycleTimeMin) / 60,
    hourlyRate: rate.rate,
    rateSource: rate.source,
    machineClass: rate.machineClass,
    machineName: rate.machineName,
    commodityCode: rate.commodityCode,
    labourRate: rate.labourRate ?? null,
    setupTimeMin: setupDisclosure.setupTimeMin,
    setupTimeSource: setupDisclosure.setupTimeSource,
  };
}

function missingOperatorLabourWarnings(lines: readonly ProcessLineCost[]): string[] {
  const machines = new Set(
    lines
      .filter(
        (l) =>
          l.rateSource === 'mhr_database' &&
          l.totalCost > 0 &&
          (l.operators == null || l.labourRate == null),
      )
      .map(
        (l) =>
          `${l.machineName ?? l.machineClass}: no ${l.operators == null ? 'operator count' : 'labour rate'} on file`,
      ),
  );
  return [...machines].map((m) => `${m}, operator labour not costed on its lines.`);
}

export function computeTapCycle(
  thread: {
    size: string;
    count: number;
    pitchMm?: number;
    depthMm?: number;
    occurrences?: readonly FeatureOccurrenceRef[];
  },
  matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  machine: Record<string, CalcSeed> = {},
): DrillCycle {
  const none = (missing: string[]): DrillCycle => ({
    sec: null,
    trace: [],
    missing,
    calculatorId: null,
    calculatorVersion: null,
    lookups: {},
  });
  const size = String(thread.size ?? '').trim();
  const unified = unifiedThreadSize(size);
  const diameterMm =
    unified?.diameterMm ?? (/^M/i.test(size) ? nominalThreadDiameterMm(size) : null);
  if (diameterMm == null)
    return none([
      `a thread size that can be read: metric (M8, M8x1.25) or unified inch (1/4-20, #8-32); got "${thread.size}"`,
    ]);
  const pitchMm =
    thread.pitchMm != null && thread.pitchMm > 0
      ? thread.pitchMm
      : (unified?.pitchMm ?? isoCoarsePitchMm(diameterMm));
  const holesRef =
    featuresRef(`${thread.size} tapped holes`, thread.occurrences) ??
    calculationRef(`${thread.size} thread callout`, [
      inputStep(
        'Thread size',
        null,
        thread.size,
        "The drawing's thread callout (drawing analysis)",
      ),
      inputStep(
        'Threads',
        null,
        thread.count,
        "The drawing's thread callout (drawing analysis): threads of this size",
      ),
    ]);
  const seeds: Record<string, CalcSeed> = {
    'Thread Diameter': unified
      ? {
          value: diameterMm,
          source: `Thread size ${thread.size}: ${unified.diameterText} x 25.4`,
          ref: calculationRef(`Nominal diameter of ${thread.size}`, [
            inputStep(
              'Thread size',
              null,
              thread.size,
              'CAD/drawing: the thread callout',
              holesRef,
            ),
            resultStep(
              'Thread Diameter',
              'mm',
              diameterMm,
              `${unified.diameterText} x 25.4 mm (ASME B1.1 unified inch thread)`,
            ),
          ]),
        }
      : { value: diameterMm, source: `Thread size ${thread.size}`, ref: holesRef },
    Threads: {
      value: thread.count,
      source: 'CAD/drawing: threads of this size',
      ref: holesRef,
    },
  };
  if (pitchMm != null) {
    seeds['Thread Pitch'] =
      thread.pitchMm != null && thread.pitchMm > 0
        ? { value: pitchMm, source: 'CAD/drawing: thread pitch', ref: holesRef }
        : unified
          ? {
              value: pitchMm,
              source: `Thread size ${thread.size}: ${unified.threadsPerInch} threads per inch (25.4 / ${unified.threadsPerInch} mm)`,
              ref: calculationRef(`Pitch of ${thread.size}`, [
                inputStep(
                  'Threads per inch',
                  null,
                  unified.threadsPerInch,
                  `Thread size ${thread.size}`,
                  holesRef,
                ),
                resultStep('Thread Pitch', 'mm', pitchMm, '25.4 / Threads per inch'),
              ]),
            }
          : {
              value: pitchMm,
              source: `ISO 261 coarse pitch of M${diameterMm}`,
              ref: calculationRef(`ISO 261 coarse pitch of M${diameterMm}`, [
                inputStep(
                  'Nominal diameter',
                  'mm',
                  diameterMm,
                  `Thread size ${thread.size}`,
                  holesRef,
                ),
                resultStep(
                  'Thread Pitch',
                  'mm',
                  pitchMm,
                  'The coarse pitch of the nominal diameter in ISO 261 (no pitch on the CAD or the drawing)',
                ),
              ]),
            };
  }
  if (thread.depthMm != null && thread.depthMm > 0) {
    seeds['Thread Depth'] = {
      value: thread.depthMm,
      source: 'CAD: tapped hole depth',
      ref: holesRef,
    };
  } else {
    const factor = THREAD_ENGAGEMENT[matClass];
    const depth = Math.round(factor * diameterMm * 1000) / 1000;
    seeds['Thread Depth'] = {
      value: depth,
      source: `Thread engagement rule: ${factor} x the ${diameterMm} mm nominal diameter in ${matClass.replace('_', ' ')} (${THREAD_ENGAGEMENT_SOURCE}); no tapped hole of this size in the CAD`,
      ref: calculationRef('Thread engagement depth', [
        inputStep(
          'Nominal diameter',
          'mm',
          diameterMm,
          `Thread size ${thread.size}`,
          holesRef,
        ),
        inputStep(
          'Engagement factor',
          null,
          factor,
          `Thread engagement in ${matClass.replace('_', ' ')}: ${THREAD_ENGAGEMENT_SOURCE}`,
        ),
        resultStep('Thread Depth', 'mm', depth, 'Engagement factor x Nominal diameter'),
      ]),
    };
  }
  if (pitchMm == null)
    return none([
      `a thread pitch (M${diameterMm} is off the ISO 261 coarse series and none was given)`,
    ]);
  return workbookCycle('Tapping', workbook, calculators, matClass, seeds, machine);
}

export const THREAD_ENGAGEMENT: Readonly<Record<MaterialClass, number>> = {
  mild_steel: 1,
  stainless: 1,
  tool_steel: 1,
  titanium: 1,
  copper_alloy: 1.5,
  aluminum: 2,
  plastic: 2,
  gray_iron_ferritic: 1.5,
  gray_iron_pearlitic: 1.5,
  ductile_iron_ferritic: 1.5,
  ductile_iron_martensitic: 1.5,
  malleable_iron_ferritic: 1.5,
  malleable_iron_martensitic: 1.5,
  magnesium: 2,
  composite: 2,
};
export const THREAD_ENGAGEMENT_SOURCE =
  'Project Materials, Thread engagement; Tameson, Thread engagement chart: 1 x D steel, 1.5 x D cast iron and brass, 2 x D aluminium';

function tapThreadGroups(
  threads: Array<{
    size: string;
    count: number;
    pitchMm?: number;
    depthMm?: number;
    occurrences?: FeatureOccurrenceRef[];
  }>,
  matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  machine: Record<string, CalcSeed>,
): {
  min: number;
  trace: CalculationTraceStep[];
  missing: string[];
  calculatorId: string | null;
  calculatorVersion: number | null;
  lookups: CalcRun['lookups'];
  groups: FeatureOp[];
} {
  const trace: CalculationTraceStep[] = [];
  const missing: string[] = [];
  const lookups: CalcRun['lookups'] = {};
  const groups: FeatureOp[] = [];
  let totalSec = 0;
  let calculatorId: string | null = null;
  let calculatorVersion: number | null = null;
  const multi = threads.length > 1;
  for (const t of threads) {
    const cycle = computeTapCycle(t, matClass, workbook, calculators, machine);
    calculatorId = cycle.calculatorId ?? calculatorId;
    calculatorVersion = cycle.calculatorVersion ?? calculatorVersion;
    Object.assign(lookups, cycle.lookups);
    if (cycle.sec == null) {
      missing.push(...cycle.missing.map((x) => `${x} (${t.size} × ${t.count})`));
      continue;
    }
    totalSec += cycle.sec;
    trace.push(...(multi ? prefixTrace(`${t.size} ·`, cycle.trace) : cycle.trace));
    if (t.occurrences?.length) {
      groups.push({
        name: `${t.size} tapped ×${t.count}`,
        timeSec: cycle.sec,
        featureType: 'tapping',
        count: t.count,
        featureIds: [...new Set(t.occurrences.map((o) => o.featureId))],
        occurrenceRefs: t.occurrences.map((o) => ({ ...o })),
      });
    }
  }
  if (multi && trace.length > 0)
    trace.push(
      traceCalc(
        'Tapping cycle time',
        totalSec,
        's',
        'Sum of every thread-size group Cycle Time',
      ),
    );
  return {
    min: totalSec / 60,
    trace,
    missing,
    calculatorId,
    calculatorVersion,
    lookups,
    groups,
  };
}

const NO_INSPECTION_WORK: InspectionWork = {
  drawingDimensions: null,
  checks: [],
  times: [],
  general: null,
};

const CHECK_TIMES_TABLE = 'inspection_check_times';
const CHECK_TIME_COLUMN = 'Seconds Per Check';

function checkTimeSeed(t: CheckTime, what: string): CalcSeed {
  const kind =
    t.status === 'published'
      ? 'a published work-measurement value'
      : 'an engineering estimate';
  return lookupSeed(
    t.seconds,
    `${CHECK_TIMES_TABLE}: ${t.instrument}, ${what} (provisional, ${kind}: ${t.basis})`,
    { table: CHECK_TIMES_TABLE, row: { Instrument: t.instrument } },
    CHECK_TIME_COLUMN,
  );
}

function inspectionSeeds(work: InspectionWork): {
  seeds: Record<string, CalcSeed>;
  time: InspectionTime;
} {
  const time = inspectionTime(work);
  const checked = time.byInstrument.flatMap((row) => row.occurrences);
  const characteristics = `${String(time.characteristics)} toleranced characteristic${time.characteristics === 1 ? '' : 's'}`;
  const byInstrument = time.byInstrument
    .map((row) => `${String(row.checks)} with the ${row.instrument}`)
    .join(', ');
  const tolerancedSource =
    time.characteristics > 0
      ? `The part's tolerances (dimensions and geometric tolerances), one check each: ${byInstrument || 'none has an instrument'}`
      : 'The part states no tolerance';
  const dimensionsSource = time.dimensionsCounted
    ? 'Drawing: every dimension its reading counted, each measured once on the first part of a batch'
    : `The drawing's dimensions are not counted${time.characteristics > 0 ? `: the first part of a batch is measured on its ${characteristics} alone` : ', and the part states no tolerance: nothing is measured on the first part of a batch'}`;
  const countSteps = [
    inputStep(
      'Dimensions the drawing shows',
      null,
      work.drawingDimensions ?? 'not counted',
      time.dimensionsCounted
        ? 'Drawing: counted by its reading'
        : 'No drawing reading with a dimension count',
    ),
    inputStep(
      'Toleranced characteristics',
      null,
      time.characteristics,
      tolerancedSource,
      checked.length
        ? { kind: 'features', label: 'toleranced features', features: checked }
        : undefined,
    ),
  ];
  const timed = time.byInstrument.flatMap((row) =>
    row.time ? [{ row, time: row.time }] : [],
  );
  const seeds: Record<string, CalcSeed> = {
    'Dimensions on the Drawing': {
      value: time.dimensions,
      source: dimensionsSource,
      ref: calculationRef('Dimensions measured on the first part of a batch', [
        ...countSteps,
        resultStep(
          'Dimensions measured',
          null,
          time.dimensions,
          time.dimensionsCounted
            ? 'the larger of the two: a drawing shows at least the dimensions its tolerances are on'
            : 'the toleranced characteristics',
        ),
      ]),
    },
    'Toleranced Characteristics': {
      value: time.characteristics,
      source: tolerancedSource,
      ref: checked.length
        ? { kind: 'features', label: 'toleranced features', features: checked }
        : calculationRef('Toleranced characteristics', [
            countSteps[1] ??
              inputStep('Toleranced characteristics', null, 0, tolerancedSource),
          ]),
    },
    'General Check Time': time.generalCheck
      ? checkTimeSeed(time.generalCheck, 'one dimension with no tolerance of its own')
      : {
          value: 0,
          source: `No check time on file for a dimension with no tolerance of its own${work.general ? ` (${work.general})` : ''}`,
          ref: {
            kind: 'lookup',
            domain: MACHINING_REFERENCE_DOMAIN,
            table: CHECK_TIMES_TABLE,
            column: CHECK_TIME_COLUMN,
            row: null,
          },
        },
    'Toleranced Check Time': {
      value: Number(time.characteristicsSec.toFixed(3)),
      source: timed.length
        ? `The toleranced checks of one part: ${timed.map(({ row, time: t }) => `${String(row.checks)} × ${String(t.seconds)} s ${row.instrument}`).join(' + ')} (${CHECK_TIMES_TABLE}, provisional)`
        : 'No toleranced check has a time',
      ref: calculationRef('The toleranced checks of one part', [
        ...timed.flatMap(({ row, time: t }) => [
          inputStep(
            `Checks with the ${row.instrument}`,
            null,
            row.checks,
            "the part's tolerances this instrument is fine enough for",
            row.occurrences.length
              ? {
                  kind: 'features',
                  label: `checked with the ${row.instrument}`,
                  features: row.occurrences,
                }
              : undefined,
          ),
          seedStep(`${row.instrument}: one check`, 's', checkTimeSeed(t, 'one check')),
        ]),
        resultStep(
          'Toleranced Check Time',
          's',
          time.characteristicsSec,
          timed.length
            ? 'the checks of each instrument × its time, added up'
            : 'no toleranced check has a time',
        ),
      ]),
    },
  };
  return { seeds, time };
}

function computeInspectionLine(
  inspected: ReadonlyArray<{ featureId: string; occurrenceIndex: number }>,
  inspectionRate: MHRRateInput,
  batchSize: number,
  calculators: MachiningCalculators | null | undefined,
  warnings: string[],
  processIdentityByMachineClass?: Record<
    string,
    { processGroup: string; processRoute: string; operation: string }
  >,
  workbook?: MachiningWorkbookInput | null,
  matClass: MaterialClass = 'mild_steel',
  work: InspectionWork | null = null,
): ProcessLineCost {
  const batch = Math.max(batchSize, 1);
  const { seeds: workSeeds, time } = inspectionSeeds(work ?? NO_INSPECTION_WORK);
  const seeds: Record<string, CalcSeed> = {
    ...workSeeds,
    'Batch Size': {
      value: batch,
      source: 'BOM: the batch size, the batch the sample is taken from',
      ref: BATCH_SIZE_REF,
    },
  };
  const gauge = workbookSeeds(workbook, 'Inspection', null, matClass, seeds);
  const run = runMachiningCalculator(calculators, 'Inspection', {
    ...seeds,
    ...gauge.seeds,
  });
  if (run.missing.length > 0)
    warnings.push(
      `Inspection not priced — missing real input: ${run.missing.join('; ')}.`,
    );
  if (time.notTimed.length > 0)
    warnings.push(`Inspection: not timed: ${time.notTimed.join('; ')}.`);
  const cycleMin = (run.sec ?? 0) / 60;
  const setupResolution = resolveSetupMinutes({
    process: 'Inspection',
    referenceSetupTimeHr: inspectionRate.referenceSetupTimeHr,
    machineSetupTimeHr: inspectionRate.setupTimeHr,
    machineName: inspectionRate.machineName,
  });
  if (setupResolution.warning) warnings.push(setupResolution.warning);
  const setupCost = ((setupResolution.setupMin / 60) * inspectionRate.rate) / batch;
  const runCost = (cycleMin / 60) * inspectionRate.rate;
  const line = withRun(
    makeLine(
      'Inspection',
      setupCost,
      runCost,
      cycleMin,
      inspectionRate,
      processIdentityByMachineClass,
      {
        setupTimeMin: setupResolution.setupMin,
        setupTimeSource: setupResolution.source,
      },
    ),
    run,
    setupTraceSteps(setupResolution, inspectionRate, batchSize),
  );
  if (time.byInstrument.length > 0) {
    line.featureBreakdown = time.byInstrument.map((row) => ({
      name: `${row.instrument} ×${String(row.checks)}`,
      timeSec: row.time ? row.checks * row.time.seconds : 0,
      featureType: 'inspection',
      count: row.checks,
      featureIds: [...new Set(row.occurrences.map((o) => o.featureId))],
      occurrenceRefs: [...row.occurrences],
    }));
  } else if (inspected.length > 0) {
    line.featureBreakdown = [
      {
        name: `Feature Inspection ×${inspected.length}`,
        timeSec: run.sec ?? 0,
        featureType: 'inspection',
        count: inspected.length,
        featureIds: [...new Set(inspected.map((o) => o.featureId))],
        occurrenceRefs: [...inspected],
      },
    ];
  }
  return run.sec != null ? line : line;
}

import { computeSurfaceTreatmentLine } from '../../shared/process/cost-surface-treatment';
export { computeSurfaceTreatmentLine };

export function computeRouteComplexityScore(
  holeCount: number,
  pocketCount: number,
  threadCount: number,
  setupCount: number,
  gdtFeatureCount: number,
): number {
  const holeScore = Math.min(holeCount / 30, 1) * 20;
  const pocketScore = Math.min(pocketCount / 10, 1) * 20;
  const threadScore = Math.min(threadCount / 10, 1) * 20;
  const setupScore = Math.min((setupCount - 1) / 2, 1) * 20;
  const gdtScore = Math.min(gdtFeatureCount / 5, 1) * 20;
  return Math.round(holeScore + pocketScore + threadScore + setupScore + gdtScore);
}

export function checkMachiningCapability(
  machineClass: MachineClassId,
  maxLength: number,
  maxWidth: number,
  maxHeight: number,
  weightKg: number,
  realCapability?: MachineCapability | null,
  capabilitySource?: 'imported' | 'seed' | 'default_class',
): MachiningCapabilityResult {
  const env = MACHINE_ENVELOPE[machineClass];
  const warnings: string[] = [];

  if (realCapability) {
    const isTurning =
      machineClass === '2_axis_lathe' ||
      machineClass === '3_axis_lathe' ||
      machineClass === '2_axis_bar_feed_lathe_with_sub_spindle' ||
      machineClass === '3_axis_bar_feed_lathe_with_sub_spindle';
    const geometry: PartGeometryForCapability = {
      sheetThicknessMm: 0,
      flatPatternLengthMm: null,
      flatPatternWidthMm: null,
      ...(isTurning
        ? {
            partDiameterMm: Math.max(maxWidth, maxHeight),
            partLengthMm: maxLength,
          }
        : {
            partLengthMm: maxLength,
            partWidthMm: maxWidth,
            partHeightMm: maxHeight,
          }),
    };
    const result = checkMachineCapability(
      machineClass,
      null,
      geometry,
      realCapability,
      capabilitySource,
    );
    warnings.push(...result.reasons);
    const weightCapable = !(weightKg > 0 && weightKg > env.maxWeightKg);
    if (!weightCapable) {
      warnings.push(
        `Part weight (${r2(weightKg)} kg) exceeds machine weight capacity (${env.maxWeightKg} kg, class default — no real per-machine weight data exists yet).`,
      );
    }
    return {
      overallCapable: result.capable && weightCapable,
      machineCapabilityWarnings: warnings,
    };
  }

  if (maxLength > env.l || maxWidth > env.w || maxHeight > env.h) {
    warnings.push(
      `Part envelope (${maxLength}×${maxWidth}×${maxHeight} mm) exceeds machine working volume ` +
        `(${env.l}×${env.w}×${env.h} mm, class default — no specific machine selected yet).`,
    );
  }
  if (weightKg > 0 && weightKg > env.maxWeightKg) {
    warnings.push(
      `Part weight (${r2(weightKg)} kg) exceeds machine weight capacity (${env.maxWeightKg} kg).`,
    );
  }
  return { overallCapable: warnings.length === 0, machineCapabilityWarnings: warnings };
}

export interface LatheCapabilityResult extends MachiningCapabilityResult {
  liveToolWarnings: string[];
  holdsThePart: boolean;
  hasTheLiveTool: boolean;
}

export function checkLatheCapability(
  machineClass: MachineClassId,
  part: {
    maxLength: number;
    maxWidth: number;
    maxHeight: number;
    weightKg: number;
    liveTool: LiveToolWork;
  },
  machine: {
    name: string;
    capability?: MachineCapability | null;
    capabilitySource?: 'imported' | 'seed' | 'default_class';
  },
): LatheCapabilityResult {
  const envelope = checkMachiningCapability(
    machineClass,
    part.maxLength,
    part.maxWidth,
    part.maxHeight,
    part.weightKg,
    machine.capability,
    machine.capabilitySource,
  );
  const liveTooling = liveToolingVerdict(part.liveTool, machine.capability, machine.name);
  return {
    overallCapable: envelope.overallCapable && liveTooling.capable,
    machineCapabilityWarnings: [
      ...envelope.machineCapabilityWarnings,
      ...liveTooling.warnings,
    ],
    liveToolWarnings: liveTooling.warnings,
    holdsThePart: envelope.overallCapable,
    hasTheLiveTool: liveTooling.capable,
  };
}

export function millingOperationsCost(
  machiningCalculators: MachiningCostInput['machiningCalculators'],
  machineClass: MachineClassId,
  ops: NonNullable<MachiningCostInput['featureOps']>,
  moves: MillingMoves,
): number | null {
  const { mhrRate } = moves;
  const run = runMachiningCalculator(
    machiningCalculators,
    realProcessName(machineClass),
    millingSeeds(ops, moves),
  );
  if (run.sec == null) return null;
  const minutes = run.sec / 60;
  return makeLine(
    realProcessName(machineClass),
    0,
    (minutes / 60) * mhrRate.rate,
    minutes,
    mhrRate,
  ).runCost;
}

export function drillingOperationOf(
  input: Pick<
    MachiningCostInput,
    'materialGrade' | 'workbook' | 'machiningCalculators' | 'location'
  >,
  holeGroups: MachiningCostInput['holeGroups'],
  rate: MHRRateInput,
): OperationLine | null {
  const count = holeGroups.reduce((sum, g) => sum + g.count, 0);
  if (count === 0) return null;
  const drilling = drillHoleGroups(
    holeGroups,
    count,
    input.materialGrade,
    input.workbook,
    input.machiningCalculators,
    spindleLimitSeed(rate, input.location),
  );
  return {
    name: 'Drilling',
    timeSec: drilling.min * 60,
    source: 'feature',
    cadFeatureType: 'SimpleHole',
    count,
    trace: drilling.trace,
    rows: drilling.rows,
    ...(drilling.missing.length > 0 ? { missing: drilling.missing.join('; ') } : {}),
  };
}

export const NO_STOCK_WARNING =
  'No stock is chosen for the part: its material is not costed, and nothing is estimated in its place.';

export function computeMillingCostSummary(
  given: MachiningCostInput,
  machineClass: MachineClassId,
): CostSummaryDto {
  const summary = millingCostSummary(given, machineClass);
  return given.fromDrawing ? measuredFromDrawing(summary) : summary;
}

function millingCostSummary(
  given: MachiningCostInput,
  machineClass: MachineClassId,
): CostSummaryDto {
  const input: MachiningCostInput = given.featureOps
    ? {
        ...given,
        featureOps: timeOperations(
          given.featureOps,
          given.machiningCalculators,
          spindleLimitSeed(given.mhrRate, given.location),
        ),
      }
    : given;
  const {
    volume,
    surfaceArea,
    maxLength,
    maxWidth,
    maxHeight,
    holeCount,
    holeGroups,
    materialGrade,
    materialCostPerKg,
    materialDensityKgM3,
    materialSource,
    threads,
    tightestToleranceMm,
    gdtFeatureCount,
    batchSize,
    family,
    finishedWeightKg,
    mhrRate,
    tappingRate,
    deburrRate,
    inspectionRate,
    surfaceTreatment,
  } = input;

  const warnings: string[] = [];
  const processLines: ProcessLineCost[] = [];
  const matClass = detectMaterialClass(materialGrade);
  const location = input.location ?? '__default__';

  const billetVolMm3 = input.blankResult?.billetVolMm3 ?? 0;
  const billetWeightKg = r3((billetVolMm3 / 1e9) * materialDensityKgM3);
  const stockWeightKg =
    input.blankResult?.purchasedVolMm3 != null
      ? r3((input.blankResult.purchasedVolMm3 / 1e9) * materialDensityKgM3)
      : billetWeightKg;
  const materialCost = stockWeightKg * materialCostPerKg;

  if (!materialGrade)
    warnings.push('Material grade not set — default mild steel rates applied');
  if (!input.blankResult) warnings.push(NO_STOCK_WARNING);
  if (volume > 0 && billetVolMm3 > 0 && volume > billetVolMm3) {
    warnings.push(
      'CAD part volume exceeds the stock it is cut from — geometry or unit data is inconsistent; material cost and chip loss are unreliable until the model is re-analysed.',
    );
  }

  const planned = millSetupPlan(input, mhrRate);
  const clamp = planned ? clampingsOf(planned.plan) : null;
  const setupCount = clamp?.clampings ?? SETUP_COUNT[machineClass];
  const held = workholdingOf(
    input,
    machineClass,
    mhrRate,
    clamp?.clampings ?? input.partSetup?.setups ?? setupCount,
    null,
  );
  const setupResolution = setupWithWorkholder(
    resolveSetupMinutes({
      process: realProcessName(machineClass),
      machineSetupTimeHr: mhrRate.setupTimeHr,
      machineName: mhrRate.machineName,
    }),
    held.machiningWorkholding,
  );
  if (setupResolution.warning) warnings.push(setupResolution.warning);
  const setupMin = setupResolution.setupMin / Math.max(batchSize, 1);
  const setupCostVal = (setupMin / 60) * mhrRate.rate;
  const millSetup = machineSetupOnce({
    cost: setupCostVal,
    disclosure: {
      setupTimeMin: setupResolution.setupMin,
      setupTimeSource: setupResolution.source,
    },
  });

  const machinabilityFactor = (input.machinabilityRating ?? 75) / 75;

  let cncMillingMin = 0;
  let millRun: CalcRun | null = null;
  let drillingLineMin = 0;
  let drillingRun: CalcRun | null = null;
  let drillingSteps: CalculationTraceStep[] = [];
  let drillingLacks: string[] = [];
  let drillingRows: FeatureOp[] = [];
  const unpricedWithoutFeatures: string[] = [];
  let fallbackSteps: CalculationTraceStep[] = [];
  if (Array.isArray(input.featureOps) && input.featureOps.length > 0) {
    const moves = {
      mhrRate,
      location: input.location,
      partBoxLengthMm: input.maxLength,
      rapidTransferDistanceFactor: input.rapidTransferDistanceFactor ?? null,
      partBox: {
        lengthMm: input.maxLength,
        widthMm: input.maxWidth,
        heightMm: input.maxHeight,
      },
    };
    const millOps = input.featureOps.filter(
      (o) => !MILLING_DRILLING_OPERATIONS.has(o.name),
    );
    const drillOps = input.featureOps.filter((o) =>
      MILLING_DRILLING_OPERATIONS.has(o.name),
    );
    millRun = runMachiningCalculator(
      input.machiningCalculators,
      realProcessName(machineClass),
      millingSeeds(millOps, moves),
    );
    cncMillingMin = (millRun.sec ?? 0) / 60;
    if (drillOps.length > 0) {
      drillingRun = runMachiningCalculator(
        input.machiningCalculators,
        realProcessName(machineClass),
        millingSeeds(drillOps, moves),
      );
      drillingLineMin = (drillingRun.sec ?? 0) / 60;
      drillingSteps = sequencedSteps(drillOps);
      drillingLacks = [
        ...new Set(drillOps.filter((o) => o.missing).map((o) => o.missing!)),
      ];
      drillingRows = drillOps.flatMap((o) => o.rows ?? []);
    }
  } else {
    const machine = spindleLimitSeed(mhrRate, input.location);
    const facing = input.blankResult?.facing;
    const faced = facing
      ? workbookCycle(
          'Facing',
          input.workbook,
          input.machiningCalculators,
          matClass,
          {
            ...stockFacingSeeds(facing),
          },
          machine,
        )
      : null;
    const facingMin = (faced?.sec ?? 0) / 60;
    const facingMissing = faced && faced.sec == null ? faced.missing : [];
    if (facingMissing.length > 0)
      warnings.push(
        `Facing not priced — missing real input: ${facingMissing.join('; ')}.`,
      );
    const materialRemovalMm3 = Math.max(
      0,
      billetVolMm3 - volume - (facing?.volumeMm3 ?? 0),
    );
    const rate = input.millingRemovalRateMm3PerMin;
    const bulk = runMachiningCalculator(input.machiningCalculators, 'Bulk Milling', {
      'Removed Volume': {
        value: materialRemovalMm3,
        source: 'Stock volume less the CAD part volume',
        ref: calculationRef('Stock volume less the part', [
          inputStep(
            'Stock piece volume',
            'mm^3',
            billetVolMm3,
            `The stock chosen for the part: ${input.blankResult?.sizeLabel ?? 'none'}`,
            input.blankResult?.barDiameterRef,
          ),
          inputStep('Part volume', 'mm^3', volume, "CAD: the part's volume"),
          ...(facing?.volumeMm3
            ? [
                inputStep(
                  'Volume faced off the piece',
                  'mm^3',
                  facing.volumeMm3,
                  "The Facing of the piece's faces (the stock model)",
                ),
              ]
            : []),
          resultStep(
            'Removed Volume',
            'mm^3',
            materialRemovalMm3,
            `Stock piece volume - Part volume${facing?.volumeMm3 ? ' - Volume faced off the piece' : ''}`,
          ),
        ]),
      },
      ...meanStockDepthSeed(materialRemovalMm3, surfaceArea),
      ...(rate != null && rate > 0
        ? {
            'Material Removal Rate': removalRateSeed(matClass, rate, machinabilityFactor),
          }
        : {}),
    });
    const bulkMissing = !input.blankResult
      ? ['the stock the part is cut from']
      : materialRemovalMm3 > 0
        ? bulk.missing
        : [];
    if (bulkMissing.length > 0)
      warnings.push(
        `Bulk Milling not priced — missing real input: ${bulkMissing.join('; ')}.`,
      );
    const roughingMin = materialRemovalMm3 > 0 ? (bulk.sec ?? 0) / 60 : 0;

    const holeWallMm2 = holeGroups.reduce(
      (sum, g) =>
        sum +
        (g.depth_mm != null && g.depth_mm > 0
          ? Math.PI * g.diameter_mm * g.depth_mm * g.count
          : 0),
      0,
    );
    const finishAreaMm2 = Math.max(
      0,
      Math.round((surfaceArea - holeWallMm2) * 100) / 100,
    );
    const cutter = input.millingFinishing ?? null;
    const surfaceRef = calculationRef('Surface to finish', [
      inputStep('Part surface area', 'mm^2', surfaceArea, "CAD: the part's surface area"),
      inputStep(
        'Hole walls',
        'mm^2',
        Math.round(holeWallMm2 * 100) / 100,
        'CAD: pi x diameter x depth of every hole with a depth, drilled or bored on its own line',
      ),
      resultStep('Floor Area', 'mm^2', finishAreaMm2, 'Part surface area - Hole walls'),
    ]);
    const finish =
      materialRemovalMm3 > 0 && finishAreaMm2 > 0
        ? runMachiningCalculator(input.machiningCalculators, 'Fine Finish Milling', {
            'Floor Area': {
              value: finishAreaMm2,
              source: "CAD: the part's surface area less the walls of its holes",
              ref: surfaceRef,
            },
            'Wall Area': {
              value: 0,
              source:
                'The walls are in the surface area: the whole surface is finished as one',
              ref: surfaceRef,
            },
            Faces: {
              value: 1,
              source: 'The part has no feature data: its surface is finished as one',
              ref: surfaceRef,
            },
            ...(cutter
              ? {
                  'Tool Diameter': finishingTableSeed(
                    matClass,
                    cutter.toolDiameterMm,
                    'ToolDiameterMm',
                  ),
                  ...cutterRunSeeds(cutter, matClass, machinabilityFactor),
                }
              : {}),
            ...machine,
          })
        : null;
    const finishMissing = finish && finish.sec == null ? finish.missing : [];
    if (finishMissing.length > 0)
      warnings.push(
        `Fine Finish Milling not priced — missing real input: ${finishMissing.join('; ')}.`,
      );
    const finishMin = (finish?.sec ?? 0) / 60;

    const drilling = drillHoleGroups(
      holeGroups,
      holeCount,
      materialGrade,
      input.workbook,
      input.machiningCalculators,
      machine,
    );
    const drillingMin = drilling.min;
    if (drilling.missing.length > 0)
      warnings.push(`Drilling not priced for: ${drilling.missing.join('; ')}.`);
    const bores =
      drilling.oversize.length > 0 && drilling.largestDrillMm != null
        ? boreHoleGroups(
            'Boring',
            drilling.oversize,
            drilling.largestDrillMm,
            matClass,
            input.workbook,
            input.machiningCalculators,
            machine,
          )
        : null;
    const boringMin = (bores?.run.sec ?? 0) / 60;
    const boringMissing = bores ? bores.run.missing : [];
    if (boringMissing.length > 0)
      warnings.push(`Boring not priced for: ${boringMissing.join('; ')}.`);

    cncMillingMin = facingMin + roughingMin + finishMin + boringMin;
    unpricedWithoutFeatures.push(
      ...facingMissing,
      ...bulkMissing,
      ...finishMissing,
      ...boringMissing,
    );
    fallbackSteps = [
      ...(faced ? prefixTrace('Facing ·', faced.trace) : []),
      ...(materialRemovalMm3 > 0 ? prefixTrace('Bulk Milling ·', bulk.trace) : []),
      ...(finish ? prefixTrace('Fine Finish Milling ·', finish.trace) : []),
      ...(bores ? prefixTrace('Boring ·', bores.run.trace) : []),
      traceCalc(
        `${realProcessName(machineClass)} cycle time`,
        cncMillingMin * 60,
        's',
        'Facing + Bulk Milling + Fine Finish Milling + Boring',
      ),
    ];
    drillingLineMin = drillingMin;
    drillingSteps = [
      ...prefixTrace('Drilling ·', drilling.trace),
      traceCalc(
        'Drilling cycle time',
        drillingMin * 60,
        's',
        'Each hole group drilled by the Drilling calculator',
      ),
    ];
    drillingLacks = [...drilling.missing];
    drillingRows = drilling.rows;
  }
  const cam =
    input.cam && (input.cam.millMin > 0 || input.cam.drillMin > 0) ? input.cam : null;
  const calcMillMin = cncMillingMin;
  const calcDrillMin = drillingLineMin;
  const noCam = input.camOnly === true && cam == null;
  if (noCam) {
    if (
      cncMillingMin > 0 ||
      unpricedWithoutFeatures.length > 0 ||
      (millRun?.missing.length ?? 0) > 0
    )
      unpricedWithoutFeatures.splice(0, unpricedWithoutFeatures.length, NO_CAM_PROGRAM);
    cncMillingMin = 0;
    if (drillingLineMin > 0 || drillingLacks.length > 0) drillingLacks = [NO_CAM_PROGRAM];
    drillingLineMin = 0;
  }
  const camDrills = cam != null && cam.drillMin > 0;
  if (cam) {
    cncMillingMin = cam.millMin;
    if (camDrills) {
      drillingLineMin = cam.drillMin;
      drillingLacks = [];
    }
    if (cam.unreachedPct > 0) {
      warnings.push(
        `CAM: the generated programs do not reach ${cam.unreachedPct.toFixed(1)}% of the material to remove; that share is not in the machining time.`,
      );
    }
    for (const note of cam.notes) warnings.push(`CAM: ${note}`);
    if (cam.skipped.length > 0)
      warnings.push(
        `CAM: ${cam.skipped.join(', ')} not read completely, so not used for the machining time.`,
      );
  }
  const unpricedOperations = cam
    ? []
    : [
        ...new Set(
          (input.featureOps ?? [])
            .filter(
              (o) =>
                o.missing &&
                !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name) &&
                !MILLING_DRILLING_OPERATIONS.has(o.name),
            )
            .map((o) => o.missing!),
        ),
      ];
  for (const o of input.featureOps ?? []) {
    const camTimed =
      cam != null &&
      (MILLING_DRILLING_OPERATIONS.has(o.name)
        ? camDrills
        : !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name));
    if (o.missing && !camTimed)
      warnings.push(`${o.name} not priced — missing real input: ${o.missing}.`);
  }
  const millLacks =
    cncMillingMin > 0
      ? []
      : noCam
        ? [...unpricedWithoutFeatures]
        : [
            ...(millRun?.missing ?? []),
            ...unpricedOperations,
            ...unpricedWithoutFeatures,
          ];
  const leftToMill = estimatedMilling(cam);
  const machiningStartsAt = processLines.length;
  const millLineMin = cncMillingMin + estimatedMinutes(leftToMill);
  if (millLineMin > 0 || millLacks.length > 0) {
    const setup = millSetup.take(cncMillingMin, true);
    const millLine = makeLine(
      realProcessName(machineClass),
      setup?.cost ?? 0,
      (millLineMin / 60) * mhrRate.rate,
      millLineMin,
      mhrRate,
      input.processIdentityByMachineClass,
      setup?.disclosure,
    );
    if (millRun?.missing.length && !noCam)
      warnings.push(
        `${millLine.process} not priced — missing real input: ${millRun.missing.join('; ')}.`,
      );
    const operationSteps = sequencedSteps(
      (input.featureOps ?? []).filter((o) => !MILLING_DRILLING_OPERATIONS.has(o.name)),
    );
    const millGroups = cam ? catalogGroupsOf(cam, 'mill') : null;
    if (cam) {
      if (millGroups) {
        const inOperations =
          millGroups.reduce(
            (s, g) => s + g.operations.reduce((t, o) => t + o.timeSec, 0),
            0,
          ) / 60;
        processLines.push(
          ...catalogCamLines({
            cam,
            groups: millGroups,
            outsideMin: cncMillingMin - inOperations,
            estimates: leftToMill,
            rate: mhrRate,
            machineClass,
            input,
            warnings,
            take: (() => {
              let given = false;
              return () => {
                if (given) return null;
                given = true;
                return setup;
              };
            })(),
          }),
        );
      } else {
        const steps =
          leftToMill.length === 0
            ? camSteps(cam, 'mill', cncMillingMin, millLine.process)
            : [
                ...camSteps(
                  cam,
                  'mill',
                  cncMillingMin,
                  `${millLine.process}, CAM programs`,
                ),
                ...estimateSteps(leftToMill),
                traceCalc(
                  `${millLine.process} cycle time`,
                  millLineMin * 60,
                  's',
                  "The CAM programs' time and the estimates of what they leave uncut, added",
                ),
              ];
        const camLine = withFeatureGroups(
          {
            ...withTrace(millLine, steps),
            camTime: camTimeOfLine(cam, 'mill', calcMillMin),
          },
          estimateFeatures(leftToMill),
        );
        processLines.push(camLine);
      }
      if (cam.notGenerated.length > 0) {
        processLines.push(
          withTrace(
            makeLine(
              'Not cut by the CAM programs',
              0,
              0,
              0,
              mhrRate,
              input.processIdentityByMachineClass,
            ),
            [],
            [`${CAM_NOT_GENERATED} ${cam.notGenerated.join('; ')}`],
          ),
        );
      }
      processLines.push(
        ...camEstimateLines(
          cam,
          mhrRate,
          input.wireEdmRate,
          input.processIdentityByMachineClass,
        ),
      );
    } else {
      const millLineCosted = noCam
        ? withTrace(millLine, [], millLacks)
        : millRun
          ? withRun(millLine, millRun, operationSteps, unpricedOperations)
          : withTrace(millLine, fallbackSteps, millLacks);
      processLines.push(millLineCosted);
    }
  }
  if (drillingLineMin > 0 || drillingLacks.length > 0) {
    const drillRate = {
      ...mhrRate,
      hostMachineClass: mhrRate.hostMachineClass ?? mhrRate.machineClass,
    };
    const setup = millSetup.take(drillingLineMin);
    const drillLine = makeLine(
      resolveOperationName(
        machineClass,
        'Drilling',
        input.realOperationCategories,
        warnings,
      ),
      setup?.cost ?? 0,
      (drillingLineMin / 60) * mhrRate.rate,
      drillingLineMin,
      drillRate,
      input.processIdentityByMachineClass,
      setup?.disclosure,
    );
    if (drillingLacks.length > 0)
      warnings.push(
        `${drillLine.process} not priced — missing real input: ${drillingLacks.join('; ')}.`,
      );
    const drillGroups = cam && camDrills ? catalogGroupsOf(cam, 'drill') : null;
    if (cam && drillGroups) {
      processLines.push(
        ...catalogCamLines({
          cam,
          groups: drillGroups,
          outsideMin: 0,
          estimates: [],
          rate: mhrRate,
          machineClass,
          input,
          warnings,
          take: (() => {
            let given = false;
            return () => {
              if (given) return null;
              given = true;
              return setup;
            };
          })(),
        }),
      );
    } else if (cam && camDrills) {
      const camLine = {
        ...withTrace(
          drillLine,
          camSteps(cam, 'drill', drillingLineMin, drillLine.process),
        ),
        camTime: camTimeOfLine(cam, 'drill', calcDrillMin),
      };
      processLines.push(withFeatureGroups(camLine, drillingRows));
    } else {
      const drillCosted = noCam
        ? withTrace(drillLine, [], drillingLacks)
        : drillingRun
          ? withRun(drillLine, drillingRun, drillingSteps, drillingLacks)
          : withTrace(drillLine, drillingSteps, drillingLacks);
      processLines.push(withFeatureGroups(drillCosted, noCam ? [] : drillingRows));
    }
  }
  if (cncMillingMin <= 0 && drillingLineMin <= 0 && !noCam) {
    warnings.push('Volume data unavailable — milling time estimated at 0');
  }

  const partSetupLine = computePartSetupLine(
    input,
    mhrRate,
    billetWeightKg,
    warnings,
    millSetup.take,
    clamp,
  );
  if (partSetupLine) processLines.splice(machiningStartsAt, 0, partSetupLine);

  const threadCount = threads.reduce((s, t) => s + t.count, 0);
  const tapping = tapThreadGroups(
    threads,
    matClass,
    input.workbook,
    input.machiningCalculators,
    spindleLimitSeed(
      tappingRate.maxSpindleRpm != null ? tappingRate : mhrRate,
      input.location,
    ),
  );
  const camTaps = cam != null && cam.tapMin > 0;
  const tapsWithoutCam =
    input.camOnly === true && !camTaps && (tapping.min > 0 || tapping.missing.length > 0);
  const tappingMin =
    cam != null && camTaps ? cam.tapMin : tapsWithoutCam ? 0 : tapping.min;
  if (tapping.missing.length > 0 && !camTaps && !tapsWithoutCam)
    warnings.push(`Tapping not priced for: ${tapping.missing.join('; ')}.`);
  if (tappingMin > 0 || tapsWithoutCam || (tapping.missing.length > 0 && !camTaps)) {
    const hostSetup = tappingRate.hostMachineClass ? millSetup.take(tappingMin) : null;
    const tapSetupResolution = tappingRate.hostMachineClass
      ? null
      : resolveSetupMinutes({
          process: 'Tapping',
          machineSetupTimeHr: tappingRate.setupTimeHr,
          machineName: tappingRate.machineName,
        });
    if (tapSetupResolution?.warning) warnings.push(tapSetupResolution.warning);
    const tapSetupMin = tapSetupResolution?.setupMin ?? 0;
    const tapSetup = hostSetup
      ? hostSetup.cost
      : ((tapSetupMin / 60) * tappingRate.rate) / Math.max(batchSize, 1);
    const tapRun = (tappingMin / 60) * tappingRate.rate;
    const tapLine = makeLine(
      resolveOperationName(
        tappingRate.hostMachineClass ?? tappingRate.machineClass,
        'Tapping',
        input.realOperationCategories,
        warnings,
      ),
      tapSetup,
      tapRun,
      tappingMin,
      tappingRate,
      input.processIdentityByMachineClass,
      hostSetup
        ? hostSetup.disclosure
        : tapSetupResolution
          ? { setupTimeMin: tapSetupMin, setupTimeSource: tapSetupResolution.source }
          : undefined,
    );
    if (cam != null && camTaps) {
      const camLine = {
        ...withTrace(tapLine, camSteps(cam, 'tap', tappingMin, tapLine.process)),
        camTime: camTimeOfLine(cam, 'tap', tapping.min),
      };
      processLines.push(withFeatureGroups(camLine, tapping.groups));
    } else if (tapsWithoutCam) {
      processLines.push(withTrace(tapLine, [], [cam ? NO_CAM_TAPPING : NO_CAM_PROGRAM]));
    } else {
      processLines.push(withFeatureGroups(withRun(tapLine, tapping), tapping.groups));
    }
  }

  const deburrLine = computeDeburringLine(input, deburrRate, matClass, warnings);
  if (deburrLine) processLines.push(deburrLine);

  const rules = capabilityRulesOrWarn(input, warnings);
  const needsJigGrind =
    rules != null &&
    tightestToleranceMm != null &&
    tightestToleranceMm > 0 &&
    tightestToleranceMm <= rules.jigBorePositionToleranceMm &&
    isRealHeatTreatmentCallout(input.heatTreatment);
  if (needsJigGrind) {
    const jigGrindLine = computeJigGrindLine(
      input.machiningCalculators,
      rules,
      holeGroups,
      input.internalGrindingParams,
      matClass,
      input.jigGrindRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
    if (jigGrindLine) processLines.push(jigGrindLine);
  } else if (rules) {
    const jigBoreLine = computeJigBoreLine(
      input.machiningCalculators,
      tightestToleranceMm,
      rules,
      holeGroups,
      matClass,
      input.jigBoreTable,
      input.jigBoreRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
    if (jigBoreLine) processLines.push(jigBoreLine);
  }

  const internalGrindingLine =
    rules &&
    computeInternalGrindingLine(
      input.machiningCalculators,
      input.tightestRaMicron,
      rules,
      holeGroups,
      input.internalGrindingParams,
      matClass,
      input.internalGrindingRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
  if (internalGrindingLine) processLines.push(internalGrindingLine);
  const surfaceGrindingLine =
    rules &&
    computeSurfaceGrindingLine(
      input.machiningCalculators,
      input.tightestRaMicron,
      rules,
      input.planarFaces,
      input.surfaceGrindingParams,
      matClass,
      input.surfaceGrindingRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
  if (surfaceGrindingLine) processLines.push(surfaceGrindingLine);
  const rotaryBroachingLine = computeRotaryBroachingLine(
    input,
    machineClass,
    matClass,
    warnings,
    millSetup.take,
  );
  if (rotaryBroachingLine) processLines.push(rotaryBroachingLine);

  if (
    !cam &&
    tightestToleranceMm != null &&
    tightestToleranceMm > (rules?.jigBorePositionToleranceMm ?? 0) &&
    tightestToleranceMm <= TIGHT_TOLERANCE_REAM_THRESHOLD_MM &&
    holeGroups.length > 0
  ) {
    processLines.push(
      computeReamingLine(
        input.machiningCalculators,
        holeGroups,
        matClass,
        input.workbook,
        mhrRate,
        batchSize,
        warnings,
        input.processIdentityByMachineClass,
        millSetup.take,
        input.location,
      ),
    );
  }
  if (!millSetup.charged() && setupCostVal > 0) {
    warnings.push(
      `${realProcessName(machineClass)}: setup not charged — nothing on the machine has a cycle time for this part.`,
    );
  }

  const gunDrillLine = cam
    ? null
    : computeDeepHoleLine(
        input.machiningCalculators,
        'Gun Drilling',
        input.gunDrillCandidates,
        (d) =>
          gunDrillingLookupSeeds(
            { matClass, gunDrillTable: input.gunDrillTable },
            { 'Hole Diameter': d },
          ),
        input.gunDrillRate,
        batchSize,
        warnings,
        input.processIdentityByMachineClass,
      );
  if (gunDrillLine) processLines.push(gunDrillLine);

  const deepBoreLine = cam
    ? null
    : computeDeepHoleLine(
        input.machiningCalculators,
        'Deep Bore Machine',
        input.deepBoreCandidates,
        (d) =>
          deepBoreLookupSeeds(
            { matClass, deepBoreMaterials: input.deepBoreMaterials },
            { 'Hole Diameter': d },
          ),
        input.deepBoreRate,
        batchSize,
        warnings,
        input.processIdentityByMachineClass,
      );
  if (deepBoreLine) processLines.push(deepBoreLine);

  const keywayLine = computeKeywayBroachingLine(
    input.machiningCalculators,
    input.keywayCandidates,
    input.keywayBroach,
    matClass,
    input.broachRate,
    batchSize,
    warnings,
    input.processIdentityByMachineClass,
  );
  if (keywayLine) processLines.push(keywayLine);

  const wireEdmLine = computeWireEdmLine(
    input.machiningCalculators,
    input.wireEdmCandidates,
    input.wireEdmParams,
    matClass,
    input.wireEdmRate,
    batchSize,
    warnings,
    input.processIdentityByMachineClass,
    input.tightestRaMicron,
    input.wireRecorded ?? null,
  );
  if (wireEdmLine) processLines.push(wireEdmLine);

  const surfaceLine = computeSurfaceTreatmentLine(
    surfaceTreatment,
    surfaceArea,
    batchSize,
    location,
    warnings,
    input.surfaceTreatmentDbRate,
  );
  if (surfaceLine) processLines.push(surfaceLine);

  processLines.push(
    computeInspectionLine(
      input.inspectedFeatures ?? [],
      inspectionRate,
      batchSize,
      input.machiningCalculators,
      warnings,
      input.processIdentityByMachineClass,
      input.workbook,
      matClass,
      input.inspection,
    ),
  );

  warnings.push(...missingOperatorLabourWarnings(processLines));
  const totalProcessCost = processLines.reduce((s, l) => s + l.totalCost, 0);
  const totalCost = materialCost + totalProcessCost;
  const totalMin = r2(processLines.reduce((s, l) => s + l.cycleTimeMin, 0));

  const utilizationPct = r2(
    billetWeightKg > 0
      ? Math.min(100, Math.max(0, (finishedWeightKg / billetWeightKg) * 100))
      : 0,
  );
  const chipScrapPct = r2(100 - utilizationPct);
  if (chipScrapPct > 65) {
    warnings.push(
      `Chip loss ${chipScrapPct.toFixed(0)}% — over 65% of the billet is machined away. ` +
        'Verify bounding box orientation and part weight; a near-net blank (extrusion/casting) may fit better.',
    );
  }

  const sustainability = computeSustainability(
    materialGrade,
    materialCostPerKg,
    finishedWeightKg,
    stockWeightKg,
    batchSize,
    processLines,
  );

  return {
    materialCost,
    materialGrade: materialGrade ?? 'Unknown',
    grossWeightKg: stockWeightKg,
    materialCostPerKg,
    materialSource,
    processLines,
    totalProcessCost,
    totalCost,
    cycleTimes: {
      laserMin: r2(cncMillingMin),
      pressBrakeMin: r2(setupMin),
      tappingMin: r2(tappingMin),
      deburrMin: r2(deburrLine?.cycleTimeMin ?? 0),
      totalMin,
    },
    batchSize,
    family,
    warnings,
    ratesSource: RATES_SOURCE_LABEL,
    sustainability,
    setupCount,
    ...(planned ? { setupPlan: setupPlanOf(planned, mhrRate) } : {}),
    ...held,
    materialRemoval: {
      billetWeightKg,
      finishedWeightKg: r3(finishedWeightKg),
      utilizationPct,
      chipScrapPct,
    },
  };
}

export function computeTurningCostSummary(
  input: MachiningCostInput,
  machineClass: MachineClassId,
): CostSummaryDto {
  const summary = turningCostSummary(input, machineClass);
  return input.fromDrawing ? measuredFromDrawing(summary) : summary;
}

function turningCostSummary(
  input: MachiningCostInput,
  machineClass: MachineClassId,
): CostSummaryDto {
  const {
    volume,
    maxLength,
    maxWidth,
    maxHeight,
    holeCount,
    holeGroups,
    materialGrade,
    materialCostPerKg,
    materialDensityKgM3,
    materialSource,
    threads,
    tightestToleranceMm,
    gdtFeatureCount,
    batchSize,
    family,
    finishedWeightKg,
    mhrRate,
    tappingRate,
    deburrRate,
    inspectionRate,
    surfaceTreatment,
  } = input;

  const drilledHoleCount =
    holeGroups.length > 0 ? holeGroups.reduce((s, g) => s + g.count, 0) : holeCount;

  const warnings: string[] = [];
  const processLines: ProcessLineCost[] = [];
  const matClass = detectMaterialClass(materialGrade);

  if (materialGrade && /sheet|plate/i.test(materialGrade)) {
    warnings.push(
      `Material "${materialGrade}" looks like a sheet/plate product form — this part is machined. ` +
        'Re-run Auto-Fill or set the material grade to a bar/billet grade for accurate cost.',
    );
  }

  const location = input.location ?? '__default__';

  const barVolMm3 = input.blankResult?.billetVolMm3 ?? 0;
  const barWeightKg = r3((barVolMm3 / 1e9) * materialDensityKgM3);
  const stockWeightKg =
    input.blankResult?.purchasedVolMm3 != null
      ? r3((input.blankResult.purchasedVolMm3 / 1e9) * materialDensityKgM3)
      : barWeightKg;
  const materialCost = stockWeightKg * materialCostPerKg;

  if (!materialGrade)
    warnings.push('Material grade not set — default mild steel rates applied');
  if (!input.blankResult) warnings.push(NO_STOCK_WARNING);
  if (volume > 0 && barVolMm3 > 0 && volume > barVolMm3) {
    warnings.push(
      'CAD part volume exceeds the bar-stock volume — geometry or unit data is inconsistent; material cost and chip loss are unreliable until the model is re-analysed.',
    );
  }

  const setupCount = SETUP_COUNT[machineClass];
  const held = workholdingOf(
    input,
    machineClass,
    mhrRate,
    setupCount,
    input.turnedGeometry
      ? {
          diameterMm: input.turnedGeometry.diameterMm,
          lengthMm: input.turnedGeometry.lengthMm,
          throughBoreMm: input.turnedGeometry.throughBoreMm ?? null,
        }
      : null,
  );
  const setupResolution = setupWithWorkholder(
    resolveSetupMinutes({
      process: realProcessName(machineClass),
      machineSetupTimeHr: mhrRate.setupTimeHr,
      machineName: mhrRate.machineName,
    }),
    held.machiningWorkholding,
  );
  if (setupResolution.warning) warnings.push(setupResolution.warning);
  const setupMin = setupResolution.setupMin / Math.max(batchSize, 1);
  const setupCostVal = (setupMin / 60) * mhrRate.rate;
  const setupDisclosure = {
    setupTimeMin: setupResolution.setupMin,
    setupTimeSource: setupResolution.source,
  };
  const setupTrace = setupTraceSteps(setupResolution, mhrRate, batchSize, input.location);

  const materialRemovalMm3 = Math.max(0, barVolMm3 - volume);
  const turned = input.turnedGeometry;
  const partDiameterMm = turned?.diameterMm ?? Math.max(maxWidth, maxHeight);
  const partLengthMm = turned?.lengthMm ?? maxLength;
  const partDiameterSource = turned?.diameterSource ?? 'CAD: bounding-box cross-section';
  const partLengthSource = turned?.lengthSource ?? 'CAD: bounding-box length';
  const turningStock = input.blankResult?.turningStock ?? null;
  const turnedRingsOfPart = turned?.rings ?? [];
  const turnedPart = {
    diameterMm: partDiameterMm,
    lengthMm: partLengthMm,
    diameterSource: partDiameterSource,
    lengthSource: partLengthSource,
    rings: turned?.rings,
  };
  const blankDiameterMm =
    turningStock && turnedRingsOfPart.length > 0
      ? Math.max(
          ...turnedRingsOfPart.map(
            (ring) => ring.diameterMm + 2 * (turningStock.radialStockMm[ring.id] ?? 0),
          ),
        )
      : 0;
  const barDiameterMm = turningStock
    ? blankDiameterMm
    : (input.blankResult?.barDiameterMm ?? 0);
  const barDiameterSource = `${input.blankResult?.sizeSource ?? 'The stock chosen for the part'}: ${input.blankResult?.sizeLabel ?? 'none'}`;
  const barMissing =
    barDiameterMm > 0
      ? null
      : turningStock
        ? `the part's turned diameters (none is recognised in its analysis, so the stock ${input.blankResult?.sizeLabel ?? 'the blank'} leaves over them is not known)`
        : input.blankResult
          ? `bar stock for this part (the stock chosen is ${input.blankResult.sizeLabel}, which a lathe does not turn from)`
          : 'bar stock for this part (no stock is chosen)';
  const cylinders = barMissing
    ? []
    : turningStock
      ? cylindersToTurnFromBlank(turnedPart, turningStock)
      : cylindersToTurn(turnedPart, barDiameterMm);

  const roughExtraTrace: CalculationTraceStep[] = [];
  const turningMissing: string[] = [];
  if (barMissing) turningMissing.push(barMissing);
  if (turningStock && !barMissing) {
    const notRead = turnedRingsOfPart.filter((ring) =>
      turningStock.notReadRingIds.includes(ring.id),
    );
    if (notRead.length > 0)
      turningMissing.push(
        `the stock the blank leaves over ${notRead.map(ringLabel).join(', ')} (not read from the blank's model)`,
      );
  }
  const lathe = { ...spindleLimitSeed(mhrRate, input.location) };
  const stockRef = (field: string, value: number): SourceRef =>
    calculationRef(`${field}: the stock chosen for the part`, [
      inputStep(
        'Stock',
        null,
        input.blankResult?.sizeLabel ?? 'none',
        input.blankResult?.sizeSource ?? 'The stock chosen for the part',
      ),
      resultStep(
        field,
        'mm',
        value,
        field === 'Bar Diameter'
          ? "The bar's diameter (the circle round its corners)"
          : 'The stock left on each end of the piece',
      ),
    ]);
  const blankDiameterRef = (): SourceRef =>
    calculationRef(
      "Blank diameter: the largest the blank carries over the part's turned diameters",
      [
        ...turnedRingsOfPart.flatMap((ring) => {
          const stock = turningStock?.radialStockMm[ring.id] ?? 0;
          return [
            inputStep(
              `${ringLabel(ring)}: stock on the radius`,
              'mm',
              stock,
              turningStock?.source ?? '',
              ring.faceIds.length > 0
                ? { kind: 'faces', label: ringLabel(ring), faceIds: [...ring.faceIds] }
                : undefined,
            ),
          ];
        }),
        resultStep(
          'Blank Diameter',
          'mm',
          barDiameterMm,
          'The largest of: turned diameter + 2 x the stock on its radius',
        ),
      ],
    );
  const bar: Record<string, CalcSeed> = {
    'Bar Diameter': turningStock
      ? {
          value: barDiameterMm,
          source: `${turningStock.source}: the blank's largest diameter over the part's turned diameters`,
          ref: blankDiameterRef(),
        }
      : {
          value: barDiameterMm,
          source: barDiameterSource,
          ref:
            input.blankResult?.barDiameterRef ?? stockRef('Bar Diameter', barDiameterMm),
        },
  };
  const turnedFrom = (cylinder: TurnedCylinder): Record<string, CalcSeed> => {
    const from = cylinder.fromBlank;
    if (!from || !turningStock) return bar;
    const faces: SourceRef | undefined =
      cylinder.ring && cylinder.ring.faceIds.length > 0
        ? { kind: 'faces', label: cylinder.label, faceIds: [...cylinder.ring.faceIds] }
        : undefined;
    return {
      'Bar Diameter': {
        value: from.diameterMm,
        source: `${turningStock.source}: the blank's surface over ${cylinder.label}, ${r3(from.radialStockMm)} mm of stock on the radius`,
        ref: calculationRef(`Diameter ${cylinder.label} is turned down from`, [
          inputStep(
            'Turned Diameter',
            'mm',
            cylinder.diameterMm,
            cylinder.diameterSource,
            faces,
          ),
          inputStep(
            'Stock on the radius',
            'mm',
            from.radialStockMm,
            `${turningStock.source}: the greatest stock in front of this diameter's faces`,
            faces,
          ),
          resultStep(
            'Diameter turned down from',
            'mm',
            from.diameterMm,
            'Turned Diameter + 2 x Stock on the radius',
          ),
        ]),
      },
    };
  };
  const workbookRun = (operation: string, seeds: Record<string, CalcSeed>) => {
    const all = {
      ...seeds,
      ...lathe,
      ...approachSeed(input.machiningCalculators, operation),
    };
    const lookups = workbookSeeds(input.workbook, operation, machineClass, matClass, all);
    const run = runMachiningCalculator(input.machiningCalculators, operation, {
      ...all,
      ...lookups.seeds,
    });
    return lookups.missing.length > 0
      ? { ...run, sec: null, missing: [...new Set([...lookups.missing, ...run.missing])] }
      : run;
  };
  const turnedRuns = cylinders.map((cylinder) => {
    const geometry = turnedCylinderSeeds(cylinder);
    return {
      cylinder,
      rough: workbookRun('Rough Turning', { ...geometry, ...turnedFrom(cylinder) }),
      finish: workbookRun('Finish Turning', { ...geometry, ...turnedFrom(cylinder) }),
    };
  });
  const rough = turningWork(
    'Rough Turning',
    turnedRuns.map((r) => ({ cylinder: r.cylinder, run: r.rough })),
  );
  const finish = turningWork(
    'Finish Turning',
    turnedRuns.map((r) => ({ cylinder: r.cylinder, run: r.finish })),
  );
  let roughTurningMin = (rough.run.sec ?? 0) / 60;
  const finishTurningMin = (finish.run.sec ?? 0) / 60;
  let roughStations = 1;

  if (input.roughTurningOpSplit?.dataFound && roughTurningMin > 0 && barVolMm3 > 0) {
    const removalRatio = materialRemovalMm3 / barVolMm3;
    if (
      input.roughTurningOpSplit.thresholdRatio != null &&
      removalRatio >= input.roughTurningOpSplit.thresholdRatio
    ) {
      const n = input.roughTurningOpSplit.numberOfOperations;
      if (n > 1) {
        roughStations = n;
        roughTurningMin = roughTurningMin / n;
        roughExtraTrace.push(
          traceInput(
            'Stations sharing the rough turning',
            n,
            null,
            `tblMultiSpindleOpSplitting: ${mhrRate.numberSpindles} spindles, removal ratio ${(removalRatio * 100).toFixed(0)}% ≥ threshold`,
            true,
          ),
          traceCalc(
            'Rough turning per part',
            roughTurningMin * 60,
            's',
            'Cycle Time / Stations sharing the rough turning',
          ),
        );
        warnings.push(
          `Rough Turning split across ${n} stations (real removed-volume ratio ${(removalRatio * 100).toFixed(0)}% ≥ real threshold ${(input.roughTurningOpSplit.thresholdRatio * 100).toFixed(0)}%, per this machine's real ${mhrRate.numberSpindles}-spindle op-splitting data) — per-part time divided accordingly, not a full station-scheduling simulation.`,
        );
      }
    }
  }
  if (mhrRate.numberSpindles != null) {
    const machineId = machineRecordId(mhrRate);
    const machineSeed = (
      value: number | null | undefined,
      field: string,
    ): CalcSeed | undefined =>
      value != null
        ? {
            value,
            source: `Machine: ${mhrRate.machineName ?? 'selected machine'} ${field} (mhr_records)`,
            ...(machineId
              ? {
                  ref: {
                    kind: 'machine' as const,
                    machineId,
                    machineName: mhrRate.machineName ?? '',
                    machineClass: mhrRate.machineClass,
                    location: input.location ?? null,
                    column: field,
                  },
                }
              : {}),
          }
        : undefined;
    const indexSeeds = Object.fromEntries(
      Object.entries({
        'Drum Index Time': machineSeed(mhrRate.drumIndexTimeS, 'drum_index_time_s'),
        'Transfer Time': machineSeed(mhrRate.transferTimeS, 'transfer_time_s'),
        'Stock Feed Time': machineSeed(mhrRate.stockFeedTimeS, 'stock_feed_time_s'),
        'Speed Synchronization Time': machineSeed(
          mhrRate.speedSynchronizationTimeS,
          'speed_synchronization_time_s',
        ),
      }).filter(([, v]) => v !== undefined),
    ) as Record<string, CalcSeed>;
    if (Object.keys(indexSeeds).length > 0) {
      const run = runMachiningCalculator(
        input.machiningCalculators,
        'Index Transfer',
        indexSeeds,
      );
      const indexCycleMin = (run.sec ?? 0) / 60;
      processLines.push(
        withRun(
          makeLine(
            resolveOperationName(
              machineClass,
              'Index Transfer',
              input.realOperationCategories,
              warnings,
            ),
            0,
            (indexCycleMin / 60) * mhrRate.rate,
            indexCycleMin,
            mhrRate,
            input.processIdentityByMachineClass,
          ),
          run,
        ),
      );
    }
  }
  const latheSetup = machineSetupOnce({
    cost: setupCostVal,
    disclosure: setupDisclosure,
  });
  const latheCam = input.latheCam ?? null;
  if (latheCam) {
    for (const note of latheCam.notes) warnings.push(`CAM: ${note}`);
    if (latheCam.skipped.length > 0)
      warnings.push(
        `CAM: ${latheCam.skipped.join(', ')} not read completely, so not used for the turning time.`,
      );
  }
  const camTimed = new Set<string>(LATHE_CAM_LINES);
  const leftToMill = estimatedMilling(latheCam);
  const leftToMillMin = estimatedMinutes(leftToMill);
  const camCuts = (operation: LatheCamLine): boolean =>
    (latheCam?.minutes[operation] ?? 0) > 0;
  const latheLine = (
    operation: string,
    min: number,
    run: LineRun,
    extraTrace: CalculationTraceStep[] = [],
    extraMissing: string[] = [],
    setupEvenWithoutTime = false,
  ): ProcessLineCost | null => {
    const programsMin = latheCam?.minutes[operation as LatheCamLine];
    const estimateMin = latheCam && operation === 'Bulk Milling' ? leftToMillMin : 0;
    const camMin = estimateMin > 0 ? (programsMin ?? 0) + estimateMin : programsMin;
    if (
      input.camOnly === true &&
      camTimed.has(operation) &&
      !(camMin != null && camMin > 0)
    ) {
      if (latheCam) {
        if (min > 0)
          warnings.push(
            `CAM: the lathe programs cut no ${operation}; the calculators' ${Math.round(min * 60)} s are not in the time.`,
          );
        return null;
      }
      const setup = latheSetup.take(0, setupEvenWithoutTime);
      return withTrace(
        makeLine(
          resolveOperationName(
            machineClass,
            operation,
            input.realOperationCategories,
            warnings,
          ),
          setup?.cost ?? 0,
          0,
          0,
          mhrRate,
          input.processIdentityByMachineClass,
          setup?.disclosure,
        ),
        setup ? setupTrace : [],
        [NO_CAM_PROGRAM],
      );
    }
    if (latheCam && camMin != null && camMin > 0) {
      const camSetup = latheSetup.take(camMin, setupEvenWithoutTime);
      const line = makeLine(
        resolveOperationName(
          machineClass,
          operation,
          input.realOperationCategories,
          warnings,
        ),
        camSetup?.cost ?? 0,
        (camMin / 60) * mhrRate.rate,
        camMin,
        mhrRate,
        input.processIdentityByMachineClass,
        camSetup?.disclosure,
      );
      const steps =
        estimateMin > 0
          ? [
              ...latheCamSteps(
                latheCam,
                operation as LatheCamLine,
                programsMin ?? 0,
                `${line.process}, CAM programs`,
              ),
              ...estimateSteps(leftToMill),
              traceCalc(
                `${line.process} cycle time`,
                camMin * 60,
                's',
                "The CAM programs' time and the estimates of what they leave uncut, added",
              ),
            ]
          : latheCamSteps(latheCam, operation as LatheCamLine, camMin, line.process);
      return {
        ...withTrace(line, camSetup ? [...steps, ...setupTrace] : steps),
        camTime: latheCamTimeOfLine(latheCam, operation as LatheCamLine, min),
      };
    }
    const setup = latheSetup.take(min, setupEvenWithoutTime);
    return withRun(
      makeLine(
        resolveOperationName(
          machineClass,
          operation,
          input.realOperationCategories,
          warnings,
        ),
        setup?.cost ?? 0,
        (min / 60) * mhrRate.rate,
        min,
        mhrRate,
        input.processIdentityByMachineClass,
        setup?.disclosure,
      ),
      run,
      setup ? [...extraTrace, ...setupTrace] : extraTrace,
      extraMissing,
    );
  };
  const pushLathe = (
    line: ProcessLineCost | null,
    dress: (line: ProcessLineCost) => ProcessLineCost = (l) => l,
  ): void => {
    if (line) processLines.push(dress(line));
  };
  const blankEnds =
    turningStock && !barMissing ? (turningStock.endStockMm ?? null) : null;
  const endsWithStock = blankEnds ? blankEnds.filter((mm) => mm > 0) : [];
  if (turningStock && !barMissing && blankEnds && endsWithStock.length === 0) {
    warnings.push(
      "The blank leaves no stock on the part's ends: they are left as the blank made them, and no end is faced.",
    );
  } else if (!barMissing) {
    const endAllowance = input.blankResult?.endAllowanceMm;
    const stockSource = input.blankResult?.sizeSource ?? 'The stock chosen for the part';
    const facesDefault = calculatorDefaultSeed(
      input.machiningCalculators,
      'End Facing',
      'Faces',
    ) ?? {
      value: 2,
      source:
        'Both ends of the part (Machining calculator workbook, Facing sheet: No of uses 2)',
    };
    const openBores = facedEndBores({
      barDiameterMm,
      tubeBoreMm: !turningStock ? (input.blankResult?.tubeIdMm ?? null) : null,
      partThroughBoreMm: turned?.throughBoreMm ?? null,
      blankBoreStockMm: turningStock ? (turningStock.throughBoreStockMm ?? null) : null,
      fromBlank: !!turningStock,
    });
    const THROUGH_BORE_SOURCE =
      'CAD: the hole through the whole part on its turning axis (the largest round that passes it)';
    const boreSeed = (bore: FacedEndBore | null): Record<string, CalcSeed> => {
      if (!bore) return {};
      if (bore.kind === 'tube') {
        return {
          'Bore Diameter': {
            value: bore.diameterMm,
            source: `${stockSource}: the tube's bore (the facing tool stops at it)`,
            ref: calculationRef('Bore Diameter: the tube chosen for the part', [
              inputStep(
                'Stock',
                null,
                input.blankResult?.sizeLabel ?? 'tube',
                stockSource,
              ),
              resultStep('Bore Diameter', 'mm', bore.diameterMm, "The tube's bore"),
            ]),
          },
        };
      }
      if (bore.kind === 'blank') {
        const blankSource = turningStock?.source ?? stockSource;
        return {
          'Bore Diameter': {
            value: bore.diameterMm,
            source: `${blankSource}: the blank's own bore, ${r3(bore.stockMm ?? 0)} mm of stock on the radius of the part's Ø${r3(bore.partBoreMm ?? 0)} mm through bore (the facing tool stops at it)`,
            ref: calculationRef("Bore Diameter: the blank's own bore", [
              inputStep(
                "Part's through bore",
                'mm',
                bore.partBoreMm ?? 0,
                THROUGH_BORE_SOURCE,
              ),
              inputStep(
                'Stock on the radius',
                'mm',
                bore.stockMm ?? 0,
                `${blankSource}: the greatest stock the blank leaves on the walls of the part's bores on its turning axis`,
              ),
              resultStep(
                'Bore Diameter',
                'mm',
                bore.diameterMm,
                "Part's through bore - 2 x Stock on the radius",
              ),
            ]),
          },
        };
      }
      return {
        'Bore Diameter': {
          value: bore.diameterMm,
          source: `CAD: the part's own through bore, made in the first holding (the facing tool stops at it on the second end)`,
          ref: calculationRef("Bore Diameter: the part's own through bore", [
            inputStep('Through bore', 'mm', bore.diameterMm, THROUGH_BORE_SOURCE),
            resultStep(
              'Bore Diameter',
              'mm',
              bore.diameterMm,
              'The bore is drilled and bored in the first holding: the end faced second is open at it',
            ),
          ]),
        },
      };
    };
    const facingStock: Record<string, CalcSeed> = turningStock
      ? blankEnds
        ? {
            'Facing Stock': {
              value: Math.max(...endsWithStock),
              source: `${turningStock.source}: the stock the blank leaves on the part's ends (${blankEnds.map((mm) => `${r3(mm)} mm`).join(' and ')}); the greater is faced off`,
              ref: calculationRef(
                "Facing Stock: the stock the blank leaves on the part's ends",
                [
                  inputStep(
                    'Stock on one end',
                    'mm',
                    blankEnds[0],
                    `${turningStock.source}: the blank's extent past the part's along the turning axis`,
                  ),
                  inputStep(
                    'Stock on the other end',
                    'mm',
                    blankEnds[1],
                    `${turningStock.source}: the blank's extent past the part's along the turning axis`,
                  ),
                  resultStep(
                    'Facing Stock',
                    'mm',
                    Math.max(...endsWithStock),
                    'The greater of the two ends',
                  ),
                ],
              ),
            },
          }
        : {}
      : endAllowance != null
        ? {
            'Facing Stock': {
              value: endAllowance,
              source: `${stockSource}: the end allowance left on each end of the piece`,
              ref:
                input.blankResult?.endAllowanceRef ??
                stockRef('Facing Stock', endAllowance),
            },
          }
        : {};
    const faces: CalcSeed | null = turningStock
      ? blankEnds
        ? {
            value: endsWithStock.length,
            source: `${turningStock.source}: the ends of the part the blank leaves stock on`,
            ref: calculationRef('Faces: the ends of the part the blank leaves stock on', [
              inputStep(
                'Stock on one end',
                'mm',
                blankEnds[0],
                `${turningStock.source}: the blank's extent past the part's along the turning axis`,
              ),
              inputStep(
                'Stock on the other end',
                'mm',
                blankEnds[1],
                `${turningStock.source}: the blank's extent past the part's along the turning axis`,
              ),
              resultStep(
                'Faces',
                null,
                endsWithStock.length,
                'The ends that carry stock',
              ),
            ]),
          }
        : null
      : facesDefault;
    const endBores =
      faces?.value === 2 ? [openBores.first, openBores.second] : [openBores.first];
    const sameBore = endBores.every(
      (bore) => (bore?.diameterMm ?? 0) === (endBores[0]?.diameterMm ?? 0),
    );
    const runs: { label: string; run: ReturnType<typeof workbookRun> }[] = sameBore
      ? [
          {
            label: 'Both ends',
            run: workbookRun('End Facing', {
              ...bar,
              ...boreSeed(endBores[0] ?? null),
              ...facingStock,
              ...(faces ? { Faces: faces } : {}),
            }),
          },
        ]
      : endBores.map((bore, i) => ({
          label: i === 0 ? 'First end' : 'Second end',
          run: workbookRun('End Facing', {
            ...bar,
            ...boreSeed(bore),
            ...facingStock,
            Faces: {
              value: 1,
              source:
                'This end of the part: the two ends are timed apart, the hole open in each differs',
            },
          }),
        }));
    const facingRun = sumRuns(runs, 'End Facing cycle time');
    const facing =
      turningStock && !blankEnds
        ? {
            ...facingRun,
            sec: null,
            missing: [
              "the stock the blank leaves on the part's ends (not read: the part's turning axis is not one of the model's own axes, or the blank was compared before the two models' exact extents were kept)",
            ],
          }
        : facingRun;
    const facingMin = (facing.sec ?? 0) / 60;
    if (facing.missing.length > 0)
      warnings.push(
        `End facing not priced — missing real input: ${facing.missing.join('; ')}.`,
      );
    pushLathe(latheLine('End Facing', facingMin, facing), (line) => line);
  }

  const turningGaps = [
    ...new Set([...turningMissing, ...rough.run.missing, ...finish.run.missing]),
  ];
  if (turningGaps.length > 0)
    warnings.push(`Turning not priced — missing real input: ${turningGaps.join('; ')}.`);
  if (
    roughTurningMin > 0 ||
    turningMissing.length > 0 ||
    rough.run.missing.length > 0 ||
    camCuts('Rough Turning')
  ) {
    pushLathe(
      latheLine(
        'Rough Turning',
        roughTurningMin,
        rough.run,
        roughExtraTrace,
        turningMissing,
        true,
      ),
      (line) =>
        withFeatureGroups(
          line,
          rough.rings.map((ring) => ({ ...ring, timeSec: ring.timeSec / roughStations })),
        ),
    );
  }
  if (
    finishTurningMin > 0 ||
    finish.run.missing.length > 0 ||
    camCuts('Finish Turning')
  ) {
    pushLathe(latheLine('Finish Turning', finishTurningMin, finish.run), (line) =>
      withFeatureGroups(line, finish.rings),
    );
  }

  if ((input.turnedGrooves ?? []).length > 0) {
    const mm = (v: number | null) =>
      v == null ? '?' : String(Math.round(v * 1000) / 1000);
    const runs = (input.turnedGrooves ?? []).map((g) => {
      const label = `Ø${mm(g.diameterMm)} groove ${mm(g.widthMm)} x ${mm(g.depthMm)} mm`;
      const ref =
        g.faceIds.length > 0
          ? { ref: { kind: 'faces' as const, label, faceIds: [...g.faceIds] } }
          : {};
      if (g.lacks.length > 0) {
        const run: CalcRun = {
          ...EMPTY_RUN,
          missing: [
            `the CAD ${g.lacks.join(' and ')} of ${g.grooves > 1 ? `${g.grooves} grooves` : 'the groove'} (an analysis before geo_v89 has none: re-analyse the part)`,
          ],
        };
        return { g, label, run };
      }
      const seeds: Record<string, CalcSeed> = {
        'Groove Diameter': {
          value: g.diameterMm!,
          source:
            "CAD: the groove's major diameter (the circle its round profile runs round)",
          ...ref,
        },
        'Groove Depth': {
          value: g.depthMm!,
          source: "CAD: the depth of the groove's round profile",
          ...ref,
        },
        'Groove Width': {
          value: g.widthMm!,
          source: "CAD: the chord width of the groove's round profile",
          ...ref,
        },
        Grooves: { value: g.grooves, source: 'CAD: grooves of this size', ...ref },
      };
      const lookup = groovingLookupSeeds(
        {
          matClass,
          groovingTable: input.groovingTable,
          ...(ref.ref ? { grooveRef: ref.ref } : {}),
        },
        { 'Groove Width': g.widthMm!, 'Groove Depth': g.depthMm! },
      );
      const run = workbookRun('Plunging', { ...seeds, ...lookup.seeds });
      return {
        g,
        label,
        run:
          lookup.missing.length > 0
            ? {
                ...run,
                sec: null,
                missing: [
                  ...lookup.missing,
                  ...run.missing.filter((m) => !m.startsWith('Plunging:')),
                ],
              }
            : run,
      };
    });
    const summed = sumRuns(
      runs.map(({ label, run }) => ({ label, run })),
      'Plunging cycle time',
    );
    if (summed.missing.length > 0)
      warnings.push(
        `Plunging not priced — missing real input: ${summed.missing.join('; ')}.`,
      );
    const rows: FeatureOp[] = runs.flatMap(({ g, label, run }) =>
      run.sec != null && run.sec > 0
        ? [
            {
              name: `Plunging // ${label}`,
              timeSec: run.sec,
              featureType: 'Ring',
              count: g.grooves,
              ...(g.featureIds.length > 0 ? { featureIds: [...g.featureIds] } : {}),
              ...(g.faceIds.length > 0 ? { faceIds: [...g.faceIds] } : {}),
            },
          ]
        : [],
    );
    pushLathe(latheLine('Plunging', (summed.sec ?? 0) / 60, summed), (line) =>
      withFeatureGroups(line, rows),
    );
  } else if (camCuts('Plunging')) {
    pushLathe(latheLine('Plunging', 0, EMPTY_RUN));
  }

  if (!barMissing) {
    const ringRef = (ring: TurnedRing | null): { ref?: SourceRef } =>
      ring && ring.faceIds.length > 0
        ? {
            ref: {
              kind: 'faces' as const,
              label: ringLabel(ring),
              faceIds: [...ring.faceIds],
            },
          }
        : {};
    const withNamedGaps = (
      operation: string,
      run: CalcRun & { outputs?: Record<string, number> },
      missing: readonly string[],
    ) =>
      missing.length > 0
        ? {
            ...run,
            sec: null,
            missing: [
              ...missing,
              ...run.missing.filter((m) => !m.startsWith(`${operation}:`)),
            ],
          }
        : run;
    const ringOpLine = (
      operation: string,
      runs: ReadonlyArray<{
        label: string;
        ring: TurnedRing | null;
        count: number;
        run: CalcRun & { outputs?: Record<string, number> };
      }>,
    ) => {
      if (runs.length === 0) {
        if (camCuts(operation as LatheCamLine))
          pushLathe(latheLine(operation, 0, EMPTY_RUN));
        return;
      }
      const summed = sumRuns(
        runs.map(({ label, run }) => ({ label, run })),
        `${operation} cycle time`,
      );
      if (summed.missing.length > 0)
        warnings.push(
          `${operation} not priced — missing real input: ${summed.missing.join('; ')}.`,
        );
      const rows: FeatureOp[] = runs.flatMap(({ ring, count, run }) =>
        ring && run.sec != null && run.sec > 0
          ? [
              {
                name: `${operation} // ${ringLabel(ring)}`,
                timeSec: run.sec,
                featureType: 'Ring',
                count,
                ...(ring.faceIds.length > 0 ? { faceIds: [...ring.faceIds] } : {}),
              },
            ]
          : [],
      );
      pushLathe(latheLine(operation, (summed.sec ?? 0) / 60, summed), (line) =>
        withFeatureGroups(line, rows),
      );
    };
    ringOpLine(
      'Thread Turning',
      (input.externalThreads ?? []).map((t) => {
        const ref = ringRef(t.ring);
        const callout = calculationRef(`${t.size} thread callout`, [
          inputStep(
            'Thread callout',
            null,
            t.size,
            "The drawing's thread callout (drawing analysis)",
          ),
          ...(t.ring
            ? [
                inputStep(
                  'Turned diameter',
                  'mm',
                  t.ring.diameterMm,
                  'CAD: the turned diameter the thread is cut on (Ring feature)',
                  ref.ref,
                ),
              ]
            : []),
          ...(t.pitchMm != null
            ? [inputStep('Pitch', 'mm', t.pitchMm, t.pitchSource)]
            : []),
          inputStep('Threads', null, t.threads, t.threadsSource),
        ]);
        const seeds: Record<string, CalcSeed> = {
          'Thread Diameter': {
            value: t.diameterMm,
            source: t.diameterSource,
            ref: ref.ref ?? callout,
          },
          Threads: { value: t.threads, source: t.threadsSource, ref: callout },
          ...(t.lengthMm != null
            ? {
                'Thread Length': {
                  value: t.lengthMm,
                  source: t.lengthSource,
                  ref: ref.ref ?? callout,
                },
              }
            : {}),
          ...(t.pitchMm != null
            ? { Pitch: { value: t.pitchMm, source: t.pitchSource, ref: callout } }
            : {}),
        };
        return {
          label: t.label,
          ring: t.ring,
          count: t.threads,
          run: withNamedGaps(
            'Thread Turning',
            workbookRun('Thread Turning', seeds),
            t.missing,
          ),
        };
      }),
    );
    ringOpLine(
      'Knurling',
      (input.knurls ?? []).map((k) => {
        const ref = ringRef(k.ring);
        const callout = calculationRef('Knurl callout', [
          inputStep(
            'Knurl',
            null,
            k.label,
            "The drawing's knurl callout (drawing analysis)",
          ),
          ...(k.diameterMm != null
            ? [inputStep('Knurl Diameter', 'mm', k.diameterMm, k.diameterSource)]
            : []),
          ...(k.lengthMm != null
            ? [inputStep('Knurl Length', 'mm', k.lengthMm, k.lengthSource)]
            : []),
          ...(k.tpi != null && k.pitchMm == null
            ? [inputStep('TPI', null, k.tpi, k.tpiSource)]
            : []),
        ]);
        const tpiRef =
          k.pitchMm != null
            ? calculationRef('Knurl TPI', [
                inputStep(
                  'Knurl pitch',
                  'mm',
                  k.pitchMm,
                  `Drawing: the knurl callout's pitch (${k.label})`,
                  callout,
                ),
                resultStep('TPI', null, 25.4 / k.pitchMm, '25.4 / Knurl pitch'),
              ])
            : callout;
        const seeds: Record<string, CalcSeed> = {
          ...(k.diameterMm != null
            ? {
                'Knurl Diameter': {
                  value: k.diameterMm,
                  source: k.diameterSource,
                  ref: ref.ref ?? callout,
                },
              }
            : {}),
          ...(k.lengthMm != null
            ? {
                'Knurl Length': {
                  value: k.lengthMm,
                  source: k.lengthSource,
                  ref: ref.ref ?? callout,
                },
              }
            : {}),
          ...(k.tpi != null
            ? { TPI: { value: k.tpi, source: k.tpiSource, ref: tpiRef } }
            : {}),
        };
        return {
          label: k.label,
          ring: k.ring,
          count: 1,
          run: withNamedGaps('Knurling', workbookRun('Knurling', seeds), k.missing),
        };
      }),
    );
  }

  const byBlank = holesByBlank(
    holeGroups,
    turningStock?.boreStockMm ?? null,
    turningStock?.source ?? '',
  );
  const drilling = drillHoleGroups(
    byBlank.drilled,
    byBlank.drilled.length > 0 || byBlank.carried === 0 ? drilledHoleCount : 0,
    materialGrade,
    input.workbook,
    input.machiningCalculators,
    spindleLimitSeed(mhrRate, input.location),
  );
  const boringMin = drilling.min;
  if (boringMin > 0 || drilling.missing.length > 0 || camCuts('Drilling')) {
    if (drilling.missing.length > 0 && !camCuts('Drilling'))
      warnings.push(`Drilling not priced for: ${drilling.missing.join('; ')}.`);
    pushLathe(latheLine('Drilling', boringMin, drilling), (line) =>
      withFeatureGroups(line, drilling.rows),
    );
  }
  const boredOversize = drilling.largestDrillMm != null ? drilling.oversize : [];
  if (boredOversize.length > 0 || byBlank.bored.length > 0) {
    const bores = boreHoleGroups(
      'ID Turning',
      [...boredOversize, ...byBlank.bored],
      drilling.largestDrillMm,
      matClass,
      input.workbook,
      input.machiningCalculators,
      spindleLimitSeed(mhrRate, input.location),
    );
    if (bores.run.missing.length > 0 && !camCuts('ID Turning'))
      warnings.push(
        `ID Turning not priced — missing real input: ${bores.run.missing.join('; ')}.`,
      );
    pushLathe(latheLine('ID Turning', (bores.run.sec ?? 0) / 60, bores.run), (line) =>
      withFeatureGroups(line, bores.rows),
    );
  } else if (camCuts('ID Turning')) {
    pushLathe(latheLine('ID Turning', 0, EMPTY_RUN));
  }

  const latheMilled = input.latheMilling
    ? (timeOperations(
        input.latheMilling,
        input.machiningCalculators,
        spindleLimitSeed(mhrRate, input.location, true),
      ) as LatheMillingOp[])
    : input.latheMilling;
  const millingLines = latheMillingLines(latheMilled);
  const camMillMin = latheCam?.minutes['Bulk Milling'] ?? 0;
  if (camMillMin > 0 || leftToMillMin > 0 || input.camOnly === true) {
    const calcMin = millingLines.reduce((sum, m) => sum + (m.run.sec ?? 0), 0) / 60;
    if (camMillMin > 0 || leftToMillMin > 0 || millingLines.length > 0) {
      pushLathe(latheLine('Bulk Milling', calcMin, EMPTY_RUN), (line) =>
        withFeatureGroups(line, [
          ...milledFeatureRows(latheMilled),
          ...estimateFeatures(leftToMill),
        ]),
      );
    }
  } else {
    for (const milling of millingLines) {
      if (milling.run.missing.length > 0)
        warnings.push(
          `${milling.operation} not priced — missing real input: ${milling.run.missing.join('; ')}.`,
        );
      pushLathe(
        latheLine(milling.operation, (milling.run.sec ?? 0) / 60, milling.run),
        (line) => withFeatureGroups(line, milling.rows),
      );
    }
  }
  if (latheCam) {
    if (latheCam.notGenerated.length > 0) {
      processLines.push(
        withTrace(
          makeLine(
            'Not cut by the CAM programs',
            0,
            0,
            0,
            mhrRate,
            input.processIdentityByMachineClass,
          ),
          [],
          [`${CAM_NOT_GENERATED} ${latheCam.notGenerated.join('; ')}`],
        ),
      );
    }
    processLines.push(
      ...camEstimateLines(
        latheCam,
        mhrRate,
        input.wireEdmRate,
        input.processIdentityByMachineClass,
      ),
    );
  }

  const threadCount = threads.reduce((s, t) => s + t.count, 0);
  const tapping = tapThreadGroups(
    threads,
    matClass,
    input.workbook,
    input.machiningCalculators,
    spindleLimitSeed(
      tappingRate.maxSpindleRpm != null ? tappingRate : mhrRate,
      input.location,
    ),
  );
  const camTapMin = latheCam?.minutes.Tapping ?? 0;
  const camTaps = latheCam != null && camTapMin > 0;
  const tapsWithoutCam =
    input.camOnly === true && !camTaps && (tapping.min > 0 || tapping.missing.length > 0);
  const tappingMin = camTaps ? camTapMin : tapsWithoutCam ? 0 : tapping.min;
  if (tapping.missing.length > 0 && !camTaps && !tapsWithoutCam)
    warnings.push(`Tapping not priced for: ${tapping.missing.join('; ')}.`);
  if (tappingMin > 0 || tapsWithoutCam || (tapping.missing.length > 0 && !camTaps)) {
    const tapSetupResolution = tappingRate.hostMachineClass
      ? null
      : resolveSetupMinutes({
          process: 'Tapping',
          machineSetupTimeHr: tappingRate.setupTimeHr,
          machineName: tappingRate.machineName,
        });
    if (tapSetupResolution?.warning) warnings.push(tapSetupResolution.warning);
    const tapSetupMin = tapSetupResolution?.setupMin ?? 0;
    const tapSetup = ((tapSetupMin / 60) * tappingRate.rate) / Math.max(batchSize, 1);
    const tapRun = (tappingMin / 60) * tappingRate.rate;
    const tapLine = makeLine(
      resolveOperationName(
        tappingRate.hostMachineClass ?? tappingRate.machineClass,
        'Tapping',
        input.realOperationCategories,
        warnings,
      ),
      tapSetup,
      tapRun,
      tappingMin,
      tappingRate,
      input.processIdentityByMachineClass,
      tapSetupResolution
        ? { setupTimeMin: tapSetupMin, setupTimeSource: tapSetupResolution.source }
        : undefined,
    );
    if (latheCam && camTaps) {
      const camLine = {
        ...withTrace(
          tapLine,
          latheCamSteps(latheCam, 'Tapping', tappingMin, tapLine.process),
        ),
        camTime: latheCamTimeOfLine(latheCam, 'Tapping', tapping.min),
      };
      processLines.push(withFeatureGroups(camLine, tapping.groups));
    } else if (tapsWithoutCam) {
      processLines.push(
        withTrace(tapLine, [], [latheCam ? NO_CAM_TAPPING : NO_CAM_PROGRAM]),
      );
    } else {
      processLines.push(withFeatureGroups(withRun(tapLine, tapping), tapping.groups));
    }
  }

  if (SETUP_COUNT[machineClass] > 1) {
    const seeds: Record<string, CalcSeed> = {
      'Batch Size': {
        value: Math.max(batchSize, 1),
        source: 'BOM: batch size',
        ref: BATCH_SIZE_REF,
      },
      ...rechuckLookupSeeds(
        { matClass, workholderTable: input.workholderTable },
        held.machiningWorkholding?.setups.find((u) => u.setup === 2),
      ).seeds,
    };
    const run = runMachiningCalculator(
      input.machiningCalculators,
      'Secondary Setup (Rechuck)',
      seeds,
    );
    const rechuckMin = (run.sec ?? 0) / 60;
    processLines.push({
      ...withRun(
        makeLine(
          'Secondary Setup (Rechuck)',
          0,
          (rechuckMin / 60) * mhrRate.rate,
          rechuckMin,
          mhrRate,
          input.processIdentityByMachineClass,
        ),
        run,
      ),
      actsOnWholePart: true,
    });
  }

  if (input.stockCutOff !== 'saw') {
    const partingMissing: string[] = [];
    let partingRun: CalcRun & { outputs?: Record<string, number> } = EMPTY_RUN;
    let partingMin = 0;
    const partoff = barMissing
      ? null
      : partingLookupSeeds(
          { matClass, partoffTable: input.partoffTable },
          { 'Bar Diameter': barDiameterMm },
        );
    if (barMissing) {
      partingMissing.push(barMissing);
    } else if (partoff && partoff.missing.length > 0) {
      partingMissing.push(...partoff.missing);
    } else if (partoff) {
      const tubeId = input.blankResult?.tubeIdMm;
      partingRun = workbookRun('Parting', {
        ...bar,
        ...(tubeId != null
          ? {
              'Bore Diameter': {
                value: tubeId,
                source: `${input.blankResult?.sizeSource ?? 'The stock chosen for the part'}: the tube's bore (the part-off cuts its wall)`,
              },
            }
          : {}),
        ...partoff.seeds,
      });
      partingMin = (partingRun.sec ?? 0) / 60;
    }
    const partingGap = [...partingMissing, ...partingRun.missing];
    if (partingGap.length > 0)
      warnings.push(`Parting not priced — missing real input: ${partingGap.join('; ')}.`);
    pushLathe(
      latheLine('Parting', partingMin, partingRun, [], partingMissing),
      (line) => line,
    );
  }
  if (!latheSetup.charged() && setupCostVal > 0) {
    warnings.push(
      `${realProcessName(machineClass)}: setup not charged — no turning, drilling or parting on the machine has a cycle time for this part.`,
    );
  }

  const toothForms = input.toothForms ?? [];
  const route = input.gearRoute ?? null;
  if (toothForms.length > 0 && route) {
    warnings.push(
      `Gears: ${route.qualitySource}${route.quality ? ` -> tblGearQuality ${route.quality.new_agma_quality_number} (${route.quality.old_agma_quality_number}, DIN ${route.quality.din_quality_number})` : ' — not in tblGearQuality'}.`,
    );
  }
  const gearSeeds = (t: (typeof toothForms)[number]) => {
    const module = t.tip_diameter_mm / (t.tooth_count + 2);
    const teeth: CalcSeed = {
      value: t.tooth_count,
      source: 'CAD: AxiGroove rotational symmetry order',
    };
    const tip: CalcSeed = {
      value: t.tip_diameter_mm,
      source: 'CAD: tooth form tip diameter',
    };
    const seeds: Record<string, CalcSeed> = {
      Teeth: teeth,
      'Face Width': {
        value: t.face_width_mm,
        source: 'CAD: tooth face length along the axis',
      },
      Module: {
        value: module,
        source: `CAD: tip diameter ${t.tip_diameter_mm} mm / (${t.tooth_count} teeth + 2)`,
        ref: calculationRef('Gear module (full-depth tooth)', [
          seedStep('Tip Diameter', 'mm', tip),
          seedStep('Teeth', null, teeth),
          resultStep('Module', 'mm', module, '{Tip Diameter} / ({Teeth} + 2)'),
        ]),
      },
    };
    if (t.root_diameter_mm != null && t.root_diameter_mm < t.tip_diameter_mm) {
      const depth = (t.tip_diameter_mm - t.root_diameter_mm) / 2;
      seeds['Tooth Depth'] = {
        value: depth,
        source: `CAD: (tip ${t.tip_diameter_mm} - root ${t.root_diameter_mm}) / 2`,
        ref: calculationRef('Gear tooth depth', [
          seedStep('Tip Diameter', 'mm', tip),
          seedStep('Root Diameter', 'mm', {
            value: t.root_diameter_mm,
            source: 'CAD: tooth form root diameter',
          }),
          resultStep(
            'Tooth Depth',
            'mm',
            depth,
            '({Tip Diameter} - {Root Diameter}) / 2',
          ),
        ]),
      };
    }
    return { module, seeds };
  };
  const label = (t: (typeof toothForms)[number]) =>
    `${t.tooth_count}-tooth form Ø${t.tip_diameter_mm} mm`;
  if (route?.cut === 'shaping' && toothForms.length > 0) {
    warnings.push(
      'Gear shaping (drawing callout) not priced — tblShaping does not define how its three cut types make up a shaping cycle.',
    );
  } else if (input.hobRate && toothForms.length > 0) {
    const runs = toothForms.map((t) => {
      const { module, seeds } = gearSeeds(t);
      const lookup = hobbingLookupSeeds(
        { matClass, hobbing: input.hobbing },
        { Module: module },
      );
      const run = runMachiningCalculator(input.machiningCalculators, 'Hobbing', {
        ...seeds,
        ...lookup.seeds,
      });
      if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
      return { label: label(t), run };
    });
    const hobLine = secondaryLine(
      'Hobbing',
      sumRuns(runs, 'Hobbing cycle time'),
      input.hobRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
    if (hobLine) processLines.push(hobLine);
  }
  if (route?.shave && input.shaverRate && toothForms.length > 0) {
    const lookup = shavingLookupSeeds({ matClass, shaving: input.shaving });
    const runs = toothForms.map((t) => {
      const run = runMachiningCalculator(input.machiningCalculators, 'Shaving', {
        ...gearSeeds(t).seeds,
        ...lookup.seeds,
      });
      if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
      return { label: label(t), run };
    });
    const shaveLine = secondaryLine(
      'Shaving',
      sumRuns(runs, 'Shaving cycle time'),
      input.shaverRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
    if (shaveLine) {
      warnings.push(`Shaving: ${route.shaveSource}.`);
      processLines.push(shaveLine);
    }
  }
  if (route?.grind && toothForms.length > 0) {
    warnings.push(
      `Gear grinding required (tblGearQuality ${route.quality!.new_agma_quality_number}: must grind) — not priced: the Profile / Threaded Wheel gear grinding models are not built.`,
    );
  }

  const deburrLine = computeDeburringLine(input, deburrRate, matClass, warnings);
  if (deburrLine) processLines.push(deburrLine);

  const rules = capabilityRulesOrWarn(input, warnings);
  const needsJigGrind =
    rules != null &&
    tightestToleranceMm != null &&
    tightestToleranceMm > 0 &&
    tightestToleranceMm <= rules.jigBorePositionToleranceMm &&
    isRealHeatTreatmentCallout(input.heatTreatment);
  if (needsJigGrind) {
    const jigGrindLine = computeJigGrindLine(
      input.machiningCalculators,
      rules,
      holeGroups,
      input.internalGrindingParams,
      matClass,
      input.jigGrindRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
    if (jigGrindLine) processLines.push(jigGrindLine);
  } else if (rules) {
    const jigBoreLine = computeJigBoreLine(
      input.machiningCalculators,
      tightestToleranceMm,
      rules,
      holeGroups,
      matClass,
      input.jigBoreTable,
      input.jigBoreRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
    if (jigBoreLine) processLines.push(jigBoreLine);
  }

  const internalGrindingLine =
    rules &&
    computeInternalGrindingLine(
      input.machiningCalculators,
      input.tightestRaMicron,
      rules,
      holeGroups,
      input.internalGrindingParams,
      matClass,
      input.internalGrindingRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
  if (internalGrindingLine) processLines.push(internalGrindingLine);
  const surfaceGrindingLine =
    rules &&
    computeSurfaceGrindingLine(
      input.machiningCalculators,
      input.tightestRaMicron,
      rules,
      input.planarFaces,
      input.surfaceGrindingParams,
      matClass,
      input.surfaceGrindingRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
  if (surfaceGrindingLine) processLines.push(surfaceGrindingLine);
  const rotaryBroachingLine = computeRotaryBroachingLine(
    input,
    machineClass,
    matClass,
    warnings,
  );
  if (rotaryBroachingLine) processLines.push(rotaryBroachingLine);

  if (
    tightestToleranceMm != null &&
    tightestToleranceMm > (rules?.jigBorePositionToleranceMm ?? 0) &&
    tightestToleranceMm <= TIGHT_TOLERANCE_REAM_THRESHOLD_MM &&
    holeGroups.length > 0
  ) {
    processLines.push(
      computeReamingLine(
        input.machiningCalculators,
        holeGroups,
        matClass,
        input.workbook,
        mhrRate,
        batchSize,
        warnings,
        input.processIdentityByMachineClass,
      ),
    );
  }

  const grindingLine =
    rules &&
    computeCylindricalGrindingLine(
      input.machiningCalculators,
      input.tightestRaMicron,
      rules,
      partDiameterMm,
      partDiameterSource,
      partLengthMm,
      partLengthSource,
      input.cylindricalGrindingParams,
      matClass,
      input.cylindricalGrindingRate,
      batchSize,
      warnings,
      input.processIdentityByMachineClass,
    );
  if (grindingLine) processLines.push(grindingLine);

  const keywayLine = computeKeywayBroachingLine(
    input.machiningCalculators,
    input.keywayCandidates,
    input.keywayBroach,
    matClass,
    input.broachRate,
    batchSize,
    warnings,
    input.processIdentityByMachineClass,
  );
  if (keywayLine) processLines.push(keywayLine);

  const wireEdmLine = computeWireEdmLine(
    input.machiningCalculators,
    input.wireEdmCandidates,
    input.wireEdmParams,
    matClass,
    input.wireEdmRate,
    batchSize,
    warnings,
    input.processIdentityByMachineClass,
    input.tightestRaMicron,
    input.wireRecorded ?? null,
  );
  if (wireEdmLine) processLines.push(wireEdmLine);

  const surfaceLine = computeSurfaceTreatmentLine(
    surfaceTreatment,
    input.surfaceArea,
    batchSize,
    location,
    warnings,
    input.surfaceTreatmentDbRate,
  );
  if (surfaceLine) processLines.push(surfaceLine);

  processLines.push(
    computeInspectionLine(
      input.inspectedFeatures ?? [],
      inspectionRate,
      batchSize,
      input.machiningCalculators,
      warnings,
      input.processIdentityByMachineClass,
      input.workbook,
      matClass,
      input.inspection,
    ),
  );

  warnings.push(...missingOperatorLabourWarnings(processLines));
  const totalProcessCost = processLines.reduce((s, l) => s + l.totalCost, 0);
  const totalCost = materialCost + totalProcessCost;
  const totalMin = r2(processLines.reduce((s, l) => s + l.cycleTimeMin, 0));

  const utilizationPct = r2(
    barWeightKg > 0
      ? Math.min(100, Math.max(0, (finishedWeightKg / barWeightKg) * 100))
      : 0,
  );

  const sustainability = computeSustainability(
    materialGrade,
    materialCostPerKg,
    finishedWeightKg,
    stockWeightKg,
    batchSize,
    processLines,
  );

  return {
    materialCost,
    materialGrade: materialGrade ?? 'Unknown',
    grossWeightKg: stockWeightKg,
    materialCostPerKg,
    materialSource,
    processLines,
    totalProcessCost,
    totalCost,
    cycleTimes: {
      laserMin: r2(roughTurningMin + finishTurningMin),
      pressBrakeMin: r2(setupMin),
      tappingMin: r2(tappingMin),
      deburrMin: r2(deburrLine?.cycleTimeMin ?? 0),
      totalMin,
    },
    batchSize,
    family,
    warnings,
    ratesSource: RATES_SOURCE_LABEL,
    sustainability,
    setupCount,
    ...held,
    materialRemoval: {
      billetWeightKg: barWeightKg,
      finishedWeightKg: r3(finishedWeightKg),
      utilizationPct,
      chipScrapPct: r2(100 - utilizationPct),
    },
  };
}

const MILLED_CLASS_RANK: Record<string, number> = {
  '3_axis_mill': 0,
  '4_axis_mill': 1,
  '5_axis_mill': 2,
};

export function meetsRequiredMilledClass(
  machineClass: MachineClassId,
  required: MachineClassId | null,
): boolean {
  if (required == null) return true;
  const rank = MILLED_CLASS_RANK[machineClass];
  const requiredRank = MILLED_CLASS_RANK[required];
  if (rank == null || requiredRank == null) return true;
  return rank >= requiredRank;
}

export function hasMachineRate(rate: MHRRateInput): boolean {
  return rate.source !== 'no_db_rate';
}

export interface MachiningRouteStanding extends RankableRoute {
  totalCost: number;
  dataGaps: RouteDataGap[];
  processLines: ProcessLineCost[];
}

export function machiningRouteStanding(
  routeId: string,
  cost: Pick<CostSummaryDto, 'processLines' | 'totalCost' | 'cycleTimes'>,
  capable: boolean,
  compatibility?: RouteCompatibilityVerdict | null,
): MachiningRouteStanding {
  const dataGaps = findRouteDataGaps(cost.processLines);
  return {
    routeId,
    totalCost: cost.totalCost,
    cycleTimes: { totalMin: cost.cycleTimes.totalMin },
    capability: { overallCapable: capable },
    isFeasible: capable,
    dataComplete: dataGaps.length === 0,
    dataGaps,
    processLines: cost.processLines,
    ...(compatibility !== undefined ? { compatibility } : {}),
  };
}
