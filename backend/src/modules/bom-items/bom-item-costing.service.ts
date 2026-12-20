import { AsyncLocalStorage } from 'node:async_hooks';

import {
  referenceCuttingOf,
  type ReferenceCutting,
} from './costing/cam/reference-cutting';
import { recordedWireOf, type RecordedWire } from './costing/cam/wire-program';
import { buildHydroformingCostSummary } from './costing/hydroforming/hydroforming-cost-summary';
import {
  SHEET_METAL_PROCESS_GROUP,
  notASheetCostSummary,
  notASheetRoute,
  plainSheetMeasure,
} from './costing/sheet-metal/not-a-sheet';
import { burrEdgeLength, burrEdgesOfGraph } from './costing/machining/deburr-edges';
import { camOperationFeatures } from './costing/machining/operation/cam-operation-features';
import { measuredFromDrawing } from './costing/shared/core/measured-from-drawing';
import {
  characteristicChecks,
  drawingOnlyChecks,
  generalInstrument,
  type InspectionWork,
} from './costing/shared/inspection/inspection-time';
import { HydroformingCostService } from './costing/hydroforming/hydroforming-cost.service';
import {
  HYDROFORMING_KEYS,
  HYDROFORMING_ROUTES,
  type HydroformingRouteKey,
} from './costing/hydroforming/hydroforming-route';
import {
  hydroformingRouteFor,
  hydroformingRouteId,
} from './costing/hydroforming/hydroforming-route-comparison';
import { measuredWalls } from './costing/machining/dfm/machining-dfm';
import { priceRegion } from './costing/machining/workholding/price-region';
import {
  blankCostComparisonOf,
  nearNetBlankOf,
  nearNetBlankResult,
  withNearNetBlank,
  type BlankCostComparison,
  type NearNetBlank,
} from './costing/near-net/near-net-blank';
import { buildRollFormingCostSummary } from './costing/roll-forming/roll-forming-cost-summary';
import {
  RollFormingCostService,
  type RollFormingCostResult,
} from './costing/roll-forming/roll-forming-cost.service';
import {
  ROLL_FORMING_ROUTES,
  type RollFormingRouteKey,
} from './costing/roll-forming/roll-forming-route';
import {
  rollFormingRouteFor,
  rollFormingRouteId,
} from './costing/roll-forming/roll-forming-route-comparison';
import {
  PERIMETER_MILLING,
  slottingRuleOf,
  type PerimeterCutter,
} from './costing/stock-machining/perimeter-cut';
import {
  stockEngineInput,
  stockMachiningBreakdown,
  withStockMachining,
  type StockMachiningPlan,
} from './costing/stock-machining/stock-machining-cost-summary';
import {
  StockMachiningCostService,
  type StockMachiningChoice,
} from './costing/stock-machining/stock-machining-cost.service';
import {
  stockCutOffOf,
  type StockCutOff,
} from './costing/stock-machining/stock-machining-route';
import type {
  PlateCutPrice,
  PlateCutRequest,
} from './costing/stock-machining/plate-cutting';
import type { PlateCutProcess } from './costing/stock/plate-roughing';
import { asSuppliedFaces } from './costing/stock/stock-part';
import { blankSizesMm } from './costing/stock/stock-selection';
import { withoutAsSuppliedFaces } from './costing/machining/operation/as-supplied-faces';
import { stockPriceFormOf, type StockPriceForm } from './costing/machining/stock-price';
import {
  latheMillingOps,
  milledFeatureRows,
} from './costing/machining/process/lathe-milling';
import { turnedGrooveGroups } from './costing/machining/operation/turned-grooves';
import {
  calculatorInputSteps,
  groupedRunsTrace,
} from './costing/machining/process/machining-trace';
import {
  turnedRings,
  type TurnedRing,
} from './costing/machining/process/turned-diameters';
import { inspectedOccurrences } from './costing/machining/inspection-reference';
import {
  calculationRef,
  inputStep,
  resultStep,
} from './costing/machining/calculators/machining-source-refs';
import {
  featuresRef,
  occurrenceByFace,
  occurrencesOfFaces,
  type FeatureOccurrenceRef,
} from './costing/machining/feature-occurrences';
import {
  drawingThreadsOf,
  holeGroupsOfFeatures,
  tappedHolesOfModel,
  threadedHolesToCompare,
  mergeThreads,
  type ThreadEntry,
} from './costing/machining/feature-holes';
import {
  knurlsOnRings,
  nominalThreadDiameterMm,
  splitExternalThreads,
  unifiedThreadSize,
  type ExternalThread,
  type KnurlOp,
} from './costing/machining/external-threads';
import {
  ASSEMBLY_FAMILY,
  CASTING_PROCESS_GROUP,
  HYDROFORMING_PROCESS_GROUP,
  PART_ASSEMBLY_FAMILY,
  PCB_FAMILY,
  INSERT_MOLDING_PROCESS_GROUP,
  MULTI_SHOT_PROCESS_GROUP,
  MULTI_SPINDLE_PROCESS_GROUP,
  ROLL_FORMING_PROCESS_GROUP,
  STOCK_MACHINING_PROCESS_GROUP,
  familiesOfProcessGroup,
  isStockMachiningProcess,
  scenarioProcessGroup,
} from './costing/shared/core/part-family-process-group';
import {
  electricityUsd,
  loadLocationElectricity,
} from './costing/shared/location-electricity';
import { castingSourcePath } from '../sand-casting/casting-source';
import {
  isMachiningFamily,
  isTurnedFamily,
  type MachiningFamily,
} from '../../domain/part-family';
import {
  describeLiveToolWork,
  liveToolHoles,
  liveToolMilledFeatures,
  splitHoleGroups,
  type LiveToolWork,
} from './costing/machining/capability/live-tooling';
import { applySustainabilityFactors } from './costing/shared/physics/sustainability';
import {
  gridCarbonFactor,
  materialCarbonFactor,
  stockOf,
} from './costing/shared/physics/carbon-factors';
import {
  PlasticCatalogOperationsService,
  type PlasticFeatureGraph,
} from './costing/plastic-molding/operation/plastic-catalog-operations.service';
import { SheetMetalCatalogOperationsService } from './costing/sheet-metal/operation/catalog-operations.service';

import type { SheetMetalFeature } from './costing/sheet-metal/operation/catalog-operation-resolver';
import {
  Injectable,
  Logger,
  InternalServerErrorException,
  BadRequestException,
} from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { BOMItemResponseDto } from './dto/bom-item-response.dto';
import { RecentKeys } from '../../common/cache/recent-keys';
import { reconcileSheetGeometry } from './costing/shared/geometry-reconciliation';
import type {
  CalculationTraceStep,
  PhysicsGap,
  UnsupportedOperationGap,
  ManufacturingPhysicsResult,
  ConfidenceLevel,
  ResolutionStatus,
  LookupResolution,
  ValidatedInput,
} from './dto/cost-breakdown.dto';
import {
  computeCostSummary,
  computeSustainability,
  applyPersistedRouteToSummary,
  selectAppliedGeneration,
  detectAppliedGenerationDrift,
} from './costing/shared/core/cost-engine';
import type {
  MHRRateInput,
  AppliedProcessCostRecord,
} from './costing/shared/core/cost-engine';
import {
  planInspection,
  finalizeInspectionLine,
  inspectionSeedProvenance,
} from './costing/shared/process/inspection-engine';
import type { InspectionInput } from './costing/shared/process/inspection-engine';
import {
  evaluateCalculatorFormulas,
  normalizeFieldName,
} from '../calculators/calculator-formula-evaluator';
import type { CalculatorFieldRow } from '../calculators/calculator-formula-evaluator';
import { PHYSICS_REGISTRY } from '../calculators/physics-registry';
import {
  distinctHoleDiameterCount,
  turretMissingInputs,
} from './costing/sheet-metal/process/turret-punch-engine';
import {
  waterjetMissingInputs,
  waterjetSpeedFactor,
  WATERJET_REFERENCE_MACHINE,
} from './costing/sheet-metal/process/waterjet-engine';
import { SheetMetalLookupService } from './costing/sheet-metal/lookup/sheet-metal-lookup.service';
import { MachiningLookupService } from './costing/machining/lookup/machining-lookup.service';
import type { LaserCutParams } from './costing/sheet-metal/lookup/sheet-metal-lookup.service';
import {
  computeNesting,
  resolveNestingDimensions,
  EDGE_ALLOWANCE_MM,
  computePartAllowanceMm,
} from './costing/sheet-metal/machine/sheet-metal-nesting.engine';
import { resolveNetUsagePhysics } from './costing/sheet-metal/raw-material/sheet-metal-net-usage.physics';
import {
  isCamEdmLine,
  computeMillingCostSummary,
  computeTurningCostSummary,
  drillingOperationOf,
  machineRecordId,
  millingOperationsCost,
  checkMachiningCapability,
  checkLatheCapability,
  computeRouteComplexityScore,
  meetsRequiredMilledClass,
  hasMachineRate,
  machiningRouteStanding,
  detectMaterialClass,
  materialClassFromName,
  MILLING_DOUBLE_BILLED_ELSEWHERE,
  MILLING_DRILLING_OPERATIONS,
  realProcessName,
  resolveOperationName,
} from './costing/machining/process/cost-machining-engine';
import type {
  MachiningCostInput,
  MachineClassId,
  MachiningRouteStanding,
  MachiningWorkbookInput,
  MachiningWorkholdingInput,
  SpindleMachine,
} from './costing/machining/process/cost-machining-engine';
import {
  machineSpindleSeed,
  spindleColumn,
  spindleLimitSeed,
} from './costing/machining/process/cost-machining-engine';
import { timeOperations } from './costing/machining/operation/time-operations';
import { WORKBOOK_TABLES } from './costing/machining/lookup/workbook-cutting-data';
import { machiningFeatureCounts } from './costing/machining/operation/machining-feature-counts';
import {
  camLineSetups,
  lineMembers,
  lineSetups,
} from './costing/machining/process/line-setups';
import {
  featuresBySetups,
  partSetups,
  placeFaces,
  requiredMilledClassFromToolAxes,
  setupAngleToleranceDeg,
  setupsBeyondClass,
  type FaceDirection,
  type PartSetup,
  type SetupApproach,
} from './costing/machining/setup-axis-rule';
import {
  drawingFaceDirections,
  higherMillClass,
  oneSetupRequirement,
  positionTolerancesOf,
  type PositionTolerance,
  drawingSetupApproaches,
} from './costing/machining/one-setup-rule';
import {
  automationReadyRecords,
  resolvePmiRecords,
} from './costing/shared/tolerance/pmi-records';
import { PlasticReferenceService } from './costing/plastic-molding/lookup/plastic-reference.service';
import {
  PlasticRouteComparisonService,
  assignMoldingRouteBadges,
} from './costing/plastic-molding/plastic-route-comparison.service';
import { moldingRecommendation } from './costing/plastic-molding/molding-recommendation';
import {
  routeCompatibility,
  noCompatibleProcess,
  NO_COMPATIBLE_PROCESS_MESSAGE,
} from './costing/plastic-molding/operation/route-compatibility';
import {
  buildMoldingCommonInput,
  cadFaceCount,
} from './costing/plastic-molding/molding-input';
import { SecondaryProcessService } from './services/secondary-process.service';
import { resolveGdtCallouts } from './costing/shared/physics/gdt-callouts';
import {
  detectDrawingCadMismatches,
  drawingStatedBendCount,
  drawingStatedThreadCount,
  type FactMismatch,
} from './costing/shared/physics/drawing-cad-consistency';
import type { MachiningCalculators } from './costing/machining/calculators/machining-calculator';
import {
  loadMachiningCalculatorSpec,
  machineSourcedFields,
  withSpecNotes,
} from './costing/machining/calculators/machining-calculator-spec';
import {
  isWorkbookField,
  specLookupSeeds,
  type KeywayBroachReference,
  type LookupSeeds,
} from './costing/machining/calculators/machining-lookup-seeds';

const SPEC_RESOLVED_TABLES: ReadonlySet<string> = new Set([
  'tblRotarySurfaceGrinding',
  'tblStraightBevelGearCutting',
  'tblSpiralBevelGearCutting',
  'tblShaping',
  'tblChamfering',
  'tblCornerRoundingMill',
  'tblChemicalMilling',
  'tblChemicalMillingEtchingRates',
]);
import { NcProgramService } from './services/nc-program.service';
import { DEFAULT_COSTING_LOCATION } from './costing/shared/core/default-rates.constants';
import {
  camTimeOf,
  camTimeOn,
  isCamMillingLine,
  laminateProgramsOf,
  latheAndMillCam,
  latheCamTimeOf,
  latheCamTimeOn,
  type CamTime,
  type LatheCamTime,
  type StoredNcProgram,
} from './costing/cam/cam-time';
import {
  chemicalMillingCallout,
  splitChemicallyMilledPockets,
} from './costing/chemical-milling/chemical-milling-engine';
import { resolveGearRoute } from './costing/machining/operation/gear-routing';
import {
  polygonCallout,
  resolvePolygons,
  splitPolygonPockets,
} from './costing/machining/operation/polygon-routing';
import { machiningLookupSeeds } from './costing/machining/calculators/machining-lookup-seeds';
import type { MachiningCalculatorInputsDto } from './dto/machining-calculator-inputs.dto';
import {
  buildOperationSequence,
  injectDrawingIntelligence,
  toroidsWithoutArc,
} from './costing/machining/operation/operation-sequencer';
import type { OperationLine } from './costing/machining/operation/operation-sequencer';
import {
  BULK_CAVITY_MIN_WIDTH_MM,
  featureRemovedVolumeMm3,
  LARGEST_ROUGHING_CUTTER_MM,
  stockExcess,
  withoutBulkCavities,
} from './costing/machining/operation/stock-excess';
import {
  splitDeepHoleOccurrences,
  resolveDeepHoleRules,
} from './costing/machining/operation/deep-hole-routing';
import {
  broachLengthRangeMm,
  broachWidthRangeMm,
  splitKeywayOccurrences,
} from './costing/machining/operation/keyway-routing';
import {
  catalogGapSummary,
  machiningCatalogCompatibility,
  workTheMachineCanMake,
} from './costing/machining/operation/catalog-compatibility';
import {
  afterOwnMachine,
  composedRouteReview,
  ownMachineLines,
  reviewSentence,
  type ComposedRouteFinding,
} from './costing/machining/process/route-transfer';
import type { RouteCompatibility } from './costing/plastic-molding/operation/route-compatibility';
import { splitWireEdmOccurrences } from './costing/machining/operation/wire-edm-routing';
import {
  camFaceGroupsOf,
  camTurnedFeaturesOf,
  type CamRouteWork,
} from './costing/cam/cam-threads';
import {
  computeInjectionMoldedCostSummary,
  costMoldOnPresses,
  moldingInputOn,
  type MoldingPress,
} from './costing/plastic-molding/process/cost-injection-molding-engine';
import {
  evaluateIMCandidate,
  injectionPressRequirements,
  moldingPressOf,
  selectionCostedOn,
} from './costing/plastic-molding/machine/machine-selector-im';
import type { PlasticReference } from './costing/plastic-molding/plastic-reference';
import { driverImpacts } from './costing/plastic-molding/cost-driver-sensitivity';
import {
  appliedOtherMoldingRouteId,
  projectMoldingRoute,
  type OtherMoldingRouteId,
} from './costing/plastic-molding/molding-route-projection';
import type { InjectionMoldingCostInput } from './costing/plastic-molding/process/cost-injection-molding-engine';
import {
  requiredClampForce,
  type MaterialClampProperties,
} from './costing/plastic-molding/clamp-force';
import {
  shotGppsGramsPerCavity,
  shotWeightKgPerPart,
} from './costing/plastic-molding/shot-size';
import {
  MATERIAL_OVERHEAD_PCT,
  RATES_SOURCE_LABEL,
  computeTapCycleSec,
  resolveTapPhysicsInputs,
  TAP_UNLOAD_SEC,
  TAP_MOTION_SOURCES,
  TAP_SURFACE_SPEED_SOURCE,
  TAP_ENGAGEMENT_SOURCE,
  isoCoarsePitchMm,
  resolveDrillingSpeedFeed,
  COUNTERSINK_SPEED_FACTOR,
  DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL,
  HOLE_OP_UNLOAD_SEC,
  resolveReamPhysicsInputs,
  TIGHT_TOLERANCE_REAM_THRESHOLD_MM,
  LOCATION_INFO,
  recommendedBendTonnage,
  bendShoulderWidthMm,
  BEND_SHOULDER_RULE_SOURCE,
  estimateBurlTonnage,
  estimateBurlDiameterMm,
  type SurfaceTreatmentDbRate,
  resolveYieldPct,
} from './costing/shared/core/default-rates.constants';
import type { MachineClass } from './costing/shared/core/default-rates.constants';
import {
  displayCurrencyOf,
  type DisplayCurrency,
} from './costing/shared/core/display-currency';
import { rawMaterialPricePerKg } from './costing/shared/core/material-location-price';
import {
  blankCutoutsOf,
  blankHoleDiametersOf,
  checkMachineCapability,
  outlineIsRectangle,
} from './costing/shared/capability/machine-capability';
import type {
  CapabilityCheck as MachineCapabilityCheck,
  PartGeometryForCapability,
} from './costing/shared/capability/machine-capability';
import type {
  CuttingProcessContext,
  CuttingProcessResult,
} from './costing/shared/core/manufacturing-process.types';
import {
  getProcessLabelForClass,
  getEnginesForFamily,
  ROUTE_ID_FOR_CLASS,
  ROUTE_LABEL_FOR_CLASS,
} from './costing/shared/core/manufacturing-process-registry';
import { computePressBrakeCost } from './costing/sheet-metal/process/press-brake-engine';
import {
  resolveEffectiveSheetThicknessMm,
  resolveScenarioStockForm,
  resolveScenarioCavityCount,
  resolveScenarioMoldingRoute,
} from './costing/shared/physics/scenario-overrides';
import { resolveCostingInputs } from './costing/shared/physics/costing-inputs';
import type {
  CostSummaryDto,
  CostSummaryResponseDto,
  ProcessLineCost,
  FeatureOp,
  CostStatus,
  RouteMachineSetups,
  SustainabilitySummaryDto,
} from './dto/cost-breakdown.dto';
import type { BlankSpecDto } from './dto/blank-spec.dto';
import type {
  RouteComparisonDto,
  RouteComparisonResponseDto,
  RouteResultDto,
  RouteId,
  RouteCapability,
} from './dto/route-comparison.dto';
import { VALID_ROUTE_IDS } from './dto/apply-route.dto';
import { InspectionKnowledgeService } from '../manufacturing-knowledge/services/inspection-knowledge.service';
import {
  classifyLaserMaterial,
  laserRequirement,
  latheRequirement,
  pressBrakeRequirement,
  holeFormingRequirement,
  vmcRequirement,
  injectionMoldingRequirement,
  largestPunchHitPerimeterMm,
  punchingRequirement,
  waterjetRequirement,
  shearRequirement,
  plasmaCutRequirement,
  laserPunchRequirement,
  pressFormingRequirement,
  rollBendingRequirement,
  deburrSecPerMm,
} from './costing/shared/capability/machine-selection/physics';
import { sandCastingRoute } from './costing/casting/sand/sand-route-comparison';
import { ncKindOf, type NcKind } from './costing/cam/nc-machine';
import { costGapsOf, unmeasuredFeaturesGap } from './costing/shared/core/cost-gaps';
import {
  findRouteDataGaps,
  noCostFeatureLine,
  recommendableRoutes,
  selectAppliableRoute,
  selectRecommendedRoute,
  selectQuotedRoute,
  shouldAddSeparatePressBrakeLine,
  rollBendingGeometryCapability,
  rolledFormNeedsRollBender,
  drawnShellNeedsDrawing,
  drawnShellFromFeatures,
  routeProducesBlank,
  cuttingFeatureCoverage,
  requiredCutFeatures,
  CUT_FEATURE_TYPES,
  preferRealRate,
  hardToolingVolumeCapability,
  isAutoRoutable,
  routesTakingSecondary,
  unpricedReason,
  r2,
} from './costing/shared/core/engine-kernel';
import {
  computeProgressiveDieToolingCost,
  progressiveDieToolingDataGap,
  buildProgressiveDieToolingLine,
} from './costing/sheet-metal/process/progressive-die-tooling-engine';
import {
  composeFeatureDrivenOperations,
  composeOperationSequence,
} from './costing/sheet-metal/operation/feature-driven-operations';
import { MATERIAL_MRR_CM3_MIN } from './costing/shared/capability/machine-selection/physics';
import type { MachineRequirement } from './costing/shared/capability/machine-selection/physics';
import { estimatedToolHeightMm } from './costing/shared/capability/machine-selection/press-checks';
import {
  explainCandidate,
  fetchMachinePool,
} from './costing/shared/capability/machine-selection/selector';
import type {
  CapabilityCheck,
  MachineCandidate,
  MachineRecommendation,
  MachineSelectionResult,
} from './dto/machine-selection.dto';
import { convertSelectionRates } from './costing/shared/capability/machine-selection/rate-from-candidate';
import { benchStepsFor } from './costing/machining/bench-steps';
import {
  ExchangeRateService,
  RateSnapshot,
} from '../../common/exchange-rate/exchange-rate.service';
import type { RateResolutionService } from './services/rate-resolution.service';
import { CalculatorCatalogService } from './services/calculator-catalog.service';
import { MaterialResolutionService } from './services/material-resolution.service';
import {
  MachineDiscoveryService,
  type MachiningRouteRole,
} from './services/machine-discovery.service';
import { type BlankResult } from './costing/sheet-metal/machine/blank-stock-candidates';
import { CastingReferenceService } from './costing/casting/casting-reference.service';
import { SandCatalogOperationsService } from './costing/casting/sand/sand-catalog-operations.service';
import { MachiningAllowanceService } from './costing/casting/machining-allowance.service';
import {
  CalculatorFieldOverridesService,
  overridesByCalculator,
} from './services/calculator-field-overrides.service';
import {
  mouldingMethodOf,
  type MachiningAllowanceResult,
} from './costing/casting/machining-allowance';
import {
  SandCostService,
  type SandCostResult,
} from './costing/casting/sand/sand-cost.service';
import {
  InvestmentCostService,
  type InvestmentCostResult,
} from './costing/casting/investment/investment-cost.service';
import { investmentCastingRoute } from './costing/casting/investment/investment-route-comparison';
import { ForgingCostService } from './costing/forging/forging-cost.service';
import { PowderMetalCostService } from './costing/powder-metal/powder-metal-cost.service';
import {
  CompositesCostService,
  type CompositeLaminateSummary,
} from './costing/composites/composites-cost.service';
import {
  AdditiveCostService,
  type AdditiveBuildSummary,
} from './costing/additive/additive-cost.service';
import { buildAdditiveCostSummary } from './costing/additive/additive-cost-summary';
import { ADDITIVE, additiveDomainOf } from './costing/additive/additive-domain';
import {
  additiveRouteFor,
  additiveRouteId,
} from './costing/additive/additive-route-comparison';
import {
  BarTubeCostService,
  type BarTubeGeometrySummary,
} from './costing/bar-tube/bar-tube-cost.service';
import {
  RotoBlowCostService,
  type RotoBlowGeometrySummary,
} from './costing/roto-blow/roto-blow-cost.service';
import { buildRotoBlowCostSummary } from './costing/roto-blow/roto-blow-cost-summary';
import {
  ROTO_BLOW_ROUTES,
  type RotoBlowRouteKey,
} from './costing/roto-blow/roto-blow-route';
import {
  rotoBlowRouteFor,
  rotoBlowRouteId,
} from './costing/roto-blow/roto-blow-route-comparison';
import { PcbCostService, type PcbCostResult } from './costing/pcb/pcb-cost.service';
import type {
  PcbGeometrySummary,
  PcbModelGeometry,
} from './costing/pcb/board-graph/pcb-geometry';
import { buildPcbCostSummary } from './costing/pcb/pcb-cost-summary';
import { PCB_ROUTES, type PcbRouteKey } from './costing/pcb/pcb-route';
import { pcbRouteFor, pcbRouteId } from './costing/pcb/pcb-route-comparison';
import { buildBarTubeCostSummary } from './costing/bar-tube/bar-tube-cost-summary';
import { BAR_TUBE_ROUTES, type BarTubeRouteKey } from './costing/bar-tube/bar-tube-route';
import {
  barTubeRouteFor,
  barTubeRouteId,
} from './costing/bar-tube/bar-tube-route-comparison';
import {
  AssemblyCostService,
  componentsOf,
  type AssemblyCostResult,
} from './costing/assembly/assembly-cost.service';
import { InsertMoldingService } from './costing/plastic-molding/insert/insert-molding.service';
import {
  INSERT_MOLDING_ROUTE_KEY,
  INSERT_MOLDING_ROUTES,
  chooseInsertRoute,
  insertMoldingRouteId,
  insertsOf,
  isTablePress,
  priceInsertRoutes,
} from './costing/plastic-molding/insert/insert-molding';
import { firstArticleSummary } from './costing/secondary/first-article';
import { insertMoldingRouteFor } from './costing/plastic-molding/insert/insert-molding-route-comparison';
import { lineToLocal } from './costing/casting/sand/sand-cost';
import { gap as gapLine } from './costing/casting/casting-finishing';
import { buildAssemblyCostSummary } from './costing/assembly/assembly-cost-summary';
import { ASSEMBLY_ROUTES } from './costing/assembly/assembly-route';
import {
  assemblyRouteFor,
  assemblyRouteId,
} from './costing/assembly/assembly-route-comparison';
import {
  PartAssemblyCostService,
  type PartAssemblyCostResult,
} from './costing/part-assembly/part-assembly-cost.service';
import { buildPartAssemblyCostSummary } from './costing/part-assembly/part-assembly-cost-summary';
import { PART_ASSEMBLY_ROUTES } from './costing/part-assembly/part-assembly-route';
import {
  partAssemblyRouteFor,
  partAssemblyRouteId,
} from './costing/part-assembly/part-assembly-route-comparison';
import {
  allowanceVolume,
  asPrimaryFaceIds,
  deriveBlankSource,
  isMachiningLine,
  BLANK_FAMILY,
  BLANK_PROCESS,
  type DerivedBlankOut,
} from './costing/two-model/derived-blank';
import {
  twoModelGapSummary,
  withSourceComponent,
  TWO_MODEL_FAMILY,
  TWO_MODEL_SOURCE_VERSION,
} from './costing/two-model/two-model-cost';
import { twoModelRoute } from './costing/two-model/two-model-route-comparison';
import { buildCompositesCostSummary } from './costing/composites/composites-cost-summary';
import { COMPOSITES_ROUTES } from './costing/composites/composites-route';
import {
  compositesRouteFor,
  compositesRouteId,
} from './costing/composites/composites-route-comparison';
import { buildPowderMetalCostSummary } from './costing/powder-metal/powder-metal-cost-summary';
import { powderMetalRoute } from './costing/powder-metal/powder-metal-route-comparison';
import type { ForgingHole } from './costing/forging/forging-route';
import { buildForgingCostSummary } from './costing/forging/forging-cost-summary';
import {
  forgingRouteFor,
  forgingRouteId,
} from './costing/forging/forging-route-comparison';
import { FORGING_ROUTES } from './costing/forging/forging-route';
import {
  castingFamilyOption,
  chooseCastingFamily,
} from './costing/casting/casting-process-choice';
import {
  MULTI_SHOT_DESIGN_HOURS_FACTOR,
  MULTI_SHOT_PRESS_CLASS,
  MULTI_SHOT_ROUTE_KEY,
  MULTI_SHOT_ROUTES,
  chooseMultiShotRoute,
  multiShotCycleRun,
  multiShotRouteId,
  priceMultiShotRoutes,
  shotEntriesOf,
  type MultiShotShot,
  type ShotNeed,
} from './costing/plastic-molding/multi-shot/multi-shot';
import { multiShotRouteFor } from './costing/plastic-molding/multi-shot/multi-shot-route-comparison';
import { isMetalType } from '../raw-materials/material-moldability';
import type { MoldInsert } from './costing/plastic-molding/insert/insert-molding';
import { MultiShotService } from './costing/plastic-molding/multi-shot/multi-shot.service';
import {
  BAR_FORM_OF_STOCK,
  MultiSpindleCostService,
  type MultiSpindleCostResult,
} from './costing/multi-spindle/multi-spindle-cost.service';
import { buildMultiSpindleCostSummary } from './costing/multi-spindle/multi-spindle-cost-summary';
import {
  MULTI_SPINDLE_ROUTES,
  type MultiSpindleRouteKey,
} from './costing/multi-spindle/multi-spindle-route';
import {
  multiSpindleRouteFor,
  multiSpindleRouteId,
} from './costing/multi-spindle/multi-spindle-route-comparison';
import { computeHpdc, type CastingGeometry } from './costing/casting/hpdc-engine';
import {
  buildCastingCostSummary,
  castingProcessOfFamily,
} from './costing/casting/casting-cost-summary';
import {
  FeatureToleranceService,
  type MachiningNeedView,
} from './services/feature-tolerance.service';
import { priceSecondaryMachining } from './costing/shared/tolerance/secondary-machining-cost';
import {
  selectCastingOperations,
  topLevelCatalogRows,
} from './costing/casting/casting-feature-operations';
import {
  calculatorDefaultSource,
  calculatorFieldRef,
  forPart,
  runReferenceCalculator,
  type ReferenceCalculators,
} from './costing/shared/calculators/reference-calculator';
import { castingSeed } from './costing/casting/casting-calculator-seeds';
import {
  cleaningLine,
  meltingLine,
  partingLineGrindingLine,
  trimLine,
  visualInspectionLine,
} from './costing/casting/casting-finishing';
import { computeDieTooling, type DieToolingResult } from './costing/casting/die-tooling';
import { readFinishingMachines } from './costing/casting/casting-reference.service';
import {
  HPDC_MACHINE_CLASS_ID,
  HPDC_PROCESS,
  type HpdcResult,
} from './costing/casting/hpdc-engine';
import { MACHINING_REFERENCE_SOURCE_VERSION } from './costing/machining/lookup/machining-lookup-tables';
import {
  GDC_MACHINE_CLASS_ID,
  GDC_PROCESS,
  computeGdc,
} from './costing/casting/gdc-engine';
import {
  chooseDieCastingProcess,
  resolveScenarioDieCastingProcess,
  dieCastingRouteId,
  DIE_CASTING_PROCESSES,
} from './costing/casting/die-casting-process-choice';
import { CASTING_NOT_FORMED_OPERATION } from './costing/casting/casting-feature-operations';
import { wallFeasibility } from './costing/casting/casting-reference';
import {
  permanentMoldBorders,
  pressDieBorders,
  type DieBorders,
} from './costing/casting/die-tooling';
import {
  priceCoreRoute,
  type CastingCore,
  type CoreRouteResult,
} from './costing/casting/coremaking';
import {
  resolveSecondarySelection,
  secondaryProcessLine,
  type SecondaryGroup,
  type SecondaryResultLike,
  type SecondarySelection,
} from './costing/shared/secondary-operations';
import { matchSurfaceTreatmentCallout } from './costing/surface/surface-treatment-engine';
import { surfaceCalloutOf } from './costing/surface/surface-callout';
import type {
  CalculatorRunDto,
  SecondaryOperationsDto,
  SecondaryOptionDto,
} from './dto/cost-breakdown.dto';
import type {
  DieCastingProcessChoiceDto,
  DieCastingProcessOptionDto,
  SourceRef,
} from './dto/cost-breakdown.dto';
import { cadEvidenceKey } from './costing/shared/cad-evidence';
import { sourceRefOfSeed } from './costing/shared/seed-source-ref';
import {
  burringSeedRefs,
  counterboreDepthRef,
  countersinkDepthRef,
  drillingFeedRef,
  drillingSpeedRef,
  holeOperationSeedRefs,
  pemSeedRefs,
  reamingSeedRefs,
  utsRef,
  deburrTimeRef,
  inspectionSeedRefs,
  laserCutSeedRefs,
  manualDeburrRef,
  materialSeedRefs,
  pressBrakeSeedRefs,
  sheetThicknessRef,
  smVariableRef,
  turretSeedRefs,
  waterjetSeedRefs,
} from './costing/sheet-metal/lookup/sheet-metal-source-refs';
import { realBendLengthsMm } from './costing/shared/bend-lengths';
import { cachedRead, runWithRequestCache } from './costing/shared/core/request-cache';
import {
  askedCostRegion,
  loadCostRegions,
  namedCostRegion,
  regionToCostIn,
  runWithCostRegion,
} from './costing/shared/region/cost-region';
import {
  machiningClassOfRecord,
  rememberMaterialClass,
  standInNote,
} from './costing/machining/material-class';
import { ReferenceMemo } from '../../common/cache/reference-memo';
import { Traced } from '../../telemetry/traced';

export function hasMeasuredGeometry(item: {
  volume?: number | null;
  maxLength?: number | null;
  maxWidth?: number | null;
  maxHeight?: number | null;
}): boolean {
  return [item.volume, item.maxLength, item.maxWidth, item.maxHeight].every(
    (v) => Number(v) > 0,
  );
}

function isCastingChoice(item: {
  scenarioOverrides?: Record<string, unknown> | null;
  manufacturingFamilyOverride?: string | null;
}): boolean {
  return (
    item.scenarioOverrides?.['processGroup'] === CASTING_PROCESS_GROUP &&
    !(item.manufacturingFamilyOverride ?? '').trim()
  );
}

export function holeGroupsOfGraph(features: unknown): Array<{
  diameter_mm: number;
  count: number;
  depth_mm?: number;
  occurrences: FeatureOccurrenceRef[];
}> {
  if (!Array.isArray(features)) return [];
  const groups = new Map<
    number,
    {
      diameter_mm: number;
      count: number;
      depth_mm?: number;
      occurrences: FeatureOccurrenceRef[];
    }
  >();
  for (const f of features as Array<Record<string, any>>) {
    if (f?.feature_type !== 'SimpleHole' || typeof f.id !== 'string') continue;
    (Array.isArray(f.occurrences) ? f.occurrences : []).forEach(
      (o: Record<string, any>, occurrenceIndex: number) => {
        const diameter = Number(o?.diameter_mm ?? f.diameter_mm ?? f.params?.diameter_mm);
        if (!(diameter > 0)) return;
        const key = Math.round(diameter * 10) / 10;
        const depth = Number(o?.depth_mm ?? f.depth_mm ?? f.params?.depth_mm);
        const g = groups.get(key) ?? { diameter_mm: key, count: 0, occurrences: [] };
        g.count += 1;
        if (depth > 0) g.depth_mm = Math.max(g.depth_mm ?? 0, depth);
        g.occurrences.push({ featureId: f.id, occurrenceIndex });
        groups.set(key, g);
      },
    );
  }
  return [...groups.values()];
}

export function convertRouteOptions<
  T extends { totalCost: number | null; materialCost?: number | null },
>(options: readonly T[], conv: (v: number) => number): T[] {
  return options.map((o) => ({
    ...o,
    totalCost: o.totalCost != null ? conv(o.totalCost) : null,
    ...(o.materialCost != null ? { materialCost: conv(o.materialCost) } : {}),
  }));
}

export function hasCostModel(family: string): boolean {
  return (
    isMachiningFamily(family) ||
    family === 'sheet_metal' ||
    family === 'plastic_molded' ||
    family === 'forged' ||
    family === 'powder_metal' ||
    family === 'composite' ||
    family === 'additive' ||
    family === 'bar_tube' ||
    family === 'roto_blow' ||
    family === ASSEMBLY_FAMILY ||
    family === PART_ASSEMBLY_FAMILY ||
    family === PCB_FAMILY ||
    family === TWO_MODEL_FAMILY ||
    castingProcessOfFamily(family) !== null
  );
}

const materialGapOf = (s: CostSummaryDto): string | null => {
  const line = s.processLines.find(
    (l) =>
      l.physicsGap &&
      'requiredCapability' in l.physicsGap &&
      l.physicsGap.requiredCapability === 'An injection-molding material',
  );
  return line?.physicsGap && 'reason' in line.physicsGap ? line.physicsGap.reason : null;
};

const isInsertMolding = (item: { scenarioOverrides?: Record<string, unknown> | null }) =>
  item.scenarioOverrides?.['processGroup'] === INSERT_MOLDING_PROCESS_GROUP;

const isMultiShot = (item: { scenarioOverrides?: Record<string, unknown> | null }) =>
  item.scenarioOverrides?.['processGroup'] === MULTI_SHOT_PROCESS_GROUP;

const isMultiSpindle = (item: { scenarioOverrides?: Record<string, unknown> | null }) =>
  item.scenarioOverrides?.['processGroup'] === MULTI_SPINDLE_PROCESS_GROUP;
const isHydroforming = (item: { scenarioOverrides?: Record<string, unknown> | null }) =>
  item.scenarioOverrides?.processGroup === HYDROFORMING_PROCESS_GROUP;
const isRollForming = (item: { scenarioOverrides?: Record<string, unknown> | null }) =>
  item.scenarioOverrides?.processGroup === ROLL_FORMING_PROCESS_GROUP;
interface StockRouteMaterial {
  usdToLocal: number;
  fx: RateSnapshot;
  material: {
    name: string | null;
    grade: string | null;
    densityKgM3: number;
    pricesPerKg: Partial<Record<StockPriceForm, number>>;
    priceBorrowedFrom?: Partial<Record<StockPriceForm, string>>;
    record?: { id: string; name: string; densityColumn: string | null } | null;
  };
}
const isStockMachining = (item: { scenarioOverrides?: Record<string, unknown> | null }) =>
  isStockMachiningProcess(
    item.scenarioOverrides?.processGroup as string | null | undefined,
  );
interface MachinedPiece {
  sizesMm: [number, number, number];
  weightKg: number | null;
  bar: { diameterMm: number; lengthMm: number } | null;
}

const usesStockModel = (
  item: { scenarioOverrides?: Record<string, unknown> | null },
  family: string,
) => isMachiningFamily(family) && !(family === 'turned' && isMultiSpindle(item));
const isRecommendable = (route: { routeId: string; autoRoutable?: boolean }) =>
  route.autoRoutable !== false &&
  (VALID_ROUTE_IDS as readonly string[]).includes(route.routeId);
const quotedMachiningRoute = <T extends MachiningRouteStanding>(
  routes: readonly T[],
): T | null => selectQuotedRoute(routes, isRecommendable);
type PlateCutClass =
  'fiber_laser' | 'co2_laser' | 'plasma_cut' | 'oxyfuel_cut' | 'waterjet';
export const costedFromDrawing = (item: {
  file3dPath?: string | null;
  fileStepPath?: string | null;
  featureGraph?: unknown;
}): boolean =>
  !(item.fileStepPath ?? item.file3dPath) &&
  (item.featureGraph as { summary?: { drawingMeasure?: unknown } } | null | undefined)
    ?.summary?.drawingMeasure != null;

export const millingTimedByCam = (item: {
  scenarioOverrides?: Record<string, unknown> | null;
  file3dPath?: string | null;
  fileStepPath?: string | null;
}): boolean =>
  isStockMachiningProcess(scenarioProcessGroup(item)) &&
  !!(item.fileStepPath ?? item.file3dPath);

function moldingMaterialOf(
  m: Awaited<ReturnType<BomItemCostingService['resolveMaterialForFamily']>>,
) {
  return {
    materialCostPerKg: m.materialCostPerKg,
    materialDensityKgM3: m.materialDensityKgM3,
    materialSource: m.materialSource,
    materialType: m.materialType,
    materialStockForm: m.stockForm,
    materialMatlState: m.matlState,
    materialClamp: m.clampProperties,
    materialRecord: m.materialRecord,
    realResinInputs: {
      meltingTempC: m.meltingTempC,
      moldTempC: m.moldTempC,
      ejectionTempC: m.ejectionTempC,
      specificHeatMeltJgC: m.specificHeatMeltJgC,
      thermalConductivityMeltWMK: m.thermalConductivityMeltWMK,
      densityOfMeltKgM3: m.densityOfMeltKgM3,
    },
  };
}

interface MilledSetupSplit {
  stay: OperationLine[];
  away: OperationLine[];
  awaySetups: number;
  stayApproaches: SetupApproach[];
  awayApproaches: SetupApproach[];
}

const DEBURR_STATION_CLASSES: ReadonlySet<string> = new Set([
  'manual_deburr',
  'deburring',
]);
export const DEBURR_SETUPS_BASIS =
  "The reference's default number of deburring setups (the machining variable defaultNumberDeburrSetups): not counted from this part";

const FEATURE_MACHINING_COST_CONTEXT = {
  qairPerHr: 0,
  inspTimeMin: 0,
  samplingRate: 0,
  yieldPct: 1,
  netMatCost: 0,
  netWeightKg: 0,
  scrapPricePerKg: 0,
};

function withFinerOperations<T extends CostSummaryDto>(
  dto: T,
  finer: { lines: ProcessLineCost[]; warnings: string[] } | undefined,
  machineClass: string,
): T {
  if (!finer) return dto;
  const out = appendLines(
    dto,
    finer.lines,
    afterOwnMachine(dto.processLines, machineClass),
  );
  return finer.warnings.length > 0
    ? { ...out, warnings: [...out.warnings, ...finer.warnings] }
    : out;
}

function appendLines<T extends CostSummaryDto>(
  dto: T,
  lines: ProcessLineCost[],
  at: number = dto.processLines.length,
): T {
  if (lines.length === 0) return dto;
  const extra = lines.reduce((t, l) => t + l.totalCost, 0);
  const gaps = lines.filter((l) => l.physicsGap).map((l) => l.process);
  const incomplete = [...(dto.incompleteProcesses ?? []), ...gaps];
  return {
    ...dto,
    processLines: [
      ...dto.processLines.slice(0, at),
      ...lines,
      ...dto.processLines.slice(at),
    ],
    totalProcessCost: dto.totalProcessCost + extra,
    totalCost: dto.totalCost + extra,
    cycleTimes: {
      ...dto.cycleTimes,
      totalMin: dto.cycleTimes.totalMin + lines.reduce((t, l) => t + l.cycleTimeMin, 0),
    },
    ...(incomplete.length
      ? { incompleteProcesses: incomplete, costStatus: 'incomplete' as const }
      : {}),
    ...(gaps.length
      ? { uncostedOperations: [...new Set([...(dto.uncostedOperations ?? []), ...gaps])] }
      : {}),
  };
}

function convertLineMoney(l: ProcessLineCost, conv: (n: number) => number) {
  return {
    setupCost: conv(l.setupCost),
    runCost: conv(l.runCost),
    totalCost: conv(l.totalCost),
    hourlyRate: conv(l.hourlyRate),
    labourRate: l.labourRate != null ? conv(l.labourRate) : l.labourRate,
    ...(l.machineCostPerPart != null
      ? { machineCostPerPart: conv(l.machineCostPerPart) }
      : {}),
    ...(l.laborCostPerPart != null ? { laborCostPerPart: conv(l.laborCostPerPart) } : {}),
    ...(l.otherCostPerPart != null ? { otherCostPerPart: conv(l.otherCostPerPart) } : {}),
  };
}

import { BOMItemsService } from './bom-items.service';
import { boundedFeatureCount } from './feature-graph-bounds';
import { MachineRateService } from './services/machine-rate.service';
import { CostOverridesService } from './services/cost-overrides.service';
import { NestingCostService } from './services/nesting-cost.service';

function allowanceRef(label: string, sec: number, source: string): SourceRef {
  return calculationRef(label, [
    inputStep(label, 's', sec, source),
    resultStep(label, 's', sec, 'A fixed allowance, once per operation'),
  ]);
}

function tappingSeedRefs(
  t: {
    size: string;
    count: number;
    pitchMm?: number;
    depthMm?: number;
    occurrences?: readonly FeatureOccurrenceRef[];
  },
  tap: ReturnType<typeof resolveTapPhysicsInputs>,
  sheetThicknessMm: number,
  fallbackDepthMm: number | null,
): Record<string, SourceRef> {
  const holes =
    featuresRef(`${t.size} tapped holes`, t.occurrences) ??
    calculationRef(`${t.size} thread callout`, [
      inputStep(
        'Thread size',
        null,
        t.size,
        'The thread callout (drawing analysis, or the CAD thread recognition)',
      ),
      inputStep('Threads', null, t.count, 'The thread callout: threads of this size'),
    ]);
  const size = inputStep(
    'Thread size',
    null,
    t.size,
    'The thread callout of this size group',
    holes,
  );
  return {
    'No of Uses': holes,
    'Tap Diameter': calculationRef('Tap Diameter', [
      size,
      resultStep(
        'Tap Diameter',
        'mm',
        tap.diameterMm,
        tap.diameterIsAssumed
          ? 'No M-diameter in the size: the assumed tap diameter'
          : 'The M-diameter of the thread size',
      ),
    ]),
    Length: tap.depthIsAssumed
      ? fallbackDepthMm != null
        ? calculationRef('Tapped length (no tapped-hole depth)', [
            inputStep(
              'Sheet thickness',
              'mm',
              sheetThicknessMm,
              'CAD: the sheet thickness the thread is tapped through',
            ),
            resultStep('Length', 'mm', tap.depthMm, 'The sheet thickness'),
          ])
        : calculationRef('Tapped length (no tapped-hole depth): the thread engagement', [
            resultStep(
              'Tap Diameter',
              'mm',
              tap.diameterMm,
              tap.diameterIsAssumed
                ? 'No M-diameter in the size: the assumed tap diameter'
                : 'The M-diameter of the thread size',
            ),
            inputStep(
              'Material family',
              null,
              tap.materialFamily,
              "The material grade's family (classifyMaterialFamily)",
            ),
            resultStep(
              'Length',
              'mm',
              tap.depthMm,
              `${tap.materialFamily === 'aluminum' ? '2' : '1'} x Tap Diameter. ${TAP_ENGAGEMENT_SOURCE}`,
            ),
          ])
      : holes,
    'Cutting Speed': calculationRef(`Tapping surface speed, ${tap.materialFamily}`, [
      inputStep(
        'Material family',
        null,
        tap.materialFamily,
        "The material grade's family (classifyMaterialFamily)",
      ),
      resultStep(
        'Cutting Speed',
        'm/min',
        tap.surfaceSpeedMMin,
        `HSS tapping surface speed of the family: ${TAP_SURFACE_SPEED_SOURCE[tap.materialFamily] ?? TAP_SURFACE_SPEED_SOURCE.__default__} (TAP_SURFACE_SPEED_M_MIN_BY_MATERIAL)`,
      ),
    ]),
    'Feed per Rev':
      t.pitchMm != null
        ? holes
        : calculationRef('Thread pitch', [
            size,
            resultStep(
              'Feed per Rev',
              'mm',
              tap.pitchMm,
              tap.pitchIsAssumed
                ? 'Off the ISO 261 coarse series: the assumed pitch'
                : 'The ISO 261 coarse pitch of the nominal diameter',
            ),
          ]),
  };
}

interface MadeWorkholdingContext {
  item: BOMItemResponseDto;
  fg: unknown;
  family: string;
  location: string;
  accessToken: string;
  rates: { convertStrict(from: string, to: string): number };
  localCode: string;
  mill: MHRRateInput | null | undefined;
  annualVolume: number | null | undefined;
  productionLifeYears: number | null | undefined;
}

function graphFeaturesOf(row: unknown): unknown[] | undefined {
  interface Graph {
    features?: unknown[];
  }
  const held = row as
    | { feature_graph_v2?: Graph; machining_features?: { feature_graph_v2?: Graph } }
    | null
    | undefined;
  return (held?.feature_graph_v2 ?? held?.machining_features?.feature_graph_v2)?.features;
}

function fieldSourceNote(field: { input_config?: unknown }): string | null {
  const config = (field.input_config ?? {}) as Record<string, unknown>;
  const note = config.source ?? config.helpText;
  return typeof note === 'string' && note.trim() ? note.trim() : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class BomItemCostingService {
  private readonly logger = new Logger(BomItemCostingService.name);

  constructor(
    private readonly items: BOMItemsService,
    private readonly rates: MachineRateService,
    private readonly overrides: CostOverridesService,
    private readonly nesting: NestingCostService,
    private readonly databaseService: DatabaseService,
    private readonly inspectionKnowledge: InspectionKnowledgeService,
    private readonly smLookup: SheetMetalLookupService,
    private readonly machiningLookup: MachiningLookupService,
    private readonly exchangeRateService: ExchangeRateService,
    private readonly calculatorCatalogService: CalculatorCatalogService,
    private readonly materialResolutionService: MaterialResolutionService,
    private readonly machineDiscoveryService: MachineDiscoveryService,
    private readonly secondaryProcessService: SecondaryProcessService,
    private readonly plasticReferenceService: PlasticReferenceService,
    private readonly plasticRouteComparison: PlasticRouteComparisonService,
    private readonly castingReferenceService: CastingReferenceService,
    private readonly sandCostService: SandCostService,
    private readonly featureToleranceService: FeatureToleranceService,
    private readonly smCatalogOperations: SheetMetalCatalogOperationsService,
    private readonly plasticCatalogOperations: PlasticCatalogOperationsService,
    private readonly sandCatalogOperations?: SandCatalogOperationsService,
    private readonly machiningAllowance?: MachiningAllowanceService,
    private readonly investmentCostService?: InvestmentCostService,
    private readonly forgingCostService?: ForgingCostService,
    private readonly powderMetalCostService?: PowderMetalCostService,
    private readonly compositesCostService?: CompositesCostService,
    private readonly additiveCostService?: AdditiveCostService,
    private readonly barTubeCostService?: BarTubeCostService,
    private readonly assemblyCostService?: AssemblyCostService,
    private readonly insertMoldingService?: InsertMoldingService,
    private readonly multiShotService?: MultiShotService,
    private readonly multiSpindleCostService?: MultiSpindleCostService,
    private readonly partAssemblyCostService?: PartAssemblyCostService,
    private readonly rotoBlowCostService?: RotoBlowCostService,
    private readonly hydroformingCostService?: HydroformingCostService,
    private readonly rollFormingCostService?: RollFormingCostService,
    private readonly stockMachiningCostService?: StockMachiningCostService,
    private readonly pcbCostService?: PcbCostService,
    private readonly ncProgramService?: NcProgramService,
  ) {}

  private convertMachineSelectionCost(
    ms: MachineSelectionResult | undefined,
    conv: (v: number) => number,
  ): MachineSelectionResult | undefined {
    return convertSelectionRates(ms, conv);
  }

  private resolveDisplayCurrency(
    scenarioOverrides: Record<string, unknown> | null | undefined,
    localCurrencyCode: string,
    rates: RateSnapshot,
  ): DisplayCurrency {
    return displayCurrencyOf(scenarioOverrides, localCurrencyCode, rates);
  }

  private normalizeCostSummaryToCurrency(
    dto: CostSummaryDto,
    rates: RateSnapshot,
    localCurrencyCode: string,
    scenarioOverrides: Record<string, unknown> | null | undefined,
  ): CostSummaryDto {
    const incompleteProcesses = dto.processLines
      .filter((l) => !!l.physicsGap)
      .map((l) => l.process);
    const costStatus: CostStatus =
      incompleteProcesses.length > 0 ? 'incomplete' : 'complete';
    const uncostedOperations = [
      ...new Set([...incompleteProcesses, ...(dto.uncostedOperations ?? [])]),
    ];
    const failed = {
      uncostedOperations: uncostedOperations.length ? uncostedOperations : undefined,
    };
    const { currency, currencySymbol, rate, usdToDisplayRate } =
      this.resolveDisplayCurrency(scenarioOverrides, localCurrencyCode, rates);
    if (currency === localCurrencyCode) {
      return {
        ...dto,
        currency,
        currencySymbol,
        toUsdRate: 1,
        usdToDisplayRate,
        costStatus,
        incompleteProcesses: incompleteProcesses.length ? incompleteProcesses : undefined,
        ...failed,
      };
    }
    const conv = (v: number) => v * rate;
    return {
      ...dto,
      costStatus,
      incompleteProcesses: incompleteProcesses.length ? incompleteProcesses : undefined,
      ...failed,
      materialCost: conv(dto.materialCost),
      materialCostPerKg: conv(dto.materialCostPerKg),
      processLines: dto.processLines.map((l) => ({
        ...l,
        ...convertLineMoney(l, conv),
        machineSelection: this.convertMachineSelectionCost(l.machineSelection, conv),
        machineChoice: l.machineChoice
          ? {
              ...l.machineChoice,
              candidates: l.machineChoice.candidates.map((c) => ({
                ...c,
                perPartCost: c.perPartCost != null ? conv(c.perPartCost) : null,
              })),
            }
          : l.machineChoice,
      })),
      totalProcessCost: conv(dto.totalProcessCost),
      totalCost: conv(dto.totalCost),
      ...(dto.driverImpacts
        ? {
            driverImpacts: dto.driverImpacts.map((d) => ({
              ...d,
              deltaPerPart: conv(d.deltaPerPart),
              lines: d.lines.map((l) => ({ ...l, deltaPerPart: conv(l.deltaPerPart) })),
            })),
          }
        : {}),
      blankSpec: dto.blankSpec
        ? { ...dto.blankSpec, wasteCost: conv(dto.blankSpec.wasteCost) }
        : dto.blankSpec,
      sustainability: {
        ...dto.sustainability,
        wasteCostInr: conv(dto.sustainability.wasteCostInr),
      },
      costOverrides: dto.costOverrides
        ? Object.fromEntries(
            Object.entries(dto.costOverrides).map(([k, v]) => [k, conv(v)]),
          )
        : dto.costOverrides,
      dieCastingProcess: dto.dieCastingProcess
        ? {
            ...dto.dieCastingProcess,
            options: dto.dieCastingProcess.options.map((o) => ({
              ...o,
              pieceCost: o.pieceCost != null ? conv(o.pieceCost) : null,
              toolingPerPart: o.toolingPerPart != null ? conv(o.toolingPerPart) : null,
              total: o.total != null ? conv(o.total) : null,
            })),
          }
        : dto.dieCastingProcess,
      ...(dto.forging
        ? {
            forging: {
              ...dto.forging,
              options: convertRouteOptions(dto.forging.options, conv),
            },
          }
        : {}),
      ...(dto.composites
        ? {
            composites: {
              ...dto.composites,
              options: convertRouteOptions(dto.composites.options, conv),
            },
          }
        : {}),
      ...(dto.additive
        ? {
            additive: {
              ...dto.additive,
              options: convertRouteOptions(dto.additive.options, conv),
            },
          }
        : {}),
      ...(dto.barTube
        ? {
            barTube: {
              ...dto.barTube,
              options: convertRouteOptions(dto.barTube.options, conv),
            },
          }
        : {}),
      ...(dto.rotoBlow
        ? {
            rotoBlow: {
              ...dto.rotoBlow,
              options: convertRouteOptions(dto.rotoBlow.options, conv),
            },
          }
        : {}),
      ...(dto.pcb
        ? {
            pcb: {
              ...dto.pcb,
              options: convertRouteOptions(dto.pcb.options, conv),
              finishOptions: dto.pcb.finishOptions.map((f) => ({
                ...f,
                totalCost: f.totalCost != null ? conv(f.totalCost) : null,
              })),
            },
          }
        : {}),
      ...(dto.hydroforming
        ? {
            hydroforming: {
              ...dto.hydroforming,
              options: convertRouteOptions(dto.hydroforming.options, conv),
            },
          }
        : {}),
      ...(dto.rollForming
        ? {
            rollForming: {
              ...dto.rollForming,
              options: convertRouteOptions(dto.rollForming.options, conv),
            },
          }
        : {}),
      ...(dto.multiSpindle
        ? {
            multiSpindle: {
              ...dto.multiSpindle,
              options: convertRouteOptions(dto.multiSpindle.options, conv),
            },
          }
        : {}),
      ...(dto.stockMachining
        ? {
            stockMachining: {
              ...dto.stockMachining,
              options: dto.stockMachining.options.map((o) => ({
                ...o,
                materialCost: o.materialCost != null ? conv(o.materialCost) : null,
                sawCost: o.sawCost != null ? conv(o.sawCost) : null,
              })),
              ...(dto.stockMachining.roughing
                ? {
                    roughing: {
                      ...dto.stockMachining.roughing,
                      options: dto.stockMachining.roughing.options.map((o) => ({
                        ...o,
                        materialCost:
                          o.materialCost != null ? conv(o.materialCost) : null,
                        separation: o.separation
                          ? {
                              ...o.separation,
                              cost:
                                o.separation.cost != null
                                  ? conv(o.separation.cost)
                                  : null,
                            }
                          : null,
                        processes: o.processes.map((x) => ({
                          ...x,
                          materialCost:
                            x.materialCost != null ? conv(x.materialCost) : null,
                          cutCost: x.cutCost != null ? conv(x.cutCost) : null,
                        })),
                      })),
                    },
                  }
                : {}),
              scrapCredit: {
                ...dto.stockMachining.scrapCredit,
                credit: conv(dto.stockMachining.scrapCredit.credit),
              },
            },
          }
        : {}),
      ...(dto.insertMolding
        ? {
            insertMolding: {
              ...dto.insertMolding,
              options: convertRouteOptions(dto.insertMolding.options, conv),
            },
          }
        : {}),
      ...(dto.multiShot
        ? {
            multiShot: {
              ...dto.multiShot,
              options: convertRouteOptions(dto.multiShot.options, conv),
            },
          }
        : {}),
      ...(dto.vacuumCasting
        ? {
            vacuumCasting: {
              ...dto.vacuumCasting,
              costPerPartWithTooling:
                dto.vacuumCasting.costPerPartWithTooling != null
                  ? conv(dto.vacuumCasting.costPerPartWithTooling)
                  : null,
            },
          }
        : {}),
      ...(dto.assembly
        ? {
            assembly: {
              ...dto.assembly,
              options: convertRouteOptions(dto.assembly.options, conv),
              consumablesCost: conv(dto.assembly.consumablesCost),
              joints: dto.assembly.joints.map((j) => ({
                ...j,
                consumablesCost:
                  j.consumablesCost != null ? conv(j.consumablesCost) : null,
              })),
            },
          }
        : {}),
      ...(dto.partAssembly
        ? {
            partAssembly: {
              ...dto.partAssembly,
              options: convertRouteOptions(dto.partAssembly.options, conv),
              wireCost: conv(dto.partAssembly.wireCost),
            },
          }
        : {}),
      currency,
      currencySymbol,
      toUsdRate: rate,
      usdToDisplayRate,
    };
  }

  private normalizeRouteComparisonToCurrency(
    dto: Omit<RouteComparisonDto, 'recommendedRouteId'>,
    rates: RateSnapshot,
    localCurrencyCode: string,
    scenarioOverrides: Record<string, unknown> | null | undefined,
  ): Omit<RouteComparisonDto, 'recommendedRouteId'> {
    const { currency, currencySymbol, rate, usdToDisplayRate } =
      this.resolveDisplayCurrency(scenarioOverrides, localCurrencyCode, rates);
    if (currency === localCurrencyCode) {
      return { ...dto, currency, currencySymbol, toUsdRate: 1, usdToDisplayRate };
    }
    const conv = (v: number) => v * rate;
    return {
      ...dto,
      materialCost: conv(dto.materialCost),
      materialCostPerKg: conv(dto.materialCostPerKg),
      routes: dto.routes.map((route) => ({
        ...route,
        processLines: route.processLines.map((l) => ({
          ...l,
          ...convertLineMoney(l, conv),
          machineSelection: this.convertMachineSelectionCost(l.machineSelection, conv),
        })),
        materialCost: conv(route.materialCost),
        abrasiveCost: conv(route.abrasiveCost),
        totalProcessCost: conv(route.totalProcessCost),
        totalCost: route.totalCost != null ? conv(route.totalCost) : route.totalCost,
        ...(route.costPerPartWithTooling != null
          ? { costPerPartWithTooling: conv(route.costPerPartWithTooling) }
          : {}),
        ...(route.vacuumCasting
          ? {
              vacuumCasting: {
                ...route.vacuumCasting,
                costPerPartWithTooling:
                  route.vacuumCasting.costPerPartWithTooling != null
                    ? conv(route.vacuumCasting.costPerPartWithTooling)
                    : null,
              },
            }
          : {}),
      })),
      currency,
      currencySymbol,
      toUsdRate: rate,
      usdToDisplayRate,
    };
  }

  private async buildPartRequirements(input: {
    family: string;
    grade: string | null;
    sheetThicknessMm: number;
    bendCount: number;
    flatPatternAreaMm2: number;
    flatLenMm: number | null;
    flatWidMm: number | null;
    bboxXMm: number;
    bboxYMm: number;
    bboxZMm: number;
    turnedGeometry?: { diameterMm: number; lengthMm: number } | null;
    weightKg: number;
    machinedPiece?: MachinedPiece | null;
    bendLengthsMm?: number[];
    utsMpa: number | null;
    materialClamp: MaterialClampProperties;
    materialMeltDensityKgM3?: number | null;
    extrudedFlangeCount?: number;
    burlDiameterMm?: number;
    cutLengthMm?: number;
    punchHitPerimeterMm?: number;
    materialShearStrengthMpa?: number | null;
    location: string;
    accessToken: string;
  }): Promise<Partial<Record<string, MachineRequirement>>> {
    const requirements: Partial<Record<string, MachineRequirement>> = {};
    const matFamily = classifyLaserMaterial(input.grade);

    if (input.family === 'sheet_metal' || input.sheetThicknessMm > 0) {
      const areaSide =
        input.flatPatternAreaMm2 > 0 ? Math.sqrt(input.flatPatternAreaMm2) : 0;
      const flatLen = input.flatLenMm ?? areaSide;
      const flatWid = input.flatWidMm ?? areaSide;

      const cutReq = laserRequirement({
        thicknessMm: input.sheetThicknessMm,
        materialGrade: input.grade,
        bedLengthMm: flatLen,
        bedWidthMm: flatWid,
      });
      const laserPower = {
        fiber: this.smLookup.getMinLaserPowerRequirement(
          input.grade,
          input.sheetThicknessMm,
          'fiber',
        ),
        co2: this.smLookup.getMinLaserPowerRequirement(
          input.grade,
          input.sheetThicknessMm,
          'co2',
        ),
      };
      for (const engine of getEnginesForFamily('sheet_metal_cutting')) {
        const cls = engine.machineClass as MachineClass;
        if (cls === 'turret_punch') {
          requirements[cls] = punchingRequirement({
            cutLengthMm: input.punchHitPerimeterMm ?? 0,
            materialShearStrengthMpa: input.materialShearStrengthMpa ?? 0,
            thicknessMm: input.sheetThicknessMm,
            bedLengthMm: flatLen,
            bedWidthMm: flatWid,
          });
        } else if (cls === 'waterjet') {
          requirements[cls] = waterjetRequirement({
            thicknessMm: input.sheetThicknessMm,
            bedLengthMm: flatLen,
            bedWidthMm: flatWid,
          });
        } else if (cls === 'shear') {
          requirements[cls] = shearRequirement({
            thicknessMm: input.sheetThicknessMm,
            materialGrade: input.grade,
            cutLengthMm: Math.max(flatLen, flatWid),
          });
        } else if (cls === 'plasma_cut') {
          requirements[cls] = plasmaCutRequirement({
            bedLengthMm: flatLen,
            bedWidthMm: flatWid,
          });
        } else if (cls === 'plasma_punch') {
          requirements[cls] = { kind: 'generic' };
        } else if (cls === 'laser_punch') {
          requirements[cls] = laserPunchRequirement({
            cutLengthMm: input.punchHitPerimeterMm ?? 0,
            materialShearStrengthMpa: input.materialShearStrengthMpa ?? 0,
            thicknessMm: input.sheetThicknessMm,
            materialGrade: input.grade,
            bedLengthMm: flatLen,
            bedWidthMm: flatWid,
          });
        } else if (cls === 'fiber_laser' || cls === 'co2_laser') {
          const power = await laserPower[cls === 'fiber_laser' ? 'fiber' : 'co2'];
          requirements[cls] = power ? { ...cutReq, power } : cutReq;
        } else {
          requirements[cls] = cutReq;
        }
      }

      for (const engine of getEnginesForFamily('sheet_metal_forming')) {
        const cls = engine.machineClass as MachineClass;
        if (
          cls === 'standard_press' ||
          cls === 'tandem_press' ||
          cls === 'progressive_die_press'
        ) {
          requirements[cls] = pressFormingRequirement({
            cutLengthMm: Math.max(flatLen, flatWid),
            materialShearStrengthMpa: input.materialShearStrengthMpa ?? 0,
            thicknessMm: input.sheetThicknessMm,
            materialGrade: input.grade,
            bedLengthMm: flatLen,
            bedWidthMm: flatWid,
          });
        } else if (
          cls === 'roll_bending_2' ||
          cls === 'roll_bending_3' ||
          cls === 'roll_bending_4'
        ) {
          requirements[cls] = rollBendingRequirement({
            thicknessMm: input.sheetThicknessMm,
            rollLengthMm: Math.max(flatLen, flatWid),
          });
        }
      }

      if (input.bendCount > 0) {
        const realMaxBendLength =
          input.bendLengthsMm && input.bendLengthsMm.length > 0
            ? Math.max(...input.bendLengthsMm)
            : null;
        requirements.press_brake = pressBrakeRequirement({
          bendLengthMm: realMaxBendLength ?? Math.max(flatLen, flatWid),
          thicknessMm: input.sheetThicknessMm,
          utsMpa: input.utsMpa,
        });
      }

      if ((input.cutLengthMm ?? 0) > 0) {
        const [deslag, manual, passes] = await Promise.all([
          this.smLookup.getDeslagSecPerMmByMachine(),
          this.machiningLookup.getDeburrParams(detectMaterialClass(input.grade)),
          this.machiningLookup.getDeburrPassesPerEdge(),
        ]);
        requirements.deburring = {
          kind: 'deburr',
          burrEdgeLengthMm: input.cutLengthMm!,
          deslagSecPerMmByMachine: deslag,
          manualDeburr:
            manual.dataFound && manual.linearSpeedMmPerSec > 0 && passes != null
              ? {
                  secPerMm: passes / manual.linearSpeedMmPerSec,
                  source: `tblDeburring ${manual.linearSpeedMmPerSec} mm/s (material code ${manual.materialCutCode ?? '?'}) × ${passes} pass`,
                  ref: manualDeburrRef({
                    linearSpeedMmPerSec: manual.linearSpeedMmPerSec,
                    materialCutCode: manual.materialCutCode,
                    match: manual.match,
                    passes,
                  }),
                }
              : null,
        };
      }

      if ((input.extrudedFlangeCount ?? 0) > 0) {
        requirements.hole_forming = holeFormingRequirement({
          holeDiameterMm: input.burlDiameterMm ?? 3,
          thicknessMm: input.sheetThicknessMm,
          utsMpa: input.utsMpa,
        });
      }
    }

    const piece = input.machinedPiece;
    if (
      input.family === 'milled' ||
      input.family === 'forged' ||
      input.family === 'powder_metal' ||
      castingProcessOfFamily(input.family) !== null
    ) {
      const [x, y, z] = piece?.sizesMm ?? [input.bboxXMm, input.bboxYMm, input.bboxZMm];
      const vmcReq = vmcRequirement({
        bboxXMm: x,
        bboxYMm: y,
        bboxZMm: z,
        finishedWeightKg: piece?.weightKg ?? input.weightKg,
        materialMrrCm3PerMin:
          MATERIAL_MRR_CM3_MIN[matFamily] ?? MATERIAL_MRR_CM3_MIN.OTHER,
      });
      const millingClasses = await this.machineDiscoveryService.getEligibleClasses(
        'primary_milling',
        input.location,
        input.accessToken,
      );
      for (const cls of millingClasses) requirements[cls] = vmcReq;
    }

    if (isTurnedFamily(input.family)) {
      const dims = [input.bboxXMm, input.bboxYMm, input.bboxZMm].sort((a, b) => b - a);
      const latheReq = piece?.bar
        ? latheRequirement({
            maxDiameterMm: piece.bar.diameterMm,
            maxLengthMm: piece.bar.lengthMm,
          })
        : input.turnedGeometry
          ? latheRequirement({
              maxDiameterMm: input.turnedGeometry.diameterMm,
              maxLengthMm: input.turnedGeometry.lengthMm,
            })
          : latheRequirement({ maxDiameterMm: dims[1]!, maxLengthMm: dims[0]! });
      const turningClasses = await this.machineDiscoveryService.getEligibleClasses(
        'primary_turning',
        input.location,
        input.accessToken,
      );
      for (const cls of turningClasses) requirements[cls] = latheReq;
    }

    if (input.family === 'plastic_molded') {
      const dims = [input.bboxXMm, input.bboxYMm, input.bboxZMm].sort((a, b) => b - a);
      const projectedAreaMm2 = dims[0] * dims[1];
      const ref = await this.plasticReferenceService.getReference();
      const clamp = ref.reference
        ? requiredClampForce({
            model: ref.reference.clampModel,
            material: input.materialClamp,
            materialLabel: input.grade ?? 'this material',
            projectedAreaMm2,
            cavityCount: 1,
            runner: 'cold',
          })
        : {
            derivable: false as const,
            reason: `Clamp force not derivable: Plastic reference data missing (${ref.missing.join('; ')}).`,
          };
      const imRequirement = injectionMoldingRequirement({
        projectedAreaMm2,
        clampTonnageRequired: clamp.derivable ? clamp.requiredTonnes : null,
        clampNotDerivableReason: clamp.derivable ? null : clamp.reason,
        shotGppsG:
          ref.reference && input.weightKg > 0
            ? shotGppsGramsPerCavity({
                shotWeightKg: shotWeightKgPerPart(input.weightKg, 'cold'),
                meltDensityKgM3: input.materialMeltDensityKgM3,
                reference: ref.reference,
              })
            : null,
        partLengthMm: dims[0],
        partWidthMm: dims[1],
        estimatedToolHeightMm: estimatedToolHeightMm(dims[0]),
      });
      requirements.injection_molding = imRequirement;
      requirements.structural_foam_molding = imRequirement;
      requirements.reaction_injection_molding = imRequirement;
      requirements.assembly_molding_insert_injection_molding = imRequirement;
    }

    return requirements;
  }

  private attachMachineSelections(
    lines: ProcessLineCost[],
    mhrRates: Record<string, unknown>,
  ): void {
    const byClass = new Map<string, MachineSelectionResult>();
    for (const rate of Object.values(mhrRates)) {
      const r = rate as MHRRateInput;
      if (r && typeof r.machineClass === 'string' && r.selection) {
        byClass.set(r.machineClass, r.selection);
      }
    }
    for (const line of lines) {
      if (line.hourlyRate <= 0 || line.stockStep) continue;
      const selection = byClass.get(line.machineClass);
      if (selection) {
        line.machineSelection = selection;
        line.capabilityConfidence = this.deriveCapabilityConfidence(
          selection.balanced?.candidate?.capabilitySource,
        );
      }
    }
  }

  private deriveCapabilityConfidence(
    capabilitySource: string | undefined,
  ): ConfidenceLevel {
    if (capabilitySource === 'imported') return 'verified';
    if (capabilitySource === 'seed' || capabilitySource === 'benchmark') return 'derived';
    return 'unsupported';
  }

  private async attachSavedMachineExplanations(
    lines: ProcessLineCost[],
    bomItemId: string,
    accessToken: string,
    location: string,
  ): Promise<void> {
    try {
      const client = this.databaseService.getClient(accessToken);
      const { data: savedRows } = await client
        .from('process_cost_records')
        .select('mhr_id, machine_class')
        .eq('bom_item_id', bomItemId)
        .not('mhr_id', 'is', null);
      if (!savedRows?.length) return;

      const mhrIdsByClass = new Map<string, Set<string>>();
      for (const row of savedRows as Array<{
        mhr_id: string;
        machine_class: string | null;
      }>) {
        if (!row.machine_class) continue;
        const set = mhrIdsByClass.get(row.machine_class) ?? new Set<string>();
        set.add(row.mhr_id);
        mhrIdsByClass.set(row.machine_class, set);
      }
      if (mhrIdsByClass.size === 0) return;

      const pool = await fetchMachinePool(client, location);
      for (const line of lines) {
        const mhrIds = mhrIdsByClass.get(line.machineClass);
        const requirement = line.machineSelection?.requirement;
        if (!mhrIds || !requirement) continue;
        const explanations: Record<
          string,
          { reasons: string[]; capabilityCheck: CapabilityCheck | null }
        > = {};
        for (const mhrId of mhrIds) {
          if (mhrId === line.machineSelection?.balanced.candidate.machineId) continue;
          const explained = explainCandidate(
            pool,
            line.machineClass as MachineClass,
            requirement,
            mhrId,
          );
          if (explained)
            explanations[mhrId] = {
              reasons: explained.reasons,
              capabilityCheck: explained.capabilityCheck,
            };
        }
        if (Object.keys(explanations).length > 0)
          line.savedMachineExplanations = explanations;
      }
    } catch {
      // Non-fatal — missing explanation just means the saved-pick UI shows nothing extra.
    }
  }

  private synthesizeInheritedTappingSelection(
    primary: MachineSelectionResult | undefined,
  ): MachineSelectionResult | undefined {
    if (!primary) return undefined;
    const rec: MachineRecommendation = {
      candidate: primary.balanced.candidate,
      score: primary.balanced.score,
      reasons: [
        'Rigid tapping on the selected machining centre — no dedicated tapping machine on file for this location',
      ],
    };
    return {
      balanced: rec,
      cheapest: rec,
      alternatives: [],
      confidence: primary.confidence,
      requirement: { kind: 'generic' },
      allowOverride: true,
      overridden: false,
    };
  }

  private async writeSelectionSnapshots(
    bomItemId: string,
    accessToken: string,
    mhrRates: Record<string, unknown>,
    location: string,
  ): Promise<void> {
    try {
      const client = this.databaseService.getClient(accessToken);
      const selections = (Object.values(mhrRates) as MHRRateInput[])
        .filter(
          (r) =>
            r &&
            typeof r.machineClass === 'string' &&
            r.selection &&
            r.selection.requirement.kind !== 'generic',
        )
        .map((r) => ({ processKey: r.machineClass, selection: r.selection! }));
      if (selections.length === 0) return;

      const { data: last } = await client
        .from('bom_item_machine_selection_snapshots')
        .select('process_key, selected_machine_id, created_at')
        .eq('bom_item_id', bomItemId)
        .eq('location', location)
        .order('created_at', { ascending: false })
        .limit(50);

      const lastByKey = new Map<string, string | null>();
      for (const row of last ?? []) {
        if (!lastByKey.has(row.process_key))
          lastByKey.set(row.process_key, row.selected_machine_id);
      }

      const inserts = selections
        .filter(({ processKey, selection }) => {
          const prev = lastByKey.get(processKey);
          const current = selection.balanced.candidate.machineId;
          return prev === undefined || prev !== current;
        })
        .map(({ processKey, selection }) => ({
          bom_item_id: bomItemId,
          process_key: processKey,
          location,
          selected_machine_id: selection.balanced.candidate.machineId,
          capability_version: selection.balanced.candidate.capabilityVersion,
          selection_json: selection,
        }));

      if (inserts.length > 0) {
        await client.from('bom_item_machine_selection_snapshots').insert(inserts);
      }
    } catch (e) {
      this.logger.warn(
        `Selection snapshot write failed (non-blocking): ${e instanceof Error ? e.message : e}`,
        'BOMItemsService',
      );
    }
  }

  private loadCalculatorCatalog(accessToken: string) {
    return this.calculatorCatalogService.loadCalculatorCatalog(accessToken);
  }

  private async resolveCutFeatureCoverage(
    accessToken: string,
  ): Promise<ReadonlyMap<string, ReadonlySet<string>> | null> {
    try {
      const catalog = await this.loadCalculatorCatalog(accessToken);
      if (catalog.mappingsError) return null;

      const classByCanonicalId = new Map<string, string[]>();
      for (const row of catalog.mappings as any[]) {
        if (!row.machine_class || !row.canonical_process_id) continue;
        const list = classByCanonicalId.get(row.canonical_process_id) ?? [];
        list.push(row.machine_class);
        classByCanonicalId.set(row.canonical_process_id, list);
      }
      const canonicalIds = [...classByCanonicalId.keys()];
      if (canonicalIds.length === 0) return null;

      const client = this.databaseService.getClient(accessToken);
      const { data, error } = await cachedRead(
        `taxonomy-cut-features:${[...canonicalIds].sort().join(',')}`,
        async () => {
          const res = await client
            .from('process_taxonomy_operations')
            .select('canonical_process_id, feature_type')
            .in('feature_type', ['Blank', ...CUT_FEATURE_TYPES])
            .in('canonical_process_id', canonicalIds);
          return { data: res.data, error: res.error };
        },
      );
      if (error) {
        this.logger.warn(`resolveCutFeatureCoverage: ${error.message}`);
        return null;
      }

      const coverage = new Map<string, Set<string>>();
      for (const row of (data ?? []) as any[]) {
        for (const cls of classByCanonicalId.get(row.canonical_process_id) ?? []) {
          const features = coverage.get(cls) ?? new Set<string>();
          features.add(row.feature_type);
          coverage.set(cls, features);
        }
      }
      return coverage.size > 0 ? coverage : null;
    } catch (err: any) {
      this.logger.warn(`resolveCutFeatureCoverage failed: ${err.message}`);
      return null;
    }
  }

  private async resolveMachiningOperationCategories(
    accessToken: string,
    machineClasses: string[],
  ): Promise<Record<string, string[]>> {
    const classes = [...new Set(machineClasses.filter(Boolean))];
    if (classes.length === 0) return {};
    try {
      const db = this.databaseService.getClient(accessToken);
      const { data, error } = await db
        .from('process_taxonomy')
        .select('machine_class, process_taxonomy_operations(operation_category)')
        .in('machine_class', classes);
      if (error || !data) {
        this.logger.warn(
          `resolveMachiningOperationCategories: ${error?.message ?? 'no data'}`,
        );
        return {};
      }
      const result: Record<string, string[]> = {};
      for (const row of data as any[]) {
        const cls = row.machine_class as string | null;
        if (!cls) continue;
        const ops = Array.isArray(row.process_taxonomy_operations)
          ? row.process_taxonomy_operations
          : [];
        const names = ops
          .map((o: any) => o.operation_category as string | null)
          .filter(
            (n: string | null): n is string => typeof n === 'string' && n.length > 0,
          );
        if (names.length === 0) continue;
        result[cls] = [...new Set([...(result[cls] ?? []), ...names])];
      }
      return result;
    } catch (err: any) {
      this.logger.warn(`resolveMachiningOperationCategories failed: ${err.message}`);
      return {};
    }
  }

  @ReferenceMemo({
    cacheable: (v) => (v as Array<{ sec: number | null }>).every((s) => s.sec != null),
  })
  private async resolveBenchSteps(): Promise<
    Array<{ operation: string; sec: number | null; source: string }>
  > {
    const keys = {
      Identing: 'defaultIdentingTime',
      'Spark Testing': 'defaultSparkTestTime',
    } as const;
    const { data } = await this.databaseService
      .getPrivilegedClient('reference-data: machining variables, public-read')
      .from('machining_reference_data')
      .select('key, value, unit_type')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .in('key', Object.values(keys));
    const byKey = new Map(
      (
        (data ?? []) as Array<{ key: string; value: string; unit_type: string | null }>
      ).map((r) => [r.key, r]),
    );
    const seconds = (r: { value: string; unit_type: string | null } | undefined) => {
      const v = Number(r?.value);
      if (!r || !(v > 0)) return null;
      return r.unit_type === 'min'
        ? v * 60
        : r.unit_type === 'Time' || r.unit_type === 's'
          ? v
          : null;
    };
    const timed = (Object.entries(keys) as Array<[string, string]>).map(
      ([operation, key]) => {
        const r = byKey.get(key);
        const sec = seconds(r);
        return {
          operation,
          sec,
          source:
            sec != null
              ? `variables ${key} = ${r!.value} ${r!.unit_type}`
              : `variables ${key} not staged or not a time`,
        };
      },
    );
    return timed;
  }

  private async derivedTwoModelSummary(
    item: BOMItemResponseDto,
    id: string,
    userId: string,
    accessToken: string,
    batchSize: number | undefined,
    location: string,
    productionLifeYears: number | undefined,
    localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
  ): Promise<{ summary: CostSummaryResponseDto } | { gap: string }> {
    const blankProcess = BLANK_PROCESS;
    const blankFamily = BLANK_FAMILY;
    const out: DerivedBlankOut = {};
    const blankLocal: { lines?: ProcessLineCost[]; localCurrency?: string } = {};
    let blank: CostSummaryResponseDto;
    try {
      blank = await this.computeCostSummary(
        id,
        userId,
        accessToken,
        batchSize,
        location,
        productionLifeYears,
        undefined,
        blankLocal,
        blankFamily,
        out,
      );
    } catch (e: unknown) {
      return {
        gap: `the derived ${blankProcess.toLowerCase()} blank could not be costed: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    const castingGap = blank.processLines.find(
      (l) => l.physicsGap && !isMachiningLine(l),
    );
    if (blank.costStatus === 'incomplete' || castingGap) {
      const reason =
        castingGap?.physicsGap && 'reason' in castingGap.physicsGap
          ? castingGap.physicsGap.reason
          : (blank.warnings[0] ?? 'a step of it has no price');
      return {
        gap: `the derived ${blankProcess.toLowerCase()} blank could not be costed: ${reason}`,
      };
    }
    const { fullyBurdened } = await this.twoModelVariables(accessToken);
    const { source, machiningLines } = deriveBlankSource(blank, {
      partName: item.name,
      blankProcess,
      fullyBurdened,
    });
    const base: CostSummaryResponseDto = fullyBurdened
      ? {
          ...blank,
          dieTooling: undefined,
          coreboxTooling: undefined,
          patternTooling: undefined,
          forgingDies: undefined,
          tooling: undefined,
        }
      : blank;
    if (localLinesOut) {
      localLinesOut.lines = (blankLocal.lines ?? []).filter(isMachiningLine);
      localLinesOut.localCurrency = blankLocal.localCurrency;
    }
    const allowance = out.allowanceVolumeMm3 ?? 0;
    const summary = withSourceComponent(base, source, {
      asSuppliedCount: out.asSuppliedFeatures ?? 0,
      removedVolumeMm3: allowance,
      lines: machiningLines,
      derived: {
        blankProcess,
        allowanceVolumeMm3: allowance,
        asSuppliedFaceIds: out.asSuppliedFaceIds ?? [],
      },
      warnings: [
        `The blank is derived from this part's 3D model, as a ${blankProcess.toLowerCase()} with ${Math.round(allowance).toLocaleString('en-US')} mm³ of machining allowance.`,
        ...(out.allowanceNotes ?? []),
      ],
    });
    return { summary };
  }

  private async twoModelVariables(
    accessToken: string,
  ): Promise<{ fullyBurdened: boolean }> {
    const { data } = await this.databaseService
      .getClient(accessToken)
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', TWO_MODEL_SOURCE_VERSION)
      .eq('key', 'useSourceModelFBCAsMaterialCost');
    const v = (data as Array<{ value: unknown }> | null)?.[0]?.value;
    return { fullyBurdened: String(v ?? 'true').toLowerCase() !== 'false' };
  }

  private resolveEffectiveFamily(input: {
    item: BOMItemResponseDto;
    fg: any;
    grade: string | null;
    sheetThicknessMm: number;
  }) {
    return this.materialResolutionService.resolveEffectiveFamily(input);
  }

  private async resolveMaterialForFamily(input: {
    accessToken: string;
    grade: string | null;
    family: string;
    materialCol: string;
    rates: RateSnapshot;
    locCurrencyCode: string;
    location: string;
    stockForm?: string | null;
    stockPriceForm?: StockPriceForm | null;
    warnings: string[];
  }) {
    const resolved = await this.materialResolutionService.resolveMaterialForFamily(input);
    await this.rememberMachiningClass(
      input.grade,
      resolved,
      isMachiningFamily(input.family) ? input.warnings : null,
    );
    return resolved;
  }

  private async rememberMachiningClass(
    grade: string | null,
    record: {
      materialRecord: unknown;
      materialType: string | null;
      materialClass: string | null;
      cutCode: number | null;
    },
    warnings: string[] | null,
  ): Promise<void> {
    if (!grade || !record.materialRecord) return;
    const said = machiningClassOfRecord(
      await this.machiningLookup.getMaterialClassRules(),
      record,
    );
    if (!said) return;
    if (said.matClass) {
      rememberMaterialClass(grade, said.matClass);
      return;
    }
    const note = standInNote(
      record.materialType,
      materialClassFromName(grade),
      said.basis,
    );
    if (warnings && !warnings.includes(note)) warnings.push(note);
  }

  private resolveSheetGeometryInputs(args: {
    item: BOMItemResponseDto;
    fg: any;
    geoBendCount: number;
    flatPatternAreaMm2: number;
    sheetThicknessMm: number;
  }): {
    bendCount: number;
    bendSource: 'cad' | 'drawing' | 'estimated';
    drawingBendCount: number | null;
    flatPatternAreaMm2: number;
    blankAreaSource: 'cad' | 'reconstructed';
    warnings: string[];
  } {
    const warnings: string[] = [];

    const drawingBendCount = drawingStatedBendCount(
      args.item.drawingIntelligence as Record<string, unknown> | null | undefined,
    );
    let bendCount = args.geoBendCount;
    let bendSource: 'cad' | 'drawing' | 'estimated' = 'cad';
    if (drawingBendCount != null && drawingBendCount > bendCount) {
      bendCount = drawingBendCount;
      bendSource = 'drawing';
    }
    const routeHasBending = (
      (args.fg?.processRecommendations ?? []) as Array<{ process?: string }>
    ).some((r) => /press\s*brake|bend/i.test(String(r?.process ?? '')));
    if (bendCount === 0 && routeHasBending) {
      bendCount = 1;
      bendSource = 'estimated';
      warnings.push(
        'Bend count missing from geometry and drawing — estimated 1 bend from the recommended route; verify before quoting',
      );
    }

    let flatPatternAreaMm2 = args.flatPatternAreaMm2;
    let blankAreaSource: 'cad' | 'reconstructed' = 'cad';
    const volumeMm3 = Number(args.item.volume ?? 0) || 0;
    if (flatPatternAreaMm2 === 0 && volumeMm3 > 0 && args.sheetThicknessMm > 0) {
      flatPatternAreaMm2 = volumeMm3 / args.sheetThicknessMm;
      blankAreaSource = 'reconstructed';
      warnings.push(
        `Flat pattern area estimated from CAD volume ÷ thickness ` +
          `(${Math.round(flatPatternAreaMm2).toLocaleString()} mm²) — ` +
          `re-run geometry analysis for the true unfolded blank area`,
      );
    }

    return {
      bendCount,
      bendSource,
      drawingBendCount,
      flatPatternAreaMm2,
      blankAreaSource,
      warnings,
    };
  }

  private async millClassNeed(
    item: { id: string },
    fg: any,
    accessToken: string,
  ): Promise<{ required: string | null; reason: string }> {
    const rule = (await this.machiningLookup.getSetupAxisRule()).rule;
    const features = (
      fg as { feature_graph_v2?: { features?: Parameters<typeof partSetups>[0] } } | null
    )?.feature_graph_v2?.features;
    const axes = requiredMilledClassFromToolAxes(features, rule);
    const reading = await this.featureToleranceService
      .drawingReadingView(item.id, accessToken)
      .catch(() => null);
    const fromAxes = rule ? partSetups(features, rule).map((s) => s.axis) : [];
    const faces =
      fromAxes.length > 0
        ? fromAxes
        : drawingFaceDirections([
            ...(reading?.holes ?? []).map((h) => h.face),
            ...(reading?.features ?? []).map((f) => f.face),
          ]);
    const fromPmi: PositionTolerance[] = automationReadyRecords(resolvePmiRecords(fg))
      .filter(
        (r) =>
          r.recordType === 'gdt' &&
          r.characteristic === 'position' &&
          (r.zoneMm ?? 0) > 0,
      )
      .map((r) => ({
        zoneMm: r.zoneMm as number,
        datums: r.datumRefs ?? [],
        stated: `position ${r.zoneMm} ${(r.datumRefs ?? []).join(' ')}`.trim(),
      }));
    const oneSetup = oneSetupRequirement(faces, [
      ...positionTolerancesOf(reading?.tolerances ?? []),
      ...fromPmi,
    ]);
    const required = higherMillClass(axes.required, oneSetup.required);
    return {
      required,
      reason:
        oneSetup.required && required === oneSetup.required && required !== axes.required
          ? oneSetup.reason
          : axes.reason,
    };
  }

  private async partSetupSides(
    fg: any,
    item: { id: string },
    accessToken: string,
  ): Promise<{
    setups: number;
    approaches: SetupApproach[];
    angleToleranceDeg: number;
  } | null> {
    const rule = (await this.machiningLookup.getSetupAxisRule()).rule;
    if (!rule) return null;
    const features = (
      fg as { feature_graph_v2?: { features?: Parameters<typeof partSetups>[0] } } | null
    )?.feature_graph_v2?.features;
    const axes = requiredMilledClassFromToolAxes(features, rule);
    const setups = axes.principalSetups + axes.obliqueSetups;
    if (axes.required != null && setups > 0) {
      const approaches = partSetups(features, rule).map(({ axis, principal }) => ({
        axis,
        principal,
      }));
      return { setups, approaches, angleToleranceDeg: setupAngleToleranceDeg(rule) };
    }
    const reading = await this.featureToleranceService
      .drawingReadingView(item.id, accessToken)
      .catch(() => null);
    const approaches = drawingSetupApproaches([
      ...(reading?.holes ?? []).map((h) => h.face),
      ...(reading?.features ?? []).map((f) => f.face),
    ]);
    if (approaches.length === 0) return null;
    return {
      setups: approaches.length,
      approaches,
      angleToleranceDeg: setupAngleToleranceDeg(rule),
    };
  }

  private async deburrInput(): Promise<NonNullable<MachiningCostInput['deburr']>> {
    const [loadTable, variables] = await Promise.all([
      this.machiningLookup.getComponentLoadTime(),
      this.machiningLookup.getVariables([
        'defaultNumDeburrPassesEdge',
        'defaultNumberDeburrSetups',
        'deburrEdgeAngleCutOff',
      ]),
    ]);
    return {
      loadTable,
      passes: variables.defaultNumDeburrPassesEdge ?? null,
      setups: variables.defaultNumberDeburrSetups ?? null,
      angleCutOffDeg: variables.deburrEdgeAngleCutOff ?? null,
    };
  }

  private async partSetupInput(
    sides: Awaited<ReturnType<BomItemCostingService['partSetupSides']>>,
  ): Promise<NonNullable<MachiningCostInput['partSetup']>> {
    const [loadTable, variables, axisRule] = await Promise.all([
      this.machiningLookup.getComponentLoadTime(),
      this.machiningLookup.getVariables([
        'clampingTime',
        'unclampingTime',
        'workHolderBlowDownTime',
      ]),
      this.machiningLookup.getSetupAxisRule(),
    ]);
    return {
      loadTable,
      setups: sides?.setups ?? null,
      ...(sides ? { approaches: sides.approaches } : {}),
      ...(axisRule.rule
        ? { angleToleranceDeg: setupAngleToleranceDeg(axisRule.rule) }
        : {}),
      clampingSec: variables.clampingTime ?? null,
      unclampingSec: variables.unclampingTime ?? null,
      blowDownSec: variables.workHolderBlowDownTime ?? null,
    };
  }

  private async machiningFeaturePlan(
    item: any,
    fg: any,
    grade: string | null,
    accessToken: string,
    asSuppliedFaceIds: readonly number[] = [],
    milledPiece?: Pick<BlankResult, 'billetVolMm3' | 'facing'>,
    stockOps: readonly OperationLine[] = [],
  ) {
    const warnings: string[] = [];
    const matClass = detectMaterialClass(grade);
    const machinabilityRating = (fg?.machining_features?.material_machinability ??
      null) as number | null;
    const machinabilityFactor =
      machinabilityRating != null ? machinabilityRating / 75 : 1.0;
    const allFeatures = withoutAsSuppliedFaces(
      ((fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2 ?? null)
        ?.features ?? null) as unknown[] | null,
      new Set(asSuppliedFaceIds),
    );
    const bulk =
      milledPiece && milledPiece.billetVolMm3 > 0
        ? withoutBulkCavities(allFeatures)
        : null;
    const fgv2Features = bulk ? bulk.kept : allFeatures;
    if (asSuppliedFaceIds.length > 0) {
      warnings.push(
        `${asSuppliedFaceIds.length} face(s) of the part lie on the stock's own surface, where the stock carries no allowance: they are left as supplied, and the mill does not finish them.`,
      );
    }
    const stockAround =
      milledPiece && milledPiece.billetVolMm3 > 0
        ? stockExcess({
            pieceMm3: milledPiece.billetVolMm3,
            partMm3: Number(item.volume) || 0,
            featureRemovedMm3: featureRemovedVolumeMm3(fgv2Features),
            facedMm3: milledPiece.facing?.volumeMm3 ?? 0,
            partAreaMm2: Number(item.surfaceArea) || 0,
          })
        : null;
    if (bulk && bulk.cavities > 0) {
      warnings.push(
        `${bulk.cavities} cavit${bulk.cavities === 1 ? 'y' : 'ies'} wider than ${BULK_CAVITY_MIN_WIDTH_MM} mm (twice the ${LARGEST_ROUGHING_CUTTER_MM} mm roughing cutter) ` +
          `${bulk.cavities === 1 ? 'is' : 'are'} milled away in bulk with the stock around the part (${Math.round(bulk.cavityMm3).toLocaleString('en-US')} mm³), ` +
          `at the roughing cutter's removal rate, not bored or roughed pass by pass (the engine's rule).`,
      );
    }
    if (stockAround?.inconsistent) {
      const mm3 = (v: number) => Math.round(v).toLocaleString('en-US');
      warnings.push(
        `The part (${mm3(stockAround.partMm3)} mm³) and what its features are stated to remove (${mm3(stockAround.featureRemovedMm3)} mm³) come to more than its stock ` +
          `piece holds (${mm3(stockAround.pieceMm3)} mm³): the volumes are inconsistent, and no Bulk Milling of the stock around the part is costed.`,
      );
    }
    const [workbook, keywayBroach, operationSizeRanges, machiningCalculators] =
      await Promise.all([
        this.machiningWorkbookTables(),
        this.machiningLookup.getKeywayBroachReference(),
        this.machiningLookup.getOperationSizeRanges(),
        this.resolveMachiningCalculators(accessToken, item.id),
      ]);
    const deepHoleRules = resolveDeepHoleRules(operationSizeRanges);
    if (deepHoleRules.missing.length > 0) {
      warnings.push(
        `Deep-hole routing (Gun Drilling / Deep Bore) not applied — tblOperationSizeRanges is missing: ` +
          `${deepHoleRules.missing.join(', ')}. Deep holes are costed as ordinary drilling.`,
      );
    }

    const heatTreatment = ((item as any).heatTreatment ?? null) as string | null;

    const deepHoleSplit = splitDeepHoleOccurrences(fgv2Features, deepHoleRules.rules);
    const keywaySplit = splitKeywayOccurrences(
      deepHoleSplit.filteredFeatures,
      broachWidthRangeMm(keywayBroach),
      (width) => broachLengthRangeMm(keywayBroach, width),
    );
    const reachVars = await this.machiningLookup.getVariables([
      'easyL2DRatio',
      'toolHolderClearance',
    ]);
    const reach =
      reachVars.easyL2DRatio != null && reachVars.easyL2DRatio > 0
        ? {
            easyL2DRatio: reachVars.easyL2DRatio,
            toolHolderClearanceMm: reachVars.toolHolderClearance ?? 0,
          }
        : null;
    const wireEdmSplit = splitWireEdmOccurrences(
      keywaySplit.filteredFeatures,
      heatTreatment,
      reach,
    );
    if (wireEdmSplit.tooDeep > 0 && reach) {
      warnings.push(
        `${wireEdmSplit.tooDeep} slot(s) through the wall are cut by wire EDM: each is deeper than its width allows a cutter to reach easily (reach / width over the reference's easyL2DRatio ${reach.easyL2DRatio}, with ${reach.toolHolderClearanceMm} mm holder clearance).`,
      );
    }
    const polygonSplit = splitPolygonPockets(
      wireEdmSplit.filteredFeatures,
      fg?.machining_features?.polygon_candidates,
      polygonCallout((item as any).drawingIntelligence),
    );
    if (polygonSplit.removedPocketOccurrences > 0) {
      warnings.push(
        `Polygon callout: ${polygonSplit.removedPocketOccurrences} pocket(s) are polygon sockets — rotary broached, not milled.`,
      );
    }
    const chemSplit = splitChemicallyMilledPockets(
      polygonSplit.filteredFeatures,
      chemicalMillingCallout((item as any).drawingIntelligence),
    );
    if (chemSplit.etchedPocketGroups > 0) {
      warnings.push(
        `Chemical milling callout: ${chemSplit.etchedPocketGroups} pocket group(s) are etched, not milled — see Mask Cure / Scribe / Etch Cell / DeMask on the Secondary Processes page.`,
      );
    }

    const rawFeatureOps = buildOperationSequence(chemSplit.filteredFeatures, {
      matClass,
      machinabilityFactor,
      materialGrade: grade,
      workbook,
      calculators: machiningCalculators,
      removalRateMm3PerMin: await this.machiningLookup.getMillingRemovalRate(matClass),
      finishing: await this.machiningLookup.getMillingFinishing(matClass),
      stockAround,
      stockOps,
      facing: stockAround ? (milledPiece?.facing ?? null) : null,
    });
    const allFeatureOps = injectDrawingIntelligence(
      rawFeatureOps,
      item.drawingIntelligence as Record<string, any> | null,
      grade,
      workbook,
      machiningCalculators,
    );

    this.logger.debug(
      `[ops] count=${allFeatureOps.length} seq=${
        allFeatureOps.length > 0
          ? allFeatureOps.map((o) => `${o.name}(${o.timeSec.toFixed(0)}s)`).join('→')
          : 'empty'
      }`,
    );

    const featureOps = allFeatureOps.length > 0 ? allFeatureOps : undefined;
    const latheMilling = latheMillingOps(rawFeatureOps);
    const turnedGrooves = turnedGrooveGroups(chemSplit.filteredFeatures);
    const unmeasuredArcs = toroidsWithoutArc(chemSplit.filteredFeatures);
    if (unmeasuredArcs > 0) {
      warnings.push(
        `${unmeasuredArcs} round(s), fillet(s) or groove(s) were analysed before the CAD measured their arcs: each is cut along the whole circle ` +
          "of its major diameter (pi x D), which can be several times the real arc. Re-analyse the part for the real arc (and a groove's depth and width).",
      );
    }
    const liveTool: LiveToolWork = {
      holes: liveToolHoles(fg?.machining_features?.features),
      milled: liveToolMilledFeatures(chemSplit.filteredFeatures),
    };
    return {
      warnings,
      deepHoleSplit,
      keywaySplit,
      wireEdmSplit,
      featureOps,
      latheMilling,
      liveTool,
      turnedGrooves,
      heatTreatment,
      machinabilityRating,
      stockAround,
    };
  }

  private async lineSetupsContext(fg: any): Promise<{
    setups: PartSetup[];
    toleranceDeg: number;
    turningAxis: readonly number[] | null;
    occurrencesOf: (featureId: string) => number;
    deburrSetups: number | null;
  } | null> {
    const rule = (await this.machiningLookup.getSetupAxisRule()).rule;
    if (!rule) return null;
    const deburrSetups =
      (await this.machiningLookup.getVariables(['defaultNumberDeburrSetups']))
        .defaultNumberDeburrSetups ?? null;
    const features =
      (
        fg as {
          feature_graph_v2?: { features?: { id?: string; occurrences?: unknown[] }[] };
        } | null
      )?.feature_graph_v2?.features ?? [];
    const count = new Map(
      features.map((f) => [String(f.id ?? ''), f.occurrences?.length ?? 0]),
    );
    const stock = (fg as { machining_features?: { stock?: { axis?: unknown } } } | null)
      ?.machining_features?.stock;
    const turningAxis =
      Array.isArray(stock?.axis) &&
      stock.axis.length === 3 &&
      stock.axis.every((x) => typeof x === 'number' && Number.isFinite(x))
        ? (stock.axis as number[])
        : null;
    return {
      setups: partSetups(features as Parameters<typeof partSetups>[0], rule),
      toleranceDeg: setupAngleToleranceDeg(rule),
      turningAxis,
      occurrencesOf: (featureId) => count.get(featureId) ?? 0,
      deburrSetups:
        deburrSetups !== null && Number.isInteger(deburrSetups) && deburrSetups > 0
          ? deburrSetups
          : null,
    };
  }

  private attachLineSetups(
    lines: ProcessLineCost[],
    ctx: Awaited<ReturnType<BomItemCostingService['lineSetupsContext']>>,
    machines: readonly RouteMachineSetups[] | undefined,
    approachesOf?: ReadonlyMap<string, readonly SetupApproach[]>,
  ): void {
    if (!ctx || !machines?.length) return;
    for (const line of lines) {
      const machineClass = line.hostMachineClass ?? line.machineClass;
      if (
        ctx.deburrSetups !== null &&
        machineClass &&
        DEBURR_STATION_CLASSES.has(machineClass)
      ) {
        line.setups = { count: ctx.deburrSetups, basis: DEBURR_SETUPS_BASIS };
        continue;
      }
      const machine = machines.find((m) => m.machineClass === machineClass);
      if (!machine || !machineClass) continue;
      const said =
        camLineSetups(
          line.camTime?.operations.map((o) => o.program),
          machine.plan,
        ) ??
        lineSetups({
          members: lineMembers(line.featureBreakdown, ctx.occurrencesOf),
          partSetups: ctx.setups,
          machineClass,
          machineSetups: machine.setups,
          machineApproaches: approachesOf?.get(machineClass) ?? null,
          machineAxes: { maxTiltDeg: machine.plan?.maxTiltDeg ?? null },
          turningAxis: ctx.turningAxis,
          toleranceDeg: ctx.toleranceDeg,
        });
      if (said) line.setups = said;
    }
  }

  private attachCamOperationFeatures(
    lines: ProcessLineCost[],
    cls: MachineClassId,
    features: readonly unknown[] | null | undefined,
    catalog: readonly string[] | null,
  ): void {
    const own = lines.flatMap((line) => {
      const operation =
        (line.hostMachineClass ?? line.machineClass) === cls
          ? line.camTime?.operations.find((o) => o.operation)?.operation
          : undefined;
      return operation === undefined ? [] : [{ line, operation }];
    });
    if (own.length === 0 || !features?.length) return;
    const groups = camOperationFeatures({
      operations: own.map(({ line, operation }) => ({
        operation,
        faceIds: [
          ...new Set((line.camTime?.operations ?? []).flatMap((o) => o.faceIds ?? [])),
        ],
      })),
      features: features as Parameters<typeof camOperationFeatures>[0]['features'],
      catalog,
      process:
        loadMachiningCalculatorSpec().stations[cls] ?? this.humanizeMachineClass(cls),
    });
    for (const { line, operation } of own) {
      if (
        line.featureOperations?.length ||
        (line.featureBreakdown ?? []).some((b) => (b.occurrenceRefs ?? []).length > 0)
      )
        continue;
      const made = groups.get(operation);
      if (made) line.featureOperations = made;
    }
  }

  private attachMilledFeatureBreakdown(
    lines: ProcessLineCost[],
    cls: MachineClassId,
    ops: readonly OperationLine[],
    ctx: {
      rate: MHRRateInput | undefined;
      location: string;
      calculators: MachiningCostInput['machiningCalculators'];
      realOperationCategories: Record<string, string[]> | null | undefined;
      warnings: string[];
    },
  ): void {
    if (ops.length === 0) return;
    const isDrilling = (o: { name: string }) => MILLING_DRILLING_OPERATIONS.has(o.name);
    const timedOps = timeOperations(
      [...ops],
      ctx.calculators,
      ctx.rate ? spindleLimitSeed(ctx.rate, ctx.location) : {},
    );
    const millBreakdown = this.buildMachiningFeatureBreakdown(
      timedOps.filter((o) => !isDrilling(o)),
      cls,
      ctx.realOperationCategories,
      ctx.warnings,
    );
    const drillBreakdown = this.buildMachiningFeatureBreakdown(
      timedOps.filter(isDrilling),
      cls,
      ctx.realOperationCategories,
      ctx.warnings,
    );
    const millLine = lines.find((l) => l.machineClass === cls && !l.hostMachineClass);
    const drillLine = lines.find(
      (l) => l.hostMachineClass === cls && l.process === 'Drilling',
    );
    const camMilled = lines.some(
      (l) => l.hostMachineClass === cls && isCamMillingLine(l),
    );
    if (millLine && !millLine.camTime && !camMilled && millBreakdown.length > 0)
      millLine.featureBreakdown = millBreakdown;
    if (drillLine && !drillLine.camTime && drillBreakdown.length > 0)
      drillLine.featureBreakdown = drillBreakdown;
  }

  private async camTimeFor(
    bomItemId: string,
    accessToken: string,
    rates: readonly MHRRateInput[],
  ): Promise<{ base: CamTime | null; on: (rate: MHRRateInput) => CamTime | null }> {
    const none = { base: null, on: () => null };
    const machineIds = [
      ...new Set(
        rates.map(machineRecordId).filter((m): m is string => m != null && UUID.test(m)),
      ),
    ];
    let rows: StoredNcProgram[];
    try {
      if (this.ncProgramService)
        rows = await this.ncProgramService.timeOn(bomItemId, accessToken, machineIds);
      else {
        const { data, error } = await this.databaseService
          .getUserClient(accessToken)
          .from('bom_item_nc_programs')
          .select('file_name, kind, result, machine, created_at')
          .eq('bom_item_id', bomItemId);
        if (error) throw new Error(error.message);
        rows = data as StoredNcProgram[];
      }
    } catch (err: unknown) {
      this.logger.warn(
        `CAM programs of ${bomItemId} not read (${err instanceof Error ? err.message : String(err)}): the part is timed by its calculators.`,
      );
      return none;
    }
    const base = camTimeOf(rows);
    if (!base) return none;
    return {
      base,
      on: (rate) => {
        const id = machineRecordId(rate);
        const own = id ? camTimeOn(rows, id) : null;
        if (own) return own;
        const name = rate.machineName ?? 'this machine';
        return {
          ...base,
          notes: [
            ...base.notes,
            `the programs are not timed on ${name}: their time on ${base.machineName ?? 'their own machine'} is used`,
          ],
        };
      },
    };
  }

  private async latheCamTimeFor(
    bomItemId: string,
    accessToken: string,
    rates: readonly MHRRateInput[],
  ): Promise<{
    base: LatheCamTime | null;
    on: (rate: MHRRateInput) => LatheCamTime | null;
    onTwo: (
      lathe: MHRRateInput,
      mill: MHRRateInput,
    ) => { lathe: LatheCamTime; mill: CamTime } | null;
  }> {
    const none = { base: null, on: () => null, onTwo: () => null };
    const machineIds = [
      ...new Set(
        rates.map(machineRecordId).filter((m): m is string => m != null && UUID.test(m)),
      ),
    ];
    let rows: StoredNcProgram[];
    try {
      if (this.ncProgramService)
        rows = await this.ncProgramService.timeOn(
          bomItemId,
          accessToken,
          machineIds,
          'lathe',
        );
      else {
        const { data, error } = await this.databaseService
          .getUserClient(accessToken)
          .from('bom_item_nc_programs')
          .select('file_name, kind, result, machine, created_at')
          .eq('bom_item_id', bomItemId);
        if (error) throw new Error(error.message);
        rows = data as StoredNcProgram[];
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Lathe programs of ${bomItemId} not read (${err instanceof Error ? err.message : String(err)}): the part is costed as one with no lathe program.`,
      );
      return none;
    }
    const base = latheCamTimeOf(rows);
    if (!base) return none;
    return {
      base,
      on: (rate) => {
        const id = machineRecordId(rate);
        const own = id ? latheCamTimeOn(rows, id) : null;
        if (own) return own;
        const name = rate.machineName ?? 'this lathe';
        return {
          ...base,
          notes: [
            ...base.notes,
            `the lathe programs are not timed on ${name}: their time on ${base.machineName ?? 'their own lathe'} is used`,
          ],
        };
      },
      onTwo: (lathe, mill) =>
        latheAndMillCam(
          rows,
          machineRecordId(lathe) ?? null,
          machineRecordId(mill) ?? null,
        ),
    };
  }

  private buildMachiningFeatureBreakdown(
    featureOps: OperationLine[],
    machineClass: string,
    realOperationCategories: Record<string, string[]> | null | undefined,
    warnings: string[],
  ): FeatureOp[] {
    type Acc = {
      timeSec: number;
      count: number;
      diameterMm?: number;
      cadFeatureType?: string;
      featureIds: string[];
    };
    const groups = new Map<string, Acc>();

    for (const op of featureOps) {
      if (MILLING_DOUBLE_BILLED_ELSEWHERE.has(op.name)) continue;
      const key = op.name;
      const diaBucket = op.diameterMm ? Math.round(op.diameterMm * 10) / 10 : undefined;
      const featureKey = diaBucket !== undefined ? `${key}@${diaBucket}` : key;
      const groupKey = op.source === 'stock' ? `${featureKey}@stock` : featureKey;
      const g = groups.get(groupKey);
      if (g) {
        g.timeSec += op.timeSec;
        g.count += op.count ?? 1;
        for (const id of op.featureIds ?? [])
          if (!g.featureIds.includes(id)) g.featureIds.push(id);
      } else
        groups.set(groupKey, {
          timeSec: op.timeSec,
          count: op.count ?? 1,
          diameterMm: diaBucket,
          cadFeatureType: op.cadFeatureType,
          featureIds: [...(op.featureIds ?? [])],
        });
    }

    const resolvedNameCache = new Map<string, string>();
    const resolveCached = (candidate: string): string => {
      let resolved = resolvedNameCache.get(candidate);
      if (resolved === undefined) {
        resolved = resolveOperationName(
          machineClass,
          candidate,
          realOperationCategories,
          warnings,
        );
        resolvedNameCache.set(candidate, resolved);
      }
      return resolved;
    };

    const result: FeatureOp[] = [];
    for (const [
      groupKey,
      { timeSec, count, diameterMm, cadFeatureType, featureIds },
    ] of groups) {
      const key = resolveCached(groupKey.split('@')[0]!);
      const diaLabel = diameterMm ? ` Ø${diameterMm.toFixed(1)}mm` : '';
      const label = count > 1 ? `${key}${diaLabel} ×${count}` : `${key}${diaLabel}`;
      result.push({
        name: label,
        timeSec: Math.round(timeSec),
        featureType: cadFeatureType ?? '',
        count,
        ...(featureIds.length ? { featureIds } : {}),
      });
    }
    return result;
  }

  private buildLaserFeatureBreakdown(
    cutLengthMm: number,
    pierceCount: number,
    laserParams?: LaserCutParams | null,
  ): FeatureOp[] {
    const resolved = !!laserParams?.dataFound;
    const result: FeatureOp[] = [];
    if (cutLengthMm > 0) {
      const cuttingTimeSec = resolved
        ? (cutLengthMm / (laserParams!.cuttingSpeedMPerMin * 1000)) * 60
        : 0;
      result.push({
        name: `Cut path ${(cutLengthMm / 1000).toFixed(2)}m`,
        timeSec: Math.round(cuttingTimeSec * 10) / 10,
        featureType: 'laser_cut',
        count: 1,
      });
    }
    if (pierceCount > 0) {
      const pierceSec = resolved ? laserParams!.pierceTimeMin * 60 * pierceCount : 0;
      result.push({
        name: `Pierces ×${pierceCount}`,
        timeSec: Math.round(pierceSec * 10) / 10,
        featureType: 'pierce',
        count: pierceCount,
      });
    }
    return result;
  }

  private buildPressBrakeFeatureBreakdown(
    bendCount: number,
    bendRadii: number[],
    strokePerBendSec?: number | null,
    handlingTimeMin?: number | null,
  ): FeatureOp[] {
    if (bendCount <= 0) return [];
    const secPerBend = strokePerBendSec ?? 0;

    const bendRows: FeatureOp[] =
      bendRadii.length === 0
        ? [
            {
              name: `Bends ×${bendCount}`,
              timeSec: Math.round(bendCount * secPerBend),
              featureType: 'bend',
              count: bendCount,
            },
          ]
        : (() => {
            const groups = new Map<number, number>();
            for (const r of bendRadii) {
              const rBucket = Math.round(r * 2) / 2;
              groups.set(rBucket, (groups.get(rBucket) ?? 0) + 1);
            }
            return [...groups.entries()].map(([radius, count]) => ({
              name: `Bend R${radius}mm ×${count}`,
              timeSec: Math.round(count * secPerBend),
              featureType: 'bend',
              count,
            }));
          })();

    if (handlingTimeMin != null && handlingTimeMin > 0) {
      bendRows.push({
        name: 'Load/Unload',
        timeSec: Math.round(handlingTimeMin * 60),
        featureType: 'handling',
        count: 1,
      });
    }
    return bendRows;
  }

  private buildDeburrFeatureBreakdown(deburr: MHRRateInput): FeatureOp[] {
    const req = deburr.selection?.requirement;
    const cand = deburr.selection?.balanced?.candidate;
    if (req?.kind !== 'deburr' || !cand) return [];
    const rate = deburrSecPerMm(cand, req);
    if (!rate) return [];
    return [
      {
        name: `Burr edge ${(req.burrEdgeLengthMm / 1000).toFixed(2)} m × ${rate.secPerMm.toPrecision(3)} s/mm (${cand.machineName})`,
        timeSec: Math.round(req.burrEdgeLengthMm * rate.secPerMm),
        featureType: 'deburr_edge',
        count: 1,
      },
    ];
  }

  private buildPemFeatureBreakdown(
    throughHoleGroups: Array<{ diameter_mm: number; count: number }>,
    pemResolved: Map<number, { partSpec: string; insertionCycleSec: number } | null>,
  ): FeatureOp[] {
    const result: FeatureOp[] = [];
    for (const g of throughHoleGroups) {
      const match = pemResolved.get(g.diameter_mm);
      if (!match) continue;
      result.push({
        name: `${match.partSpec} ×${g.count} (Ø${g.diameter_mm}mm, ${match.insertionCycleSec}s/insertion)`,
        timeSec: Math.round(g.count * match.insertionCycleSec),
        featureType: 'pem_insertion',
        count: g.count,
      });
    }
    return result;
  }

  private buildTappingFeatureBreakdown(
    threads: Array<{
      size: string;
      count: number;
      pitchMm?: number;
      depthMm?: number;
      isThrough?: boolean;
    }>,
    sheetThicknessMm: number,
    materialGrade: string | null,
  ): FeatureOp[] {
    if (threads.length === 0) return [];
    const fallbackDepthMm = sheetThicknessMm > 0 ? sheetThicknessMm : null;
    const result: FeatureOp[] = [];
    for (const t of threads) {
      const b = computeTapCycleSec(
        t.size,
        t.count,
        t.pitchMm,
        t.depthMm,
        fallbackDepthMm,
        materialGrade,
      );
      const pitchLabel = b.pitchMm ? `×${b.pitchMm}` : '';
      const depthLabel = `${b.depthMm}mm${b.depthIsAssumed ? ' assumed' : ''}`;
      const throughLabel =
        t.isThrough === true ? ', thru' : t.isThrough === false ? ', blind' : '';
      result.push({
        name: `${t.size}${pitchLabel} ×${t.count} (depth ${depthLabel}${throughLabel}, ${b.materialFamily} @ ${b.surfaceSpeedMMin}m/min)`,
        timeSec: Math.round(b.perHoleSec * t.count),
        featureType: 'tap',
        count: t.count,
      });
    }
    for (const t of threads) {
      const b = computeTapCycleSec(
        t.size,
        t.count,
        t.pitchMm,
        t.depthMm,
        fallbackDepthMm,
        materialGrade,
      );
      result.push({
        name: `${t.size} tool change`,
        timeSec: Math.round(b.toolChangeSec),
        featureType: 'tap_tool_change',
        count: 1,
      });
    }
    result.push({
      name: 'Unload',
      timeSec: Math.round(TAP_UNLOAD_SEC),
      featureType: 'tap_unload',
      count: 1,
    });
    return result;
  }

  private async resolveDeburrCalc(
    accessToken: string,
    deburr: MHRRateInput,
  ): Promise<ManufacturingPhysicsResult> {
    const req = deburr.selection?.requirement;
    const cand = deburr.selection?.balanced?.candidate;
    if (req?.kind !== 'deburr' || !cand?.machineId)
      return this.emptyPhysicsResult(['Total Time']);
    const rate = deburrSecPerMm(cand, req);
    return this.resolvePhysicsQuantity(accessToken, {
      machineClass: 'deburring',
      process: 'Deburring',
      targetFieldNames: ['Total Time'],
      seedScope: {
        'Burr Edge Length': req.burrEdgeLengthMm,
        ...(rate ? { 'Deburr Time Per mm': rate.secPerMm } : {}),
      },
      seedProvenance: {
        'Burr Edge Length':
          'CAD feature extraction — cut edge length (the burr sits on the cut edge)',
        'Deburr Time Per mm':
          rate?.source ?? `no deburr time rate on file for "${cand.machineName}"`,
      },
      ...(rate && deburrTimeRef(cand, req.manualDeburr)
        ? { seedRefs: { 'Deburr Time Per mm': deburrTimeRef(cand, req.manualDeburr)! } }
        : {}),
    });
  }

  private async moldOnPresses(a: {
    imInput: InjectionMoldingCostInput;
    selection: MachineSelectionResult | undefined;
    item: BOMItemResponseDto;
    grade: string | null;
    material: Parameters<typeof injectionPressRequirements>[0]['material'];
    reference: PlasticReference | null;
    location: string;
    accessToken: string;
  }): Promise<{
    result: ReturnType<typeof computeInjectionMoldedCostSummary>;
    costedInput: InjectionMoldingCostInput;
    selection: MachineSelectionResult | undefined;
  }> {
    const { imInput, selection } = a;
    const usdToLocal = imInput.usdToLocal ?? 1;
    const asSelected = (): MoldingPress => ({
      mhrRate: imInput.mhrRate,
      machineClampTonnes: imInput.machineClampTonnes ?? null,
      machineShotCapacityG: imInput.machineShotCapacityG ?? null,
      tieBarXMm: selection?.balanced.candidate.capability.tieBarXMm ?? null,
      tieBarYMm: selection?.balanced.candidate.capability.tieBarYMm ?? null,
      pressTiming: imInput.pressTiming ?? null,
      goodPartYield: imInput.goodPartYield ?? null,
    });
    let candidates: MachineCandidate[] = [];
    if (a.reference && !selection?.overridden) {
      const client = this.databaseService.getClient(a.accessToken);
      const req = injectionPressRequirements({
        item: a.item,
        grade: a.grade,
        material: a.material,
        reference: a.reference,
      });
      candidates = (await fetchMachinePool(client, a.location))
        .filter(
          (c) =>
            c.machineClass === 'injection_molding' &&
            c.machineId &&
            c.capability.maxTonnage != null &&
            c.capability.shotCapacityGrams != null,
        )
        .filter((c) => evaluateIMCandidate(c, req).capable);
    }
    if (candidates.length === 0) {
      const press = asSelected();
      const out = costMoldOnPresses(imInput, [press]);
      return {
        result: out.result,
        costedInput: moldingInputOn(
          imInput,
          press,
          out.result.injectionMolding?.cavityCount,
        ),
        selection,
      };
    }
    const records = await this.plasticReferenceService.getPressRecords(
      this.databaseService.getClient(a.accessToken),
      candidates.map((c) => c.machineId!),
    );
    const presses = candidates.map((c) => moldingPressOf(c, records, usdToLocal));
    const out = costMoldOnPresses(imInput, presses);
    const chosen = candidates[out.press]!;
    const im = out.result.injectionMolding;
    const reason =
      im?.cavityConstrainedBy === 'lowest_cost'
        ? `Costed here: ${im.cavityCount} cavit${im.cavityCount === 1 ? 'y' : 'ies'} on this press is the lowest cost per part, mold included`
        : 'Costed here: the lowest cost per part among the presses that hold the mold';
    return {
      result: out.result,
      costedInput: moldingInputOn(
        imInput,
        presses[out.press]!,
        out.result.injectionMolding?.cavityCount,
      ),
      selection: selection
        ? selectionCostedOn(selection, chosen, reason, usdToLocal)
        : selection,
    };
  }

  private async appliedOtherMoldingRouteId(
    id: string,
    accessToken: string,
  ): Promise<OtherMoldingRouteId | null> {
    const { data, error } = await this.databaseService
      .getClient(accessToken)
      .from('process_cost_records')
      .select('notes')
      .eq('bom_item_id', id)
      .eq('is_active', true);
    if (error) return null;
    return appliedOtherMoldingRouteId(
      ((data ?? []) as Array<{ notes: string | null }>).map((r) => r.notes),
    );
  }

  @Traced('cost_summary')
  async getCostSummary(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
  ): Promise<CostSummaryResponseDto> {
    const dto = await this.computeCostSummary(
      id,
      userId,
      accessToken,
      requestedBatchSize,
      requestedLocation,
      requestedProductionLifeYears,
    );
    const item = await this.items.findOne(id, userId, accessToken);
    const location = dto.resolvedInputs.location ?? requestedLocation;
    const sec = await this.resolveSecondaryOperations(
      item,
      location,
      dto.resolvedInputs.batchSize,
      accessToken,
      dto.toUsdRate ?? 1,
    );
    const summary = appendLines(dto, sec.lines);
    const fai =
      dto.family === 'plastic_molded' && sec.firstArticle
        ? {
            firstArticleInspection: firstArticleSummary(
              sec.firstArticle,
              dto.resolvedInputs.annualVolume,
              dto.resolvedInputs.productionLifeYears,
            ),
          }
        : {};
    return {
      ...summary,
      ...fai,
      ...(await this.realSustainability(summary, location, accessToken)),
      secondaryOperations: sec.dto,
      costGaps: [
        ...costGapsOf(summary),
        ...[
          unmeasuredFeaturesGap(
            (
              item.featureGraph as
                { summary?: Record<string, unknown> } | null | undefined
            )?.summary?.['drawingMeasure'],
          ),
        ].filter((gap): gap is string => gap !== null),
      ],
    };
  }

  private async realSustainability(
    summary: {
      sustainability?: SustainabilitySummaryDto;
      processLines: ProcessLineCost[];
      materialGrade: string;
      family: string;
      resolvedInputs: { batchSize: number };
    },
    location: string,
    accessToken: string,
  ) {
    if (!summary.sustainability) return {};
    const pool = await fetchMachinePool(
      this.databaseService.getClient(accessToken),
      location,
    );
    const power = new Map(
      pool.map((c) => [`${c.machineClass}|${c.machineName}`, c.machinePowerKw]),
    );
    return {
      sustainability: applySustainabilityFactors(
        summary.sustainability,
        summary.processLines,
        {
          grid: gridCarbonFactor(location),
          material: materialCarbonFactor(summary.materialGrade),
          machinePowerKw: (l) =>
            power.get(`${l.machineClass}|${l.machineName ?? ''}`) ?? null,
          stock: stockOf(summary.family),
          batchSize: summary.resolvedInputs.batchSize,
        },
      ),
    };
  }

  async getSandDfm(id: string, userId: string, accessToken: string) {
    const item = await this.items.findOne(id, userId, accessToken);
    const grade = ((item as any).materialGrade ?? (item as any).material ?? null) as
      string | null;
    return this.sandCostService.dfm({
      bomItemId: id,
      sourcePath: castingSourcePath({
        file_3d_path: (item as any).file3dPath ?? (item as any).file_3d_path,
        file_step_path: (item as any).fileStepPath ?? (item as any).file_step_path,
      }),
      grade,
      client: this.databaseService.getUserClient(accessToken),
      accessToken,
    });
  }

  private unpricedSummary(input: {
    costingInputs: ReturnType<typeof resolveCostingInputs>;
    batchSize: number;
    family: string;
    missingInputs: string[];
    warnings: string[];
  }): CostSummaryResponseDto {
    const { costingInputs, batchSize, family, missingInputs, warnings } = input;
    return {
      scenarioReady: false,
      resolvedInputs: costingInputs,
      missingInputs,
      materialCost: 0,
      materialGrade: '',
      grossWeightKg: 0,
      materialCostPerKg: 0,
      materialSource: 'default' as const,
      processLines: [],
      totalProcessCost: 0,
      totalCost: 0,
      cycleTimes: {
        laserMin: 0,
        pressBrakeMin: 0,
        tappingMin: 0,
        deburrMin: 0,
        totalMin: 0,
      },
      batchSize,
      family,
      warnings,
      ratesSource: 'none',
      currency: 'USD',
      currencySymbol: '$',
      toUsdRate: 1,
      sustainability: {
        netWeightKg: 0,
        scrapKg: 0,
        wasteCostInr: 0,
        materialUtilizationPct: 0,
        materialCo2Kg: 0,
        materialCo2PerKg: 0,
        materialCo2Source: 'default' as const,
        processCo2Breakdown: [],
        totalProcessEnergyKwh: 0,
        totalProcessCo2Kg: 0,
        totalCo2Kg: 0,
        co2PerKgPart: 0,
        co2Contributors: [],
        recyclabilityPct: 0,
        sustainabilityScore: 0,
        scoreBreakdown: {
          materialEfficiency: 0,
          carbonIntensity: 0,
          recyclability: 0,
          processEnergy: 0,
        },
        opportunities: [],
        factorsSource: 'default',
      },
    } as unknown as CostSummaryResponseDto;
  }

  private async inCostRegion<T>(
    id: string,
    accessToken: string,
    requestedLocation: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const client = this.databaseService.getClient(accessToken);
    const { data } = await client
      .from('bom_items')
      .select('scenario_overrides')
      .eq('id', id)
      .maybeSingle();
    const scenario =
      (data as { scenario_overrides?: Record<string, unknown> | null } | null)
        ?.scenario_overrides ?? null;
    const whatIf = askedCostRegion();
    const named = whatIf ? whatIf.region : namedCostRegion(scenario);
    if (!named) return fn();
    const savedLocation =
      typeof scenario?.['location'] === 'string' ? scenario['location'] : null;
    const location = requestedLocation || savedLocation;
    if (!location) return fn();
    return runWithCostRegion(
      regionToCostIn(location, named, await loadCostRegions(client, location)),
      fn,
    );
  }

  private computeCostSummary(
    ...args: Parameters<BomItemCostingService['computeCostSummaryInScope']>
  ): Promise<CostSummaryResponseDto> {
    return runWithRequestCache(() =>
      this.inCostRegion(args[0], args[2], args[4], () =>
        this.computeCostSummaryInScope(...args),
      ),
    );
  }

  private async inspectionWork(id: string, accessToken: string): Promise<InspectionWork> {
    const reference = await this.machiningLookup.getInspectionReference();
    const general = generalInstrument(reference.instruments)?.name ?? null;
    if (!accessToken)
      return { drawingDimensions: null, checks: [], times: reference.times, general };
    try {
      const [resolved, drawing] = await Promise.all([
        this.featureToleranceService.get(id, accessToken),
        this.featureToleranceService.drawingInspection(id, accessToken),
      ]);
      const checks = reference.rule
        ? [
            ...characteristicChecks(
              resolved.instances,
              reference.instruments,
              reference.rule,
            ),
            ...drawingOnlyChecks(
              drawing?.tolerances ?? [],
              resolved.instances,
              reference.instruments,
              reference.rule,
            ),
          ]
        : [];
      return {
        drawingDimensions: drawing?.dimensionCount ?? null,
        checks,
        times: reference.times,
        general,
      };
    } catch (error) {
      this.logger.warn(
        `The tolerances of part ${id} could not be read for its inspection: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { drawingDimensions: null, checks: [], times: reference.times, general };
    }
  }

  private async computeCostSummaryInScope(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    forceDieCastingProcess?: string,
    localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
    forceFamily?: string,
    derivedBlank?: DerivedBlankOut,
  ): Promise<CostSummaryResponseDto> {
    const item = await this.items.findOne(id, userId, accessToken);
    // Where the deployment does not cost Casting, the part falls through to the family resolution below, which says so.
    if (
      !forceFamily &&
      isCastingChoice(item) &&
      this.materialResolutionService.costsProcessGroup(CASTING_PROCESS_GROUP)
    ) {
      const { chosen, note, local } = await this.priceCastingFamilies(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        forceDieCastingProcess,
      );
      if (localLinesOut) Object.assign(localLinesOut, local);
      return { ...chosen, warnings: [note, ...chosen.warnings] };
    }

    const costingInputs = resolveCostingInputs({
      requested: {
        batchSize: requestedBatchSize,
        location: requestedLocation,
        productionLifeYears: requestedProductionLifeYears,
      },
      scenarioOverrides: item.scenarioOverrides,
      item,
    });
    const { batchSize, annualVolume, productionLifeYears } = costingInputs;
    const location = costingInputs.location ?? requestedLocation;

    let fg = item.featureGraph as any;
    const summary = fg?.summary ?? {};

    const sheetThicknessMm = resolveEffectiveSheetThicknessMm(
      item.scenarioOverrides,
      summary.sheetThicknessMm,
      item.sheetThicknessMm ?? 0,
    );

    const itemGrade = item.materialGrade ?? (item as any).material ?? null;

    const ownWorkFamily = this.materialResolutionService.familyToPrice(
      forceFamily,
      this.resolveEffectiveFamily({ item, fg, grade: itemGrade, sheetThicknessMm }),
    ).family;
    if (ownWorkFamily === ASSEMBLY_FAMILY) {
      return this.assemblyCostSummary(
        item,
        costingInputs,
        location,
        accessToken,
        forceDieCastingProcess,
        localLinesOut,
      );
    }
    if (ownWorkFamily === PART_ASSEMBLY_FAMILY) {
      return this.partAssemblyCostSummary(
        item,
        costingInputs,
        location,
        accessToken,
        forceDieCastingProcess,
        localLinesOut,
      );
    }
    if (ownWorkFamily === PCB_FAMILY) {
      return this.pcbCostSummary(
        item,
        costingInputs,
        location,
        accessToken,
        forceDieCastingProcess,
        localLinesOut,
      );
    }

    if (!itemGrade) {
      return this.unpricedSummary({
        costingInputs,
        batchSize,
        family: 'unknown',
        missingInputs: ['materialGrade'],
        warnings: [],
      });
    }

    const { data: committedMaterialRows, error: committedMaterialError } =
      await this.databaseService
        .getClient(accessToken)
        .from('raw_material_cost_records')
        .select('id')
        .eq('bom_item_id', id)
        .eq('is_active', true)
        .limit(1);
    if (committedMaterialError) {
      this.logger.warn(
        `raw_material_cost_records lookup failed for bom_item ${id} - costs withheld: ${committedMaterialError.message}`,
        'BOMItemsService',
      );
    }
    const scenarioApplied = (committedMaterialRows?.length ?? 0) > 0;

    const familyResolution = this.materialResolutionService.familyToPrice(
      forceFamily,
      this.resolveEffectiveFamily({ item, fg, grade: itemGrade, sheetThicknessMm }),
    );
    let family = familyResolution.family;
    let twoModelGap: string | null = null;
    if (family === TWO_MODEL_FAMILY) {
      const derived = await this.derivedTwoModelSummary(
        item,
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localLinesOut,
      );
      if ('summary' in derived) return derived.summary;
      twoModelGap = derived.gap;
      family = isMachiningFamily(item.familyClassification)
        ? item.familyClassification!
        : 'milled';
    }
    if (!hasCostModel(family)) {
      return this.unpricedSummary({
        costingInputs,
        batchSize,
        family,
        missingInputs: ['partFamily'],
        warnings: [
          familyResolution.familySource === 'process' && familyResolution.warning
            ? familyResolution.warning
            : `No cost model for part family "${family}": press Apply Scenario (it extracts the CAD features first).`,
        ],
      });
    }

    if (item.file3dPath && family !== 'sheet_metal' && !hasMeasuredGeometry(item)) {
      return this.unpricedSummary({
        costingInputs,
        batchSize,
        family,
        missingInputs: ['geometry'],
        warnings: [
          'The part has no measured volume or bounding box: press Apply Scenario (it extracts the CAD features first).',
        ],
      });
    }

    const cutLengthMm = (summary.cutLengthMm ?? item.cutLengthMm ?? 0) as number;
    const pierceCount = (summary.pierceCount ?? item.pierceCount ?? 0) as number;
    const geoBendCount = (summary.bendCount ?? item.bendCount ?? 0) as number;
    const measuredFlatAreaMm2 = (summary.flatPatternAreaMm2 ??
      item.flatPatternAreaMm2 ??
      0) as number;
    const cncFeatureSummary = machiningFeatureCounts(fg?.machining_features);
    const holeCount = (
      cncFeatureSummary !== null && isMachiningFamily(family)
        ? cncFeatureSummary.drilledHoles
        : (summary.holeCount ?? item.holeCount ?? 0)
    ) as number;
    const drawingThreads = drawingThreadsOf(item.drawingIntelligence);
    const threads = isMachiningFamily(family)
      ? drawingThreads
      : this.resolveThreads(drawingThreads, fg);

    const geo =
      family === 'sheet_metal'
        ? this.resolveSheetGeometryInputs({
            item,
            fg,
            geoBendCount,
            flatPatternAreaMm2: measuredFlatAreaMm2,
            sheetThicknessMm,
          })
        : null;
    const bendCount = geo?.bendCount ?? geoBendCount;
    const flatPatternAreaMm2 = geo?.flatPatternAreaMm2 ?? measuredFlatAreaMm2;

    const drawingCadConsistency = this.buildDrawingCadConsistency({
      item,
      fg,
      family,
      geoBendCount,
      drawingBendCount: geo?.drawingBendCount ?? null,
    });

    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];
    const rates = await this.exchangeRateService.getSnapshot(
      accessToken,
      await this.items.organizationOfItem(id, accessToken),
    );
    const currencyMeta = {
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
      toUsdRate: 1,
    };

    const materialWarnings: string[] = [];
    if (familyResolution.warning) materialWarnings.push(familyResolution.warning);
    materialWarnings.push(
      ...drawingCadConsistency
        .filter((m) => m.status === 'mismatch')
        .map((m) => m.message),
    );
    if (family === 'sheet_metal' && !isHydroforming(item) && !isRollForming(item))
      materialWarnings.push(...reconcileSheetGeometry(fg).map((f) => f.message));
    const pricedGrade = await this.materialResolutionService.gradeForProcess(
      accessToken,
      itemGrade,
      family,
      scenarioProcessGroup(item),
    );
    if (pricedGrade.note) materialWarnings.push(pricedGrade.note);
    const grade = pricedGrade.grade;
    const resolvedMaterial = await this.resolveMaterialForFamily({
      accessToken,
      grade,
      family,
      materialCol: locInfo.materialCol,
      rates,
      locCurrencyCode: locInfo.code,
      location,
      stockForm: resolveScenarioStockForm(item.scenarioOverrides),
      ...(await this.stockMachiningPriceForm(item, fg, family, location)),
      warnings: materialWarnings,
    });
    const {
      materialCostPerKg,
      materialDensityKgM3,
      materialSource,
      utsMpa,
      shearStrengthMpa,
      utsSource,
      materialRecord,
      densityOfMeltKgM3,
      materialType,
      clampProperties,
    } = resolvedMaterial;
    const costOverrides = await this.overrides.fetchCostOverrides(
      id,
      accessToken,
      location,
    );

    const physics = {
      requirements: await this.buildPartRequirements({
        family,
        grade,
        sheetThicknessMm,
        bendCount,
        flatPatternAreaMm2,
        flatLenMm: ((item as any).maxLength ?? (item as any).max_length ?? null) as
          number | null,
        flatWidMm: ((item as any).maxWidth ?? (item as any).max_width ?? null) as
          number | null,
        bboxXMm: ((item as any).maxLength ?? 0) as number,
        bboxYMm: ((item as any).maxWidth ?? 0) as number,
        bboxZMm: ((item as any).maxHeight ?? 0) as number,
        turnedGeometry: this.resolveTurnedGeometry(fg, {
          length: ((item as any).maxLength ?? 0) as number,
          width: ((item as any).maxWidth ?? 0) as number,
          height: ((item as any).maxHeight ?? 0) as number,
        }),
        weightKg: ((item as any).weight ?? 0) as number,
        machinedPiece: await this.machinedPieceOf(
          item,
          fg,
          family,
          location,
          materialDensityKgM3,
        ),
        bendLengthsMm: realBendLengthsMm(fg),
        utsMpa,
        materialClamp: clampProperties,
        materialMeltDensityKgM3: densityOfMeltKgM3,
        extrudedFlangeCount: fg?.summary?.extrudedFlangeCount ?? 0,
        burlDiameterMm: estimateBurlDiameterMm(
          threads,
          (fg?.summary?.holeDiameters ?? []) as number[],
        ),
        cutLengthMm,
        punchHitPerimeterMm: largestPunchHitPerimeterMm(
          fg?.summary?.holeDiameters as number[] | undefined,
        ),
        materialShearStrengthMpa: shearStrengthMpa,
        location,
        accessToken,
      }),
      overrides: await this.overrides.fetchMachineOverrides(id, accessToken, location),
    };

    if (twoModelGap) {
      const gapSummary = {
        ...twoModelGapSummary(twoModelGap, {
          materialGrade: grade,
          batchSize,
          ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
      };
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(gapSummary.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          gapSummary,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    const mhrRates = await this.rates.resolveMHRRates(
      accessToken,
      location,
      physics,
      rates,
    );

    if (!this.quotedFromStock.getStore())
      void this.writeSelectionSnapshots(id, accessToken, mhrRates, location);

    if (isMachiningFamily(family)) {
      const bbox = {
        length: ((item as any).maxLength ?? 0) as number,
        width: ((item as any).maxWidth ?? 0) as number,
        height: ((item as any).maxHeight ?? 0) as number,
      };
      const stock = usesStockModel(item, family)
        ? await this.stockMachiningRoutes(item, fg, family as MachiningFamily, {
            location,
            accessToken,
            batchSize,
            usdToLocal:
              locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code),
            fx: rates,
            material: {
              name: materialRecord?.name ?? null,
              grade,
              densityKgM3: materialDensityKgM3,
              pricesPerKg: resolvedMaterial.stockFormPricesPerKg,
              priceBorrowedFrom: resolvedMaterial.stockFormPriceBorrowedFrom,
              record: materialRecord
                ? {
                    id: materialRecord.id,
                    name: materialRecord.name,
                    densityColumn: materialRecord.columns.densityKgM3,
                  }
                : null,
            },
          })
        : null;
      const stockCutOffFor = (cls: string): StockCutOff =>
        family === 'milled' ? 'saw' : stockCutOffOf(cls);

      const matClass = detectMaterialClass(grade);
      const machinabilityRating = (fg?.machining_features?.material_machinability ??
        null) as number | null;

      const normalizedFGV2 =
        fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2 ?? null;
      const fgv2Features = (normalizedFGV2?.features ?? null) as unknown[] | null;

      this.logger.debug(
        `[fgv2] root=${fg?.feature_graph_v2 ? 'present' : 'null'} ` +
          `nested=${fg?.machining_features?.feature_graph_v2 ? 'present' : 'null'} ` +
          `features=${fgv2Features?.length ?? 'null'} ` +
          `cncKeys=${Object.keys(fg?.machining_features ?? {}).join(',')}`,
      );

      const [
        deburrParams,
        gunDrillTable,
        deepBoreMaterials,
        cylindricalGrindingParams,
        internalGrindingParams,
        jigBoreTable,
        keywayBroach,
        wireEdmParams,
        workbook,
        surfaceGrindingParams,
        capabilityRuleSet,
      ] = await Promise.all([
        this.machiningLookup.getDeburrParams(matClass),
        this.machiningLookup.getGunDrillingTable(),
        this.machiningLookup.getDeepBoreMaterials(),
        this.machiningLookup.getCylindricalGrindingParams(matClass),
        this.machiningLookup.getInternalGrindingParams(matClass),
        this.machiningLookup.getFinishBoringTable(),
        this.machiningLookup.getKeywayBroachReference(),
        this.machiningLookup.getWireEdmParams(matClass),
        this.machiningWorkbookInput(rates, locInfo.code),
        this.machiningLookup.getSurfaceGrindingParams(matClass),
        this.machiningLookup.getCapabilityRules(),
      ]);
      const machiningCalculators = await this.resolveMachiningCalculators(
        accessToken,
        id,
      );
      const featurePlan = await this.machiningFeaturePlan(
        item,
        fg,
        grade,
        accessToken,
        stock?.asSuppliedFaceIds,
        family === 'milled' ? stock?.input('saw').blankResult : undefined,
        family === 'milled' ? stock?.millOps : undefined,
      );
      materialWarnings.push(...featurePlan.warnings);
      const {
        deepHoleSplit,
        keywaySplit,
        wireEdmSplit,
        featureOps,
        latheMilling,
        liveTool,
        turnedGrooves,
        heatTreatment,
      } = featurePlan;

      this.logger.debug(
        `[CNC cost] grade=${grade ?? 'null'} family=${family} stock=${stock?.input('saw').blankResult?.sizeLabel ?? 'none'} ` +
          `featureOps=${featureOps?.length ?? 'bbox-fallback'} threads=${JSON.stringify(threads)} ` +
          `surface=${surfaceCalloutOf(item) ?? 'none'}`,
      );

      const surfaceTreatmentDbRate = null;

      const primaryRateByClass = this.primaryMachiningRates(mhrRates);
      const cncMachineClassesForIdentity = [
        ...[...primaryRateByClass.values()].map((r) => r.machineClass),
        mhrRates.deburring.machineClass,
        mhrRates.inspection.machineClass,
        mhrRates.tapping.machineClass,
      ];
      const cncProcessIdentities = await this.rates.resolveProcessIdentities(
        accessToken,
        cncMachineClassesForIdentity,
        family,
      );
      const realOperationCategories = await this.resolveMachiningOperationCategories(
        accessToken,
        cncMachineClassesForIdentity,
      );

      const toleranceNeed = await this.featureToleranceService.getMachiningNeed(
        id,
        accessToken,
        undefined,
        family,
      );
      const baseCncInput: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'> = {
        cam: null,
        camOnly: millingTimedByCam(item),
        fromDrawing: costedFromDrawing(item),
        volume: (item.volume ?? 0) as number,
        surfaceArea: (item.surfaceArea ?? 0) as number,
        maxLength: bbox.length,
        maxWidth: bbox.width,
        maxHeight: bbox.height,
        holeCount,
        holeGroups: this.resolveMachiningHoleGroups(fg, summary),
        sharpEdgeLengthMm: (fg?.machining_features?.edges?.sharp_edge_length_mm ??
          null) as number | null,
        sharpEdgeFaceIds: (fg?.machining_features?.edges?.sharp_edge_face_ids ?? null) as
          number[] | null,
        burrEdges: burrEdgesOfGraph(fg),
        deburr: await this.deburrInput(),
        pocketCount: machiningFeatureCounts(fg?.machining_features)?.pockets ?? 0,
        materialGrade: grade,
        materialCostPerKg,
        materialDensityKgM3,
        materialSource,
        ...(isTurnedFamily(family)
          ? this.resolveTurnedThreading(item, fg)
          : { threads: this.resolveThreads(threads, fg) }),
        tightestToleranceMm: ((item as any).tightestToleranceMm ?? null) as number | null,
        gdtFeatureCount: resolveGdtCallouts(fg, item.drawingIntelligence).length,
        batchSize,
        family,
        finishedWeightKg: ((item as any).weight ?? 0) as number,
        deburrRate: preferRealRate(mhrRates.manualDeburr, mhrRates.deburring),
        inspectionRate: preferRealRate(mhrRates.machiningInspection, mhrRates.inspection),
        surfaceTreatment: null,
        surfaceTreatmentDbRate,
        inspectedFeatures: inspectedOccurrences(fg?.feature_graph_v2?.features as any),
        inspection: await this.inspectionWork(id, accessToken),
        location,
        machinabilityRating: machinabilityRating ?? undefined,
        millingRemovalRateMm3PerMin: await this.machiningLookup.getMillingRemovalRate(
          detectMaterialClass(grade),
        ),
        millingFinishing: await this.machiningLookup.getMillingFinishing(
          detectMaterialClass(grade),
        ),
        rapidTransferDistanceFactor: await this.machiningRapidTransferFactor(),
        partSetup: await this.partSetupInput(
          await this.partSetupSides(fg, item, accessToken),
        ),
        featureOps: featureOps,
        latheMilling,
        processIdentityByMachineClass: cncProcessIdentities,
        deburrLinearSpeedMmPerSec: deburrParams.dataFound
          ? deburrParams.linearSpeedMmPerSec
          : null,
        deburrMatch: deburrParams.dataFound ? (deburrParams.match ?? null) : null,
        machiningCalculators,
        workholderTable: await this.machiningLookup.getWorkholderTable(),
        workholding: await this.machiningWorkholdingInput(grade, fgv2Features, {
          item,
          fg,
          family,
          location,
          accessToken,
          rates,
          localCode: locInfo.code,
          mill: mhrRates.mill3ax,
          annualVolume,
          productionLifeYears,
        }),
        toothForms: this.resolveToothForms(fg),
        hobRate: mhrRates.hobMachine,
        hobbing: await this.machiningLookup.getHobbingReference(),
        ...(await this.gearInputs(item, mhrRates)),
        partoffTable: await this.machiningLookup.getPartoffTable(),
        turnedGrooves,
        groovingTable: await this.machiningLookup.getGroovingTable(),
        turnedGeometry: this.resolveTurnedGeometry(fg, bbox),
        gunDrillCandidates: deepHoleSplit.gunDrillCandidates,
        deepBoreCandidates: deepHoleSplit.deepBoreCandidates,
        gunDrillTable,
        deepBoreMaterials,
        gunDrillRate: mhrRates.gunDrill,
        deepBoreRate: mhrRates.deepBoreMachine,
        tightestRaMicron: this.engineFinishTrigger(item, toleranceNeed),
        cylindricalGrindingParams,
        cylindricalGrindingRate: mhrRates.cylindricalGrinder,
        jigBoreTable,
        jigBoreRate: mhrRates.jigBore,
        capabilityRules: capabilityRuleSet.rules,
        capabilityRulesMissing: capabilityRuleSet.missing,
        heatTreatment,
        jigGrindRate: mhrRates.jigGrind,
        internalGrindingParams,
        internalGrindingRate: mhrRates.internalGrinder,
        planarFaces: this.resolvePlanarFaces(fg),
        surfaceGrindingParams,
        surfaceGrindingRate: mhrRates.surfaceGrinder,
        ...(await this.polygonInputs(item, fg)),
        keywayCandidates: keywaySplit.keywayCandidates,
        keywayBroach,
        broachRate: mhrRates.broach,
        wireEdmCandidates: wireEdmSplit.wireEdmCandidates,
        wireEdmParams,
        wireEdmRate: mhrRates.wireEdm,
        wireRecorded: await this.wireRecordedFor(id, accessToken),
        workbook,
        realOperationCategories,
      };

      if (family === 'turned' && isMultiSpindle(item)) {
        const usdToLocal =
          locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
        const scenarioForm = resolveScenarioStockForm(item.scenarioOverrides);
        const barForm = BAR_FORM_OF_STOCK[scenarioForm ?? 'round_bar'];
        const barMaterial = barForm
          ? resolvedMaterial
          : await this.resolveMaterialForFamily({
              accessToken,
              grade,
              family,
              materialCol: locInfo.materialCol,
              rates,
              locCurrencyCode: locInfo.code,
              location,
              stockForm: 'round_bar',
              warnings: [],
            });
        const formNote = barForm
          ? null
          : `A multi-spindle is fed round, hex or square bar: the ${String(scenarioForm).replace(/_/g, ' ')} stock form is priced as round bar.`;
        const zeroCtx = {
          qairPerHr: 0,
          inspTimeMin: 0,
          samplingRate: 0,
          yieldPct: 1,
          netMatCost: 0,
          netWeightKg: 0,
          scrapPricePerKg: 0,
        };
        const multiSpindle: MultiSpindleCostResult = this.multiSpindleCostService
          ? await this.multiSpindleCostService.price({
              client: this.databaseService.getClient(accessToken),
              accessToken,
              location,
              turning: baseCncInput,
              turningRate: mhrRates.simultaneousTurning,
              tappingRate: this.rates.inheritCncTappingRate(
                mhrRates.tapping,
                mhrRates.simultaneousTurning,
              ),
              liveHoles: liveTool.holes,
              form: barForm ?? 'round',
              material: {
                id: barMaterial.materialRecord?.id ?? null,
                name: barMaterial.materialRecord?.name ?? grade ?? 'the material',
                densityKgM3:
                  barMaterial.materialDensityKgM3 > 0
                    ? barMaterial.materialDensityKgM3
                    : null,
                pricePerKgUsd:
                  barMaterial.materialCostPerKg > 0
                    ? barMaterial.materialCostPerKg / usdToLocal
                    : null,
                priceSource: `${barMaterial.materialRecord?.name ?? grade ?? 'the material'}: its ${barForm ?? 'round'} bar price at ${location} (Raw Materials)`,
              },
              ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
              overrides: item.scenarioOverrides,
              batchSize,
              usdToLocal,
              costContext: zeroCtx,
            })
          : {
              quote: null,
              bar: null,
              part: null,
              missing: ['the multi-spindle cost service is not available'],
              warnings: [],
            };
        const msResult = {
          ...buildMultiSpindleCostSummary({
            multiSpindle,
            materialGrade: grade,
            materialCostPerKg: barMaterial.materialCostPerKg,
            materialSource: barMaterial.materialSource,
            batchSize,
            warnings: [...materialWarnings, ...(formNote ? [formNote] : [])],
            ratesSource: RATES_SOURCE_LABEL,
          }),
          ...currencyMeta,
          drawingCadConsistency,
        };
        this.overrides.applyCostOverrides(msResult, costOverrides);
        if (costOverrides.size > 0)
          msResult.costOverrides = Object.fromEntries(costOverrides);
        if (localLinesOut) {
          localLinesOut.lines = JSON.parse(
            JSON.stringify(msResult.processLines),
          ) as ProcessLineCost[];
          localLinesOut.localCurrency = locInfo.code;
        }
        return {
          ...this.normalizeCostSummaryToCurrency(
            msResult,
            rates,
            locInfo.code,
            item.scenarioOverrides,
          ),
          resolvedInputs: costingInputs,
        };
      }

      const axisRequirement = await this.millClassNeed(item, fg, accessToken);
      const requiredClass = axisRequirement.required as MachineClassId | null;

      const milledMachines =
        family === 'milled'
          ? await this.milledRouteMachines(fg, location, accessToken, primaryRateByClass)
          : null;
      const discoveredPrimaryClasses = milledMachines
        ? milledMachines.discoveredMills
        : await this.machineDiscoveryService.getEligibleClasses(
            'primary_turning',
            location,
            accessToken,
          );
      if (discoveredPrimaryClasses.length === 0) {
        throw new Error(
          `No primary ${family === 'milled' ? 'milling' : 'turning'} machine classes discovered for ` +
            `location "${location}" — process_taxonomy.machining_route_role (migration 780) and ` +
            'mhr_records.canonical_process_id (migration 781) must be run against the live database ' +
            'before Machining parts can be costed.',
        );
      }
      const candidateClasses: Array<{
        cls: MachineClassId;
        rate: MHRRateInput;
        compatibility?: RouteCompatibility | null;
      }> = milledMachines
        ? milledMachines.priced.map((m) => ({
            cls: m.cls,
            rate: primaryRateByClass.get(m.cls)!,
            compatibility: m.compatibility,
          }))
        : discoveredPrimaryClasses
            .filter((cls) => primaryRateByClass.has(cls))
            .map((cls) => ({
              cls: cls as MachineClassId,
              rate: primaryRateByClass.get(cls)!,
            }));

      const finer = await this.finerOperations({
        id,
        accessToken,
        family,
        grade,
        mhrRates,
        batchSize,
        routeClasses: candidateClasses.map((c) => c.cls),
        need: toleranceNeed,
      });
      const holdsThePart = (cls: MachineClassId, rate: MHRRateInput) => {
        const candidate = rate.selection?.balanced?.candidate;
        return (
          checkMachiningCapability(
            cls,
            baseCncInput.maxLength,
            baseCncInput.maxWidth,
            baseCncInput.maxHeight,
            baseCncInput.finishedWeightKg,
            candidate?.capability,
            candidate?.capabilitySource,
          ).overallCapable && hasMachineRate(rate)
        );
      };
      const transferClasses =
        family === 'milled'
          ? candidateClasses
              .filter(
                ({ cls, rate }) =>
                  holdsThePart(cls, rate) && meetsRequiredMilledClass(cls, requiredClass),
              )
              .map((c) => c.cls)
          : [];
      const { splits: setupSplits, unreachedFaces } =
        family === 'milled'
          ? await this.milledSetupSplits({
              item,
              fg,
              grade,
              accessToken,
              asSuppliedFaceIds: stock?.asSuppliedFaceIds,
              featureOps,
              classes: candidateClasses.map((c) => c.cls),
              canTransfer: transferClasses.length > 0,
            })
          : { splits: new Map<MachineClassId, MilledSetupSplit>(), unreachedFaces: 0 };
      const rateOfClass = (cls: MachineClassId) =>
        candidateClasses.find((c) => c.cls === cls)!.rate;
      const cams =
        family === 'milled' && millingTimedByCam(item)
          ? await this.camTimeFor(
              id,
              accessToken,
              candidateClasses.map((c) => c.rate),
            )
          : null;
      const millsAfter =
        family !== 'milled' && (liveTool.holes.length > 0 || liveTool.milled.length > 0)
          ? await this.millsAfterALathe(
              location,
              accessToken,
              primaryRateByClass,
              baseCncInput,
            )
          : [];
      const latheCams =
        family !== 'milled'
          ? await this.latheCamTimeFor(id, accessToken, [
              ...candidateClasses.map((c) => c.rate),
              ...millsAfter.map((m) => m.rate),
            ])
          : null;
      const costedRoutes = candidateClasses.map(({ cls, rate, compatibility }) => {
        const tappingRate = this.rates.inheritCncTappingRate(mhrRates.tapping, rate);
        const input: MachiningCostInput = {
          ...baseCncInput,
          ...(stock ? stock.input(stockCutOffFor(cls)) : {}),
          mhrRate: rate,
          tappingRate,
          cam: cams?.on(rate) ?? null,
          latheCam: latheCams?.on(rate) ?? null,
        };
        const engineCost =
          family === 'milled'
            ? computeMillingCostSummary(input, cls)
            : computeTurningCostSummary(input, cls);
        const alone = withFinerOperations(
          stock ? stock.apply(engineCost, stockCutOffFor(cls)) : engineCost,
          finer.price?.(rate),
          cls,
        );
        const split =
          cams?.base?.source === 'generated' ? null : (setupSplits.get(cls) ?? null);
        const allSetups = baseCncInput.partSetup?.setups ?? null;
        const offer = split
          ? this.transferOffer(
              {
                base: {
                  ...baseCncInput,
                  ...(stock ? stock.input('saw') : {}),
                  cam: null,
                },
                classes: transferClasses,
                rateOf: rateOfClass,
                tapping: mhrRates.tapping,
              },
              {
                ops: split.away,
                threads: [],
                setups: split.awaySetups,
                approaches: split.awayApproaches,
              },
              cls,
            )
          : null;
        const pair =
          split && offer
            ? (() => {
                const stays = computeMillingCostSummary(
                  {
                    ...input,
                    featureOps: split.stay,
                    cam: null,
                    ...(baseCncInput.partSetup && allSetups !== null
                      ? {
                          partSetup: {
                            ...baseCncInput.partSetup,
                            setups: Math.max(1, allSetups - split.awaySetups),
                            approaches: split.stayApproaches,
                          },
                        }
                      : {}),
                  },
                  cls,
                );
                const made = this.composedRoute({
                  cls,
                  rate,
                  ownCost: stock ? stock.apply(stays, stockCutOffFor(cls)) : stays,
                  offer,
                  awaySetups: split.awaySetups,
                  ownSides: allSetups === null ? null : allSetups - split.awaySetups,
                  allSetups,
                  unreachedFaces,
                  ownHolds: holdsThePart(cls, rate),
                  awayHolds: holdsThePart(offer.cls, rateOfClass(offer.cls)),
                  finer,
                });
                return made.findings.length === 0
                  ? { cost: made.cost, split, offer }
                  : null;
              })()
            : null;
        const selectedCandidate = rate.selection?.balanced?.candidate;
        const lathe =
          family === 'milled'
            ? null
            : checkLatheCapability(
                cls,
                {
                  maxLength: baseCncInput.maxLength,
                  maxWidth: baseCncInput.maxWidth,
                  maxHeight: baseCncInput.maxHeight,
                  weightKg: baseCncInput.finishedWeightKg,
                  liveTool,
                },
                {
                  name: rate.machineName ?? this.humanizeMachineClass(cls),
                  capability: selectedCandidate?.capability,
                  capabilitySource: selectedCandidate?.capabilitySource,
                },
              );
        const made =
          lathe && !lathe.hasTheLiveTool && latheCams && baseCncInput.partSetup
            ? this.turnedWithMill({
                cls,
                rate,
                input,
                mills: millsAfter,
                camOf: latheCams.onTwo,
                tapping: mhrRates.tapping,
                partSetup: baseCncInput.partSetup,
                liveTool,
                withStock: (quote) =>
                  stock ? stock.apply(quote, stockCutOffFor(cls)) : quote,
                latheHolds: lathe.holdsThePart && hasMachineRate(rate),
                finer,
              })
            : null;
        const withMill = made?.findings.length === 0 ? made : null;
        const cost: CostSummaryDto =
          pair?.cost ??
          withMill?.cost ??
          (alone.setupCount != null
            ? {
                ...alone,
                setupsByMachine: [
                  {
                    machineClass: cls,
                    label: this.humanizeMachineClass(cls),
                    setups: alone.setupCount,
                    ...(alone.setupPlan ? { plan: alone.setupPlan } : {}),
                  },
                ],
              }
            : alone);
        const capability =
          lathe ??
          checkMachiningCapability(
            cls,
            baseCncInput.maxLength,
            baseCncInput.maxWidth,
            baseCncInput.maxHeight,
            baseCncInput.finishedWeightKg,
            selectedCandidate?.capability,
            selectedCandidate?.capabilitySource,
          );
        const hasRealRate = hasMachineRate(rate);
        const capable =
          (withMill && lathe ? lathe.holdsThePart : capability.overallCapable) &&
          hasRealRate &&
          (family !== 'milled' ||
            pair !== null ||
            meetsRequiredMilledClass(cls, requiredClass));
        const liveToolWarnings = withMill
          ? [this.offAxisOnAMill(cls, withMill.mill, liveTool)]
          : (lathe?.liveToolWarnings ?? []);
        return {
          ...machiningRouteStanding(cls, cost, capable, compatibility),
          compatibility,
          cls,
          cost,
          hasRealRate,
          liveToolWarnings,
          pair,
        };
      });

      const recommended = quotedMachiningRoute(costedRoutes);
      if (!recommended)
        throw new Error(
          `None of the ${family === 'milled' ? 'milling' : 'turning'} machine classes discovered for "${location}" (${discoveredPrimaryClasses.join(', ')}) is one the machining engines price.`,
        );
      const cncResult = { ...recommended.cost, ...currencyMeta };
      const quotedCutOff = stockCutOffFor(recommended.cls);
      const quotedBlank = stock?.input(quotedCutOff).blankResult;
      const quotedRate = candidateClasses.find((c) => c.cls === recommended.cls)?.rate;
      const roughingOnMill =
        family === 'milled' && featurePlan.stockAround && quotedRate
          ? {
              partMm3: featurePlan.stockAround.partMm3,
              featureRemovedMm3: featurePlan.stockAround.featureRemovedMm3,
              facedFraction:
                featurePlan.stockAround.pieceMm3 > 0
                  ? featurePlan.stockAround.facedMm3 / featurePlan.stockAround.pieceMm3
                  : 0,
              operationCost: (seconds: number) =>
                millingOperationsCost(
                  machiningCalculators,
                  recommended.cls,
                  [{ name: PERIMETER_MILLING, timeSec: seconds, source: 'stock' }],
                  {
                    mhrRate: quotedRate,
                    location,
                    partBoxLengthMm: bbox.length,
                    rapidTransferDistanceFactor:
                      baseCncInput.rapidTransferDistanceFactor ?? null,
                  },
                ),
            }
          : undefined;
      const stockBreakdown = stock
        ? stockMachiningBreakdown(stock.plan, quotedCutOff, batchSize, roughingOnMill)
        : undefined;
      if (stockBreakdown) cncResult.stockMachining = stockBreakdown;
      if (!recommended.isFeasible) {
        cncResult.warnings.push(
          !costedRoutes.some((r) => r.hasRealRate)
            ? 'No candidate machine class has a real MHR rate on file for this location — showing the least-incomplete option; add a machine rate to quote accurately.'
            : 'No costed route fully satisfies the part envelope/complexity — showing the closest option; review machine capability.',
        );
      } else if (recommended.compatibility?.status === 'incompatible') {
        cncResult.warnings.push(
          catalogGapSummary(
            this.humanizeMachineClass(recommended.cls),
            BomItemCostingService.catalogFeatures(fg),
            recommended.compatibility.incompatibilities,
          ),
        );
      }
      cncResult.warnings.push(...recommended.liveToolWarnings);
      cncResult.warnings.push(...materialWarnings);
      if (family === 'milled' && !requiredClass)
        cncResult.warnings.push(axisRequirement.reason);
      if (recommended.pair) {
        const { split, offer } = recommended.pair;
        cncResult.warnings.push(
          `${split.awaySetups} setup${split.awaySetups === 1 ? '' : 's'} the ${this.humanizeMachineClass(recommended.cls)} cannot take ${split.awaySetups === 1 ? 'is' : 'are'} made on the ${this.humanizeMachineClass(offer.cls)}, as its own operation with its own setup: this pair is the lowest-cost verified route.`,
        );
      }
      cncResult.drawingCadConsistency = drawingCadConsistency;
      this.attachMachineSelections(cncResult.processLines, mhrRates);
      const recommendedIsMilling = getEnginesForFamily('milling').some(
        (e) => e.machineClass === recommended.cls,
      );
      if (featureOps && featureOps.length > 0 && recommendedIsMilling) {
        const breakdownOn = (cls: MachineClassId, ops: OperationLine[]) => {
          this.attachMilledFeatureBreakdown(cncResult.processLines, cls, ops, {
            rate: candidateClasses.find((c) => c.cls === cls)?.rate,
            location,
            calculators: machiningCalculators,
            realOperationCategories,
            warnings: cncResult.warnings,
          });
        };
        breakdownOn(
          recommended.cls,
          recommended.pair ? recommended.pair.split.stay : featureOps,
        );
        if (recommended.pair)
          breakdownOn(recommended.pair.offer.cls, recommended.pair.split.away);
      }
      if (recommendedIsMilling) {
        const featureCatalog = await this.machiningLookup.getOperationCatalog();
        for (const cls of [
          recommended.cls,
          ...(recommended.pair ? [recommended.pair.offer.cls] : []),
        ]) {
          this.attachCamOperationFeatures(
            cncResult.processLines,
            cls,
            BomItemCostingService.catalogFeatures(fg),
            featureCatalog,
          );
        }
      }
      this.attachLineSetups(
        cncResult.processLines,
        await this.lineSetupsContext(fg),
        cncResult.setupsByMachine,
        recommended.pair
          ? new Map([
              [recommended.cls as string, recommended.pair.split.stayApproaches],
              [
                recommended.pair.offer.cls as string,
                recommended.pair.split.awayApproaches,
              ],
            ])
          : undefined,
      );
      if (mhrRates.tapping.source !== 'mhr_database') {
        const primaryRate = candidateClasses.find((c) => c.cls === recommended.cls)?.rate;
        const tapSelection = this.synthesizeInheritedTappingSelection(
          primaryRate?.selection,
        );
        for (const line of cncResult.processLines) {
          if (line.process === 'Tapping') line.machineSelection = tapSelection;
        }
      }
      this.rates.appendRateWarnings(cncResult, location);
      this.overrides.applyCostOverrides(cncResult, costOverrides);
      if (costOverrides.size > 0)
        cncResult.costOverrides = Object.fromEntries(costOverrides);
      if (quotedBlank && quotedBlank.billetVolMm3 > 0) {
        const hasRealDensity = materialDensityKgM3 > 0;
        const stockVolMm3 = quotedBlank.purchasedVolMm3 ?? quotedBlank.billetVolMm3;
        const blankGrossKg = hasRealDensity
          ? (stockVolMm3 / 1e9) * materialDensityKgM3
          : 0;
        let blankNetKg = ((item as any).weight ?? 0) as number;
        if (blankNetKg <= 0 && hasRealDensity) {
          const partVolMm3 = (item.volume ?? 0) as number;
          if (partVolMm3 > 0) {
            blankNetKg =
              Math.round((partVolMm3 / 1e9) * materialDensityKgM3 * 1000) / 1000;
            void this.databaseService
              .getClient(accessToken)
              .from('bom_items')
              .update({ weight: blankNetKg })
              .eq('id', item.id)
              .then(({ error }: { error: { message: string } | null }) => {
                if (error)
                  this.logger.warn(
                    `Failed to backfill weight for ${item.id}: ${error.message}`,
                  );
              });
          }
        }
        const blankWasteKg = hasRealDensity ? Math.max(0, blankGrossKg - blankNetKg) : 0;
        const blankUtilPct = hasRealDensity
          ? (quotedBlank.utilizationPct ??
            (blankGrossKg > 0 ? (blankNetKg / blankGrossKg) * 100 : 0))
          : 0;
        const densityGapNote = hasRealDensity
          ? null
          : 'Material grade not matched to a specific raw_materials density — gross weight/utilization not shown until a real grade is picked.';
        const formNote = quotedBlank.requestedFormUnavailable?.reason ?? null;
        cncResult.blankSpec = {
          form: quotedBlank.form as BlankSpecDto['form'],
          sizeLabel: quotedBlank.sizeLabel,
          grossWeightKg: Math.round(blankGrossKg * 1000) / 1000,
          netWeightKg: Math.round(blankNetKg * 1000) / 1000,
          utilizationPct: Math.round(blankUtilPct * 10) / 10,
          wasteKg: Math.round(blankWasteKg * 1000) / 1000,
          wasteCost: r2(blankWasteKg * materialCostPerKg),
          stockVolumeMm3: Math.round(stockVolMm3),
          ...(hasRealDensity ? { densityKgM3: materialDensityKgM3 } : {}),
          ...(formNote || densityGapNote
            ? {
                stockFormOverrideNote: [formNote, densityGapNote]
                  .filter(Boolean)
                  .join(' '),
              }
            : {}),
        };
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          cncResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'composite') {
      const usdToLocal =
        locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = {
        qairPerHr: 0,
        inspTimeMin: 0,
        samplingRate: 0,
        yieldPct: 1,
        netMatCost: 0,
        netWeightKg: 0,
        scrapPricePerKg: 0,
      };
      const composites = this.compositesCostService
        ? await this.compositesCostService.price({
            client: this.databaseService.getClient(accessToken),
            accessToken,
            location,
            grade,
            laminate: (summary.compositeLaminate ??
              null) as CompositeLaminateSummary | null,
            ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
            overrides: item.scenarioOverrides,
            batchSize,
            usdToLocal,
            costContext: zeroCtx,
            annualVolume,
            productionLifeYears,
            toUsd: (value: number, currency: string) => {
              try {
                return value * rates.convertStrict(currency, 'USD');
              } catch {
                return null;
              }
            },
            camTimes: async (machineIds: string[]) => {
              try {
                const rows = this.ncProgramService
                  ? await this.ncProgramService.timeOn(id, accessToken, machineIds)
                  : [];
                const laminate = laminateProgramsOf(rows);
                return (machineId: string) => camTimeOn(laminate, machineId);
              } catch (err: unknown) {
                this.logger.warn(
                  `CAM programs of ${id} not read (${err instanceof Error ? err.message : String(err)})`,
                );
                return () => null;
              }
            },
          })
        : {
            route: null,
            routes: [],
            gaps: [],
            note: null,
            missing: ['the composites cost service is not available'],
            warnings: [],
          };
      const compositesResult = {
        ...buildCompositesCostSummary({
          composites,
          materialGrade: grade,
          materialCostPerKg,
          materialSource,
          batchSize,
          warnings: [...materialWarnings],
          ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(compositesResult, costOverrides);
      if (costOverrides.size > 0)
        compositesResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(compositesResult.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          compositesResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'additive') {
      const usdToLocal =
        locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = {
        qairPerHr: 0,
        inspTimeMin: 0,
        samplingRate: 0,
        yieldPct: 1,
        netMatCost: 0,
        netWeightKg: 0,
        scrapPricePerKg: 0,
      };
      const domain = additiveDomainOf(scenarioProcessGroup(item));
      const additive = this.additiveCostService
        ? await this.additiveCostService.price({
            domain,
            client: this.databaseService.getClient(accessToken),
            accessToken,
            location,
            grade,
            build: (summary.additiveBuild ?? null) as AdditiveBuildSummary | null,
            ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
            overrides: item.scenarioOverrides,
            batchSize,
            usdToLocal,
            costContext: zeroCtx,
          })
        : {
            domain,
            route: null,
            routes: [],
            gaps: [],
            note: null,
            missing: ['the additive cost service is not available'],
            warnings: [],
          };
      const additiveResult = {
        ...buildAdditiveCostSummary({
          additive,
          materialGrade: grade,
          materialCostPerKg,
          materialSource,
          batchSize,
          warnings: [...materialWarnings],
          ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(additiveResult, costOverrides);
      if (costOverrides.size > 0)
        additiveResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(additiveResult.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          additiveResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'bar_tube') {
      const usdToLocal =
        locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = {
        qairPerHr: 0,
        inspTimeMin: 0,
        samplingRate: 0,
        yieldPct: 1,
        netMatCost: 0,
        netWeightKg: 0,
        scrapPricePerKg: 0,
      };
      const barTube = this.barTubeCostService
        ? await this.barTubeCostService.price({
            client: this.databaseService.getClient(accessToken),
            accessToken,
            location,
            grade,
            geometry: (summary.barTubeGeometry ?? null) as BarTubeGeometrySummary | null,
            envelope: {
              sidesMm: [item.maxLength ?? 0, item.maxWidth ?? 0, item.maxHeight ?? 0],
              volumeMm3: item.volume ?? null,
            },
            amortizationParts:
              annualVolume && productionLifeYears
                ? annualVolume * productionLifeYears
                : null,
            ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
            overrides: item.scenarioOverrides,
            batchSize,
            usdToLocal,
            costContext: zeroCtx,
          })
        : {
            route: null,
            routes: [],
            gaps: [],
            part: null,
            note: null,
            missing: ['the bar and tube cost service is not available'],
            warnings: [],
          };
      const barTubeResult = {
        ...buildBarTubeCostSummary({
          barTube,
          materialGrade: grade,
          materialCostPerKg,
          materialSource,
          batchSize,
          warnings: [...materialWarnings],
          ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(barTubeResult, costOverrides);
      if (costOverrides.size > 0)
        barTubeResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(barTubeResult.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          barTubeResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'roto_blow') {
      const usdToLocal =
        locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = {
        qairPerHr: 0,
        inspTimeMin: 0,
        samplingRate: 0,
        yieldPct: 1,
        netMatCost: 0,
        netWeightKg: 0,
        scrapPricePerKg: 0,
      };
      const rotoBlow = this.rotoBlowCostService
        ? await this.rotoBlowCostService.price({
            client: this.databaseService.getClient(accessToken),
            accessToken,
            location,
            grade,
            geometry: (summary.rotoBlowGeometry ??
              null) as RotoBlowGeometrySummary | null,
            amortizationParts:
              annualVolume && productionLifeYears
                ? annualVolume * productionLifeYears
                : null,
            ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
            overrides: item.scenarioOverrides,
            batchSize,
            usdToLocal,
            costContext: zeroCtx,
          })
        : {
            route: null,
            routes: [],
            gaps: [],
            part: null,
            note: null,
            missing: ['the Roto & Blow Molding cost service is not available'],
            warnings: [],
          };
      const rotoBlowResult = {
        ...buildRotoBlowCostSummary({
          rotoBlow,
          materialGrade: grade,
          materialCostPerKg,
          materialSource,
          batchSize,
          warnings: [...materialWarnings],
          ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(rotoBlowResult, costOverrides);
      if (costOverrides.size > 0)
        rotoBlowResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(rotoBlowResult.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          rotoBlowResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'sheet_metal' && isHydroforming(item)) {
      const usdToLocal =
        locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = {
        qairPerHr: 0,
        inspTimeMin: 0,
        samplingRate: 0,
        yieldPct: 1,
        netMatCost: 0,
        netWeightKg: 0,
        scrapPricePerKg: 0,
      };
      const o = item.scenarioOverrides ?? {};
      const tray = Number(o[HYDROFORMING_KEYS.partsPerTray]);
      const hydroforming = this.hydroformingCostService
        ? await this.hydroformingCostService.price({
            client: this.databaseService.getClient(accessToken),
            accessToken,
            itemId: id,
            userId,
            location,
            material: {
              id: materialRecord?.id ?? null,
              name: materialRecord?.name ?? grade,
              materialType: materialType ?? null,
              densityKgM3: materialDensityKgM3 > 0 ? materialDensityKgM3 : null,
              costPerKgUsd: materialCostPerKg > 0 ? materialCostPerKg / usdToLocal : null,
              utsMpa: utsSource === 'db' ? utsMpa : null,
              shearStrengthMpa,
            },
            thicknessMm: sheetThicknessMm,
            geometry: summary.hydroformGeometry as
              Record<string, unknown> | null | undefined,
            summary,
            partVolumeMm3: Number(item.volume) > 0 ? Number(item.volume) : null,
            graphFeatures: Array.isArray(fg?.feature_graph_v2?.features)
              ? fg.feature_graph_v2.features
              : [],
            amortizationParts:
              annualVolume && productionLifeYears
                ? annualVolume * productionLifeYears
                : null,
            ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
            overrides: item.scenarioOverrides,
            batchSize,
            usdToLocal,
            costContext: zeroCtx,
          })
        : {
            route: null,
            routes: [],
            rule: null,
            part: null,
            nest: null,
            note: null,
            missing: [`the ${HYDROFORMING_PROCESS_GROUP} cost service is not available`],
            warnings: [],
          };
      const hydroformingResult = {
        ...buildHydroformingCostSummary({
          hydroforming,
          materialGrade: grade,
          materialCostPerKg,
          materialSource,
          batchSize,
          warnings: [...materialWarnings],
          ratesSource: RATES_SOURCE_LABEL,
          scenario: {
            partsPerTray: Number.isFinite(tray) && tray >= 1 ? Math.floor(tray) : null,
            intensifier:
              o[HYDROFORMING_KEYS.intensifier] === true ||
              o[HYDROFORMING_KEYS.intensifier] === 'true',
          },
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(hydroformingResult, costOverrides);
      if (costOverrides.size > 0)
        hydroformingResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(hydroformingResult.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          hydroformingResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'sheet_metal' && isRollForming(item)) {
      const usdToLocal =
        locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = {
        qairPerHr: 0,
        inspTimeMin: 0,
        samplingRate: 0,
        yieldPct: 1,
        netMatCost: 0,
        netWeightKg: 0,
        scrapPricePerKg: 0,
      };
      const measuredBends = Number(summary.bendCount ?? item.bendCount ?? Number.NaN);
      const rollForming: RollFormingCostResult = this.rollFormingCostService
        ? await this.rollFormingCostService.price({
            client: this.databaseService.getClient(accessToken),
            accessToken,
            location,
            grade,
            geometry: summary.rollFormGeometry as
              Record<string, unknown> | null | undefined,
            sheetThicknessMm: sheetThicknessMm > 0 ? sheetThicknessMm : null,
            sheet: {
              partVolumeMm3: Number(item.volume) > 0 ? Number(item.volume) : null,
              flatPatternAreaMm2: measuredFlatAreaMm2 > 0 ? measuredFlatAreaMm2 : null,
              bendCount: Number.isFinite(measuredBends) ? measuredBends : null,
            },
            amortizationParts:
              annualVolume && productionLifeYears
                ? annualVolume * productionLifeYears
                : null,
            ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
            overrides: item.scenarioOverrides,
            batchSize,
            usdToLocal,
            costContext: zeroCtx,
          })
        : {
            route: null,
            routes: [],
            rule: null,
            part: null,
            material: null,
            note: null,
            missing: [`the ${ROLL_FORMING_PROCESS_GROUP} cost service is not available`],
            warnings: [],
          };
      const rollFormingResult = {
        ...buildRollFormingCostSummary({
          rollForming,
          materialGrade: grade,
          materialCostPerKg,
          materialSource,
          batchSize,
          warnings: [...materialWarnings],
          ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(rollFormingResult, costOverrides);
      if (costOverrides.size > 0)
        rollFormingResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(rollFormingResult.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          rollFormingResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'sheet_metal') {
      const sheet = plainSheetMeasure(
        Number(item.volume) > 0 ? Number(item.volume) : null,
        measuredFlatAreaMm2 > 0 ? measuredFlatAreaMm2 : null,
        sheetThicknessMm,
      );
      if (sheet?.warn) materialWarnings.push(sheet.warn);
      if (sheet?.refuse) {
        const refused = {
          ...notASheetCostSummary({
            reason: sheet.refuse,
            materialGrade: grade,
            materialCostPerKg,
            materialSource,
            batchSize,
            warnings: [...materialWarnings],
            ratesSource: RATES_SOURCE_LABEL,
          }),
          ...currencyMeta,
          drawingCadConsistency,
        };
        if (localLinesOut) {
          localLinesOut.lines = JSON.parse(
            JSON.stringify(refused.processLines),
          ) as ProcessLineCost[];
          localLinesOut.localCurrency = locInfo.code;
        }
        return {
          ...this.normalizeCostSummaryToCurrency(
            refused,
            rates,
            locInfo.code,
            item.scenarioOverrides,
          ),
          resolvedInputs: costingInputs,
        };
      }
    }

    const castingProcess = castingProcessOfFamily(family);
    if (castingProcess || family === 'forged' || family === 'powder_metal') {
      const castingWarnings = [...materialWarnings];
      const client = this.databaseService.getClient(accessToken);
      const zeroCtx = {
        qairPerHr: 0,
        inspTimeMin: 0,
        samplingRate: 0,
        yieldPct: 1,
        netMatCost: 0,
        netWeightKg: 0,
        scrapPricePerKg: 0,
      };
      const usdToLocal =
        locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const local = <
        M extends { machineRatePerHr: number | null; labourRatePerHr: number | null },
      >(
        ms: M[],
      ): M[] =>
        ms.map((m) => ({
          ...m,
          machineRatePerHr:
            m.machineRatePerHr != null ? m.machineRatePerHr * usdToLocal : null,
          labourRatePerHr:
            m.labourRatePerHr != null ? m.labourRatePerHr * usdToLocal : null,
        }));
      const count = (k: string) => Number(summary[k] ?? 0) || 0;
      const fp = summary.castingPartingFootprintMm as unknown;
      const footprintMm: [number, number] | null =
        Array.isArray(fp) && fp.length === 2 && fp.every((x) => Number(x) > 0)
          ? [Number(fp[0]), Number(fp[1])]
          : null;
      const geometry: CastingGeometry = {
        projectedAreaMm2: (summary.castingProjectedAreaMm2 as number | null) ?? null,
        footprintMm,
        wallNominalMm: (summary.castingWallNominalMm as number | null) ?? null,
        wallMaxMm: (summary.castingWallMaxMm as number | null) ?? null,
        partVolumeMm3: ((item.volume ?? 0) as number) || null,
        partLengthMm:
          Math.max(
            ((item as any).maxLength ?? 0) as number,
            ((item as any).maxWidth ?? 0) as number,
            ((item as any).maxHeight ?? 0) as number,
          ) || null,
      };
      const machiningChoice = item.scenarioOverrides?.['requiresSecondaryMachining'];

      const nearNet =
        family === 'forged'
          ? 'forging'
          : family === 'powder_metal'
            ? 'pressing'
            : 'casting';
      const priceMachiningAfter = async (primaryProcess: string | undefined) => {
        const warnings: string[] = [];
        const need = await this.featureToleranceService.getMachiningNeed(
          id,
          accessToken,
          primaryProcess,
          forceFamily,
        );
        const neededCount =
          need.result?.features.filter((f) => f.verdict === 'needs_machining').length ??
          0;
        if (!need.assessed) {
          warnings.push(
            `Machining after ${nearNet} not assessed: ${need.reason}${need.missing.length ? ` (${need.missing.join(', ')})` : ''}`,
          );
          return { need, warnings, secondaryMachining: null };
        }
        if (machiningChoice === false) {
          if (neededCount > 0)
            warnings.push(
              `Machining required is set to No, but ${neededCount} feature${neededCount === 1 ? '' : 's'} need machining (tolerances or castability, GD&T tab): no machining is costed.`,
            );
          return { need, warnings, secondaryMachining: null };
        }
        if (!need.result?.machiningRequired) {
          if (machiningChoice === true)
            warnings.push(
              'Machining required is set to Yes, but no feature needs machining: enter the required tolerances in the GD&T tab.',
            );
          return { need, warnings, secondaryMachining: null };
        }
        const deburrMachine = preferRealRate(mhrRates.manualDeburr, mhrRates.deburring);
        const machinedLabels = new Set(
          (need.result.features ?? [])
            .filter((f) => f.verdict === 'needs_machining')
            .map((f) => f.label),
        );
        const machined = need.instances.filter((i) => machinedLabels.has(i.label));
        const axisReq = requiredMilledClassFromToolAxes(
          [
            {
              occurrences: machined.map((i) => ({
                tool_axis: i.toolAxis,
                tool_axis_bidirectional: i.toolAxisBidirectional,
              })),
            },
          ],
          (await this.machiningLookup.getSetupAxisRule()).rule,
        );
        const mill =
          axisReq.required === '5_axis_mill'
            ? mhrRates.mill5ax
            : axisReq.required === '4_axis_mill'
              ? mhrRates.mill4ax
              : mhrRates.mill3ax;
        const setups = axisReq.principalSetups + axisReq.obliqueSetups;
        const noAxis = machined.filter((i) => !i.toolAxis).map((i) => i.label);
        const accessNotes: string[] = [];
        if (axisReq.required == null)
          accessNotes.push(
            `Machining after ${nearNet}: ${axisReq.reason} Holes and faces are costed on the 3 axis mill.`,
          );
        else if (noAxis.length)
          accessNotes.push(
            `Machining after ${nearNet}: ${noAxis.join(', ')} ha${noAxis.length === 1 ? 's' : 've'} no single tool axis (curved or stepped): machined within the ${setups} setup${setups === 1 ? '' : 's'} the other features need.`,
          );
        const handling: Record<string, { sec: number; name: string }> = {};
        if (axisReq.required != null && setups > 1) {
          const partKg =
            materialDensityKgM3 > 0 && (item.volume ?? 0) > 0
              ? ((item.volume as number) / 1e9) * materialDensityKgM3
              : null;
          const maxDim = Math.max(
            ((item as any).maxLength ?? 0) as number,
            ((item as any).maxWidth ?? 0) as number,
            ((item as any).maxHeight ?? 0) as number,
          );
          const row =
            partKg != null
              ? ((await this.machiningLookup.getComponentLoadTime()) ?? [])
                  .filter(
                    (r: any) =>
                      r.equipment === 'None' &&
                      Number(r.weight_kg) >= partKg &&
                      Number(r.part_max_dimension_mm) >= maxDim,
                  )
                  .sort(
                    (a: any, b: any) =>
                      Number(a.weight_kg) - Number(b.weight_kg) ||
                      Number(a.part_max_dimension_mm) - Number(b.part_max_dimension_mm),
                  )[0]
              : undefined;
          const per = row ? Number(row.reorientation_time_s) : NaN;
          if (row && per > 0)
            handling[mill.machineClass] = {
              sec: per * (setups - 1),
              name: `Reorient ${setups - 1} × ${per} s (componentLoadTime, ≤ ${row.weight_kg} kg, ≤ ${row.part_max_dimension_mm} mm)`,
            };
          else
            accessNotes.push(
              `Machining after ${nearNet}: part reorientation between the ${setups} setups not costed (componentLoadTime has no row for a ${partKg != null ? Math.round(partKg * 100) / 100 : '?'} kg, ${Math.round(maxDim)} mm part).`,
            );
        }
        const bench = benchStepsFor(await this.resolveBenchSteps(), materialType, grade);
        warnings.push(...bench.notes);
        const benchSteps = bench.steps;
        const machiningClasses = [
          mill,
          mhrRates.jigBore,
          mhrRates.gunDrill,
          mhrRates.deepBoreMachine,
          mhrRates.surfaceGrinder,
          mhrRates.internalGrinder,
          mhrRates.cylindricalGrinder,
          mhrRates.jigGrind,
          deburrMachine,
          mhrRates.manualBenchCell,
        ]
          .map((r) => r?.machineClass)
          .filter((c): c is string => !!c);
        const [pricing, machiningIdentities] = await Promise.all([
          this.featureMachiningPricing(id, accessToken, grade, mhrRates, fg),
          this.rates.resolveProcessIdentities(accessToken, machiningClasses, 'milled'),
        ]);
        return {
          need,
          warnings,
          secondaryMachining: priceSecondaryMachining({
            need: need.result,
            instances: need.instances,
            calculators: pricing.calculators,
            lookupContext: pricing.lookupContext,
            identityFor: (machineClass) =>
              (
                machiningIdentities as Record<
                  string,
                  { processGroup: string; processRoute: string; operation: string }
                >
              )[machineClass],
            deburr: { machine: deburrMachine, passes: (await this.deburrInput()).passes },
            bench: {
              machine: mhrRates.manualBenchCell,
              steps: benchSteps,
              referenceSetupTimeHr: await this.rates.machiningReferenceSetupHr(
                mhrRates.manualBenchCell,
                accessToken,
              ),
            },
            machineFor: pricing.machineFor(mill),
            batchSize,
            costContext: FEATURE_MACHINING_COST_CONTEXT,
            handling,
            gapUnpriced: true,
            disclosures: [
              ...(axisReq.required != null
                ? [
                    `Machining after ${nearNet}: ${setups} setup${setups === 1 ? '' : 's'} from the machined features' tool axes (${axisReq.reason}) on the ${axisReq.required.replace(/_/g, ' ')}; access is checked by feature direction, not for obstruction by other part geometry.`,
                  ]
                : []),
              ...accessNotes,
            ],
          }),
        };
      };

      const attachCatalogOperations = async (
        line: ProcessLineCost | undefined,
        processName: string,
        need: Awaited<ReturnType<typeof priceMachiningAfter>>['need'],
      ) => {
        if (!line || !need.assessed) return [] as string[];
        const { data: rows } = await cachedRead(
          `die-casting-catalog-operations:${processName}`,
          async () => {
            const { data: proc } = await client
              .from('process_taxonomy')
              .select('id')
              .eq('process_group', 'Die Casting')
              .eq('process_name', processName)
              .maybeSingle();
            return proc
              ? await client
                  .from('process_taxonomy_operations')
                  .select('raw_compound_string')
                  .eq('canonical_process_id', (proc as { id: string }).id)
              : { data: null };
          },
        );
        const catalog = topLevelCatalogRows(
          ((rows ?? []) as Array<{ raw_compound_string: string }>).map(
            (r) => r.raw_compound_string,
          ),
        );
        if (catalog.length === 0)
          return [
            `${processName} catalog operations not found (migration 844): operations per feature not shown.`,
          ];
        line.featureOperations = selectCastingOperations({
          instances: need.instances,
          catalog,
          need: machiningChoice === false ? null : need.result,
          pullAxis: Array.isArray(summary.castingSetupAxis)
            ? (summary.castingSetupAxis as number[])
            : null,
          notFormedOperation: CASTING_NOT_FORMED_OPERATION[processName]!,
        });
        return [];
      };

      if (!castingProcess && family === 'powder_metal') {
        const pm = this.powderMetalCostService
          ? await this.powderMetalCostService.price({
              client,
              accessToken,
              location,
              grade,
              measurements: {
                volumeMm3: ((item.volume ?? 0) as number) || null,
                projectedAreaMm2:
                  (summary.forgingProjectedAreaMm2 as number | null) ?? null,
                dieDepthMm: (summary.forgingDieDepthMm as number | null) ?? null,
                planLengthMm: (summary.forgingPlanLengthMm as number | null) ?? null,
                planWidthMm: (summary.forgingPlanWidthMm as number | null) ?? null,
                holes: Array.isArray(summary.forgingHoles)
                  ? (summary.forgingHoles as ForgingHole[])
                  : [],
              },
              overrides: item.scenarioOverrides,
              batchSize,
              usdToLocal,
              costContext: zeroCtx,
            })
          : {
              route: null,
              missing: ['the powder metal cost service is not available'],
              warnings: [],
            };
        const m = await priceMachiningAfter('Powder Metal');
        const pmResult = {
          ...buildPowderMetalCostSummary({
            powderMetal: pm,
            materialGrade: grade,
            materialCostPerKg,
            materialSource,
            batchSize,
            warnings: [...materialWarnings, ...m.warnings],
            ratesSource: RATES_SOURCE_LABEL,
            secondaryMachining: m.secondaryMachining,
          }),
          ...currencyMeta,
          drawingCadConsistency,
        };
        this.overrides.applyCostOverrides(pmResult, costOverrides);
        if (costOverrides.size > 0)
          pmResult.costOverrides = Object.fromEntries(costOverrides);
        if (localLinesOut) {
          localLinesOut.lines = JSON.parse(
            JSON.stringify(pmResult.processLines),
          ) as ProcessLineCost[];
          localLinesOut.localCurrency = locInfo.code;
        }
        return {
          ...this.normalizeCostSummaryToCurrency(
            pmResult,
            rates,
            locInfo.code,
            item.scenarioOverrides,
          ),
          resolvedInputs: costingInputs,
        };
      }

      if (!castingProcess) {
        const forgingNeed = await this.featureToleranceService.getMachiningNeed(
          id,
          accessToken,
          'Forging',
          forceFamily,
        );
        const areaOf = new Map(
          forgingNeed.instances.map((i) => [i.label, i.areaMm2 ?? 0]),
        );
        const machinedAreaMm2 =
          forgingNeed.assessed && machiningChoice !== false
            ? (forgingNeed.result?.features ?? [])
                .filter(
                  (f) =>
                    f.verdict === 'needs_machining' && f.featureType !== 'SimpleHole',
                )
                .reduce((t, f) => t + (areaOf.get(f.label) ?? 0), 0)
            : 0;
        const forging = this.forgingCostService
          ? await this.forgingCostService.price({
              client,
              accessToken,
              location,
              grade,
              measurements: {
                volumeMm3: ((item.volume ?? 0) as number) || null,
                projectedAreaMm2:
                  (summary.forgingProjectedAreaMm2 as number | null) ?? null,
                partingPerimeterMm:
                  (summary.forgingPartingPerimeterMm as number | null) ?? null,
                dieDepthMm: (summary.forgingDieDepthMm as number | null) ?? null,
                planLengthMm: (summary.forgingPlanLengthMm as number | null) ?? null,
                planWidthMm: (summary.forgingPlanWidthMm as number | null) ?? null,
                holes: Array.isArray(summary.forgingHoles)
                  ? (summary.forgingHoles as ForgingHole[])
                  : [],
                machinedAreaMm2,
              },
              ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
              overrides: item.scenarioOverrides,
              batchSize,
              annualVolume: annualVolume ?? null,
              productionLifeYears: productionLifeYears ?? null,
              usdToLocal,
              costContext: zeroCtx,
            })
          : {
              route: null,
              routes: [],
              gaps: [],
              note: null,
              missing: ['the forging cost service is not available'],
              warnings: [],
            };
        const m = await priceMachiningAfter('Forging');
        const forgingResult = {
          ...buildForgingCostSummary({
            forging,
            materialGrade: grade,
            materialCostPerKg,
            materialSource,
            batchSize,
            warnings: [...materialWarnings, ...m.warnings],
            ratesSource: RATES_SOURCE_LABEL,
            secondaryMachining: m.secondaryMachining,
          }),
          ...currencyMeta,
          drawingCadConsistency,
        };
        this.overrides.applyCostOverrides(forgingResult, costOverrides);
        if (costOverrides.size > 0)
          forgingResult.costOverrides = Object.fromEntries(costOverrides);
        if (localLinesOut) {
          localLinesOut.lines = JSON.parse(
            JSON.stringify(forgingResult.processLines),
          ) as ProcessLineCost[];
          localLinesOut.localCurrency = locInfo.code;
        }
        return {
          ...this.normalizeCostSummaryToCurrency(
            forgingResult,
            rates,
            locInfo.code,
            item.scenarioOverrides,
          ),
          resolvedInputs: costingInputs,
        };
      }

      let finishing: {
        melting: ProcessLineCost | null;
        trim: ProcessLineCost | null;
        grinding: ProcessLineCost | null;
        cleaning: ProcessLineCost | null;
        inspection: ProcessLineCost | null;
        warnings: string[];
      } | null = null;
      let route: {
        line: HpdcResult | null;
        secondaryMachining: { lines: ProcessLineCost[]; warnings: string[] } | null;
        dieTooling: DieToolingResult | null;
        cores: CoreRouteResult | null;
        warnings: string[];
      };
      let processChoice: DieCastingProcessChoiceDto | null = null;
      let sandResult: SandCostResult | null = null;
      let investmentResult: InvestmentCostResult | null = null;
      let machiningAllowance: MachiningAllowanceResult | null = null;
      let metal: {
        calculators: ReferenceCalculators;
        alloy: {
          id: string | null;
          name: string;
          densityKgM3: number | null;
          yieldLossFactor: number | null;
        } | null;
        meltedKg: number | null;
        calculatorRuns: Record<string, CalculatorRunDto>;
      } | null = null;

      if (castingProcess === 'die_casting') {
        const [
          refSet,
          castingAlloy,
          hpdcMachines,
          gdcMachines,
          toolingRef,
          coreRef,
          coremakers,
          coaters,
          airDryers,
          ovens,
          furnaces,
          melters,
          castingCalcs,
        ] = await Promise.all([
          this.castingReferenceService.getReference(),
          this.castingReferenceService.getMaterial(client, grade),
          this.castingReferenceService.getDieCastingMachines(
            client,
            location,
            HPDC_MACHINE_CLASS_ID,
          ),
          this.castingReferenceService.getDieCastingMachines(
            client,
            location,
            GDC_MACHINE_CLASS_ID,
          ),
          this.castingReferenceService.getDieToolingReference(location),
          this.castingReferenceService.getCoreReference(),
          readFinishingMachines(client, 'die_casting_coremaking', location),
          readFinishingMachines(client, 'die_casting_core_refractory_coat', location),
          readFinishingMachines(client, 'die_casting_refractory_coat_air_dry', location),
          readFinishingMachines(client, 'die_casting_refractory_coat_oven_dry', location),
          readFinishingMachines(client, 'die_casting_melting', location),
          readFinishingMachines(client, 'casting_pm_melting', location),
          this.calculatorCatalogService.loadDieCastingCalculators(accessToken),
        ]);
        const alloyRef = castingAlloy
          ? {
              id: castingAlloy.id,
              name: castingAlloy.name,
              densityKgM3: castingAlloy.densityKgM3,
              yieldLossFactor: castingAlloy.yieldLossFactor,
            }
          : null;

        const [trimPresses, grinders, cleaners, inspectors] = await Promise.all([
          readFinishingMachines(client, 'die_casting_trim', location),
          readFinishingMachines(client, 'die_casting_finishing', location),
          readFinishingMachines(client, 'die_casting_cleaning', location),
          readFinishingMachines(client, 'die_casting_visual_inspection', location),
        ]);
        const netRun =
          castingAlloy && (item.volume ?? 0) > 0 && castingAlloy.densityKgM3 != null
            ? runReferenceCalculator(
                castingCalcs,
                'Net Material Usage',
                {
                  'Part Volume': castingSeed.cad(
                    item.volume as number,
                    'part volume (mm³)',
                    'part_volume',
                  ),
                  Density: castingSeed.alloy(
                    castingAlloy,
                    'density_kg_m3',
                    'Density (kg/m^3)',
                    castingAlloy.densityKgM3,
                  ),
                },
                'Net Usage',
              )
            : null;
        const partMassKg = netRun?.value ?? null;
        const c = cleaningLine({
          machines: local(cleaners),
          calculators: castingCalcs,
          partWeight:
            netRun?.value != null
              ? castingSeed.calculator(
                  netRun.value,
                  'Net Material Usage',
                  netRun,
                  'part_volume',
                )
              : null,
          partDimsMm: [
            ((item as any).maxLength ?? 0) as number,
            ((item as any).maxWidth ?? 0) as number,
            ((item as any).maxHeight ?? 0) as number,
          ],
          batchSize,
          processGroup: 'Die Casting',
          machineClass: 'die_casting_cleaning',
          costContext: zeroCtx,
          usePreferredMachines: refSet.reference?.usePreferredMachines,
        });
        const v = visualInspectionLine({
          machines: local(inspectors),
          calculators: castingCalcs,
          rows: refSet.reference?.visualInspection ?? [],
          partMassKg,
          surfaceAreaMm2: ((item.surfaceArea ?? 0) as number) || null,
          batchSize,
          processGroup: 'Die Casting',
          machineClass: 'die_casting_visual_inspection',
          costContext: zeroCtx,
          usePreferredMachines: refSet.reference?.usePreferredMachines,
        });
        const t = trimLine({
          machines: local(trimPresses),
          calculators: castingCalcs,
          alloy: castingAlloy,
          partsPerStroke: refSet.reference?.variables.defaultNumberOfTrimmedParts ?? null,
          partingPerimeterMm:
            (summary.castingPartingPerimeterMm as number | null) ?? null,
          partMassKg,
          dimensions: refSet.reference?.grindingDimensions ?? [],
          shearStrengthMpa: castingAlloy?.shearStrengthMpa ?? null,
          batchSize,
          processGroup: 'Die Casting',
          machineClass: 'die_casting_trim',
          costContext: zeroCtx,
          usePreferredMachines: refSet.reference?.usePreferredMachines,
        });
        const cutCode = castingAlloy?.cutCode ?? null;
        const speedFactor =
          cutCode != null
            ? (refSet.reference?.grindingSpeedFactorByCutCode.get(cutCode) ?? null)
            : null;
        const partLengthMm =
          Math.max(
            ((item as any).maxLength ?? 0) as number,
            ((item as any).maxWidth ?? 0) as number,
            ((item as any).maxHeight ?? 0) as number,
          ) || null;
        const gateVars = refSet.reference?.variables;
        const grindingFor = (processName: string) =>
          partingLineGrindingLine({
            machines: local(grinders),
            calculators: castingCalcs,
            partMassKg,
            cutCode,
            partingPerimeterMm:
              (summary.castingPartingPerimeterMm as number | null) ?? null,
            dimensions: refSet.reference?.grindingDimensions ?? [],
            speedFactor,
            speedFactorNote:
              cutCode == null
                ? `${grade ?? 'the alloy'} has no Cut Code in memory, so its tblGrindingSpeedMaterialFactor is not known`
                : `tblGrindingSpeedMaterialFactor has no row for Cut Code ${cutCode}`,
            gates:
              processName === HPDC_PROCESS
                ? { ground: true }
                : {
                    ground: false,
                    reason:
                      'gravity gates and risers are not sized: memory gives the 1:2:5 gating ratio but no sprue area',
                  },
            wallMaxMm: (summary.castingWallMaxMm as number | null) ?? null,
            partLengthMm,
            variables: {
              additionalRunnerThickness: gateVars?.additionalRunnerThickness ?? NaN,
              runnerAspectRatio: gateVars?.runnerAspectRatio ?? NaN,
              ingateAreaToRunnerArea: gateVars?.ingateAreaToRunnerArea ?? NaN,
              ingateGap: gateVars?.ingateGap ?? NaN,
            },
            batchSize,
            processGroup: 'Die Casting',
            machineClass: 'die_casting_finishing',
            costContext: zeroCtx,
            usePreferredMachines: refSet.reference?.usePreferredMachines,
          });
        finishing = {
          melting: null,
          trim: t.line,
          grinding: null,
          cleaning: c.line,
          inspection: v.line,
          warnings: [...t.warnings, ...c.warnings, ...v.warnings],
        };

        const featureCount = [
          'castingSimpleHoleCount',
          'castingMultiStepHoleCount',
          'castingComboVoidCount',
          'castingVoidCount',
          'castingSlideBundleCount',
          'castingPlanarFaceCount',
          'castingCurvedWallCount',
          'castingCurvedSurfaceCount',
          'castingSharpEdgeCount',
        ].reduce((s, k) => s + count(k), 0);
        const dieToolingFor = (
          line: HpdcResult,
        ): { dieTooling: DieToolingResult | null; warnings: string[] } => {
          if (
            !line.machine ||
            !line.cavities ||
            line.cavities.constrainedBy === 'unverified'
          )
            return { dieTooling: null, warnings: [] };
          if (!toolingRef.reference)
            return {
              dieTooling: null,
              warnings: [
                `Die tooling not costed: reference data missing (${toolingRef.missing.join(', ')}).`,
              ],
            };
          if (!footprintMm)
            return {
              dieTooling: null,
              warnings: ['Die tooling not costed: parting-plane footprint not known.'],
            };
          const gravity = line.processName === GDC_PROCESS;
          let borders: DieBorders;
          if (gravity) borders = permanentMoldBorders(toolingRef.reference).borders;
          else {
            if (line.machine.clampingForceKn == null)
              return {
                dieTooling: null,
                warnings: ['Die tooling not costed: press force not known.'],
              };
            const b = pressDieBorders(toolingRef.reference, line.machine.clampingForceKn);
            if ('reason' in b)
              return {
                dieTooling: null,
                warnings: [`Die tooling not costed: ${b.reason}`],
              };
            borders = b.borders;
          }
          return {
            dieTooling: computeDieTooling({
              reference: toolingRef.reference,
              calculators: castingCalcs,
              borders,
              pressForceKn: gravity ? null : line.machine.clampingForceKn,
              cavities: line.cavities,
              footprintMm,
              pullExtentMm: (summary.castingPullExtentMm as number | null) ?? null,
              projectedAreaMm2: geometry.projectedAreaMm2 ?? 0,
              surfaceAreaMm2: ((item.surfaceArea ?? 0) as number) || null,
              featureCount,
              slideCount: count('castingSlideBundleCount'),
              slideWidthsMm: (
                (fg?.feature_graph_v2?.features ?? []) as Array<{
                  feature_type?: string;
                  occurrences?: Array<{ extent_mm?: unknown }>;
                }>
              )
                .filter((f) => f.feature_type === 'SlideBundle')
                .flatMap((f) => f.occurrences ?? [])
                .map((o) =>
                  typeof o.extent_mm === 'number' && o.extent_mm > 0 ? o.extent_mm : null,
                ),
              materialType: castingAlloy?.materialType ?? null,
              annualVolume: annualVolume ?? null,
              productionLifeYears: productionLifeYears ?? null,
              location,
            }),
            warnings: [],
          };
        };

        const cavityCountOverride = resolveScenarioCavityCount(item.scenarioOverrides);
        const rawCores = summary.castingCores as unknown;
        const measuredCores: CastingCore[] | null = Array.isArray(rawCores)
          ? rawCores.map((c: any) => ({
              volumeMm3: Number(c.volume_mm3),
              boxMm: [Number(c.box_mm[0]), Number(c.box_mm[1]), Number(c.box_mm[2])] as [
                number,
                number,
                number,
              ],
              areaMm2: Number(c.area_mm2),
            }))
          : null;
        const priceDieCastRoute = async (processName: string) => {
          const line =
            processName === GDC_PROCESS
              ? computeGdc({
                  reference: refSet.reference,
                  referenceMissing: refSet.missing,
                  calculators: castingCalcs,
                  material: castingAlloy,
                  materialGrade: grade,
                  geometry,
                  machines: local(gdcMachines),
                  batchSize,
                  cavityCountOverride,
                  coreCount: measuredCores?.length ?? null,
                  costContext: zeroCtx,
                })
              : computeHpdc({
                  reference: refSet.reference,
                  referenceMissing: refSet.missing,
                  calculators: castingCalcs,
                  material: castingAlloy,
                  materialGrade: grade,
                  geometry,
                  machines: local(hpdcMachines),
                  batchSize,
                  cavityCountOverride,
                  costContext: zeroCtx,
                });
          const m = await priceMachiningAfter(processName);
          const opWarnings = await attachCatalogOperations(
            line.processLines[0],
            processName,
            m.need,
          );
          const t = dieToolingFor(line);
          const wall = refSet.reference
            ? wallFeasibility(
                refSet.reference,
                processName,
                castingAlloy?.materialType ?? null,
                geometry.wallNominalMm,
                geometry.wallMaxMm,
              )
            : { feasible: null, detail: 'die casting reference data not staged' };
          let cores: CoreRouteResult | null = null;
          const coreWarnings: string[] = [];
          if (processName === GDC_PROCESS && measuredCores && measuredCores.length > 0) {
            if (!coreRef.reference)
              coreWarnings.push(
                `Sand cores not costed: reference data missing (${coreRef.missing.join(', ')}).`,
              );
            else {
              cores = priceCoreRoute({
                reference: coreRef.reference,
                calculators: castingCalcs,
                cores: measuredCores,
                coremakers: local(coremakers),
                coaters: local(coaters),
                airDryers: local(airDryers),
                ovens: local(ovens),
                batchSize,
                usdToLocal,
                annualVolume: annualVolume ?? null,
                productionLifeYears: productionLifeYears ?? null,
                costContext: zeroCtx,
              });
            }
          }
          const ductile = melters.find((mm) => mm.name === 'Induction - DI');
          const ductileRaw = ductile?.specs['conversion_cost_usd_per_kg'];
          const ductileUsd =
            ductileRaw != null && ductileRaw !== '' && Number.isFinite(Number(ductileRaw))
              ? Number(ductileRaw)
              : null;
          const melt = meltingLine({
            furnaces: furnaces,
            calculators: castingCalcs,
            ductileIron:
              ductile && ductileUsd != null
                ? {
                    id: ductile.id,
                    name: ductile.name,
                    costPerKg: ductileUsd * usdToLocal,
                  }
                : null,
            regionConvFactor: refSet.reference?.variables.regionConvFactor ?? NaN,
            furnaceCapacitySafetyFactor:
              refSet.reference?.variables.furnaceCapacitySafetyFactor ?? NaN,
            shotVolumeMm3: line.shotVolumeMm3,
            shotVolumeRun: line.shotVolumeRun,
            cavities: line.cavities?.count ?? null,
            cavitiesRef: line.cavities?.ref ?? null,
            alloy: castingAlloy,
            densityKgM3: castingAlloy?.densityKgM3 ?? null,
            injectionTempC: castingAlloy?.injectionTempC ?? null,
            batchSize,
            processGroup: 'Die Casting',
            machineClass: 'die_casting_melting',
          });
          const grinding = grindingFor(processName);
          return {
            processName,
            line,
            secondaryMachining: m.secondaryMachining,
            dieTooling: t.dieTooling,
            cores,
            wall,
            melting: melt.line,
            meltedKg: melt.meltedKg,
            grinding: grinding.line,
            warnings: [
              ...m.warnings,
              ...opWarnings,
              ...t.warnings,
              ...coreWarnings,
              ...melt.warnings,
              ...grinding.warnings,
            ],
          };
        };
        const routes = await Promise.all(
          [HPDC_PROCESS, GDC_PROCESS].map(priceDieCastRoute),
        );
        const options: DieCastingProcessOptionDto[] = routes.map((r) => {
          const castLine = r.line.processLines[0];
          const costed = !!castLine && !castLine.physicsGap;
          const s = buildCastingCostSummary({
            family,
            process: castingProcess,
            hpdc: r.line,
            materialGrade: grade,
            materialCostPerKg,
            materialDensityKgM3,
            materialSource,
            partVolumeMm3: (item.volume ?? 0) as number,
            batchSize,
            warnings: [],
            ratesSource: RATES_SOURCE_LABEL,
            secondaryMachining: r.secondaryMachining,
            finishing: finishing
              ? { ...finishing, melting: r.melting, grinding: r.grinding }
              : finishing,
            dieTooling: r.dieTooling,
            cores: r.cores,
            calculators: castingCalcs,
            alloy: alloyRef,
            meltedKg: r.meltedKg,
          });
          const pieceCost = costed ? s.totalCost : null;
          const coreboxPerPart = r.cores ? (r.cores.corebox?.perPartUsd ?? null) : 0;
          const toolingPerPart =
            r.dieTooling?.perPartUsd != null && coreboxPerPart != null
              ? (r.dieTooling.perPartUsd + coreboxPerPart) * usdToLocal
              : null;
          const feasible = !costed ? false : r.wall.feasible;
          return {
            process: r.processName,
            feasible,
            detail: !costed
              ? castLine?.physicsGap?.gapType === 'missing_lookup'
                ? castLine.physicsGap.requiredAction
                : ((castLine?.physicsGap as { reason?: string } | undefined)?.reason ??
                  'casting line not costed')
              : r.wall.detail,
            pieceCost: pieceCost != null ? Math.round(pieceCost * 100) / 100 : null,
            toolingPerPart:
              toolingPerPart != null ? Math.round(toolingPerPart * 10000) / 10000 : null,
            total: null,
          };
        });
        processChoice = chooseDieCastingProcess(
          options,
          forceDieCastingProcess ??
            resolveScenarioDieCastingProcess(item.scenarioOverrides, [
              HPDC_PROCESS,
              GDC_PROCESS,
            ]),
        );
        const chosen = routes.find((r) => r.processName === processChoice!.chosen)!;
        const other = options.find((o) => o.process !== chosen.processName)!;
        castingWarnings.push(
          processChoice.chosenBy === 'user'
            ? `${chosen.processName} set in the Cost Guide.`
            : processChoice.chosenBy === 'auto'
              ? `${chosen.processName} chosen: cheapest feasible die-casting process (piece cost + die tooling per part).${other.feasible === false ? ` ${other.process} not feasible: ${other.detail}` : ''}`
              : `No die-casting process is feasible for this part: ${options.map((o) => `${o.process}: ${o.detail}`).join('; ')}`,
        );
        if (processChoice.basis === 'piece_only')
          castingWarnings.push(
            'Die tooling per part is not amortised for every die-casting process (annual volume / production life not set, or a die not priced), so HPDC and GDC are compared on piece cost alone.',
          );
        route = {
          line: chosen.line,
          secondaryMachining: chosen.secondaryMachining,
          dieTooling: chosen.dieTooling,
          cores: chosen.cores,
          warnings: chosen.warnings,
        };
        if (finishing)
          finishing = {
            ...finishing,
            melting: chosen.melting,
            grinding: chosen.grinding,
          };
        metal = {
          calculators: castingCalcs,
          alloy: alloyRef,
          meltedKg: chosen.meltedKg,
          calculatorRuns: t.forceRun ? { 'Trim Force': t.forceRun } : {},
        };
      } else if (castingProcess === 'sand_casting') {
        const m = await priceMachiningAfter(undefined);
        const bbox = [
          (item as any).maxLength,
          (item as any).maxWidth,
          (item as any).maxHeight,
        ].map((v) => Number(v ?? 0));
        const sandInput: Parameters<SandCostService['price']>[0] = {
          client,
          accessToken,
          location,
          grade,
          bomItemId: id,
          sourcePath: castingSourcePath({
            file_3d_path: (item as any).file3dPath ?? (item as any).file_3d_path,
            file_step_path: (item as any).fileStepPath ?? (item as any).file_step_path,
          }),
          stableFaceIds:
            (fg?.feature_graph_v2?.metadata?.stable_face_ids as
              Record<string, string> | undefined) ?? null,
          measurements: {
            volumeMm3: ((item.volume ?? 0) as number) || null,
            surfaceAreaMm2:
              Number((item as any).surfaceArea ?? (item as any).surface_area ?? 0) ||
              null,
            bboxMm: bbox,
            footprintMm,
            drawDepthMm: Number(summary.castingPullExtentMm ?? 0) || null,
            wallNominalMm: geometry.wallNominalMm,
            partingPerimeterMm:
              (summary.castingPartingPerimeterMm as number | null) ?? null,
            rawCores: summary.castingCores as unknown,
          },
          overrides: item.scenarioOverrides,
          batchSize,
          annualVolume: annualVolume ?? null,
          productionLifeYears: productionLifeYears ?? null,
          usdToLocal,
          costContext: zeroCtx,
          toUsd: (value, currency) => {
            try {
              return value * rates.convertStrict(currency, 'USD');
            } catch {
              return null;
            }
          },
        };
        sandResult = await this.sandCostService.price(sandInput);
        const allowanceWarnings: string[] = [];
        route = {
          line: null,
          secondaryMachining: m.secondaryMachining,
          dieTooling: null,
          cores: null,
          warnings: [...m.warnings, ...sandResult.warnings],
        };
        if (this.machiningAllowance) {
          const rmag = item.scenarioOverrides?.['machiningAllowanceRmag'];
          const allowance = await this.machiningAllowance.resolve({
            bomItemId: id,
            accessToken,
            need: m.need,
            largestDimensionMm: Math.max(...bbox) || null,
            materialFamily:
              (await this.sandCostService.getMaterial(client, grade))?.materialType ??
              null,
            mouldingMethod: mouldingMethodOf(sandResult.route?.mouldingProcess),
            rmag: typeof rmag === 'string' && /^[A-K]$/.test(rmag) ? rmag : null,
          });
          machiningAllowance = allowance.result;
          route.warnings.push(...allowance.warnings);
          allowanceWarnings.push(...allowance.warnings);
        }
        if (derivedBlank) {
          const extra = allowanceVolume(machiningAllowance, fg);
          derivedBlank.allowanceVolumeMm3 = extra.volumeMm3;
          derivedBlank.allowanceNotes = extra.notes;
          {
            const held = asPrimaryFaceIds(m.need.result);
            derivedBlank.asSuppliedFaceIds = held.faceIds;
            derivedBlank.asSuppliedFeatures = held.count;
          }
          if (extra.volumeMm3 > 0) {
            sandResult = await this.sandCostService.price({
              ...sandInput,
              measurements: {
                ...sandInput.measurements,
                volumeMm3: (sandInput.measurements.volumeMm3 ?? 0) + extra.volumeMm3,
              },
            });
            route = {
              line: null,
              secondaryMachining: m.secondaryMachining,
              dieTooling: null,
              cores: null,
              warnings: [...m.warnings, ...sandResult.warnings, ...allowanceWarnings],
            };
          }
        }
      } else {
        const m = await priceMachiningAfter(undefined);
        if (this.investmentCostService)
          investmentResult = await this.investmentCostService.price({
            client,
            accessToken,
            location,
            grade,
            measurements: {
              volumeMm3: ((item.volume ?? 0) as number) || null,
              surfaceAreaMm2:
                Number((item as any).surfaceArea ?? (item as any).surface_area ?? 0) ||
                null,
              bboxMm: [
                (item as any).maxLength,
                (item as any).maxWidth,
                (item as any).maxHeight,
              ].map((v) => Number(v ?? 0)),
              wallMaxMm: geometry.wallMaxMm,
              wallNominalMm: geometry.wallNominalMm,
              slides: count('castingSlideBundleCount'),
            },
            overrides: item.scenarioOverrides,
            batchSize,
            annualVolume: annualVolume ?? null,
            productionLifeYears: productionLifeYears ?? null,
            usdToLocal,
            costContext: zeroCtx,
            toUsd: (value, currency) => {
              try {
                return value * rates.convertStrict(currency, 'USD');
              } catch {
                return null;
              }
            },
          });
        route = {
          line: null,
          secondaryMachining: m.secondaryMachining,
          dieTooling: null,
          cores: null,
          warnings: [...m.warnings, ...(investmentResult?.warnings ?? [])],
        };
      }

      const castingResult = {
        ...buildCastingCostSummary({
          family,
          process: castingProcess,
          hpdc: route.line,
          materialGrade: grade,
          materialCostPerKg,
          materialDensityKgM3,
          materialSource,
          partVolumeMm3: (item.volume ?? 0) as number,
          batchSize,
          warnings: [...castingWarnings, ...route.warnings],
          ratesSource: RATES_SOURCE_LABEL,
          secondaryMachining: route.secondaryMachining,
          finishing,
          dieTooling: route.dieTooling,
          cores: route.cores,
          processChoice,
          sand: sandResult,
          investment: investmentResult,
          ...(metal
            ? {
                calculators: metal.calculators,
                alloy: metal.alloy,
                meltedKg: metal.meltedKg,
                calculatorRuns: metal.calculatorRuns,
              }
            : {}),
        }),
        ...currencyMeta,
        drawingCadConsistency,
        ...(machiningAllowance ? { machiningAllowance } : {}),
      };
      if (sandResult && this.sandCatalogOperations) {
        const v2 = (
          (fg?.feature_graph_v2?.features ?? []) as Array<{
            id?: string;
            feature_type?: string;
            diameter_mm?: number | null;
          }>
        )
          .filter((x) => typeof x.id === 'string' && typeof x.feature_type === 'string')
          .map((x) => ({
            id: x.id!,
            type: x.feature_type!,
            core: null,
            diameterMm: x.diameter_mm ?? null,
          }));
        castingResult.warnings.push(
          ...(await this.sandCatalogOperations.attach({
            lines: castingResult.processLines,
            features: sandResult.analysisFeatures ?? v2,
            coresLinked: !!sandResult.analysisFeatures,
            accessToken,
          })),
        );
      }
      this.overrides.applyCostOverrides(castingResult, costOverrides);
      if (costOverrides.size > 0)
        castingResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(castingResult.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          castingResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'plastic_molded') {
      const selectedImCandidate =
        mhrRates.injectionMolding.selection?.balanced?.candidate;
      const pressRecord = selectedImCandidate?.machineId
        ? ((
            await this.plasticReferenceService.getPressRecords(
              this.databaseService.getClient(accessToken),
              [selectedImCandidate.machineId],
            )
          ).get(selectedImCandidate.machineId) ?? null)
        : null;
      const activePlasticRef = await this.plasticReferenceService.getReference();
      const moldingFacts = {
        calculators:
          await this.calculatorCatalogService.loadPlasticMoldingCalculators(accessToken),
        calculatorOverrides: overridesByCalculator(
          await CalculatorFieldOverridesService.rows(
            this.databaseService.getClient(accessToken),
            id,
          ),
        ),
        family,
        location,
        batchSize,
        annualVolume,
        productionLifeYears,
        plasticReference: {
          plasticReference: activePlasticRef.reference,
          plasticReferenceMissing: activePlasticRef.missing,
        },
        electricity: electricityUsd(
          await loadLocationElectricity(
            this.databaseService.getClient(accessToken),
            location,
          ),
          location,
          (value: number, currency: string) => {
            try {
              return value * rates.convertStrict(currency, 'USD');
            } catch {
              return null;
            }
          },
        ),
        currencySymbol: locInfo.symbol,
        usdToLocal: locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code),
        deburrRate: mhrRates.deburring,
        inspectionRate: mhrRates.inspection,
        cavityCountOverride: resolveScenarioCavityCount(item.scenarioOverrides),
      };
      const imInput: InjectionMoldingCostInput = {
        ...buildMoldingCommonInput({
          ...moldingFacts,
          item,
          summary,
          cadFaceCount: cadFaceCount((item as { featureGraph?: unknown }).featureGraph),
          grade,
          material: moldingMaterialOf(resolvedMaterial),
        }),
        mhrRate: mhrRates.injectionMolding,
        machineClampTonnes: selectedImCandidate?.capability?.maxTonnage ?? null,
        machineShotCapacityG: selectedImCandidate?.capability?.shotCapacityGrams ?? null,
        pressTiming: pressRecord,
        goodPartYield: pressRecord?.goodPartYield ?? null,
      };
      const insertMolding = isInsertMolding(item);
      const multiShot = isMultiShot(item);
      const shotInputOf = async (
        shotItem: BOMItemResponseDto,
        shotGrade: string | null,
      ): Promise<InjectionMoldingCostInput> => {
        const m = await this.resolveMaterialForFamily({
          accessToken,
          grade: shotGrade,
          family,
          materialCol: locInfo.materialCol,
          rates,
          locCurrencyCode: locInfo.code,
          location,
          stockForm: null,
          warnings: materialWarnings,
        });
        const shotFg = (
          shotItem as { featureGraph?: { summary?: Record<string, unknown> } }
        ).featureGraph;
        return {
          ...imInput,
          ...buildMoldingCommonInput({
            ...moldingFacts,
            item: shotItem,
            summary: (shotFg?.summary ?? summary) as typeof summary,
            cadFaceCount: cadFaceCount(shotFg) ?? imInput.cadFaceCount ?? null,
            grade: shotGrade,
            material: moldingMaterialOf(m),
          }),
        };
      };
      const moldingResult = insertMolding
        ? {
            ...(await this.priceInsertMolding({
              id,
              item,
              imInput,
              mhrRates,
              accessToken,
              location,
              batchSize,
              forceRoute: forceDieCastingProcess,
            })),
            ...currencyMeta,
          }
        : multiShot
          ? {
              ...(await this.priceMultiShot({
                id,
                item,
                grade,
                imInput,
                shotInputOf,
                accessToken,
                location,
                batchSize,
                forceRoute: forceDieCastingProcess,
              })),
              ...currencyMeta,
            }
          : null;
      const plain =
        insertMolding || multiShot
          ? null
          : await this.moldOnPresses({
              imInput,
              selection: mhrRates.injectionMolding.selection,
              item,
              grade,
              material: resolvedMaterial,
              reference: activePlasticRef.reference,
              location,
              accessToken,
            });
      const imResult = moldingResult ?? { ...plain!.result, ...currencyMeta };
      if (plain) imResult.driverImpacts = driverImpacts(plain.costedInput, imResult);
      imResult.warnings.push(...materialWarnings);
      const appliedOther =
        insertMolding || multiShot
          ? null
          : await this.appliedOtherMoldingRouteId(id, accessToken);
      if (appliedOther) {
        const comparison = await this.plasticRouteComparison.compare({
          item,
          summary,
          grade,
          mhrRates,
          rates,
          location,
          batchSize,
          annualVolume,
          productionLifeYears,
          accessToken,
          locationInfo: locInfo,
          comparisonWarnings: [],
          material: resolvedMaterial,
        });
        projectMoldingRoute(
          imResult,
          comparison.routes.find((r) => r.routeId === appliedOther),
          appliedOther,
        );
      }
      const catalogOps = await this.plasticCatalogOperations.attach({
        lines: imResult.processLines,
        graph: (summary.plasticFeatureGraph ?? null) as PlasticFeatureGraph | null,
        rules: activePlasticRef.reference?.featureRules ?? null,
        family,
        accessToken,
      });
      imResult.warnings.push(...catalogOps.warnings);
      imResult.featureRecognition = catalogOps.featureRecognition;
      imResult.drawingCadConsistency = drawingCadConsistency;

      this.attachMachineSelections(
        imResult.processLines,
        plain?.selection
          ? {
              ...mhrRates,
              injectionMolding: {
                ...mhrRates.injectionMolding,
                selection: plain.selection,
              },
            }
          : mhrRates,
      );
      this.rates.appendRateWarnings(imResult, location);
      this.overrides.applyCostOverrides(imResult, costOverrides);
      if (costOverrides.size > 0)
        imResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(
          JSON.stringify(imResult.processLines),
        ) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          imResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        resolvedInputs: costingInputs,
      };
    }

    let smLaserPowerW: number | null = (
      mhrRates.laser.selection?.balanced?.candidate as any
    )?.capability?.powerKw
      ? (mhrRates.laser.selection!.balanced.candidate as any).capability.powerKw * 1000
      : null;
    let smLaserMachineName: string | null =
      (mhrRates.laser.selection?.balanced?.candidate as any)?.machineName ??
      mhrRates.laser.machineName ??
      null;
    let smLaserPowerEstimated =
      (mhrRates.laser.selection?.balanced?.candidate as any)?.capabilitySource === 'seed';
    let smLaserTechnology: 'fiber' | 'co2' =
      mhrRates.laser.machineClass === 'co2_laser' ? 'co2' : 'fiber';
    try {
      const client = this.databaseService.getClient(accessToken);
      const { data: savedLaserRow } = await client
        .from('process_cost_records')
        .select('machine_name, mhr_id')
        .eq('bom_item_id', id)
        .eq('is_active', true)
        .ilike('operation', '%laser%')
        .limit(1)
        .maybeSingle();
      if (savedLaserRow?.mhr_id) {
        const { data: savedMachine } = await client
          .from('mhr_records')
          .select('power_kw, machine_class, capability_source')
          .eq('id', savedLaserRow.mhr_id)
          .maybeSingle();
        const savedPowerKw =
          savedMachine?.power_kw != null ? Number(savedMachine.power_kw) : null;
        if (savedPowerKw && savedPowerKw > 0) {
          smLaserPowerW = savedPowerKw * 1000;
          smLaserMachineName = savedLaserRow.machine_name ?? smLaserMachineName;
          smLaserPowerEstimated = (savedMachine as any)?.capability_source === 'seed';
        }
        if (
          savedMachine?.machine_class === 'co2_laser' ||
          savedMachine?.machine_class === 'fiber_laser'
        ) {
          smLaserTechnology =
            savedMachine.machine_class === 'co2_laser' ? 'co2' : 'fiber';
        }
      }
    } catch {
      // No saved row yet (first-time costing), or the machine lookup failed
      // — keep whatever the class-wide candidate above already resolved.
    }
    if (smLaserPowerW == null) {
      materialWarnings.push(
        `MISSING_MACHINE_DATA: real laser power not on file for ` +
          `${smLaserMachineName ? `"${smLaserMachineName}"` : 'the selected laser'} — ` +
          `add a verified power_kw to this machine's mhr_records row to resolve Laser Cut cycle time.`,
      );
    } else if (smLaserPowerEstimated) {
      materialWarnings.push(
        `ESTIMATED (not verified): ${smLaserMachineName ?? 'the selected laser'}'s power ` +
          `(${smLaserPowerW}W) is a disclosed engineering estimate from documented model specs, ` +
          `not a nameplate/PO reading of this specific unit — verify before finalizing this quote.`,
      );
    }

    const smShearStrengthMpa = shearStrengthMpa;
    const smUtsMpa = utsMpa;

    const smScrapPricePerKg = await this.sheetScrapPricePerKg(grade, locInfo.code, rates);

    const smComplexityRaw = ((item as any).complexity ??
      fg?.summary?.complexity ??
      'medium') as string;
    const smComplexity: 'simple' | 'medium' | 'complex' =
      smComplexityRaw === 'simple'
        ? 'simple'
        : smComplexityRaw === 'complex'
          ? 'complex'
          : 'medium';
    const lookupComplexity: 'simple' | 'inter' | 'complex' =
      smComplexity === 'simple'
        ? 'simple'
        : smComplexity === 'complex'
          ? 'complex'
          : 'inter';
    const strokeComplexity: 'simple' | 'complex' =
      smComplexity === 'complex' ? 'complex' : 'simple';

    const smRealBendLengths = realBendLengthsMm(fg);
    const smBendLength =
      smRealBendLengths.length > 0
        ? Math.max(...smRealBendLengths)
        : bendCount > 0
          ? (((item as any).maxLength ?? 200) as number)
          : 200;
    // falls through to "no requirement known" rather than fabricating one.
    const smRequiredTonnage =
      bendCount > 0
        ? Math.ceil(recommendedBendTonnage(smUtsMpa, sheetThicknessMm, smBendLength) ?? 0)
        : 0;
    const smStrokeTonnage = this.rates.resolveStrokeLookupTonnage(
      smRequiredTonnage,
      mhrRates.pressBrake,
    );

    const [
      smLaserParams,
      smHandlingResult,
      smBrakeSetupResult,
      smStrokeResult,
      smSamplingResult,
      smInspectionResult,
      smOpSetupTimesResult,
      smInspectionOperationDefaults,
      smInspectionRules,
    ] = await Promise.all([
      smLaserPowerW != null
        ? this.smLookup.getLaserParams(
            grade,
            sheetThicknessMm,
            smLaserPowerW,
            smLaserTechnology,
          )
        : Promise.resolve({
            cuttingSpeedMPerMin: 0,
            pierceTimeMin: 0,
            kerfMm: 0,
            dataFound: false,
          }),
      this.smLookup.getHandlingTime(
        ((flatPatternAreaMm2 * sheetThicknessMm) / 1e9) * materialDensityKgM3 * 1.05,
      ),
      this.smLookup.getToolSetupTime('brake', Math.min(smBendLength, 500)),
      bendCount > 0
        ? this.smLookup.getManualStrokeTimeForPressBrake(
            sheetThicknessMm,
            smStrokeTonnage,
            strokeComplexity,
            mhrRates.pressBrake.machineName,
          )
        : Promise.resolve({
            secondsPerBend: 0,
            dataFound: true,
            resolution: {
              table: 'sm_lookup_manual_stroke',
              policy: 'EXACT_MATCH' as const,
              queryParams: [],
              matchedRow: null,
              nearestRows: [],
            },
            roundedFromTonnage: null as number | null,
          }),
      this.smLookup.getSamplingRate(batchSize),
      this.smLookup.getInspectionTime(lookupComplexity),
      this.smLookup.getOpSetupTimes(),
      this.smLookup.getInspectionOperationDefaults(),
      this.inspectionKnowledge.getInspectionRules(accessToken),
    ]);
    const smHandlingMin = smHandlingResult.minutes;
    const smBrakeSetupMin = smBrakeSetupResult.minutes;
    const smSamplingRate = smSamplingResult.rate;
    const smInspectionMin = smInspectionResult.minutes;
    const smOpSetupMinByOp = {
      tapping: this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'tapping').minutes,
      counterbore: this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'counterbore')
        .minutes,
      countersink: this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'countersink')
        .minutes,
      pem_insertion: this.smLookup.resolveOpSetupMin(
        smOpSetupTimesResult,
        'pem_insertion',
      ).minutes,
      burring: this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'burring').minutes,
      ream: this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'ream').minutes,
    };
    for (const op of [
      'tapping',
      'counterbore',
      'countersink',
      'pem_insertion',
      'burring',
      'ream',
    ] as const) {
      if (!smOpSetupTimesResult.dataFound.has(op)) {
        materialWarnings.push(
          `Setup time for '${op}' from fallback — seed sm_lookup_op_setup_time for this operation.`,
        );
      }
    }
    const smLaserCalc =
      cutLengthMm > 0 || pierceCount > 0
        ? await this.resolvePhysicsQuantity(accessToken, {
            machineClass: smLaserTechnology === 'co2' ? 'co2_laser' : 'fiber_laser',
            process: 'Laser Cutting',
            targetFieldNames: ['Total Time'],
            seedScope: {
              'Cutting Length': cutLengthMm,
              'No Of Starts': pierceCount,
              ...(smLaserParams.dataFound
                ? {
                    'Cutting Speed': smLaserParams.cuttingSpeedMPerMin,
                    'Piercing Time Per Start': smLaserParams.pierceTimeMin,
                  }
                : {}),
            },
            seedProvenance: {
              'Cutting Length': 'CAD feature extraction — total cut path length',
              'No Of Starts': 'CAD feature extraction — pierce/start count',
              'Cutting Speed':
                `sm_lookup_laser_cut (laser_technology=${smLaserTechnology}) — ${grade || 'material'}, ${sheetThicknessMm}mm sheet` +
                (smLaserPowerEstimated
                  ? ` at an ESTIMATED (not verified) machine power`
                  : ''),
              'Piercing Time Per Start': `sm_lookup_laser_cut (laser_technology=${smLaserTechnology}) — same row as Cutting Speed`,
            },
            seedRefs: laserCutSeedRefs(smLaserParams),
            lookupTableByField: {
              'Cutting Speed': 'sm_lookup_laser_cut',
              'Piercing Time Per Start': 'sm_lookup_laser_cut',
            },
            ...(smLaserPowerW == null
              ? {
                  lookupResolutions: {
                    'Cutting Speed': {
                      table: 'sm_lookup_laser_cut',
                      policy: await this.smLookup.resolveLookupPolicy(
                        'sm_lookup_laser_cut',
                        'INTERPOLATE',
                      ),
                      queryParams: [
                        {
                          column: 'laser_power_w',
                          value: `unknown — ${smLaserMachineName ?? 'the selected laser'} has no verified power_kw on file (never inferred from its name)`,
                        },
                      ],
                      matchedRow: null,
                      nearestRows: [],
                    },
                  },
                }
              : {}),
          })
        : this.emptyPhysicsResult(['Total Time']);
    const smLaserCycleTimeSec = smLaserCalc.outputs['Total Time'];

    const smBendCalc =
      bendCount > 0
        ? await this.resolvePhysicsQuantity(accessToken, {
            machineClass: 'press_brake',
            process: 'Press Brake',
            targetFieldNames: ['Cycle Time', 'Setup Time'],
            seedScope: {
              Thickness: sheetThicknessMm,
              'Bending Line Length': smBendLength,
              'Shoulder Width': bendShoulderWidthMm(sheetThicknessMm),
              ...(smUtsMpa != null ? { UTS: smUtsMpa } : {}),
              'No Of Bends': bendCount,
              ...(smStrokeResult.dataFound
                ? { 'Time Per Stroke': smStrokeResult.secondsPerBend }
                : {}),
              ...(smHandlingResult.dataFound
                ? { 'Sheet Loading Time': smHandlingMin }
                : {}),
              ...(smBrakeSetupResult.dataFound
                ? { 'Tool Loading Time': smBrakeSetupMin }
                : {}),
              'Lot Size': batchSize,
            },
            seedProvenance: {
              Thickness: 'BOM sheet thickness',
              'Bending Line Length':
                smRealBendLengths.length > 0
                  ? `CAD feature extraction — longest of ${smRealBendLengths.length} bend lines`
                  : (item as any).maxLength != null
                    ? 'CAD/BOM part geometry — max length (flat-pattern proxy: no per-bend lengths in this analysis)'
                    : 'Default (200mm, no CAD length available)',
              'Shoulder Width': `8 × sheet thickness: ${BEND_SHOULDER_RULE_SOURCE}`,
              UTS: 'raw_materials — material grade Ultimate Tensile Strength (verified DB value, or an approved material-family default; omitted when neither is available)',
              'No Of Bends': 'CAD/drawing feature extraction — bend count',
              'Time Per Stroke': this.rates.describeStrokeTimeProvenance(
                sheetThicknessMm,
                strokeComplexity,
                smStrokeResult.resolution,
                smStrokeResult.roundedFromTonnage,
              ),
              'Sheet Loading Time': 'sm_lookup_handling_time — part weight estimate',
              'Tool Loading Time': 'sm_lookup_tool_setup — brake tool length',
              'Lot Size': 'Batch Size entered on this process cost form',
            },
            lookupTableByField: {
              'Time Per Stroke': 'sm_lookup_manual_stroke',
              'Sheet Loading Time': 'sm_lookup_handling_time',
              'Tool Loading Time': 'sm_lookup_tool_setup',
            },
            lookupResolutions: {
              'Time Per Stroke': smStrokeResult.resolution,
            },
            seedRefs: pressBrakeSeedRefs({
              stroke: smStrokeResult,
              handling: smHandlingResult,
              toolSetup: smBrakeSetupResult,
              material: materialRecord,
              utsFromRecord: utsSource === 'db',
              machineName: mhrRates.pressBrake.machineName,
              uts: { mpa: smUtsMpa, grade },
              thickness: {
                mm: sheetThicknessMm,
                ref: sheetThicknessRef({
                  scenarioOverrides: item.scenarioOverrides,
                  detectedMm: summary.sheetThicknessMm,
                  bomMm: item.sheetThicknessMm,
                }),
              },
            }),
          })
        : this.emptyPhysicsResult(['Cycle Time', 'Setup Time']);
    const smBendCycleTimeSec = smBendCalc.outputs['Cycle Time'];
    const smBendSetupTimeMin = smBendCalc.outputs['Setup Time'];

    if (!smHandlingResult.dataFound) {
      materialWarnings.push(
        'Material handling time from fallback — seed sm_lookup_handling_time for accurate estimates.',
      );
    }
    if (!smBrakeSetupResult.dataFound) {
      materialWarnings.push(
        'Press brake tool setup time from fallback — seed sm_lookup_tool_setup for accurate estimates.',
      );
    }
    if (bendCount > 0 && !smStrokeResult.dataFound) {
      materialWarnings.push(
        'Press brake stroke time from fallback — seed sm_lookup_manual_stroke for accurate cycle times.',
      );
    }
    if (!smSamplingResult.dataFound) {
      materialWarnings.push(
        'No sampling plan on file for this batch size — inspection sampling is unresolved and adds no cost. ' +
          'Seed sm_lookup_sampling_plan for this batch size to quote it.',
      );
    }
    if (!smInspectionResult.dataFound) {
      materialWarnings.push(
        'Per-piece inspection time from fallback — seed sm_lookup_inspection_time for this complexity tier.',
      );
    }

    const smTappingCalc = await this.resolveTappingCycleTimeSec(
      accessToken,
      threads,
      sheetThicknessMm,
      grade,
    );

    const smDeburrCalc = await this.resolveDeburrCalc(accessToken, mhrRates.deburring);
    const smDeburrCycleTimeSec = smDeburrCalc.outputs['Total Time'];

    const smTightTolerance = ((item as any).tightestToleranceMm ?? null) as number | null;
    const smHoleDiameters = (fg?.summary?.holeDiameters ?? []) as number[];
    const smSecondary = await this.resolveSecondaryHoleOperationInputs(accessToken, {
      summary,
      sheetThicknessMm,
      materialGrade: grade,
      threads,
      utsMpa: smUtsMpa,
      strokeComplexity,
      holeFormingRate: mhrRates.holeForming,
      holeDiametersMm: smHoleDiameters,
      holeCount,
      tightestToleranceMm: smTightTolerance,
      thicknessRef: sheetThicknessRef({
        scenarioOverrides: item.scenarioOverrides,
        detectedMm: summary.sheetThicknessMm,
        bomMm: item.sheetThicknessMm,
      }),
      utsRef: utsRef({
        material: materialRecord,
        fromRecord: utsSource === 'db',
        mpa: smUtsMpa,
        grade,
      }),
    });
    materialWarnings.push(...smSecondary.warnings);
    const {
      reamCycleTimeSec: smReamCycleTimeSec,
      reamCalculatorId: smReamCalculatorId,
      reamCalculatorVersion: smReamCalculatorVersion,
      reamGap: smReamGap,
      reamConfidence: smReamConfidence,
      counterboreCount: smCounterboreCount,
      counterboreCalc: smCounterboreCalc,
      countersinkCount: smCountersinkCount,
      countersinkCalc: smCountersinkCalc,
      pemCount: smPemCount,
      pemPartSpecs: smPemPartSpecs,
      pemTotalSec: smPemTotalSec,
      pemCalculatorId: smPemCalculatorId,
      pemCalculatorVersion: smPemCalculatorVersion,
      pemGap: smPemGap,
      pemConfidence: smPemConfidence,
      pemResolved: smPemResolved,
      throughHoleGroups: smThroughHoleGroups,
      extrudedFlangeCount: smExtrudedFlangeCount,
      burringCalc: smBurringCalc,
      burringTotalSec: smBurringTotalSec,
    } = smSecondary;

    const blankLMm = ((item as any).maxLength ?? 0) as number;
    const blankWMm = ((item as any).maxWidth ?? 0) as number;
    const trueFlatLMm = Number((summary as any).flatPatternBoundingLengthMm ?? 0);
    const trueFlatWMm = Number((summary as any).flatPatternBoundingWidthMm ?? 0);
    const flatAreaMethod: unknown = (summary as Record<string, unknown>)
      .flatPatternAreaMethod;
    const nestingDims = resolveNestingDimensions(
      trueFlatLMm,
      trueFlatWMm,
      blankLMm,
      blankWMm,
      flatAreaMethod,
    );
    const { source: nestingDimensionSource, confidence: nestingDimensionConfidence } =
      nestingDims;
    const nestLMm = nestingDims.lengthMm;
    const nestWMm = nestingDims.widthMm;
    const hasValidDimensions =
      nestLMm > 0 && nestWMm > 0 && sheetThicknessMm > 0 && materialDensityKgM3 > 0;
    const smNetWeightCalc = hasValidDimensions
      ? await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'sheet_metal_net_usage',
          process: 'Net Usage',
          targetFieldNames: ['Net Usage'],
          seedScope: {
            'Flat Pattern Area': flatPatternAreaMm2,
            Thickness: sheetThicknessMm,
            'Material Density': materialDensityKgM3,
          },
          seedProvenance: {
            'Flat Pattern Area':
              typeof flatAreaMethod === 'string' && flatAreaMethod.startsWith('drawing_')
                ? 'Flat blank measured from the drawing'
                : 'CAD flat-pattern geometry',
            Thickness: 'Effective CAD thickness (override-aware)',
            'Material Density': 'raw_materials lookup',
          },
          seedRefs: {
            ...materialSeedRefs(materialRecord, { 'Material Density': 'densityKgM3' }),
            Thickness: sheetThicknessRef({
              scenarioOverrides: item.scenarioOverrides,
              detectedMm: summary.sheetThicknessMm,
              bomMm: item.sheetThicknessMm,
            }),
          },
        })
      : null;
    const smNetWeightKg = !hasValidDimensions
      ? 0
      : (smNetWeightCalc?.outputs['Net Usage'] ??
        ((flatPatternAreaMm2 * sheetThicknessMm) / 1e9) * materialDensityKgM3);
    const smPartAllowanceMm = hasValidDimensions
      ? computePartAllowanceMm(
          await this.smLookup.getPartSpacingTable(),
          sheetThicknessMm,
        )
      : null;
    const smNestingSheet = hasValidDimensions
      ? await this.nesting.resolveNestingSheet(mhrRates.fiberLaser?.machineName)
      : null;
    let smNestingResult =
      hasValidDimensions &&
      smNetWeightKg > 0 &&
      smPartAllowanceMm != null &&
      smNestingSheet
        ? computeNesting({
            flatPatternLengthMm: nestLMm,
            flatPatternWidthMm: nestWMm || Math.sqrt(flatPatternAreaMm2),
            thicknessMm: sheetThicknessMm,
            netWeightKg: smNetWeightKg,
            densityKgM3: materialDensityKgM3,
            materialPricePerKg: materialCostPerKg,
            scrapPricePerKg: smScrapPricePerKg,
            quantityRequired: batchSize,
            partAllowanceMm: smPartAllowanceMm,
            sheets: [smNestingSheet],
          })
        : undefined;

    let smNestingMethod: 'true_shape' | 'rectangle_grid_fallback' =
      'rectangle_grid_fallback';
    let smNestingFallbackReason: string | undefined;
    let smCalculatorId: string | undefined;
    let smCalculatorVersion: number | undefined;
    let smCalculationTrace: CalculationTraceStep[] | undefined;
    let smCalculatorConfidence: ConfidenceLevel | undefined;
    if (smNestingResult && !smNestingResult.fitsSheet) {
      smNestingFallbackReason = NestingCostService.PART_TOO_LARGE_FOR_SHEET;
    } else if (hasValidDimensions && smNetWeightKg > 0 && smPartAllowanceMm == null) {
      smNestingFallbackReason = NestingCostService.PART_SPACING_GAP;
    } else if (hasValidDimensions && smNetWeightKg > 0 && !smNestingSheet) {
      smNestingFallbackReason = NestingCostService.NO_SHEET_GAP;
    }
    if (
      hasValidDimensions &&
      smNetWeightKg > 0 &&
      smPartAllowanceMm != null &&
      smNestingSheet
    ) {
      const nestingSheet = smNestingSheet;
      const partAllowanceMm = smPartAllowanceMm;
      const hasQty = typeof batchSize === 'number' && batchSize > 0;
      const trueShapeCalc = await this.resolvePhysicsQuantity(accessToken, {
        machineClass: 'sheet_metal_gross_usage_nesting',
        process: 'Gross Usage',
        targetFieldNames: [
          'Selected Sheet Width',
          'Selected Sheet Length',
          'Parts Per Sheet',
          'Sheet Weight',
          'Gross Weight Per Part',
          'Scrap Weight Per Part',
          'Utilisation',
          ...(hasQty
            ? [
                'Sheets Required',
                'Planned Parts',
                'Excess Positions',
                'Actual Batch Gross Material',
              ]
            : []),
        ],
        seedScope: {
          Thickness: sheetThicknessMm,
          ...(smShearStrengthMpa != null ? { 'Shear Strength': smShearStrengthMpa } : {}),
          'Net Weight Per Part': smNetWeightKg,
          'Material Density': materialDensityKgM3,
          'Edge Allowance': EDGE_ALLOWANCE_MM,
          'Sheet Width': nestingSheet.widthMm,
          'Sheet Length': nestingSheet.lengthMm,
          ...(hasQty ? { 'Batch Quantity': batchSize } : {}),
        },
        seedProvenance: {
          Thickness: 'Effective CAD thickness (override-aware)',
          'Shear Strength': 'raw_materials lookup',
          'Net Weight Per Part': 'Sheet Metal - Net Material Usage calculator',
          'Material Density': 'raw_materials lookup',
          'Edge Allowance':
            'Sheet Metal Calculators default (memory/Sheetmetal/Sheet_Metal_Calculators.md)',
          'Sheet Width': nestingSheet.source,
          'Sheet Length': nestingSheet.source,
          ...(hasQty ? { 'Batch Quantity': 'Order/batch quantity' } : {}),
        },
        seedRefs: {
          ...materialSeedRefs(materialRecord, {
            'Material Density': 'densityKgM3',
            'Shear Strength': 'shearStrengthMpa',
          }),
          Thickness: sheetThicknessRef({
            scenarioOverrides: item.scenarioOverrides,
            detectedMm: summary.sheetThicknessMm,
            bomMm: item.sheetThicknessMm,
          }),
          ...(hasQty
            ? {
                'Batch Quantity': {
                  kind: 'costingInput' as const,
                  field: 'batchSize' as const,
                },
              }
            : {}),
          ...(smNetWeightCalc?.outputs['Net Usage'] != null
            ? {
                'Net Weight Per Part': {
                  kind: 'calculation' as const,
                  name: 'Sheet Metal - Net Material Usage',
                  evidence: 'flat_pattern_area' as const,
                  steps: smNetWeightCalc.trace,
                },
              }
            : {}),
          ...(nestingSheet.fromStandardSheet
            ? {
                'Sheet Width': smVariableRef('standardSheetWidth'),
                'Sheet Length': smVariableRef('standardSheetLength'),
              }
            : {}),
        },
        itemId: item.id,
        userId,
      });

      const trueShape =
        trueShapeCalc.calculatorId === null
          ? await this.nesting.resolveTrueShapeNestCosting(
              item.id,
              summary,
              smNetWeightKg,
              materialDensityKgM3,
              sheetThicknessMm,
              partAllowanceMm,
              EDGE_ALLOWANCE_MM,
              userId,
              accessToken,
              nestingSheet,
              (item.featureGraph as any)?.classification,
            )
          : trueShapeCalc.gap
            ? {
                selection: null as null,
                reason:
                  trueShapeCalc.gap.gapType === 'unsupported_operation'
                    ? trueShapeCalc.gap.reason
                    : `${trueShapeCalc.gap.gapType} — see calculator ${trueShapeCalc.calculatorId}`,
              }
            : {
                selection: {
                  sheetWidthMm: trueShapeCalc.outputs['Selected Sheet Width']!,
                  sheetLengthMm: trueShapeCalc.outputs['Selected Sheet Length']!,
                  partsPerSheet: trueShapeCalc.outputs['Parts Per Sheet']!,
                  sheetWeightKg: trueShapeCalc.outputs['Sheet Weight']!,
                  grossWeightPerPartKg: trueShapeCalc.outputs['Gross Weight Per Part']!,
                  utilisationPct: trueShapeCalc.outputs['Utilisation']!,
                },
              };

      if (trueShapeCalc.calculatorId !== null && !trueShapeCalc.gap) {
        smCalculatorId = trueShapeCalc.calculatorId ?? undefined;
        smCalculatorVersion = trueShapeCalc.calculatorVersion ?? undefined;
        smCalculationTrace = trueShapeCalc.trace;
        smCalculatorConfidence = trueShapeCalc.confidence;
      }

      if (trueShape.selection) {
        const best = trueShape.selection;
        smNestingMethod = 'true_shape';
        const trueScrapWeightPerPartKg = Math.max(
          0,
          best.grossWeightPerPartKg - smNetWeightKg,
        );
        const trueGrossMaterialCost = best.grossWeightPerPartKg * materialCostPerKg;
        const trueScrapRecoveryCost =
          trueScrapWeightPerPartKg * (smScrapPricePerKg ?? 0) * 0.9;
        const trueNetMaterialCost = Math.max(
          0,
          trueGrossMaterialCost - trueScrapRecoveryCost,
        );
        const trueSheetsRequired = hasQty
          ? Math.ceil(batchSize / best.partsPerSheet)
          : undefined;
        materialWarnings.push(
          `Material cost computed from the real flat-pattern silhouette nest (cad-engine), evaluated across ` +
            `all viable standard sheet sizes -- selected ${best.sheetWidthMm}x${best.sheetLengthMm}mm at ` +
            `${best.partsPerSheet} parts/sheet, ${best.utilisationPct}% utilization (net/gross weight).`,
        );
        smNestingResult = smNestingResult
          ? {
              ...smNestingResult,
              sheetWidthMm: best.sheetWidthMm,
              sheetLengthMm: best.sheetLengthMm,
              partsPerSheet: best.partsPerSheet,
              sheetWeightKg: Math.round(best.sheetWeightKg * 1000) / 1000,
              utilisationPct: best.utilisationPct,
              grossWeightPerPartKg: Math.round(best.grossWeightPerPartKg * 1000) / 1000,
              scrapWeightPerPartKg: Math.round(trueScrapWeightPerPartKg * 1000) / 1000,
              grossMaterialCost: Math.round(trueGrossMaterialCost * 100) / 100,
              scrapRecoveryCost: Math.round(trueScrapRecoveryCost * 100) / 100,
              netMaterialCost: Math.round(trueNetMaterialCost * 100) / 100,
              sheetsRequired: trueSheetsRequired,
              plannedParts:
                trueSheetsRequired != null
                  ? best.partsPerSheet * trueSheetsRequired
                  : undefined,
              excessPositions:
                trueSheetsRequired != null
                  ? best.partsPerSheet * trueSheetsRequired - batchSize
                  : undefined,
              actualBatchGrossMaterialKg:
                trueSheetsRequired != null
                  ? Math.round(trueSheetsRequired * best.sheetWeightKg * 1000) / 1000
                  : undefined,
            }
          : undefined;
      } else {
        smNestingFallbackReason = trueShape.reason;
        materialWarnings.push(
          `Material cost computed from rectangle-grid nesting (fallback) -- ${trueShape.reason}.`,
        );
      }
    }

    const smTreatment = null;
    const smSurfaceTreatmentDbRate = null;
    const smProcessIdentities = await this.rates.resolveProcessIdentities(
      accessToken,
      [
        mhrRates.laser.machineClass,
        mhrRates.pressBrake.machineClass,
        mhrRates.deburring.machineClass,
        mhrRates.tapping.machineClass,
        mhrRates.drillPress.machineClass,
        mhrRates.pemPress.machineClass,
        mhrRates.holeForming.machineClass,
        mhrRates.inspection.machineClass,
      ],
      family,
    );

    const smBendRadiiForInspection = (fg?.summary?.bendRadii ?? []) as number[];
    const smInspectionHoles =
      smHoleDiameters.length > 0
        ? smHoleDiameters.map((d) => ({ diameterMm: d }))
        : Array.from({ length: boundedFeatureCount(holeCount) }, () => ({}));
    const smInspectionBends =
      smRealBendLengths.length > 0
        ? smRealBendLengths.map((len, i) => ({
            lengthMm: len,
            radiusMm: smBendRadiiForInspection[i],
          }))
        : Array.from({ length: boundedFeatureCount(bendCount) }, () => ({}));
    const smDrawingIntel = (item.drawingIntelligence ?? null) as Record<
      string,
      any
    > | null;
    const smGdtCallouts = resolveGdtCallouts(fg, item.drawingIntelligence);
    const smCmmRate = await this.rates.resolveCmmSpecificRate(
      accessToken,
      location,
      rates,
      materialWarnings,
    );
    const smGenericInspectionRate = await this.rates.resolveGenericInspectionRate(
      accessToken,
      location,
      rates,
      materialWarnings,
    );

    const smInspectionInput: InspectionInput = {
      holes: smInspectionHoles,
      bends: smInspectionBends,
      sheetThicknessMm,
      hasOverallDimensions:
        blankLMm > 0 && blankWMm > 0 && (((item as any).maxHeight ?? 0) as number) > 0,
      threads,
      generalTolerances: (smDrawingIntel?.general_tolerances ?? null) as string | null,
      toleranceConfidence: Number(smDrawingIntel?.tolerance_confidence ?? 0),
      gdtCallouts: smGdtCallouts,
      inspectionRules: smInspectionRules,
      operationDefaults: smInspectionOperationDefaults,
      inspectionStrategy: 'sampling',
      samplingRate: smSamplingRate,
      batchSize,
      rate: smGenericInspectionRate,
      cmmRate: smCmmRate,
      qaInspectorRatePerHr: mhrRates.qaInspectorRate ?? null,
      processIdentity: smProcessIdentities[mhrRates.inspection.machineClass],
    };
    const smInspectionPlan = planInspection(smInspectionInput);
    const smInspectionCalc = smInspectionPlan.skip
      ? this.emptyPhysicsResult(['Total Time'])
      : await this.resolvePhysicsQuantity(accessToken, {
          machineClass: mhrRates.inspection.machineClass,
          process: 'Inspection',
          targetFieldNames: ['Total Time'],
          seedScope: {
            'Visual Pass Base': smInspectionPlan.visualPassBaseSec,
            'Holes to Inspect': smInspectionPlan.holesToInspect,
            'Hole Check Time': smInspectionPlan.holeCheckSec,
            'Bends to Inspect': smInspectionPlan.bendsToInspect,
            'Bend Check Time': smInspectionPlan.bendCheckSec,
            'Threads to Inspect': smInspectionPlan.threadsToInspect,
            'Thread Gauge Time': smInspectionPlan.threadGaugeSec,
            'Has Thickness Check': smInspectionPlan.hasThicknessCheck ? 1 : 0,
            'Thickness Check Time': smInspectionPlan.thicknessCheckSec,
            'Has Dimension Check': smInspectionPlan.hasDimensionCheck ? 1 : 0,
            'Dimension Check Time': smInspectionPlan.dimensionCheckSec,
          },
          seedProvenance: inspectionSeedProvenance(smInspectionPlan),
          seedRefs: inspectionSeedRefs(smInspectionPlan, smInspectionInput),
        });
    const smInspectionLineResult = finalizeInspectionLine(
      smInspectionInput,
      smInspectionPlan,
      {
        cycleTimeSec: smInspectionCalc.outputs['Total Time'],
        calculatorId: smInspectionCalc.calculatorId,
        calculatorVersion: smInspectionCalc.calculatorVersion,
        gap: smInspectionCalc.gap,
        confidence: smInspectionCalc.confidence,
      },
    );

    const smResult = {
      ...computeCostSummary({
        sheetThicknessMm,
        cutLengthMm,
        pierceCount,
        bendCount,
        flatPatternAreaMm2,
        holeCount,
        threads,
        materialGrade: grade,
        materialCostPerKg,
        materialDensityKgM3,
        materialSource,
        batchSize,
        family,
        location,
        mhrRates,
        processIdentityByMachineClass: smProcessIdentities,
        laserCycleTimeSecFromCalculator: smLaserCycleTimeSec,
        laserCalculatorId: smLaserCalc.calculatorId,
        laserCalculatorVersion: smLaserCalc.calculatorVersion,
        laserPhysicsGap: smLaserCalc.gap,
        laserConfidence: smLaserCalc.confidence,
        handlingTimeMin: smHandlingMin,
        toolSetupBrakeMin: smBrakeSetupMin,
        pressBrakeCycleTimeSecFromCalculator: smBendCycleTimeSec,
        pressBrakeSetupTimeMinFromCalculator: smBendSetupTimeMin,
        pressBrakeCalculatorId: smBendCalc.calculatorId,
        pressBrakeCalculatorVersion: smBendCalc.calculatorVersion,
        pressBrakePhysicsGap: smBendCalc.gap,
        pressBrakeConfidence: smBendCalc.confidence,
        tappingCycleTimeSecFromCalculator: smTappingCalc.cycleTimeSec,
        tappingCalculatorId: smTappingCalc.calculatorId,
        tappingCalculatorVersion: smTappingCalc.calculatorVersion,
        tappingPhysicsGap: smTappingCalc.gap,
        tappingConfidence: smTappingCalc.confidence,
        deburrCycleTimeSecFromCalculator: smDeburrCycleTimeSec,
        deburrCalculatorId: smDeburrCalc.calculatorId,
        deburrCalculatorVersion: smDeburrCalc.calculatorVersion,
        deburrPhysicsGap: smDeburrCalc.gap,
        deburrConfidence: smDeburrCalc.confidence,
        samplingRate: smSamplingRate,
        inspectionTimeMin: smInspectionMin,
        opSetupMinByOp: smOpSetupMinByOp,
        nestingResult: smNestingResult,
        partComplexity: smComplexity,
        utsMpa: smUtsMpa,
        shearStrengthMpa: smShearStrengthMpa,
        scrapPricePerKg: smScrapPricePerKg,
        machineOperators: 1,
        surfaceAreaMm2: (item.surfaceArea ?? 0) as number,
        surfaceTreatment: smTreatment,
        surfaceTreatmentDbRate: smSurfaceTreatmentDbRate,
        directLaborRatePerHr: mhrRates.directLaborRate ?? undefined,
        qaInspectorRatePerHr: mhrRates.qaInspectorRate ?? undefined,
        counterboreCount: smCounterboreCount,
        counterboreCycleTimeSecFromCalculator: smCounterboreCalc.cycleTimeSec,
        counterboreCalculatorId: smCounterboreCalc.calculatorId,
        counterboreCalculatorVersion: smCounterboreCalc.calculatorVersion,
        counterborePhysicsGap: smCounterboreCalc.gap,
        counterboreConfidence: smCounterboreCalc.confidence,
        countersinkCount: smCountersinkCount,
        countersinkCycleTimeSecFromCalculator: smCountersinkCalc.cycleTimeSec,
        countersinkCalculatorId: smCountersinkCalc.calculatorId,
        countersinkCalculatorVersion: smCountersinkCalc.calculatorVersion,
        countersinkPhysicsGap: smCountersinkCalc.gap,
        countersinkConfidence: smCountersinkCalc.confidence,
        pemCount: smPemCount,
        pemCycleTimeSecFromCalculator: smPemTotalSec,
        pemCalculatorId: smPemCalculatorId,
        pemCalculatorVersion: smPemCalculatorVersion,
        pemPhysicsGap: smPemGap,
        pemConfidence: smPemConfidence,
        pemPartSpecs: smPemPartSpecs,
        extrudedFlangeCount: smExtrudedFlangeCount,
        burringCycleTimeSecFromCalculator: smBurringTotalSec,
        burringCalculatorId: smBurringCalc.calculatorId,
        burringCalculatorVersion: smBurringCalc.calculatorVersion,
        burringPhysicsGap: smBurringCalc.gap,
        burringConfidence: smBurringCalc.confidence,
        tightestToleranceMm: smTightTolerance,
        reamCycleTimeSecFromCalculator: smReamCycleTimeSec,
        reamCalculatorId: smReamCalculatorId,
        reamCalculatorVersion: smReamCalculatorVersion,
        reamPhysicsGap: smReamGap,
        reamConfidence: smReamConfidence,
        inspectionResult: smInspectionLineResult,
      }),
      ...currencyMeta,
    };
    smResult.warnings.push(...materialWarnings);
    smResult.drawingCadConsistency = drawingCadConsistency;
    if (geo) {
      smResult.warnings.push(...geo.warnings);
      smResult.geometryProvenance = {
        bendSource: geo.bendSource,
        blankAreaSource: geo.blankAreaSource,
      };
    }
    this.attachMachineSelections(smResult.processLines, mhrRates);
    {
      const bendRadii = (fg?.summary?.bendRadii ?? []) as number[];
      const laserLine = smResult.processLines.find((l) => l.process === 'Laser Cutting');
      if (laserLine) {
        laserLine.featureBreakdown = this.buildLaserFeatureBreakdown(
          cutLengthMm,
          pierceCount,
          smLaserParams,
        );
        if (smLaserCalc.trace.length) laserLine.calculationTrace = smLaserCalc.trace;
      }
      const pbLine = smResult.processLines.find((l) => l.process === 'Press Brake');
      if (pbLine) {
        pbLine.featureBreakdown = this.buildPressBrakeFeatureBreakdown(
          bendCount,
          bendRadii,
          smStrokeResult.dataFound ? smStrokeResult.secondsPerBend : null,
          smHandlingMin,
        );
        if (smBendCalc.trace.length) pbLine.calculationTrace = smBendCalc.trace;
      }
      const deburrLine = smResult.processLines.find((l) => l.process === 'Deburring');
      if (deburrLine) {
        deburrLine.featureBreakdown = this.buildDeburrFeatureBreakdown(
          mhrRates.deburring,
        );
        if (smDeburrCalc.trace.length) deburrLine.calculationTrace = smDeburrCalc.trace;
      }
      const tappingLine = smResult.processLines.find((l) => l.process === 'Tapping');
      if (tappingLine) {
        tappingLine.featureBreakdown = this.buildTappingFeatureBreakdown(
          threads,
          sheetThicknessMm,
          grade,
        );
        if (smTappingCalc.trace.length)
          tappingLine.calculationTrace = smTappingCalc.trace;
      }
      for (const [process, calc] of [
        ['Counterboring', smCounterboreCalc],
        ['Countersinking', smCountersinkCalc],
      ] as const) {
        const holeLine = smResult.processLines.find((l) => l.process === process);
        if (holeLine && calc.trace.length) holeLine.calculationTrace = calc.trace;
      }
      const pemLine = smResult.processLines.find((l) => l.process === 'PEM Insertion');
      if (pemLine) {
        pemLine.featureBreakdown = this.buildPemFeatureBreakdown(
          smThroughHoleGroups,
          smPemResolved,
        );
      }
    }
    try {
      const client = this.databaseService.getClient(accessToken);
      const { data: appliedRows, error: appliedRowsError } = await client
        .from('process_cost_records')
        .select(
          'op_nbr, machine_class, machine_name, mhr_id, operation, process_group, process_route, cycle_time, setup_time, direct_rate, setup_cost_per_part, total_cycle_cost_per_part, total_cost_per_part, currency, cost_currency_basis, batch_size, location, notes, line_hourly_rate, line_labour_rate, engine_version, setup_time_source, charge_basis, calculator_id, calculator_version, calculator_run',
        )
        .eq('bom_item_id', id)
        .eq('is_active', true);
      if (appliedRowsError) {
        this.logger.warn(
          `process_cost_records lookup failed for bom_item ${id} -- falling back to live pre-apply preview: ${appliedRowsError.message}`,
          'BOMItemsService',
        );
      } else if (appliedRows && appliedRows.length > 0) {
        const verdict = selectAppliedGeneration(
          appliedRows as unknown as AppliedProcessCostRecord[],
          {
            summaryCurrency: locInfo.code,
            resolvedBatchSize: costingInputs.batchSize,
            resolvedLocation: location,
          },
        );
        if (verdict.usable) {
          const drift = detectAppliedGenerationDrift(
            verdict.rows,
            smResult.processLines,
            getProcessLabelForClass(),
          );
          Object.assign(
            smResult,
            applyPersistedRouteToSummary(
              smResult,
              verdict.rows,
              getProcessLabelForClass(),
            ),
          );
          if (drift.length > 0) {
            const detail = drift
              .map(
                (d) =>
                  `${d.process} costed ${d.persistedTotalCost} in the applied route, ` +
                  `currently ${d.liveTotalCost}`,
              )
              .join('; ');
            smResult.warnings = [
              ...(smResult.warnings ?? []),
              `Applied route snapshot is out of date for ${drift.length} of ${verdict.rows.length} ` +
                `operations: ${detail}. The applied quote is unchanged -- re-apply the route to ` +
                `refresh it against current machine rates.`,
            ];
            this.logger.warn(
              `Applied generation for bom_item ${id} has drifted from current engine output: ${detail}`,
              'BOMItemsService',
            );
          }
        } else {
          this.logger.warn(
            `Applied generation not authoritative for bom_item ${id} ` +
              `(${appliedRows.length} active rows, summary currency ${locInfo.code}, ` +
              `batch ${costingInputs.batchSize}, location ${location}): ${verdict.reason}. ` +
              `Live engine values used instead.`,
            'BOMItemsService',
          );
        }
      }
    } catch (e: unknown) {
      this.logger.warn(
        `Applied-route overlay threw for bom_item ${id} -- falling back to live pre-apply preview: ${e instanceof Error ? e.message : String(e)}`,
        'BOMItemsService',
      );
    }
    smResult.warnings.push(
      ...(await this.smCatalogOperations.attach({
        lines: smResult.processLines,
        features: (fg?.feature_graph_v2?.features ?? []) as SheetMetalFeature[],
        threads,
        thicknessMm: sheetThicknessMm,
        family,
        accessToken,
      })),
    );
    await this.attachSavedMachineExplanations(
      smResult.processLines,
      id,
      accessToken,
      location,
    );
    this.rates.appendRateWarnings(smResult, location);
    this.overrides.applyCostOverrides(smResult, costOverrides);
    if (costOverrides.size > 0)
      smResult.costOverrides = Object.fromEntries(costOverrides);
    const smCandidateSheets =
      flatPatternAreaMm2 > 0 && sheetThicknessMm > 0
        ? await this.nesting.resolveNestCandidateSheets(
            mhrRates.fiberLaser,
            smNestingSheet,
          )
        : [];
    if (flatPatternAreaMm2 > 0 && sheetThicknessMm > 0 && materialDensityKgM3 > 0) {
      if (smNestingResult) {
        smResult.blankSpec = {
          form: 'sheet',
          ...(smCandidateSheets.length ? { candidateSheets: smCandidateSheets } : {}),
          sizeLabel: `${smNestingResult.sheetWidthMm}×${smNestingResult.sheetLengthMm}×${sheetThicknessMm}mm (${smNestingResult.partsPerSheet} parts/sheet)`,
          grossWeightKg: smNestingResult.grossWeightPerPartKg,
          netWeightKg:
            smNestingResult.grossWeightPerPartKg - smNestingResult.scrapWeightPerPartKg,
          utilizationPct: smNestingResult.utilisationPct,
          wasteKg: smNestingResult.scrapWeightPerPartKg,
          wasteCost: smNestingResult.scrapWeightPerPartKg * materialCostPerKg,
          nestingDimensionSource,
          nestingDimensionConfidence,
          sheetWidthMm: smNestingResult.sheetWidthMm,
          sheetLengthMm: smNestingResult.sheetLengthMm,
          partsPerSheet: smNestingResult.partsPerSheet,
          ...(smNestingSheet ? { sheetSource: smNestingSheet.source } : {}),
          ...(smPartAllowanceMm != null ? { kerfMm: smPartAllowanceMm } : {}),
          edgeMarginMm: EDGE_ALLOWANCE_MM,
          sheetWeightKg: smNestingResult.sheetWeightKg,
          sheetsRequired: smNestingResult.sheetsRequired,
          plannedParts: smNestingResult.plannedParts,
          excessPositions: smNestingResult.excessPositions,
          actualBatchGrossMaterialKg: smNestingResult.actualBatchGrossMaterialKg,
          nestingMethod: smNestingMethod,
          ...(smNestingFallbackReason && {
            nestingFallbackReason: smNestingFallbackReason,
          }),
          ...(smCalculatorId && { calculatorId: smCalculatorId }),
          ...(smCalculatorVersion != null && { calculatorVersion: smCalculatorVersion }),
          ...(smCalculationTrace && { calculationTrace: smCalculationTrace }),
          ...(smCalculatorConfidence && { confidence: smCalculatorConfidence }),
        };
      } else {
        const effL = blankLMm > 0 ? blankLMm : Math.sqrt(flatPatternAreaMm2);
        const effW =
          blankLMm > 0
            ? blankWMm > 0
              ? blankWMm
              : flatPatternAreaMm2 / blankLMm
            : Math.sqrt(flatPatternAreaMm2);
        smResult.blankSpec = {
          form: 'sheet',
          ...(smCandidateSheets.length ? { candidateSheets: smCandidateSheets } : {}),
          sizeLabel: `${Math.round(effL)}×${Math.round(effW)}×${sheetThicknessMm}mm`,
          grossWeightKg: smResult.grossWeightKg,
          netWeightKg: smResult.sustainability.netWeightKg,
          utilizationPct: smResult.sustainability.materialUtilizationPct,
          wasteKg: Math.max(
            0,
            smResult.grossWeightKg - smResult.sustainability.netWeightKg,
          ),
          wasteCost: smResult.sustainability.wasteCostInr,
        };
      }
    }
    return {
      ...this.withholdCostsUntilScenarioApplied(
        this.normalizeCostSummaryToCurrency(
          smResult,
          rates,
          locInfo.code,
          item.scenarioOverrides,
        ),
        scenarioApplied,
      ),
      resolvedInputs: costingInputs,
    };
  }

  private async dieCastingRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const processes = [...DIE_CASTING_PROCESSES];
    const local = processes.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const summaries = await Promise.all(
      processes.map((p, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          p,
          local[i],
          'die_cast',
        ),
      ),
    );
    const choice = summaries[0]!.dieCastingProcess;
    const auto = choice ? chooseDieCastingProcess(choice.options, null) : null;
    const routes: RouteResultDto[] = processes.map((p, i) => {
      const s = summaries[i]!;
      const option = s.dieCastingProcess?.options.find((o) => o.process === p) ?? null;
      const unpriced = unpricedReason(s);
      const feasible = !unpriced && option?.feasible !== false;
      const gaps = findRouteDataGaps(s.processLines);
      return {
        routeId: dieCastingRouteId(p),
        routeLabel: p,
        processFamily: 'cutting',
        toolingVolumeNote: null,
        autoRoutable: true,
        processLines: s.processLines,
        materialCost: s.materialCost,
        abrasiveCost: 0,
        totalProcessCost: s.totalProcessCost,
        totalCost: feasible ? s.totalCost : null,
        isFeasible: feasible,
        dataComplete: gaps.length === 0,
        dataGaps: gaps,
        cycleTimes: {
          cuttingMin: 0,
          pressBrakeMin: 0,
          tappingMin: 0,
          deburrMin: 0,
          totalMin: s.cycleTimes.totalMin,
        },
        badges: {
          lowestCost: auto?.chosen === p && auto.chosenBy === 'auto',
          fastest: false,
          bestQuality: false,
        },
        capability: {
          cuttingCapable: feasible,
          pressBrakeCapable: feasible,
          overallCapable: feasible,
          confidence: 'high',
          estimatedTonnage: null,
          reasonCodes: unpriced ? ['INPUT_MISSING'] : [],
          warnings: feasible ? [] : [unpriced ?? option?.detail ?? 'not feasible'],
        },
        warnings: [...(option ? [`${p}: ${option.detail}`] : []), ...s.warnings],
        ratesSource: s.ratesSource,
      };
    });
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: local[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = local[0]!.localCurrency;
    }
    const first = summaries[0]!;
    return {
      bomItemId: id,
      batchSize: first.batchSize,
      recommendedRouteId:
        auto && auto.chosenBy === 'auto' ? dieCastingRouteId(auto.chosen) : null,
      materialCost: first.materialCost,
      materialGrade: first.materialGrade,
      grossWeightKg: first.grossWeightKg,
      materialCostPerKg: first.materialCostPerKg,
      materialSource: first.materialSource,
      routes,
      comparisonWarnings:
        auto?.chosenBy === 'none_feasible'
          ? ['No die-casting process is feasible for this part.']
          : [],
      currency: first.currency ?? 'USD',
      currencySymbol: first.currencySymbol ?? '$',
      ...(first.toUsdRate != null ? { toUsdRate: first.toUsdRate } : {}),
      ...(first.usdToDisplayRate != null
        ? { usdToDisplayRate: first.usdToDisplayRate }
        : {}),
      resolvedInputs: first.resolvedInputs,
    };
  }

  private async forgingRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = FORGING_ROUTES.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        'forged',
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          'forged',
        ),
      ),
    ]);
    const routes = keys.map((key, i) => forgingRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.forging?.complete
      ? forgingRouteId(quote!.forging.route)
      : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No forging route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async compositesRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = COMPOSITES_ROUTES.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        'composite',
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          'composite',
        ),
      ),
    ]);
    const routes = keys.map((key, i) => compositesRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.composites?.complete
      ? compositesRouteId(quote!.composites.route)
      : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No layup route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async priceInsertMolding(a: {
    id: string;
    item: BOMItemResponseDto;
    imInput: InjectionMoldingCostInput;
    mhrRates: Awaited<ReturnType<RateResolutionService['resolveMHRRates']>>;
    accessToken: string;
    location: string;
    batchSize: number;
    forceRoute?: string;
  }): Promise<CostSummaryDto> {
    const client = this.databaseService.getClient(a.accessToken);
    const candidate = a.mhrRates.insertInjectionMolding.selection?.balanced?.candidate;
    const press = candidate?.machineId
      ? ((
          await this.plasticReferenceService.getPressRecords(client, [
            candidate.machineId,
          ])
        ).get(candidate.machineId) ?? null)
      : null;
    const pressInput: InjectionMoldingCostInput = {
      ...a.imInput,
      mhrRate: a.mhrRates.insertInjectionMolding,
      machineClampTonnes: candidate?.capability?.maxTonnage ?? null,
      machineShotCapacityG: candidate?.capability?.shotCapacityGrams ?? null,
      pressTiming: press,
      goodPartYield: press?.goodPartYield ?? null,
    };
    const inserts = insertsOf(
      await componentsOf(
        await this.items.findChildren(a.id, a.accessToken),
        async (grade) => {
          const d = await this.items.materialDensity(grade, a.accessToken);
          return d.density_g_cm3 != null && d.density_g_cm3 > 0
            ? d.density_g_cm3 * 1000
            : null;
        },
      ),
      a.item.scenarioOverrides,
      a.imInput.signals?.insertCount ?? null,
    );
    const inputs = this.insertMoldingService
      ? await this.insertMoldingService.inputs(client, a.accessToken, a.location)
      : { ok: false as const, missing: ['the insert molding service is not available'] };
    if (!inputs.ok) {
      const reason = `Insert loading cannot be costed: ${inputs.missing.join('; ')}`;
      return {
        ...appendLines(computeInjectionMoldedCostSummary(pressInput), [
          gapLine(
            'Insert Pick and Place',
            INSERT_MOLDING_PROCESS_GROUP,
            'assembly_molding_insert_pick_and_place',
            reason,
          ),
        ]),
        warnings: [reason],
      };
    }
    const rawTable = press?.tableConfiguration ?? null;
    const tableConfiguration = isTablePress(rawTable) ? rawTable : null;
    const pressName =
      press?.record?.name ?? a.mhrRates.insertInjectionMolding.machineName ?? null;
    const usdToLocal = a.imInput.usdToLocal ?? 1;
    const routes = priceInsertRoutes({
      ...inputs,
      inserts,
      batchSize: a.batchSize,
      costContext: {
        qairPerHr: 0,
        inspTimeMin: 0,
        samplingRate: 0,
        yieldPct: 1,
        netMatCost: 0,
        netWeightKg: 0,
        scrapPricePerKg: 0,
      },
      press: {
        name: pressName,
        tablePress: isTablePress(tableConfiguration),
        record: press?.record ?? null,
        tableConfiguration: rawTable,
      },
      toLocal: (l) => (usdToLocal === 1 ? l : lineToLocal(l, usdToLocal)),
      runEngine: (shot) =>
        costMoldOnPresses(
          {
            ...pressInput,
            shotCycle: shot,
            inserts,
            signals: {
              ...pressInput.signals,
              insertCount:
                inserts.reduce((n, i) => n + i.perPart, 0) ||
                (pressInput.signals?.insertCount ?? 0),
            },
          },
          [
            {
              mhrRate: pressInput.mhrRate,
              machineClampTonnes: pressInput.machineClampTonnes ?? null,
              machineShotCapacityG: pressInput.machineShotCapacityG ?? null,
              pressTiming: pressInput.pressTiming ?? null,
              goodPartYield: pressInput.goodPartYield ?? null,
              tieBarXMm: candidate?.capability?.tieBarXMm ?? null,
              tieBarYMm: candidate?.capability?.tieBarYMm ?? null,
            },
          ],
        ).result,
      appendLines,
    });
    const chosen = chooseInsertRoute(
      routes,
      a.forceRoute ??
        (a.item.scenarioOverrides?.[INSERT_MOLDING_ROUTE_KEY] as string | undefined),
    );
    const why = a.forceRoute
      ? 'route comparison'
      : routes.some((r) => r.key === a.item.scenarioOverrides?.[INSERT_MOLDING_ROUTE_KEY])
        ? 'set in the Cost Guide'
        : 'cheapest complete route';
    const quoteNote =
      chosen.complete || a.forceRoute
        ? `Insert molding: ${chosen.label} quoted (${why}).`
        : 'Insert molding: no load method is fully costed yet.';
    const toolingNote = isTablePress(tableConfiguration)
      ? `${String(tableConfiguration)} table: the second lower mold half is not in the tooling cost.`
      : null;
    return {
      ...chosen.summary,
      warnings: [
        quoteNote,
        ...(toolingNote ? [toolingNote] : []),
        ...chosen.summary.warnings,
      ],
      insertMolding: {
        route: chosen.key,
        routeLabel: chosen.label,
        complete: chosen.complete,
        inserts,
        cadInsertCandidates: a.imInput.signals?.insertCount ?? null,
        loaderName: chosen.loaderName,
        loadSecPerPart: chosen.loadSecPerPart,
        press: {
          name: pressName,
          tableConfiguration,
          tablePress: isTablePress(tableConfiguration),
          reasons: candidate?.machineId
            ? []
            : [
                ...(materialGapOf(chosen.summary)
                  ? [materialGapOf(chosen.summary)!]
                  : []),
                ...(a.mhrRates.insertInjectionMolding.selection?.balanced?.reasons ?? [
                  'HR Rates has no insert molding press for this location',
                ]),
              ],
        },
        moldingCycleSec: chosen.moldingCycleSec,
        shotSec: chosen.shotSec,
        toolingNote,
        options: routes.map((r) => ({
          route: r.key,
          label: r.label,
          complete: r.complete,
          totalCost: r.complete ? r.summary.totalCost : null,
          reason: r.complete
            ? null
            : r.summary.processLines
                .filter((l) => l.physicsGap)
                .map(
                  (l) =>
                    `${l.process}: ${l.physicsGap && 'reason' in l.physicsGap ? l.physicsGap.reason : 'not costed'}`,
                )
                .join('; '),
        })),
      },
    };
  }

  private async priceMultiShot(a: {
    id: string;
    item: BOMItemResponseDto;
    grade: string | null;
    imInput: InjectionMoldingCostInput;
    shotInputOf: (
      item: BOMItemResponseDto,
      grade: string | null,
    ) => Promise<InjectionMoldingCostInput>;
    accessToken: string;
    location: string;
    batchSize: number;
    forceRoute?: string;
  }): Promise<CostSummaryDto> {
    const client = this.databaseService.getClient(a.accessToken);
    const notPriced = (reason: string, shotsSoFar?: MultiShotShot[]): CostSummaryDto => {
      const base = computeInjectionMoldedCostSummary(a.imInput);
      const shots = shotsSoFar ?? [
        {
          name: a.item.name,
          source: 'part' as const,
          itemId: a.id,
          grade: a.grade,
          volumePct: null,
          input: a.imInput,
        },
      ];
      const at = Math.max(
        0,
        base.processLines.findIndex((l) => l.process === 'Injection Molding'),
      );
      const withGap = appendLines(
        {
          ...base,
          processLines: base.processLines.filter(
            (l) => l.process !== 'Injection Molding',
          ),
        },
        [
          gapLine(
            'Multi-Shot Molding',
            MULTI_SHOT_PROCESS_GROUP,
            MULTI_SHOT_PRESS_CLASS,
            reason,
          ),
        ],
      );
      const gap = withGap.processLines[withGap.processLines.length - 1]!;
      return {
        ...withGap,
        processLines: [
          ...withGap.processLines.slice(0, at),
          gap,
          ...withGap.processLines.slice(at, -1),
        ],
        warnings: [reason],
        multiShot: {
          route: '',
          routeLabel: '',
          complete: false,
          shots: shots.map((s) => ({
            name: s.name,
            source: s.source,
            itemId: s.itemId,
            grade: s.grade,
            volumePct: s.volumePct,
            volumeMm3: Math.round(s.input.volume),
            cycleSec: null,
            clampT: null,
            shotGppsG: null,
          })),
          components: [],
          press: {
            name: null,
            orientation: null,
            units: null,
            stations: null,
            rotatingStack: false,
            indexSec: null,
            reasons: [reason],
          },
          cycleSec: null,
          loaderName: null,
          loadSecPerPart: null,
          options: [],
        },
      };
    };
    const inputs = this.multiShotService
      ? await this.multiShotService.inputs(client, a.accessToken, a.location)
      : { ok: false as const, missing: ['the multi-shot service is not available'] };
    if (!inputs.ok)
      return notPriced(
        `Multi-shot molding cannot be costed: ${inputs.missing.join('; ')}`,
      );

    const children = await this.items.findChildren(a.id, a.accessToken);
    const childShots: MultiShotShot[] = [];
    const componentChildren: BOMItemResponseDto[] = [];
    for (const c of children) {
      const input = await a.shotInputOf(c, c.materialGrade ?? null);
      const moldable =
        input.materialClamp?.injectionPressureMaxMpa != null &&
        !isMetalType(input.materialType) &&
        (c.volume ?? 0) > 0;
      if (moldable)
        childShots.push({
          name: c.name,
          source: 'bom',
          itemId: c.id,
          grade: c.materialGrade ?? null,
          volumePct: null,
          input,
        });
      else componentChildren.push(c);
    }
    const entries = shotEntriesOf(a.item.scenarioOverrides);
    let shots: MultiShotShot[];
    if (childShots.length >= 2) {
      shots = childShots;
    } else {
      const extraPct = entries.reduce((t, e) => t + e.volumePct, 0);
      const firstPct = entries.length > 0 ? 100 - extraPct : null;
      const scaled = (pct: number | null): BOMItemResponseDto =>
        pct == null
          ? a.item
          : ({
              ...a.item,
              volume: ((a.item.volume ?? 0) * pct) / 100,
            } as BOMItemResponseDto);
      const part: MultiShotShot = {
        name: a.item.name,
        source: 'part',
        itemId: a.id,
        grade: a.grade,
        volumePct: firstPct,
        input:
          firstPct == null ? a.imInput : await a.shotInputOf(scaled(firstPct), a.grade),
      };
      const extra = await Promise.all(
        entries.map(async (e, i): Promise<MultiShotShot> => ({
          name: `Shot ${i + 2}`,
          source: 'cost_guide',
          itemId: null,
          grade: e.grade,
          volumePct: e.volumePct,
          input: await a.shotInputOf(scaled(e.volumePct), e.grade),
        })),
      );
      shots =
        extraPct > 0 && extraPct < 100
          ? [part, ...extra]
          : childShots.length === 1
            ? [part, childShots[0]!]
            : [part];
    }
    const oneShotReason =
      'Second shot: none given, so it is not costed and the part is priced as its one shot on the multi-shot press. Add the shots as ' +
      'BOM children (each with its CAD and material), or a second material in the Cost Guide.';
    const missingShot =
      shots.length < 2
        ? noCostFeatureLine({
            reason: oneShotReason,
            processGroup: MULTI_SHOT_PROCESS_GROUP,
          })
        : null;
    const needs: ShotNeed[] = shots.map((shot) => {
      const im = computeInjectionMoldedCostSummary(shot.input).injectionMolding;
      return {
        clampT: im?.clampRequiredT ?? null,
        shotGppsG: im?.shotRequiredG ?? null,
        reason: null,
      };
    });
    const components: MoldInsert[] = (
      await componentsOf(componentChildren, async (g) => {
        const d = await this.items.materialDensity(g, a.accessToken);
        return d.density_g_cm3 != null && d.density_g_cm3 > 0
          ? d.density_g_cm3 * 1000
          : null;
      })
    ).map((c) => ({
      id: c.id,
      name: c.name,
      perPart: c.quantity,
      massKg: c.massKg,
      source: 'bom' as const,
    }));

    const usdToLocal = a.imInput.usdToLocal ?? 1;
    const routes = priceMultiShotRoutes({
      shots,
      needs,
      presses: inputs.presses,
      components,
      batchSize: a.batchSize,
      loading: {
        ref: inputs.ref,
        spec: inputs.spec,
        calculators: inputs.calculators,
        loaders: inputs.loaders,
        costContext: {
          qairPerHr: 0,
          inspTimeMin: 0,
          samplingRate: 0,
          yieldPct: 1,
          netMatCost: 0,
          netWeightKg: 0,
          scrapPricePerKg: 0,
        },
      },
      mold: {
        surfaceAreaMm2: shots.reduce(
          (t, s) => t + (s.input.surfaceArea > 0 ? s.input.surfaceArea : 0),
          0,
        ),
        designHoursFactor: MULTI_SHOT_DESIGN_HOURS_FACTOR,
        tryouts: inputs.tryouts,
      },
      onPress: (shot, press) => ({
        ...shot.input,
        mhrRate: {
          rate: (press.machine.machineRatePerHr ?? 0) * usdToLocal,
          source: press.machine.machineRatePerHr != null ? 'mhr_database' : 'no_db_rate',
          machineClass: MULTI_SHOT_PRESS_CLASS,
          machineName: press.machine.name,
          commodityCode: null,
          labourRate:
            press.machine.labourRatePerHr != null
              ? press.machine.labourRatePerHr * usdToLocal
              : null,
          operators: press.machine.operators ?? 1,
          setupTimeHr: press.machine.setupTimeHr,
        },
        signals: {
          ...shot.input.signals,
          insertCount: components.reduce((t, c) => t + c.perPart, 0),
        },
        machineClampTonnes: press.clampT,
        machineShotCapacityG: press.shotPerUnitG,
        pressTiming: press.timing,
        goodPartYield: press.timing?.goodPartYield ?? null,
      }),
      runEngine: (input) => computeInjectionMoldedCostSummary(input),
      cycle: multiShotCycleRun(inputs.calculators),
      toLocal: (l) => (usdToLocal === 1 ? l : lineToLocal(l, usdToLocal)),
      appendLines,
    });
    const chosen = chooseMultiShotRoute(
      routes,
      a.forceRoute ??
        (a.item.scenarioOverrides?.[MULTI_SHOT_ROUTE_KEY] as string | undefined),
    );
    const why = a.forceRoute
      ? 'route comparison'
      : routes.some((r) => r.key === a.item.scenarioOverrides?.[MULTI_SHOT_ROUTE_KEY])
        ? 'set in the Cost Guide'
        : 'cheapest complete route';
    const quoteNote =
      chosen.complete || a.forceRoute
        ? `Multi-shot molding: ${chosen.label} quoted (${why}).`
        : 'Multi-shot molding: no press orientation is fully costed yet.';
    const p = chosen.press;
    const moldGap = chosen.summary.processLines.find(
      (l) => l.machineClass === MULTI_SHOT_PRESS_CLASS && l.physicsGap,
    );
    return {
      ...chosen.summary,
      ...(missingShot
        ? { processLines: [...chosen.summary.processLines, missingShot] }
        : {}),
      warnings: [
        quoteNote,
        ...(missingShot ? [oneShotReason] : []),
        ...chosen.summary.warnings,
      ],
      multiShot: {
        route: chosen.key,
        routeLabel: chosen.label,
        complete: chosen.complete,
        shots: shots.map((s, i) => ({
          name: s.name,
          source: s.source,
          itemId: s.itemId,
          grade: s.grade,
          volumePct: s.volumePct,
          volumeMm3: Math.round(s.input.volume),
          cycleSec: chosen.shotCycles[i] ?? null,
          clampT: needs[i]!.clampT,
          shotGppsG: needs[i]!.shotGppsG,
        })),
        components: components.map((c) => ({
          id: c.id,
          name: c.name,
          perPart: c.perPart,
          massKg: c.massKg,
        })),
        press: {
          name: p?.machine.name ?? null,
          orientation: p?.orientation ?? null,
          units: p?.units ?? null,
          stations: p?.stations ?? null,
          rotatingStack: p?.rotatingStack ?? false,
          indexSec: p?.indexSec ?? null,
          reasons: p
            ? []
            : [
                moldGap?.physicsGap && 'reason' in moldGap.physicsGap
                  ? moldGap.physicsGap.reason
                  : 'No multi-shot press molds the shots.',
              ],
        },
        cycleSec: chosen.cycleSec,
        loaderName: chosen.loaderName,
        loadSecPerPart: chosen.loadSecPerPart,
        options: routes.map((r) => ({
          route: r.key,
          label: r.label,
          complete: r.complete,
          totalCost: r.complete ? r.summary.totalCost : null,
          reason: r.complete
            ? null
            : r.summary.processLines
                .filter((l) => l.physicsGap)
                .map(
                  (l) =>
                    `${l.process}: ${l.physicsGap && 'reason' in l.physicsGap ? l.physicsGap.reason : 'not costed'}`,
                )
                .join('; '),
        })),
      },
    };
  }

  private async multiShotRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = MULTI_SHOT_ROUTES.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
        ),
      ),
    ]);
    const routes = keys.map((key, i) => multiShotRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.multiShot?.complete
      ? multiShotRouteId(quote!.multiShot.route)
      : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No multi-shot route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async multiSpindleRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: MultiSpindleRouteKey[] = MULTI_SPINDLE_ROUTES.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
        ),
      ),
    ]);
    const routes = keys.map((key, i) => multiSpindleRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.multiSpindle?.complete
      ? multiSpindleRouteId(quote!.multiSpindle.route)
      : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No multi-spindle route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async insertMoldingRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = INSERT_MOLDING_ROUTES.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
        ),
      ),
    ]);
    const routes = keys.map((key, i) => insertMoldingRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.insertMolding?.complete
      ? insertMoldingRouteId(quote!.insertMolding.route)
      : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No insert molding route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async assemblyCostSummary(
    item: BOMItemResponseDto,
    costingInputs: ReturnType<typeof resolveCostingInputs>,
    location: string,
    accessToken: string,
    forceRoute?: string,
    localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
  ): Promise<CostSummaryResponseDto> {
    const { batchSize } = costingInputs;
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];
    const rates = await this.exchangeRateService.getSnapshot(
      accessToken,
      await this.items.organizationOfItem(item.id, accessToken),
    );
    const usdToLocal =
      locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
    const [costOverrides, children] = await Promise.all([
      this.overrides.fetchCostOverrides(item.id, accessToken, location),
      this.items.findChildren(item.id, accessToken),
    ]);
    const assembly: AssemblyCostResult = this.assemblyCostService
      ? await this.assemblyCostService.price({
          client: this.databaseService.getClient(accessToken),
          accessToken,
          location,
          item,
          children,
          densityOf: async (grade) => {
            const d = await this.items.materialDensity(grade, accessToken);
            return d.density_g_cm3 != null && d.density_g_cm3 > 0
              ? d.density_g_cm3 * 1000
              : null;
          },
          ...(forceRoute ? { forceRoute } : {}),
          overrides: item.scenarioOverrides,
          batchSize,
          usdToLocal,
          costContext: {
            qairPerHr: 0,
            inspTimeMin: 0,
            samplingRate: 0,
            yieldPct: 1,
            netMatCost: 0,
            netWeightKg: 0,
            scrapPricePerKg: 0,
          },
        })
      : {
          materialOfParts: false,
          route: null,
          routes: [],
          gaps: [],
          components: [],
          joints: [],
          note: null,
          missing: ['the assembly cost service is not available'],
          warnings: [],
        };
    const result = {
      ...buildAssemblyCostSummary({
        assembly,
        batchSize,
        warnings: [],
        ratesSource: RATES_SOURCE_LABEL,
      }),
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
      toUsdRate: 1,
    } as CostSummaryDto & { costOverrides?: Record<string, unknown> };
    this.overrides.applyCostOverrides(result, costOverrides);
    if (costOverrides.size > 0) result.costOverrides = Object.fromEntries(costOverrides);
    if (localLinesOut) {
      localLinesOut.lines = JSON.parse(
        JSON.stringify(result.processLines),
      ) as ProcessLineCost[];
      localLinesOut.localCurrency = locInfo.code;
    }
    return {
      ...this.normalizeCostSummaryToCurrency(
        result,
        rates,
        locInfo.code,
        item.scenarioOverrides,
      ),
      resolvedInputs: costingInputs,
    };
  }

  private async pcbCostSummary(
    item: BOMItemResponseDto,
    costingInputs: ReturnType<typeof resolveCostingInputs>,
    location: string,
    accessToken: string,
    forceRoute?: string,
    localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
  ): Promise<CostSummaryResponseDto> {
    const { batchSize, annualVolume, productionLifeYears } = costingInputs;
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];
    const rates = await this.exchangeRateService.getSnapshot(
      accessToken,
      await this.items.organizationOfItem(item.id, accessToken),
    );
    const usdToLocal =
      locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
    const costOverrides = await this.overrides.fetchCostOverrides(
      item.id,
      accessToken,
      location,
    );
    const summary =
      (item.featureGraph as { summary?: Record<string, unknown> } | undefined)?.summary ??
      {};
    const bomComponents = (await this.items.findChildren(item.id, accessToken)).reduce(
      (s, c) => s + (Number(c.quantity) > 0 ? Number(c.quantity) : 1),
      0,
    );
    const pcb: PcbCostResult = this.pcbCostService
      ? await this.pcbCostService.price({
          client: this.databaseService.getClient(accessToken),
          accessToken,
          location,
          geometry: (summary['pcbGeometry'] ?? null) as PcbGeometrySummary | null,
          modelGeometry: (summary['pcbModelGeometry'] ?? null) as PcbModelGeometry | null,
          modelName: item.file3dPath
            ? item.file3dPath.split('/').pop()!.replace(/^\d+_/, '')
            : null,
          ...(forceRoute ? { forceRoute } : {}),
          overrides: item.scenarioOverrides,
          batchSize,
          annualVolume: annualVolume ?? null,
          amortizationParts:
            annualVolume && productionLifeYears
              ? annualVolume * productionLifeYears
              : null,
          usdToLocal,
          bomComponents,
          costContext: {
            qairPerHr: 0,
            inspTimeMin: 0,
            samplingRate: 0,
            yieldPct: 1,
            netMatCost: 0,
            netWeightKg: 0,
            scrapPricePerKg: 0,
          },
        })
      : {
          route: null,
          routes: [],
          gaps: [],
          part: null,
          stackup: null,
          nest: null,
          finishOptions: [],
          assembly: null,
          note: null,
          missing: ['the PCB cost service is not available'],
          warnings: [],
        };
    const result = {
      ...buildPcbCostSummary({
        pcb,
        batchSize,
        warnings: [],
        ratesSource: RATES_SOURCE_LABEL,
      }),
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
      toUsdRate: 1,
    } as CostSummaryDto & { costOverrides?: Record<string, unknown> };
    this.overrides.applyCostOverrides(result, costOverrides);
    if (costOverrides.size > 0) result.costOverrides = Object.fromEntries(costOverrides);
    if (localLinesOut) {
      localLinesOut.lines = JSON.parse(
        JSON.stringify(result.processLines),
      ) as ProcessLineCost[];
      localLinesOut.localCurrency = locInfo.code;
    }
    return {
      ...this.normalizeCostSummaryToCurrency(
        result,
        rates,
        locInfo.code,
        item.scenarioOverrides,
      ),
      resolvedInputs: costingInputs,
    };
  }

  private async pcbRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: PcbRouteKey[] = PCB_ROUTES.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        PCB_FAMILY,
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          PCB_FAMILY,
        ),
      ),
    ]);
    const routes = keys.map((key, i) => pcbRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended =
      quote!.pcb?.complete && quote!.pcb.route ? pcbRouteId(quote!.pcb.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: 0,
      materialCostPerKg: 0,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No PCB route is both feasible and fully costed.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async assemblyRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = ASSEMBLY_ROUTES.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        ASSEMBLY_FAMILY,
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          ASSEMBLY_FAMILY,
        ),
      ),
    ]);
    const routes = keys.map((key, i) => assemblyRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended =
      quote!.assembly?.complete && quote!.assembly.route
        ? assemblyRouteId(quote!.assembly.route)
        : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: 0,
      materialGrade: quote!.materialGrade,
      grossWeightKg: 0,
      materialCostPerKg: 0,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No assembly route is both feasible and fully costed.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async partAssemblyCostSummary(
    item: BOMItemResponseDto,
    costingInputs: ReturnType<typeof resolveCostingInputs>,
    location: string,
    accessToken: string,
    forceRoute?: string,
    localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
  ): Promise<CostSummaryResponseDto> {
    const { batchSize } = costingInputs;
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO.Other;
    const rates = await this.exchangeRateService.getSnapshot(
      accessToken,
      await this.items.organizationOfItem(item.id, accessToken),
    );
    const usdToLocal =
      locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
    const [costOverrides, children] = await Promise.all([
      this.overrides.fetchCostOverrides(item.id, accessToken, location),
      this.items.findChildren(item.id, accessToken),
    ]);
    const partAssembly: PartAssemblyCostResult = this.partAssemblyCostService
      ? await this.partAssemblyCostService.price({
          client: this.databaseService.getClient(accessToken),
          accessToken,
          location,
          item,
          children,
          densityOf: async (grade) => {
            const d = await this.items.materialDensity(grade, accessToken);
            return d.density_g_cm3 != null && d.density_g_cm3 > 0
              ? d.density_g_cm3 * 1000
              : null;
          },
          ...(forceRoute ? { forceRoute } : {}),
          overrides: item.scenarioOverrides,
          batchSize,
          usdToLocal,
          costContext: {
            qairPerHr: 0,
            inspTimeMin: 0,
            samplingRate: 0,
            yieldPct: 1,
            netMatCost: 0,
            netWeightKg: 0,
            scrapPricePerKg: 0,
          },
        })
      : {
          materialOfParts: false,
          route: null,
          routes: [],
          gaps: [],
          components: [],
          welds: [],
          weldment: { massKg: null },
          thickness: { mm: null, source: '' },
          material: { name: null, cutCodeFamily: null },
          note: null,
          missing: ['the Part Assembly cost service is not available'],
          warnings: [],
        };
    const result = {
      ...buildPartAssemblyCostSummary({
        partAssembly,
        batchSize,
        warnings: [],
        ratesSource: RATES_SOURCE_LABEL,
      }),
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
      toUsdRate: 1,
    } as CostSummaryDto & { costOverrides?: Record<string, unknown> };
    this.overrides.applyCostOverrides(result, costOverrides);
    if (costOverrides.size > 0) result.costOverrides = Object.fromEntries(costOverrides);
    if (localLinesOut) {
      localLinesOut.lines = JSON.parse(
        JSON.stringify(result.processLines),
      ) as ProcessLineCost[];
      localLinesOut.localCurrency = locInfo.code;
    }
    return {
      ...this.normalizeCostSummaryToCurrency(
        result,
        rates,
        locInfo.code,
        item.scenarioOverrides,
      ),
      resolvedInputs: costingInputs,
    };
  }

  private async partAssemblyRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = PART_ASSEMBLY_ROUTES.map((r) => r.key);
    const locals: { lines?: ProcessLineCost[]; localCurrency?: string }[] = keys.map(
      () => ({}),
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        PART_ASSEMBLY_FAMILY,
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          PART_ASSEMBLY_FAMILY,
        ),
      ),
    ]);
    const routes = keys.map((key, i) => partAssemblyRouteFor(key, summaries[i]));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i].lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0].localCurrency;
    }
    const recommended =
      quote.partAssembly?.complete && quote.partAssembly.route
        ? partAssemblyRouteId(quote.partAssembly.route)
        : null;
    return {
      bomItemId: id,
      batchSize: quote.batchSize,
      recommendedRouteId: recommended,
      materialCost: 0,
      materialGrade: quote.materialGrade,
      grossWeightKg: 0,
      materialCostPerKg: 0,
      materialSource: quote.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No weldment route is both feasible and fully costed.'],
      currency: quote.currency ?? 'USD',
      currencySymbol: quote.currencySymbol ?? '$',
      ...(quote.toUsdRate != null ? { toUsdRate: quote.toUsdRate } : {}),
      ...(quote.usdToDisplayRate != null
        ? { usdToDisplayRate: quote.usdToDisplayRate }
        : {}),
      resolvedInputs: quote.resolvedInputs,
    };
  }

  private async barTubeRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const quote = await this.computeCostSummary(
      id,
      userId,
      accessToken,
      requestedBatchSize,
      requestedLocation,
      requestedProductionLifeYears,
      undefined,
      undefined,
      'bar_tube',
    );
    const listed = (quote.barTube?.options ?? [])
      .map((o) => o.route)
      .filter((k): k is BarTubeRouteKey => BAR_TUBE_ROUTES.some((r) => r.key === k));
    const keys: BarTubeRouteKey[] = listed.length ? listed : ['saw', 'laser'];
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const summaries = await Promise.all(
      keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          'bar_tube',
        ),
      ),
    );
    const routes = keys.map((key, i) => barTubeRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.barTube?.complete
      ? barTubeRouteId(quote!.barTube.route)
      : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No bar and tube route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async rotoBlowRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: RotoBlowRouteKey[] = ROTO_BLOW_ROUTES.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        'roto_blow',
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          'roto_blow',
        ),
      ),
    ]);
    const routes = keys.map((key, i) => rotoBlowRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.rotoBlow?.complete
      ? rotoBlowRouteId(quote!.rotoBlow.route)
      : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : [
            'No Roto & Blow Molding route is both feasible and fully costed for this part.',
          ],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async hydroformingRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: HydroformingRouteKey[] = HYDROFORMING_ROUTES.map((r) => r.key);
    const locals = keys.map(
      (): { lines?: ProcessLineCost[]; localCurrency?: string } => ({}),
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        'sheet_metal',
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          'sheet_metal',
        ),
      ),
    ]);
    const routes = keys.map((key, i) => hydroformingRouteFor(key, summaries[i]));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i].lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0].localCurrency;
    }
    const recommended = quote.hydroforming?.complete
      ? hydroformingRouteId(quote.hydroforming.route)
      : null;
    const cheapest =
      routes
        .filter((r) => r.isFeasible && r.totalCost != null)
        .sort((a, b) => (a.totalCost ?? 0) - (b.totalCost ?? 0))[0]?.routeId ?? null;
    return {
      bomItemId: id,
      batchSize: quote.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote.materialCost,
      materialGrade: quote.materialGrade,
      grossWeightKg: quote.grossWeightKg,
      materialCostPerKg: quote.materialCostPerKg,
      materialSource: quote.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === cheapest },
      })),
      comparisonWarnings: recommended
        ? []
        : [
            `No ${HYDROFORMING_PROCESS_GROUP} route is both feasible and fully costed for this part.`,
          ],
      currency: quote.currency ?? 'USD',
      currencySymbol: quote.currencySymbol ?? '$',
      ...(quote.toUsdRate != null ? { toUsdRate: quote.toUsdRate } : {}),
      ...(quote.usdToDisplayRate != null
        ? { usdToDisplayRate: quote.usdToDisplayRate }
        : {}),
      resolvedInputs: quote.resolvedInputs,
    };
  }

  private async rollFormingRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: RollFormingRouteKey[] = ROLL_FORMING_ROUTES.map((r) => r.key);
    const locals = keys.map(
      (): { lines?: ProcessLineCost[]; localCurrency?: string } => ({}),
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        'sheet_metal',
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          'sheet_metal',
        ),
      ),
    ]);
    const routes = keys.map((key, i) => rollFormingRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.rollForming?.complete
      ? rollFormingRouteId(quote!.rollForming.route)
      : null;
    const cheapest =
      routes
        .filter((r) => r.isFeasible && r.totalCost != null)
        .sort((a, b) => (a.totalCost ?? 0) - (b.totalCost ?? 0))[0]?.routeId ?? null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === cheapest },
      })),
      comparisonWarnings: recommended
        ? []
        : [
            `No ${ROLL_FORMING_PROCESS_GROUP} route is both feasible and fully costed for this part.`,
          ],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async additiveRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
    domain = ADDITIVE,
  ): Promise<RouteComparisonResponseDto> {
    const keys = domain.routes.map((r) => r.key);
    const locals = keys.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        undefined,
        undefined,
        'additive',
      ),
      ...keys.map((key, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          key,
          locals[i],
          'additive',
        ),
      ),
    ]);
    const routes = keys.map((key, i) => additiveRouteFor(domain, key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({
        ...r,
        processLines: locals[i]!.lines ?? [],
      }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.additive?.complete
      ? additiveRouteId(quote!.additive.route)
      : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === recommended },
      })),
      comparisonWarnings: recommended
        ? []
        : ['No build route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null
        ? { usdToDisplayRate: quote!.usdToDisplayRate }
        : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  private async priceCastingFamilies(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    forceDieCastingProcess?: string,
  ): Promise<{
    family: string;
    chosen: CostSummaryResponseDto;
    note: string;
    local: { lines?: ProcessLineCost[]; localCurrency?: string };
  }> {
    const families = familiesOfProcessGroup(CASTING_PROCESS_GROUP);
    const locals = families.map(
      () => ({}) as { lines?: ProcessLineCost[]; localCurrency?: string },
    );
    const summaries = await Promise.all(
      families.map((family, i) =>
        this.computeCostSummary(
          id,
          userId,
          accessToken,
          requestedBatchSize,
          requestedLocation,
          requestedProductionLifeYears,
          forceDieCastingProcess,
          locals[i],
          family,
        ),
      ),
    );
    const { chosen, note } = chooseCastingFamily(
      families.map((family, i) => castingFamilyOption(family, summaries[i]!)),
    );
    const at = families.indexOf(chosen.family);
    return { family: chosen.family, chosen: summaries[at]!, note, local: locals[at]! };
  }

  private async castingRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const args = [
      id,
      userId,
      accessToken,
      requestedBatchSize,
      requestedLocation,
      requestedProductionLifeYears,
    ] as const;
    const locals = [0, 1, 2].map(
      () => ({}) as { routes?: RouteResultDto[]; localCurrency?: string },
    );
    const [quote, die, sand, investment] = await Promise.all([
      this.priceCastingFamilies(...args),
      this.dieCastingRouteComparison(...args, locals[0]),
      this.singleCastingRouteComparison(
        'sand_cast',
        sandCastingRoute,
        'The sand-casting route could not be fully costed for this part.',
        ...args,
        locals[1],
      ),
      this.singleCastingRouteComparison(
        'investment_cast',
        investmentCastingRoute,
        'The investment casting route could not be fully costed for this part.',
        ...args,
        locals[2],
      ),
    ]);
    const byFamily: Record<string, RouteComparisonResponseDto> = {
      die_cast: die,
      sand_cast: sand,
      investment_cast: investment,
    };
    const quoted = byFamily[quote.family]!;
    if (localCurrencyOut) {
      localCurrencyOut.routes = locals.flatMap((l) => l.routes ?? []);
      localCurrencyOut.localCurrency = locals.find((l) => l.localCurrency)?.localCurrency;
    }
    const routes = [...die.routes, ...sand.routes, ...investment.routes];
    return {
      ...quoted,
      recommendedRouteId: quoted.recommendedRouteId,
      routes: routes.map((r) => ({
        ...r,
        badges: { ...r.badges, lowestCost: r.routeId === quoted.recommendedRouteId },
      })),
      comparisonWarnings: [
        quote.note,
        ...(quoted.recommendedRouteId
          ? []
          : ['No casting route is both feasible and fully costed for this part.']),
      ],
    };
  }

  private async singleCastingRouteComparison(
    family: string,
    routeOf: (summary: CostSummaryResponseDto) => RouteResultDto,
    incomplete: string,
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const local: { lines?: ProcessLineCost[]; localCurrency?: string } = {};
    const summary = await this.computeCostSummary(
      id,
      userId,
      accessToken,
      requestedBatchSize,
      requestedLocation,
      requestedProductionLifeYears,
      undefined,
      local,
      family,
    );
    const route = routeOf(summary);
    if (localCurrencyOut) {
      localCurrencyOut.routes = [{ ...route, processLines: local.lines ?? [] }];
      localCurrencyOut.localCurrency = local.localCurrency;
    }
    return {
      bomItemId: id,
      batchSize: summary.batchSize,
      recommendedRouteId: route.isFeasible ? route.routeId : null,
      materialCost: summary.materialCost,
      materialGrade: summary.materialGrade,
      grossWeightKg: summary.grossWeightKg,
      materialCostPerKg: summary.materialCostPerKg,
      materialSource: summary.materialSource,
      routes: [route],
      comparisonWarnings: route.isFeasible ? [] : [incomplete],
      currency: summary.currency ?? 'USD',
      currencySymbol: summary.currencySymbol ?? '$',
      ...(summary.toUsdRate != null ? { toUsdRate: summary.toUsdRate } : {}),
      ...(summary.usdToDisplayRate != null
        ? { usdToDisplayRate: summary.usdToDisplayRate }
        : {}),
      resolvedInputs: summary.resolvedInputs,
    };
  }

  @Traced('route_comparison')
  async getRouteComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const cmp = await this.computeRouteComparison(
      id,
      userId,
      accessToken,
      requestedBatchSize,
      requestedLocation,
      requestedProductionLifeYears,
      localCurrencyOut,
    );
    const item = await this.items.findOne(id, userId, accessToken);
    const sec = await this.resolveSecondaryOperations(
      item,
      cmp.resolvedInputs.location ?? requestedLocation,
      cmp.resolvedInputs.batchSize,
      accessToken,
      cmp.toUsdRate ?? 1,
    );
    if (sec.lines.length === 0) return cmp;
    if (localCurrencyOut?.routes) {
      const takesLocal = routesTakingSecondary(localCurrencyOut.routes);
      localCurrencyOut.routes = localCurrencyOut.routes.map((r) =>
        takesLocal(r)
          ? { ...r, processLines: [...r.processLines, ...sec.localLines] }
          : r,
      );
    }
    const takes = routesTakingSecondary(cmp.routes);
    const extra = sec.lines.reduce((t, l) => t + l.totalCost, 0);
    return {
      ...cmp,
      routes: cmp.routes.map((r) =>
        takes(r)
          ? {
              ...r,
              processLines: [...r.processLines, ...sec.lines],
              totalProcessCost: r.totalProcessCost + extra,
              totalCost: r.totalCost != null ? r.totalCost + extra : null,
            }
          : r,
      ),
    };
  }

  private async resolveSecondaryOperations(
    item: any,
    location: string,
    batchSize: number,
    accessToken: string,
    conv: number,
  ) {
    const machineOverrides = await this.overrides.fetchMachineOverrides(
      item.id,
      accessToken,
      location,
    );
    const all = await this.secondaryProcessService.compute({
      item,
      location,
      batchSize,
      accessToken,
      organizationId: await this.items.organizationOfItem(item.id, accessToken),
      machineOverrides,
    });
    const surfaceCallout = matchSurfaceTreatmentCallout(surfaceCalloutOf(item));
    const drawing: SecondarySelection = {
      heat: all.heatTreatmentCalloutProcess ? [all.heatTreatmentCalloutProcess] : [],
      surface: surfaceCallout ? [surfaceCallout] : [],
      other: all.chemicalMillingCallout
        ? all.chemicalMillingLines
            .filter((l) => l.status !== 'not_applicable')
            .map((l) => l.process)
        : [],
    };
    const { selection, source } = resolveSecondarySelection(
      item.scenarioOverrides,
      drawing,
    );
    const byGroup: Record<SecondaryGroup, SecondaryResultLike[]> = {
      heat: all.heatTreatmentLines,
      surface: all.surfaceLines,
      other: [...all.lines, ...all.chemicalMillingLines],
    };
    const lines: ProcessLineCost[] = [];
    const localLines: ProcessLineCost[] = [];
    const dtoGroup = (g: SecondaryGroup): SecondaryOptionDto[] =>
      byGroup[g].map((r) => {
        const selected = selection[g].includes(r.process);
        if (selected) {
          lines.push(secondaryProcessLine(r, g, conv, batchSize));
          localLines.push(secondaryProcessLine(r, g, 1, batchSize));
        }
        return {
          process: r.process,
          status: r.status,
          reason: r.reason,
          costPerPart:
            r.status === 'costed' && r.local.costPerPart != null
              ? r.local.costPerPart * conv
              : null,
          fromDrawing: drawing[g].includes(r.process),
          selected,
          machineName: r.machine?.name ?? null,
          cycleTimeSec: r.status === 'costed' ? r.cycleTimeSec : null,
          ...(r.provisional ? { provisional: true } : {}),
        };
      });
    const dto: SecondaryOperationsDto = {
      source,
      heat: dtoGroup('heat'),
      surface: dtoGroup('surface'),
      other: dtoGroup('other'),
      dataWarnings: all.dataWarnings,
    };
    return { lines, localLines, dto, firstArticle: all.firstArticle };
  }

  private computeRouteComparison(
    ...args: Parameters<BomItemCostingService['computeRouteComparisonInScope']>
  ): ReturnType<BomItemCostingService['computeRouteComparisonInScope']> {
    return runWithRequestCache(() =>
      this.inCostRegion(args[0], args[2], args[4], () =>
        this.computeRouteComparisonInScope(...args),
      ),
    );
  }

  private async computeRouteComparisonInScope(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const item = await this.items.findOne(id, userId, accessToken);

    const costingInputs = resolveCostingInputs({
      requested: {
        batchSize: requestedBatchSize,
        location: requestedLocation,
        productionLifeYears: requestedProductionLifeYears,
      },
      scenarioOverrides: item.scenarioOverrides,
      item,
    });
    const { batchSize, annualVolume, productionLifeYears } = costingInputs;
    const location = costingInputs.location ?? requestedLocation;

    const fg = item.featureGraph as any;
    const summary = fg?.summary ?? {};

    const sheetThicknessMm = resolveEffectiveSheetThicknessMm(
      item.scenarioOverrides,
      summary.sheetThicknessMm,
      item.sheetThicknessMm ?? 0,
    );
    const itemGrade = item.materialGrade ?? (item as any).material ?? null;

    const familyResolutionRC = this.resolveEffectiveFamily({
      item,
      fg,
      grade: itemGrade,
      sheetThicknessMm,
    });
    const family = familyResolutionRC.family;
    if (familyResolutionRC.familySource === 'process' && !hasCostModel(family))
      throw new BadRequestException(familyResolutionRC.warning!);

    if (isCastingChoice(item)) {
      return this.castingRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (castingProcessOfFamily(family) === 'die_casting') {
      return this.dieCastingRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (castingProcessOfFamily(family) === 'sand_casting') {
      return this.singleCastingRouteComparison(
        'sand_cast',
        sandCastingRoute,
        'The sand-casting route could not be fully costed for this part.',
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (castingProcessOfFamily(family) === 'investment_casting') {
      return this.singleCastingRouteComparison(
        'investment_cast',
        investmentCastingRoute,
        'The investment casting route could not be fully costed for this part.',
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'powder_metal') {
      return this.singleCastingRouteComparison(
        'powder_metal',
        powderMetalRoute,
        'The powder metal route could not be fully costed for this part.',
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === TWO_MODEL_FAMILY) {
      return this.singleCastingRouteComparison(
        TWO_MODEL_FAMILY,
        twoModelRoute,
        'The 2-Model Machining part could not be fully costed: the quote says what is missing.',
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'plastic_molded' && isInsertMolding(item)) {
      return this.insertMoldingRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'plastic_molded' && isMultiShot(item)) {
      return this.multiShotRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'turned' && isMultiSpindle(item)) {
      return this.multiSpindleRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === ASSEMBLY_FAMILY) {
      return this.assemblyRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === PART_ASSEMBLY_FAMILY) {
      return this.partAssemblyRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === PCB_FAMILY) {
      return this.pcbRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'bar_tube') {
      return this.barTubeRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'roto_blow') {
      return this.rotoBlowRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'sheet_metal' && isHydroforming(item)) {
      return this.hydroformingRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'sheet_metal' && isRollForming(item)) {
      return this.rollFormingRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'additive') {
      return this.additiveRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
        additiveDomainOf(scenarioProcessGroup(item)),
      );
    }
    if (family === 'composite') {
      return this.compositesRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }
    if (family === 'forged') {
      return this.forgingRouteComparison(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
        localCurrencyOut,
      );
    }

    const pricedGradeRC = itemGrade
      ? await this.materialResolutionService.gradeForProcess(
          accessToken,
          itemGrade,
          family,
          scenarioProcessGroup(item),
        )
      : null;
    const grade = pricedGradeRC?.grade ?? null;

    const cutLengthMm = (summary.cutLengthMm ?? item.cutLengthMm ?? 0) as number;
    const pierceCount = (summary.pierceCount ?? item.pierceCount ?? 0) as number;
    const geoBendCount = (summary.bendCount ?? item.bendCount ?? 0) as number;
    const measuredFlatAreaMm2 = (summary.flatPatternAreaMm2 ??
      item.flatPatternAreaMm2 ??
      0) as number;
    const cncFeatureSummaryRC = machiningFeatureCounts(fg?.machining_features);
    const holeCount = (
      cncFeatureSummaryRC !== null && isMachiningFamily(family)
        ? cncFeatureSummaryRC.drilledHoles
        : (summary.holeCount ?? item.holeCount ?? 0)
    ) as number;

    const geo =
      family === 'sheet_metal'
        ? this.resolveSheetGeometryInputs({
            item,
            fg,
            geoBendCount,
            flatPatternAreaMm2: measuredFlatAreaMm2,
            sheetThicknessMm,
          })
        : null;
    const bendCount = geo?.bendCount ?? geoBendCount;
    const rcRolledFormCount = Number((fg?.summary as any)?.rolledFormCount ?? 0) || 0;
    const flatPatternAreaMm2 = geo?.flatPatternAreaMm2 ?? measuredFlatAreaMm2;
    const drawingThreads = drawingThreadsOf(item.drawingIntelligence);
    const threads = isMachiningFamily(family)
      ? drawingThreads
      : this.resolveThreads(drawingThreads, fg);

    const drawingCadConsistency = this.buildDrawingCadConsistency({
      item,
      fg,
      family,
      geoBendCount,
      drawingBendCount: geo?.drawingBendCount ?? null,
    });

    const flatPatternLengthMm = ((item as any).maxLength ??
      (item as any).max_length ??
      null) as number | null;
    const flatPatternWidthMm = ((item as any).maxWidth ??
      (item as any).max_width ??
      null) as number | null;

    const annualVolumeRC = annualVolume;

    const comparisonWarnings: string[] = [];
    if (!grade)
      comparisonWarnings.push(
        'Material grade not set — default mild steel rates applied',
      );
    if (geo) comparisonWarnings.push(...geo.warnings);
    if (familyResolutionRC.warning) comparisonWarnings.push(familyResolutionRC.warning);
    if (pricedGradeRC?.note) comparisonWarnings.push(pricedGradeRC.note);
    comparisonWarnings.push(
      ...drawingCadConsistency
        .filter((m) => m.status === 'mismatch')
        .map((m) => m.message),
    );
    if (family === 'sheet_metal')
      comparisonWarnings.push(...reconcileSheetGeometry(fg).map((f) => f.message));

    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];
    const rates = await this.exchangeRateService.getSnapshot(
      accessToken,
      await this.items.organizationOfItem(id, accessToken),
    );

    const resolvedMaterial = await this.resolveMaterialForFamily({
      accessToken,
      grade,
      family,
      materialCol: locInfo.materialCol,
      rates,
      locCurrencyCode: locInfo.code,
      location,
      stockForm: resolveScenarioStockForm(item.scenarioOverrides),
      ...(await this.stockMachiningPriceForm(item, fg, family, location)),
      warnings: comparisonWarnings,
    });
    const {
      materialCostPerKg,
      materialDensityKgM3,
      materialSource,
      utsMpa,
      shearStrengthMpa: rcShearStrengthMpa,
      utsSource: rcUtsSource,
      materialRecord: rcMaterialRecord,
      clampProperties: rcClampProperties,
      densityOfMeltKgM3: rcDensityOfMeltKgM3,
    } = resolvedMaterial;
    if (family === 'sheet_metal') {
      const sheet = plainSheetMeasure(
        Number(item.volume) > 0 ? Number(item.volume) : null,
        measuredFlatAreaMm2 > 0 ? measuredFlatAreaMm2 : null,
        sheetThicknessMm,
      );
      if (sheet?.warn) comparisonWarnings.push(sheet.warn);
      if (sheet?.refuse) {
        const refused: Omit<RouteComparisonDto, 'recommendedRouteId'> = {
          bomItemId: id,
          batchSize,
          materialCost: 0,
          materialGrade: grade ?? '',
          grossWeightKg: 0,
          materialCostPerKg,
          materialSource,
          currency: locInfo.code,
          currencySymbol: locInfo.symbol,
          routes: [notASheetRoute(sheet.refuse, RATES_SOURCE_LABEL)],
          comparisonWarnings,
          drawingCadConsistency,
        };
        if (localCurrencyOut) {
          localCurrencyOut.routes = JSON.parse(
            JSON.stringify(refused.routes),
          ) as RouteResultDto[];
          localCurrencyOut.localCurrency = locInfo.code;
        }
        return {
          ...this.normalizeRouteComparisonToCurrency(
            refused,
            rates,
            locInfo.code,
            item.scenarioOverrides,
          ),
          recommendedRouteId: null,
          noCompatibleProcessMessage: null,
          resolvedInputs: costingInputs,
        };
      }
    }
    const rcRealBendLengths = realBendLengthsMm(fg);
    const realMaxBendLengthMm =
      rcRealBendLengths.length > 0 ? Math.max(...rcRealBendLengths) : null;
    const capabilityGeometry: PartGeometryForCapability = {
      sheetThicknessMm,
      flatPatternLengthMm,
      flatPatternWidthMm,
      bendLengthMm:
        bendCount > 0
          ? (realMaxBendLengthMm ??
            (Math.max(flatPatternLengthMm ?? 0, flatPatternWidthMm ?? 0) || null))
          : null,
      materialUtsMpa: utsMpa,
      punchCutLengthMm:
        largestPunchHitPerimeterMm(fg?.summary?.holeDiameters as number[] | undefined) ||
        null,
      materialShearStrengthMpa: rcShearStrengthMpa,
      materialGrade: grade,
      internalCutouts: blankCutoutsOf(fg?.summary),
      holeDiametersMm: blankHoleDiametersOf(fg?.summary),
      outlineRectangular: outlineIsRectangle(
        (fg as { summary?: { flatPatternOutlinePointsMm?: unknown } } | null)?.summary
          ?.flatPatternOutlinePointsMm,
      ),
    };

    const thk = sheetThicknessMm > 0 ? sheetThicknessMm : 2.0;
    const volumeMm3 = flatPatternAreaMm2 * thk;
    const netWeightKg = (volumeMm3 / 1e9) * materialDensityKgM3;

    const physics = {
      requirements: await this.buildPartRequirements({
        family,
        grade,
        sheetThicknessMm,
        bendCount,
        flatPatternAreaMm2,
        flatLenMm: flatPatternLengthMm,
        flatWidMm: flatPatternWidthMm,
        bboxXMm: ((item as any).maxLength ?? 0) as number,
        bboxYMm: ((item as any).maxWidth ?? 0) as number,
        bboxZMm: ((item as any).maxHeight ?? 0) as number,
        turnedGeometry: this.resolveTurnedGeometry(fg, {
          length: ((item as any).maxLength ?? 0) as number,
          width: ((item as any).maxWidth ?? 0) as number,
          height: ((item as any).maxHeight ?? 0) as number,
        }),
        weightKg: ((item as any).weight ?? 0) as number,
        machinedPiece: await this.machinedPieceOf(
          item,
          fg,
          family,
          location,
          materialDensityKgM3,
        ),
        bendLengthsMm: realBendLengthsMm(fg),
        utsMpa,
        materialClamp: rcClampProperties,
        materialMeltDensityKgM3: rcDensityOfMeltKgM3,
        extrudedFlangeCount: fg?.summary?.extrudedFlangeCount ?? 0,
        burlDiameterMm: estimateBurlDiameterMm(
          threads,
          (fg?.summary?.holeDiameters ?? []) as number[],
        ),
        cutLengthMm,
        punchHitPerimeterMm: largestPunchHitPerimeterMm(
          fg?.summary?.holeDiameters as number[] | undefined,
        ),
        materialShearStrengthMpa: rcShearStrengthMpa,
        location,
        accessToken,
      }),
      overrides: await this.overrides.fetchMachineOverrides(id, accessToken, location),
    };

    const mhrRates = await this.rates.resolveMHRRates(
      accessToken,
      location,
      physics,
      rates,
    );

    let grossWeightKg = netWeightKg * (1 + MATERIAL_OVERHEAD_PCT / 100);
    const partAllowanceMm =
      family === 'sheet_metal' && netWeightKg > 0
        ? computePartAllowanceMm(
            await this.smLookup.getPartSpacingTable(),
            sheetThicknessMm,
          )
        : null;
    const nestingSheet =
      partAllowanceMm != null
        ? await this.nesting.resolveNestingSheet(mhrRates.fiberLaser?.machineName)
        : null;
    if (partAllowanceMm != null && nestingSheet) {
      const trueShape = await this.nesting.resolveTrueShapeNestCosting(
        item.id,
        summary,
        netWeightKg,
        materialDensityKgM3,
        sheetThicknessMm,
        partAllowanceMm,
        EDGE_ALLOWANCE_MM,
        userId,
        accessToken,
        nestingSheet,
        (item.featureGraph as any)?.classification,
      );
      if (trueShape.selection) {
        grossWeightKg = trueShape.selection.grossWeightPerPartKg;
      }
    }
    const materialCost = r2(grossWeightKg * materialCostPerKg);

    const rcComplexityRaw = ((item as any).complexity ??
      fg?.summary?.complexity ??
      'medium') as string;
    const rcLookupComplexity: 'simple' | 'inter' | 'complex' =
      rcComplexityRaw === 'simple'
        ? 'simple'
        : rcComplexityRaw === 'complex'
          ? 'complex'
          : 'inter';
    const [rcSamplingForCost, rcInspectionMinResult] = await Promise.all([
      this.smLookup.getSamplingRate(batchSize),
      this.smLookup.getInspectionTime(rcLookupComplexity),
    ]);
    const rcSamplingRate = rcSamplingForCost.rate;
    const rcInspectionTimeMin = rcInspectionMinResult.minutes;
    const rcScrapPricePerKg = await this.sheetScrapPricePerKg(grade, locInfo.code, rates);
    const rcEMithranCtx = {
      dlrPerHr: mhrRates.directLaborRate ?? 0,
      qairPerHr: mhrRates.qaInspectorRate ?? 0,
      inspTimeMin: rcInspectionTimeMin,
      samplingRate: rcSamplingRate,
      yieldPct: resolveYieldPct(null, 'Yield', comparisonWarnings),
      netMatCost: materialCost,
      netWeightKg,
      scrapPricePerKg: rcScrapPricePerKg,
    };

    const rcLaserPowerW: number | null = (
      mhrRates.laser.selection?.balanced?.candidate as any
    )?.capability?.powerKw
      ? (mhrRates.laser.selection!.balanced.candidate as any).capability.powerKw * 1000
      : null;
    const rcLaserPowerEstimated =
      (mhrRates.laser.selection?.balanced?.candidate as any)?.capabilitySource === 'seed';
    if (rcLaserPowerW == null) {
      const rcLaserMachineName =
        (mhrRates.laser.selection?.balanced?.candidate as any)?.machineName ??
        mhrRates.laser.machineName ??
        null;
      comparisonWarnings.push(
        `MISSING_MACHINE_DATA: real laser power not on file for ` +
          `${rcLaserMachineName ? `"${rcLaserMachineName}"` : 'the selected laser'} — ` +
          `add a verified power_kw to this machine's mhr_records row to resolve Laser Cut cycle time.`,
      );
    } else if (rcLaserPowerEstimated) {
      const rcLaserMachineName =
        (mhrRates.laser.selection?.balanced?.candidate as any)?.machineName ??
        mhrRates.laser.machineName ??
        null;
      comparisonWarnings.push(
        `ESTIMATED (not verified): ${rcLaserMachineName ?? 'the selected laser'}'s power ` +
          `(${rcLaserPowerW}W) is a disclosed engineering estimate from documented model specs, ` +
          `not a nameplate/PO reading of this specific unit — verify before finalizing this quote.`,
      );
    }
    const rcLaserTechnology: 'fiber' | 'co2' =
      mhrRates.laser.machineClass === 'co2_laser' ? 'co2' : 'fiber';
    const rcLaserParams =
      grade && rcLaserPowerW != null
        ? await this.smLookup.getLaserParams(grade, thk, rcLaserPowerW, rcLaserTechnology)
        : null;

    const rcTraces = new Map<string, CalculationTraceStep[]>();
    const rcLaserCalc =
      cutLengthMm > 0 || pierceCount > 0
        ? await this.resolvePhysicsQuantity(accessToken, {
            machineClass: 'fiber_laser',
            process: 'Laser Cutting',
            targetFieldNames: ['Total Time'],
            seedScope: {
              'Cutting Length': cutLengthMm,
              'No Of Starts': pierceCount,
              ...(rcLaserParams?.dataFound
                ? {
                    'Cutting Speed': rcLaserParams.cuttingSpeedMPerMin,
                    'Piercing Time Per Start': rcLaserParams.pierceTimeMin,
                  }
                : {}),
            },
            seedProvenance: {
              'Cutting Length': 'CAD feature extraction — total cut path length',
              'No Of Starts': 'CAD feature extraction — pierce/start count',
              'Cutting Speed':
                `sm_lookup_laser_cut — ${grade || 'material'}, ${thk}mm sheet` +
                (rcLaserPowerEstimated
                  ? ` at an ESTIMATED (not verified) machine power`
                  : ''),
              'Piercing Time Per Start':
                'sm_lookup_laser_cut — same row as Cutting Speed',
            },
            seedRefs: laserCutSeedRefs(rcLaserParams),
            lookupTableByField: {
              'Cutting Speed': 'sm_lookup_laser_cut',
              'Piercing Time Per Start': 'sm_lookup_laser_cut',
            },
            ...(rcLaserPowerW == null
              ? {
                  lookupResolutions: {
                    'Cutting Speed': {
                      table: 'sm_lookup_laser_cut',
                      policy: await this.smLookup.resolveLookupPolicy(
                        'sm_lookup_laser_cut',
                        'INTERPOLATE',
                      ),
                      queryParams: [
                        {
                          column: 'laser_power_w',
                          value: `unknown — ${(mhrRates.laser.selection?.balanced?.candidate as any)?.machineName ?? mhrRates.laser.machineName ?? 'the selected laser'} has no verified power_kw on file (never inferred from its name)`,
                        },
                      ],
                      matchedRow: null,
                      nearestRows: [],
                    },
                  },
                }
              : {}),
          })
        : this.emptyPhysicsResult(['Total Time']);
    const rcLaserCycleTimeSec = rcLaserCalc.outputs['Total Time'];

    const rcCo2LaserPowerW: number | null = (
      mhrRates.co2Laser.selection?.balanced?.candidate as any
    )?.capability?.powerKw
      ? (mhrRates.co2Laser.selection!.balanced.candidate as any).capability.powerKw * 1000
      : null;
    const rcCo2LaserPowerEstimated =
      (mhrRates.co2Laser.selection?.balanced?.candidate as any)?.capabilitySource ===
      'seed';
    const rcCo2LaserParams =
      grade && rcCo2LaserPowerW != null
        ? await this.smLookup.getLaserParams(grade, thk, rcCo2LaserPowerW, 'co2')
        : null;
    const rcCo2LaserCalc =
      cutLengthMm > 0 || pierceCount > 0
        ? await this.resolvePhysicsQuantity(accessToken, {
            machineClass: 'co2_laser',
            process: 'Laser Cutting',
            targetFieldNames: ['Total Time'],
            seedScope: {
              'Cutting Length': cutLengthMm,
              'No Of Starts': pierceCount,
              ...(rcCo2LaserParams?.dataFound
                ? {
                    'Cutting Speed': rcCo2LaserParams.cuttingSpeedMPerMin,
                    'Piercing Time Per Start': rcCo2LaserParams.pierceTimeMin,
                  }
                : {}),
            },
            seedProvenance: {
              'Cutting Length': 'CAD feature extraction — total cut path length',
              'No Of Starts': 'CAD feature extraction — pierce/start count',
              'Cutting Speed':
                `sm_lookup_laser_cut (laser_technology=co2) — ${grade || 'material'}, ${thk}mm sheet` +
                (rcCo2LaserPowerEstimated
                  ? ` at an ESTIMATED (not verified) machine power`
                  : ''),
              'Piercing Time Per Start':
                'sm_lookup_laser_cut (laser_technology=co2) — same row as Cutting Speed',
            },
            seedRefs: laserCutSeedRefs(rcCo2LaserParams),
            lookupTableByField: {
              'Cutting Speed': 'sm_lookup_laser_cut',
              'Piercing Time Per Start': 'sm_lookup_laser_cut',
            },
            ...(rcCo2LaserPowerW == null
              ? {
                  lookupResolutions: {
                    'Cutting Speed': {
                      table: 'sm_lookup_laser_cut',
                      policy: await this.smLookup.resolveLookupPolicy(
                        'sm_lookup_laser_cut',
                        'INTERPOLATE',
                      ),
                      queryParams: [
                        {
                          column: 'laser_power_w',
                          value: `unknown — ${(mhrRates.co2Laser.selection?.balanced?.candidate as any)?.machineName ?? mhrRates.co2Laser.machineName ?? 'the selected laser'} has no verified power_kw on file (never inferred from its name)`,
                        },
                      ],
                      matchedRow: null,
                      nearestRows: [],
                    },
                  },
                }
              : {}),
          })
        : this.emptyPhysicsResult(['Total Time']);
    const rcCo2LaserCycleTimeSec = rcCo2LaserCalc.outputs['Total Time'];

    const rcLaser3dCandidate = mhrRates.laser3d.selection?.balanced?.candidate as any;
    const rcLaser3dPowerW: number | null = rcLaser3dCandidate?.capability?.powerKw
      ? rcLaser3dCandidate.capability.powerKw * 1000
      : null;
    const rcLaser3dParams =
      grade && rcLaser3dPowerW != null
        ? await this.smLookup.getLaserParams(grade, thk, rcLaser3dPowerW, 'fiber')
        : null;
    const rcLaser3dCalc =
      cutLengthMm > 0 || pierceCount > 0
        ? await this.resolvePhysicsQuantity(accessToken, {
            machineClass: 'fiber_laser',
            process: 'Laser Cutting',
            targetFieldNames: ['Total Time'],
            seedScope: {
              'Cutting Length': cutLengthMm,
              'No Of Starts': pierceCount,
              ...(rcLaser3dParams?.dataFound
                ? {
                    'Cutting Speed': rcLaser3dParams.cuttingSpeedMPerMin,
                    'Piercing Time Per Start': rcLaser3dParams.pierceTimeMin,
                  }
                : {}),
            },
            seedProvenance: {
              'Cutting Length': 'CAD feature extraction — total cut path length',
              'No Of Starts': 'CAD feature extraction — pierce/start count',
              'Cutting Speed': `sm_lookup_laser_cut (fiber) — ${grade || 'material'}, ${thk}mm sheet at ${rcLaser3dPowerW ?? 'unknown'} W (selected 3D laser)`,
              'Piercing Time Per Start':
                'sm_lookup_laser_cut (fiber) — same row as Cutting Speed',
            },
            seedRefs: laserCutSeedRefs(rcLaser3dParams),
            lookupTableByField: {
              'Cutting Speed': 'sm_lookup_laser_cut',
              'Piercing Time Per Start': 'sm_lookup_laser_cut',
            },
            ...(rcLaser3dPowerW == null
              ? {
                  lookupResolutions: {
                    'Cutting Speed': {
                      table: 'sm_lookup_laser_cut',
                      policy: await this.smLookup.resolveLookupPolicy(
                        'sm_lookup_laser_cut',
                        'INTERPOLATE',
                      ),
                      queryParams: [
                        {
                          column: 'laser_power_w',
                          value: `unknown — ${rcLaser3dCandidate?.machineName ?? mhrRates.laser3d.machineName ?? 'the selected 3D laser'} has no verified power_kw on file (never inferred from its name)`,
                        },
                      ],
                      matchedRow: null,
                      nearestRows: [],
                    },
                  },
                }
              : {}),
          })
        : this.emptyPhysicsResult(['Total Time']);
    const rcLaser3dCycleTimeSec = rcLaser3dCalc.outputs['Total Time'];

    const [
      rcWaterjetParams,
      rcRouterParams,
      rcOxyfuelParams,
      rcLaserPunchParams,
      rcTurretPunchMachineParams,
      rcPlasmaCutParams,
      rcPlasmaPunchParams,
      rcRollBending2Params,
      rcRollBending3Params,
      rcRollBending4Params,
      rcProgressiveDieSetupMin,
      rcToolingVolumeThresholds,
      rcProgDieToolingVars,
      rcToolingComponentCosts,
    ] = await Promise.all([
      grade ? this.smLookup.getWaterjetParams(grade, thk) : null,
      this.smLookup.getRouterMachineParams(mhrRates.router.machineName),
      grade ? this.smLookup.getOxyfuelParams(grade, thk) : null,
      this.smLookup.getLaserPunchMachineParams(mhrRates.laserPunch.machineName),
      this.smLookup.getTurretPunchMachineParams(
        mhrRates.turret.machineName,
        rcLookupComplexity,
      ),
      this.smLookup.getPlasmaCutParams(mhrRates.plasmaCut.machineName, grade, thk),
      this.smLookup.getPlasmaPunchParams(mhrRates.plasmaPunch.machineName, grade, thk),
      this.smLookup.getRollBendingMachineParams(mhrRates.rollBending2.machineName),
      this.smLookup.getRollBendingMachineParams(mhrRates.rollBending3.machineName),
      this.smLookup.getRollBendingMachineParams(mhrRates.rollBending4.machineName),
      this.smLookup.getProgressiveDieMachineSetupMin(
        mhrRates.progressiveDiePress.machineName,
      ),
      this.smLookup.getToolingAnnualVolumeThresholds(),
      this.smLookup.getProgressiveDieToolingVariables(),
      this.smLookup.getToolingComponentCosts(),
    ]);
    const rcHoleGroupCount = Array.isArray((fg?.summary as any)?.holeGroups)
      ? ((fg?.summary as any).holeGroups as unknown[]).length
      : 0;

    const toolingVolumeFor = (machineClass: string) =>
      hardToolingVolumeCapability(
        machineClass,
        annualVolumeRC,
        rcToolingVolumeThresholds,
      );

    const attachToRoutes = async (
      dto: Omit<RouteComparisonDto, 'recommendedRouteId'>,
    ): Promise<RouteComparisonResponseDto> => {
      const routeWarnings = await Promise.all(
        dto.routes.map(async (route) => {
          this.attachMachineSelections(route.processLines, mhrRates);
          let warnings: string[] = [];
          if (family === 'sheet_metal') {
            warnings = await this.smCatalogOperations.attach({
              lines: route.processLines,
              features: (fg?.feature_graph_v2?.features ?? []) as SheetMetalFeature[],
              threads,
              thicknessMm: sheetThicknessMm,
              family,
              accessToken,
            });
          } else if (family === 'plastic_molded') {
            const plastic = await this.plasticCatalogOperations.attach({
              lines: route.processLines,
              graph: ((fg?.summary as any)?.plasticFeatureGraph ??
                null) as PlasticFeatureGraph | null,
              rules:
                (await this.plasticReferenceService.getReference()).reference
                  ?.featureRules ?? null,
              family,
              accessToken,
            });
            route.featureRecognition = plastic.featureRecognition;
            route.compatibility = routeCompatibility(plastic.featureRecognition);
            warnings = plastic.warnings;
          }
          if (mhrRates.tapping.source !== 'mhr_database') {
            const primaryLine =
              route.processLines.find((l) => l.process === 'Setup') ??
              route.processLines.find(
                (l) => l.processGroup !== STOCK_MACHINING_PROCESS_GROUP && !l.stockStep,
              ) ??
              route.processLines[0];
            const primarySelection = primaryLine
              ? (Object.values(mhrRates) as MHRRateInput[]).find(
                  (r) =>
                    r &&
                    typeof r.machineClass === 'string' &&
                    r.machineClass === primaryLine.machineClass,
                )?.selection
              : undefined;
            const tapSelection =
              this.synthesizeInheritedTappingSelection(primarySelection);
            for (const line of route.processLines) {
              if (line.process === 'Tapping') line.machineSelection = tapSelection;
            }
          }
          return warnings;
        }),
      );
      dto.comparisonWarnings.push(...new Set(routeWarnings.flat()));
      if (family === 'plastic_molded') assignMoldingRouteBadges(dto.routes);
      this.rates.appendRateWarnings(
        {
          processLines: dto.routes.flatMap((r) => r.processLines),
          warnings: dto.comparisonWarnings,
        },
        location,
      );
      if (localCurrencyOut) {
        localCurrencyOut.routes = JSON.parse(
          JSON.stringify(dto.routes),
        ) as RouteResultDto[];
        localCurrencyOut.localCurrency = locInfo.code;
      }
      const normalized = this.normalizeRouteComparisonToCurrency(
        dto,
        rates,
        locInfo.code,
        item.scenarioOverrides,
      );
      const recommendation =
        family === 'plastic_molded'
          ? moldingRecommendation(
              normalized.routes.filter(isRecommendable),
              resolveScenarioMoldingRoute(item.scenarioOverrides),
            )
          : {
              routeId:
                selectRecommendedRoute(normalized.routes.filter(isRecommendable))
                  ?.routeId ?? null,
              basis: undefined,
              note: null,
            };
      return {
        ...normalized,
        comparisonWarnings: recommendation.note
          ? [...normalized.comparisonWarnings, recommendation.note]
          : normalized.comparisonWarnings,
        ...(recommendation.basis ? { rankingBasis: recommendation.basis } : {}),
        recommendedRouteId: recommendation.routeId,
        noCompatibleProcessMessage: noCompatibleProcess(normalized.routes)
          ? NO_COMPATIBLE_PROCESS_MESSAGE
          : null,
        resolvedInputs: costingInputs,
      };
    };

    const cncSurfaceTreatmentDbRate = null;
    const waterjetAbrasivePricePerKg = await this.resolveConsumablePrice(
      accessToken,
      'garnet_abrasive',
      location,
      locInfo.code,
      rates,
    );

    if (isMachiningFamily(family)) {
      const routeMatClass = detectMaterialClass(grade);
      const [
        routeDeburrParams,
        routeCylindricalGrindingParams,
        routeInternalGrindingParams,
        routeJigBoreTable,
        routeKeywayBroach,
        routeWireEdmParams,
        routeWorkbook,
      ] = await Promise.all([
        this.machiningLookup.getDeburrParams(routeMatClass),
        this.machiningLookup.getCylindricalGrindingParams(routeMatClass),
        this.machiningLookup.getInternalGrindingParams(routeMatClass),
        this.machiningLookup.getFinishBoringTable(),
        this.machiningLookup.getKeywayBroachReference(),
        this.machiningLookup.getWireEdmParams(routeMatClass),
        this.machiningWorkbookInput(rates, locInfo.code),
      ]);
      const routeDeburrLinearSpeed = routeDeburrParams.dataFound
        ? routeDeburrParams.linearSpeedMmPerSec
        : null;
      const stockMaterial: StockRouteMaterial = {
        usdToLocal: locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code),
        fx: rates,
        material: {
          name: rcMaterialRecord?.name ?? null,
          grade,
          densityKgM3: materialDensityKgM3,
          pricesPerKg: resolvedMaterial.stockFormPricesPerKg,
          priceBorrowedFrom: resolvedMaterial.stockFormPriceBorrowedFrom,
          record: rcMaterialRecord
            ? {
                id: rcMaterialRecord.id,
                name: rcMaterialRecord.name,
                densityColumn: rcMaterialRecord.columns.densityKgM3,
              }
            : null,
        },
      };
      const routeWorkholding = await this.machiningWorkholdingInput(
        grade,
        graphFeaturesOf(fg),
        {
          item,
          fg,
          family,
          location,
          accessToken,
          rates,
          localCode: locInfo.code,
          mill: mhrRates.mill3ax,
          annualVolume,
          productionLifeYears,
        },
      );
      if (family === 'milled') {
        return attachToRoutes(
          await this.buildMilledRoutes(
            id,
            item,
            fg,
            summary,
            grade,
            materialCostPerKg,
            materialDensityKgM3,
            materialSource,
            mhrRates,
            batchSize,
            comparisonWarnings,
            locInfo,
            location,
            stockMaterial,
            cncSurfaceTreatmentDbRate,
            routeDeburrLinearSpeed,
            routeJigBoreTable,
            routeCylindricalGrindingParams,
            routeInternalGrindingParams,
            routeKeywayBroach,
            routeWireEdmParams,
            accessToken,
            routeWorkbook,
            routeWorkholding,
          ),
        );
      }
      const turned = await this.buildTurnedRoutes(
        id,
        item,
        fg,
        summary,
        grade,
        materialCostPerKg,
        materialDensityKgM3,
        materialSource,
        mhrRates,
        batchSize,
        comparisonWarnings,
        locInfo,
        location,
        stockMaterial,
        cncSurfaceTreatmentDbRate,
        routeDeburrLinearSpeed,
        routeCylindricalGrindingParams,
        routeInternalGrindingParams,
        routeJigBoreTable,
        routeKeywayBroach,
        routeWireEdmParams,
        routeWorkbook,
        accessToken,
        family as MachiningFamily,
        routeWorkholding,
      );
      const millable = new Set(
        (await this.machiningVerdicts('primary_milling', fg, location, accessToken))
          .filter((m) => m.verdict?.status === 'compatible')
          .map((m) => m.cls),
      );
      if (millable.size > 0) {
        const milled = await this.buildMilledRoutes(
          id,
          item,
          fg,
          summary,
          grade,
          materialCostPerKg,
          materialDensityKgM3,
          materialSource,
          mhrRates,
          batchSize,
          [],
          locInfo,
          location,
          stockMaterial,
          cncSurfaceTreatmentDbRate,
          routeDeburrLinearSpeed,
          routeJigBoreTable,
          routeCylindricalGrindingParams,
          routeInternalGrindingParams,
          routeKeywayBroach,
          routeWireEdmParams,
          accessToken,
          routeWorkbook,
          routeWorkholding,
        );
        turned.routes.push(
          ...milled.routes
            .filter((r) => millable.has(r.routeId))
            .map((r) => ({
              ...r,
              badges: { lowestCost: false, fastest: false, bestQuality: false },
            })),
        );
        BomItemCostingService.badgeLowestCost(turned.routes);
      }
      return attachToRoutes(turned);
    }
    if (family === 'unknown') {
      return {
        bomItemId: id,
        batchSize,
        resolvedInputs: costingInputs,
        recommendedRouteId: null,
        materialCost: 0,
        materialGrade: grade ?? '',
        grossWeightKg: 0,
        materialCostPerKg: 0,
        materialSource,
        currency: locInfo.code,
        currencySymbol: locInfo.symbol,
        routes: [
          {
            routeId: '3_axis_mill' as const,
            routeLabel: 'Upload 3D Model for Routing',
            processFamily: 'cutting' as const,
            toolingVolumeNote: null,
            autoRoutable: true,
            processLines: [],
            materialCost: 0,
            abrasiveCost: 0,
            totalProcessCost: 0,
            isFeasible: false,
            dataComplete: true,
            dataGaps: [],
            totalCost: null,
            cycleTimes: {
              cuttingMin: 0,
              pressBrakeMin: 0,
              tappingMin: 0,
              deburrMin: 0,
              totalMin: 0,
            },
            badges: { lowestCost: false, fastest: false, bestQuality: false },
            capability: {
              cuttingCapable: false,
              pressBrakeCapable: false,
              overallCapable: false,
              confidence: 'low' as const,
              estimatedTonnage: null,
              reasonCodes: [],
              warnings: ['No 3D model analysed'],
            },
            warnings: [
              'Upload a 3D model to generate accurate process routes and cost estimates.',
            ],
            ratesSource: 'none',
          },
        ],
        comparisonWarnings: [
          'No 3D model analysed — upload a STEP/STL file for accurate routing.',
        ],
      };
    }
    if (family === 'plastic_molded') {
      const plastic = await this.plasticRouteComparison.compare({
        item,
        summary,
        grade,
        mhrRates,
        rates,
        location,
        batchSize,
        annualVolume,
        productionLifeYears,
        accessToken,
        locationInfo: locInfo,
        comparisonWarnings,
        material: resolvedMaterial,
      });
      return attachToRoutes({
        bomItemId: id,
        batchSize,
        materialCost: plastic.materialCost,
        materialGrade: grade ?? '',
        grossWeightKg: plastic.grossWeightKg,
        materialCostPerKg,
        materialSource,
        currency: locInfo.code,
        currencySymbol: locInfo.symbol,
        routes: plastic.routes,
        comparisonWarnings: plastic.comparisonWarnings,
        materialNote: plastic.materialNote,
        drawingCadConsistency,
      });
    }

    if (family !== 'sheet_metal') {
      return {
        bomItemId: id,
        batchSize,
        resolvedInputs: costingInputs,
        recommendedRouteId: null,
        materialCost: 0,
        materialGrade: grade ?? '',
        grossWeightKg: 0,
        materialCostPerKg: 0,
        materialSource,
        currency: locInfo.code,
        currencySymbol: locInfo.symbol,
        routes: [],
        comparisonWarnings: [`Route comparison not available for part family: ${family}`],
      };
    }

    if (flatPatternAreaMm2 === 0)
      comparisonWarnings.push('Flat pattern area is 0 — material cost may be inaccurate');
    if (sheetThicknessMm === 0)
      comparisonWarnings.push(
        'Sheet thickness is 0 — cutting speed lookup defaulting to 2.0 mm',
      );

    const pbCapability = checkMachineCapability(
      mhrRates.pressBrake.machineClass,
      mhrRates.pressBrake.commodityCode,
      capabilityGeometry,
      mhrRates.pressBrake.selection?.balanced?.candidate?.capability,
      mhrRates.pressBrake.selection?.balanced?.candidate?.capabilitySource,
    );

    const CONF_RANK = { high: 2, medium: 1, low: 0 } as const;
    const minConf = (
      a: 'high' | 'medium' | 'low',
      b: 'high' | 'medium' | 'low',
    ): 'high' | 'medium' | 'low' => (CONF_RANK[a] <= CONF_RANK[b] ? a : b);
    const mergeCuttingAndPressBrakeCapability = (
      cutting: MachineCapabilityCheck,
      pb: MachineCapabilityCheck | null,
    ): RouteCapability => ({
      cuttingCapable: cutting.capable,
      pressBrakeCapable: pb ? pb.capable : true,
      overallCapable: pb ? cutting.capable && pb.capable : cutting.capable,
      confidence: pb ? minConf(cutting.confidence, pb.confidence) : cutting.confidence,
      estimatedTonnage: pb ? pb.estimatedTonnage : cutting.estimatedTonnage,
      reasonCodes: pb ? [...cutting.reasonCodes, ...pb.reasonCodes] : cutting.reasonCodes,
      warnings: pb ? [...cutting.reasons, ...pb.reasons] : cutting.reasons,
    });

    const [
      rcOpSetupTimes,
      rcAbrasiveRate,
      rcRealAbrasiveRate,
      rcHandlingAllowance,
      rcNozzleRate,
    ] = await Promise.all([
      this.smLookup.getOpSetupTimes(),
      this.smLookup.getWaterjetAbrasiveRate(),
      this.smLookup.getWaterjetAbrasiveRateForMachine(mhrRates.waterjet.machineName),
      this.smLookup.getHandlingAllowanceUsd('turret_punch', grossWeightKg),
      this.waterjetNozzleRate(locInfo.code, rates),
    ]);
    const effectiveAbrasiveRate = rcRealAbrasiveRate.dataFound
      ? rcRealAbrasiveRate
      : rcAbrasiveRate;
    const rcPbSetupMin = this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'press_brake');
    if (!rcPbSetupMin.dataFound) {
      comparisonWarnings.push(
        "Press brake setup time from fallback — seed sm_lookup_op_setup_time for 'press_brake'",
      );
    }
    if (!effectiveAbrasiveRate.dataFound) {
      comparisonWarnings.push(
        'Waterjet abrasive consumption rate from fallback — seed sm_lookup_waterjet_abrasive_rate, or add this machine to the machine library reference data',
      );
    }

    const pbLines: ProcessLineCost[] = [];
    let pressBrakeMin = 0;
    const rcBendLengthMm = capabilityGeometry.bendLengthMm;
    if (bendCount > 0 && rcBendLengthMm == null) {
      pbLines.push(
        noCostFeatureLine({
          reason: `Press Brake: ${bendCount} bend${bendCount === 1 ? '' : 's'} not costed, because the bend line length is not known (no bend was measured or read, and the flat blank has no size), so the press cannot be sized.`,
          processGroup: SHEET_METAL_PROCESS_GROUP,
        }),
      );
    } else if (bendCount > 0 && rcBendLengthMm != null) {
      const rcBendComplexity: 'simple' | 'complex' =
        ((item as any).complexity ?? fg?.summary?.complexity) === 'complex'
          ? 'complex'
          : 'simple';
      const rcBendTonnage = Math.ceil(
        recommendedBendTonnage(utsMpa, thk, rcBendLengthMm) ?? 0,
      );
      const rcBendStrokeTonnage = this.rates.resolveStrokeLookupTonnage(
        rcBendTonnage,
        mhrRates.pressBrake,
      );
      const [rcStrokeResult, rcHandlingResult, rcBrakeSetupResult] = await Promise.all([
        this.smLookup.getManualStrokeTimeForPressBrake(
          thk,
          rcBendStrokeTonnage,
          rcBendComplexity,
          mhrRates.pressBrake.machineName,
        ),
        this.smLookup.getHandlingTime(
          ((flatPatternAreaMm2 * thk) / 1e9) * materialDensityKgM3 * 1.05,
        ),
        this.smLookup.getToolSetupTime('brake', Math.min(rcBendLengthMm, 500)),
      ]);
      if (!rcStrokeResult.dataFound) {
        comparisonWarnings.push(
          'Press brake stroke time from fallback — seed sm_lookup_manual_stroke for accurate cycle times.',
        );
      }
      if (!rcHandlingResult.dataFound) {
        comparisonWarnings.push(
          'Material handling time from fallback — seed sm_lookup_handling_time for accurate estimates.',
        );
      }
      if (!rcBrakeSetupResult.dataFound) {
        comparisonWarnings.push(
          'Press brake tool setup time from fallback — seed sm_lookup_tool_setup for accurate estimates.',
        );
      }

      const rcBendCalc = await this.resolvePhysicsQuantity(accessToken, {
        machineClass: 'press_brake',
        process: 'Press Brake',
        targetFieldNames: ['Cycle Time', 'Setup Time'],
        seedScope: {
          Thickness: thk,
          'Bending Line Length': rcBendLengthMm,
          'Shoulder Width': bendShoulderWidthMm(thk),
          ...(utsMpa != null ? { UTS: utsMpa } : {}),
          'No Of Bends': bendCount,
          ...(rcStrokeResult.dataFound
            ? { 'Time Per Stroke': rcStrokeResult.secondsPerBend }
            : {}),
          ...(rcHandlingResult.dataFound
            ? { 'Sheet Loading Time': rcHandlingResult.minutes }
            : {}),
          ...(rcBrakeSetupResult.dataFound
            ? { 'Tool Loading Time': rcBrakeSetupResult.minutes }
            : {}),
          'Lot Size': batchSize,
        },
        seedProvenance: {
          Thickness: 'BOM sheet thickness',
          'Bending Line Length': 'CAD/BOM part geometry — max bend length',
          'Shoulder Width': `8 × sheet thickness: ${BEND_SHOULDER_RULE_SOURCE}`,
          UTS: 'raw_materials — material grade Ultimate Tensile Strength',
          'No Of Bends': 'CAD/drawing feature extraction — bend count',
          'Time Per Stroke': this.rates.describeStrokeTimeProvenance(
            thk,
            rcBendComplexity,
            rcStrokeResult.resolution,
            rcStrokeResult.roundedFromTonnage,
          ),
          'Sheet Loading Time': 'sm_lookup_handling_time — part weight estimate',
          'Tool Loading Time': 'sm_lookup_tool_setup — brake tool length',
          'Lot Size': 'Batch size for this route comparison',
        },
        lookupTableByField: {
          'Time Per Stroke': 'sm_lookup_manual_stroke',
          'Sheet Loading Time': 'sm_lookup_handling_time',
          'Tool Loading Time': 'sm_lookup_tool_setup',
        },
        lookupResolutions: {
          'Time Per Stroke': rcStrokeResult.resolution,
        },
        seedRefs: pressBrakeSeedRefs({
          stroke: rcStrokeResult,
          handling: rcHandlingResult,
          toolSetup: rcBrakeSetupResult,
          material: rcMaterialRecord,
          utsFromRecord: rcUtsSource === 'db',
          machineName: mhrRates.pressBrake.machineName,
          uts: { mpa: utsMpa, grade },
          thickness: {
            mm: thk,
            ref: sheetThicknessRef({
              scenarioOverrides: item.scenarioOverrides,
              detectedMm: summary.sheetThicknessMm,
              bomMm: item.sheetThicknessMm,
              fallbackMm: 2.0,
            }),
          },
        }),
      });

      if (rcBendCalc.calculatorId)
        rcTraces.set(rcBendCalc.calculatorId, rcBendCalc.trace);
      const pbRate = mhrRates.pressBrake;
      const rcCycleTimeSec = rcBendCalc.outputs['Cycle Time'];
      const rcSetupTimeSec = rcBendCalc.outputs['Setup Time'];
      const pbResult = computePressBrakeCost({
        bendCount,
        batchSize,
        rate: pbRate,
        cycleTimeSecFromCalculator:
          typeof rcCycleTimeSec === 'number' ? rcCycleTimeSec : undefined,
        setupTimeMinFromCalculator:
          typeof rcSetupTimeSec === 'number' ? rcSetupTimeSec : undefined,
        operationSetupMin: rcPbSetupMin.minutes ?? null,
        calculatorId: rcBendCalc.calculatorId,
        calculatorVersion: rcBendCalc.calculatorVersion,
        physicsGap: rcBendCalc.gap,
        confidence: rcBendCalc.confidence,
        ...rcEMithranCtx,
      });
      comparisonWarnings.push(...pbResult.warnings);
      pbLines.push(...pbResult.processLines);
      pressBrakeMin = pbResult.cycleTimeMin;
    }

    let rcDeburrPhysics: ManufacturingPhysicsResult | null = null;
    const routeCompareProcessIdentities = await this.rates.resolveProcessIdentities(
      accessToken,
      [
        mhrRates.deburring.machineClass,
        mhrRates.tapping.machineClass,
        mhrRates.laser.machineClass,
        mhrRates.fiberLaser.machineClass,
        mhrRates.co2Laser.machineClass,
        mhrRates.laser3d.machineClass,
        mhrRates.turret.machineClass,
        mhrRates.waterjet.machineClass,
        mhrRates.router.machineClass,
        mhrRates.oxyfuelCut.machineClass,
        mhrRates.shear.machineClass,
        mhrRates.cutToLength.machineClass,
        mhrRates.laserPunch.machineClass,
        mhrRates.plasmaCut.machineClass,
        mhrRates.plasmaPunch.machineClass,
        mhrRates.standardPress.machineClass,
        mhrRates.tandemPress.machineClass,
        mhrRates.progressiveDiePress.machineClass,
        mhrRates.rollBending2.machineClass,
        mhrRates.rollBending3.machineClass,
        mhrRates.rollBending4.machineClass,
        mhrRates.holeForming.machineClass,
        mhrRates.inspection.machineClass,
      ],
      family,
    );

    const cutFeatureCoverage = await this.resolveCutFeatureCoverage(accessToken);
    const blankCapableClasses =
      cutFeatureCoverage === null
        ? null
        : new Set(
            [...cutFeatureCoverage]
              .filter(([, features]) => features.has('Blank'))
              .map(([cls]) => cls),
          );
    if (cutFeatureCoverage === null) {
      comparisonWarnings.push(
        'Cutting-capability taxonomy unavailable (process_taxonomy_operations) — every route is treated as producing its own blank and every hole it needs, so a route that in fact cannot is not being held back from the recommendation.',
      );
    }
    const partCutFeatures = requiredCutFeatures(fg?.feature_graph_v2?.features);

    try {
      const registeredCuttingClasses = new Set(
        getEnginesForFamily('sheet_metal_cutting').map((e) => e.machineClass),
      );
      const { data: cuttingCatalogRows } = await this.databaseService
        .getClient(accessToken)
        .from('process_calculator_mappings')
        .select('machine_class, operation')
        .eq('process_group', 'Sheet Metal')
        .in('process_route', [
          'Sheet Cutting',
          'Laser Cutting',
          'Cutting',
          'Sheet Metal Fabrication',
        ])
        .eq('is_active', true)
        .not('machine_class', 'is', null);
      const ungatedOps = [
        ...new Set(
          (cuttingCatalogRows ?? [])
            .filter((r: any) => !registeredCuttingClasses.has(r.machine_class))
            .map((r: any) => r.operation),
        ),
      ];
      if (ungatedOps.length > 0) {
        comparisonWarnings.push(
          `${ungatedOps.length} catalog cutting operation(s) have no cost engine implemented yet (${ungatedOps.join(', ')}) — not offered as a route`,
        );
      }
    } catch (err: any) {
      this.logger.warn(`Disclosed cutting-gap check failed: ${err.message}`);
    }

    if (cutLengthMm > 0) {
      const rcDeburrCalc = await this.resolveDeburrCalc(accessToken, mhrRates.deburring);
      rcDeburrPhysics = rcDeburrCalc;
      if (rcDeburrCalc.calculatorId)
        rcTraces.set(rcDeburrCalc.calculatorId, rcDeburrCalc.trace);
    }

    let rcInspection: ReturnType<typeof finalizeInspectionLine> | null = null;
    {
      const [rcInspectionOperationDefaults, rcInspectionRules, rcSamplingResult] =
        await Promise.all([
          this.smLookup.getInspectionOperationDefaults(),
          this.inspectionKnowledge.getInspectionRules(accessToken),
          this.smLookup.getSamplingRate(batchSize),
        ]);
      const rcHoleDiameters = (summary.holeDiameters ?? []) as number[];
      const rcBendLengths = (summary.bendLengths ?? []) as number[];
      const rcBendRadii = (summary.bendRadii ?? []) as number[];
      const rcDrawingIntel = (item.drawingIntelligence ?? null) as Record<
        string,
        any
      > | null;
      const rcGdtCallouts = resolveGdtCallouts(fg, item.drawingIntelligence);
      const rcCmmRate = await this.rates.resolveCmmSpecificRate(
        accessToken,
        location,
        rates,
        comparisonWarnings,
      );
      const rcGenericInspectionRate = await this.rates.resolveGenericInspectionRate(
        accessToken,
        location,
        rates,
        comparisonWarnings,
      );
      const rcInspectionInput: InspectionInput = {
        holes:
          rcHoleDiameters.length > 0
            ? rcHoleDiameters.map((d) => ({ diameterMm: d }))
            : Array.from({ length: boundedFeatureCount(holeCount) }, () => ({})),
        bends:
          rcBendLengths.length > 0
            ? rcBendLengths.map((len, i) => ({ lengthMm: len, radiusMm: rcBendRadii[i] }))
            : Array.from({ length: boundedFeatureCount(bendCount) }, () => ({})),
        sheetThicknessMm,
        hasOverallDimensions:
          (flatPatternLengthMm ?? 0) > 0 &&
          (flatPatternWidthMm ?? 0) > 0 &&
          (((item as any).maxHeight ?? 0) as number) > 0,
        threads,
        generalTolerances: (rcDrawingIntel?.general_tolerances ?? null) as string | null,
        toleranceConfidence: Number(rcDrawingIntel?.tolerance_confidence ?? 0),
        gdtCallouts: rcGdtCallouts,
        inspectionRules: rcInspectionRules,
        operationDefaults: rcInspectionOperationDefaults,
        inspectionStrategy: 'sampling',
        samplingRate: rcSamplingResult.rate,
        batchSize,
        rate: rcGenericInspectionRate,
        cmmRate: rcCmmRate,
        qaInspectorRatePerHr: mhrRates.qaInspectorRate ?? null,
        processIdentity: routeCompareProcessIdentities[mhrRates.inspection.machineClass],
      };
      const rcInspectionPlan = planInspection(rcInspectionInput);
      const rcInspectionCalc = rcInspectionPlan.skip
        ? this.emptyPhysicsResult(['Total Time'])
        : await this.resolvePhysicsQuantity(accessToken, {
            machineClass: mhrRates.inspection.machineClass,
            process: 'Inspection',
            targetFieldNames: ['Total Time'],
            seedScope: {
              'Visual Pass Base': rcInspectionPlan.visualPassBaseSec,
              'Holes to Inspect': rcInspectionPlan.holesToInspect,
              'Hole Check Time': rcInspectionPlan.holeCheckSec,
              'Bends to Inspect': rcInspectionPlan.bendsToInspect,
              'Bend Check Time': rcInspectionPlan.bendCheckSec,
              'Threads to Inspect': rcInspectionPlan.threadsToInspect,
              'Thread Gauge Time': rcInspectionPlan.threadGaugeSec,
              'Has Thickness Check': rcInspectionPlan.hasThicknessCheck ? 1 : 0,
              'Thickness Check Time': rcInspectionPlan.thicknessCheckSec,
              'Has Dimension Check': rcInspectionPlan.hasDimensionCheck ? 1 : 0,
              'Dimension Check Time': rcInspectionPlan.dimensionCheckSec,
            },
            seedProvenance: inspectionSeedProvenance(rcInspectionPlan),
            seedRefs: inspectionSeedRefs(rcInspectionPlan, rcInspectionInput),
          });
      const rcInspectionResult = finalizeInspectionLine(
        rcInspectionInput,
        rcInspectionPlan,
        {
          cycleTimeSec: rcInspectionCalc.outputs['Total Time'],
          calculatorId: rcInspectionCalc.calculatorId,
          calculatorVersion: rcInspectionCalc.calculatorVersion,
          gap: rcInspectionCalc.gap,
          confidence: rcInspectionCalc.confidence,
        },
      );
      rcInspection = rcInspectionResult;
      if (rcInspectionCalc.calculatorId)
        rcTraces.set(rcInspectionCalc.calculatorId, rcInspectionCalc.trace);
    }

    const rcTappingPhysics =
      threads.length > 0
        ? await this.resolveTappingCycleTimeSec(
            accessToken,
            threads.map((t) => ({ ...t, depthMm: undefined })),
            sheetThicknessMm,
            grade,
          )
        : null;

    const rcOpSetupMinByOp = {
      tapping: this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'tapping').minutes,
      counterbore: this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'counterbore').minutes,
      countersink: this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'countersink').minutes,
      pem_insertion: this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'pem_insertion')
        .minutes,
      burring: this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'burring').minutes,
      ream: this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'ream').minutes,
    };

    const rcSecondary = await this.resolveSecondaryHoleOperationInputs(accessToken, {
      summary,
      sheetThicknessMm,
      materialGrade: grade,
      threads,
      utsMpa,
      strokeComplexity:
        ((item as any).complexity ?? fg?.summary?.complexity) === 'complex'
          ? 'complex'
          : 'simple',
      holeFormingRate: mhrRates.holeForming,
      holeDiametersMm: (summary.holeDiameters ?? []) as number[],
      holeCount,
      tightestToleranceMm: ((item as any).tightestToleranceMm ?? null) as number | null,
      thicknessRef: sheetThicknessRef({
        scenarioOverrides: item.scenarioOverrides,
        detectedMm: summary.sheetThicknessMm,
        bomMm: item.sheetThicknessMm,
      }),
      utsRef: utsRef({
        material: rcMaterialRecord,
        fromRecord: rcUtsSource === 'db',
        mpa: utsMpa,
        grade,
      }),
    });
    comparisonWarnings.push(...rcSecondary.warnings);

    const rcFeatureDriven = composeFeatureDrivenOperations(
      {
        batchSize,
        cutLengthMm,
        threads,
        location,
        holeCount,
        opSetupMinByOp: rcOpSetupMinByOp,
        mhrRates,
        processIdentityByMachineClass: routeCompareProcessIdentities,
        inspectionResult: rcInspection ?? undefined,
        surfaceTreatment: null,
        surfaceAreaMm2: (item.surfaceArea ?? 0) as number,
        surfaceTreatmentDbRate: cncSurfaceTreatmentDbRate,
        deburrCycleTimeSecFromCalculator:
          typeof rcDeburrPhysics?.outputs['Total Time'] === 'number'
            ? (rcDeburrPhysics.outputs['Total Time'] as number)
            : undefined,
        deburrCalculatorId: rcDeburrPhysics?.calculatorId ?? null,
        deburrCalculatorVersion: rcDeburrPhysics?.calculatorVersion ?? null,
        deburrPhysicsGap: rcDeburrPhysics?.gap ?? null,
        deburrConfidence: rcDeburrPhysics?.confidence,
        tappingCycleTimeSecFromCalculator:
          typeof rcTappingPhysics?.cycleTimeSec === 'number'
            ? rcTappingPhysics.cycleTimeSec
            : undefined,
        tappingCalculatorId: rcTappingPhysics?.calculatorId ?? null,
        tappingCalculatorVersion: rcTappingPhysics?.calculatorVersion ?? null,
        tappingPhysicsGap: rcTappingPhysics?.gap ?? null,
        tappingConfidence: rcTappingPhysics?.confidence,
        extrudedFlangeCount: rcSecondary.extrudedFlangeCount,
        burringCycleTimeSecFromCalculator:
          typeof rcSecondary.burringTotalSec === 'number'
            ? rcSecondary.burringTotalSec
            : undefined,
        burringCalculatorId: rcSecondary.burringCalc.calculatorId,
        burringCalculatorVersion: rcSecondary.burringCalc.calculatorVersion,
        burringPhysicsGap: rcSecondary.burringCalc.gap,
        burringConfidence: rcSecondary.burringCalc.confidence,
        counterboreCount: rcSecondary.counterboreCount,
        counterboreCycleTimeSecFromCalculator: rcSecondary.counterboreCalc.cycleTimeSec,
        counterboreCalculatorId: rcSecondary.counterboreCalc.calculatorId,
        counterboreCalculatorVersion: rcSecondary.counterboreCalc.calculatorVersion,
        counterborePhysicsGap: rcSecondary.counterboreCalc.gap,
        counterboreConfidence: rcSecondary.counterboreCalc.confidence,
        countersinkCount: rcSecondary.countersinkCount,
        countersinkCycleTimeSecFromCalculator: rcSecondary.countersinkCalc.cycleTimeSec,
        countersinkCalculatorId: rcSecondary.countersinkCalc.calculatorId,
        countersinkCalculatorVersion: rcSecondary.countersinkCalc.calculatorVersion,
        countersinkPhysicsGap: rcSecondary.countersinkCalc.gap,
        countersinkConfidence: rcSecondary.countersinkCalc.confidence,
        pemCount: rcSecondary.pemCount,
        pemCycleTimeSecFromCalculator: rcSecondary.pemTotalSec,
        pemCalculatorId: rcSecondary.pemCalculatorId,
        pemCalculatorVersion: rcSecondary.pemCalculatorVersion,
        pemPhysicsGap: rcSecondary.pemGap,
        pemConfidence: rcSecondary.pemConfidence,
        tightestToleranceMm: ((item as any).tightestToleranceMm ?? null) as number | null,
        reamCycleTimeSecFromCalculator: rcSecondary.reamCycleTimeSec,
        reamCalculatorId: rcSecondary.reamCalculatorId,
        reamCalculatorVersion: rcSecondary.reamCalculatorVersion,
        reamPhysicsGap: rcSecondary.reamGap,
        reamConfidence: rcSecondary.reamConfidence,
      },
      rcEMithranCtx,
    );
    comparisonWarnings.push(...rcFeatureDriven.warnings);
    const tappingMin = rcFeatureDriven.cycleMinutes.tappingMin;
    const deburrMin = rcFeatureDriven.cycleMinutes.deburrMin;

    const rcDrawnShell = drawnShellFromFeatures(fg?.feature_graph_v2?.features);
    const rcDrawnShellReason = drawnShellNeedsDrawing(rcDrawnShell);

    const assembleRoute = (
      routeId: RouteId,
      routeLabel: string,
      cuttingLines: ProcessLineCost[],
      cuttingMin: number,
      abrasiveCost: number,
      routeWarnings: string[],
      capability: RouteCapability,
      processFamily: 'cutting' | 'forming',
      machineClass: string,
    ): RouteResultDto => {
      const includePressBrake = shouldAddSeparatePressBrakeLine(processFamily);
      const allLinesCore = composeOperationSequence({
        coreCutting: cuttingLines,
        coreForming: includePressBrake ? pbLines : [],
        featureDriven: rcFeatureDriven,
      });

      const progDieToolingResult =
        machineClass === 'progressive_die_press' || machineClass === 'tandem_press'
          ? computeProgressiveDieToolingCost({
              machineClass,
              holeGroupCount: rcHoleGroupCount,
              threadGroupCount: threads.length,
              bendCount,
              extrudedFlangeCount: rcSecondary.extrudedFlangeCount,
              batchSize,
              annualVolume: annualVolumeRC,
              productionLifeYears,
              componentCosts: rcToolingComponentCosts,
              markupPct: rcProgDieToolingVars.toolingMarkupPct,
              sgAndAPct: rcProgDieToolingVars.sgAndAPct,
              profitPct: rcProgDieToolingVars.profitPct,
              buildHourVariables: rcProgDieToolingVars,
            })
          : null;
      const progDieToolingLines = progDieToolingResult
        ? buildProgressiveDieToolingLine(
            machineClass as 'progressive_die_press' | 'tandem_press',
            progDieToolingResult,
          )
        : [];
      const allLines = [...allLinesCore, ...progDieToolingLines];

      const progDieToolingGap = progDieToolingResult
        ? progressiveDieToolingDataGap(machineClass, progDieToolingResult)
        : null;
      const dataGaps = [
        ...findRouteDataGaps(allLines),
        ...(progDieToolingGap ? [progDieToolingGap] : []),
      ];
      const totalProcessCost = r2(allLines.reduce((s, l) => s + l.totalCost, 0));
      const totalCost = r2(materialCost + totalProcessCost);
      const { totalCo2Kg, totalProcessEnergyKwh, wasteCostInr, sustainabilityScore } =
        computeSustainability(
          grade,
          materialCostPerKg,
          netWeightKg,
          grossWeightKg,
          batchSize,
          allLines,
        );
      const effectivePressBrakeMin = includePressBrake ? pressBrakeMin : 0;

      const rollGeom = rollBendingGeometryCapability(
        machineClass,
        bendCount,
        rcRolledFormCount,
      );
      const cutCoverage =
        processFamily === 'cutting'
          ? cuttingFeatureCoverage(machineClass, partCutFeatures, cutFeatureCoverage)
          : { capable: true as const };
      const routeCapabilityWarnings = [
        ...capability.warnings,
        ...(rollGeom.capable ? [] : [rollGeom.reason]),
        ...(cutCoverage.capable ? [] : [cutCoverage.reason]),
      ];

      const producesBlank = routeProducesBlank(machineClass, blankCapableClasses);
      const rolledFormWarning = rolledFormNeedsRollBender(
        processFamily,
        machineClass,
        rcRolledFormCount,
      );
      const toolingVolume = toolingVolumeFor(machineClass);

      return {
        routeId,
        routeLabel,
        processFamily,
        toolingVolumeNote: toolingVolume.note,
        autoRoutable: isAutoRoutable(processFamily, toolingVolume),
        processLines: allLines,
        materialCost,
        abrasiveCost,
        totalProcessCost,
        isFeasible:
          capability.overallCapable &&
          rollGeom.capable &&
          cutCoverage.capable &&
          !rcDrawnShellReason &&
          toolingVolume.capable,
        producesBlank,
        dataComplete: dataGaps.length === 0,
        dataGaps,
        totalCost,
        cycleTimes: {
          cuttingMin: r2(cuttingMin),
          pressBrakeMin: r2(effectivePressBrakeMin),
          tappingMin: r2(tappingMin),
          deburrMin: r2(deburrMin),
          totalMin: r2(cuttingMin + effectivePressBrakeMin + deburrMin + tappingMin),
        },
        badges: { lowestCost: false, fastest: false, bestQuality: false },
        capability: { ...capability, warnings: routeCapabilityWarnings },
        warnings: [
          ...routeWarnings,
          ...(!includePressBrake && bendCount > 0
            ? [
                'Bending performed in-process by this press/roll (real registered catalog capability) — no separate Press Brake operation added.',
              ]
            : []),
          ...(producesBlank
            ? []
            : [
                'This process has no blanking operation in the catalog — the blank must be produced by a separate upstream cutting operation, which this route does not include or price.',
              ]),
          ...(rolledFormWarning ? [rolledFormWarning] : []),
          ...(rcDrawnShellReason ? [rcDrawnShellReason] : []),
          ...(toolingVolume.reason ? [toolingVolume.reason] : []),
          ...(progDieToolingResult?.warnings ?? []),
        ],
        ratesSource: RATES_SOURCE_LABEL,
        sustainability: {
          totalCo2Kg,
          totalProcessEnergyKwh,
          wasteCostInr,
          sustainabilityScore,
        },
      };
    };

    const mhrRatesByClass = new Map<string, MHRRateInput>([
      [mhrRates.laser.machineClass, mhrRates.laser],
      [mhrRates.fiberLaser.machineClass, mhrRates.fiberLaser],
      [mhrRates.co2Laser.machineClass, mhrRates.co2Laser],
      [mhrRates.laser3d.machineClass, mhrRates.laser3d],
      [mhrRates.turret.machineClass, mhrRates.turret],
      [mhrRates.waterjet.machineClass, mhrRates.waterjet],
      [mhrRates.router.machineClass, mhrRates.router],
      [mhrRates.oxyfuelCut.machineClass, mhrRates.oxyfuelCut],
      [mhrRates.shear.machineClass, mhrRates.shear],
      [mhrRates.cutToLength.machineClass, mhrRates.cutToLength],
      [mhrRates.laserPunch.machineClass, mhrRates.laserPunch],
      [mhrRates.plasmaCut.machineClass, mhrRates.plasmaCut],
      [mhrRates.plasmaPunch.machineClass, mhrRates.plasmaPunch],
      [mhrRates.standardPress.machineClass, mhrRates.standardPress],
      [mhrRates.tandemPress.machineClass, mhrRates.tandemPress],
      [mhrRates.progressiveDiePress.machineClass, mhrRates.progressiveDiePress],
      [mhrRates.rollBending2.machineClass, mhrRates.rollBending2],
      [mhrRates.rollBending3.machineClass, mhrRates.rollBending3],
      [mhrRates.rollBending4.machineClass, mhrRates.rollBending4],
    ]);

    const rcToolChanges =
      pierceCount > 0
        ? distinctHoleDiameterCount(summary.holeDiameters as number[] | undefined)
        : 0;
    const rcTurretMissing =
      turretMissingInputs(mhrRates.turret.machineName, rcTurretPunchMachineParams) ??
      (rcToolChanges == null
        ? 'no hole diameters were recorded for this part, so the tool changes cannot be counted (re-analyse the part)'
        : null);
    const rcTurretCalc =
      (cutLengthMm > 0 || pierceCount > 0) &&
      rcTurretMissing == null &&
      rcTurretPunchMachineParams
        ? await this.resolvePhysicsQuantity(accessToken, {
            machineClass: 'turret_punch',
            process: 'Turret Punching',
            targetFieldNames: ['Cycle Time (sec)'],
            seedScope: {
              'Punch Count': pierceCount,
              'Punch Rate (hits/min)': rcTurretPunchMachineParams.punchRateCyclesPerMin,
              'Stroke Rate Factor': rcTurretPunchMachineParams.strokeRateFactor!,
              'Tool Changes': rcToolChanges!,
              'Tool Change Time (s)': rcTurretPunchMachineParams.toolChangeSec,
              'Nibble Length (mm)': cutLengthMm,
              'Nibble Speed (mm/min)': rcTurretPunchMachineParams.nibbleMmPerMin,
              'Lot size': batchSize,
            },
            seedProvenance: {
              'Punch Count': 'CAD feature extraction — punched hole count',
              'Punch Rate (hits/min)': `${mhrRates.turret.machineName} — punchRate (Countries data export, sm_reference_data turretPunchMachine)`,
              'Stroke Rate Factor': `Lookup Table 1 — ${rcTurretPunchMachineParams.machineTonnageT?.toFixed(1)} t machine, ${rcLookupComplexity} part (sm_reference_data strokeRateFactor)`,
              'Tool Changes':
                'CAD feature extraction — distinct punched hole diameters (holes of one diameter share a tool)',
              'Tool Change Time (s)': `${mhrRates.turret.machineName} — tool_change_time_s (machine library)`,
              'Nibble Length (mm)': 'CAD feature extraction — total cut path length',
              'Nibble Speed (mm/min)': `${mhrRates.turret.machineName} — nibble rate x tool step (diameter - overlap)`,
              'Lot size': 'Batch Size entered on this process cost form',
            },
            seedRefs: turretSeedRefs(
              mhrRates.turret.machineName,
              rcTurretPunchMachineParams,
            ),
          })
        : this.emptyPhysicsResult(['Cycle Time (sec)']);
    const rcTurretCycleTimeSec = rcTurretCalc.outputs['Cycle Time (sec)'];
    const rcTurretGap: PhysicsGap | null =
      rcTurretCalc.gap ??
      ((cutLengthMm > 0 || pierceCount > 0) && rcTurretMissing != null
        ? {
            gapType: 'unsupported_operation',
            process: 'Turret Punching',
            machineClass: 'turret_punch',
            reason: `Not priced: ${rcTurretMissing}.`,
          }
        : null);

    const [rcWaterjetDelaySec, rcWaterjetTubeMm, rcWaterjetRefTubeMm, rcWaterjetVars] =
      await Promise.all([
        this.smLookup.getWaterjetNozzleDelaySec(mhrRates.waterjet.machineName),
        this.smLookup.getWaterjetMixingTubeMm(mhrRates.waterjet.machineName),
        this.smLookup.getWaterjetMixingTubeMm(WATERJET_REFERENCE_MACHINE),
        this.smLookup.getNumericVariables([
          'standardWaterjetCutLeadInAmount',
          'waterjetCutTimeAdjustmentFactor',
        ]),
      ]);
    const rcWaterjetLeadIn =
      rcWaterjetVars.get('standardWaterjetCutLeadInAmount') ?? null;
    const rcWaterjetAdjustment =
      rcWaterjetVars.get('waterjetCutTimeAdjustmentFactor') ?? null;
    const rcWaterjetSpeedFactor = waterjetSpeedFactor(
      rcWaterjetTubeMm,
      rcWaterjetRefTubeMm,
    );
    const rcWaterjetMissing = waterjetMissingInputs({
      machineName: mhrRates.waterjet.machineName,
      speedFactor: rcWaterjetSpeedFactor,
      hasCuttingSpeed: !!rcWaterjetParams?.dataFound,
      nozzleDelaySec: rcWaterjetDelaySec,
      leadInMm: rcWaterjetLeadIn,
      adjustmentFactor: rcWaterjetAdjustment,
    });
    const rcWaterjetCalc =
      (cutLengthMm > 0 || pierceCount > 0) && rcWaterjetMissing == null
        ? await this.resolvePhysicsQuantity(accessToken, {
            machineClass: 'waterjet',
            process: 'Waterjet Cutting',
            targetFieldNames: ['Total Time', 'Cutting Time'],
            seedScope: {
              'Cutting Length': cutLengthMm,
              'No Of Starts': pierceCount,
              'Lead In Per Start': rcWaterjetLeadIn!,
              'Cutting Speed':
                rcWaterjetParams!.cuttingSpeedMmPerMin * rcWaterjetSpeedFactor!,
              'Cut Time Adjustment Factor': rcWaterjetAdjustment!,
              'Pierce Delay Per Start': rcWaterjetDelaySec!,
              'Lot Size': batchSize,
            },
            seedProvenance: {
              'Cutting Length': 'CAD feature extraction — total cut path length',
              'No Of Starts': 'CAD feature extraction — pierce/start count',
              'Lead In Per Start':
                'Sheet metal variable standardWaterjetCutLeadInAmount (lead-in and lead-out of each start)',
              'Cutting Speed': `ESTIMATE: sm_lookup_waterjet_cut — ${grade || 'material'}, ${thk}mm sheet (reference tier, curve fitted to two published anchor points) x ${rcWaterjetSpeedFactor!.toFixed(3)} for ${mhrRates.waterjet.machineName} mixing tube ${rcWaterjetTubeMm} mm vs ${WATERJET_REFERENCE_MACHINE} ${rcWaterjetRefTubeMm} mm; the machine reference data has no cut-speed model`,
              'Cut Time Adjustment Factor':
                'Sheet metal variable waterjetCutTimeAdjustmentFactor (acceleration and deceleration)',
              'Pierce Delay Per Start': `${mhrRates.waterjet.machineName} — nozzle_delay_s (machine library)`,
              'Lot Size': 'Batch Size entered on this process cost form',
            },
            lookupTableByField: { 'Cutting Speed': 'sm_lookup_waterjet_cut' },
            seedRefs: waterjetSeedRefs({
              machineName: mhrRates.waterjet.machineName!,
              referenceMachineName: WATERJET_REFERENCE_MACHINE,
              cutRow: rcWaterjetParams!.row,
              tableSpeedMmPerMin: rcWaterjetParams!.cuttingSpeedMmPerMin,
              machineTubeMm: rcWaterjetTubeMm!,
              referenceTubeMm: rcWaterjetRefTubeMm!,
              speedFactor: rcWaterjetSpeedFactor!,
              material: grade || 'material',
              thicknessMm: thk,
            }),
          })
        : this.emptyPhysicsResult(['Total Time', 'Cutting Time']);
    const rcWaterjetCycleSec = rcWaterjetCalc.outputs['Total Time'];
    const rcWaterjetCuttingMin = rcWaterjetCalc.outputs['Cutting Time'];
    const rcWaterjetGap: PhysicsGap | null =
      rcWaterjetCalc.gap ??
      ((cutLengthMm > 0 || pierceCount > 0) && rcWaterjetMissing != null
        ? {
            gapType: 'unsupported_operation',
            process: 'Waterjet Cutting',
            machineClass: 'waterjet',
            reason: `Not priced: ${rcWaterjetMissing}.`,
          }
        : null);

    const routes: RouteResultDto[] = [];
    const formingMachineClasses = new Set(
      getEnginesForFamily('sheet_metal_forming').map((e) => e.machineClass),
    );
    for (const engine of [
      ...getEnginesForFamily('sheet_metal_cutting'),
      ...getEnginesForFamily('sheet_metal_forming'),
    ]) {
      const identity = routeCompareProcessIdentities[engine.machineClass];
      const rate = mhrRatesByClass.get(engine.machineClass);
      if (!identity || !rate) continue;

      const cutResult = engine.computeCost({
        sheetThicknessMm,
        cutLengthMm,
        pierceCount,
        holeCount,
        batchSize,
        grade,
        rate,
        processIdentity: identity,
        abrasivePricePerKg: waterjetAbrasivePricePerKg,
        routerParams: rcRouterParams,
        oxyfuelParams: rcOxyfuelParams,
        laserPunchParams: rcLaserPunchParams,
        plasmaCutParams: rcPlasmaCutParams,
        plasmaPunchParams: rcPlasmaPunchParams,
        flatPatternLengthMm,
        flatPatternWidthMm,
        ...(engine.machineClass === 'roll_bending_2'
          ? { rollBendingParams: rcRollBending2Params }
          : {}),
        ...(engine.machineClass === 'roll_bending_3'
          ? { rollBendingParams: rcRollBending3Params }
          : {}),
        ...(engine.machineClass === 'roll_bending_4'
          ? { rollBendingParams: rcRollBending4Params }
          : {}),
        ...(engine.machineClass === 'progressive_die_press'
          ? { progressiveDieSetupMinFromMachine: rcProgressiveDieSetupMin }
          : {}),
        abrasiveKgPerMin: effectiveAbrasiveRate.kgPerMin,
        opSetupMin: this.smLookup.resolveOpSetupMin(rcOpSetupTimes, engine.machineClass)
          .minutes,
        partWeightKg: grossWeightKg,
        ...rcEMithranCtx,
        ...(engine.machineClass === 'turret_punch'
          ? {
              handlingAllowance: {
                ...rcHandlingAllowance,
                usdToLocal:
                  locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code),
              },
              cuttingSecFromCalculator: rcTurretCycleTimeSec,
              calculatorId: rcTurretCalc.calculatorId,
              calculatorVersion: rcTurretCalc.calculatorVersion,
              physicsGap: rcTurretGap,
              confidence: rcTurretCalc.confidence,
            }
          : {}),
        ...(engine.machineClass === 'waterjet'
          ? {
              nozzleRate: rcNozzleRate,
              cuttingSecFromCalculator: rcWaterjetCycleSec,
              ...(rcWaterjetCuttingMin != null
                ? { activeCuttingSecFromCalculator: rcWaterjetCuttingMin * 60 }
                : {}),
              calculatorId: rcWaterjetCalc.calculatorId,
              calculatorVersion: rcWaterjetCalc.calculatorVersion,
              physicsGap: rcWaterjetGap,
              confidence: rcWaterjetCalc.confidence,
            }
          : {}),
        ...(engine.machineClass === 'fiber_laser'
          ? {
              cuttingSecFromCalculator: rcLaserCycleTimeSec,
              calculatorId: rcLaserCalc.calculatorId,
              calculatorVersion: rcLaserCalc.calculatorVersion,
              physicsGap: rcLaserCalc.gap,
              confidence: rcLaserCalc.confidence,
            }
          : {}),
        ...(engine.machineClass === 'laser_3d'
          ? {
              cuttingSecFromCalculator: rcLaser3dCycleTimeSec,
              calculatorId: rcLaser3dCalc.calculatorId,
              calculatorVersion: rcLaser3dCalc.calculatorVersion,
              physicsGap: rcLaser3dCalc.gap,
              confidence: rcLaser3dCalc.confidence,
            }
          : {}),
        ...(engine.machineClass === 'co2_laser'
          ? {
              cuttingSecFromCalculator: rcCo2LaserCycleTimeSec,
              calculatorId: rcCo2LaserCalc.calculatorId,
              calculatorVersion: rcCo2LaserCalc.calculatorVersion,
              physicsGap: rcCo2LaserCalc.gap,
              confidence: rcCo2LaserCalc.confidence,
            }
          : {}),
      });
      const isFormingRoute = formingMachineClasses.has(engine.machineClass);
      const routeCapability = mergeCuttingAndPressBrakeCapability(
        engine.checkCapability(
          capabilityGeometry,
          rate.commodityCode,
          rate.selection?.balanced?.candidate?.capability,
          rate.selection?.balanced?.candidate?.capabilitySource,
        ),
        isFormingRoute || bendCount === 0 ? null : pbCapability,
      );
      routes.push(
        assembleRoute(
          (ROUTE_ID_FOR_CLASS[engine.machineClass] ?? engine.machineClass) as RouteId,
          ROUTE_LABEL_FOR_CLASS[engine.machineClass] ?? engine.machineClass,
          cutResult.processLines,
          cutResult.cuttingMin,
          cutResult.abrasiveCost,
          cutResult.warnings,
          routeCapability,
          isFormingRoute ? 'forming' : 'cutting',
          engine.machineClass,
        ),
      );
    }

    const isEligible = (r: RouteResultDto) =>
      r.processFamily === 'cutting' &&
      r.capability.overallCapable &&
      r.isFeasible &&
      r.producesBlank !== false &&
      r.dataComplete;
    const capableRoutes = routes.filter(isEligible);

    if (capableRoutes.length > 0) {
      const minCost = Math.min(...capableRoutes.map((r) => r.totalCost ?? Infinity));
      routes.forEach((r) => {
        r.badges.lowestCost = isEligible(r) && r.totalCost === minCost;
      });

      const minTime = Math.min(...capableRoutes.map((r) => r.cycleTimes.totalMin));
      routes.forEach((r) => {
        r.badges.fastest = isEligible(r) && r.cycleTimes.totalMin === minTime;
      });

      const gUpper = (grade ?? '').toUpperCase();
      const heatSensitive = [
        'STAINLESS',
        'SS3',
        'SS4',
        'INCONEL',
        'TITANIUM',
        'SPRING',
        'HARDENED',
        'HARDOX',
      ].some((m) => gUpper.includes(m));
      const bestQualityId: RouteId =
        heatSensitive || thk > 8 ? 'sm-waterjet' : 'sm-laser';
      routes.forEach((r) => {
        r.badges.bestQuality = r.routeId === bestQualityId && r.capability.overallCapable;
      });
    }

    if (rcLaserCalc.calculatorId)
      rcTraces.set(rcLaserCalc.calculatorId, rcLaserCalc.trace);
    for (const calc of [
      rcTappingPhysics,
      rcSecondary.counterboreCalc,
      rcSecondary.countersinkCalc,
    ]) {
      if (calc?.calculatorId && calc.trace.length)
        rcTraces.set(calc.calculatorId, calc.trace);
    }
    if (rcTurretCalc.calculatorId)
      rcTraces.set(rcTurretCalc.calculatorId, rcTurretCalc.trace);
    if (rcWaterjetCalc.calculatorId)
      rcTraces.set(rcWaterjetCalc.calculatorId, rcWaterjetCalc.trace);
    for (const route of routes) {
      for (const line of route.processLines) {
        const trace = line.calculatorId ? rcTraces.get(line.calculatorId) : undefined;
        if (trace?.length && !line.calculationTrace?.length)
          line.calculationTrace = trace;
      }
    }

    return attachToRoutes({
      bomItemId: id,
      batchSize,
      materialCost,
      materialGrade: grade ?? 'Unknown',
      grossWeightKg: Math.round(grossWeightKg * 1000) / 1000,
      materialCostPerKg,
      materialSource,
      routes,
      comparisonWarnings,
      drawingCadConsistency,
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
    });
  }

  private resolveTurnedGeometry(
    fg: any,
    bbox: { length: number; width: number; height: number },
  ): {
    diameterMm: number;
    lengthMm: number;
    diameterSource: string;
    lengthSource: string;
    rings: TurnedRing[];
    throughBoreMm: number | null;
  } | null {
    const dims = [bbox.length, bbox.width, bbox.height].filter((d) => d > 0);
    if (dims.length < 3) return null;
    const rings = turnedRings(fg?.machining_features?.features);
    const stock = (
      fg as {
        machining_features?: {
          stock?: {
            bore?: { diameter_mm?: unknown } | null;
            axis_source?: unknown;
          } | null;
        } | null;
      } | null
    )?.machining_features?.stock;
    const bore = Number(stock?.bore?.diameter_mm);
    const throughBoreMm = stock?.axis_source === 'turned' && bore > 0 ? bore : null;
    if (rings.length === 0) {
      return {
        diameterMm: Math.max(bbox.width, bbox.height),
        lengthMm: bbox.length,
        diameterSource:
          'CAD: bounding-box cross-section (no turned-diameter feature recognised)',
        lengthSource: 'CAD: bounding-box length (no turned-diameter feature recognised)',
        rings,
        throughBoreMm,
      };
    }
    const diameter = Math.max(...rings.map((ring) => ring.diameterMm));
    const length = dims.reduce(
      (best, d) => (Math.abs(d - diameter) > Math.abs(best - diameter) ? d : best),
      dims[0]!,
    );
    return {
      diameterMm: diameter,
      lengthMm: length,
      diameterSource: 'CAD: largest turned outer diameter (Ring feature)',
      lengthSource: 'CAD: bounding-box extent along the turning axis',
      rings,
      throughBoreMm,
    };
  }

  private async milledSetupSplits(args: {
    item: any;
    fg: any;
    grade: string | null;
    accessToken: string;
    asSuppliedFaceIds: readonly number[] | undefined;
    featureOps: OperationLine[] | undefined;
    classes: readonly MachineClassId[];
    canTransfer: boolean;
  }): Promise<{ splits: Map<MachineClassId, MilledSetupSplit>; unreachedFaces: number }> {
    const { item, fg, featureOps } = args;
    const splits = new Map<MachineClassId, MilledSetupSplit>();
    const rule = (await this.machiningLookup.getSetupAxisRule()).rule;
    if (!rule) return { splits, unreachedFaces: 0 };
    const graphFeatures = (fg?.feature_graph_v2?.features ?? []) as Array<{
      id?: string;
      feature_type?: string;
      occurrences?: Array<{
        tool_axis?: readonly number[] | null;
        tool_axis_bidirectional?: boolean | null;
        face_ids?: readonly number[] | null;
      }>;
    }>;
    const setups = partSetups(graphFeatures, rule);
    const faces = (
      Array.isArray(fg?.face_graph?.face_attributes) ? fg.face_graph.face_attributes : []
    ) as FaceDirection[];
    const unreachedFaces = placeFaces(setups, graphFeatures, faces, rule).unreached
      .length;
    if (!featureOps || !args.canTransfer) return { splits, unreachedFaces };
    const featureWork = (ops: OperationLine[] | undefined) =>
      (ops ?? []).filter((o) => o.source === 'feature');
    for (const cls of args.classes) {
      const left = setupsBeyondClass(setups, cls, rule);
      if (left.length === 0) continue;
      const placed = placeFaces(
        setups,
        graphFeatures,
        faces,
        rule,
        (setup) => !left.includes(setup),
      ).setups;
      const beyond = placed.filter((_, index) => left.includes(setups[index]!));
      const planOf = (keep: 'only' | 'rest', of: any) =>
        this.machiningFeaturePlan(
          of,
          {
            ...fg,
            feature_graph_v2: {
              ...fg.feature_graph_v2,
              features: featuresBySetups(graphFeatures, beyond, keep),
            },
          },
          args.grade,
          args.accessToken,
          args.asSuppliedFaceIds,
        );
      const [rest, only] = await Promise.all([
        planOf('rest', item),
        planOf('only', { ...item, drawingIntelligence: null }),
      ]);
      const away = featureWork(only.featureOps);
      const sides = (of: readonly PartSetup[]): SetupApproach[] =>
        of.map(({ axis, principal }) => ({ axis, principal }));
      if (away.length > 0) {
        splits.set(cls, {
          stay: [
            ...featureOps.filter((o) => o.source !== 'feature'),
            ...featureWork(rest.featureOps),
          ],
          away,
          awaySetups: left.length,
          stayApproaches: sides(setups.filter((setup) => !left.includes(setup))),
          awayApproaches: sides(left),
        });
      }
    }
    return { splits, unreachedFaces };
  }

  private transferOffer(
    args: {
      base: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'>;
      classes: readonly MachineClassId[];
      rateOf: (cls: MachineClassId) => MHRRateInput;
      tapping: MHRRateInput;
    },
    away: {
      ops: OperationLine[];
      threads: MachiningCostInput['threads'];
      setups: number | null;
      approaches?: readonly SetupApproach[] | null;
    },
    from: MachineClassId,
  ) {
    const offers = args.classes
      .filter((cls) => cls !== from)
      .map((cls) => {
        const rate = args.rateOf(cls);
        const quote = computeMillingCostSummary(
          {
            ...args.base,
            featureOps: away.ops,
            threads: away.threads,
            ...(args.base.partSetup
              ? {
                  partSetup: {
                    ...args.base.partSetup,
                    setups: away.setups,
                    ...(away.approaches ? { approaches: away.approaches } : {}),
                  },
                }
              : {}),
            mhrRate: rate,
            tappingRate: this.rates.inheritCncTappingRate(args.tapping, rate),
          },
          cls,
        );
        const lines = ownMachineLines(quote.processLines, cls);
        return {
          cls,
          lines,
          cost: lines.reduce((t, l) => t + l.totalCost, 0),
          gaps: lines.filter((l) => l.physicsGap).length,
          setupCount: quote.setupCount ?? 1,
          setupPlan: quote.setupPlan ?? null,
          workholding: quote.machiningWorkholding ?? null,
          tooling: quote.machiningTooling ?? [],
        };
      })
      .filter((offer) => offer.lines.length > 0);
    return offers.sort((a, b) => a.gaps - b.gaps || a.cost - b.cost)[0] ?? null;
  }

  private offAxisOnAMill(
    lathe: MachineClassId,
    mill: MachineClassId,
    work: LiveToolWork,
  ): string {
    return `The ${this.humanizeMachineClass(lathe)} has no live-tool spindle, so the ${this.humanizeMachineClass(mill)} is used after turning to ${describeLiveToolWork(work)}, as its own operation with its own setup.`;
  }

  private async millsAfterALathe(
    location: string,
    accessToken: string,
    rates: ReadonlyMap<string, MHRRateInput>,
    part: {
      maxLength: number;
      maxWidth: number;
      maxHeight: number;
      finishedWeightKg: number;
    },
  ): Promise<{ cls: MachineClassId; rate: MHRRateInput }[]> {
    const discovered = await this.machineDiscoveryService.getEligibleClasses(
      'primary_milling',
      location,
      accessToken,
    );
    return discovered.flatMap((cls) => {
      const rate = rates.get(cls);
      if (!rate || !hasMachineRate(rate)) return [];
      const candidate = rate.selection?.balanced?.candidate;
      const holds = checkMachiningCapability(
        cls as MachineClassId,
        part.maxLength,
        part.maxWidth,
        part.maxHeight,
        part.finishedWeightKg,
        candidate?.capability,
        candidate?.capabilitySource,
      ).overallCapable;
      return holds ? [{ cls: cls as MachineClassId, rate }] : [];
    });
  }

  private turnedWithMill(args: {
    cls: MachineClassId;
    rate: MHRRateInput;
    input: MachiningCostInput;
    mills: readonly { cls: MachineClassId; rate: MHRRateInput }[];
    camOf: (
      lathe: MHRRateInput,
      mill: MHRRateInput,
    ) => { lathe: LatheCamTime; mill: CamTime } | null;
    tapping: MHRRateInput;
    partSetup: NonNullable<MachiningCostInput['partSetup']>;
    liveTool: LiveToolWork;
    withStock: (cost: CostSummaryDto) => CostSummaryDto;
    latheHolds: boolean;
    finer: Awaited<ReturnType<BomItemCostingService['finerOperations']>>;
  }): {
    cost: CostSummaryDto;
    findings: ComposedRouteFinding[];
    mill: MachineClassId;
  } | null {
    const holes = splitHoleGroups(args.input.holeGroups, args.liveTool.holes);
    const offers = args.mills.flatMap(({ cls, rate }) => {
      const cam = args.camOf(args.rate, rate);
      if (!cam) return [];
      const sides = cam.mill.approaches;
      const drilled = drillingOperationOf(args.input, holes.offAxis, rate);
      const work = [...(args.input.latheMilling ?? []), ...(drilled ? [drilled] : [])];
      const quote = computeMillingCostSummary(
        {
          ...args.input,
          family: 'milled',
          mhrRate: rate,
          tappingRate: this.rates.inheritCncTappingRate(args.tapping, rate),
          cam: cam.mill,
          camOnly: true,
          latheCam: null,
          featureOps: work,
          holeGroups: [],
          holeCount: 0,
          externalThreads: [],
          knurls: [],
          turnedGrooves: [],
          latheMilling: [],
          partSetup: {
            ...args.partSetup,
            setups: sides.length > 0 ? sides.length : null,
            approaches: sides,
          },
        },
        cls,
      );
      const leftToEdm = (l: ProcessLineCost) => isCamEdmLine(l.process);
      const milled = milledFeatureRows(
        timeOperations(
          args.input.latheMilling ?? [],
          args.input.machiningCalculators,
          spindleLimitSeed(rate, args.input.location),
        ) as typeof args.input.latheMilling,
      );
      const milling = (l: ProcessLineCost): boolean =>
        !!l.camTime && (l.process === realProcessName(cls) || isCamMillingLine(l));
      const own = ownMachineLines(
        quote.processLines.filter((l) => !leftToEdm(l)),
        cls,
      );
      const firstMilling = own.findIndex(milling);
      const withMilled = (l: ProcessLineCost, at: number): ProcessLineCost =>
        milled.length > 0 && at === firstMilling
          ? { ...l, featureBreakdown: [...(l.featureBreakdown ?? []), ...milled] }
          : l;
      const lines = [...own.map(withMilled), ...quote.processLines.filter(leftToEdm)];
      return lines.length === 0
        ? []
        : [
            {
              cls,
              lines,
              cam,
              cost: lines.reduce((t, l) => t + l.totalCost, 0),
              gaps: lines.filter((l) => l.physicsGap).length,
              setupCount: quote.setupCount ?? 1,
              setupPlan: quote.setupPlan ?? null,
              workholding: quote.machiningWorkholding ?? null,
              tooling: quote.machiningTooling ?? [],
            },
          ];
    });
    const offer = offers.sort((a, b) => a.gaps - b.gaps || a.cost - b.cost)[0];
    if (!offer) return null;
    const turned = args.withStock(
      computeTurningCostSummary(
        {
          ...args.input,
          latheCam: offer.cam.lathe,
          threads: [],
          latheMilling: [],
          holeGroups: holes.onAxis,
          holeCount: holes.onAxis.reduce((sum, g) => sum + g.count, 0),
        },
        args.cls,
      ),
    );
    const latheSetups = turned.setupCount ?? 1;
    const made = this.composedRoute({
      cls: args.cls,
      rate: args.rate,
      ownCost: turned,
      offer,
      awaySetups: offer.setupCount,
      ownSides: latheSetups,
      allSetups: latheSetups + offer.setupCount,
      unreachedFaces: 0,
      ownHolds: args.latheHolds,
      awayHolds: true,
      finer: args.finer,
    });
    return { ...made, mill: offer.cls };
  }

  private composedRoute(args: {
    cls: MachineClassId;
    rate: MHRRateInput;
    ownCost: CostSummaryDto;
    offer: NonNullable<ReturnType<BomItemCostingService['transferOffer']>>;
    awaySetups: number;
    ownSides: number | null;
    allSetups: number | null;
    unreachedFaces: number;
    ownHolds: boolean;
    awayHolds: boolean;
    finer: Awaited<ReturnType<BomItemCostingService['finerOperations']>>;
  }): { cost: CostSummaryDto; findings: ComposedRouteFinding[] } {
    const { cls, ownCost, offer } = args;
    const own = this.humanizeMachineClass(cls),
      away = this.humanizeMachineClass(offer.cls);
    const priced = args.finer.price?.(args.rate);
    const lines = withFinerOperations(
      appendLines(ownCost, offer.lines, afterOwnMachine(ownCost.processLines, cls)),
      priced,
      cls,
    );
    const ownHeld = ownCost.machiningWorkholding?.setups ?? [];
    const awayHeld = (offer.workholding?.setups ?? []).map((held, index) => ({
      ...held,
      setup: ownHeld.length + index + 1,
    }));
    const tooling = [
      ...(ownCost.machiningTooling ?? []),
      ...offer.tooling.map((item) => ({
        ...item,
        key: `${item.key}@${offer.cls}`,
        setup: ownHeld.length + item.setup,
        description: item.description.replace(
          /\(setup \d+\)/,
          `(setup ${ownHeld.length + item.setup})`,
        ),
      })),
    ];
    const kind =
      ownCost.machiningWorkholding?.machineKind ?? offer.workholding?.machineKind;
    const cost: CostSummaryDto = {
      ...lines,
      setupCount: (ownCost.setupCount ?? 1) + offer.setupCount,
      setupsByMachine: [
        {
          machineClass: cls,
          label: own,
          setups: ownCost.setupCount ?? 1,
          ...(ownCost.setupPlan ? { plan: ownCost.setupPlan } : {}),
        },
        {
          machineClass: offer.cls,
          label: away,
          setups: offer.setupCount,
          ...(offer.setupPlan ? { plan: offer.setupPlan } : {}),
        },
      ],
      ...(kind
        ? {
            machiningWorkholding: {
              machineKind: kind,
              setups: [...ownHeld, ...awayHeld],
            },
          }
        : {}),
      ...(tooling.length > 0 ? { machiningTooling: tooling } : {}),
    };
    const findings = composedRouteReview({
      own,
      away,
      facesUnreached: args.unreachedFaces,
      ownHoldsThePart: args.ownHolds,
      awayHoldsThePart: args.awayHolds,
      unpricedLines: cost.processLines.filter((l) => l.physicsGap).map((l) => l.process),
      setups: { all: args.allSetups, own: args.ownSides ?? 0, away: args.awaySetups },
      awaySetupCosted: offer.lines.some(
        (l) => l.process === 'Part Setup' && !l.physicsGap && l.totalCost > 0,
      ),
      tolerancesUnsettled: [...args.finer.unsettled, ...(priced?.warnings ?? [])],
      toolingUnsettled: [
        ...(ownCost.machiningWorkholding
          ? []
          : [`the workholding on the ${own} was not chosen`]),
        ...(offer.workholding ? [] : [`the workholding on the ${away} was not chosen`]),
        ...[
          ...ownHeld.map((held) => ({ held, on: own })),
          ...awayHeld.map((held) => ({ held, on: away })),
        ]
          .filter(({ held }) => held.workholder === null)
          .map(
            ({ held, on }) => `setup ${held.setup} on the ${on} has no workholder chosen`,
          ),
        ...tooling
          .filter((item) => item.costUsd === null)
          .map(
            (item) =>
              `${item.description} is not costed${item.notCosted ? ` (${item.notCosted})` : ''}`,
          ),
      ],
      inspectionCosted: cost.processLines.some(
        (l) => /inspection/i.test(l.process) && !l.physicsGap && l.totalCost > 0,
      ),
    });
    return { cost, findings };
  }

  private async featureMachiningPricing(
    id: string,
    accessToken: string,
    grade: Parameters<typeof detectMaterialClass>[0],
    mhrRates: Awaited<ReturnType<RateResolutionService['resolveMHRRates']>>,
    fg?: any,
  ) {
    const matClass = detectMaterialClass(grade);
    const finishing = await this.machiningLookup.getMillingFinishing(matClass);
    const machinabilityRating = (fg?.machining_features?.material_machinability ??
      null) as number | null;
    const [
      finishBoringTable,
      gunDrillTable,
      deepBoreMaterials,
      surfaceGrindingParams,
      internalGrindingParams,
      grindingParams,
      capabilityRuleSet,
      calculators,
      deburrParams,
      workbook,
    ] = await Promise.all([
      this.machiningLookup.getFinishBoringTable(),
      this.machiningLookup.getGunDrillingTable(),
      this.machiningLookup.getDeepBoreMaterials(),
      this.machiningLookup.getSurfaceGrindingParams(matClass),
      this.machiningLookup.getInternalGrindingParams(matClass),
      this.machiningLookup.getCylindricalGrindingParams(matClass),
      this.machiningLookup.getCapabilityRules(),
      this.resolveMachiningCalculators(accessToken, id),
      this.machiningLookup.getDeburrParams(matClass),
      this.machiningWorkbookTables(),
    ]);
    return {
      calculators,
      lookupContext: {
        matClass,
        workbook,
        finishBoringTable,
        gunDrillTable,
        deepBoreMaterials,
        surfaceGrindingParams,
        internalGrindingParams,
        grindingParams,
        capabilityRules: capabilityRuleSet.rules,
        deburrParams,
        finishing,
        machinabilityFactor: machinabilityRating != null ? machinabilityRating / 75 : 1.0,
      },
      machineFor:
        (mill: MHRRateInput) =>
        (calculator: string): MHRRateInput | undefined =>
          (
            ({
              Drilling: mill,
              Reaming: mill,
              'Step Drilling': mill,
              'Rough Milling': mill,
              'Fine Finish Milling': mill,
              Contouring: mill,
              'Jig Boring': mhrRates.jigBore,
              'Gun Drilling': mhrRates.gunDrill,
              'Deep Bore Machine': mhrRates.deepBoreMachine,
              'Surface Grinding': mhrRates.surfaceGrinder,
              'Internal Grinding': mhrRates.internalGrinder,
              'Cylindrical Grinding': mhrRates.cylindricalGrinder,
              'Jig Grind': mhrRates.jigGrind,
            }) as Record<string, MHRRateInput | undefined>
          )[calculator],
    };
  }

  private async finerOperations(args: {
    id: string;
    accessToken: string;
    family: string;
    grade: Parameters<typeof detectMaterialClass>[0];
    mhrRates: Awaited<ReturnType<RateResolutionService['resolveMHRRates']>>;
    batchSize: number;
    routeClasses: readonly string[];
    need: MachiningNeedView;
  }): Promise<{
    price:
      ((route: MHRRateInput) => { lines: ProcessLineCost[]; warnings: string[] }) | null;
    unsettled: string[];
  }> {
    const { id, accessToken, mhrRates, need } = args;
    if (!need.assessed)
      return {
        price: null,
        unsettled: [
          `the part's tolerances were not assessed (${need.reason ?? 'no reason given'})`,
        ],
      };
    const undecided = (need.result?.features ?? []).filter(
      (f) => f.verdict === 'undecided' && f.requirements.length > 0,
    ).length;
    const unsettled =
      undecided > 0
        ? [
            `${undecided} toleranced feature${undecided === 1 ? '' : 's'} could not be judged`,
          ]
        : [];
    if (!need.result?.machiningRequired) return { price: null, unsettled };
    const others = [
      mhrRates.jigBore,
      mhrRates.gunDrill,
      mhrRates.deepBoreMachine,
      mhrRates.surfaceGrinder,
      mhrRates.internalGrinder,
      mhrRates.cylindricalGrinder,
      mhrRates.jigGrind,
    ];
    const [pricing, identities] = await Promise.all([
      this.featureMachiningPricing(id, accessToken, args.grade, mhrRates),
      this.rates.resolveProcessIdentities(
        accessToken,
        [
          ...args.routeClasses,
          ...others.map((r) => r?.machineClass).filter((c): c is string => !!c),
        ],
        args.family,
      ),
    ]);
    const price = (route: MHRRateInput) => {
      const { lines, warnings } = priceSecondaryMachining({
        need: need.result!,
        instances: need.instances,
        calculators: pricing.calculators,
        lookupContext: pricing.lookupContext,
        identityFor: (machineClass) =>
          (
            identities as Record<
              string,
              { processGroup: string; processRoute: string; operation: string }
            >
          )[machineClass],
        machineFor: pricing.machineFor(route),
        alreadySetUp: [route.machineClass],
        needs: 'a finer operation',
        batchSize: args.batchSize,
        costContext: FEATURE_MACHINING_COST_CONTEXT,
      });
      return { lines, warnings };
    };
    return { price, unsettled };
  }

  private async resolveMachiningCalculators(
    accessToken: string,
    bomItemId?: string,
  ): Promise<MachiningCalculators> {
    const catalog = await this.loadCalculatorCatalog(accessToken);
    const out: MachiningCalculators = {};
    const spec = loadMachiningCalculatorSpec();
    const stations = spec.stations;
    const machiningCalculatorNames = new Set(spec.calculators.map((c) => c.name));
    for (const m of catalog.mappings as any[]) {
      if (
        m.process_group !== 'Machining' ||
        !m.calculator_id ||
        out[m.operation] ||
        !(m.machine_class in stations)
      )
        continue;
      const calc = (catalog.calculators as any[]).find((c) => c.id === m.calculator_id);
      if (calc && !machiningCalculatorNames.has(calc.name)) continue;
      const fields = (catalog.fields as any[]).filter(
        (f) => f.calculator_id === m.calculator_id,
      );
      if (!calc || fields.length === 0) continue;
      out[m.operation] = {
        calculatorId: calc.id,
        name: calc.name,
        version: calc.version ?? 1,
        fields: withSpecNotes(calc.name, fields),
      };
    }
    if (!bomItemId) return out;
    return forPart(
      out,
      overridesByCalculator(
        await CalculatorFieldOverridesService.rows(
          this.databaseService.getClient(accessToken),
          bomItemId,
        ),
      ),
    );
  }

  async resolveMachiningCalculatorInputs(
    id: string,
    calculatorId: string,
    keys: Record<string, number>,
    userId: string,
    accessToken: string,
    location?: string,
    batchSize?: number,
    machine?: { id: string; liveTool: boolean },
    process?: string,
  ): Promise<MachiningCalculatorInputsDto> {
    const item = await this.items.findOne(id, userId, accessToken);
    const calculators = await this.resolveMachiningCalculators(accessToken);
    const operation = Object.keys(calculators).find(
      (op) => calculators[op]!.calculatorId === calculatorId,
    );
    if (!operation) {
      throw new BadRequestException(
        `Calculator ${calculatorId} is not a machining calculator mapped in process_calculator_mappings`,
      );
    }
    const def = calculators[operation]!;
    const inputFields = new Set(
      def.fields.filter((f) => f.field_type !== 'calculated').map((f) => f.field_name),
    );
    const matClass = detectMaterialClass((item as any).materialGrade ?? null);
    const fg = (item as any).featureGraph ?? {};
    const inputs: Record<string, number> = {};
    const provenance: Record<string, string> = {};
    const refs: Record<string, SourceRef> = {};
    const set = (
      field: string,
      value: number | null | undefined,
      source: string,
      ref?: SourceRef,
    ) => {
      if (
        !inputFields.has(field) ||
        value == null ||
        !Number.isFinite(value) ||
        value <= 0
      )
        return;
      inputs[field] = value;
      provenance[field] = source;
      if (ref) refs[field] = ref;
      else delete refs[field];
    };

    const HOLE_OPS = new Set([
      'Drilling',
      'Drill Press',
      'Reaming',
      'Jig Boring',
      'Gun Drilling',
      'Deep Bore Machine',
    ]);
    const BORE_GRIND_OPS = new Set(['Internal Grinding', 'Jig Grind']);
    const holeGroups = this.resolveMachiningHoleGroups(fg, fg?.summary ?? {});
    if (
      (HOLE_OPS.has(operation) || BORE_GRIND_OPS.has(operation)) &&
      holeGroups.length > 0
    ) {
      const g = holeGroups.reduce((a, b) => (b.diameter_mm < a.diameter_mm ? b : a));
      const note = 'CAD: smallest drilled-hole group';
      const holesRef = featuresRef(`Ø${g.diameter_mm} holes`, g.occurrences);
      if (HOLE_OPS.has(operation)) {
        set('Hole Diameter', g.diameter_mm, `${note} — diameter`, holesRef);
        set('Hole Depth', g.depth_mm, `${note} — depth`, holesRef);
        set('Holes', g.count, `${note} — holes of this diameter`, holesRef);
      } else {
        set('Grind Diameter', g.diameter_mm, `${note} — bore diameter`, holesRef);
        set('Grind Length', g.depth_mm, `${note} — bore depth`, holesRef);
        set('Surfaces', g.count, `${note} — bores of this diameter`, holesRef);
      }
    }
    if (
      [
        'Rough Turning',
        'Stock Prep Lathe',
        'Finish Turning',
        'Cylindrical Grinding',
      ].includes(operation)
    ) {
      const turned = this.resolveTurnedGeometry(fg, {
        length: Number((item as any).maxLength) || 0,
        width: Number((item as any).maxWidth) || 0,
        height: Number((item as any).maxHeight) || 0,
      });
      if (turned) {
        set('Turned Diameter', turned.diameterMm, turned.diameterSource);
        set('Turned Length', turned.lengthMm, turned.lengthSource);
        set('Grind Diameter', turned.diameterMm, turned.diameterSource);
        set('Grind Length', turned.lengthMm, turned.lengthSource);
        if (operation === 'Cylindrical Grinding')
          set('Surfaces', 1, 'CAD: turned outer diameter');
      }
    }
    if (
      [
        'Hobbing',
        'Shaving',
        'Shaper',
        'Straight BG Face Milling',
        'Spiral BG Face Milling',
        'Profile Gear Grinder',
        'Threaded Wheel Gear Grinder',
      ].includes(operation)
    ) {
      const t = this.resolveToothForms(fg)[0];
      const note = 'CAD: first recognised tooth form (AxiGroove)';
      set('Teeth', t?.tooth_count, `${note} — teeth`);
      set('Face Width', t?.face_width_mm, `${note} — face width`);
      set(
        'Module',
        t ? t.tip_diameter_mm / (t.tooth_count + 2) : null,
        `${note} — tip diameter / (teeth + 2)`,
      );
      set(
        'Tooth Depth',
        t?.root_diameter_mm != null ? (t.tip_diameter_mm - t.root_diameter_mm) / 2 : null,
        `${note} — (tip - root) / 2`,
      );
    }
    if (operation === 'Surface Grinding') {
      const face = this.resolvePlanarFaces(fg).sort(
        (a, b) => b.lengthMm * b.widthMm - a.lengthMm * a.widthMm,
      )[0];
      const note = 'CAD: largest planar-face group';
      set('Grind Length', face?.lengthMm, `${note} — longest extent`);
      set('Grind Width', face?.widthMm, `${note} — area / longest extent`);
      set('Faces', face?.count, `${note} — faces of this size`);
    }
    if (operation === 'Etch Cell' || operation === 'DeMask') {
      set(
        'Part Surface Area',
        Number((item as any).surfaceArea),
        'CAD: part surface area',
      );
    }
    if (operation === 'Rotary Surface Grinder') {
      const face = this.resolvePlanarFaces(fg).sort(
        (a, b) => b.lengthMm * b.widthMm - a.lengthMm * a.widthMm,
      )[0];
      const note = 'CAD: largest planar-face group';
      set(
        'Path Diameter',
        face?.lengthMm,
        `${note} — longest extent, the diameter it sweeps on the table`,
      );
      set('Faces', face?.count, `${note} — faces of this size`);
    }
    if (operation === 'Tapping') {
      const drawingThreads = drawingThreadsOf((item as any).drawingIntelligence);
      const { family } = this.resolveEffectiveFamily({
        item,
        fg,
        grade: (item as any).materialGrade ?? (item as any).material ?? null,
        sheetThicknessMm: resolveEffectiveSheetThicknessMm(
          item.scenarioOverrides,
          fg?.summary?.sheetThicknessMm,
          item.sheetThicknessMm ?? 0,
        ),
      });
      const t = (
        isTurnedFamily(family)
          ? this.resolveTurnedThreading(item, fg).threads
          : this.resolveThreads(drawingThreads, fg)
      )[0];
      const size = t ? t.size.trim() : '';
      const unified = unifiedThreadSize(size);
      const d =
        unified?.diameterMm ??
        (/^M/i.test(size) ? nominalThreadDiameterMm(size) : null) ??
        NaN;
      const note = `${drawingThreads.length > 0 ? 'Drawing' : 'CAD'}: first thread group${t ? ` (${t.size})` : ''}`;
      const tappedRef = t
        ? featuresRef(`${t.size} tapped holes`, t.occurrences)
        : undefined;
      set('Thread Diameter', d, `${note} — nominal diameter`, tappedRef);
      set(
        'Thread Pitch',
        t?.pitchMm ??
          unified?.pitchMm ??
          (Number.isFinite(d) ? isoCoarsePitchMm(d) : null),
        t?.pitchMm != null
          ? `${note} — pitch`
          : unified
            ? `${note} — ${unified.threadsPerInch} threads per inch (25.4 / ${unified.threadsPerInch} mm)`
            : `${note} — ISO 261 coarse pitch`,
      );
      set('Thread Depth', t?.depthMm, `${note} — depth`, tappedRef);
      set('Threads', t?.count, `${note} — threads of this size`, tappedRef);
    }
    if (operation === 'Deburring' || operation === 'Automated Deburring') {
      const edgeFaces = fg?.machining_features?.edges?.sharp_edge_face_ids as
        number[] | undefined;
      const onModel = edgeFaces?.length
        ? { kind: 'faces' as const, label: 'sharp edges', faceIds: [...edgeFaces] }
        : undefined;
      const burr = burrEdgesOfGraph(fg);
      const deburr = burr ? await this.deburrInput() : null;
      const travelled = burr
        ? burrEdgeLength(burr, deburr?.angleCutOffDeg ?? null).deburredMm
        : Number(fg?.machining_features?.edges?.sharp_edge_length_mm);
      const said = burr
        ? 'CAD: outside edges that carry a burr (inside corners and blunt edges left out)'
        : 'CAD: total length of sharp B-Rep edges (seams and tangent edges excluded)';
      set('Burr Edge Length', travelled, said, onModel);
      set('Sharp Edge Length', travelled, said, onModel);
    }
    const engineMatches: Record<
      string,
      { table: string; row: Record<string, string | number> }
    > = {};
    const unresolved: string[] = [];
    if (location && Object.keys(keys).length === 0) {
      try {
        const summary = await this.getCostSummary(
          id,
          userId,
          accessToken,
          batchSize,
          location,
        );
        const lines = ((summary as any).processLines as ProcessLineCost[]) ?? [];
        const ranIt = (l: ProcessLineCost) =>
          l.calculatorId === calculatorId && !!l.calculationTrace?.length;
        const own =
          (process ? lines.find((l) => ranIt(l) && l.process === process) : undefined) ??
          lines.find(ranIt);
        const SHARED = new Set(['Bar Diameter', 'Batch Size']);
        const stepsOf = (l: ProcessLineCost) =>
          calculatorInputSteps(l.calculationTrace ?? []).filter(
            (st) => typeof st.value === 'number',
          );
        for (const st of own ? stepsOf(own) : []) {
          if (!inputFields.has(st.fieldName)) continue;
          inputs[st.fieldName] = st.value as number;
          provenance[st.fieldName] = st.source ?? 'Cost engine';
          if (st.ref) refs[st.fieldName] = st.ref;
          else delete refs[st.fieldName];
        }
        if (own?.lookupMatches) Object.assign(engineMatches, own.lookupMatches);
        for (const l of lines) {
          for (const st of stepsOf(l)) {
            if (SHARED.has(st.fieldName) && !(st.fieldName in inputs))
              set(st.fieldName, st.value as number, st.source ?? 'Cost engine', st.ref);
          }
        }
        const resolvedBatch = (summary as any).resolvedInputs?.batchSize;
        if (!('Batch Size' in inputs))
          set('Batch Size', Number(resolvedBatch), 'Costing inputs: resolved batch size');
      } catch (err: any) {
        unresolved.push(
          `Cost engine run for ${location} failed: ${err?.message ?? String(err)}`,
        );
      }
    }
    for (const [field, value] of Object.entries(keys)) {
      if (inputFields.has(field) && Number.isFinite(value)) {
        inputs[field] = value;
        provenance[field] = 'Entered in the calculator';
        delete refs[field];
      }
    }

    const [
      finishBoringTable,
      gunDrillTable,
      deepBoreMaterials,
      partoffTable,
      groovingTable,
      workholderTable,
      grindingParams,
      internalGrindingParams,
      surfaceGrindingParams,
      hobbing,
      gearReference,
      keywayBroach,
      wireEdmParams,
      deburrParams,
    ] = await Promise.all([
      this.machiningLookup.getFinishBoringTable(),
      this.machiningLookup.getGunDrillingTable(),
      this.machiningLookup.getDeepBoreMaterials(),
      this.machiningLookup.getPartoffTable(),
      this.machiningLookup.getGroovingTable(),
      this.machiningLookup.getWorkholderTable(),
      this.machiningLookup.getCylindricalGrindingParams(matClass),
      this.machiningLookup.getInternalGrindingParams(matClass),
      this.machiningLookup.getSurfaceGrindingParams(matClass),
      this.machiningLookup.getHobbingReference(),
      this.machiningLookup.getGearReference(),
      this.machiningLookup.getKeywayBroachReference(),
      this.machiningLookup.getWireEdmParams(matClass),
      this.machiningLookup.getDeburrParams(matClass),
    ]);
    const spec = await this.specLookups(def.name, matClass, inputs);
    const own = spec?.complete
      ? null
      : machiningLookupSeeds(
          operation,
          {
            matClass,
            finishBoringTable,
            gunDrillTable,
            deepBoreMaterials,
            partoffTable,
            groovingTable,
            workholderTable,
            grindingParams,
            internalGrindingParams,
            surfaceGrindingParams,
            hobbing,
            shaving: gearReference.shaving,
            keywayBroach,
            wireEdmParams,
            deburrParams,
            capabilityRules: (await this.machiningLookup.getCapabilityRules()).rules,
          },
          inputs,
        );
    const lookup: LookupSeeds | null =
      spec || own
        ? {
            seeds: { ...(own?.seeds ?? {}), ...(spec?.seeds.seeds ?? {}) },
            missing: [...(own?.missing ?? []), ...(spec?.seeds.missing ?? [])],
          }
        : null;
    const lookupMatches: Record<
      string,
      { table: string; row: Record<string, string | number> }
    > = { ...engineMatches };
    for (const [field, seed] of Object.entries(lookup?.seeds ?? {})) {
      if (
        !inputFields.has(field) ||
        (field in engineMatches && Object.keys(keys).length === 0)
      )
        continue;
      inputs[field] = seed.value;
      provenance[field] = seed.source;
      if (seed.match) lookupMatches[field] = seed.match;
      if (seed.ref) refs[field] = seed.ref;
      else delete refs[field];
    }

    const machineFields = machineSourcedFields(def.name).filter((f) =>
      inputFields.has(f),
    );
    if (machine && machineFields.length > 0) {
      const ran = refs['Max Spindle Speed'];
      const liveTool =
        ran?.kind === 'machine' ? ran.column === spindleColumn(true) : machine.liveTool;
      const record = await this.spindleMachine(machine.id, accessToken);
      const seeds = record
        ? machineSpindleSeed(record, location ?? record.location, liveTool)
        : {};
      for (const field of machineFields) {
        if (field in keys) continue;
        delete inputs[field];
        delete provenance[field];
        delete refs[field];
        const seed = seeds[field];
        if (seed) set(field, seed.value, seed.source, seed.ref);
        else {
          unresolved.push(
            record
              ? `${field}: ${record.name ?? 'the chosen machine'} has no ${spindleColumn(liveTool)} on file (mhr_records) — choose a cutting machine`
              : `${field}: the chosen machine (${machine.id}) is not on file (mhr_records)`,
          );
        }
      }
    }

    const missing = [
      ...unresolved,
      ...(lookup?.missing ?? []).filter(
        (m) => !Object.keys(inputs).some((f) => m.startsWith(`${f}`)),
      ),
    ];
    for (const f of def.fields) {
      if (f.field_type === 'calculated' || f.field_name in inputs) continue;
      if (f.default_value != null && f.default_value !== '') {
        provenance[f.field_name] = calculatorDefaultSource(def.name, f.note);
        refs[f.field_name] = calculatorFieldRef(def, f.field_name);
        continue;
      }
      if (!missing.some((m) => m.includes(f.field_name)))
        missing.push(
          `${f.field_name}: not on this part (${f.data_source ?? 'input'}) — enter it`,
        );
    }
    return {
      calculatorId,
      operation,
      materialClass: matClass,
      inputs,
      provenance,
      lookupMatches,
      refs,
      missing,
      machineFields,
    };
  }

  private async spindleMachine(
    machineId: string,
    accessToken: string,
  ): Promise<(SpindleMachine & { location: string | null }) | null> {
    const { data, error } = await this.databaseService
      .getClient(accessToken)
      .from('mhr_records')
      .select('id, machine_name, machine_class, location, specs')
      .eq('id', machineId)
      .maybeSingle();
    if (error) throw new Error(`mhr_records ${machineId}: ${error.message}`);
    if (!data) return null;
    const specs = (data.specs ?? {}) as Record<string, unknown>;
    const rpm = (v: unknown) => (Number(v) > 0 ? Number(v) : null);
    return {
      id: String(data.id),
      name: data.machine_name ?? null,
      machineClass: String(data.machine_class ?? ''),
      location: data.location ?? null,
      maxSpindleRpm: rpm(specs.spindle_speed_rpm),
      liveToolingMaxRpm: rpm(specs.live_tooling_speed_rpm),
    };
  }

  private async specLookups(
    calculatorName: string,
    matClass: ReturnType<typeof detectMaterialClass>,
    inputs: Record<string, number>,
  ): Promise<{ seeds: LookupSeeds; complete: boolean } | null> {
    const calc = loadMachiningCalculatorSpec().calculators.find(
      (c) => c.name === calculatorName,
    );
    const fields = (calc?.fields ?? []).filter(
      (f) =>
        f.source === 'lookup' &&
        (f.where ||
          f.nearest ||
          f.materialType ||
          f.band ||
          isWorkbookField(f) ||
          f.table === 'variables' ||
          SPEC_RESOLVED_TABLES.has(f.table ?? '')),
    );
    if (!calc || fields.length === 0) return null;
    const complete =
      fields.length === calc.fields.filter((f) => f.source === 'lookup').length;
    const tableNames = [
      ...new Set([
        ...fields.map((f) => f.table!).filter((t) => t !== 'variables'),
        ...(fields.some((f) => f.group) ? ['tblCuttingMaterialGroup'] : []),
      ]),
    ];
    const [tables, variables, cutCode] = await Promise.all([
      Promise.all(
        tableNames.map(async (t) => [t, await this.machiningLookup.getTable(t)] as const),
      ),
      this.machiningLookup.getVariables(
        fields.filter((f) => f.table === 'variables').map((f) => f.column!),
      ),
      this.machiningLookup.getMaterialCutCode(matClass),
    ]);
    return {
      seeds: specLookupSeeds(
        fields,
        { matClass, tables: Object.fromEntries(tables), variables, cutCode },
        inputs,
      ),
      complete,
    };
  }

  private resolvePlanarFaces(
    fg: any,
  ): Array<{ lengthMm: number; widthMm: number; count: number }> {
    const features = Array.isArray(fg?.machining_features?.features)
      ? fg.machining_features.features
      : [];
    const groups = new Map<
      string,
      { lengthMm: number; widthMm: number; count: number }
    >();
    for (const f of features) {
      if (f?.type !== 'PlanarFace') continue;
      const area = Number(f.params?.area_mm2);
      const b = f.params?.bbox;
      if (!(area > 0) || !b) continue;
      const lengthMm = Math.max(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin);
      if (!(lengthMm > 0)) continue;
      const face = {
        lengthMm: Math.round(lengthMm * 10) / 10,
        widthMm: Math.round((area / lengthMm) * 10) / 10,
      };
      const key = `${face.lengthMm}x${face.widthMm}`;
      const g = groups.get(key) ?? { ...face, count: 0 };
      g.count += 1;
      groups.set(key, g);
    }
    return [...groups.values()];
  }

  private async polygonInputs(item: any, fg: any) {
    const polygons = resolvePolygons(
      fg?.machining_features?.polygon_candidates,
      polygonCallout(item?.drawingIntelligence),
    );
    return {
      polygons,
      rotaryBroach:
        polygons.length > 0
          ? await this.machiningLookup.getRotaryBroachReference()
          : null,
    };
  }

  private async gearInputs(item: any, mhrRates: { shaver: MHRRateInput }) {
    const gear = await this.machiningLookup.getGearReference();
    return {
      gearRoute: resolveGearRoute(
        item?.drawingIntelligence,
        gear.qualityRows,
        gear.defaultQuality,
      ),
      shaving: gear.shaving,
      shaverRate: mhrRates.shaver,
    };
  }

  private resolveToothForms(fg: any): Array<{
    tooth_count: number;
    tip_diameter_mm: number;
    root_diameter_mm?: number;
    face_width_mm: number;
  }> {
    const features = Array.isArray(fg?.machining_features?.features)
      ? fg.machining_features.features
      : [];
    return features
      .filter((f: any) => f?.type === 'AxiGroove' && Number(f.params?.tooth_count) > 0)
      .map((f: any) => ({
        tooth_count: Number(f.params.tooth_count),
        tip_diameter_mm: Number(f.params.tip_diameter_mm),
        ...(f.params.root_diameter_mm != null
          ? { root_diameter_mm: Number(f.params.root_diameter_mm) }
          : {}),
        face_width_mm: Number(f.params.face_width_mm),
      }));
  }

  private resolveMachiningHoleGroups(
    fg: any,
    summary: any,
  ): Array<{
    diameter_mm: number;
    count: number;
    depth_mm?: number;
    occurrences?: FeatureOccurrenceRef[];
  }> {
    const features = fg?.machining_features?.features;
    if (!Array.isArray(features)) {
      const fromGraph = holeGroupsOfGraph(fg?.feature_graph_v2?.features);
      return fromGraph.length > 0
        ? fromGraph
        : ((summary?.holeGroups ?? []) as Array<{ diameter_mm: number; count: number }>);
    }
    const byFace = occurrenceByFace(fg?.feature_graph_v2?.features);
    return holeGroupsOfFeatures(features, (faceIds) =>
      occurrencesOfFaces(faceIds, byFace),
    );
  }

  private buildDrawingCadConsistency(args: {
    item: BOMItemResponseDto;
    fg: any;
    family: string;
    geoBendCount: number;
    drawingBendCount: number | null;
  }): FactMismatch[] {
    const di = (args.item.drawingIntelligence ?? null) as Record<string, any> | null;
    const isSheetMetal = args.family === 'sheet_metal';
    const isMachining = isMachiningFamily(args.family);

    const drawingThreadCount = drawingStatedThreadCount(
      di?.threads as unknown[] | undefined,
    );
    const cadTapped = isMachining ? this.cadTappedHoles(args.fg) : null;

    const bendFeatureIds = isSheetMetal
      ? (
          (args.fg?.feature_graph_v2?.features ?? []) as Array<{
            id: string;
            feature_type: string;
          }>
        )
          .filter((f) => f.feature_type === 'StraightBend')
          .map((f) => f.id)
      : undefined;

    const dm = di?.dimensions_mm;
    const drawingDims: [number, number, number] | null =
      Number(dm?.L) > 0 && Number(dm?.W) > 0 && Number(dm?.H) > 0
        ? [Number(dm.L), Number(dm.W), Number(dm.H)]
        : null;
    const cadDims: [number, number, number] | null =
      Number(args.item.maxLength) > 0 &&
      Number(args.item.maxWidth) > 0 &&
      Number(args.item.maxHeight) > 0
        ? [
            Number(args.item.maxLength),
            Number(args.item.maxWidth),
            Number(args.item.maxHeight),
          ]
        : null;

    return detectDrawingCadMismatches(
      {
        bendCount: isSheetMetal ? args.drawingBendCount : null,
        sheetThicknessMm:
          isSheetMetal && Number(di?.sheet_thickness_mm) > 0
            ? Number(di?.sheet_thickness_mm)
            : null,
        threadCount: drawingThreadCount,
        dimensionsMm: drawingDims,
      },
      {
        bendCount: isSheetMetal ? args.geoBendCount : null,
        sheetThicknessMm: isSheetMetal
          ? resolveEffectiveSheetThicknessMm(
              args.item.scenarioOverrides,
              args.fg?.summary?.sheetThicknessMm,
              args.item.sheetThicknessMm ?? 0,
            ) || null
          : null,
        threadCount: cadTapped ? cadTapped.count : null,
        dimensionsMm: cadDims,
        bendFeatureIds,
        threadFeatureIds: cadTapped?.featureIds,
      },
    );
  }

  private cadTappedHoles(fg: any): { count: number; featureIds: string[] } {
    const byFace = occurrenceByFace(fg?.feature_graph_v2?.features);
    return threadedHolesToCompare(fg?.machining_features?.features ?? [], (faceIds) =>
      occurrencesOfFaces(faceIds, byFace),
    );
  }

  private resolveThreads(
    drawingThreads: Array<{ size: string; count: number; pitchMm?: number }>,
    fg: any,
  ): ThreadEntry[] {
    return mergeThreads(drawingThreads, this.cadTappedThreads(fg));
  }

  private cadTappedThreads(fg: any): ThreadEntry[] {
    const byFace = occurrenceByFace(fg?.feature_graph_v2?.features);
    return tappedHolesOfModel(fg, (faceIds) => occurrencesOfFaces(faceIds, byFace));
  }

  private resolveTurnedThreading(
    item: any,
    fg: any,
  ): { threads: ThreadEntry[]; externalThreads: ExternalThread[]; knurls: KnurlOp[] } {
    const rings = turnedRings(fg?.machining_features?.features);
    const { external, internal } = splitExternalThreads(
      drawingThreadsOf(item?.drawingIntelligence),
      rings,
      this.cadTappedThreads(fg),
    );
    const knurls = (item?.drawingIntelligence as { knurls?: unknown } | null | undefined)
      ?.knurls;
    return {
      threads: this.resolveThreads(internal, fg),
      externalThreads: external,
      knurls: knurlsOnRings(Array.isArray(knurls) ? knurls : [], rings),
    };
  }

  private async machiningWorkbookInput(
    rates: { convertStrict(from: string, to: string): number },
    localCode: string,
  ): Promise<MachiningWorkbookInput> {
    const { tables } = await this.machiningWorkbookTables();
    const to = (from: string, code: string): number | null => {
      if (code === from) return 1;
      try {
        return rates.convertStrict(from, code);
      } catch {
        return null;
      }
    };
    return { tables, inrToLocal: to('INR', localCode), inrToUsd: to('INR', 'USD') };
  }

  private async machiningWorkholdingInput(
    grade: string | null | undefined,
    features: readonly unknown[] | null | undefined,
    made?: MadeWorkholdingContext,
  ): Promise<MachiningWorkholdingInput | null> {
    const matClass = detectMaterialClass(grade ?? null);
    const [reference, minWall, cutCode] = await Promise.all([
      this.machiningLookup.getWorkholdingReference(),
      this.machiningLookup.getMachiningMinWall(matClass),
      this.machiningLookup.getMaterialCutCode(matClass),
    ]);
    if (reference.rules.length === 0) return null;
    const walls = measuredWalls(features).map((w) => w.value);
    const tooling = made ? await this.machiningWorkholdingTooling(made) : null;
    return {
      reference,
      thinWall:
        walls.length > 0 && minWall ? Math.min(...walls) < minWall.recommendedMm : null,
      cutCodeFamily: cutCode != null ? Math.trunc(cutCode) : null,
      ...(tooling ? { tooling } : {}),
    };
  }

  private async machiningWorkholdingTooling(
    made: MadeWorkholdingContext,
  ): Promise<NonNullable<MachiningWorkholdingInput['tooling']> | null> {
    const prices = await this.machiningLookup.getWorkholdingItemPrices();
    if (prices.length === 0) return null;
    const to = (from: string, code: string): number | null => {
      if (code === from) return 1;
      try {
        return made.rates.convertStrict(from, code);
      } catch {
        return null;
      }
    };
    const usdToLocal = to('USD', made.localCode);
    const mill = made.mill;
    const indiaRate = (): NonNullable<
      MachiningWorkholdingInput['tooling']
    >['shop']['buildRate'] => {
      if (mill?.source !== 'mhr_database' || !(mill.rate > 0) || usdToLocal == null)
        return null;
      const local = mill.rate + (mill.labourRate ?? 0);
      const labour = mill.labourRate != null ? 'machine and labour' : 'machine';
      return {
        usdPerHr: local / usdToLocal,
        source: `${made.location}: the 3-axis mill's own ${labour} rate on file (${mill.machineName ?? '3-axis mill'}), ${Math.round(local * 100) / 100} ${made.localCode}/h; the reference gives the location no fixture build rate`,
      };
    };
    const [buildRate, mandrelBar, stock] = await Promise.all([
      priceRegion(made.location) === 'India'
        ? indiaRate()
        : this.machiningLookup.getFixtureBuildRate(),
      this.materialResolutionService.cheapestStockOfType(
        made.accessToken,
        made.location,
        'round_bar',
        'Steel',
      ),
      usesStockModel(made.item, made.family)
        ? this.stockMachiningChoice(
            made.item,
            made.fg,
            made.family as MachiningFamily,
            made.location,
          )
        : null,
    ]);
    const choice = stock?.choice;
    return {
      location: made.location,
      prices,
      shop: {
        buildRate,
        mandrelBar,
        stock: choice
          ? {
              reference: choice.stock,
              unitSystem: choice.unitSystem,
              remnantMm: choice.remnant.mm,
            }
          : null,
      },
      inrToUsd: to('INR', 'USD'),
      amortizationParts:
        made.annualVolume && made.productionLifeYears
          ? made.annualVolume * made.productionLifeYears
          : null,
    };
  }

  private async machiningRapidTransferFactor(): Promise<number | null> {
    return (
      (await this.machiningLookup.getVariables(['rapidTransferDistanceFactor']))
        .rapidTransferDistanceFactor ?? null
    );
  }

  private async machiningWorkbookTables(): Promise<MachiningWorkbookInput> {
    const tables = Object.fromEntries(
      await Promise.all(
        WORKBOOK_TABLES.map(
          async (t) => [t, await this.machiningLookup.getWorkbookTable<any>(t)] as const,
        ),
      ),
    );
    return { tables, inrToLocal: null, inrToUsd: null };
  }

  private async machiningCapabilityInput() {
    const r = await this.machiningLookup.getCapabilityRules();
    return { capabilityRules: r.rules, capabilityRulesMissing: r.missing };
  }

  private engineFinishTrigger(item: any, need: MachiningNeedView): number | null {
    return need.assessed ? null : this.resolveTightestRaMicron(item);
  }

  private resolveTightestRaMicron(item: any): number | null {
    const di = item?.drawingIntelligence as any;
    const raValue = di?.surfaceFinishRa?.value ?? di?.surface_finish_ra ?? null;
    const raMicron = typeof raValue === 'number' ? raValue : parseFloat(raValue ?? '');
    return Number.isFinite(raMicron) && raMicron > 0 ? raMicron : null;
  }

  private humanizeMachineClass(machineClass: string): string {
    return machineClass
      .split('_')
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }

  private static badgeLowestCost(routes: RouteResultDto[]): void {
    const recommended = selectRecommendedRoute(routes.filter(isRecommendable));
    routes.forEach((r) => {
      r.badges.lowestCost = r === recommended;
    });
  }

  private static badgeFastestAndBestQuality(routes: RouteResultDto[]): void {
    const ranked = new Set(recommendableRoutes(routes.filter(isRecommendable)));
    const fastest = Math.min(...[...ranked].map((r) => r.cycleTimes.totalMin));
    const fewestSetups = Math.min(...[...ranked].map((r) => r.setupCount ?? 99));
    routes.forEach((r) => {
      r.badges.fastest = ranked.has(r) && r.cycleTimes.totalMin === fastest;
      r.badges.bestQuality = ranked.has(r) && (r.setupCount ?? 99) === fewestSetups;
    });
  }

  private static catalogFeatures(fg: any): unknown[] | undefined {
    return (fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2)
      ?.features as unknown[] | undefined;
  }

  private listedMachiningRoute(
    cls: string,
    compatibility: NonNullable<ReturnType<typeof machiningCatalogCompatibility>>,
    ratesSource: string,
    features: readonly unknown[] | undefined,
  ): RouteResultDto {
    const reasons = [
      catalogGapSummary(
        this.humanizeMachineClass(cls),
        features,
        compatibility.incompatibilities,
      ),
    ];
    return {
      routeId: cls as unknown as RouteId,
      routeLabel: this.humanizeMachineClass(cls),
      processFamily: 'cutting',
      toolingVolumeNote: null,
      autoRoutable: false,
      processLines: [],
      materialCost: 0,
      abrasiveCost: 0,
      totalProcessCost: 0,
      totalCost: null,
      isFeasible: false,
      dataComplete: false,
      dataGaps: [],
      cycleTimes: {
        cuttingMin: 0,
        pressBrakeMin: 0,
        tappingMin: 0,
        deburrMin: 0,
        totalMin: 0,
      },
      badges: { lowestCost: false, fastest: false, bestQuality: false },
      capability: {
        cuttingCapable: false,
        pressBrakeCapable: true,
        overallCapable: false,
        confidence: 'high',
        estimatedTonnage: null,
        reasonCodes: [],
        warnings: reasons,
      },
      warnings: reasons,
      ratesSource,
      machineCapabilityWarnings: reasons,
      compatibility,
    };
  }

  private static readonly ROUTER_NOT_PRICED =
    'The reference holds no router feed table, so routering cannot be timed: enter the feed rate and depth per pass on the line to price it.';

  private unpricedMachiningRoute(
    cls: string,
    compatibility: NonNullable<ReturnType<typeof machiningCatalogCompatibility>>,
    ratesSource: string,
    reason: string,
  ): RouteResultDto {
    return {
      ...this.listedMachiningRoute(cls, compatibility, ratesSource, undefined),
      isFeasible: true,
      warnings: [reason],
      machineCapabilityWarnings: [reason],
      dataGaps: [{ process: this.humanizeMachineClass(cls), machineClass: cls, reason }],
      capability: {
        cuttingCapable: true,
        pressBrakeCapable: true,
        overallCapable: true,
        confidence: 'high',
        estimatedTonnage: null,
        reasonCodes: [],
        warnings: [reason],
      },
    };
  }

  private async machiningVerdicts(
    role: MachiningRouteRole,
    fg: any,
    location: string,
    accessToken: string,
  ) {
    const stations = loadMachiningCalculatorSpec().stations;
    const catalog = await this.machiningLookup.getOperationCatalog();
    const features = BomItemCostingService.catalogFeatures(fg);
    const classes = await this.machineDiscoveryService.getEligibleClasses(
      role,
      location,
      accessToken,
    );
    return classes.map((cls) => ({
      cls,
      verdict: machiningCatalogCompatibility(
        features,
        catalog,
        stations[cls] ?? this.humanizeMachineClass(cls),
      ),
    }));
  }

  private primaryMachiningRates(
    mhrRates: Awaited<ReturnType<typeof this.rates.resolveMHRRates>>,
  ): Map<string, MHRRateInput> {
    return new Map<string, MHRRateInput>([
      ['3_axis_mill', mhrRates.mill3ax],
      ['4_axis_mill', mhrRates.mill4ax],
      ['5_axis_mill', mhrRates.mill5ax],
      ['2_axis_lathe', mhrRates.lathe2ax],
      ['3_axis_lathe', mhrRates.lathe3ax],
      ['2_axis_bar_feed_lathe_with_sub_spindle', mhrRates.latheBarFeed2ax],
      ['3_axis_bar_feed_lathe_with_sub_spindle', mhrRates.latheBarFeed3ax],
      ['machining_millturn', mhrRates.machiningMillturn],
      ['simultaneous_turning', mhrRates.simultaneousTurning],
    ]);
  }

  private async milledRouteMachines(
    fg: any,
    location: string,
    accessToken: string,
    rates: ReadonlyMap<string, MHRRateInput>,
  ) {
    const [mills, lathes] = await Promise.all([
      this.machiningVerdicts('primary_milling', fg, location, accessToken),
      this.machiningVerdicts('primary_turning', fg, location, accessToken),
    ]);
    const rated = lathes.filter((m) => rates.has(m.cls));
    return {
      discoveredMills: mills.map((m) => m.cls),
      priced: [
        ...mills.filter((m) => rates.has(m.cls)),
        ...rated.filter((m) => m.verdict?.status === 'compatible'),
      ].map((m) => ({ cls: m.cls as MachineClassId, compatibility: m.verdict })),
      cannotMake: rated.flatMap((m) =>
        m.verdict?.status === 'incompatible'
          ? [{ cls: m.cls, compatibility: m.verdict }]
          : [],
      ),
    };
  }

  private async machinesThatCannotMake(
    role: MachiningRouteRole,
    fg: any,
    location: string,
    accessToken: string,
    ratesSource: string,
  ): Promise<RouteResultDto[]> {
    return (await this.machiningVerdicts(role, fg, location, accessToken)).flatMap(
      ({ cls, verdict }) =>
        verdict?.status === 'incompatible'
          ? [
              this.listedMachiningRoute(
                cls,
                verdict,
                ratesSource,
                BomItemCostingService.catalogFeatures(fg),
              ),
            ]
          : [],
    );
  }

  private async routerRoutes(
    fg: any,
    location: string,
    accessToken: string,
    ratesSource: string,
  ): Promise<RouteResultDto[]> {
    return (
      await this.machiningVerdicts('primary_routing', fg, location, accessToken)
    ).flatMap(({ cls, verdict }) => {
      if (!verdict) return [];
      return [
        verdict.status === 'incompatible'
          ? this.listedMachiningRoute(
              cls,
              verdict,
              ratesSource,
              BomItemCostingService.catalogFeatures(fg),
            )
          : this.unpricedMachiningRoute(
              cls,
              verdict,
              ratesSource,
              BomItemCostingService.ROUTER_NOT_PRICED,
            ),
      ];
    });
  }

  private async buildMilledRoutes(
    id: string,
    item: any,
    fg: any,
    summary: any,
    grade: string | null,
    materialCostPerKg: number,
    materialDensityKgM3: number,
    materialSource: 'db' | 'default',
    mhrRates: Awaited<ReturnType<typeof this.rates.resolveMHRRates>>,
    batchSize: number,
    comparisonWarnings: string[],
    locInfo: (typeof LOCATION_INFO)[string],
    location: string,
    stockMaterial: StockRouteMaterial,
    surfaceTreatmentDbRate?: SurfaceTreatmentDbRate | null,
    deburrLinearSpeedMmPerSec?: number | null,
    jigBoreTable?: any[] | null,
    cylindricalGrindingParams?: {
      workSpeedMMin: number;
      roughInfeedMm: number;
      finishInfeedMm: number;
      roughAxialFeedRevMm: number;
      finishAxialFeedRevMm: number;
      dataFound: boolean;
    } | null,
    internalGrindingParams?: {
      workSpeedMMin: number;
      roughInfeedMm: number;
      finishInfeedMm: number;
      roughAxialFeedRevMm: number;
      finishAxialFeedRevMm: number;
      dataFound: boolean;
    } | null,
    keywayBroach?: KeywayBroachReference | null,
    wireEdmParams?: {
      roughFeedRateMmPerMin: number;
      finishFeedRateMmPerMin: number;
      dataFound: boolean;
    } | null,
    accessToken: string = '',
    workbook: MachiningWorkbookInput | null = null,
    workholding: MachiningWorkholdingInput | null = null,
  ): Promise<Omit<RouteComparisonDto, 'recommendedRouteId'>> {
    const milledCncSummary = machiningFeatureCounts(fg?.machining_features);
    const holeCount =
      milledCncSummary !== null
        ? milledCncSummary.drilledHoles
        : ((summary.holeCount ?? item.holeCount ?? 0) as number);
    const threads = ((item.drawingIntelligence as any)?.threads ?? []).map((t: any) => ({
      size: String(t.size ?? t.spec ?? '').trim(),
      count: Number(t.count) || 1,
      ...(Number(t.pitch) > 0 ? { pitchMm: Number(t.pitch) } : {}),
    })) as Array<{ size: string; count: number; pitchMm?: number }>;
    const maxLength = ((item as any).maxLength ?? 0) as number;
    const maxWidth = ((item as any).maxWidth ?? 0) as number;
    const maxHeight = ((item as any).maxHeight ?? 0) as number;
    const finishedWeightKg = ((item as any).weight ?? 0) as number;

    const stock = await this.stockMachiningRoutes(item, fg, 'milled', {
      location,
      accessToken,
      batchSize,
      ...stockMaterial,
    });
    const featurePlan = await this.machiningFeaturePlan(
      item,
      fg,
      grade,
      accessToken,
      stock.asSuppliedFaceIds,
      stock.input('saw').blankResult,
      stock.millOps,
    );
    comparisonWarnings.push(...featurePlan.warnings);

    const toleranceNeed = await this.featureToleranceService.getMachiningNeed(
      item.id,
      accessToken,
      undefined,
      'milled',
    );
    const baseInput: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'> = {
      cam: null,
      camOnly: millingTimedByCam(item),
      fromDrawing: costedFromDrawing(item),
      machinabilityRating: featurePlan.machinabilityRating ?? undefined,
      millingRemovalRateMm3PerMin: await this.machiningLookup.getMillingRemovalRate(
        detectMaterialClass(grade),
      ),
      millingFinishing: await this.machiningLookup.getMillingFinishing(
        detectMaterialClass(grade),
      ),
      rapidTransferDistanceFactor: await this.machiningRapidTransferFactor(),
      partSetup: await this.partSetupInput(
        await this.partSetupSides(fg, item, accessToken),
      ),
      featureOps: featurePlan.featureOps,
      gunDrillCandidates: featurePlan.deepHoleSplit.gunDrillCandidates,
      deepBoreCandidates: featurePlan.deepHoleSplit.deepBoreCandidates,
      gunDrillTable: await this.machiningLookup.getGunDrillingTable(),
      deepBoreMaterials: await this.machiningLookup.getDeepBoreMaterials(),
      gunDrillRate: mhrRates.gunDrill,
      deepBoreRate: mhrRates.deepBoreMachine,
      keywayCandidates: featurePlan.keywaySplit.keywayCandidates,
      wireEdmCandidates: featurePlan.wireEdmSplit.wireEdmCandidates,
      volume: (item.volume ?? 0) as number,
      surfaceArea: (item.surfaceArea ?? 0) as number,
      maxLength,
      maxWidth,
      maxHeight,
      holeCount,
      holeGroups: this.resolveMachiningHoleGroups(fg, summary),
      sharpEdgeLengthMm: (fg?.machining_features?.edges?.sharp_edge_length_mm ?? null) as
        number | null,
      sharpEdgeFaceIds: (fg?.machining_features?.edges?.sharp_edge_face_ids ?? null) as
        number[] | null,
      burrEdges: burrEdgesOfGraph(fg),
      deburr: await this.deburrInput(),
      pocketCount: machiningFeatureCounts(fg?.machining_features)?.pockets ?? 0,
      materialGrade: grade,
      materialCostPerKg,
      materialDensityKgM3,
      materialSource,
      threads: this.resolveThreads(threads, fg),
      tightestToleranceMm: ((item as any).tightestToleranceMm ?? null) as number | null,
      gdtFeatureCount: resolveGdtCallouts(fg, item.drawingIntelligence).length,
      batchSize,
      family: 'milled',
      finishedWeightKg,
      deburrRate: preferRealRate(mhrRates.manualDeburr, mhrRates.deburring),
      inspectionRate: preferRealRate(mhrRates.machiningInspection, mhrRates.inspection),
      surfaceTreatment: null,
      surfaceTreatmentDbRate: surfaceTreatmentDbRate ?? null,
      inspectedFeatures: inspectedOccurrences(fg?.feature_graph_v2?.features as any),
      inspection: await this.inspectionWork(id, accessToken),
      location,
      deburrLinearSpeedMmPerSec: deburrLinearSpeedMmPerSec ?? null,
      deburrMatch:
        (await this.machiningLookup.getDeburrParams(detectMaterialClass(grade))).match ??
        null,
      workbook,
      machiningCalculators: await this.resolveMachiningCalculators(accessToken, id),
      workholderTable: await this.machiningLookup.getWorkholderTable(),
      workholding,
      jigBoreTable: jigBoreTable ?? null,
      jigBoreRate: mhrRates.jigBore,
      ...(await this.machiningCapabilityInput()),
      heatTreatment: ((item as any).heatTreatment ?? null) as string | null,
      jigGrindRate: mhrRates.jigGrind,
      tightestRaMicron: this.engineFinishTrigger(item, toleranceNeed),
      cylindricalGrindingParams: cylindricalGrindingParams ?? null,
      internalGrindingParams: internalGrindingParams ?? null,
      internalGrindingRate: mhrRates.internalGrinder,
      planarFaces: this.resolvePlanarFaces(fg),
      surfaceGrindingParams: await this.machiningLookup.getSurfaceGrindingParams(
        detectMaterialClass(grade),
      ),
      surfaceGrindingRate: mhrRates.surfaceGrinder,
      ...(await this.polygonInputs(item, fg)),
      keywayBroach: keywayBroach ?? null,
      broachRate: mhrRates.broach,
      wireEdmParams: wireEdmParams ?? null,
      wireEdmRate: mhrRates.wireEdm,
      wireRecorded: await this.wireRecordedFor(id, accessToken),
    };

    const primaryRateByClass = this.primaryMachiningRates(mhrRates);
    const realOperationCategories = await this.resolveMachiningOperationCategories(
      accessToken,
      [...primaryRateByClass.values()].map((r) => r.machineClass),
    );
    const machines = await this.milledRouteMachines(
      fg,
      location,
      accessToken,
      primaryRateByClass,
    );
    if (machines.discoveredMills.length === 0) {
      throw new Error(
        `No primary milling machine classes discovered for location "${location}" — ` +
          'process_taxonomy.machining_route_role (migration 780) and mhr_records.canonical_process_id ' +
          '(migration 781) must be run against the live database before Route Comparison can offer milling routes.',
      );
    }

    const pocketCount = machiningFeatureCounts(fg?.machining_features)?.pockets ?? 0;
    const axisRequirement = await this.millClassNeed(item, fg, accessToken);
    const requiredClass = axisRequirement.required as MachineClassId | null;

    const threadCount = baseInput.threads.reduce((s, t) => s + t.count, 0);

    const priceable = [
      ...machines.priced.map((m) => ({
        ...m,
        ruledOut: null as RouteCompatibility | null,
      })),
      ...machines.cannotMake.map(
        (
          m,
        ): {
          cls: MachineClassId;
          compatibility: RouteCompatibility | null;
          ruledOut: RouteCompatibility | null;
        } => ({
          cls: m.cls as MachineClassId,
          compatibility: m.compatibility,
          ruledOut: m.compatibility,
        }),
      ),
    ];
    const operationCatalog =
      machines.cannotMake.length > 0
        ? ((await this.machiningLookup.getOperationCatalog()) ?? [])
        : [];
    const catalogProcess = (cls: string) =>
      loadMachiningCalculatorSpec().stations[cls] ?? this.humanizeMachineClass(cls);
    const featureCatalog = await this.machiningLookup.getOperationCatalog();
    const envelopeOf = (cls: MachineClassId) => {
      const candidate = primaryRateByClass.get(cls)!.selection?.balanced?.candidate;
      return checkMachiningCapability(
        cls,
        maxLength,
        maxWidth,
        maxHeight,
        finishedWeightKg,
        candidate?.capability,
        candidate?.capabilitySource,
      );
    };
    const makesThePart = (cls: MachineClassId) =>
      envelopeOf(cls).overallCapable &&
      meetsRequiredMilledClass(cls, requiredClass) &&
      hasMachineRate(primaryRateByClass.get(cls)!);
    const transferClasses = machines.priced.map((m) => m.cls).filter(makesThePart);
    const { splits: setupSplits, unreachedFaces } = await this.milledSetupSplits({
      item,
      fg,
      grade,
      accessToken,
      asSuppliedFaceIds: stock.asSuppliedFaceIds,
      featureOps: featurePlan.featureOps,
      classes: machines.priced.map((m) => m.cls),
      canTransfer: transferClasses.length > 0,
    });
    const transferFrom = {
      base: { ...baseInput, ...stock.input('saw'), cam: null },
      classes: transferClasses,
      rateOf: (cls: MachineClassId) => primaryRateByClass.get(cls)!,
      tapping: mhrRates.tapping,
    };
    const finer = await this.finerOperations({
      id: item.id,
      accessToken,
      family: 'milled',
      grade,
      mhrRates,
      batchSize,
      routeClasses: priceable.map((r) => r.cls),
      need: toleranceNeed,
    });
    const lineSetupsCtx = await this.lineSetupsContext(fg);
    const cams = millingTimedByCam(item)
      ? await this.camTimeFor(
          item.id,
          accessToken,
          priceable
            .filter((r) => !r.ruledOut)
            .flatMap((r) => primaryRateByClass.get(r.cls) ?? []),
        )
      : null;
    const routes: RouteResultDto[] = priceable.map(
      ({ cls: mc, compatibility: verdict, ruledOut }) => {
        const routeRate = primaryRateByClass.get(mc)!;
        const makeable = ruledOut
          ? workTheMachineCanMake(
              ruledOut,
              operationCatalog,
              catalogProcess(mc),
              baseInput.featureOps,
              baseInput.threads,
            )
          : null;
        const split =
          cams?.base?.source === 'generated' ? null : (setupSplits.get(mc) ?? null);
        const allSetups = baseInput.partSetup?.setups ?? null;
        const engineCost = computeMillingCostSummary(
          {
            ...baseInput,
            ...(makeable
              ? {
                  threads: makeable.threads,
                  ...(makeable.operations ? { featureOps: makeable.operations } : {}),
                }
              : {}),
            ...(split
              ? {
                  featureOps: split.stay,
                  ...(baseInput.partSetup && allSetups !== null
                    ? {
                        partSetup: {
                          ...baseInput.partSetup,
                          setups: Math.max(1, allSetups - split.awaySetups),
                          approaches: split.stayApproaches,
                        },
                      }
                    : {}),
                }
              : {}),
            cam: split || makeable ? null : (cams?.on(routeRate) ?? null),
            ...stock.input('saw'),
            mhrRate: routeRate,
            tappingRate: this.rates.inheritCncTappingRate(mhrRates.tapping, routeRate),
          },
          mc,
        );
        const ownCost = stock.apply(engineCost, 'saw');
        const awayOps = split
          ? split.away
          : makeable?.operations
            ? (baseInput.featureOps ?? []).filter(
                (o) => !makeable.operations!.includes(o),
              )
            : [];
        const transfer =
          awayOps.length > 0
            ? this.transferOffer(
                transferFrom,
                {
                  ops: awayOps,
                  threads:
                    split || !makeable || makeable.threads.length > 0
                      ? []
                      : baseInput.threads,
                  setups: split ? split.awaySetups : allSetups,
                  ...(split ? { approaches: split.awayApproaches } : {}),
                },
                mc,
              )
            : null;
        const envelope = envelopeOf(mc);
        const composed = transfer
          ? this.composedRoute({
              cls: mc,
              rate: routeRate,
              ownCost,
              offer: transfer,
              awaySetups: split ? split.awaySetups : (allSetups ?? 1),
              ownSides:
                allSetups === null
                  ? null
                  : split
                    ? allSetups - split.awaySetups
                    : allSetups,
              allSetups,
              unreachedFaces,
              ownHolds: envelope.overallCapable && hasMachineRate(routeRate),
              awayHolds: makesThePart(transfer.cls),
              finer,
            })
          : null;
        const cost = composed
          ? composed.cost
          : withFinerOperations(ownCost, finer.price?.(routeRate), mc);
        const breakdownCtx = {
          location,
          calculators: baseInput.machiningCalculators,
          realOperationCategories,
          warnings: [] as string[],
        };
        this.attachMilledFeatureBreakdown(
          cost.processLines,
          mc,
          split ? split.stay : (makeable?.operations ?? baseInput.featureOps ?? []),
          { ...breakdownCtx, rate: routeRate },
        );
        if (transfer)
          this.attachMilledFeatureBreakdown(cost.processLines, transfer.cls, awayOps, {
            ...breakdownCtx,
            rate: primaryRateByClass.get(transfer.cls),
          });
        for (const cls of [mc, ...(transfer ? [transfer.cls] : [])]) {
          this.attachCamOperationFeatures(
            cost.processLines,
            cls,
            BomItemCostingService.catalogFeatures(fg),
            featureCatalog,
          );
        }
        const verified =
          composed !== null &&
          split !== null &&
          !ruledOut &&
          composed.findings.length === 0;
        const compatibility = transfer && ruledOut ? null : verdict;
        const meetsClass = meetsRequiredMilledClass(mc, requiredClass);
        const alsoLeftOut = makeable?.leftOut.length
          ? ` Also not costed, as the catalog gives it no such operation: ${makeable.leftOut.join(', ')}.`
          : '';
        const elsewhere = transfer ? this.humanizeMachineClass(transfer.cls) : null;
        const capabilityWarnings = [
          ...(ruledOut
            ? [
                elsewhere
                  ? `${catalogGapSummary(this.humanizeMachineClass(mc), BomItemCostingService.catalogFeatures(fg), ruledOut.incompatibilities)} That work is made on the ${elsewhere}, as its own operation with its own setup.`
                  : `${catalogGapSummary(this.humanizeMachineClass(mc), BomItemCostingService.catalogFeatures(fg), ruledOut.incompatibilities)}${alsoLeftOut}`,
              ]
            : []),
          ...envelope.machineCapabilityWarnings,
        ];
        if (!meetsClass && requiredClass) {
          capabilityWarnings.push(
            split && elsewhere
              ? `${split.awaySetups} setup${split.awaySetups === 1 ? '' : 's'} the ${this.humanizeMachineClass(mc)} cannot take ${split.awaySetups === 1 ? 'is' : 'are'} made on the ${elsewhere}, as its own operation with its own setup: ${axisRequirement.reason}`
              : `Features need a ${requiredClass.replace(/_/g, ' ')} or higher: ${axisRequirement.reason}`,
          );
        }
        if (!requiredClass) capabilityWarnings.push(axisRequirement.reason);
        if (!hasMachineRate(routeRate))
          capabilityWarnings.push(
            `HR Rates has no ${this.humanizeMachineClass(mc)} machine with a rate for ${location}.`,
          );
        if (composed && !verified && composed.findings.length > 0)
          capabilityWarnings.splice(
            ruledOut ? 1 : 0,
            0,
            reviewSentence(composed.findings),
          );
        const overallCapable =
          envelope.overallCapable &&
          hasMachineRate(routeRate) &&
          (transfer !== null || (meetsClass && !ruledOut));
        const standing = machiningRouteStanding(mc, cost, overallCapable, compatibility);
        const unmadeGaps = transfer
          ? []
          : [
              ...(ruledOut?.incompatibilities ?? []).map(
                (i) => `${i.count} x ${i.featureType} not costed: ${i.reason}`,
              ),
              ...(makeable?.leftOut ?? []).map(
                (what) =>
                  `${what} not costed: ${this.humanizeMachineClass(mc)} has no such operation in the machining catalog`,
              ),
            ].map((reason) => ({
              process: this.humanizeMachineClass(mc),
              machineClass: mc,
              reason,
            }));
        const routeSetups = composed?.cost.setupCount ?? ownCost.setupCount ?? 1;
        const setupsByMachine = composed?.cost.setupsByMachine ?? [
          {
            machineClass: mc,
            label: this.humanizeMachineClass(mc),
            setups: routeSetups,
            ...(ownCost.setupPlan ? { plan: ownCost.setupPlan } : {}),
          },
        ];
        this.attachLineSetups(
          cost.processLines,
          lineSetupsCtx,
          setupsByMachine,
          split && transfer
            ? new Map([
                [mc as string, split.stayApproaches],
                [transfer.cls as string, split.awayApproaches],
              ])
            : undefined,
        );
        return {
          routeId: mc as unknown as RouteId,
          routeLabel: this.humanizeMachineClass(mc),
          processFamily: 'cutting',
          toolingVolumeNote: null,
          autoRoutable: !ruledOut && (!transfer || verified),
          processLines: cost.processLines,
          materialCost: cost.materialCost,
          abrasiveCost: 0,
          totalProcessCost: cost.totalProcessCost,
          isFeasible: standing.isFeasible,
          dataComplete: standing.dataComplete && unmadeGaps.length === 0,
          dataGaps: [...standing.dataGaps, ...unmadeGaps],
          totalCost: cost.totalCost,
          cycleTimes: {
            cuttingMin: cost.cycleTimes.laserMin,
            pressBrakeMin: cost.cycleTimes.pressBrakeMin,
            tappingMin: cost.cycleTimes.tappingMin,
            deburrMin: cost.cycleTimes.deburrMin,
            totalMin: cost.cycleTimes.totalMin,
          },
          badges: { lowestCost: false, fastest: false, bestQuality: false },
          capability: {
            cuttingCapable: envelope.overallCapable && !ruledOut,
            pressBrakeCapable: true,
            overallCapable,
            confidence: overallCapable || ruledOut ? 'high' : 'low',
            estimatedTonnage: null,
            reasonCodes: [],
            warnings: capabilityWarnings,
          },
          warnings: cost.warnings,
          ratesSource: cost.ratesSource,
          sustainability: cost.sustainability
            ? {
                totalCo2Kg: cost.sustainability.totalCo2Kg,
                totalProcessEnergyKwh: cost.sustainability.totalProcessEnergyKwh,
                wasteCostInr: cost.sustainability.wasteCostInr,
                sustainabilityScore: cost.sustainability.sustainabilityScore,
              }
            : undefined,
          setupCount: routeSetups,
          setupsByMachine,
          machineCapabilityWarnings: capabilityWarnings,
          routeComplexityScore: computeRouteComplexityScore(
            holeCount,
            pocketCount,
            threadCount,
            routeSetups,
            baseInput.gdtFeatureCount,
          ),
          compatibility,
        };
      },
    );
    routes.push(
      ...(await this.routerRoutes(
        fg,
        location,
        accessToken,
        routes[0]?.ratesSource ?? RATES_SOURCE_LABEL,
      )),
    );

    BomItemCostingService.badgeLowestCost(routes);
    BomItemCostingService.badgeFastestAndBestQuality(routes);

    const billetWeightKg =
      (routes[0]?.materialCost ?? 0) / Math.max(materialCostPerKg, 1);
    const drawingCadConsistency = this.buildDrawingCadConsistency({
      item,
      fg,
      family: 'milled',
      geoBendCount: 0,
      drawingBendCount: null,
    });
    return {
      bomItemId: id,
      batchSize,
      materialCost: routes[0]?.materialCost ?? 0,
      materialGrade: grade ?? 'Unknown',
      grossWeightKg: Math.round(billetWeightKg * 1000) / 1000,
      materialCostPerKg,
      materialSource,
      routes,
      comparisonWarnings,
      drawingCadConsistency,
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
    };
  }

  private async stockMachiningChoice(
    item: any,
    fg: any,
    family: MachiningFamily,
    location: string,
  ): Promise<{ choice: StockMachiningChoice | null; missing: string[] }> {
    if (!this.stockMachiningCostService)
      return {
        choice: null,
        missing: ['the Stock Machining cost service is not available'],
      };
    const box = {
      length: ((item as any).maxLength ?? 0) as number,
      width: ((item as any).maxWidth ?? 0) as number,
      height: ((item as any).maxHeight ?? 0) as number,
    };
    return this.stockMachiningCostService.choose({
      location,
      overrides: item.scenarioOverrides,
      part: {
        machiningStock: fg?.summary?.machiningStock,
        family,
        box,
        volumeMm3: (item.volume ?? 0) as number,
        turned: this.resolveTurnedGeometry(fg, box),
      },
    });
  }

  async camStockOf(
    id: string,
    userId: string,
    token: string,
    kind: NcKind = 'mill',
  ): Promise<{
    form: string;
    sizesMm: [number, number, number];
    boreMm?: number;
  } | null> {
    const item = await this.items.findOne(id, userId, token);
    const family = isMachiningFamily(item.familyClassification)
      ? item.familyClassification!
      : 'milled';
    if (!usesStockModel(item, family)) return null;
    const saved = (
      item.scenarioOverrides as Record<string, unknown> | null | undefined
    )?.['location'];
    const location =
      typeof saved === 'string' && saved ? saved : DEFAULT_COSTING_LOCATION;
    const chosen = (
      await this.stockMachiningChoice(
        item,
        item.featureGraph,
        family as MachiningFamily,
        location,
      )
    ).choice?.selection.saw.chosen;
    if (!chosen) return null;
    if (kind === 'lathe') {
      const round = chosen.circumscribedMm;
      if (round == null || !(round > 0 && chosen.blank.lengthMm > 0)) return null;
      const bore = chosen.form === 'round_tube' ? chosen.bMm : null;
      return {
        form: chosen.form,
        sizesMm: [round, round, chosen.blank.lengthMm],
        ...(bore != null && bore > 0 ? { boreMm: bore } : {}),
      };
    }
    if (
      chosen.form === 'round_bar' ||
      chosen.form === 'hex_bar' ||
      chosen.form === 'round_tube'
    )
      return null;
    const sizes = blankSizesMm(chosen);
    return sizes.every((v) => v > 0) ? { form: chosen.form, sizesMm: sizes } : null;
  }

  async camReferenceCuttingOf(
    id: string,
    userId: string,
    token: string,
  ): Promise<ReferenceCutting | null> {
    const item = await this.items.findOne(id, userId, token);
    const grade =
      item.materialGrade ?? (item as { material?: string | null }).material ?? null;
    const [
      tblCuttingMaterialGroup,
      tblMillingConditions,
      tblDrillReamData,
      tblHssHoleSpeeds,
      tblBallNoseCutData,
    ] = await Promise.all([
      this.machiningLookup.getWorkbookTable<Record<string, unknown>>(
        'tblCuttingMaterialGroup',
      ),
      this.machiningLookup.getWorkbookTable<Record<string, unknown>>(
        'tblMillingConditions',
      ),
      this.machiningLookup.getWorkbookTable<Record<string, unknown>>('tblDrillReamData'),
      this.machiningLookup.getWorkbookTable<Record<string, unknown>>('tblHssHoleSpeeds'),
      this.machiningLookup.getWorkbookTable<Record<string, unknown>>(
        'tblBallNoseCutData',
      ),
    ]);
    return referenceCuttingOf(
      {
        tblCuttingMaterialGroup,
        tblMillingConditions,
        tblDrillReamData,
        tblHssHoleSpeeds,
        tblBallNoseCutData,
      },
      detectMaterialClass(grade),
    );
  }

  async camRouteWorkOf(
    id: string,
    userId: string,
    token: string,
    kind: NcKind = 'mill',
  ): Promise<CamRouteWork> {
    const item = await this.items.findOne(id, userId, token);
    const fg = item.featureGraph as any;
    const grade = (item.materialGrade ?? (item as any).material ?? null) as string | null;
    const plan = await this.machiningFeaturePlan(item, fg, grade, token);
    const features = ((
      fg?.feature_graph_v2 ??
      fg?.machining_features?.feature_graph_v2 ??
      null
    )?.features ?? null) as unknown[] | null;
    const wired = plan.wireEdmSplit.wireEdmCandidates.flatMap((c) => c.occurrences ?? []);
    const broached = plan.keywaySplit.keywayCandidates.flatMap(
      (c) => c.occurrences ?? [],
    );
    const turned = kind === 'lathe' ? this.resolveTurnedThreading(item, fg) : null;
    return {
      madeElsewhere: camFaceGroupsOf(features, [...wired, ...broached]),
      turned: turned ? camTurnedFeaturesOf(turned.externalThreads, turned.knurls) : [],
    };
  }

  async camWireWorkOf(
    id: string,
    userId: string,
    token: string,
  ): Promise<{
    machineId: string | null;
    wire: string;
    wireMm: number | null;
    threadingS: number;
    slots: {
      key: string;
      label: string;
      faces: number[];
      thicknessMm: number;
      passes: { name: string; feedMmMin: number }[];
    }[];
  } | null> {
    const item = await this.items.findOne(id, userId, token);
    const location = (item.scenarioOverrides as { location?: unknown } | null | undefined)
      ?.location;
    if (typeof location !== 'string' || !location) return null;
    const summary = await this.getCostSummary(id, userId, token, undefined, location);
    const line = summary.processLines.find((l) => l.wirePlan);
    const plan = line?.wirePlan;
    if (!line || !plan) return null;
    type Graph = { features?: unknown[] | null } | null | undefined;
    const fg = item.featureGraph as
      | {
          feature_graph_v2?: Graph;
          machining_features?: { feature_graph_v2?: Graph } | null;
        }
      | null
      | undefined;
    const features =
      (fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2)?.features ??
      null;
    const slots = plan.slots.flatMap((slot) => {
      const faces = camFaceGroupsOf(features, [
        { featureId: slot.featureId, occurrenceIndex: slot.occurrenceIndex },
      ]).at(0);
      return faces
        ? [
            {
              key: slot.key,
              label: slot.label,
              faces,
              thicknessMm: slot.thicknessMm,
              passes: slot.passes,
            },
          ]
        : [];
    });
    const stated = /(\d+(?:\.\d+)?)\s*mm/i.exec(plan.wire);
    const wireMm = stated ? Number(stated[1]) : null;
    return {
      machineId:
        line.machineSelection?.balanced.candidate.machineId ?? line.mhrId ?? null,
      wire: plan.wire,
      wireMm: wireMm != null && wireMm >= 0.02 && wireMm <= 1 ? wireMm : null,
      threadingS: plan.threadingS,
      slots,
    };
  }

  private async wireRecordedFor(
    bomItemId: string,
    accessToken: string,
  ): Promise<RecordedWire | null> {
    if (!accessToken) return null;
    try {
      const { data, error } = await this.databaseService
        .getUserClient(accessToken)
        .from('bom_item_nc_programs')
        .select('file_name, kind, result')
        .eq('bom_item_id', bomItemId)
        .eq('kind', 'wire');
      if (error) throw new Error(error.message);
      return recordedWireOf(data);
    } catch (error) {
      this.logger.warn(
        `The wire EDM programs of part ${bomItemId} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private async machinedPieceOf(
    item: any,
    fg: any,
    family: string,
    location: string,
    densityKgM3: number,
  ): Promise<MachinedPiece | null> {
    if (!usesStockModel(item, family)) return null;
    const chosen = (
      await this.stockMachiningChoice(item, fg, family as MachiningFamily, location)
    ).choice?.selection.saw.chosen;
    if (!chosen) return null;
    const sizesMm = blankSizesMm(chosen).sort((a, b) => b - a) as [
      number,
      number,
      number,
    ];
    if (!sizesMm.every((v) => v > 0)) return null;
    return {
      sizesMm,
      weightKg: densityKgM3 > 0 ? (chosen.blank.volumeMm3 / 1e9) * densityKgM3 : null,
      bar:
        chosen.circumscribedMm != null
          ? { diameterMm: chosen.circumscribedMm, lengthMm: chosen.blank.lengthMm }
          : null,
    };
  }

  async camMachineOf(
    id: string,
    userId: string,
    token: string,
    wanted?: NcKind,
  ): Promise<string | null> {
    const item = await this.items.findOne(id, userId, token);
    const location = (
      item.scenarioOverrides as Record<string, unknown> | null | undefined
    )?.['location'];
    if (typeof location !== 'string' || !location) return null;
    const comparison = await this.getRouteComparison(
      id,
      userId,
      token,
      undefined,
      location,
    );
    const routeId =
      comparison.recommendedRouteId ?? selectAppliableRoute(comparison.routes)?.routeId;
    const lines =
      comparison.routes.find((r) => r.routeId === routeId)?.processLines ?? [];
    return (
      lines
        .filter((l) => ncKindOf(l.machineClass, wanted) != null)
        .map((l) => l.machineSelection?.balanced?.candidate?.machineId ?? l.mhrId)
        .find((machineId) => !!machineId) ?? null
    );
  }

  private async stockMachiningPriceForm(
    item: any,
    fg: any,
    family: string,
    location: string,
  ): Promise<{ stockPriceForm?: StockPriceForm }> {
    if (!usesStockModel(item, family)) return {};
    const form = (
      await this.stockMachiningChoice(item, fg, family as MachiningFamily, location)
    ).choice?.selection.saw.chosen?.form;
    const priced = form ? stockPriceFormOf(form) : null;
    return priced ? { stockPriceForm: priced } : {};
  }

  private async stockMachiningRoutes(
    item: any,
    fg: any,
    family: MachiningFamily,
    ctx: {
      location: string;
      accessToken: string;
      batchSize: number;
      usdToLocal: number;
      fx: RateSnapshot;
      material: StockRouteMaterial['material'];
    },
  ): Promise<{
    plan: StockMachiningPlan;
    asSuppliedFaceIds: number[];
    input: (cutOff: StockCutOff) => ReturnType<typeof stockEngineInput>;
    apply: <T extends CostSummaryDto>(cost: T, cutOff: StockCutOff) => T;
    millOps: OperationLine[];
  }> {
    const { choice, missing } = await this.stockMachiningChoice(
      item,
      fg,
      family,
      ctx.location,
    );
    const nearNet = await this.nearNetBlankOfItem(
      (item as { id: string }).id,
      ctx.accessToken,
    );
    if (nearNet.blank) {
      const blank = nearNet.blank;
      const stockForm = choice?.selection.saw.chosen?.form ?? null;
      const priceForm = stockForm ? stockPriceFormOf(stockForm) : null;
      const perKg = priceForm ? ctx.material.pricesPerKg[priceForm] : undefined;
      const priceBasis =
        perKg != null && priceForm
          ? `The blank's metal is priced by its weight at the ${priceForm.replace(/_/g, ' ')} price of the material: a forging's own price is not on file, and its forging cost is not in this quote.`
          : "The blank's metal is not priced: the material has no stock price on file. Its forging cost is not in this quote either.";
      const holes = BomItemCostingService.boresOnTheTurningAxis(fg);
      const blankResult = nearNetBlankResult(
        blank,
        turnedRings(
          (fg as { machining_features?: { features?: unknown } } | null)
            ?.machining_features?.features,
        ),
        holes,
      );
      return {
        plan: {
          sawCosted: false,
          choice: null,
          priced: null,
          scrapCostPercent: null,
          missing: [],
          warnings: [],
        },
        asSuppliedFaceIds: blank.asSuppliedFaceIds,
        input: () => ({
          blankResult,
          stockCutOff: 'saw',
          ...(perKg != null ? { materialCostPerKg: perKg } : {}),
        }),
        apply: (cost) => withNearNetBlank(cost, blank, priceBasis),
        millOps: [],
      };
    }
    const zeroCtx = {
      qairPerHr: 0,
      inspTimeMin: 0,
      samplingRate: 0,
      yieldPct: 1,
      netMatCost: 0,
      netWeightKg: 0,
      scrapPricePerKg: 0,
    };
    const name = ctx.material.name ?? ctx.material.grade ?? 'the material';
    const sawCosted = isStockMachining(item);
    const roughing =
      family === 'milled'
        ? {
            cutter: await this.perimeterCutter(fg, ctx.material.grade, ctx.accessToken),
            priceCuts: (cuts: readonly PlateCutRequest[]) =>
              this.plateCutPrices({
                accessToken: ctx.accessToken,
                location: ctx.location,
                fx: ctx.fx,
                grade: ctx.material.grade,
                batchSize: ctx.batchSize,
                costContext: zeroCtx,
                cuts,
              }),
          }
        : undefined;
    const priced =
      choice && this.stockMachiningCostService
        ? await this.stockMachiningCostService.price({
            client: this.databaseService.getClient(ctx.accessToken),
            accessToken: ctx.accessToken,
            location: ctx.location,
            choice,
            sawCosted,
            material: {
              name,
              grade: ctx.material.grade,
              densityKgM3: ctx.material.densityKgM3 > 0 ? ctx.material.densityKgM3 : null,
              pricePerKgUsd: Object.fromEntries(
                Object.entries(ctx.material.pricesPerKg)
                  .filter(([, v]) => v > 0)
                  .map(([form, v]) => [form, v / ctx.usdToLocal]),
              ),
              priceBorrowedFrom: ctx.material.priceBorrowedFrom,
              record: ctx.material.record ?? null,
            },
            batchSize: ctx.batchSize,
            usdToLocal: ctx.usdToLocal,
            costContext: zeroCtx,
            ...(roughing ? { roughing } : {}),
          })
        : null;
    const plan: StockMachiningPlan = {
      sawCosted,
      choice,
      priced: priced?.stock ?? null,
      scrapCostPercent: priced?.material?.scrapCostPercent ?? null,
      missing: [...missing, ...(priced?.missing ?? [])],
      warnings: [
        ...(priced?.warnings ?? []),
        ...(nearNet.warning ? [nearNet.warning] : []),
      ],
    };
    const sawn = choice?.selection.saw.chosen;
    const supplied = sawn
      ? asSuppliedFaces(sawn, choice.part, choice.faces)
      : { curvedWall: [], planarFace: [] };
    return {
      plan,
      asSuppliedFaceIds: [...supplied.curvedWall, ...supplied.planarFace],
      input: (cutOff) =>
        stockEngineInput(choice, cutOff, ctx.material.pricesPerKg, plan.priced),
      apply: (cost, cutOff) =>
        costedFromDrawing(item as Parameters<typeof costedFromDrawing>[0])
          ? measuredFromDrawing(withStockMachining(cost, plan, cutOff))
          : withStockMachining(cost, plan, cutOff),
      millOps: plan.priced?.saw.roughing?.millOps ?? [],
    };
  }

  static boresOnTheTurningAxis(
    fg: unknown,
  ): { key: string; diameterMm: number; faceIds: number[] }[] {
    interface Recognised {
      type?: string;
      variant?: string | null;
      face_ids?: number[];
      params?: {
        diameter_mm?: number | null;
        distance_from_axis_mm?: number | null;
      } | null;
    }
    const graph = fg as {
      machining_features?: { features?: unknown };
      feature_graph_v2?: { features?: Parameters<typeof occurrenceByFace>[0] };
    } | null;
    const recognised = graph?.machining_features?.features;
    if (!Array.isArray(recognised)) return [];
    const byFace = occurrenceByFace(graph?.feature_graph_v2?.features);
    const seen = new Set<string>();
    const out: { key: string; diameterMm: number; faceIds: number[] }[] = [];
    for (const f of recognised as Recognised[]) {
      if (
        (f.type !== 'SimpleHole' && f.type !== 'MultiStepHole') ||
        f.variant === 'cross' ||
        f.variant === 'pcd_pattern'
      )
        continue;
      const diameterMm = Number(f.params?.diameter_mm);
      const distance = f.params?.distance_from_axis_mm;
      if (!(diameterMm > 0) || typeof distance !== 'number' || Math.abs(distance) > 0.05)
        continue;
      const faceIds = (f.face_ids ?? []).filter((id) => Number.isInteger(id));
      for (const ref of occurrencesOfFaces(faceIds, byFace)) {
        const key = `${ref.featureId}#${ref.occurrenceIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, diameterMm, faceIds });
      }
    }
    return out;
  }

  private readonly quotedFromStock = new AsyncLocalStorage<boolean>();

  async blankCostComparison(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
  ): Promise<BlankCostComparison> {
    const quote = () =>
      this.getCostSummary(
        id,
        userId,
        accessToken,
        requestedBatchSize,
        requestedLocation,
        requestedProductionLifeYears,
      );
    if (!(await this.nearNetBlankOfItem(id, accessToken)).blank) {
      const only = await quote();
      return blankCostComparisonOf(only, only);
    }
    const [withBlank, fromStock] = await Promise.all([
      quote(),
      this.quotedFromStock.run(true, quote),
    ]);
    return blankCostComparisonOf(withBlank, fromStock);
  }

  private async nearNetBlankOfItem(
    id: string,
    accessToken: string,
  ): Promise<{ blank: NearNetBlank | null; warning: string | null }> {
    if (this.quotedFromStock.getStore()) return { blank: null, warning: null };
    const { data, error } = await this.databaseService
      .getClient(accessToken)
      .from('bom_items')
      .select('blank_model_name, blank_comparison')
      .eq('id', id)
      .maybeSingle();
    if (error)
      return {
        blank: null,
        warning: `The part's blank model could not be read (${error.message}): this quote is made from stock.`,
      };
    const row: {
      blank_model_name: string | null;
      blank_comparison: NearNetBlank['comparison'] | null;
    } | null = data;
    if (!row?.blank_comparison) return { blank: null, warning: null };
    const blank = nearNetBlankOf({
      blankComparison: row.blank_comparison,
      blankModelName: row.blank_model_name,
    });
    return blank
      ? { blank, warning: null }
      : {
          blank: null,
          warning: `The part's blank model (${row.blank_model_name ?? 'no name'}) is not in one coordinate frame with the part's own model, or could not be compared: this quote is made from stock.`,
        };
  }

  private async perimeterCutter(
    fg: any,
    grade: string | null,
    accessToken: string,
  ): Promise<PerimeterCutter> {
    const matClass = detectMaterialClass(grade);
    const machinabilityRating = (fg?.machining_features?.material_machinability ??
      null) as number | null;
    return {
      matClass,
      finishing: await this.machiningLookup.getMillingFinishing(matClass),
      machinabilityFactor: machinabilityRating != null ? machinabilityRating / 75 : 1.0,
      slotting: slottingRuleOf(await this.resolveMachiningCalculators(accessToken)),
      sequenced:
        (
          ((fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2)?.features ??
            []) as unknown[]
        ).length > 0,
    };
  }

  private async plateCutPrices(args: {
    accessToken: string;
    location: string;
    fx: RateSnapshot;
    grade: string | null;
    batchSize: number;
    costContext: {
      qairPerHr: number;
      inspTimeMin: number;
      samplingRate: number;
      yieldPct: number;
      netMatCost: number;
      netWeightKg: number;
      scrapPricePerKg: number;
    };
    cuts: readonly PlateCutRequest[];
  }): Promise<PlateCutPrice[]> {
    const { accessToken, location, fx, grade, batchSize, cuts } = args;
    const first = cuts[0];
    if (!first) return [];
    const thk = first.thicknessMm;
    const { lengthMm, widthMm } = first.blank;
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];

    const requirements = await this.buildPartRequirements({
      family: 'sheet_metal',
      grade,
      sheetThicknessMm: thk,
      bendCount: 0,
      flatPatternAreaMm2: lengthMm * widthMm,
      flatLenMm: lengthMm,
      flatWidMm: widthMm,
      bboxXMm: lengthMm,
      bboxYMm: widthMm,
      bboxZMm: thk,
      weightKg: 0,
      utsMpa: null,
      materialClamp: {
        injectionPressureMaxMpa: null,
        flowLengthRatio: null,
        referenceMaterial: null,
      },
      location,
      accessToken,
    });
    const mhrRates = await this.rates.resolveMHRRates(
      accessToken,
      location,
      { requirements, overrides: new Map<string, string>() },
      fx,
    );
    const classesOf: Readonly<Record<PlateCutProcess, readonly PlateCutClass[]>> = {
      'Laser Cut': ['fiber_laser', 'co2_laser'],
      'Plasma Cut': ['plasma_cut'],
      'Oxyfuel Cut': ['oxyfuel_cut'],
      'Waterjet Cut': ['waterjet'],
    };
    const rateOf: Readonly<Record<PlateCutClass, MHRRateInput>> = {
      fiber_laser: mhrRates.fiberLaser,
      co2_laser: mhrRates.co2Laser,
      plasma_cut: mhrRates.plasmaCut,
      oxyfuel_cut: mhrRates.oxyfuelCut,
      waterjet: mhrRates.waterjet,
    };
    const [identities, opSetupTimes] = await Promise.all([
      this.rates.resolveProcessIdentities(
        accessToken,
        Object.keys(rateOf),
        'sheet_metal',
      ),
      this.smLookup.getOpSetupTimes(),
    ]);
    const engines = new Map(
      getEnginesForFamily('sheet_metal_cutting').map((e) => [
        e.machineClass as string,
        e,
      ]),
    );
    const geometry: PartGeometryForCapability = {
      sheetThicknessMm: thk,
      flatPatternLengthMm: lengthMm,
      flatPatternWidthMm: widthMm,
      materialGrade: grade,
    };
    const cutSource =
      "Plate Cutting with Drop-off: the outline grown by the stock allowance plus the process's lead-in and lead-out";
    const pierceSource =
      'Plate Cutting with Drop-off: one pierce to a part (its openings are left for the mill)';

    const priceOn = async (
      cls: PlateCutClass,
      cut: PlateCutRequest,
    ): Promise<
      | {
          lines: ProcessLineCost[];
          machineClass: string;
          machineName: string | null;
          warnings: string[];
        }
      | { why: string }
    > => {
      const rate = rateOf[cls];
      const engine = engines.get(cls);
      const identity = identities[cls];
      if (rate.source === 'no_db_rate')
        return {
          why: `HR Rates has no ${cls.replace(/_/g, ' ')} machine for ${location}`,
        };
      if (!engine || !identity)
        return {
          why: `the process catalog has no active ${cls.replace(/_/g, ' ')} row for a cut part`,
        };
      const coverage = await this.smLookup.getCutFeedCoverage(cls, grade);
      if (!coverage.material)
        return {
          why: `${coverage.table} holds no feed data for ${grade ?? 'a part with no material grade'}`,
        };
      if (
        thk > coverage.maxThicknessMm! + 1e-9 ||
        thk < coverage.minThicknessMm! - 1e-9
      ) {
        return {
          why: `${coverage.table} lists ${coverage.material} from ${coverage.minThicknessMm} to ${coverage.maxThicknessMm} mm; the plate is ${thk} mm`,
        };
      }
      const candidate = rate.selection?.balanced?.candidate as
        | {
            capability?: any;
            capabilitySource?: 'imported' | 'seed' | 'default_class';
            machineName?: string;
          }
        | undefined;
      const capability: MachineCapabilityCheck = engine.checkCapability(
        geometry,
        rate.commodityCode,
        candidate?.capability,
        candidate?.capabilitySource,
      );
      if (!capability.capable)
        return { why: `${rate.machineName ?? cls}: ${capability.reasons.join('; ')}` };

      const context: CuttingProcessContext = {
        sheetThicknessMm: thk,
        cutLengthMm: cut.cutLengthMm,
        pierceCount: cut.pierceCount,
        holeCount: 0,
        batchSize,
        grade,
        rate,
        processIdentity: identity,
        flatPatternLengthMm: lengthMm,
        flatPatternWidthMm: widthMm,
        opSetupMin:
          this.smLookup.resolveOpSetupMin(opSetupTimes, cls).minutes ?? undefined,
        dlrPerHr: mhrRates.directLaborRate ?? 0,
        ...args.costContext,
      };
      let trace: CalculationTraceStep[] = [];
      const notes: string[] = [];
      if (cls === 'fiber_laser' || cls === 'co2_laser') {
        const technology = cls === 'fiber_laser' ? ('fiber' as const) : ('co2' as const);
        const powerKw = candidate?.capability?.powerKw as number | undefined;
        if (!powerKw)
          return {
            why: `${rate.machineName ?? cls} has no verified power_kw on file, so its cut speed cannot be read`,
          };
        if (candidate?.capabilitySource === 'seed') {
          notes.push(
            `ESTIMATED (not verified): ${rate.machineName ?? 'the selected laser'}'s power (${powerKw * 1000}W) is a disclosed engineering estimate from documented model specs, ` +
              'not a nameplate/PO reading of this specific unit — verify before finalizing this quote.',
          );
        }
        const params = await this.smLookup.getLaserParams(
          grade,
          thk,
          powerKw * 1000,
          technology,
        );
        if (!params.dataFound)
          return {
            why: `sm_lookup_laser_cut (${technology}) has no cutting speed for ${coverage.material} at ${thk} mm`,
          };
        const calc = await this.resolvePhysicsQuantity(accessToken, {
          machineClass: cls,
          process: 'Laser Cutting',
          targetFieldNames: ['Total Time'],
          seedScope: {
            'Cutting Length': cut.cutLengthMm,
            'No Of Starts': cut.pierceCount,
            'Cutting Speed': params.cuttingSpeedMPerMin,
            'Piercing Time Per Start': params.pierceTimeMin,
          },
          seedProvenance: {
            'Cutting Length': cutSource,
            'No Of Starts': pierceSource,
            'Cutting Speed': `sm_lookup_laser_cut (${technology}) — ${grade || 'material'}, ${thk}mm plate at ${rate.machineName ?? 'the selected laser'}'s ${powerKw} kW`,
            'Piercing Time Per Start': `sm_lookup_laser_cut (${technology}) — same row as Cutting Speed`,
          },
          seedRefs: laserCutSeedRefs(params),
          lookupTableByField: {
            'Cutting Speed': 'sm_lookup_laser_cut',
            'Piercing Time Per Start': 'sm_lookup_laser_cut',
          },
        });
        Object.assign(context, {
          cuttingSecFromCalculator: calc.outputs['Total Time'],
          calculatorId: calc.calculatorId,
          calculatorVersion: calc.calculatorVersion,
          physicsGap: calc.gap,
          confidence: calc.confidence,
        });
        trace = calc.trace;
      } else if (cls === 'waterjet') {
        const [
          params,
          delaySec,
          tubeMm,
          refTubeMm,
          vars,
          abrasiveRate,
          machineAbrasiveRate,
          nozzleRate,
          abrasivePricePerKg,
        ] = await Promise.all([
          this.smLookup.getWaterjetParams(grade, thk),
          this.smLookup.getWaterjetNozzleDelaySec(rate.machineName),
          this.smLookup.getWaterjetMixingTubeMm(rate.machineName),
          this.smLookup.getWaterjetMixingTubeMm(WATERJET_REFERENCE_MACHINE),
          this.smLookup.getNumericVariables([
            'standardWaterjetCutLeadInAmount',
            'waterjetCutTimeAdjustmentFactor',
          ]),
          this.smLookup.getWaterjetAbrasiveRate(),
          this.smLookup.getWaterjetAbrasiveRateForMachine(rate.machineName),
          this.waterjetNozzleRate(locInfo.code, fx),
          this.resolveConsumablePrice(
            accessToken,
            'garnet_abrasive',
            location,
            locInfo.code,
            fx,
          ),
        ]);
        const leadIn = vars.get('standardWaterjetCutLeadInAmount') ?? null;
        const adjustment = vars.get('waterjetCutTimeAdjustmentFactor') ?? null;
        const speedFactor = waterjetSpeedFactor(tubeMm, refTubeMm);
        const missing = waterjetMissingInputs({
          machineName: rate.machineName,
          speedFactor,
          hasCuttingSpeed: params.dataFound,
          nozzleDelaySec: delaySec,
          leadInMm: leadIn,
          adjustmentFactor: adjustment,
        });
        if (missing) return { why: missing };
        const calc = await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'waterjet',
          process: 'Waterjet Cutting',
          targetFieldNames: ['Total Time', 'Cutting Time'],
          seedScope: {
            'Cutting Length': cut.cutLengthMm,
            'No Of Starts': cut.pierceCount,
            'Lead In Per Start': leadIn!,
            'Cutting Speed': params.cuttingSpeedMmPerMin * speedFactor!,
            'Cut Time Adjustment Factor': adjustment!,
            'Pierce Delay Per Start': delaySec!,
            'Lot Size': batchSize,
          },
          seedProvenance: {
            'Cutting Length': cutSource,
            'No Of Starts': pierceSource,
            'Lead In Per Start':
              'Sheet metal variable standardWaterjetCutLeadInAmount (lead-in and lead-out of each start)',
            'Cutting Speed': `ESTIMATE: sm_lookup_waterjet_cut — ${grade || 'material'}, ${thk}mm plate (reference tier, curve fitted to two published anchor points) x ${speedFactor!.toFixed(3)} for ${rate.machineName} mixing tube ${tubeMm} mm vs ${WATERJET_REFERENCE_MACHINE} ${refTubeMm} mm; the machine reference data has no cut-speed model`,
            'Cut Time Adjustment Factor':
              'Sheet metal variable waterjetCutTimeAdjustmentFactor (acceleration and deceleration)',
            'Pierce Delay Per Start': `${rate.machineName} — nozzle_delay_s (machine library)`,
            'Lot Size': 'Batch Size entered on this process cost form',
          },
          lookupTableByField: { 'Cutting Speed': 'sm_lookup_waterjet_cut' },
          seedRefs: waterjetSeedRefs({
            machineName: rate.machineName!,
            referenceMachineName: WATERJET_REFERENCE_MACHINE,
            cutRow: params.row,
            tableSpeedMmPerMin: params.cuttingSpeedMmPerMin,
            machineTubeMm: tubeMm!,
            referenceTubeMm: refTubeMm!,
            speedFactor: speedFactor!,
            material: grade || 'material',
            thicknessMm: thk,
          }),
        });
        const cuttingMin = calc.outputs['Cutting Time'];
        Object.assign(context, {
          abrasivePricePerKg,
          abrasiveKgPerMin: (machineAbrasiveRate.dataFound
            ? machineAbrasiveRate
            : abrasiveRate
          ).kgPerMin,
          nozzleRate,
          cuttingSecFromCalculator: calc.outputs['Total Time'],
          ...(cuttingMin != null
            ? { activeCuttingSecFromCalculator: cuttingMin * 60 }
            : {}),
          calculatorId: calc.calculatorId,
          calculatorVersion: calc.calculatorVersion,
          physicsGap: calc.gap,
          confidence: calc.confidence,
        });
        trace = calc.trace;
      } else {
        const params =
          cls === 'plasma_cut'
            ? await this.smLookup.getPlasmaCutParams(rate.machineName, grade, thk)
            : await this.smLookup.getOxyfuelParams(grade, thk);
        if (!params.dataFound)
          return {
            why: `${coverage.table} has no feed rate and pierce time for ${rate.machineName ?? cls} cutting ${coverage.material} at ${thk} mm`,
          };
        Object.assign(
          context,
          cls === 'plasma_cut' ? { plasmaCutParams: params } : { oxyfuelParams: params },
        );
      }

      const result: CuttingProcessResult = engine.computeCost(context);
      const gap = result.processLines.find((l) => l.physicsGap)?.physicsGap;
      if (gap) return { why: 'reason' in gap ? gap.reason : gap.requiredAction };
      const lines = result.processLines.map((l) =>
        trace.length && l.calculatorId && !l.calculationTrace?.length
          ? { ...l, calculationTrace: trace }
          : l,
      );
      this.attachMachineSelections(lines, { [cls]: rate });
      return {
        lines,
        machineClass: cls,
        machineName: rate.machineName ?? null,
        warnings: [...result.warnings, ...notes],
      };
    };

    return Promise.all(
      cuts.map(async (cut): Promise<PlateCutPrice> => {
        const tried = await Promise.all(
          classesOf[cut.process].map((cls) => priceOn(cls, cut)),
        );
        const cost = (t: { lines: ProcessLineCost[] }) =>
          t.lines.reduce((sum, l) => sum + l.totalCost, 0);
        const priced = tried.flatMap((t) => ('lines' in t ? [t] : []));
        const best = priced.reduce<(typeof priced)[number] | null>(
          (cheapest, t) => (cheapest == null || cost(t) < cost(cheapest) ? t : cheapest),
          null,
        );
        if (best)
          return {
            process: cut.process,
            lines: best.lines,
            cost: cost(best),
            machineClass: best.machineClass,
            machineName: best.machineName,
            unavailable: null,
            warnings: best.warnings,
          };
        const reasons = [...new Set(tried.flatMap((t) => ('why' in t ? [t.why] : [])))];
        return {
          process: cut.process,
          lines: [],
          cost: null,
          machineClass: null,
          machineName: null,
          unavailable: reasons.join('; '),
          warnings: [],
        };
      }),
    );
  }

  private async buildTurnedRoutes(
    id: string,
    item: any,
    fg: any,
    summary: any,
    grade: string | null,
    materialCostPerKg: number,
    materialDensityKgM3: number,
    materialSource: 'db' | 'default',
    mhrRates: Awaited<ReturnType<typeof this.rates.resolveMHRRates>>,
    batchSize: number,
    comparisonWarnings: string[],
    locInfo: (typeof LOCATION_INFO)[string],
    location: string,
    stockMaterial: StockRouteMaterial,
    surfaceTreatmentDbRate?: SurfaceTreatmentDbRate | null,
    deburrLinearSpeedMmPerSec?: number | null,
    cylindricalGrindingParams?: {
      workSpeedMMin: number;
      roughInfeedMm: number;
      finishInfeedMm: number;
      roughAxialFeedRevMm: number;
      finishAxialFeedRevMm: number;
      dataFound: boolean;
    } | null,
    internalGrindingParams?: {
      workSpeedMMin: number;
      roughInfeedMm: number;
      finishInfeedMm: number;
      roughAxialFeedRevMm: number;
      finishAxialFeedRevMm: number;
      dataFound: boolean;
    } | null,
    jigBoreTable?: any[] | null,
    keywayBroach?: KeywayBroachReference | null,
    wireEdmParams?: {
      roughFeedRateMmPerMin: number;
      finishFeedRateMmPerMin: number;
      dataFound: boolean;
    } | null,
    workbook?: MachiningWorkbookInput | null,
    accessToken: string = '',
    family: MachiningFamily = 'turned',
    workholding: MachiningWorkholdingInput | null = null,
  ): Promise<Omit<RouteComparisonDto, 'recommendedRouteId'>> {
    const stock = await this.stockMachiningRoutes(item, fg, family, {
      location,
      accessToken,
      batchSize,
      ...stockMaterial,
    });
    const featurePlan = await this.machiningFeaturePlan(
      item,
      fg,
      grade,
      accessToken,
      stock.asSuppliedFaceIds,
    );
    const turnedCncSummary = machiningFeatureCounts(fg?.machining_features);
    const holeCount =
      turnedCncSummary !== null
        ? turnedCncSummary.drilledHoles
        : ((summary.holeCount ?? item.holeCount ?? 0) as number);
    const maxLength = ((item as any).maxLength ?? 0) as number;
    const maxWidth = ((item as any).maxWidth ?? 0) as number;
    const maxHeight = ((item as any).maxHeight ?? 0) as number;
    const finishedWeightKg = ((item as any).weight ?? 0) as number;

    const toleranceNeed = await this.featureToleranceService.getMachiningNeed(
      item.id,
      accessToken,
      undefined,
      family,
    );
    const baseInput: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'> = {
      camOnly: millingTimedByCam(item),
      volume: (item.volume ?? 0) as number,
      surfaceArea: (item.surfaceArea ?? 0) as number,
      maxLength,
      maxWidth,
      maxHeight,
      holeCount,
      holeGroups: this.resolveMachiningHoleGroups(fg, summary),
      sharpEdgeLengthMm: (fg?.machining_features?.edges?.sharp_edge_length_mm ?? null) as
        number | null,
      sharpEdgeFaceIds: (fg?.machining_features?.edges?.sharp_edge_face_ids ?? null) as
        number[] | null,
      burrEdges: burrEdgesOfGraph(fg),
      deburr: await this.deburrInput(),
      pocketCount: 0,
      materialGrade: grade,
      materialCostPerKg,
      materialDensityKgM3,
      materialSource,
      ...this.resolveTurnedThreading(item, fg),
      tightestToleranceMm: ((item as any).tightestToleranceMm ?? null) as number | null,
      gdtFeatureCount: resolveGdtCallouts(fg, item.drawingIntelligence).length,
      batchSize,
      family: 'turned',
      toothForms: this.resolveToothForms(fg),
      hobRate: mhrRates.hobMachine,
      hobbing: await this.machiningLookup.getHobbingReference(),
      ...(await this.gearInputs(item, mhrRates)),
      turnedGeometry: this.resolveTurnedGeometry(fg, {
        length: maxLength,
        width: maxWidth,
        height: maxHeight,
      }),
      partoffTable: await this.machiningLookup.getPartoffTable(),
      finishedWeightKg,
      deburrRate: preferRealRate(mhrRates.manualDeburr, mhrRates.deburring),
      inspectionRate: preferRealRate(mhrRates.machiningInspection, mhrRates.inspection),
      surfaceTreatment: null,
      surfaceTreatmentDbRate: surfaceTreatmentDbRate ?? null,
      inspectedFeatures: inspectedOccurrences(fg?.feature_graph_v2?.features as any),
      inspection: await this.inspectionWork(id, accessToken),
      location,
      deburrLinearSpeedMmPerSec: deburrLinearSpeedMmPerSec ?? null,
      deburrMatch:
        (await this.machiningLookup.getDeburrParams(detectMaterialClass(grade))).match ??
        null,
      machiningCalculators: await this.resolveMachiningCalculators(accessToken, id),
      workholderTable: await this.machiningLookup.getWorkholderTable(),
      workholding,
      tightestRaMicron: this.engineFinishTrigger(item, toleranceNeed),
      cylindricalGrindingParams: cylindricalGrindingParams ?? null,
      cylindricalGrindingRate: mhrRates.cylindricalGrinder,
      jigBoreTable: jigBoreTable ?? null,
      jigBoreRate: mhrRates.jigBore,
      ...(await this.machiningCapabilityInput()),
      heatTreatment: ((item as any).heatTreatment ?? null) as string | null,
      jigGrindRate: mhrRates.jigGrind,
      internalGrindingParams: internalGrindingParams ?? null,
      internalGrindingRate: mhrRates.internalGrinder,
      planarFaces: this.resolvePlanarFaces(fg),
      surfaceGrindingParams: await this.machiningLookup.getSurfaceGrindingParams(
        detectMaterialClass(grade),
      ),
      surfaceGrindingRate: mhrRates.surfaceGrinder,
      ...(await this.polygonInputs(item, fg)),
      latheMilling: featurePlan.latheMilling,
      machinabilityRating: featurePlan.machinabilityRating ?? undefined,
      rapidTransferDistanceFactor: await this.machiningRapidTransferFactor(),
      turnedGrooves: featurePlan.turnedGrooves,
      groovingTable: await this.machiningLookup.getGroovingTable(),
      keywayCandidates: featurePlan.keywaySplit.keywayCandidates,
      keywayBroach: keywayBroach ?? null,
      broachRate: mhrRates.broach,
      wireEdmCandidates: featurePlan.wireEdmSplit.wireEdmCandidates,
      wireEdmParams: wireEdmParams ?? null,
      wireEdmRate: mhrRates.wireEdm,
      wireRecorded: await this.wireRecordedFor(id, accessToken),
      workbook: workbook ?? null,
    };

    const primaryRateByClass = this.primaryMachiningRates(mhrRates);
    const discoveredTurnedClasses = await this.machineDiscoveryService.getEligibleClasses(
      'primary_turning',
      location,
      accessToken,
    );
    if (discoveredTurnedClasses.length === 0) {
      throw new Error(
        `No primary turning machine classes discovered for location "${location}" — ` +
          'process_taxonomy.machining_route_role (migration 780) and mhr_records.canonical_process_id ' +
          '(migration 781) must be run against the live database before Route Comparison can offer turning routes.',
      );
    }
    const machineClasses: MachineClassId[] = discoveredTurnedClasses
      .filter((cls) => primaryRateByClass.has(cls))
      .map((cls) => cls as MachineClassId);

    const threadCount = baseInput.threads.reduce((s, t) => s + t.count, 0);

    const finer = await this.finerOperations({
      id: item.id,
      accessToken,
      family,
      grade,
      mhrRates,
      batchSize,
      routeClasses: machineClasses,
      need: toleranceNeed,
    });
    const lineSetupsCtx = await this.lineSetupsContext(fg);
    const needsLiveTool =
      featurePlan.liveTool.holes.length > 0 || featurePlan.liveTool.milled.length > 0;
    const millsAfter = needsLiveTool
      ? await this.millsAfterALathe(location, accessToken, primaryRateByClass, {
          maxLength,
          maxWidth,
          maxHeight,
          finishedWeightKg,
        })
      : [];
    const millPartSetup = millsAfter.length > 0 ? await this.partSetupInput(null) : null;
    const latheCams = await this.latheCamTimeFor(item.id, accessToken, [
      ...machineClasses.map((mc) => primaryRateByClass.get(mc)!),
      ...millsAfter.map((m) => m.rate),
    ]);
    const routes: RouteResultDto[] = machineClasses.map((mc) => {
      const routeRate = primaryRateByClass.get(mc)!;
      const cutOff = stockCutOffOf(mc);
      const routeInput: MachiningCostInput = {
        ...baseInput,
        ...stock.input(cutOff),
        mhrRate: routeRate,
        tappingRate: this.rates.inheritCncTappingRate(mhrRates.tapping, routeRate),
        latheCam: latheCams.on(routeRate),
      };
      const routeCandidate = routeRate.selection?.balanced?.candidate;
      const capability = checkLatheCapability(
        mc,
        {
          maxLength,
          maxWidth,
          maxHeight,
          weightKg: finishedWeightKg,
          liveTool: featurePlan.liveTool,
        },
        {
          name: routeRate.machineName ?? this.humanizeMachineClass(mc),
          capability: routeCandidate?.capability,
          capabilitySource: routeCandidate?.capabilitySource,
        },
      );
      const withMill =
        !capability.hasTheLiveTool && millPartSetup
          ? this.turnedWithMill({
              cls: mc,
              rate: routeRate,
              input: routeInput,
              mills: millsAfter,
              camOf: latheCams.onTwo,
              tapping: mhrRates.tapping,
              partSetup: millPartSetup,
              liveTool: featurePlan.liveTool,
              withStock: (quote) => stock.apply(quote, cutOff),
              latheHolds: capability.holdsThePart && hasMachineRate(routeRate),
              finer,
            })
          : null;
      const verified = withMill !== null && withMill.findings.length === 0;
      const cost =
        withMill?.cost ??
        withFinerOperations(
          stock.apply(computeTurningCostSummary(routeInput, mc), cutOff),
          finer.price?.(routeRate),
          mc,
        );
      const madeBy = withMill
        ? [
            ...(verified ? [] : [reviewSentence(withMill.findings)]),
            this.offAxisOnAMill(mc, withMill.mill, featurePlan.liveTool),
            ...capability.machineCapabilityWarnings.filter(
              (w) => !capability.liveToolWarnings.includes(w),
            ),
          ]
        : capability.machineCapabilityWarnings;
      const capabilityWarnings = hasMachineRate(routeRate)
        ? madeBy
        : [
            ...madeBy,
            `HR Rates has no ${this.humanizeMachineClass(mc)} machine with a rate for ${location}.`,
          ];
      const standing = machiningRouteStanding(
        mc,
        cost,
        (withMill ? capability.holdsThePart : capability.overallCapable) &&
          hasMachineRate(routeRate),
      );
      const routeSetups = cost.setupCount ?? 1;
      const setupsByMachine = cost.setupsByMachine ?? [
        {
          machineClass: mc as string,
          label: this.humanizeMachineClass(mc),
          setups: routeSetups,
        },
      ];
      this.attachLineSetups(cost.processLines, lineSetupsCtx, setupsByMachine);
      return {
        routeId: mc as unknown as RouteId,
        routeLabel: withMill
          ? `${this.humanizeMachineClass(mc)} + ${this.humanizeMachineClass(withMill.mill)}`
          : this.humanizeMachineClass(mc),
        processFamily: 'cutting',
        toolingVolumeNote: null,
        autoRoutable: !withMill || verified,
        processLines: cost.processLines,
        materialCost: cost.materialCost,
        abrasiveCost: 0,
        totalProcessCost: cost.totalProcessCost,
        isFeasible: standing.isFeasible,
        dataComplete: standing.dataComplete,
        dataGaps: standing.dataGaps,
        totalCost: cost.totalCost,
        cycleTimes: {
          cuttingMin: cost.cycleTimes.laserMin,
          pressBrakeMin: cost.cycleTimes.pressBrakeMin,
          tappingMin: cost.cycleTimes.tappingMin,
          deburrMin: cost.cycleTimes.deburrMin,
          totalMin: cost.cycleTimes.totalMin,
        },
        badges: { lowestCost: false, fastest: false, bestQuality: false },
        capability: {
          cuttingCapable: withMill ? capability.holdsThePart : capability.overallCapable,
          pressBrakeCapable: true,
          overallCapable: standing.capability.overallCapable,
          confidence: standing.capability.overallCapable ? 'high' : 'low',
          estimatedTonnage: null,
          reasonCodes: [],
          warnings: capabilityWarnings,
        },
        warnings: cost.warnings,
        ratesSource: cost.ratesSource,
        sustainability: cost.sustainability
          ? {
              totalCo2Kg: cost.sustainability.totalCo2Kg,
              totalProcessEnergyKwh: cost.sustainability.totalProcessEnergyKwh,
              wasteCostInr: cost.sustainability.wasteCostInr,
              sustainabilityScore: cost.sustainability.sustainabilityScore,
            }
          : undefined,
        setupCount: routeSetups,
        setupsByMachine,
        machineCapabilityWarnings: capabilityWarnings,
        routeComplexityScore: computeRouteComplexityScore(
          holeCount,
          0,
          threadCount,
          routeSetups,
          baseInput.gdtFeatureCount,
        ),
      };
    });
    routes.push(
      ...(await this.machinesThatCannotMake(
        'primary_milling',
        fg,
        location,
        accessToken,
        routes[0]?.ratesSource ?? RATES_SOURCE_LABEL,
      )),
    );
    routes.push(
      ...(await this.routerRoutes(
        fg,
        location,
        accessToken,
        routes[0]?.ratesSource ?? RATES_SOURCE_LABEL,
      )),
    );

    BomItemCostingService.badgeLowestCost(routes);
    BomItemCostingService.badgeFastestAndBestQuality(routes);

    const barWeightKg = (routes[0]?.materialCost ?? 0) / Math.max(materialCostPerKg, 1);
    const drawingCadConsistency = this.buildDrawingCadConsistency({
      item,
      fg,
      family: 'turned',
      geoBendCount: 0,
      drawingBendCount: null,
    });
    return {
      bomItemId: id,
      batchSize,
      materialCost: routes[0]?.materialCost ?? 0,
      materialGrade: grade ?? 'Unknown',
      grossWeightKg: Math.round(barWeightKg * 1000) / 1000,
      materialCostPerKg,
      materialSource,
      routes,
      comparisonWarnings,
      drawingCadConsistency,
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
    };
  }

  private async sheetScrapPricePerKg(
    grade: string | null,
    currencyCode: string,
    rates: RateSnapshot,
  ): Promise<number> {
    try {
      const adminDb = this.databaseService.getUserClient();
      const g = (grade ?? '').trim();
      if (!g) return 0;
      let { data: rmRow } = await adminDb
        .from('raw_materials')
        .select('cost_india')
        .ilike('grade', g)
        .limit(1);
      if (!rmRow?.length)
        ({ data: rmRow } = await adminDb
          .from('raw_materials')
          .select('cost_india')
          .ilike('name', g)
          .limit(1));
      return (
        (rawMaterialPricePerKg(rmRow?.[0]?.cost_india, currencyCode, rates) ?? 0) * 0.3
      );
    } catch {
      return 0;
    }
  }

  private async resolveConsumablePrice(
    accessToken: string,
    consumableType: string,
    location: string,
    currencyCode: string,
    rates: RateSnapshot,
  ): Promise<number | null> {
    for (const loc of [location, '__default__']) {
      const { data, error } = await this.databaseService
        .getClient(accessToken)
        .from('consumable_prices')
        .select('price_per_unit')
        .eq('consumable_type', consumableType)
        .eq('location', loc)
        .maybeSingle();
      if (error) {
        throw new InternalServerErrorException(
          `consumable_prices lookup failed for ${consumableType} at ${loc}: ${error.message}`,
        );
      }
      if (data?.price_per_unit != null)
        return Number(data.price_per_unit) * rates.convertStrict('USD', currencyCode);
    }
    return null;
  }

  private async waterjetNozzleRate(
    currencyCode: string,
    rates: RateSnapshot,
  ): Promise<{ costPerHr: number; dataFound: boolean }> {
    const usd = await this.smLookup.getWaterjetNozzleCostPerHr();
    return usd.dataFound
      ? { ...usd, costPerHr: usd.costPerHr * rates.convertStrict('USD', currencyCode) }
      : usd;
  }

  private async evaluateCalculatorFields(
    accessToken: string,
    calculatorId: string,
    seedScope: Record<string, number | string>,
    targetFieldNames: string[],
    seedProvenance: Record<string, string> = {},
    ctx?: { itemId?: string; userId?: string },
    seedRefs: Record<string, SourceRef> = {},
  ): Promise<{
    values: Record<string, number | undefined>;
    trace: CalculationTraceStep[];
    gapReasonOverride?: string;
  }> {
    const emptyValues = Object.fromEntries(
      targetFieldNames.map((n) => [n, undefined]),
    ) as Record<string, number | undefined>;
    try {
      const catalog = await this.loadCalculatorCatalog(accessToken);
      const calcFields = catalog.fields.filter(
        (f: any) => f.calculator_id === calculatorId,
      );
      const calcRow = catalog.calculators.find((c: any) => c.id === calculatorId);
      if (catalog.mappingsError || !calcFields.length)
        return { values: emptyValues, trace: [] };

      const physicsKey = (calcRow as any)?.physics_key as string | null | undefined;
      let gapReasonOverride: string | undefined;
      let scope: Record<string, any>;
      let usesExactFieldNames = true;
      if (physicsKey === 'sheet_metal_net_usage') {
        scope = resolveNetUsagePhysics(seedScope);
      } else if (physicsKey === 'sheet_metal_gross_usage_nesting') {
        const raw = await this.nesting.resolveGrossUsageForCalculator(seedScope, {
          itemId: ctx?.itemId,
          userId: ctx?.userId ?? '',
          accessToken,
        });
        const { _gapReason, _internalReason, ...rest } = raw;
        gapReasonOverride = _gapReason as string | undefined;
        scope = rest;
      } else {
        const physicsFn = physicsKey ? PHYSICS_REGISTRY[physicsKey] : undefined;
        if (physicsFn) {
          const { _warnings, ...rawResults } = physicsFn(seedScope) as Record<
            string,
            any
          >;
          scope = rawResults;
        } else {
          usesExactFieldNames = false;
          scope = evaluateCalculatorFormulas(
            calcFields as CalculatorFieldRow[],
            [],
            seedScope,
          ).scope;
        }
      }

      const values: Record<string, number | undefined> = { ...emptyValues };
      for (const name of targetFieldNames) {
        const val = usesExactFieldNames ? scope[name] : scope[normalizeFieldName(name)];
        values[name] = typeof val === 'number' && Number.isFinite(val) ? val : undefined;
      }

      const trace: CalculationTraceStep[] = [];
      const defaultDef = {
        name: String((calcRow as any)?.name ?? 'The calculator'),
        fields: (calcFields as any[]).map((cf) => ({ ...cf, note: fieldSourceNote(cf) })),
      };
      for (const f of calcFields as any[]) {
        const val = usesExactFieldNames
          ? scope[f.field_name]
          : scope[normalizeFieldName(f.field_name)];
        if (f.field_type !== 'calculated') {
          const hasSeed = seedScope[f.field_name] !== undefined;
          const hasDefault =
            f.default_value !== undefined &&
            f.default_value !== null &&
            f.default_value !== '';
          if (!hasSeed && !hasDefault) continue;
          const evidence = cadEvidenceKey(f.field_name, seedProvenance[f.field_name]);
          const ref = hasSeed
            ? sourceRefOfSeed(seedRefs[f.field_name], evidence)
            : calculatorFieldRef(defaultDef, f.field_name);
          trace.push({
            fieldName: f.field_name,
            displayLabel: f.display_label ?? f.field_name,
            kind: 'input',
            value: hasSeed
              ? (seedScope[f.field_name] as any)
              : typeof val === 'number' || typeof val === 'string'
                ? val
                : (val ?? f.default_value),
            unit: f.unit ?? null,
            source:
              seedProvenance[f.field_name] ??
              (hasSeed
                ? 'Provided value'
                : calculatorDefaultSource(defaultDef.name, fieldSourceNote(f))),
            ...(evidence ? { evidence } : {}),
            ...(ref ? { ref } : {}),
          });
        } else {
          if (val === undefined || (val && typeof val === 'object' && 'error' in val))
            continue;
          trace.push({
            fieldName: f.field_name,
            displayLabel: f.display_label ?? f.field_name,
            kind: 'calculated',
            value: typeof val === 'number' || typeof val === 'string' ? val : null,
            unit: f.unit ?? null,
            formula: f.default_value ?? undefined,
          });
        }
      }

      return { values, trace, ...(gapReasonOverride ? { gapReasonOverride } : {}) };
    } catch {
      return { values: emptyValues, trace: [] };
    }
  }

  private physicsGapToWarning(process: string, gap: PhysicsGap): string {
    return gap.gapType === 'missing_lookup'
      ? `${process} cycle time unavailable — ${gap.requiredAction}`
      : `${process} cycle time unavailable — ${gap.reason}`;
  }

  private deriveConfidence(
    inputs: CalculationTraceStep[],
    gap: PhysicsGap | null,
  ): ConfidenceLevel {
    if (gap) return 'unsupported';
    const derivedMarkers = [
      'assum',
      'standard',
      'fallback',
      'disclosed',
      'approxim',
      'not yet extracted',
      'not extracted',
      'no real',
      'interpolat',
      'extrapolat',
      'rounded from',
      'estimat',
    ];
    const isDerived = inputs.some((step) => {
      const src = (step.source ?? '').toLowerCase();
      return derivedMarkers.some((m) => src.includes(m));
    });
    return isDerived ? 'derived' : 'verified';
  }

  private combineConfidence(a: ConfidenceLevel, b: ConfidenceLevel): ConfidenceLevel {
    const rank: Record<ConfidenceLevel, number> = {
      verified: 0,
      derived: 1,
      unsupported: 2,
    };
    return rank[b] > rank[a] ? b : a;
  }

  private deriveResolutionStatus(
    inputs: CalculationTraceStep[],
    gap: PhysicsGap | null,
  ): ResolutionStatus {
    if (gap) return gap.gapType;
    const nearestMarkers = [
      'nearest match',
      'nearest-match',
      'nearest neighbor',
      'interpolat',
      'extrapolat',
    ];
    const isNearest = inputs.some((step) => {
      const src = (step.source ?? '').toLowerCase();
      return nearestMarkers.some((m) => src.includes(m));
    });
    return isNearest ? 'nearest_match' : 'resolved';
  }

  private combineResolutionStatus(
    a: ResolutionStatus,
    b: ResolutionStatus,
  ): ResolutionStatus {
    const rank: Record<ResolutionStatus, number> = {
      resolved: 0,
      nearest_match: 1,
      missing_lookup: 2,
      unsupported_operation: 3,
      invalid_input: 4,
    };
    return rank[b] > rank[a] ? b : a;
  }

  private emptyPhysicsResult(targetFieldNames: string[]): ManufacturingPhysicsResult {
    return {
      calculatorId: null,
      calculatorVersion: null,
      formulaVersion: null,
      inputs: [],
      lookupTrace: [],
      formulas: [],
      intermediateResults: {},
      outputs: Object.fromEntries(targetFieldNames.map((n) => [n, undefined])),
      warnings: [],
      provenance: {},
      trace: [],
      gap: null,
      confidence: 'unsupported',
      resolutionStatus: 'unsupported_operation',
    };
  }

  private async resolvePhysicsQuantity(
    accessToken: string,
    params: {
      machineClass: string;
      process: string;
      targetFieldNames: string[];
      seedScope: Record<string, number | string>;
      seedProvenance?: Record<string, string>;
      lookupTableByField?: Record<string, string>;
      lookupResolutions?: Record<string, LookupResolution>;
      seedRefs?: Record<string, SourceRef>;
      operation?: string;
      itemId?: string;
      userId?: string;
    },
  ): Promise<ManufacturingPhysicsResult> {
    const emptyOutputs = Object.fromEntries(
      params.targetFieldNames.map((n) => [n, undefined]),
    ) as Record<string, number | undefined>;
    const lookupTableByField = params.lookupTableByField ?? {};
    const empty = (
      gap: PhysicsGap | null,
      calculatorId: string | null = null,
      calculatorVersion: number | null = null,
    ): ManufacturingPhysicsResult => ({
      calculatorId,
      calculatorVersion,
      formulaVersion: calculatorVersion,
      inputs: [],
      lookupTrace: [],
      formulas: [],
      intermediateResults: {},
      outputs: emptyOutputs,
      warnings: gap ? [this.physicsGapToWarning(params.process, gap)] : [],
      provenance: {},
      trace: [],
      gap,
      confidence: this.deriveConfidence([], gap),
      resolutionStatus: this.deriveResolutionStatus([], gap),
    });

    const invalidSeedFields = Object.entries(params.seedScope)
      .filter(([, v]) => typeof v === 'number' && !Number.isFinite(v))
      .map(([k]) => k);
    if (invalidSeedFields.length > 0) {
      return {
        calculatorId: null,
        calculatorVersion: null,
        formulaVersion: null,
        inputs: [],
        lookupTrace: [],
        formulas: [],
        intermediateResults: {},
        outputs: emptyOutputs,
        warnings: [
          `${params.process} result unavailable — invalid input value(s): ${invalidSeedFields.join(', ')} (not a finite number).`,
        ],
        provenance: {},
        trace: [],
        gap: null,
        confidence: 'unsupported',
        resolutionStatus: 'invalid_input',
      };
    }

    const catalog = await this.loadCalculatorCatalog(accessToken);
    const calculatorId = catalog.mappings.find(
      (row: any) =>
        row.machine_class === params.machineClass &&
        row.calculator_id != null &&
        (!params.operation || row.operation === params.operation),
    )?.calculator_id as string | undefined;

    if (!calculatorId) {
      const gap: UnsupportedOperationGap = {
        gapType: 'unsupported_operation',
        process: params.process,
        machineClass: params.machineClass,
        reason: `No calculator registered for machine class '${params.machineClass}' — this process has not been migrated onto the Manufacturing Physics Calculator pipeline yet.`,
      };
      this.recordLookupCoverageGap(gap);
      return empty(gap);
    }

    const calculatorVersion =
      catalog.calculators.find((c: any) => c.id === calculatorId)?.version ?? 1;

    const {
      values,
      trace: rawTrace,
      gapReasonOverride,
    } = await this.evaluateCalculatorFields(
      accessToken,
      calculatorId,
      params.seedScope,
      params.targetFieldNames,
      params.seedProvenance,
      { itemId: params.itemId, userId: params.userId },
      params.seedRefs,
    );

    const trace: CalculationTraceStep[] = rawTrace.map((step) => ({
      ...step,
      stepType:
        step.kind === 'calculated'
          ? 'physics'
          : lookupTableByField[step.fieldName]
            ? 'lookup'
            : undefined,
    }));

    const inputs = trace.filter((s) => s.kind === 'input');
    const lookupTrace = inputs.filter((s) => s.stepType === 'lookup');
    const formulas = trace.filter((s) => s.kind === 'calculated');
    const intermediateResults: Record<string, number> = {};
    for (const f of formulas) {
      if (typeof f.value === 'number') intermediateResults[f.fieldName] = f.value;
    }
    const provenance: Record<string, string> = {};
    for (const i of inputs) {
      if (i.source) provenance[i.fieldName] = i.source;
    }

    const unresolved = params.targetFieldNames.filter((n) => values[n] === undefined);
    const invalidOutputFields =
      unresolved.length === 0
        ? params.targetFieldNames.filter(
            (n) => typeof values[n] === 'number' && !Number.isFinite(values[n] as number),
          )
        : [];
    if (unresolved.length === 0 && invalidOutputFields.length === 0) {
      return {
        calculatorId,
        calculatorVersion,
        formulaVersion: calculatorVersion,
        inputs,
        lookupTrace,
        formulas,
        intermediateResults,
        outputs: values,
        warnings: [],
        provenance,
        trace,
        gap: null,
        confidence: this.deriveConfidence(inputs, null),
        resolutionStatus: this.deriveResolutionStatus(inputs, null),
      };
    }
    if (invalidOutputFields.length > 0) {
      return {
        calculatorId,
        calculatorVersion,
        formulaVersion: calculatorVersion,
        inputs,
        lookupTrace,
        formulas,
        intermediateResults,
        outputs: values,
        warnings: [
          `${params.process} result unavailable — ${invalidOutputFields.join(', ')} computed to a non-finite value (NaN/Infinity), likely a divide-by-zero in the calculator's formula — check its inputs, not a missing lookup row.`,
        ],
        provenance,
        trace,
        gap: null,
        confidence: 'unsupported',
        resolutionStatus: 'invalid_input',
      };
    }

    const missingLookupField = Object.keys(lookupTableByField).find(
      (fieldName) => params.seedScope[fieldName] === undefined,
    );
    let gap: PhysicsGap;
    if (missingLookupField) {
      const table = lookupTableByField[missingLookupField]!;
      const lookupResolution: LookupResolution = params.lookupResolutions?.[
        missingLookupField
      ] ?? {
        table,
        policy: await this.smLookup.resolveLookupPolicy(table, 'EXACT_MATCH'),
        queryParams: [],
        matchedRow: null,
        nearestRows: [],
      };
      const inputValidation: ValidatedInput[] = Object.entries(params.seedScope)
        .filter(([fieldName]) => fieldName !== missingLookupField)
        .map(([fieldName, value]) => ({
          fieldName,
          value,
          source: params.seedProvenance?.[fieldName] ?? 'Provided value',
        }));
      const queryDescription =
        lookupResolution.queryParams.length > 0
          ? lookupResolution.queryParams
              .map((p) => `${p.column}=${p.value}${p.unit ?? ''}`)
              .join(', ')
          : missingLookupField;
      gap = {
        gapType: 'missing_lookup',
        process: params.process,
        machineClass: params.machineClass,
        inputValidation,
        lookupResolution,
        requiredAction: `Add a real, sourced row to ${table} for ${queryDescription}.`,
        priority: 'medium',
      };
    } else {
      gap = {
        gapType: 'unsupported_operation',
        process: params.process,
        machineClass: params.machineClass,
        reason:
          gapReasonOverride ??
          `Calculator '${calculatorId}' (v${calculatorVersion}) did not resolve ${unresolved.join(', ')} from the given inputs — check the calculator's formula/fields, not a missing lookup row.`,
      };
    }
    this.recordLookupCoverageGap(gap);
    return {
      calculatorId,
      calculatorVersion,
      formulaVersion: calculatorVersion,
      inputs,
      lookupTrace,
      formulas,
      intermediateResults,
      outputs: values,
      warnings: [this.physicsGapToWarning(params.process, gap)],
      provenance,
      trace,
      gap,
      confidence: this.deriveConfidence(inputs, gap),
      resolutionStatus: this.deriveResolutionStatus(inputs, gap),
    };
  }

  private readonly recentCoverageGaps = new RecentKeys(60_000, 500);

  private recordLookupCoverageGap(gap: PhysicsGap): void {
    const gapKey = JSON.stringify([
      gap.gapType,
      gap.process,
      gap.machineClass,
      gap.gapType === 'missing_lookup'
        ? [gap.lookupResolution.table, gap.lookupResolution.queryParams]
        : gap.reason,
    ]);
    if (!this.recentCoverageGaps.firstSeen(gapKey)) return;
    const what =
      gap.gapType === 'missing_lookup'
        ? `missing lookup ${gap.lookupResolution.table}`
        : gap.reason;
    this.logger.warn(
      `coverage gap [${gap.process} / ${gap.machineClass ?? '-'}]: ${what}`,
    );
  }

  private async resolveTappingCycleTimeSec(
    accessToken: string,
    threads: Array<{
      size: string;
      count: number;
      pitchMm?: number;
      depthMm?: number;
      occurrences?: readonly FeatureOccurrenceRef[];
    }>,
    sheetThicknessMm: number,
    materialGrade: string | null,
  ): Promise<{
    cycleTimeSec: number | undefined;
    gap: PhysicsGap | null;
    calculatorId: string | null;
    calculatorVersion: number | null;
    confidence: ConfidenceLevel;
    resolutionStatus: ResolutionStatus;
    trace: CalculationTraceStep[];
  }> {
    if (threads.length === 0)
      return {
        cycleTimeSec: undefined,
        gap: null,
        calculatorId: null,
        calculatorVersion: null,
        confidence: 'unsupported',
        resolutionStatus: 'unsupported_operation',
        trace: [],
      };

    const fallbackDepthMm = sheetThicknessMm > 0 ? sheetThicknessMm : null;
    let totalSec = 0;
    let anyResolved = false;
    let gap: PhysicsGap | null = null;
    let calculatorId: string | null = null;
    let calculatorVersion: number | null = null;
    let confidence: ConfidenceLevel = 'verified';
    let resolutionStatus: ResolutionStatus = 'resolved';
    let failureStatus: ResolutionStatus | null = null;
    const groupTraces: { label: string; trace: CalculationTraceStep[] }[] = [];

    for (const t of threads) {
      const tapInputs = resolveTapPhysicsInputs(
        t.size,
        t.pitchMm,
        t.depthMm,
        fallbackDepthMm,
        materialGrade,
      );
      const tapCalc = await this.resolvePhysicsQuantity(accessToken, {
        machineClass: 'tapping',
        process: 'Tapping',
        targetFieldNames: ['Time per Use', 'Tool Change Time'],
        seedScope: {
          'Tap Diameter': tapInputs.diameterMm,
          Length: tapInputs.depthMm,
          'Cutting Speed': tapInputs.surfaceSpeedMMin,
          'Feed per Rev': tapInputs.pitchMm,
          'No of Uses': t.count,
        },
        seedProvenance: {
          'Tap Diameter': tapInputs.diameterIsAssumed
            ? `Assumed diameter — thread size "${t.size}" carried no parseable M-diameter (${tapInputs.diameterMm}mm assumed)`
            : `Parsed from thread size "${t.size}"`,
          Length: tapInputs.depthIsAssumed
            ? `Assumed depth — no real tapped-hole depth extracted (${tapInputs.depthMm}mm fallback)`
            : 'CAD/drawing feature extraction — real tapped-hole depth',
          'Cutting Speed': `Material-specific surface speed — ${tapInputs.materialFamily} family`,
          'Feed per Rev':
            t.pitchMm != null
              ? 'CAD/drawing feature extraction — real thread pitch'
              : tapInputs.pitchIsAssumed
                ? `Assumed pitch — M${tapInputs.diameterMm} is not in the ISO 261 coarse series (${tapInputs.pitchMm}mm assumed)`
                : 'Standard ISO 261 coarse pitch for this nominal diameter (no real pitch extracted)',
          'No of Uses':
            'CAD/drawing feature extraction — thread count for this size group',
        },
        seedRefs: tappingSeedRefs(t, tapInputs, sheetThicknessMm, fallbackDepthMm),
      });
      calculatorId = tapCalc.calculatorId ?? calculatorId;
      calculatorVersion = tapCalc.calculatorVersion ?? calculatorVersion;
      const timePerUse = tapCalc.outputs['Time per Use'];
      const toolChangeTime = tapCalc.outputs['Tool Change Time'];
      const groupOk =
        typeof timePerUse === 'number' &&
        Number.isFinite(timePerUse) &&
        typeof toolChangeTime === 'number' &&
        Number.isFinite(toolChangeTime);
      if (groupOk) {
        totalSec += toolChangeTime + t.count * timePerUse;
        anyResolved = true;
        groupTraces.push({ label: t.size, trace: tapCalc.trace });
        confidence = this.combineConfidence(confidence, tapCalc.confidence);
        resolutionStatus = this.combineResolutionStatus(
          resolutionStatus,
          tapCalc.resolutionStatus,
        );
      } else {
        if (tapCalc.gap && !gap) gap = tapCalc.gap;
        failureStatus = failureStatus
          ? this.combineResolutionStatus(failureStatus, tapCalc.resolutionStatus)
          : tapCalc.resolutionStatus;
      }
    }

    return {
      cycleTimeSec: anyResolved ? totalSec + TAP_UNLOAD_SEC : undefined,
      gap: anyResolved ? null : gap,
      calculatorId,
      calculatorVersion,
      confidence: anyResolved ? confidence : 'unsupported',
      resolutionStatus: anyResolved
        ? resolutionStatus
        : (failureStatus ?? 'unsupported_operation'),
      trace: anyResolved
        ? groupedRunsTrace(
            'Tapping',
            groupTraces,
            {
              label: 'Unload Time',
              sec: TAP_UNLOAD_SEC,
              source: `Final spindle stop and clear, once per operation. ${TAP_MOTION_SOURCES.unload}`,
              ref: allowanceRef(
                'Unload Time',
                TAP_UNLOAD_SEC,
                `TAP_UNLOAD_SEC: the final spindle stop and clear of the tapping cycle, once per operation (default-rates.constants.ts). ${TAP_MOTION_SOURCES.unload}`,
              ),
            },
            totalSec + TAP_UNLOAD_SEC,
          )
        : [],
    };
  }

  private withholdCostsUntilScenarioApplied<T extends CostSummaryDto>(
    summary: T,
    scenarioApplied: boolean,
  ): T {
    if (scenarioApplied) return summary;
    return {
      ...summary,
      scenarioReady: false,
      missingInputs: [...new Set([...(summary.missingInputs ?? []), 'materialRecord'])],
      materialCost: 0,
      totalProcessCost: 0,
      totalCost: 0,
      warnings: [],
      processLines: summary.processLines.map((l) => ({
        ...l,
        setupCost: 0,
        runCost: 0,
        totalCost: 0,
      })),
    };
  }

  private async resolveSecondaryHoleOperationInputs(
    accessToken: string,
    args: {
      summary: {
        counterboreGroups?: unknown;
        countersinkGroups?: unknown;
        holeGroups?: unknown;
        extrudedFlangeCount?: number;
        holeDiameters?: number[];
      };
      sheetThicknessMm: number;
      materialGrade: string | null;
      threads: Array<{ size: string; count: number; pitchMm?: number }>;
      utsMpa: number | null;
      strokeComplexity: 'simple' | 'complex';
      holeFormingRate: MHRRateInput | undefined;
      holeDiametersMm: number[];
      holeCount: number;
      tightestToleranceMm: number | null;
      thicknessRef?: SourceRef;
      utsRef?: SourceRef;
    },
  ) {
    const {
      summary,
      sheetThicknessMm,
      materialGrade: grade,
      threads,
      utsMpa: smUtsMpa,
      strokeComplexity,
      holeFormingRate,
      holeDiametersMm: smHoleDiameters,
      holeCount,
      tightestToleranceMm: smTightTolerance,
      thicknessRef,
    } = args;
    const warnings: string[] = [];

    const smCounterboreGroups = (summary.counterboreGroups ?? []) as Array<{
      diameter_mm: number;
      count: number;
    }>;
    const smCountersinkGroups = (summary.countersinkGroups ?? []) as Array<{
      diameter_mm: number;
      count: number;
    }>;
    const smThroughHoleGroups = (summary.holeGroups ?? []) as Array<{
      diameter_mm: number;
      count: number;
    }>;

    const smPemResolved = await this.smLookup.getPemMatches(
      smThroughHoleGroups.map((g) => g.diameter_mm),
      sheetThicknessMm,
    );

    const smCounterboreCount = smCounterboreGroups.reduce((s, g) => s + g.count, 0);
    const smCounterboreCalc = await this.resolveHoleOperationCycleTimeSec(
      accessToken,
      smCounterboreGroups,
      {
        operation: 'Counterboring',
        process: 'Counterboring',
        materialGrade: grade,
        resolveDepthMm: () => {
          const depthMm = sheetThicknessMm > 0 ? sheetThicknessMm : 3;
          return {
            depthMm,
            provenance:
              'Assumed — real counterbore depth not yet CAD-extracted; capped at sheet thickness as a conservative upper bound',
            ref: counterboreDepthRef(sheetThicknessMm, depthMm, thicknessRef),
          };
        },
      },
    );

    const smCountersinkCount = smCountersinkGroups.reduce((s, g) => s + g.count, 0);
    const smCountersinkCalc = await this.resolveHoleOperationCycleTimeSec(
      accessToken,
      smCountersinkGroups,
      {
        operation: 'Countersinking',
        process: 'Countersinking',
        materialGrade: grade,
        speedFactor: COUNTERSINK_SPEED_FACTOR,
        resolveDepthMm: (diameterMm) => {
          const includedAngleDeg = 90;
          const depthMm =
            diameterMm / 2 / Math.tan((includedAngleDeg / 2) * (Math.PI / 180));
          return {
            depthMm,
            provenance: `Real cone geometry — Depth = (Diameter/2) / tan(90°/2), standard included angle (no real angle extracted)`,
            ref: countersinkDepthRef(diameterMm, depthMm),
          };
        },
      },
    );

    let smPemCount = 0;
    const smPemPartSpecs: string[] = [];
    let smPemTotalSecSum = 0;
    let smPemCalculatorId: string | null = null;
    let smPemCalculatorVersion: number | null = null;
    let smPemGap: PhysicsGap | null = null;
    let smPemConfidence: ConfidenceLevel = 'verified';
    let smPemAnyResolved = false;

    const pemHardwareCalledOut = (threads ?? []).some((t) => (t?.count ?? 0) > 0);
    const pemCompatibleDiameters = smThroughHoleGroups.filter(
      (g: any) => smPemResolved.get(g.diameter_mm) != null,
    );
    if (!pemHardwareCalledOut && pemCompatibleDiameters.length > 0) {
      const diaList = pemCompatibleDiameters
        .map((g: any) => `Ø${g.diameter_mm}`)
        .join(', ');
      warnings.push(
        `PEM Insertion not costed: ${diaList} would fit standard PEM hardware, but the drawing calls out no ` +
          `thread or fastener, so nothing establishes that hardware is pressed into these holes. ` +
          `Add a PEM Insertion operation manually if the drawing does require it.`,
      );
    }

    for (const g of pemHardwareCalledOut ? smThroughHoleGroups : []) {
      const match = smPemResolved.get(g.diameter_mm);
      if (!match) continue;
      smPemCount += g.count;
      smPemPartSpecs.push(match.partSpec);
      const smPemGroupCalc = await this.resolvePhysicsQuantity(accessToken, {
        machineClass: 'pem_press',
        process: 'PEM Insertion',
        targetFieldNames: ['Total Time'],
        seedScope: {
          'Insertion Cycle Time': match.insertionCycleSec,
          'No Of Insertions': g.count,
        },
        seedProvenance: {
          'Insertion Cycle Time': `sm_lookup_pem_hardware — ${match.partSpec}, matched by hole diameter ${g.diameter_mm}mm + sheet thickness`,
          'No Of Insertions':
            'CAD feature extraction — hole count for this diameter group',
        },
        seedRefs: pemSeedRefs(match.row),
      });
      smPemCalculatorId = smPemGroupCalc.calculatorId ?? smPemCalculatorId;
      smPemCalculatorVersion = smPemGroupCalc.calculatorVersion ?? smPemCalculatorVersion;
      const groupTotal = smPemGroupCalc.outputs['Total Time'];
      if (typeof groupTotal === 'number' && Number.isFinite(groupTotal)) {
        smPemTotalSecSum += groupTotal;
        smPemAnyResolved = true;
        smPemConfidence = this.combineConfidence(
          smPemConfidence,
          smPemGroupCalc.confidence,
        );
      } else if (smPemGroupCalc.gap && !smPemGap) {
        smPemGap = smPemGroupCalc.gap;
      }
    }
    const smPemTotalSec = smPemCalculatorId ? smPemTotalSecSum : undefined;
    if (!smPemAnyResolved) smPemConfidence = 'unsupported';

    const smExtrudedFlangeCount = summary.extrudedFlangeCount ?? 0;
    let smBurlStrokeResult: {
      secondsPerBend: number;
      dataFound: boolean;
      resolution: LookupResolution;
      roundedFromTonnage: number | null;
    } = {
      secondsPerBend: 0,
      dataFound: true,
      resolution: {
        table: 'sm_lookup_manual_stroke',
        policy: 'EXACT_MATCH',
        queryParams: [],
        matchedRow: null,
        nearestRows: [],
      },
      roundedFromTonnage: null,
    };
    let smBurlDiameterMmForCalc = 0;
    let smBurlStrokeTonnage = 0;
    if (smExtrudedFlangeCount > 0) {
      const smThreadTotalCount = threads.reduce((s, t) => s + t.count, 0);
      if (smThreadTotalCount === 0) {
        warnings.push(
          'Hole-extrusion (burring) diameter approximated from the smallest detected hole ' +
            '(no tapped-thread features to average from) — verify against the actual burred hole size on the drawing.',
        );
      }
      const smBurlDiameterMm = estimateBurlDiameterMm(
        threads,
        summary.holeDiameters ?? [],
      );
      const smBurlTonnage = Math.ceil(
        estimateBurlTonnage(smUtsMpa, sheetThicknessMm, smBurlDiameterMm) ?? 0,
      );
      smBurlStrokeTonnage = this.rates.resolveStrokeLookupTonnage(
        smBurlTonnage,
        holeFormingRate,
      );
      smBurlStrokeResult = await this.smLookup.getManualStrokeTime(
        sheetThicknessMm,
        smBurlStrokeTonnage,
        strokeComplexity,
      );
      smBurlDiameterMmForCalc = smBurlDiameterMm;
    }
    if (smExtrudedFlangeCount > 0 && !smBurlStrokeResult.dataFound) {
      warnings.push(
        'Hole-extrusion (burring) stroke time from fallback — seed sm_lookup_manual_stroke for accurate cycle times.',
      );
    }
    const smBurringCalc =
      smExtrudedFlangeCount > 0
        ? await this.resolvePhysicsQuantity(accessToken, {
            machineClass: 'hole_forming',
            process: 'Hole Extrusion (Burring)',
            targetFieldNames: ['Total Time'],
            seedScope: {
              Diameter: smBurlDiameterMmForCalc,
              Thickness: sheetThicknessMm,
              ...(smUtsMpa != null ? { UTS: smUtsMpa } : {}),
              'No Of Extrusions': smExtrudedFlangeCount,
              ...(smBurlStrokeResult.dataFound
                ? { 'Stroke Time': smBurlStrokeResult.secondsPerBend }
                : {}),
            },
            seedProvenance: {
              Diameter:
                'estimateBurlDiameterMm — representative burl diameter (tapped-thread average, or smallest hole)',
              Thickness: 'BOM sheet thickness',
              UTS: 'raw_materials — material grade Ultimate Tensile Strength',
              'No Of Extrusions': 'CAD feature extraction — extruded flange count',
              'Stroke Time': this.rates.describeStrokeTimeProvenance(
                sheetThicknessMm,
                strokeComplexity,
                smBurlStrokeResult.resolution,
                smBurlStrokeResult.roundedFromTonnage,
              ),
            },
            lookupTableByField: {
              'Stroke Time': 'sm_lookup_manual_stroke',
            },
            lookupResolutions: {
              'Stroke Time': smBurlStrokeResult.resolution,
            },
            seedRefs: burringSeedRefs({
              diameterMm: smBurlDiameterMmForCalc,
              threads,
              holeCount: (summary.holeDiameters ?? []).length,
              thickness: {
                mm: sheetThicknessMm,
                ref:
                  thicknessRef ??
                  sheetThicknessRef({
                    scenarioOverrides: null,
                    detectedMm: sheetThicknessMm,
                    bomMm: null,
                  }),
              },
              stroke: smBurlStrokeResult,
              uts: smUtsMpa != null ? args.utsRef : undefined,
              flangeCount: smExtrudedFlangeCount,
            }),
          })
        : this.emptyPhysicsResult(['Total Time']);
    const smBurringTotalSec = smBurringCalc.outputs['Total Time'];

    const smReamTriggered =
      smTightTolerance != null &&
      smTightTolerance > 0 &&
      smTightTolerance < TIGHT_TOLERANCE_REAM_THRESHOLD_MM &&
      holeCount > 0;
    let smReamCycleTimeSec: number | undefined;
    let smReamCalculatorId: string | null = null;
    let smReamCalculatorVersion: number | null = null;
    let smReamGap: PhysicsGap | null = null;
    let smReamConfidence: ConfidenceLevel = 'unsupported';
    if (smReamTriggered) {
      const smReamGroups = (() => {
        const map = new Map<number, number>();
        for (const d of smHoleDiameters) {
          const key = Math.round(d * 10) / 10;
          map.set(key, (map.get(key) ?? 0) + 1);
        }
        return [...map.entries()].map(([diameter_mm, count]) => ({ diameter_mm, count }));
      })();
      if (smReamGroups.length === 0) {
        smReamGap = {
          gapType: 'unsupported_operation',
          process: 'Reaming',
          machineClass: 'drill_press',
          reason:
            'No real hole-diameter data extracted for this part — cannot resolve real reaming physics without a diameter.',
        };
      } else {
        const reamDepthMm = sheetThicknessMm > 0 ? sheetThicknessMm : 3;
        let totalSec = 0;
        let anyResolved = false;
        let reamConfidence: ConfidenceLevel = 'verified';
        for (const g of smReamGroups) {
          const reamInputs = resolveReamPhysicsInputs(g.diameter_mm, grade);
          const reamCalc = await this.resolvePhysicsQuantity(accessToken, {
            machineClass: 'drill_press',
            operation: 'Reaming',
            process: 'Reaming',
            targetFieldNames: ['Total Time'],
            seedScope: {
              Diameter: g.diameter_mm,
              Length: reamDepthMm,
              'Cutting Speed': reamInputs.surfaceSpeedMMin,
              'Feed per Rev': reamInputs.feedMmPerRev,
              'No of Uses': g.count,
            },
            seedProvenance: {
              Diameter: 'CAD feature extraction — real hole diameter',
              Length: 'BOM sheet thickness (reamed-hole depth)',
              'Cutting Speed': `Standard HSS reaming surface speed — ${reamInputs.materialFamily} family`,
              'Feed per Rev':
                'Standard HSS reaming feed — diameter-scaled (engineering-standard assumption, disclosed)',
              'No of Uses': 'CAD feature extraction — hole count for this diameter group',
            },
            seedRefs: reamingSeedRefs({
              sheetThicknessMm,
              depthMm: reamDepthMm,
              thicknessRef,
              materialFamily: reamInputs.materialFamily,
              speedMMin: reamInputs.surfaceSpeedMMin,
              diameterMm: g.diameter_mm,
              feedMmPerRev: reamInputs.feedMmPerRev,
            }),
          });
          smReamCalculatorId = reamCalc.calculatorId ?? smReamCalculatorId;
          smReamCalculatorVersion = reamCalc.calculatorVersion ?? smReamCalculatorVersion;
          const groupTotal = reamCalc.outputs['Total Time'];
          if (typeof groupTotal === 'number' && Number.isFinite(groupTotal)) {
            totalSec += groupTotal;
            anyResolved = true;
            reamConfidence = this.combineConfidence(reamConfidence, reamCalc.confidence);
          } else if (reamCalc.gap && !smReamGap) {
            smReamGap = reamCalc.gap;
          }
        }
        smReamCycleTimeSec = anyResolved ? totalSec : undefined;
        smReamConfidence = anyResolved ? reamConfidence : 'unsupported';
      }
    }

    return {
      reamCycleTimeSec: smReamCycleTimeSec,
      reamCalculatorId: smReamCalculatorId,
      reamCalculatorVersion: smReamCalculatorVersion,
      reamGap: smReamGap,
      reamConfidence: smReamConfidence,
      counterboreCount: smCounterboreCount,
      counterboreCalc: smCounterboreCalc,
      countersinkCount: smCountersinkCount,
      countersinkCalc: smCountersinkCalc,
      pemCount: smPemCount,
      pemPartSpecs: smPemPartSpecs,
      pemTotalSec: smPemTotalSec,
      pemCalculatorId: smPemCalculatorId,
      pemCalculatorVersion: smPemCalculatorVersion,
      pemGap: smPemGap,
      pemConfidence: smPemConfidence,
      pemResolved: smPemResolved,
      throughHoleGroups: smThroughHoleGroups,
      extrudedFlangeCount: smExtrudedFlangeCount,
      burringCalc: smBurringCalc,
      burringTotalSec: smBurringTotalSec,
      warnings,
    };
  }

  private async resolveHoleOperationCycleTimeSec(
    accessToken: string,
    groups: Array<{ diameter_mm: number; count: number }>,
    config: {
      operation: 'Counterboring' | 'Countersinking';
      process: string;
      materialGrade: string | null;
      speedFactor?: number;
      resolveDepthMm: (diameterMm: number) => {
        depthMm: number;
        provenance: string;
        ref: SourceRef;
      };
    },
  ): Promise<{
    cycleTimeSec: number | undefined;
    gap: PhysicsGap | null;
    calculatorId: string | null;
    calculatorVersion: number | null;
    confidence: ConfidenceLevel;
    resolutionStatus: ResolutionStatus;
    trace: CalculationTraceStep[];
  }> {
    if (groups.length === 0)
      return {
        cycleTimeSec: undefined,
        gap: null,
        calculatorId: null,
        calculatorVersion: null,
        confidence: 'unsupported',
        resolutionStatus: 'unsupported_operation',
        trace: [],
      };

    const speedFeed = resolveDrillingSpeedFeed(
      config.materialGrade,
      config.speedFactor ?? 1,
    );
    let totalSec = 0;
    let anyResolved = false;
    let gap: PhysicsGap | null = null;
    let calculatorId: string | null = null;
    let calculatorVersion: number | null = null;
    let confidence: ConfidenceLevel = 'verified';
    let resolutionStatus: ResolutionStatus = 'resolved';
    let failureStatus: ResolutionStatus | null = null;
    const groupTraces: { label: string; trace: CalculationTraceStep[] }[] = [];

    for (const g of groups) {
      const {
        depthMm,
        provenance: depthProvenance,
        ref: depthRef,
      } = config.resolveDepthMm(g.diameter_mm);
      const calc = await this.resolvePhysicsQuantity(accessToken, {
        machineClass: 'drill_press',
        operation: config.operation,
        process: config.process,
        targetFieldNames: ['Time per Use', 'Tool Change Time'],
        seedScope: {
          Diameter: g.diameter_mm,
          Depth: depthMm,
          'Cutting Speed': speedFeed.surfaceSpeedMMin,
          'Feed per Rev': speedFeed.feedMmPerRev,
          'No of Uses': g.count,
        },
        seedProvenance: {
          Diameter: 'CAD feature extraction — real hole diameter',
          Depth: depthProvenance,
          'Cutting Speed':
            `Standard HSS drilling surface speed — ${speedFeed.materialFamily} family` +
            (config.speedFactor && config.speedFactor !== 1
              ? ` × ${config.speedFactor} (countersink design rule)`
              : ''),
          'Feed per Rev':
            'Standard HSS drilling/counterbore feed (engineering-standard assumption, disclosed)',
          'No of Uses': 'CAD feature extraction — hole count for this diameter group',
        },
        seedRefs: holeOperationSeedRefs({
          depthRef,
          speedRef: drillingSpeedRef({
            operation: config.operation,
            materialFamily: speedFeed.materialFamily,
            speedFactor: config.speedFactor,
            speedMMin: speedFeed.surfaceSpeedMMin,
            baseSpeedMMin:
              DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL[speedFeed.materialFamily] ??
              DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL['__default__']!,
          }),
          feedRef: drillingFeedRef(speedFeed.feedMmPerRev),
        }),
      });
      calculatorId = calc.calculatorId ?? calculatorId;
      calculatorVersion = calc.calculatorVersion ?? calculatorVersion;
      const timePerUse = calc.outputs['Time per Use'];
      const toolChangeTime = calc.outputs['Tool Change Time'];
      const groupOk =
        typeof timePerUse === 'number' &&
        Number.isFinite(timePerUse) &&
        typeof toolChangeTime === 'number' &&
        Number.isFinite(toolChangeTime);
      if (groupOk) {
        totalSec += toolChangeTime + g.count * timePerUse;
        anyResolved = true;
        groupTraces.push({ label: `Ø${g.diameter_mm} mm`, trace: calc.trace });
        confidence = this.combineConfidence(confidence, calc.confidence);
        resolutionStatus = this.combineResolutionStatus(
          resolutionStatus,
          calc.resolutionStatus,
        );
      } else {
        if (calc.gap && !gap) gap = calc.gap;
        failureStatus = failureStatus
          ? this.combineResolutionStatus(failureStatus, calc.resolutionStatus)
          : calc.resolutionStatus;
      }
    }

    return {
      cycleTimeSec: anyResolved ? totalSec + HOLE_OP_UNLOAD_SEC : undefined,
      gap: anyResolved ? null : gap,
      calculatorId,
      calculatorVersion,
      confidence: anyResolved ? confidence : 'unsupported',
      resolutionStatus: anyResolved
        ? resolutionStatus
        : (failureStatus ?? 'unsupported_operation'),
      trace: anyResolved
        ? groupedRunsTrace(
            config.operation,
            groupTraces,
            {
              label: 'Unload Time',
              sec: HOLE_OP_UNLOAD_SEC,
              source: `Final spindle stop and clear, once per operation (the tapping cycle's). ${TAP_MOTION_SOURCES.unload}`,
              ref: allowanceRef(
                'Unload Time',
                HOLE_OP_UNLOAD_SEC,
                `HOLE_OP_UNLOAD_SEC: the final spindle stop and clear of the hole operation, once per operation, as the tapping cycle's (default-rates.constants.ts). ${TAP_MOTION_SOURCES.unload}`,
              ),
            },
            totalSec + HOLE_OP_UNLOAD_SEC,
          )
        : [],
    };
  }
}
