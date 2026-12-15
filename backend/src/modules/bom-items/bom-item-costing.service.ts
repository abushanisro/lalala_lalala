import { AsyncLocalStorage } from 'node:async_hooks';

import { buildHydroformingCostSummary } from './costing/hydroforming/hydroforming-cost-summary';
import { measuredFromDrawing } from './costing/shared/core/measured-from-drawing';
import { HydroformingCostService } from './costing/hydroforming/hydroforming-cost.service';
import { HYDROFORMING_KEYS, HYDROFORMING_ROUTES, type HydroformingRouteKey } from './costing/hydroforming/hydroforming-route';
import { hydroformingRouteFor, hydroformingRouteId } from './costing/hydroforming/hydroforming-route-comparison';
import { measuredWalls } from './costing/machining/dfm/machining-dfm';
import { toolPriceRegion } from './costing/machining/tooling/tool-price';
import { blankCostComparisonOf, nearNetBlankOf, nearNetBlankResult, withNearNetBlank, type BlankCostComparison, type NearNetBlank } from './costing/near-net/near-net-blank';
import { buildRollFormingCostSummary } from './costing/roll-forming/roll-forming-cost-summary';
import { RollFormingCostService, type RollFormingCostResult } from './costing/roll-forming/roll-forming-cost.service';
import { ROLL_FORMING_ROUTES, type RollFormingRouteKey } from './costing/roll-forming/roll-forming-route';
import { rollFormingRouteFor, rollFormingRouteId } from './costing/roll-forming/roll-forming-route-comparison';
import { PERIMETER_MILLING, slottingRuleOf, type PerimeterCutter } from './costing/stock-machining/perimeter-cut';
import { stockBlankResult, stockEngineInput, stockMachiningBreakdown, withStockMachining, type StockMachiningPlan } from './costing/stock-machining/stock-machining-cost-summary';
import { StockMachiningCostService, type StockMachiningChoice } from './costing/stock-machining/stock-machining-cost.service';
import { stockCutOffOf, type StockCutOff } from './costing/stock-machining/stock-machining-route';
import type { PlateCutPrice, PlateCutRequest } from './costing/stock-machining/plate-cutting';
import type { PlateCutProcess } from './costing/stock/plate-roughing';
import { asSuppliedFaces } from './costing/stock/stock-part';
import { blankSizesMm } from './costing/stock/stock-selection';
import { withoutAsSuppliedFaces } from './costing/machining/operation/as-supplied-faces';
import { stockPriceFormOf, type StockPriceForm } from './costing/machining/stock-price';
import { latheMillingOps, milledFeatureRows } from './costing/machining/process/lathe-milling';
import { turnedGrooveGroups } from './costing/machining/operation/turned-grooves';
import { calculatorInputSteps, groupedRunsTrace } from './costing/machining/process/machining-trace';
import { turnedRings, type TurnedRing } from './costing/machining/process/turned-diameters';
import { inspectedOccurrences } from './costing/machining/inspection-reference';
import { calculationRef, inputStep, resultStep } from './costing/machining/calculators/machining-source-refs';
import { featuresRef, occurrenceByFace, occurrencesOfFaces, type FeatureOccurrenceRef } from './costing/machining/feature-occurrences';
import { drawingThreadsOf, holeGroupsOfFeatures, normalizeThreadSpecs, tappedHolesOfModel, threadedHolesToCompare, mergeThreads, type ThreadEntry } from './costing/machining/feature-holes';
import { knurlsOnRings, nominalThreadDiameterMm, splitExternalThreads, unifiedThreadSize, type ExternalThread, type KnurlOp } from './costing/machining/external-threads';
import {
  ASSEMBLY_FAMILY, CASTING_PROCESS_GROUP, HYDROFORMING_PROCESS_GROUP, PART_ASSEMBLY_FAMILY, PCB_FAMILY, INSERT_MOLDING_PROCESS_GROUP, MULTI_SHOT_PROCESS_GROUP,
  MULTI_SPINDLE_PROCESS_GROUP, ROLL_FORMING_PROCESS_GROUP, STOCK_MACHINING_PROCESS_GROUP, familiesOfProcessGroup, isStockMachiningProcess,
} from './costing/shared/core/part-family-process-group';
import { electricityUsd, loadLocationElectricity } from './costing/shared/location-electricity';
import { castingSourcePath } from '../sand-casting/casting-source';
import { isMachiningFamily, isTurnedFamily, type MachiningFamily } from '../../domain/part-family';
import { describeLiveToolWork, liveToolHoles, liveToolMilledFeatures, splitHoleGroups, type LiveToolWork } from './costing/machining/capability/live-tooling';
import { applySustainabilityFactors } from './costing/shared/physics/sustainability';
import { gridCarbonFactor, materialCarbonFactor, stockOf } from './costing/shared/physics/carbon-factors';
import { PlasticCatalogOperationsService, type PlasticFeatureGraph } from './costing/plastic-molding/operation/plastic-catalog-operations.service';
import { SheetMetalCatalogOperationsService } from './costing/sheet-metal/operation/catalog-operations.service';

import type { SheetMetalFeature } from './costing/sheet-metal/operation/catalog-operation-resolver';
import { Injectable, Logger, InternalServerErrorException, BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { BOMItemResponseDto } from './dto/bom-item-response.dto';
import { RecentKeys } from '../../common/cache/recent-keys';
import { reconcileSheetGeometry } from './costing/shared/geometry-reconciliation';
import type { CalculationTraceStep, PhysicsGap, UnsupportedOperationGap, ManufacturingPhysicsResult, ConfidenceLevel, ResolutionStatus, LookupResolution, ValidatedInput } from './dto/cost-breakdown.dto';
import { computeCostSummary, computeSustainability, applyPersistedRouteToSummary, selectAppliedGeneration, detectAppliedGenerationDrift } from './costing/shared/core/cost-engine';
import type { MHRRateInput, AppliedProcessCostRecord } from './costing/shared/core/cost-engine';
import { planInspection, finalizeInspectionLine, inspectionSeedProvenance } from './costing/shared/process/inspection-engine';
import type { InspectionInput } from './costing/shared/process/inspection-engine';
import { evaluateCalculatorFormulas, normalizeFieldName } from '../calculators/calculator-formula-evaluator';
import type { CalculatorFieldRow } from '../calculators/calculator-formula-evaluator';
import { PHYSICS_REGISTRY } from '../calculators/physics-registry';
import { distinctHoleDiameterCount, turretMissingInputs } from './costing/sheet-metal/process/turret-punch-engine';
import { waterjetMissingInputs, waterjetSpeedFactor, WATERJET_REFERENCE_MACHINE } from './costing/sheet-metal/process/waterjet-engine';
import { SheetMetalLookupService } from './costing/sheet-metal/lookup/sheet-metal-lookup.service';
import { MachiningLookupService } from './costing/machining/lookup/machining-lookup.service';
import type { LaserCutParams } from './costing/sheet-metal/lookup/sheet-metal-lookup.service';
import { computeNesting, resolveNestingDimensions, EDGE_ALLOWANCE_MM, computePartAllowanceMm } from './costing/sheet-metal/machine/sheet-metal-nesting.engine';
import { resolveNetUsagePhysics } from './costing/sheet-metal/raw-material/sheet-metal-net-usage.physics';
import {
  isCamEdmLine, computeMillingCostSummary, computeTurningCostSummary, drillingOperationOf, machineRecordId, millingOperationsCost,
  checkMachiningCapability, checkLatheCapability, computeRouteComplexityScore,
  meetsRequiredMilledClass, hasMachineRate, machiningRouteStanding,
  detectMaterialClass, materialClassFromName, MILLING_DOUBLE_BILLED_ELSEWHERE, MILLING_DRILLING_OPERATIONS, realProcessName, resolveOperationName,
} from './costing/machining/process/cost-machining-engine';
import type { MachiningCostInput, MachineClassId, MachiningRouteStanding, MachiningToolingInput, MachiningWorkbookInput, MachiningWorkholdingInput, SpindleMachine } from './costing/machining/process/cost-machining-engine';
import { machiningMaterialKey } from './costing/machining/tooling/material-key';
import { machineSpindleSeed, spindleColumn, spindleLimitSeed } from './costing/machining/process/cost-machining-engine';
import { timeOperations } from './costing/machining/operation/time-operations';
import { WORKBOOK_TABLES } from './costing/machining/lookup/workbook-cutting-data';
import { machiningFeatureCounts } from './costing/machining/operation/machining-feature-counts';
import { lineMembers, lineSetups } from './costing/machining/process/line-setups';
import { featuresBySetups, partSetups, placeFaces, requiredMilledClassFromToolAxes, setupAngleToleranceDeg, setupsBeyondClass, type FaceDirection, type PartSetup, type SetupApproach } from './costing/machining/setup-axis-rule';
import { drawingFaceDirections, higherMillClass, oneSetupRequirement, positionTolerancesOf, type PositionTolerance, drawingSetupApproaches } from './costing/machining/one-setup-rule';
import { automationReadyRecords, resolvePmiRecords } from './costing/shared/tolerance/pmi-records';
import { PlasticReferenceService } from './costing/plastic-molding/lookup/plastic-reference.service';
import { PlasticRouteComparisonService, assignMoldingRouteBadges } from './costing/plastic-molding/plastic-route-comparison.service';
import { moldingRecommendation } from './costing/plastic-molding/molding-recommendation';
import { routeCompatibility, noCompatibleProcess, NO_COMPATIBLE_PROCESS_MESSAGE } from './costing/plastic-molding/operation/route-compatibility';
import { buildMoldingCommonInput, cadFaceCount } from './costing/plastic-molding/molding-input';
import { SecondaryProcessService } from './services/secondary-process.service';
import { resolveGdtCallouts } from './costing/shared/physics/gdt-callouts';
import { detectDrawingCadMismatches, drawingStatedBendCount, drawingStatedThreadCount, type FactMismatch } from './costing/shared/physics/drawing-cad-consistency';
import type { MachiningCalculators } from './costing/machining/calculators/machining-calculator';
import { loadMachiningCalculatorSpec, machineSourcedFields, withSpecNotes } from './costing/machining/calculators/machining-calculator-spec';
import { isWorkbookField, specLookupSeeds, type KeywayBroachReference, type LookupSeeds } from './costing/machining/calculators/machining-lookup-seeds';

/** Lookup tables read by the generic spec resolver (specLookupSeeds), not by a resolver of their own. */
const SPEC_RESOLVED_TABLES: ReadonlySet<string> = new Set(['tblRotarySurfaceGrinding', 'tblStraightBevelGearCutting', 'tblSpiralBevelGearCutting', 'tblShaping', 'tblChamfering', 'tblCornerRoundingMill', 'tblChemicalMilling', 'tblChemicalMillingEtchingRates']);
import { NcProgramService } from './services/nc-program.service';
import { DEFAULT_COSTING_LOCATION } from './costing/shared/core/default-rates.constants';
import { camTimeOf, camTimeOn, latheAndMillCam, latheCamTimeOf, latheCamTimeOn, type CamTime, type LatheCamTime, type StoredNcProgram } from './costing/cam/cam-time';
import { chemicalMillingCallout, splitChemicallyMilledPockets } from './costing/chemical-milling/chemical-milling-engine';
import { resolveGearRoute } from './costing/machining/operation/gear-routing';
import { polygonCallout, resolvePolygons, splitPolygonPockets } from './costing/machining/operation/polygon-routing';
import { machiningLookupSeeds } from './costing/machining/calculators/machining-lookup-seeds';
import type { MachiningCalculatorInputsDto } from './dto/machining-calculator-inputs.dto';
import { engineRunsOf, inputsOfRun, type CalculatorInputsDto } from './costing/shared/calculators/calculator-inputs';
import { BlankOptimizerService } from './costing/sheet-metal/machine/blank-optimizer.service';
import { buildOperationSequence, injectDrawingIntelligence, toroidsWithoutArc } from './costing/machining/operation/operation-sequencer';
import type { OperationLine } from './costing/machining/operation/operation-sequencer';
import { BULK_CAVITY_MIN_WIDTH_MM, featureRemovedVolumeMm3, LARGEST_ROUGHING_CUTTER_MM, stockExcess, withoutBulkCavities } from './costing/machining/operation/stock-excess';
import { splitDeepHoleOccurrences, resolveDeepHoleRules } from './costing/machining/operation/deep-hole-routing';
import { broachLengthRangeMm, broachWidthRangeMm, splitKeywayOccurrences } from './costing/machining/operation/keyway-routing';
import { catalogGapSummary, machiningCatalogCompatibility, workTheMachineCanMake } from './costing/machining/operation/catalog-compatibility';
import { afterOwnMachine, composedRouteReview, ownMachineLines, reviewSentence, type ComposedRouteFinding } from './costing/machining/process/route-transfer';
import type { RouteCompatibility } from './costing/plastic-molding/operation/route-compatibility';
import { splitWireEdmOccurrences } from './costing/machining/operation/wire-edm-routing';
import { camFaceGroupsOf, camTurnedFeaturesOf, type CamRouteWork } from './costing/cam/cam-threads';
import { computeInjectionMoldedCostSummary, costMoldOnPresses, moldingInputOn, type MoldingPress } from './costing/plastic-molding/process/cost-injection-molding-engine';
import { evaluateIMCandidate, injectionPressRequirements, moldingPressOf, selectionCostedOn } from './costing/plastic-molding/machine/machine-selector-im';
import type { PlasticReference } from './costing/plastic-molding/plastic-reference';
import { driverImpacts } from './costing/plastic-molding/cost-driver-sensitivity';
import { appliedOtherMoldingRouteId, projectMoldingRoute, type OtherMoldingRouteId } from './costing/plastic-molding/molding-route-projection';
import type { InjectionMoldingCostInput } from './costing/plastic-molding/process/cost-injection-molding-engine';
import { requiredClampForce, type MaterialClampProperties } from './costing/plastic-molding/clamp-force';
import { shotGppsGramsPerCavity, shotWeightKgPerPart } from './costing/plastic-molding/shot-size';
import { MATERIAL_OVERHEAD_PCT, RATES_SOURCE_LABEL, computeTapCycleSec, resolveTapPhysicsInputs, TAP_UNLOAD_SEC, TAP_MOTION_SOURCES, TAP_SURFACE_SPEED_SOURCE, TAP_ENGAGEMENT_SOURCE, isoCoarsePitchMm, resolveDrillingSpeedFeed, COUNTERSINK_SPEED_FACTOR, DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL, HOLE_OP_UNLOAD_SEC, resolveReamPhysicsInputs, TIGHT_TOLERANCE_REAM_THRESHOLD_MM, LOCATION_INFO, recommendedBendTonnage, bendShoulderWidthMm, BEND_SHOULDER_RULE_SOURCE, estimateBurlTonnage, estimateBurlDiameterMm, type SurfaceTreatmentDbRate, resolveYieldPct } from './costing/shared/core/default-rates.constants';
import type { MachineClass } from './costing/shared/core/default-rates.constants';
import { displayCurrencyOf, type DisplayCurrency } from './costing/shared/core/display-currency';
import { rawMaterialPricePerKg } from './costing/shared/core/material-location-price';
import { checkMachineCapability } from './costing/shared/capability/machine-capability';
import type { CapabilityCheck as MachineCapabilityCheck, PartGeometryForCapability } from './costing/shared/capability/machine-capability';
import type { CuttingProcessContext, CuttingProcessResult } from './costing/shared/core/manufacturing-process.types';
import { getProcessLabelForClass, getEnginesForFamily, getRouteCoreProcessClasses, ROUTE_ID_FOR_CLASS, ROUTE_LABEL_FOR_CLASS } from './costing/shared/core/manufacturing-process-registry';
// Platform Architecture Remediation Phase 1 (engine registry unification,
// Rule 8) — getRouteComparison()'s Press Brake/Deburring/Hole Extrusion/
// Tapping lines now call the exact same registered engines
// computeCostSummary() uses, instead of hand-rolled arithmetic that omitted
// labor/inspection-sampling/yield-loss cost (see each engine file's own doc
// comment for the specific divergence this closes).
import { computePressBrakeCost } from './costing/sheet-metal/process/press-brake-engine';
import { resolveEffectiveSheetThicknessMm, resolveScenarioStockForm, resolveScenarioCavityCount, resolveScenarioMoldingRoute } from './costing/shared/physics/scenario-overrides';
import { resolveCostingInputs } from './costing/shared/physics/costing-inputs';
import type { CostSummaryDto, CostSummaryResponseDto, ProcessLineCost, FeatureOp, CostStatus, RouteMachineSetups, SustainabilitySummaryDto } from './dto/cost-breakdown.dto';
import type { BlankSpecDto } from './dto/blank-spec.dto';
import type { CandidateRouteComparisonDto, CandidateRouteDto } from './dto/candidate-route.dto';
import type { RouteComparisonDto, RouteComparisonResponseDto, RouteResultDto, RouteId, RouteCapability } from './dto/route-comparison.dto';
import { VALID_ROUTE_IDS } from './dto/apply-route.dto';
import { InspectionKnowledgeService } from '../manufacturing-knowledge/services/inspection-knowledge.service';
import {
  classifyLaserMaterial, laserRequirement, latheRequirement,
  pressBrakeRequirement, holeFormingRequirement, vmcRequirement, injectionMoldingRequirement,
  largestPunchHitPerimeterMm, punchingRequirement, waterjetRequirement, shearRequirement, plasmaCutRequirement, laserPunchRequirement,
  pressFormingRequirement, rollBendingRequirement, deburrSecPerMm,
} from './costing/shared/capability/machine-selection/physics';
import { sandCastingRoute } from './costing/casting/sand/sand-route-comparison';
import { ncKindOf, type NcKind } from './costing/cam/nc-machine';
import { costGapsOf, unmeasuredFeaturesGap } from './costing/shared/core/cost-gaps';
import { findRouteDataGaps, noCostFeatureLine, recommendableRoutes, selectAppliableRoute, selectRecommendedRoute, selectQuotedRoute, shouldAddSeparatePressBrakeLine, rollBendingGeometryCapability, rolledFormNeedsRollBender,
  drawnShellNeedsDrawing, drawnShellFromFeatures, routeProducesBlank, cuttingFeatureCoverage, requiredCutFeatures, CUT_FEATURE_TYPES, preferRealRate,
  hardToolingVolumeCapability, isAutoRoutable, routesTakingSecondary, unpricedReason, r2 } from './costing/shared/core/engine-kernel';
import { computeProgressiveDieToolingCost, progressiveDieToolingDataGap, buildProgressiveDieToolingLine } from './costing/sheet-metal/process/progressive-die-tooling-engine';
import { composeFeatureDrivenOperations, composeOperationSequence } from './costing/sheet-metal/operation/feature-driven-operations';
import {
  MATERIAL_MRR_CM3_MIN,
} from './costing/shared/capability/machine-selection/physics';
import type { MachineRequirement } from './costing/shared/capability/machine-selection/physics';
import { estimatedToolHeightMm } from './costing/shared/capability/machine-selection/press-checks';
import { explainCandidate, fetchMachinePool } from './costing/shared/capability/machine-selection/selector';
import type { CapabilityCheck, MachineCandidate, MachineRecommendation, MachineSelectionResult } from './dto/machine-selection.dto';
import { convertSelectionRates } from './costing/shared/capability/machine-selection/rate-from-candidate';
import { benchStepsFor } from './costing/machining/bench-steps';
import { ExchangeRateService, RateSnapshot } from '../../common/exchange-rate/exchange-rate.service';
import { CADAnalysisService } from './services/cad-analysis.service';
import { RateResolutionService } from './services/rate-resolution.service';
import { CalculatorCatalogService } from './services/calculator-catalog.service';
import { MaterialResolutionService } from './services/material-resolution.service';
import { MachineDiscoveryService, type MachiningRouteRole } from './services/machine-discovery.service';
import { billetFallback, type BlankResult } from './costing/sheet-metal/machine/blank-stock-candidates';
import { CastingReferenceService } from './costing/casting/casting-reference.service';
import { SandCatalogOperationsService } from './costing/casting/sand/sand-catalog-operations.service';
import { MachiningAllowanceService } from './costing/casting/machining-allowance.service';
import { CalculatorFieldOverridesService, overridesByCalculator } from './services/calculator-field-overrides.service';
import { mouldingMethodOf, type MachiningAllowanceResult } from './costing/casting/machining-allowance';
import { SandCostService, type SandCostResult } from './costing/casting/sand/sand-cost.service';
import { InvestmentCostService, type InvestmentCostResult } from './costing/casting/investment/investment-cost.service';
import { investmentCastingRoute } from './costing/casting/investment/investment-route-comparison';
import { ForgingCostService } from './costing/forging/forging-cost.service';
import { PowderMetalCostService } from './costing/powder-metal/powder-metal-cost.service';
import { CompositesCostService, type CompositeLaminateSummary } from './costing/composites/composites-cost.service';
import { AdditiveCostService, type AdditiveBuildSummary } from './costing/additive/additive-cost.service';
import { buildAdditiveCostSummary } from './costing/additive/additive-cost-summary';
import { ADDITIVE, additiveDomainOf } from './costing/additive/additive-domain';
import { additiveRouteFor, additiveRouteId } from './costing/additive/additive-route-comparison';
import { BarTubeCostService, type BarTubeGeometrySummary } from './costing/bar-tube/bar-tube-cost.service';
import { RotoBlowCostService, type RotoBlowGeometrySummary } from './costing/roto-blow/roto-blow-cost.service';
import { buildRotoBlowCostSummary } from './costing/roto-blow/roto-blow-cost-summary';
import { ROTO_BLOW_ROUTES, type RotoBlowRouteKey } from './costing/roto-blow/roto-blow-route';
import { rotoBlowRouteFor, rotoBlowRouteId } from './costing/roto-blow/roto-blow-route-comparison';
import { PcbCostService, type PcbCostResult } from './costing/pcb/pcb-cost.service';
import type { PcbGeometrySummary, PcbModelGeometry } from './costing/pcb/board-graph/pcb-geometry';
import { buildPcbCostSummary } from './costing/pcb/pcb-cost-summary';
import { PCB_ROUTES, type PcbRouteKey } from './costing/pcb/pcb-route';
import { pcbRouteFor, pcbRouteId } from './costing/pcb/pcb-route-comparison';
import { buildBarTubeCostSummary } from './costing/bar-tube/bar-tube-cost-summary';
import { BAR_TUBE_ROUTES, type BarTubeRouteKey } from './costing/bar-tube/bar-tube-route';
import { barTubeRouteFor, barTubeRouteId } from './costing/bar-tube/bar-tube-route-comparison';
import { AssemblyCostService, componentsOf, type AssemblyCostResult } from './costing/assembly/assembly-cost.service';
import { InsertMoldingService } from './costing/plastic-molding/insert/insert-molding.service';
import {
  INSERT_MOLDING_ROUTE_KEY, INSERT_MOLDING_ROUTES, chooseInsertRoute, insertMoldingRouteId, insertsOf, isTablePress, priceInsertRoutes,
} from './costing/plastic-molding/insert/insert-molding';
import { firstArticleSummary } from './costing/secondary/first-article';
import { insertMoldingRouteFor } from './costing/plastic-molding/insert/insert-molding-route-comparison';
import { lineToLocal } from './costing/casting/sand/sand-cost';
import { gap as gapLine } from './costing/casting/casting-finishing';
import { buildAssemblyCostSummary } from './costing/assembly/assembly-cost-summary';
import { ASSEMBLY_ROUTES } from './costing/assembly/assembly-route';
import { assemblyRouteFor, assemblyRouteId } from './costing/assembly/assembly-route-comparison';
import { PartAssemblyCostService, type PartAssemblyCostResult } from './costing/part-assembly/part-assembly-cost.service';
import { buildPartAssemblyCostSummary } from './costing/part-assembly/part-assembly-cost-summary';
import { PART_ASSEMBLY_ROUTES } from './costing/part-assembly/part-assembly-route';
import { partAssemblyRouteFor, partAssemblyRouteId } from './costing/part-assembly/part-assembly-route-comparison';
import { allowanceVolume, asPrimaryFaceIds, deriveBlankSource, isMachiningLine, BLANK_FAMILY, BLANK_PROCESS, type DerivedBlankOut } from './costing/two-model/derived-blank';
import { twoModelGapSummary, withSourceComponent, TWO_MODEL_FAMILY, TWO_MODEL_SOURCE_VERSION } from './costing/two-model/two-model-cost';
import { twoModelRoute } from './costing/two-model/two-model-route-comparison';
import { buildCompositesCostSummary } from './costing/composites/composites-cost-summary';
import { COMPOSITES_ROUTES } from './costing/composites/composites-route';
import { compositesRouteFor, compositesRouteId } from './costing/composites/composites-route-comparison';
import { buildPowderMetalCostSummary } from './costing/powder-metal/powder-metal-cost-summary';
import { powderMetalRoute } from './costing/powder-metal/powder-metal-route-comparison';
import type { ForgingHole } from './costing/forging/forging-route';
import { buildForgingCostSummary } from './costing/forging/forging-cost-summary';
import { forgingRouteFor, forgingRouteId } from './costing/forging/forging-route-comparison';
import { FORGING_ROUTES } from './costing/forging/forging-route';
import { castingFamilyOption, chooseCastingFamily } from './costing/casting/casting-process-choice';
import {
  MULTI_SHOT_DESIGN_HOURS_FACTOR, MULTI_SHOT_PRESS_CLASS, MULTI_SHOT_ROUTE_KEY, MULTI_SHOT_ROUTES, chooseMultiShotRoute, multiShotCycleRun, multiShotRouteId,
  priceMultiShotRoutes, shotEntriesOf, type MultiShotShot, type ShotNeed,
} from './costing/plastic-molding/multi-shot/multi-shot';
import { multiShotRouteFor } from './costing/plastic-molding/multi-shot/multi-shot-route-comparison';
import { isMetalType } from '../raw-materials/material-moldability';
import type { MoldInsert } from './costing/plastic-molding/insert/insert-molding';
import { MultiShotService } from './costing/plastic-molding/multi-shot/multi-shot.service';
import { BAR_FORM_OF_STOCK, MultiSpindleCostService, type MultiSpindleCostResult } from './costing/multi-spindle/multi-spindle-cost.service';
import { buildMultiSpindleCostSummary } from './costing/multi-spindle/multi-spindle-cost-summary';
import { MULTI_SPINDLE_ROUTES, type MultiSpindleRouteKey } from './costing/multi-spindle/multi-spindle-route';
import { multiSpindleRouteFor, multiSpindleRouteId } from './costing/multi-spindle/multi-spindle-route-comparison';
import { computeHpdc, type CastingGeometry } from './costing/casting/hpdc-engine';
import { buildCastingCostSummary, castingProcessOfFamily } from './costing/casting/casting-cost-summary';
import { FeatureToleranceService, type MachiningNeedView } from './services/feature-tolerance.service';
import { priceSecondaryMachining } from './costing/shared/tolerance/secondary-machining-cost';
import { selectCastingOperations, topLevelCatalogRows } from './costing/casting/casting-feature-operations';
import { calculatorDefaultSource, calculatorFieldRef, forPart, runReferenceCalculator, type ReferenceCalculators } from './costing/shared/calculators/reference-calculator';
import { castingSeed } from './costing/casting/casting-calculator-seeds';
import { cleaningLine, meltingLine, partingLineGrindingLine, trimLine, visualInspectionLine } from './costing/casting/casting-finishing';
import { computeDieTooling, type DieToolingResult } from './costing/casting/die-tooling';
import { readFinishingMachines } from './costing/casting/casting-reference.service';
import { HPDC_MACHINE_CLASS_ID, HPDC_PROCESS, type HpdcResult } from './costing/casting/hpdc-engine';
import { MACHINING_REFERENCE_SOURCE_VERSION } from './costing/machining/lookup/machining-lookup-tables';
import { GDC_MACHINE_CLASS_ID, GDC_PROCESS, computeGdc } from './costing/casting/gdc-engine';
import { chooseDieCastingProcess, resolveScenarioDieCastingProcess, dieCastingRouteId, DIE_CASTING_PROCESSES } from './costing/casting/die-casting-process-choice';
import { CASTING_NOT_FORMED_OPERATION } from './costing/casting/casting-feature-operations';
import { wallFeasibility } from './costing/casting/casting-reference';
import { permanentMoldBorders, pressDieBorders, type DieBorders } from './costing/casting/die-tooling';
import { priceCoreRoute, type CastingCore, type CoreRouteResult } from './costing/casting/coremaking';
import {
  resolveSecondarySelection, secondaryProcessLine,
  type SecondaryGroup, type SecondaryResultLike, type SecondarySelection,
} from './costing/shared/secondary-operations';
import { matchSurfaceTreatmentCallout } from './costing/surface/surface-treatment-engine';
import { surfaceCalloutOf } from './costing/surface/surface-callout';
import type { CalculatorRunDto, SecondaryOperationsDto, SecondaryOptionDto } from './dto/cost-breakdown.dto';
import type { DieCastingProcessChoiceDto, DieCastingProcessOptionDto, SourceRef } from './dto/cost-breakdown.dto';
import { cadEvidenceKey } from './costing/shared/cad-evidence';
import { sourceRefOfSeed } from './costing/shared/seed-source-ref';
import {
  burringSeedRefs, counterboreDepthRef, countersinkDepthRef, drillingFeedRef, drillingSpeedRef, holeOperationSeedRefs, pemSeedRefs, reamingSeedRefs, utsRef,
  deburrTimeRef, inspectionSeedRefs, laserCutSeedRefs, manualDeburrRef, materialSeedRefs, pressBrakeSeedRefs, sheetThicknessRef, smVariableRef, turretSeedRefs, waterjetSeedRefs,
} from './costing/sheet-metal/lookup/sheet-metal-source-refs';
import { realBendLengthsMm } from './costing/shared/bend-lengths';
import { cachedRead, runWithRequestCache } from './costing/shared/core/request-cache';
import { askedCostRegion, loadCostRegions, namedCostRegion, regionToCostIn, runWithCostRegion } from './costing/shared/region/cost-region';
import { machiningClassOfRecord, rememberMaterialClass, standInNote } from './costing/machining/material-class';
import { ReferenceMemo } from '../../common/cache/reference-memo';
import { Traced } from '../../telemetry/traced';

/** The part families that have a cost model: machining, sheet metal, injection molding and the casting families. */
/** A solid part's volume and three bounding-box sides were measured (all positive). */
export function hasMeasuredGeometry(item: { volume?: number | null; maxLength?: number | null; maxWidth?: number | null; maxHeight?: number | null }): boolean {
  return [item.volume, item.maxLength, item.maxWidth, item.maxHeight].every((v) => Number(v) > 0);
}

/** The part's Process is the generic Casting (and no family override pins it): it is priced by every casting process. */
function isCastingChoice(item: { scenarioOverrides?: Record<string, unknown> | null; manufacturingFamilyOverride?: string | null }): boolean {
  return item.scenarioOverrides?.['processGroup'] === CASTING_PROCESS_GROUP && !(item.manufacturingFamilyOverride ?? '').trim();
}

/**
 * The drilled-hole groups of a part from its feature_graph_v2 hole features (a cast or forged part's own analysis): one group per diameter
 * (to 0.1 mm), its hole count, its deepest hole and the occurrences that are its holes. A diameter is read from the occurrence, else the feature.
 */
export function holeGroupsOfGraph(features: unknown): Array<{ diameter_mm: number; count: number; depth_mm?: number; occurrences: FeatureOccurrenceRef[] }> {
  if (!Array.isArray(features)) return [];
  const groups = new Map<number, { diameter_mm: number; count: number; depth_mm?: number; occurrences: FeatureOccurrenceRef[] }>();
  for (const f of features as Array<Record<string, any>>) {
    if (f?.feature_type !== 'SimpleHole' || typeof f.id !== 'string') continue;
    (Array.isArray(f.occurrences) ? f.occurrences : []).forEach((o: Record<string, any>, occurrenceIndex: number) => {
      const diameter = Number(o?.diameter_mm ?? f.diameter_mm ?? f.params?.diameter_mm);
      if (!(diameter > 0)) return;
      const key = Math.round(diameter * 10) / 10;
      const depth = Number(o?.depth_mm ?? f.depth_mm ?? f.params?.depth_mm);
      const g = groups.get(key) ?? { diameter_mm: key, count: 0, occurrences: [] };
      g.count += 1;
      if (depth > 0) g.depth_mm = Math.max(g.depth_mm ?? 0, depth);
      g.occurrences.push({ featureId: f.id, occurrenceIndex });
      groups.set(key, g);
    });
  }
  return [...groups.values()];
}


/** A family's route options with each total per part in the display currency (`conv`: the factory currency to it). */
export function convertRouteOptions<T extends { totalCost: number | null }>(options: readonly T[], conv: (v: number) => number): T[] {
  return options.map((o) => ({ ...o, totalCost: o.totalCost != null ? conv(o.totalCost) : null }));
}

export function hasCostModel(family: string): boolean {
  return isMachiningFamily(family) || family === 'sheet_metal' || family === 'plastic_molded' || family === 'forged' || family === 'powder_metal' || family === 'composite' || family === 'additive' || family === 'bar_tube' || family === 'roto_blow' || family === ASSEMBLY_FAMILY || family === PART_ASSEMBLY_FAMILY || family === PCB_FAMILY || family === TWO_MODEL_FAMILY || castingProcessOfFamily(family) !== null;
}

/** The molding line's material reason, when the engine found the material itself cannot be molded (requiredCapability says so). */
const materialGapOf = (s: CostSummaryDto): string | null => {
  const line = s.processLines.find((l) => l.physicsGap && 'requiredCapability' in l.physicsGap && l.physicsGap.requiredCapability === 'An injection-molding material');
  return line?.physicsGap && 'reason' in line.physicsGap ? line.physicsGap.reason : null;
};

/** Whether a part is insert molded: its Process is Assembly Molding (it is costed as a plastic part, on the insert presses). */
const isInsertMolding = (item: { scenarioOverrides?: Record<string, unknown> | null }) => item.scenarioOverrides?.['processGroup'] === INSERT_MOLDING_PROCESS_GROUP;

/** Whether a part is multi-shot molded: its Process is Assembly Plastic Molding (each shot costed as a plastic molding, on a multi-shot press). */
const isMultiShot = (item: { scenarioOverrides?: Record<string, unknown> | null }) => item.scenarioOverrides?.['processGroup'] === MULTI_SHOT_PROCESS_GROUP;

/** Whether a part is made on a multi-spindle: its Process is Multi-Spindle Machining (a turned part, its operations laid out over the machine's stations). */
const isMultiSpindle = (item: { scenarioOverrides?: Record<string, unknown> | null }) => item.scenarioOverrides?.['processGroup'] === MULTI_SPINDLE_PROCESS_GROUP;
/** Whether a part is hydroformed: its Process is Sheet Metal - Hydroforming (a sheet-metal part, blanked and formed on a hydroform press). */
const isHydroforming = (item: { scenarioOverrides?: Record<string, unknown> | null }) => item.scenarioOverrides?.processGroup === HYDROFORMING_PROCESS_GROUP;
/** Whether a part is roll formed: its Process is Sheet Metal Roll Forming (a sheet-metal profile, formed from coil on a roll forming line). */
const isRollForming = (item: { scenarioOverrides?: Record<string, unknown> | null }) => item.scenarioOverrides?.processGroup === ROLL_FORMING_PROCESS_GROUP;
/** The material a machined part's stock is priced from, as its route builders take it: each stock form's price per kg in the location's currency. */
interface StockRouteMaterial {
  /** USD -> the location's currency. */
  usdToLocal: number;
  /** The request's exchange rates: a plate cutting machine's rate is converted with them, as every Sheet Metal machine's is. */
  fx: RateSnapshot;
  material: {
    name: string | null; grade: string | null; densityKgM3: number; pricesPerKg: Partial<Record<StockPriceForm, number>>;
    /** The material a form's price is borrowed from (resolveMaterialForFamily stockFormPriceBorrowedFrom). */
    priceBorrowedFrom?: Partial<Record<StockPriceForm, string>>;
    /** The Raw Materials record the density was read from (its eye opens it); null when no record matched. */
    record?: { id: string; name: string; densityColumn: string | null } | null;
  };
}
/**
 * Whether a machined part's Process is Stock Machining, whose quote costs sawing the stock to pieces (the Band Saw line): chosen so,
 * saved as Machining, or not chosen (isStockMachiningProcess). Another machining Process (Multi-Spindle, 2-Model) has its own start.
 * Every machined part's stock is the stock model's, whatever its Process (usesStockModel).
 */
const isStockMachining = (item: { scenarioOverrides?: Record<string, unknown> | null }) => isStockMachiningProcess(item.scenarioOverrides?.processGroup as string | null | undefined);
/**
 * Whether the stock model (costing/stock) chooses the part's stock: every machined part's (user decision 2026-11-22: one stock model),
 * but a multi-spindle's, whose bar is its own engine's (costing/multi-spindle/multi-spindle-stock.ts).
 */
/** The piece a machine is given to cut a part from (BomItemCostingService.machinedPieceOf). */
interface MachinedPiece {
  /** Its three sizes in mm, largest first. */
  sizesMm: [number, number, number];
  /** Its weight; null when the material's density is not known. */
  weightKg: number | null;
  /** A bar: the circle a lathe turns it down from, and its length. Null for plate. */
  bar: { diameterMm: number; lengthMm: number } | null;
}

const usesStockModel = (item: { scenarioOverrides?: Record<string, unknown> | null }, family: string) =>
  isMachiningFamily(family) && !(family === 'turned' && isMultiSpindle(item));
/**
 * A route automatic routing may take: one its builder offers to it (autoRoutable: a 'Cut, then form and finish' route, never a
 * single-operation forming route) that is a registered apply target (VALID_ROUTE_IDS). The comparison recommends among these only; why
 * each restriction exists is told where the recommendation is made (attachToRoutes).
 */
const isRecommendable = (route: { routeId: string; autoRoutable?: boolean }) =>
  route.autoRoutable !== false && (VALID_ROUTE_IDS as readonly string[]).includes(route.routeId);
/**
 * The machine class a machined part is quoted on, among the routes its cost summary priced: the route the comparison recommends over
 * those same routes or, when it recommends none, the route Apply then writes (engine-kernel selectQuotedRoute).
 */
const quotedMachiningRoute = <T extends MachiningRouteStanding>(routes: readonly T[]): T | null => selectQuotedRoute(routes, isRecommendable);
/** The Sheet Metal machine classes that cut a plate part's blank out of its plate (Plate Cutting with Drop-off). */
type PlateCutClass = 'fiber_laser' | 'co2_laser' | 'plasma_cut' | 'oxyfuel_cut' | 'waterjet';
/** The part's Process as the user chose it (scenarioOverrides.processGroup); null when none is chosen. */
/**
 * Whether the part is costed from its 2D drawing: it has no 3D model, and its sizes were worked out from the drawing's reading
 * (feature_graph.summary.drawingMeasure). Its cost then names the drawing, not CAD, as where each size was read.
 */
export const costedFromDrawing = (item: { file3dPath?: string | null; fileStepPath?: string | null; featureGraph?: unknown }): boolean =>
  !(item.fileStepPath ?? item.file3dPath) && (item.featureGraph as { summary?: { drawingMeasure?: unknown } } | null | undefined)?.summary?.drawingMeasure != null;

/**
 * A milled part made by machining, that has a 3D model, has its cutting timed by its CAM programs and by nothing else (user decision
 * 2026-12-09: no CAM = not costed): the milling engine names its cutting lines as gaps when it has none. A part with only a drawing has
 * no model to program from: it is timed by the calculators, on what its drawing states (user decision 2026-12-15). Other processes
 * keep their calculators.
 */
export const millingTimedByCam = (item: { scenarioOverrides?: Record<string, unknown> | null; file3dPath?: string | null; fileStepPath?: string | null }): boolean =>
  isStockMachiningProcess(processGroupOf(item)) && !!(item.fileStepPath ?? item.file3dPath);

const processGroupOf = (item: { scenarioOverrides?: Record<string, unknown> | null }): string | null => {
  const g = item.scenarioOverrides?.['processGroup'];
  return typeof g === 'string' && g ? g : null;
};

/** The material fields of a molding input, from a resolved raw_materials row (the part's, or a shot's). */
function moldingMaterialOf(m: Awaited<ReturnType<BomItemCostingService['resolveMaterialForFamily']>>) {
  return {
    materialCostPerKg: m.materialCostPerKg, materialDensityKgM3: m.materialDensityKgM3, materialSource: m.materialSource, materialType: m.materialType,
    materialStockForm: m.stockForm, materialMatlState: m.matlState, materialClamp: m.clampProperties, materialRecord: m.materialRecord,
    realResinInputs: {
      meltingTempC: m.meltingTempC, moldTempC: m.moldTempC, ejectionTempC: m.ejectionTempC, specificHeatMeltJgC: m.specificHeatMeltJgC,
      thermalConductivityMeltWMK: m.thermalConductivityMeltWMK, densityOfMeltKgM3: m.densityOfMeltKgM3,
    },
  };
}

/** A milled part's operations where a mill leaves setups to another machine: what stays on it, what the other makes, and in how many setups. */
/** A mill's work divided with another's: the operations and the approach directions (sides) each machine is given. */
interface MilledSetupSplit { stay: OperationLine[]; away: OperationLine[]; awaySetups: number; stayApproaches: SetupApproach[]; awayApproaches: SetupApproach[] }

/** The stations a machined part is deburred at (the machining engine's deburring line runs on one of them). */
const DEBURR_STATION_CLASSES: ReadonlySet<string> = new Set(['manual_deburr', 'deburring']);
/** Where a deburring line's setups come from: said with the figure, so it is not read as counted from the part. */
export const DEBURR_SETUPS_BASIS = "The reference's default number of deburring setups (the machining variable defaultNumberDeburrSetups): not counted from this part";

/** What a feature's machining operation is costed with beyond its machine and its time: none of the part's material, scrap or inspection terms. */
const FEATURE_MACHINING_COST_CONTEXT = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };

/** A machined route's quote with its finer operations (finerOperations) after the lines its own machine runs, and what could not be priced as warnings. */
function withFinerOperations<T extends CostSummaryDto>(dto: T, finer: { lines: ProcessLineCost[]; warnings: string[] } | undefined, machineClass: string): T {
  if (!finer) return dto;
  const out = appendLines(dto, finer.lines, afterOwnMachine(dto.processLines, machineClass));
  return finer.warnings.length > 0 ? { ...out, warnings: [...out.warnings, ...finer.warnings] } : out;
}

/** A quote with extra lines, appended or put in at `at`: process total, total, cycle time and completeness follow. */
function appendLines<T extends CostSummaryDto>(dto: T, lines: ProcessLineCost[], at: number = dto.processLines.length): T {
  if (lines.length === 0) return dto;
  const extra = lines.reduce((t, l) => t + l.totalCost, 0);
  const gaps = lines.filter((l) => l.physicsGap).map((l) => l.process);
  const incomplete = [...(dto.incompleteProcesses ?? []), ...gaps];
  return {
    ...dto,
    processLines: [...dto.processLines.slice(0, at), ...lines, ...dto.processLines.slice(at)],
    totalProcessCost: dto.totalProcessCost + extra,
    totalCost: dto.totalCost + extra,
    cycleTimes: { ...dto.cycleTimes, totalMin: dto.cycleTimes.totalMin + lines.reduce((t, l) => t + l.cycleTimeMin, 0) },
    ...(incomplete.length ? { incompleteProcesses: incomplete, costStatus: 'incomplete' as const } : {}),
    ...(gaps.length ? { uncostedOperations: [...new Set([...(dto.uncostedOperations ?? []), ...gaps])] } : {}),
  };
}

/** The money of a process line in another currency: every amount the line states, converted by one function. */
function convertLineMoney(l: ProcessLineCost, conv: (n: number) => number) {
  return {
    setupCost: conv(l.setupCost),
    runCost: conv(l.runCost),
    totalCost: conv(l.totalCost),
    hourlyRate: conv(l.hourlyRate),
    labourRate: l.labourRate != null ? conv(l.labourRate) : l.labourRate,
    ...(l.machineCostPerPart != null ? { machineCostPerPart: conv(l.machineCostPerPart) } : {}),
    ...(l.laborCostPerPart != null ? { laborCostPerPart: conv(l.laborCostPerPart) } : {}),
    ...(l.otherCostPerPart != null ? { otherCostPerPart: conv(l.otherCostPerPart) } : {}),
  };
}

import { BOMItemsService } from './bom-items.service';
import { boundedFeatureCount } from './feature-graph-bounds';
import { MachineRateService } from './services/machine-rate.service';
import { CostOverridesService } from './services/cost-overrides.service';
import { GdtAnalysisService } from './services/gdt-analysis.service';
import { NestingCostService } from './services/nesting-cost.service';

/**
 * Costing of a BOM item: the cost summary, the route comparison, calculator inputs and nesting. Split from BOMItemsService, which keeps the item records;
 * this class is being taken apart into one service per concern.
 */
/** A fixed allowance the engine adds (an unload, a clear), as the calculation the eye opens: its value and where it is stated. */
function allowanceRef(label: string, sec: number, source: string): SourceRef {
  return calculationRef(label, [inputStep(label, 's', sec, source), resultStep(label, 's', sec, 'A fixed allowance, once per operation')]);
}

/**
 * Where each input of a tapping run was read: the tapped holes (or the drawing's callout when the CAD found none), the thread size the
 * diameter is parsed from, the tapped depth (or the sheet it is taken through), the published surface speed of the material family, and
 * the pitch (the holes', or ISO 261's coarse pitch of the diameter).
 */
function tappingSeedRefs(
  t: { size: string; count: number; pitchMm?: number; depthMm?: number; occurrences?: readonly FeatureOccurrenceRef[] },
  tap: ReturnType<typeof resolveTapPhysicsInputs>,
  sheetThicknessMm: number,
  fallbackDepthMm: number | null,
): Record<string, SourceRef> {
  const holes = featuresRef(`${t.size} tapped holes`, t.occurrences) ?? calculationRef(`${t.size} thread callout`, [
    inputStep('Thread size', null, t.size, 'The thread callout (drawing analysis, or the CAD thread recognition)'),
    inputStep('Threads', null, t.count, 'The thread callout: threads of this size'),
  ]);
  const size = inputStep('Thread size', null, t.size, 'The thread callout of this size group', holes);
  return {
    'No of Uses': holes,
    'Tap Diameter': calculationRef('Tap Diameter', [size, resultStep('Tap Diameter', 'mm', tap.diameterMm, tap.diameterIsAssumed ? 'No M-diameter in the size: the assumed tap diameter' : 'The M-diameter of the thread size')]),
    Length: tap.depthIsAssumed
      ? fallbackDepthMm != null
        ? calculationRef('Tapped length (no tapped-hole depth)', [
          inputStep('Sheet thickness', 'mm', sheetThicknessMm, 'CAD: the sheet thickness the thread is tapped through'),
          resultStep('Length', 'mm', tap.depthMm, 'The sheet thickness'),
        ])
        : calculationRef('Tapped length (no tapped-hole depth): the thread engagement', [
          resultStep('Tap Diameter', 'mm', tap.diameterMm, tap.diameterIsAssumed ? 'No M-diameter in the size: the assumed tap diameter' : 'The M-diameter of the thread size'),
          inputStep('Material family', null, tap.materialFamily, 'The material grade\'s family (classifyMaterialFamily)'),
          resultStep('Length', 'mm', tap.depthMm, `${tap.materialFamily === 'aluminum' ? '2' : '1'} x Tap Diameter. ${TAP_ENGAGEMENT_SOURCE}`),
        ])
      : holes,
    'Cutting Speed': calculationRef(`Tapping surface speed, ${tap.materialFamily}`, [
      inputStep('Material family', null, tap.materialFamily, 'The material grade\'s family (classifyMaterialFamily)'),
      resultStep('Cutting Speed', 'm/min', tap.surfaceSpeedMMin, `HSS tapping surface speed of the family: ${TAP_SURFACE_SPEED_SOURCE[tap.materialFamily] ?? TAP_SURFACE_SPEED_SOURCE.__default__} (TAP_SURFACE_SPEED_M_MIN_BY_MATERIAL)`),
    ]),
    'Feed per Rev': t.pitchMm != null
      ? holes
      : calculationRef('Thread pitch', [size, resultStep('Feed per Rev', 'mm', tap.pitchMm, tap.pitchIsAssumed ? 'Off the ISO 261 coarse series: the assumed pitch' : 'The ISO 261 coarse pitch of the nominal diameter')]),
  };
}

/** Where a database calculator field's default comes from, when its row states it (input_config.source, else its help text); null: not yet sourced. */
/**
 * The features of a part's feature graph, from the row that holds it: the graph sits on the row itself, or under its
 * machining features on an older row.
 */
/** The part and the job whose made workholding (soft jaws, a mandrel) is costed: BomItemCostingService.machiningWorkholdingTooling. */
interface MadeWorkholdingContext {
  item: BOMItemResponseDto;
  fg: unknown;
  family: string;
  location: string;
  accessToken: string;
  rates: { convertStrict(from: string, to: string): number };
  /** The location's currency. */
  localCode: string;
  /** The location's 3-axis mill, as its rate was resolved. */
  mill: MHRRateInput | null | undefined;
  annualVolume: number | null | undefined;
  productionLifeYears: number | null | undefined;
}

function graphFeaturesOf(row: unknown): unknown[] | undefined {
  interface Graph { features?: unknown[] }
  const held = row as { feature_graph_v2?: Graph; machining_features?: { feature_graph_v2?: Graph } } | null | undefined;
  return (held?.feature_graph_v2 ?? held?.machining_features?.feature_graph_v2)?.features;
}

function fieldSourceNote(field: { input_config?: unknown }): string | null {
  const config = (field.input_config ?? {}) as Record<string, unknown>;
  const note = config.source ?? config.helpText;
  return typeof note === 'string' && note.trim() ? note.trim() : null;
}

/** An mhr_records id (a benchmark machine's 'bm-mhr-' id is not one: its programs are not re-timed on it). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class BomItemCostingService {
  private readonly logger = new Logger(BomItemCostingService.name);

  constructor(
    private readonly items: BOMItemsService,
    private readonly rates: MachineRateService,
    private readonly overrides: CostOverridesService,
    private readonly gdt: GdtAnalysisService,
    private readonly nesting: NestingCostService,
    private readonly databaseService: DatabaseService,
    private readonly inspectionKnowledge: InspectionKnowledgeService,
    private readonly blankOptimizer: BlankOptimizerService,
    private readonly smLookup: SheetMetalLookupService,
    private readonly machiningLookup: MachiningLookupService,
    private readonly exchangeRateService: ExchangeRateService,
    private readonly cadAnalysisService: CADAnalysisService,
    private readonly rateResolutionService: RateResolutionService,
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
    /** The sand-casting report on the route's lines (display only); optional so the hand-built services in tests need not pass it. */
    private readonly sandCatalogOperations?: SandCatalogOperationsService,
    /** The machining allowance of a sand casting (display only); optional for the same reason. */
    private readonly machiningAllowance?: MachiningAllowanceService,
    /** The investment casting route; optional for the same reason (without it an investment casting is one named, uncosted line). */
    private readonly investmentCostService?: InvestmentCostService,
    /** The forging route; optional for the same reason (without it a forged part is one named, uncosted line). */
    private readonly forgingCostService?: ForgingCostService,
    /** The powder metal route; optional for the same reason (without it a powder metal part is one named, uncosted line). */
    private readonly powderMetalCostService?: PowderMetalCostService,
    /** The composites routes; optional for the same reason (without it a composite part is one named, uncosted line). */
    private readonly compositesCostService?: CompositesCostService,
    /** The additive manufacturing routes; optional for the same reason (without it an additive part is one named, uncosted line). */
    private readonly additiveCostService?: AdditiveCostService,
    /** The bar and tube routes; optional for the same reason (without it a bar or tube part is one named, uncosted line). */
    private readonly barTubeCostService?: BarTubeCostService,
    /** An assembly's own work; optional for the same reason (without it an assembly is one named, uncosted line). */
    private readonly assemblyCostService?: AssemblyCostService,
    /** Insert molding's reference data, calculators and loaders; optional for the same reason (without it the loading is a named gap). */
    private readonly insertMoldingService?: InsertMoldingService,
    private readonly multiShotService?: MultiShotService,
    /** The multi-spindle routes; optional for the same reason (without it a Multi-Spindle Machining part is one named, uncosted line). */
    private readonly multiSpindleCostService?: MultiSpindleCostService,
    /** A weldment's welding (Part Assembly); optional for the same reason (without it a Part Assembly part is one named, uncosted line). */
    private readonly partAssemblyCostService?: PartAssemblyCostService,
    /** The blow and roto molding routes; optional for the same reason (without it a Roto & Blow Molding part is one named, uncosted line). */
    private readonly rotoBlowCostService?: RotoBlowCostService,
    /** The hydroforming routes; optional for the same reason (without it a Sheet Metal - Hydroforming part is one named, uncosted line). */
    private readonly hydroformingCostService?: HydroformingCostService,
    /** The roll forming routes; optional for the same reason (without it a Sheet Metal Roll Forming part is one named, uncosted line). */
    private readonly rollFormingCostService?: RollFormingCostService,
    /** A Stock Machining part's stock and band saw; optional for the same reason (without it the stock is one named, uncosted line on its machining routes). */
    private readonly stockMachiningCostService?: StockMachiningCostService,
    /** A printed circuit board's fabrication routes; optional for the same reason (without it a PCB part is one named, uncosted line). */
    private readonly pcbCostService?: PcbCostService,
    /** A milled part's NC programs, re-timed on each mill priced (camTimeFor); optional for the same reason (without it, the programs' own time). */
    private readonly ncProgramService?: NcProgramService,
  ) { }

  // Every getCostSummary/getRouteComparison money field is computed in the
  // requested location's LOCAL currency internally (real, unchanged formulas —
  // this only touches the response shape). Applied once, right before return,
  // using the ONE RateSnapshot the caller obtained at the top of the request —
  // never a second FX lookup, never a fabricated/guessed rate. `tooling`/
  // `injectionMolding` money fields (already USD-native, e.g. moldCostUsd) are
  // deliberately untouched — converting them again would double-convert.
  // The machine list beside a line (balanced/cheapest/fastest picks, alternates, ranking) carries hour rates too: they are brought into the
  // factory currency with the line (rate-from-candidate.ts) and converted to the display currency here with the line's own money, or the
  // "swap machine" list would show a different currency from the line it sits on.
  private convertMachineSelectionCost(ms: MachineSelectionResult | undefined, conv: (v: number) => number): MachineSelectionResult | undefined {
    return convertSelectionRates(ms, conv);
  }

  // The display currency for a costing response: one rule for every view of a cost (costing/shared/core/display-currency.ts, which
  // also says how usdToDisplayRate differs from `rate`/toUsdRate). The stored cost table and the chat beside a part use the same.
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
    // costStatus/incompleteProcesses — see CostStatus's own doc comment. Computed
    // here (the single point every family's getCostSummary path already funnels
    // through) rather than per-family, so CNC/injection-molding/sheet-metal can
    // never diverge on what "a complete quote" means. Currency-independent —
    // computed before either return branch below.
    const incompleteProcesses = dto.processLines.filter((l) => !!l.physicsGap).map((l) => l.process);
    const costStatus: CostStatus = incompleteProcesses.length > 0 ? 'incomplete' : 'complete';
    const uncostedOperations = [...new Set([...incompleteProcesses, ...(dto.uncostedOperations ?? [])])];
    const failed = { uncostedOperations: uncostedOperations.length ? uncostedOperations : undefined };
    const { currency, currencySymbol, rate, usdToDisplayRate } = this.resolveDisplayCurrency(scenarioOverrides, localCurrencyCode, rates);
    if (currency === localCurrencyCode) {
      return {
        ...dto, currency, currencySymbol, toUsdRate: 1, usdToDisplayRate,
        costStatus, incompleteProcesses: incompleteProcesses.length ? incompleteProcesses : undefined, ...failed,
      };
    }
    const conv = (v: number) => v * rate;
    return {
      ...dto,
      costStatus,
      incompleteProcesses: incompleteProcesses.length ? incompleteProcesses : undefined, ...failed,
      materialCost: conv(dto.materialCost),
      materialCostPerKg: conv(dto.materialCostPerKg),
      processLines: dto.processLines.map((l) => ({
        ...l,
        ...convertLineMoney(l, conv),
        machineSelection: this.convertMachineSelectionCost(l.machineSelection, conv),
        machineChoice: l.machineChoice
          ? { ...l.machineChoice, candidates: l.machineChoice.candidates.map((c) => ({ ...c, perPartCost: c.perPartCost != null ? conv(c.perPartCost) : null })) }
          : l.machineChoice,
      })),
      totalProcessCost: conv(dto.totalProcessCost),
      totalCost: conv(dto.totalCost),
      ...(dto.driverImpacts ? { driverImpacts: dto.driverImpacts.map((d) => ({ ...d, deltaPerPart: conv(d.deltaPerPart), lines: d.lines.map((l) => ({ ...l, deltaPerPart: conv(l.deltaPerPart) })) })) } : {}),
      blankSpec: dto.blankSpec ? { ...dto.blankSpec, wasteCost: conv(dto.blankSpec.wasteCost) } : dto.blankSpec,
      sustainability: { ...dto.sustainability, wasteCostInr: conv(dto.sustainability.wasteCostInr) },
      costOverrides: dto.costOverrides
        ? Object.fromEntries(Object.entries(dto.costOverrides).map(([k, v]) => [k, conv(v)]))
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
      // The route options of the families that compare routes (each option's total per part), and an assembly's consumables: money in the
      // factory currency like the lines, converted with them. Left as they were, an India quote showed its lines in USD and these in rupees.
      ...(dto.forging ? { forging: { ...dto.forging, options: convertRouteOptions(dto.forging.options, conv) } } : {}),
      ...(dto.composites ? { composites: { ...dto.composites, options: convertRouteOptions(dto.composites.options, conv) } } : {}),
      ...(dto.additive ? { additive: { ...dto.additive, options: convertRouteOptions(dto.additive.options, conv) } } : {}),
      ...(dto.barTube ? { barTube: { ...dto.barTube, options: convertRouteOptions(dto.barTube.options, conv) } } : {}),
      ...(dto.rotoBlow ? { rotoBlow: { ...dto.rotoBlow, options: convertRouteOptions(dto.rotoBlow.options, conv) } } : {}),
      ...(dto.pcb ? {
        pcb: {
          ...dto.pcb, options: convertRouteOptions(dto.pcb.options, conv),
          finishOptions: dto.pcb.finishOptions.map((f) => ({ ...f, totalCost: f.totalCost != null ? conv(f.totalCost) : null })),
        },
      } : {}),
      ...(dto.hydroforming ? { hydroforming: { ...dto.hydroforming, options: convertRouteOptions(dto.hydroforming.options, conv) } } : {}),
      ...(dto.rollForming ? { rollForming: { ...dto.rollForming, options: convertRouteOptions(dto.rollForming.options, conv) } } : {}),
      ...(dto.multiSpindle ? { multiSpindle: { ...dto.multiSpindle, options: convertRouteOptions(dto.multiSpindle.options, conv) } } : {}),
      // A Stock Machining part's stock forms (the stock and its sawing, per part) and its scrap credit, the same.
      ...(dto.stockMachining ? {
        stockMachining: {
          ...dto.stockMachining,
          options: dto.stockMachining.options.map((o) => ({ ...o, materialCost: o.materialCost != null ? conv(o.materialCost) : null, sawCost: o.sawCost != null ? conv(o.sawCost) : null })),
          // A plate part's roughing techniques, the same: each one's plate, its separation and its cutting processes.
          ...(dto.stockMachining.roughing ? {
            roughing: {
              ...dto.stockMachining.roughing,
              options: dto.stockMachining.roughing.options.map((o) => ({
                ...o, materialCost: o.materialCost != null ? conv(o.materialCost) : null,
                separation: o.separation ? { ...o.separation, cost: o.separation.cost != null ? conv(o.separation.cost) : null } : null,
                processes: o.processes.map((x) => ({ ...x, materialCost: x.materialCost != null ? conv(x.materialCost) : null, cutCost: x.cutCost != null ? conv(x.cutCost) : null })),
              })),
            },
          } : {}),
          scrapCredit: { ...dto.stockMachining.scrapCredit, credit: conv(dto.stockMachining.scrapCredit.credit) },
        },
      } : {}),
      ...(dto.insertMolding ? { insertMolding: { ...dto.insertMolding, options: convertRouteOptions(dto.insertMolding.options, conv) } } : {}),
      ...(dto.multiShot ? { multiShot: { ...dto.multiShot, options: convertRouteOptions(dto.multiShot.options, conv) } } : {}),
      // A vacuum casting's cost a part with its tooling: in the factory currency like the total, converted with it (its tooling stays in USD).
      ...(dto.vacuumCasting ? { vacuumCasting: { ...dto.vacuumCasting, costPerPartWithTooling: dto.vacuumCasting.costPerPartWithTooling != null ? conv(dto.vacuumCasting.costPerPartWithTooling) : null } } : {}),
      ...(dto.assembly ? {
        assembly: {
          ...dto.assembly,
          options: convertRouteOptions(dto.assembly.options, conv),
          consumablesCost: conv(dto.assembly.consumablesCost),
          joints: dto.assembly.joints.map((j) => ({ ...j, consumablesCost: j.consumablesCost != null ? conv(j.consumablesCost) : null })),
        },
      } : {}),
      // A weldment's route options and its MIG wire, the same.
      ...(dto.partAssembly ? {
        partAssembly: { ...dto.partAssembly, options: convertRouteOptions(dto.partAssembly.options, conv), wireCost: conv(dto.partAssembly.wireCost) },
      } : {}),
      currency,
      currencySymbol,
      toUsdRate: rate,
      usdToDisplayRate,
    };
  }

  // Same purpose as normalizeCostSummaryToCurrency, for getRouteComparison's
  // response shape — each RouteResultDto's own processLines/materialCost/
  // totalCost, plus the top-level material fields, computed in local currency
  // internally, converted once here via the caller's RateSnapshot.
  private normalizeRouteComparisonToCurrency(
    dto: Omit<RouteComparisonDto, 'recommendedRouteId'>,
    rates: RateSnapshot,
    localCurrencyCode: string,
    scenarioOverrides: Record<string, unknown> | null | undefined,
  ): Omit<RouteComparisonDto, 'recommendedRouteId'> {
    const { currency, currencySymbol, rate, usdToDisplayRate } = this.resolveDisplayCurrency(scenarioOverrides, localCurrencyCode, rates);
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
        ...(route.costPerPartWithTooling != null ? { costPerPartWithTooling: conv(route.costPerPartWithTooling) } : {}),
        ...(route.vacuumCasting ? { vacuumCasting: { ...route.vacuumCasting, costPerPartWithTooling: route.vacuumCasting.costPerPartWithTooling != null ? conv(route.vacuumCasting.costPerPartWithTooling) : null } } : {}),
      })),
      currency,
      currencySymbol,
      toUsdRate: rate,
      usdToDisplayRate,
    };
  }


  // Compute the physical requirement each machine class must meet for this part.
  // Classes absent from the map are gated as 'generic' (no dimensional constraint).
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
    // Turned parts: the CAD turned diameter and axial length (resolveTurnedGeometry).
    turnedGeometry?: { diameterMm: number; lengthMm: number } | null;
    weightKg: number;
    // A part machined from bought stock: the piece its machine is given (machinedPieceOf), which the mill or lathe must take.
    machinedPiece?: MachinedPiece | null;
    // Real per-bend lengths from the cad-engine's bend clustering (see
    // RawGeometry.bendLengths) — sized to the LONGEST real bend line, since a
    // press brake bends one line at a time and must cover the worst case, not
    // an aggregate. Empty when the CAD engine had no per-bend data (mesh-
    // inference-only parts) — falls back to the flat-pattern's own overall
    // dimension as a conservative upper bound (a bend can never exceed it).
    bendLengthsMm?: number[];
    // Resolved ONCE from raw_materials by resolveMaterialForFamily (falls back
    // to an approved per-family value with a warning when unverified, or to
    // null — never a fabricated number — when the grade matches no known
    // family) — the SAME number the $ cost calculation uses, so machine
    // selection can never silently disagree with the displayed/costed
    // tonnage. null flows through as "UTS-dependent checks skipped".
    utsMpa: number | null;
    // The material's reference clamp properties (raw_materials, migration 831),
    // from the same resolveMaterialForFamily row.
    materialClamp: MaterialClampProperties;
    // The material's melt density (raw_materials im_density_of_melt_kg_m3): converts the shot to GPPS grams.
    materialMeltDensityKgM3?: number | null;
    // Feature-driven hole extrusion (burring) — see estimateBurlDiameterMm's
    // own doc comment (default-rates.ts) for how burlDiameterMm is derived;
    // callers pass the SAME value already used for the $ cost calculation.
    extrudedFlangeCount?: number;
    burlDiameterMm?: number;
    // P0.4: real turret-punch tonnage inputs — the SAME cutLengthMm/shear
    // strength already resolved elsewhere on this part (capabilityGeometry's
    // punchCutLengthMm/materialShearStrengthMpa), so machine SELECTION and the
    // post-selection TONNAGE_EXCEEDED capability check can never disagree.
    cutLengthMm?: number;
    // Perimeter of the largest single punched hole (largestPunchHitPerimeterMm): the
    // force one hit of a turret or laser-punch machine must carry.
    punchHitPerimeterMm?: number;
    materialShearStrengthMpa?: number | null;
    // Needed only for the Machining branches below, which discover their
    // eligible primary machine classes from the database (MachineDiscoveryService)
    // instead of a hardcoded list — see machine-discovery.service.ts.
    location: string;
    accessToken: string;
  }): Promise<Partial<Record<string, MachineRequirement>>> {
    const requirements: Partial<Record<string, MachineRequirement>> = {};
    const matFamily = classifyLaserMaterial(input.grade);

    if (input.family === 'sheet_metal' || input.sheetThicknessMm > 0) {
      // Flat pattern dims; fall back to a square of equal area when CAD didn't set them
      const areaSide = input.flatPatternAreaMm2 > 0 ? Math.sqrt(input.flatPatternAreaMm2) : 0;
      const flatLen = input.flatLenMm ?? areaSide;
      const flatWid = input.flatWidMm ?? areaSide;

      const cutReq = laserRequirement({
        thicknessMm: input.sheetThicknessMm,
        materialGrade: input.grade,
        bedLengthMm: flatLen,
        bedWidthMm: flatWid,
      });
      // P0.4: turret punch and waterjet each get their own real physical
      // requirement (tonnage for punching; thickness+bed only for waterjet,
      // which has no force formula) instead of the laser's thickness+bed+
      // material-family check — previously ALL cutting engines shared the
      // identical LaserRequirement, so ranking never examined turret tonnage
      // at all (see machine-selection/physics.ts's PunchingRequirement/
      // WaterjetRequirement doc comments for the full defect). Any future
      // cutting engine not named here falls back to the laser requirement,
      // preserving the previous "new engine auto-included" behavior for the
      // common case.
      // Both laser technologies' minimum-power lookups start together.
      const laserPower = {
        fiber: this.smLookup.getMinLaserPowerRequirement(input.grade, input.sheetThicknessMm, 'fiber'),
        co2: this.smLookup.getMinLaserPowerRequirement(input.grade, input.sheetThicknessMm, 'co2'),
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
          // Real per-material thickness + shear bed length requirement
          // (machine-selection/physics.ts's ShearRequirement) — previously
          // fell into the `cutReq` (laser-shaped) branch below, which with
          // no real capability data on file for any shear machine meant
          // laser's fail-closed null-thickness-limit policy marked every
          // shear machine NOT capable (worse than an uninformative generic
          // fallback). Real capability now backfilled directly into
          // mhr_records — migration 697.
          requirements[cls] = shearRequirement({
            thicknessMm: input.sheetThicknessMm,
            materialGrade: input.grade,
            cutLengthMm: Math.max(flatLen, flatWid),
          });
        } else if (cls === 'plasma_cut') {
          // Real bed-size requirement (machine-selection/physics.ts's
          // PlasmaCutRequirement) — same previous laser-shaped-requirement
          // defect as shear. Real capability now backfilled directly into
          // mhr_records — migration 697.
          requirements[cls] = plasmaCutRequirement({
            bedLengthMm: flatLen,
            bedWidthMm: flatWid,
          });
        } else if (cls === 'plasma_punch') {
          // No real dimensional capability data exists for this class at all
          // (confirmed: plasma-punch-engine.ts's own doc comment — no
          // punch-cycle/force/bed data anywhere in the sourced reference
          // data; machine_library.json's "Plasma Punch" category has only
          // power_watts). A dedicated MachineRequirement kind here would
          // have nothing real to gate on — generic is the honest
          // classification, not a fabricated dimension. Previously also fell
          // into the laser-shaped `cutReq` branch below, same false-rejection
          // defect as shear/plasma_cut.
          requirements[cls] = { kind: 'generic' };
        } else if (cls === 'laser_punch') {
          // Real tonnage (via the same estimateTurretPunchTonnage physics
          // turret_punch uses) + per-material thickness + bed-size
          // requirement (machine-selection/physics.ts's
          // LaserPunchRequirement) — previously fell into the laser-shaped
          // `cutReq` branch below, which checks thickness+bed only, never
          // the real press_force_kn capacity this class's 26 real machines
          // actually have on file. Real capability backfilled directly into
          // mhr_records — migration 699.
          requirements[cls] = laserPunchRequirement({
            cutLengthMm: input.punchHitPerimeterMm ?? 0,
            materialShearStrengthMpa: input.materialShearStrengthMpa ?? 0,
            thicknessMm: input.sheetThicknessMm,
            materialGrade: input.grade,
            bedLengthMm: flatLen,
            bedWidthMm: flatWid,
          });
        } else if (cls === 'fiber_laser' || cls === 'co2_laser') {
          // Source power from the laser cut table decides which lasers can
          // cut this material/thickness (memory Lookup Table 5).
          const power = await laserPower[cls === 'fiber_laser' ? 'fiber' : 'co2'];
          requirements[cls] = power ? { ...cutReq, power } : cutReq;
        } else {
          requirements[cls] = cutReq;
        }
      }

      // Standard Press / Tandem Press / Progressive Die Press / Roll Bending
      // 2/3/4 (sheet_metal_forming family) previously got NO requirement
      // built here at all — buildPartRequirements() only ever looped
      // 'sheet_metal_cutting' — so resolveMHRRates()'s selectMachine() call
      // always fell back to { kind: 'generic' } for these 6 real classes,
      // with zero tonnage/bed/thickness gating regardless of the part. Real
      // capability now backfilled directly into mhr_records via migration
      // 701, from the same real sm_reference_data staged for these classes
      // (migrations 505/508/585) — see PressRequirement/RollBendingRequirement's
      // own doc comments (machine-selection/physics.ts) for exactly which
      // real fields feed which class and which materials have real coverage.
      for (const engine of getEnginesForFamily('sheet_metal_forming')) {
        const cls = engine.machineClass as MachineClass;
        if (cls === 'standard_press' || cls === 'tandem_press' || cls === 'progressive_die_press') {
          requirements[cls] = pressFormingRequirement({
            cutLengthMm: Math.max(flatLen, flatWid),
            materialShearStrengthMpa: input.materialShearStrengthMpa ?? 0,
            thicknessMm: input.sheetThicknessMm,
            materialGrade: input.grade,
            bedLengthMm: flatLen,
            bedWidthMm: flatWid,
          });
        } else if (cls === 'roll_bending_2' || cls === 'roll_bending_3' || cls === 'roll_bending_4') {
          requirements[cls] = rollBendingRequirement({
            thicknessMm: input.sheetThicknessMm,
            rollLengthMm: Math.max(flatLen, flatWid),
          });
        }
      }

      if (input.bendCount > 0) {
        const realMaxBendLength = (input.bendLengthsMm && input.bendLengthsMm.length > 0)
          ? Math.max(...input.bendLengthsMm)
          : null;
        requirements.press_brake = pressBrakeRequirement({
          bendLengthMm: realMaxBendLength ?? Math.max(flatLen, flatWid),
          thicknessMm: input.sheetThicknessMm,
          utsMpa: input.utsMpa,
        });
      }

      // Burr removal: the burr sits on the cut edge, so its length is the
      // cut length. Deslag machines and Manual Deburr each carry their own
      // real time per mm (see DeburrRequirement).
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
          manualDeburr: manual.dataFound && manual.linearSpeedMmPerSec > 0 && passes != null
            ? {
                secPerMm: passes / manual.linearSpeedMmPerSec,
                source: `tblDeburring ${manual.linearSpeedMmPerSec} mm/s (material code ${manual.materialCutCode ?? '?'}) × ${passes} pass`,
                ref: manualDeburrRef({ linearSpeedMmPerSec: manual.linearSpeedMmPerSec, materialCutCode: manual.materialCutCode, match: manual.match, passes }),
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

    // A milled part, and a part machined after its primary process (a forging, a casting, a powder metal part): the mill must hold the
    // piece it is given: the one cut from the bought stock, else the part itself (a forging or casting is near its size). Without the
    // requirement the machining after a forging or casting was costed on the smallest mill whatever the part's size.
    const piece = input.machinedPiece;
    if (input.family === 'milled' || input.family === 'forged' || input.family === 'powder_metal' || castingProcessOfFamily(input.family) !== null) {
      const [x, y, z] = piece?.sizesMm ?? [input.bboxXMm, input.bboxYMm, input.bboxZMm];
      const vmcReq = vmcRequirement({
        bboxXMm: x,
        bboxYMm: y,
        bboxZMm: z,
        finishedWeightKg: piece?.weightKg ?? input.weightKg,
        materialMrrCm3PerMin: MATERIAL_MRR_CM3_MIN[matFamily] ?? MATERIAL_MRR_CM3_MIN.OTHER,
      });
      // Discovered from the database (real mhr_records rows joined through
      // process_taxonomy.machining_route_role='primary_milling'), not a
      // fixed 3-member list — see machine-discovery.service.ts. Every
      // milling machine class gets the SAME physics requirement object
      // (only the downstream capability envelope check differs per class),
      // matching this function's own pre-existing behavior for the 6
      // literal classes it used to assign identically.
      const millingClasses = await this.machineDiscoveryService.getEligibleClasses(
        'primary_milling', input.location, input.accessToken,
      );
      for (const cls of millingClasses) requirements[cls] = vmcReq;
    }

    if (isTurnedFamily(input.family)) {
      // The CAD turned diameter and length along the turning axis; the
      // bounding box (longest side = length) only when the part has no
      // recognised turned-diameter feature.
      const dims = [input.bboxXMm, input.bboxYMm, input.bboxZMm].sort((a, b) => b - a);
      const latheReq = piece?.bar
        // The bar the part is turned down from, as bought and cut.
        ? latheRequirement({ maxDiameterMm: piece.bar.diameterMm, maxLengthMm: piece.bar.lengthMm })
        : input.turnedGeometry
          ? latheRequirement({ maxDiameterMm: input.turnedGeometry.diameterMm, maxLengthMm: input.turnedGeometry.lengthMm })
          : latheRequirement({ maxDiameterMm: dims[1]!, maxLengthMm: dims[0]! });
      const turningClasses = await this.machineDiscoveryService.getEligibleClasses(
        'primary_turning', input.location, input.accessToken,
      );
      for (const cls of turningClasses) requirements[cls] = latheReq;
    }

    if (input.family === 'plastic_molded') {
      // Projected area (mold-opening direction) approximated as the footprint in
      // the two largest bbox dims — Phase 1 approximation; true projected area
      // in the actual pull direction is a Phase 2 refinement (see plan doc).
      const dims = [input.bboxXMm, input.bboxYMm, input.bboxZMm].sort((a, b) => b - a);
      const projectedAreaMm2 = dims[0] * dims[1];
      // Reference clamp force, one cavity, cold runner (cavities and gate are not
      // known before a press is chosen): the same function every clamp check calls.
      const ref = (await this.plasticReferenceService.getReference());
      const clamp = ref.reference
        ? requiredClampForce({
            model: ref.reference.clampModel, material: input.materialClamp, materialLabel: input.grade ?? 'this material',
            projectedAreaMm2, cavityCount: 1, runner: 'cold',
          })
        : { derivable: false as const, reason: `Clamp force not derivable: Plastic reference data missing (${ref.missing.join('; ')}).` };
      const imRequirement = injectionMoldingRequirement({
        projectedAreaMm2,
        clampTonnageRequired: clamp.derivable ? clamp.requiredTonnes : null,
        clampNotDerivableReason: clamp.derivable ? null : clamp.reason,
        // The shot one cavity needs in the unit press shot size is rated in
        // (GPPS grams): the same rule the cost engine and route comparison use.
        shotGppsG: ref.reference && input.weightKg > 0
          ? shotGppsGramsPerCavity({
              shotWeightKg: shotWeightKgPerPart(input.weightKg, 'cold'),
              meltDensityKgM3: input.materialMeltDensityKgM3,
              reference: ref.reference,
            })
          : null,
        partLengthMm: dims[0],
        partWidthMm: dims[1],
        // The daylight check, as the Route Comparison's press tiers make it: a press the tool does not fit is not the press this quote runs on.
        estimatedToolHeightMm: estimatedToolHeightMm(dims[0]),
      });
      requirements.injection_molding = imRequirement;
      // Structural Foam Molding and Reaction Injection Molding machines were
      // staged (migration 633) with the IDENTICAL real clamp/tie-bar/shot-
      // capacity schema as Injection Molding (confirmed: same source JSON
      // shape — clampingForceKn/tieBarDistanceHorMm/tieBarDistanceVertMm/
      // shotSizeGppsG/min+maxMoldHeightMm — and the same mhr_records columns
      // populated for both classes). Root-caused (2026-09-11): these 2
      // classes previously got NO requirement here at all, so resolveMHRRates'
      // selectMachine() always fell back to `{ kind: 'generic' }` for them —
      // isCapable('generic') always returns true and fitScore('generic') is a
      // flat 0.7 for every candidate regardless of part size, so "machine
      // selection" for these 2 classes was, in effect, cost-only, never
      // checked against this part's real clamp/shot/tie-bar requirement even
      // though the real per-machine data to check it against was already on
      // file. The clamp-force sizing physics is the same physical process
      // (mold clamped shut against injection/reaction pressure) as Injection
      // Molding, so the identical formula applies as-is — no new formula
      // invented, no fabricated data.
      requirements.structural_foam_molding = imRequirement;
      requirements.reaction_injection_molding = imRequirement;
      // The insert presses carry the same clamp / tie bar / shot / mold height columns (migration 1080): the same requirement sizes them.
      requirements.assembly_molding_insert_injection_molding = imRequirement;
      // Compression Molding is NOT wired the same way: its real staged data
      // (migration 633) carries max_tonnage (from real pressForceKn) but
      // tie_bar_x/y_mm, shot_capacity_grams, and min/max_mold_height_mm are
      // all NULL for every compression_molding row — it has no shot/tie-bar
      // concept (a compression press simply closes on a pre-loaded charge).
      // No sourced clamp-force-vs-projected-area pressure factor exists
      // anywhere in the reference data for compression molding specifically
      // (Injection Molding's real per-polymer clamp-factor table is sourced
      // for injection pressure, not compression pressure — reusing it here
      // would be fabricating a number this domain has never measured). Left
      // as the honest 'generic' fallback rather than guessed — a disclosed
      // gap, not a silent one.
    }

    return requirements;
  }

  // Attach the full selection result onto each process line by machine class,
  // so the UI can render recommendation + alternatives without another API call.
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
      // Machine-less lines (Fixture: amortised tooling hardware, zero machine
      // time) must not carry a machine picker. A plate cutting line of the
      // stock (stockStep) carries the selection it was priced on, made for the
      // plate (plateCutPrices): the part's own selection of that class is not it.
      if (line.hourlyRate <= 0 || line.stockStep) continue;
      const selection = byClass.get(line.machineClass);
      if (selection) {
        line.machineSelection = selection;
        // `confidence` (deriveConfidence) already grades the PROCESS
        // PARAMETERS (did cycle time come from a real lookup row) — it says
        // nothing about whether the SELECTED MACHINE's own capability is
        // real. Genuinely separate axis: a line can have verified process
        // parameters (real sm_lookup_* row) while the machine that will run
        // it has no real capability on file at all (capabilitySource
        // 'default_class' — a generic per-class floor, e.g. press_brake's
        // flat 60T, presented in reasons[] as prose but not as its own
        // structured field until now). See this session's audit: "Nisshinbo
        // LGS-C 8" and "Hole Flanging / Burring Station" both carry
        // capabilitySource 'default_class' — their tonnage numbers are
        // MACHINE_CLASS_DEFAULTS, not this specific machine's real rating.
        line.capabilityConfidence = this.deriveCapabilityConfidence(
          selection.balanced?.candidate?.capabilitySource,
        );
      }
    }
  }

  private deriveCapabilityConfidence(capabilitySource: string | undefined): ConfidenceLevel {
    if (capabilitySource === 'imported') return 'verified';
    // 'seed' (OEM name/pattern match) and 'benchmark' (a shared reference-
    // table row, e.g. mhr_benchmark_rates) are both real, sourced data —
    // just not THIS specific machine's own imported nameplate/asset record.
    if (capabilitySource === 'seed' || capabilitySource === 'benchmark') return 'derived';
    // 'default_class' (MACHINE_CLASS_DEFAULTS' generic per-class floor) or
    // anything unset — no real, machine-specific capability on file at all.
    return 'unsupported';
  }

  // Explains each SAVED process_cost_records row's own machine, even when it
  // no longer matches the live balanced/cheapest/fastest picks attached above
  // (utilization/cost scores can drift after a row was saved without the
  // saved pick itself becoming wrong). Without this, the frontend has no
  // capability data for a differing saved pick and must suppress the
  // explanation entirely rather than show it — or worse, misattribute the
  // live pick's reasoning to a different machine.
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
      for (const row of savedRows as Array<{ mhr_id: string; machine_class: string | null }>) {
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
        const explanations: Record<string, { reasons: string[]; capabilityCheck: CapabilityCheck | null }> = {};
        for (const mhrId of mhrIds) {
          if (mhrId === line.machineSelection?.balanced.candidate.machineId) continue; // already covered live
          const explained = explainCandidate(pool, line.machineClass as MachineClass, requirement, mhrId);
          if (explained) explanations[mhrId] = { reasons: explained.reasons, capabilityCheck: explained.capabilityCheck };
        }
        if (Object.keys(explanations).length > 0) line.savedMachineExplanations = explanations;
      }
    } catch {
      // Non-fatal — missing explanation just means the saved-pick UI shows nothing extra.
    }
  }

  // Per-process selection for inherited tapping: the recommended "machine" for
  // the Tapping line IS the machining centre the part is already on. Present it
  // as such (instead of a contradictory "class default ₹400/hr" panel), while
  // keeping the override key = 'tapping' so a cost engineer can still force a
  // dedicated drill/tap centre — that override then wins on the next costing.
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

  // Append-only audit trail: record what the selector chose so a quote can be
  // explained months later. Insert-on-change only; failures must never block costing.
  private async writeSelectionSnapshots(
    bomItemId: string,
    accessToken: string,
    mhrRates: Record<string, unknown>,
    location: string,
  ): Promise<void> {
    try {
      const client = this.databaseService.getClient(accessToken);
      const selections = (Object.values(mhrRates) as MHRRateInput[])
        .filter((r) => r && typeof r.machineClass === 'string' && r.selection && r.selection.requirement.kind !== 'generic')
        .map((r) => ({ processKey: r.machineClass, selection: r.selection! }));
      if (selections.length === 0) return;

      // Dedupe per (process, location): India and USA selections for the same
      // item are different audit facts, not repeats of each other.
      const { data: last } = await client
        .from('bom_item_machine_selection_snapshots')
        .select('process_key, selected_machine_id, created_at')
        .eq('bom_item_id', bomItemId)
        .eq('location', location)
        .order('created_at', { ascending: false })
        .limit(50);

      const lastByKey = new Map<string, string | null>();
      for (const row of last ?? []) {
        if (!lastByKey.has(row.process_key)) lastByKey.set(row.process_key, row.selected_machine_id);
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

  // Delegates to CalculatorCatalogService — see that class for the real
  // implementation and doc comment. Kept as a same-named private wrapper so
  // every existing call site in this file is unaffected by the extraction.
  private loadCalculatorCatalog(accessToken: string) {
    return this.calculatorCatalogService.loadCalculatorCatalog(accessToken);
  }

  /**
   * The machine classes whose own process really can generate the blank,
   * straight from the seeded catalog taxonomy — never a hand-kept list.
   *
   * process_calculator_mappings.canonical_process_id (migration 610, NOT NULL
   * with an FK) links each machine class to its canonical process; that
   * process's operations live in process_taxonomy_operations (migration 609,
   * seeded verbatim from the real process_operations.json compound strings).
   * A `feature_type = 'Blank'` row is the catalog itself declaring "this
   * process produces the blank" — e.g. "Fiber Laser Cut:...//Blank",
   * "Shear:...//Blank", "Std Press:Std Press//Blank", "Tandem
   * Press:Blanking//Blank", "Progressive Die:Die Station:Blanking//Blank".
   * 2/3/4 Roll Bending have no such row at all.
   *
   * The same rows say which hole/cutout feature types each class can produce
   * (`SimpleHole`, `ComplexHole`): "Shear:Shear//Blank" is the whole of a shear's
   * catalog entry. So this returns machine class -> catalogued feature types
   * (Blank, SimpleHole, ComplexHole), for routeProducesBlank and
   * cuttingFeatureCoverage.
   *
   * Returns null when the taxonomy could not be read, which both predicates
   * treat as "no evidence against any route" — the caller discloses it. Failing
   * closed here would mark every route blank-less and leave the comparison with
   * no recommendation whatsoever, which is worse than the gap it guards.
   */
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
      const { data, error } = await cachedRead(`taxonomy-cut-features:${[...canonicalIds].sort().join(',')}`, async () => {
        const res = await client
          .from('process_taxonomy_operations')
          .select('canonical_process_id, feature_type')
          .in('feature_type', ['Blank', ...CUT_FEATURE_TYPES])
          .in('canonical_process_id', canonicalIds);
        return { data: res.data, error: res.error };
      });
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
      // An empty result is indistinguishable from a taxonomy that was never
      // seeded, so it is reported as unknown rather than as "nothing blanks".
      return coverage.size > 0 ? coverage : null;
    } catch (err: any) {
      this.logger.warn(`resolveCutFeatureCoverage failed: ${err.message}`);
      return null;
    }
  }

  // Real per-machine-class operation names (process_taxonomy_operations,
  // migration 754) -- kept from the peer session's work (wip-before-pull-
  // 2026-09-19), ported forward onto the RateResolutionService extraction.
  // resolveLHRRates/resolveWageGradeBucketRates from that same snapshot were
  // dropped here -- both are fully superseded by rate-resolution.service.ts's
  // own equivalents (verified: zero remaining callers in this file).
  /**
   * Real, distinct operation names PER machine class, e.g. "Rough Turning",
   * "Finish Turning", "Drilling", "Parting", "Tapping" all under
   * '2 Axis Bar Feed Lathe with Sub Spindle' — queries
   * process_taxonomy_operations (migration 754, real
   * memory/machining/operations_full.json compound strings, e.g.
   * "2 Axis Bar Feed Lathe with Sub Spindle:Rough Turning//Ring") joined
   * to process_taxonomy for the real machine_class.
   *
   * This is a genuinely FINER-GRAINED real source than
   * resolveProcessIdentities above: that one resolves ONE representative
   * (processGroup, processRoute, operation) identity per machine class from
   * process_calculator_mappings (a calculator-selection table, coarse by
   * design), while this resolves the FULL real SET of distinct operation
   * names a class can perform, for validating/sourcing the CNC cost
   * engine's own per-line operation labels (Rough Turning, Finish Turning,
   * Drilling, Parting, Tapping, ...) against the real catalog instead of
   * trusting a hand-typed string in cost-machining-engine.ts to still match it.
   *
   * Non-critical, same resilience contract as resolveProcessIdentities: any
   * DB failure (including migration 754 not yet having been run against
   * this environment) returns an empty map, and the cost engine's own
   * resolveOperationName() helper discloses a warning rather than ever
   * blocking or fabricating a name when a class has no real row on file.
   */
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
        this.logger.warn(`resolveMachiningOperationCategories: ${error?.message ?? 'no data'}`);
        return {};
      }
      const result: Record<string, string[]> = {};
      for (const row of data as any[]) {
        const cls = row.machine_class as string | null;
        if (!cls) continue;
        const ops = Array.isArray(row.process_taxonomy_operations) ? row.process_taxonomy_operations : [];
        const names = ops
          .map((o: any) => o.operation_category as string | null)
          .filter((n: string | null): n is string => typeof n === 'string' && n.length > 0);
        if (names.length === 0) continue;
        result[cls] = [...new Set([...(result[cls] ?? []), ...names])];
      }
      return result;
    } catch (err: any) {
      this.logger.warn(`resolveMachiningOperationCategories failed: ${err.message}`);
      return {};
    }
  }

  /**
   * The Bench Operation steps run after machining a casting, each timed from
   * memory/Machining variables (migration 639): Identing defaultIdentingTime,
   * Spark Testing defaultSparkTestTime.
   */
  // Memoised across requests; kept only when both times resolved, so a failed
  // read is never remembered.
  @ReferenceMemo({ cacheable: (v) => (v as Array<{ sec: number | null }>).every((s) => s.sec != null) })
  private async resolveBenchSteps(): Promise<Array<{ operation: string; sec: number | null; source: string }>> {
    const keys = { Identing: 'defaultIdentingTime', 'Spark Testing': 'defaultSparkTestTime' } as const;
    const { data } = await this.databaseService.getPrivilegedClient('reference-data: machining variables, public-read')
      .from('machining_reference_data').select('key, value, unit_type')
      .eq('category', 'variable').eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .in('key', Object.values(keys));
    const byKey = new Map(((data ?? []) as Array<{ key: string; value: string; unit_type: string | null }>).map((r) => [r.key, r]));
    // unit_type 'min' is minutes; 'Time' (the reference's time unit) is seconds.
    const seconds = (r: { value: string; unit_type: string | null } | undefined) => {
      const v = Number(r?.value);
      if (!r || !(v > 0)) return null;
      return r.unit_type === 'min' ? v * 60 : r.unit_type === 'Time' || r.unit_type === 's' ? v : null;
    };
    const timed = (Object.entries(keys) as Array<[string, string]>).map(([operation, key]) => {
      const r = byKey.get(key);
      const sec = seconds(r);
      return { operation, sec, source: sec != null ? `variables ${key} = ${r!.value} ${r!.unit_type}` : `variables ${key} not staged or not a time` };
    });
    // Cleaning and final inspection of a casting are the die-casting Cleaning
    // and Visual Inspection steps (casting-finishing.ts), not bench steps.
    return timed;
  }

  /** The 2-Model Machining variables (memory/"2 Mold Molding", staged 2026-2MoldMolding): the source's cost basis. */
  /**
   * A 2-Model Machining part with no blank model, priced from a blank derived from the part: the part priced as the blank's casting family
   * (its machining allowance metal added), whose material, casting steps and tooling per part are the source component and whose machining
   * after casting is the part's machining. A blank process that cannot be derived from a machined analysis (die casting, forging), or a
   * blank that cannot be fully costed, is a gap with its reason.
   */
  private async derivedTwoModelSummary(
    item: BOMItemResponseDto, id: string, userId: string, accessToken: string,
    batchSize: number | undefined, location: string, productionLifeYears: number | undefined,
    /** Filled with the part's machining lines in the factory local currency (apply-route persists these). */
    localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
  ): Promise<{ summary: CostSummaryResponseDto } | { gap: string }> {
    const blankProcess = BLANK_PROCESS;
    const blankFamily = BLANK_FAMILY;
    const out: DerivedBlankOut = {};
    const blankLocal: { lines?: ProcessLineCost[]; localCurrency?: string } = {};
    let blank: CostSummaryResponseDto;
    try {
      blank = await this.computeCostSummary(id, userId, accessToken, batchSize, location, productionLifeYears, undefined, blankLocal, blankFamily, out);
    } catch (e: unknown) {
      return { gap: `the derived ${blankProcess.toLowerCase()} blank could not be costed: ${e instanceof Error ? e.message : String(e)}` };
    }
    const castingGap = blank.processLines.find((l) => l.physicsGap && !isMachiningLine(l));
    if (blank.costStatus === 'incomplete' || castingGap) {
      const reason = castingGap?.physicsGap && 'reason' in castingGap.physicsGap ? castingGap.physicsGap.reason : blank.warnings[0] ?? 'a step of it has no price';
      return { gap: `the derived ${blankProcess.toLowerCase()} blank could not be costed: ${reason}` };
    }
    const { fullyBurdened } = await this.twoModelVariables(accessToken);
    const { source, machiningLines } = deriveBlankSource(blank, { partName: item.name, blankProcess, fullyBurdened });
    // Fully burdened, the blank's tooling is inside its cost (the material): it is not the part's tooling as well.
    const base: CostSummaryResponseDto = fullyBurdened
      ? { ...blank, dieTooling: undefined, coreboxTooling: undefined, patternTooling: undefined, forgingDies: undefined, tooling: undefined }
      : blank;
    if (localLinesOut) {
      localLinesOut.lines = (blankLocal.lines ?? []).filter(isMachiningLine);
      localLinesOut.localCurrency = blankLocal.localCurrency;
    }
    const allowance = out.allowanceVolumeMm3 ?? 0;
    const summary = withSourceComponent(base, source, {
      asSuppliedCount: out.asSuppliedFeatures ?? 0, removedVolumeMm3: allowance, lines: machiningLines,
      derived: { blankProcess, allowanceVolumeMm3: allowance, asSuppliedFaceIds: out.asSuppliedFaceIds ?? [] },
      warnings: [
        `The blank is derived from this part's 3D model, as a ${blankProcess.toLowerCase()} with ${Math.round(allowance).toLocaleString('en-US')} mm³ of machining allowance.`,
        ...(out.allowanceNotes ?? []),
      ],
    });
    return { summary };
  }

  private async twoModelVariables(accessToken: string): Promise<{ fullyBurdened: boolean }> {
    const { data } = await this.databaseService.getClient(accessToken).from('machining_reference_data').select('key, value')
      .eq('category', 'variable').eq('source_version', TWO_MODEL_SOURCE_VERSION).eq('key', 'useSourceModelFBCAsMaterialCost');
    const v = (data as Array<{ value: unknown }> | null)?.[0]?.value;
    // The data's own default is true (fully burdened); only an explicit false is piece part.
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

  // Delegates to MaterialResolutionService — see that class for the real
  // implementation and doc comment. Kept as a same-named private wrapper so
  // every existing call site in this file is unaffected by the extraction.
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
    await this.rememberMachiningClass(input.grade, resolved, isMachiningFamily(input.family) ? input.warnings : null);
    return resolved;
  }

  /**
   * The machining class of the grade a costing resolved, remembered for the rest of that costing (material-class.ts): what the grade's
   * database record says it is (its type, its material class, its cut-code family), by the staged table material_machining_class. Every
   * reader of the class then gets this one (detectMaterialClass). A record whose type has no class of its own yet is machined as before,
   * by its name, and `warnings` says so. A grade no record matched, and a type the table does not name, are read by name as before.
   */
  private async rememberMachiningClass(
    grade: string | null, record: { materialRecord: unknown; materialType: string | null; materialClass: string | null; cutCode: number | null }, warnings: string[] | null,
  ): Promise<void> {
    if (!grade || !record.materialRecord) return;
    const said = machiningClassOfRecord(await this.machiningLookup.getMaterialClassRules(), record);
    if (!said) return;
    if (said.matClass) { rememberMaterialClass(grade, said.matClass); return; }
    const note = standInNote(record.materialType, materialClassFromName(grade), said.basis);
    if (warnings && !warnings.includes(note)) warnings.push(note);
  }

  // Reconcile cost-critical sheet-metal geometry across sources BEFORE costing.
  // Two silent-zero bugs live here otherwise:
  //   1. CAD bend detection can return 0 (sharp-corner STEP models have no bend
  //      cylinders) while the drawing states the real count — the route then shows
  //      Press Brake but the cost engine silently drops the line.
  //   2. The measured flat-pattern area only covers the dominant face, so bent
  //      parts undercount the blank ~2× and material weight/cost follow it down.
  // Wrong zeros are worse than visible errors: every substitution is warned.
  private resolveSheetGeometryInputs(args: {
    item: BOMItemResponseDto;
    fg: any;
    geoBendCount: number;
    flatPatternAreaMm2: number;
    sheetThicknessMm: number;
  }): {
    bendCount: number;
    bendSource: 'cad' | 'drawing' | 'estimated';
    /** The count the drawing states; null when it states none (or there is no drawing). */
    drawingBendCount: number | null;
    flatPatternAreaMm2: number;
    blankAreaSource: 'cad' | 'reconstructed';
    warnings: string[];
  } {
    const warnings: string[] = [];

    // ── Bend count: CAD geometry vs drawing intelligence ──────────────────────
    // Which count COSTING uses: the drawing's, whenever it is higher (a bend
    // the drawing calls out and CAD missed should still be priced). Whether
    // the two sources AGREE is a separate question — see
    // detectDrawingCadMismatches, which the caller feeds drawingBendCount and
    // geoBendCount into and which now covers every disagreement (including
    // the CAD=0 case this function used to warn about by itself — retired
    // here, not duplicated, so a real mismatch is never reported twice).
    const drawingBendCount = drawingStatedBendCount(args.item.drawingIntelligence as Record<string, unknown> | null | undefined);
    let bendCount = args.geoBendCount;
    let bendSource: 'cad' | 'drawing' | 'estimated' = 'cad';
    if (drawingBendCount != null && drawingBendCount > bendCount) {
      bendCount = drawingBendCount;
      bendSource = 'drawing';
    }
    // Route-aware guard: the recommended route bends the part but neither CAD nor
    // drawing supplied a count — price 1 bend with a warning instead of pricing 0.
    const routeHasBending = ((args.fg?.processRecommendations ?? []) as Array<{ process?: string }>)
      .some((r) => /press\s*brake|bend/i.test(String(r?.process ?? '')));
    if (bendCount === 0 && routeHasBending) {
      bendCount = 1;
      bendSource = 'estimated';
      warnings.push(
        'Bend count missing from geometry and drawing — estimated 1 bend from the recommended route; verify before quoting',
      );
    }

    // ── Blank area: CAD-measured flat pattern is the source of truth ─────────
    // For a bent sheet metal part, flat_pattern_area > volume÷thickness is always
    // expected: unfolding bends adds material length at the neutral axis. Never
    // override a valid CAD measurement with the lower-accuracy reconstruction.
    // Reconstruction (volume÷thickness) is used ONLY when no CAD data exists.
    let flatPatternAreaMm2 = args.flatPatternAreaMm2;
    let blankAreaSource: 'cad' | 'reconstructed' = 'cad';
    const volumeMm3 = Number(args.item.volume ?? 0) || 0;
    if (flatPatternAreaMm2 === 0 && volumeMm3 > 0 && args.sheetThicknessMm > 0) {
      // No CAD flat pattern: estimate from volume. For bent parts this
      // underestimates because it ignores bend allowance — flag it.
      flatPatternAreaMm2 = volumeMm3 / args.sheetThicknessMm;
      blankAreaSource = 'reconstructed';
      warnings.push(
        `Flat pattern area estimated from CAD volume ÷ thickness ` +
          `(${Math.round(flatPatternAreaMm2).toLocaleString()} mm²) — ` +
          `re-run geometry analysis for the true unfolded blank area`,
      );
    }

    return { bendCount, bendSource, drawingBendCount, flatPatternAreaMm2, blankAreaSource, warnings };
  }

  // ── eMithran-style feature-level breakdown helpers ─────────────────────────────

  /**
   * The sides the part's feature tool axes need it cut from (principal plus oblique, setup-axis-rule.ts): their number, the approach
   * directions themselves and the angle within which two are one. Null when they are not derived.
   */
  /**
   * The least mill class the part needs: the higher of what its features' tool axes take (setup-axis-rule.ts) and the one-setup rule
   * (one-setup-rule.ts, user decision 2026-12-09: features on 3+ faces held to a position tolerance of 0.05 mm or finer from datums are
   * made in one setup). The faces are the tool axes' setups, or with no tool axes the faces its drawing's holes and features are on; the
   * position tolerances are its drawing's and its model's PMI that may drive a decision (native, or approved by an engineer).
   */
  private async millClassNeed(item: { id: string }, fg: any, accessToken: string): Promise<{ required: string | null; reason: string }> {
    const rule = (await this.machiningLookup.getSetupAxisRule()).rule;
    const features = (fg as { feature_graph_v2?: { features?: Parameters<typeof partSetups>[0] } } | null)?.feature_graph_v2?.features;
    const axes = requiredMilledClassFromToolAxes(features, rule);
    const reading = await this.featureToleranceService.drawingReadingView(item.id, accessToken).catch(() => null);
    const fromAxes = rule ? partSetups(features, rule).map((s) => s.axis) : [];
    const faces = fromAxes.length > 0
      ? fromAxes
      : drawingFaceDirections([...(reading?.holes ?? []).map((h) => h.face), ...(reading?.features ?? []).map((f) => f.face)]);
    const fromPmi: PositionTolerance[] = automationReadyRecords(resolvePmiRecords(fg))
      .filter((r) => r.recordType === 'gdt' && r.characteristic === 'position' && (r.zoneMm ?? 0) > 0)
      .map((r) => ({ zoneMm: r.zoneMm as number, datums: r.datumRefs ?? [], stated: `position ${r.zoneMm} ${(r.datumRefs ?? []).join(' ')}`.trim() }));
    const oneSetup = oneSetupRequirement(faces, [...positionTolerancesOf(reading?.tolerances ?? []), ...fromPmi]);
    const required = higherMillClass(axes.required, oneSetup.required);
    // The reason of the rule that set the class: the one-setup rule's when it asks for more than the tool axes do.
    return { required, reason: oneSetup.required && required === oneSetup.required && required !== axes.required ? oneSetup.reason : axes.reason };
  }

  /**
   * The sides the part is cut from: its model's tool axes; or, for a part with none (only a drawing), the faces its drawing's holes and
   * features are on. Each mill then needs the clampings its own axes take to reach them (clampingsOnMill). Null when neither is known:
   * only then does a machine class's fixed setup count stand.
   */
  private async partSetupSides(fg: any, item: { id: string }, accessToken: string): Promise<{ setups: number; approaches: SetupApproach[]; angleToleranceDeg: number } | null> {
    const rule = (await this.machiningLookup.getSetupAxisRule()).rule;
    if (!rule) return null;
    const features = (fg as { feature_graph_v2?: { features?: Parameters<typeof partSetups>[0] } } | null)?.feature_graph_v2?.features;
    const axes = requiredMilledClassFromToolAxes(features, rule);
    const setups = axes.principalSetups + axes.obliqueSetups;
    if (axes.required != null && setups > 0) {
      const approaches = partSetups(features, rule).map(({ axis, principal }) => ({ axis, principal }));
      return { setups, approaches, angleToleranceDeg: setupAngleToleranceDeg(rule) };
    }
    // No tool axes: a part costed from its drawing. A 5-axis mill was taken to make every such part in one clamping and a 3-axis mill
    // in three, whatever faces the drawing puts its holes and features on (a housing cut from six sides read "1 setup").
    const reading = await this.featureToleranceService.drawingReadingView(item.id, accessToken).catch(() => null);
    const approaches = drawingSetupApproaches([...(reading?.holes ?? []).map((h) => h.face), ...(reading?.features ?? []).map((f) => f.face)]);
    if (approaches.length === 0) return null;
    return { setups: approaches.length, approaches, angleToleranceDeg: setupAngleToleranceDeg(rule) };
  }

  /**
   * The reference's individual part setup inputs (componentLoadTime, its two variables, and the machining centre's clamping, unclamping
   * and blow-down times), with the setups the part's tool axes need.
   */
  private async partSetupInput(sides: Awaited<ReturnType<BomItemCostingService['partSetupSides']>>): Promise<NonNullable<MachiningCostInput['partSetup']>> {
    const [loadTable, variables] = await Promise.all([
      this.machiningLookup.getComponentLoadTime(),
      this.machiningLookup.getVariables(['partSetupTimeAdjustmentFactor', 'repetitionsOfIndividualPartSetup', 'clampingTime', 'unclampingTime', 'workHolderBlowDownTime']),
    ]);
    return {
      loadTable, setups: sides?.setups ?? null,
      // A mill's clampings are read from these by its own axes (clampingsOnMill); a lathe takes the count.
      ...(sides ? { approaches: sides.approaches, angleToleranceDeg: sides.angleToleranceDeg } : {}),
      adjustmentFactor: variables['partSetupTimeAdjustmentFactor'] ?? null,
      repetitions: variables['repetitionsOfIndividualPartSetup'] ?? null,
      clampingSec: variables.clampingTime ?? null,
      unclampingSec: variables.unclampingTime ?? null,
      blowDownSec: variables.workHolderBlowDownTime ?? null,
    };
  }

  /**
   * The part's CAD features as machining work: the features that go to their own machine (deep holes, broached
   * keyways, wire EDM slots, rotary-broached and etched pockets) split out, and the rest sequenced into the milling
   * operations with their times. ONE definition, used by the cost summary and by the route comparison, so the
   * applied route is priced on the same operations the Cost tab lists. A milled route's plan also mills away the
   * stock around the part (stock-excess.ts). A lathe route reads of it what the turning engine times no other way:
   * the milling of the part's keyways, slots and flats (latheMilling) and what the part needs a live tool for (liveTool).
   */
  private async machiningFeaturePlan(
    item: any, fg: any, grade: string | null, accessToken: string,
    /** The faces the part's stock supplies finished (a Stock Machining part: stock/stock-part.ts asSuppliedFaces): the mill does not finish them. */
    asSuppliedFaceIds: readonly number[] = [],
    /**
     * On a milled route, the piece the mill starts from (the route's stock): its volume, and what Facing takes off its faces. Absent on a
     * lathe's plan (a lathe turns its stock off the diameters, costed per diameter) and for a part with no stock chosen: no stock is then
     * faced or milled away in bulk.
     */
    milledPiece?: Pick<BlankResult, 'billetVolMm3' | 'facing'>,
    /** On a milled route, the operations on the stock itself that the mill performs (StockMachiningPlan: the perimeter cut of a plate part), each already timed. */
    stockOps: readonly OperationLine[] = [],
  ) {
    const warnings: string[] = [];
    const matClass = detectMaterialClass(grade);
    const machinabilityRating = (fg?.machining_features?.material_machinability ?? null) as number | null;
    const machinabilityFactor = machinabilityRating != null ? machinabilityRating / 75 : 1.0;
    const allFeatures = withoutAsSuppliedFaces(
      ((fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2 ?? null)?.features ?? null) as unknown[] | null, new Set(asSuppliedFaceIds),
    );
    // On a milled route the part's big cavities are stock to mill away, not holes to bore or pockets to rough one by one (stock-excess.ts).
    const bulk = milledPiece && milledPiece.billetVolMm3 > 0 ? withoutBulkCavities(allFeatures) : null;
    const fgv2Features = bulk ? bulk.kept : allFeatures;
    if (asSuppliedFaceIds.length > 0) {
      warnings.push(`${asSuppliedFaceIds.length} face(s) of the part lie on the stock's own surface, where the stock carries no allowance: they are left as supplied, and the mill does not finish them.`);
    }
    // The stock around the part, for the mill to remove in bulk: the piece less the part and less what every feature of the graph removes
    // (the features split out below too: their own machines remove them).
    const stockAround = milledPiece && milledPiece.billetVolMm3 > 0
      ? stockExcess({
        pieceMm3: milledPiece.billetVolMm3, partMm3: Number(item.volume) || 0, featureRemovedMm3: featureRemovedVolumeMm3(fgv2Features),
        facedMm3: milledPiece.facing?.volumeMm3 ?? 0, partAreaMm2: Number(item.surfaceArea) || 0,
      })
      : null;
    if (bulk && bulk.cavities > 0) {
      warnings.push(
        `${bulk.cavities} cavit${bulk.cavities === 1 ? 'y' : 'ies'} wider than ${BULK_CAVITY_MIN_WIDTH_MM} mm (twice the ${LARGEST_ROUGHING_CUTTER_MM} mm roughing cutter) `
        + `${bulk.cavities === 1 ? 'is' : 'are'} milled away in bulk with the stock around the part (${Math.round(bulk.cavityMm3).toLocaleString('en-US')} mm³), `
        + `at the roughing cutter's removal rate, not bored or roughed pass by pass (the engine's rule).`,
      );
    }
    if (stockAround?.inconsistent) {
      const mm3 = (v: number) => Math.round(v).toLocaleString('en-US');
      warnings.push(
        `The part (${mm3(stockAround.partMm3)} mm³) and what its features are stated to remove (${mm3(stockAround.featureRemovedMm3)} mm³) come to more than its stock ` +
        `piece holds (${mm3(stockAround.pieceMm3)} mm³): the volumes are inconsistent, and no Bulk Milling of the stock around the part is costed.`,
      );
    }
    const [workbook, keywayBroach, operationSizeRanges, machiningCalculators] = await Promise.all([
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

    // Deep-hole routing (Gun Drilling / Deep Bore Machine — see
    // deep-hole-routing.ts): split occurrences inside the reference
    // Gun Drilling / Deep Boring size ranges (tblOperationSizeRanges) out BEFORE
    // building the regular operation sequence, so they're never double-
    // counted as a regular "Drill" op inside "CNC Milling" too.
    const deepHoleSplit = splitDeepHoleOccurrences(fgv2Features, deepHoleRules.rules);
    // Keyway Broaching (see keyway-routing.ts): same pre-filter pattern,
    // chained after the deep-hole split so both filters compose —
    // fgv2Features can carry both a deep hole AND a keyway on the same part.
    const keywaySplit = splitKeywayOccurrences(deepHoleSplit.filteredFeatures, broachWidthRangeMm(keywayBroach), width => broachLengthRangeMm(keywayBroach, width));
    // Wire EDM (see wire-edm-routing.ts): same pre-filter pattern, chained
    // after the keyway split — only pulls real "slot" occurrences when a
    // real heat-treat callout is present; otherwise a no-op pass-through.
    // A slot cut through the wall that is too deep for its width to mill easily (the reference's easyL2DRatio, with the tool holder's
    // clearance) is cut by wire EDM too, heat treatment or not.
    const reachVars = await this.machiningLookup.getVariables(['easyL2DRatio', 'toolHolderClearance']);
    const reach = reachVars.easyL2DRatio != null && reachVars.easyL2DRatio > 0
      ? { easyL2DRatio: reachVars.easyL2DRatio, toolHolderClearanceMm: reachVars.toolHolderClearance ?? 0 }
      : null;
    const wireEdmSplit = splitWireEdmOccurrences(keywaySplit.filteredFeatures, heatTreatment, reach);
    if (wireEdmSplit.tooDeep > 0 && reach) {
      warnings.push(`${wireEdmSplit.tooDeep} slot(s) through the wall are cut by wire EDM: each is deeper than its width allows a cutter to reach easily (reach / width over the reference's easyL2DRatio ${reach.easyL2DRatio}, with ${reach.toolHolderClearanceMm} mm holder clearance).`);
    }
    // Chemical milling (drawing callout): pockets are etched, not milled —
    // priced on the Secondary Processes page (chemical-milling-engine.ts).
    const polygonSplit = splitPolygonPockets(wireEdmSplit.filteredFeatures, fg?.machining_features?.polygon_candidates, polygonCallout((item as any).drawingIntelligence));
    if (polygonSplit.removedPocketOccurrences > 0) {
      warnings.push(`Polygon callout: ${polygonSplit.removedPocketOccurrences} pocket(s) are polygon sockets — rotary broached, not milled.`);
    }
    const chemSplit = splitChemicallyMilledPockets(polygonSplit.filteredFeatures, chemicalMillingCallout((item as any).drawingIntelligence));
    if (chemSplit.etchedPocketGroups > 0) {
      warnings.push(`Chemical milling callout: ${chemSplit.etchedPocketGroups} pocket group(s) are etched, not milled — see Mask Cure / Scribe / Etch Cell / DeMask on the Secondary Processes page.`);
    }

    const rawFeatureOps = buildOperationSequence(
      chemSplit.filteredFeatures, { matClass, machinabilityFactor, materialGrade: grade, workbook, calculators: machiningCalculators, removalRateMm3PerMin: await this.machiningLookup.getMillingRemovalRate(matClass), finishing: await this.machiningLookup.getMillingFinishing(matClass), stockAround, stockOps, facing: stockAround ? milledPiece?.facing ?? null : null },
    );
    // Fix 5: inject drawing intelligence overrides into the operation list
    const allFeatureOps = injectDrawingIntelligence(
      rawFeatureOps,
      item.drawingIntelligence as Record<string, any> | null,
      grade,
      workbook,
      machiningCalculators,
    );

    // Stage 3 pipeline log — confirms what the operation sequencer produced
    this.logger.debug(
      `[ops] count=${allFeatureOps.length} seq=${
        allFeatureOps.length > 0
          ? allFeatureOps.map(o => `${o.name}(${o.timeSec.toFixed(0)}s)`).join('→')
          : 'empty'
      }`,
    );

    // No feature graph, no sequence: the milled engine then mills the whole stock-to-part volume in bulk (its own fallback).
    const featureOps = allFeatureOps.length > 0 ? allFeatureOps : undefined;
    // A lathe's milling: the sequencer's operations on the keyways, slots and flats left to mill (lathe-milling.ts), each with the
    // time its own calculator gave it (the drawing's adjustments above are the milled line's).
    const latheMilling = latheMillingOps(rawFeatureOps);
    // A lathe's grooves: the turned ones (Ring:groove), plunged on the lathe (turned-grooves.ts); a mill route mills them (Groove Milling).
    const turnedGrooves = turnedGrooveGroups(chemSplit.filteredFeatures);
    // Rounds, inside fillets and grooves the CAD has not measured the arc of (an analysis before geo_v89) are cut along their whole circle.
    const unmeasuredArcs = toroidsWithoutArc(chemSplit.filteredFeatures);
    if (unmeasuredArcs > 0) {
      warnings.push(
        `${unmeasuredArcs} round(s), fillet(s) or groove(s) were analysed before the CAD measured their arcs: each is cut along the whole circle `
        + 'of its major diameter (pi x D), which can be several times the real arc. Re-analyse the part for the real arc (and a groove\'s depth and width).',
      );
    }
    // What a lathe makes only with a live tool (live-tooling.ts): the cross and off-axis holes, and those same keyways, slots and flats.
    const liveTool: LiveToolWork = {
      holes: liveToolHoles(fg?.machining_features?.features), milled: liveToolMilledFeatures(chemSplit.filteredFeatures),
    };
    return {
      warnings, deepHoleSplit, keywaySplit, wireEdmSplit, featureOps, latheMilling, liveTool, turnedGrooves,
      heatTreatment, machinabilityRating, stockAround,
    };
  }

  /** Convert raw operation-sequencer output into grouped FeatureOp[] for the UI. */
  // featureType on each returned FeatureOp is the real, per-part CAD
  // feature_type this specific op was generated from (operation-sequencer.ts
  // reads it straight off feature_graph_v2 as `f.feature_type` — the CAD
  // engine's own live detection result, e.g. 'SimpleHole'/'MultiStepHole'/
  // 'PocketV2'/'Slot' — and carries it onto OperationLine.cadFeatureType).
  // No static op-name→feature-type table here: that value is dynamic,
  // per-part data, not a fixed mapping this engine should hardcode — the
  // frontend's resolveFeatureOpHighlight matches directly against the same
  // real feature_type field on feature_graph_v2.features, since both sides
  // are reading the identical CAD-engine vocabulary.
  /**
   * What says of a line how many of its machine's setups its features are reached in (line-setups.ts): the part's setups with the feature
   * instances reached in each, the rule's angle, the turning axis of a turned part and how many instances each feature has. Null when the
   * reference's setup rule is not staged: nothing is then said of any line.
   */
  private async lineSetupsContext(fg: any): Promise<{
    setups: PartSetup[]; toleranceDeg: number; turningAxis: readonly number[] | null; occurrencesOf: (featureId: string) => number;
    /** The reference's default number of deburring setups (its variable defaultNumberDeburrSetups); null when it is not staged. */
    deburrSetups: number | null;
  } | null> {
    const rule = (await this.machiningLookup.getSetupAxisRule()).rule;
    if (!rule) return null;
    const deburrSetups = (await this.machiningLookup.getVariables(['defaultNumberDeburrSetups'])).defaultNumberDeburrSetups ?? null;
    const features = ((fg as { feature_graph_v2?: { features?: { id?: string; occurrences?: unknown[] }[] } } | null)?.feature_graph_v2?.features ?? []);
    const count = new Map(features.map((f) => [String(f.id ?? ''), f.occurrences?.length ?? 0]));
    // The line a lathe turns the part about: the axis of the part's stock measurement (stock_envelope.py), which the lathe routes' own
    // round stock lies along, whether it was read from the turned diameters or from the part's box.
    const stock = (fg as { machining_features?: { stock?: { axis?: unknown } } } | null)?.machining_features?.stock;
    const turningAxis = Array.isArray(stock?.axis) && stock.axis.length === 3 && stock.axis.every((x) => typeof x === 'number' && Number.isFinite(x))
      ? (stock.axis as number[]) : null;
    return {
      setups: partSetups(features as Parameters<typeof partSetups>[0], rule), toleranceDeg: setupAngleToleranceDeg(rule), turningAxis,
      occurrencesOf: (featureId) => count.get(featureId) ?? 0,
      deburrSetups: deburrSetups !== null && Number.isInteger(deburrSetups) && deburrSetups > 0 ? deburrSetups : null,
    };
  }

  /**
   * Each line of a route made on one of its machines says how many of that machine's setups its own features are reached in, and why
   * (ProcessLineCost.setups). A line on another station (deburring, inspection), and one whose features state no approach, says nothing.
   */
  private attachLineSetups(
    lines: ProcessLineCost[], ctx: Awaited<ReturnType<BomItemCostingService['lineSetupsContext']>>, machines: readonly RouteMachineSetups[] | undefined,
    /** On a route made on two machines, the directions each cuts along (the split's): absent, a machine cuts along all of the part's. */
    approachesOf?: ReadonlyMap<string, readonly SetupApproach[]>,
  ): void {
    if (!ctx || !machines?.length) return;
    for (const line of lines) {
      const machineClass = line.hostMachineClass ?? line.machineClass;
      // Deburring is done at its own station, not on a machine of the route: the part is held there as often as the reference says
      // parts are held for deburring by default. It is the reference's figure, not one worked out from this part.
      if (ctx.deburrSetups !== null && machineClass && DEBURR_STATION_CLASSES.has(machineClass)) {
        line.setups = { count: ctx.deburrSetups, basis: DEBURR_SETUPS_BASIS };
        continue;
      }
      const machine = machines.find((m) => m.machineClass === machineClass);
      if (!machine || !machineClass) continue;
      const said = lineSetups({
        members: lineMembers(line.featureBreakdown, ctx.occurrencesOf), partSetups: ctx.setups, machineClass,
        machineSetups: machine.setups, machineApproaches: approachesOf?.get(machineClass) ?? null,
        turningAxis: ctx.turningAxis, toleranceDeg: ctx.toleranceDeg,
      });
      if (said) line.setups = said;
    }
  }

  /**
   * Puts each operation of a milled route under the line that times it: the drilling on the mill's Drilling line, the rest on its milling
   * line (cost-machining-engine.ts MILLING_DRILLING_OPERATIONS). The milling line is the mill's own (no host); Drilling runs on it. The
   * operations are timed as that mill times them (its spindle limit), the times its line was costed at.
   *
   * Every milled route carries this, not only the one the Cost tab quotes: an applied route is read back from the route comparison, and
   * a line with no breakdown cannot say which features it makes (its step showed "No feature data" and lit nothing on the model).
   */
  private attachMilledFeatureBreakdown(
    lines: ProcessLineCost[],
    cls: MachineClassId,
    ops: readonly OperationLine[],
    ctx: {
      rate: MHRRateInput | undefined; location: string; calculators: MachiningCostInput['machiningCalculators'];
      realOperationCategories: Record<string, string[]> | null | undefined; warnings: string[];
    },
  ): void {
    if (ops.length === 0) return;
    const isDrilling = (o: { name: string }) => MILLING_DRILLING_OPERATIONS.has(o.name);
    const timedOps = timeOperations([...ops], ctx.calculators, ctx.rate ? spindleLimitSeed(ctx.rate, ctx.location) : {});
    const millBreakdown = this.buildMachiningFeatureBreakdown(timedOps.filter((o) => !isDrilling(o)), cls, ctx.realOperationCategories, ctx.warnings);
    const drillBreakdown = this.buildMachiningFeatureBreakdown(timedOps.filter(isDrilling), cls, ctx.realOperationCategories, ctx.warnings);
    const millLine = lines.find((l) => l.machineClass === cls && !l.hostMachineClass);
    const drillLine = lines.find((l) => l.hostMachineClass === cls && l.process === 'Drilling');
    // A line its CAM program times lists the program's operations (camTime), not the calculators' features.
    if (millLine && !millLine.camTime && millBreakdown.length > 0) millLine.featureBreakdown = millBreakdown;
    if (drillLine && !drillLine.camTime && drillBreakdown.length > 0) drillLine.featureBreakdown = drillBreakdown;
  }

  /**
   * The part's machining time by its NC programs, read for each costing: it sets the milling, drilling and (when the program taps) the
   * tapping time on every mill that makes the whole part. Each mill priced is timed by the programs re-timed on its own machine (user
   * decision 2026-12-07 "CAM per machine": its rapids, tool change and top spindle speed; NcProgramService.timeOn keeps each time with
   * the program); a mill the programs could not be timed on takes their own machine's time, and says so. `base` is null when the part has
   * no mill program to cost by; a read that fails is logged and the part is costed by its calculators, as before CAM.
   */
  private async camTimeFor(bomItemId: string, accessToken: string, rates: readonly MHRRateInput[]): Promise<{ base: CamTime | null; on: (rate: MHRRateInput) => CamTime | null }> {
    const none = { base: null, on: () => null };
    const machineIds = [...new Set(rates.map(machineRecordId).filter((m): m is string => m != null && UUID.test(m)))];
    let rows: StoredNcProgram[];
    try {
      if (this.ncProgramService) rows = await this.ncProgramService.timeOn(bomItemId, accessToken, machineIds);
      else {
        const { data, error } = await this.databaseService.getUserClient(accessToken).from('bom_item_nc_programs')
          .select('file_name, kind, result, machine, created_at').eq('bom_item_id', bomItemId);
        if (error) throw new Error(error.message);
        rows = data as StoredNcProgram[];
      }
    } catch (err: unknown) {
      this.logger.warn(`CAM programs of ${bomItemId} not read (${err instanceof Error ? err.message : String(err)}): the part is timed by its calculators.`);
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
        return { ...base, notes: [...base.notes, `the programs are not timed on ${name}: their time on ${base.machineName ?? 'their own machine'} is used`] };
      },
    };
  }

  /**
   * The part's turning time by its lathe programs, read for each costing (user decision 2026-12-09, "CAM for every machine"): each lathe
   * priced takes the programs re-timed on its own machine (NcProgramService.timeOn, kind lathe), else their own machine's time and says
   * so. The programs hold the live tools' work too (holes off the centreline, their threads, slots and flats). `base` is null when the
   * part has no lathe program; a read that fails is logged and the part is costed as one with no program.
   */
  private async latheCamTimeFor(bomItemId: string, accessToken: string, rates: readonly MHRRateInput[]): Promise<{
    base: LatheCamTime | null; on: (rate: MHRRateInput) => LatheCamTime | null;
    /** The programs as a lathe with no live tool and a mill after it run them (cam-time.ts latheAndMillCam); `rates` names those mills too. */
    onTwo: (lathe: MHRRateInput, mill: MHRRateInput) => { lathe: LatheCamTime; mill: CamTime } | null;
  }> {
    const none = { base: null, on: () => null, onTwo: () => null };
    const machineIds = [...new Set(rates.map(machineRecordId).filter((m): m is string => m != null && UUID.test(m)))];
    let rows: StoredNcProgram[];
    try {
      if (this.ncProgramService) rows = await this.ncProgramService.timeOn(bomItemId, accessToken, machineIds, 'lathe');
      else {
        const { data, error } = await this.databaseService.getUserClient(accessToken).from('bom_item_nc_programs')
          .select('file_name, kind, result, machine, created_at').eq('bom_item_id', bomItemId);
        if (error) throw new Error(error.message);
        rows = data as StoredNcProgram[];
      }
    } catch (err: unknown) {
      this.logger.warn(`Lathe programs of ${bomItemId} not read (${err instanceof Error ? err.message : String(err)}): the part is costed as one with no lathe program.`);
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
        return { ...base, notes: [...base.notes, `the lathe programs are not timed on ${name}: their time on ${base.machineName ?? 'their own lathe'} is used`] };
      },
      onTwo: (lathe, mill) => latheAndMillCam(rows, machineRecordId(lathe) ?? null, machineRecordId(mill) ?? null),
    };
  }

  private buildMachiningFeatureBreakdown(
    featureOps: OperationLine[],
    machineClass: string,
    realOperationCategories: Record<string, string[]> | null | undefined,
    warnings: string[],
  ): FeatureOp[] {
    // Was its own independently hand-kept ['Face Mill', 'Deburr'] set, which
    // had drifted from the real one the cost engine itself uses
    // (MILLING_DOUBLE_BILLED_ELSEWHERE, cost-machining-engine.ts) in both
    // directions: it wrongly excluded "Face Mill" (real, billed time this
    // line's own cost includes — the UI showed no line item at all for time
    // that WAS charged) and wrongly included "Rigid Tap" (real time that is
    // NOT part of this line's cost — a phantom "Tapping" row alongside the
    // real, separately-billed Tapping category). Now shares the one real set.
    type Acc = { timeSec: number; count: number; diameterMm?: number; cadFeatureType?: string; featureIds: string[] };
    const groups = new Map<string, Acc>();

    for (const op of featureOps) {
      if (MILLING_DOUBLE_BILLED_ELSEWHERE.has(op.name)) continue;
      // Real operation names (Phase 4b rename) already collapse correctly on
      // their own: pocket-rough and slot-rough are both really "Rough
      // Milling" (the real catalog's own op name), pocket-finish-floor/wall
      // are both really "Fine Finish Milling" — no artificial "Pocket
      // Mill"/"Slot Mill" super-group needed anymore. What used to require
      // hand-collapsing (3 pocket lines, 2 slot lines) is now just "group by
      // the real name", which is what the code below already does — and it
      // now correctly keeps Rough vs Fine Finish as two distinct real rows
      // instead of merging a roughing pass and a finishing pass together.
      const key = op.name;
      // Bucket hole-family ops by real diameter (rounded to 0.1mm) so distinct
      // hole sizes surface as separate, individually-highlightable rows —
      // the same bucketing discipline Sheet Metal's bend-radius grouping uses.
      const diaBucket = op.diameterMm ? Math.round(op.diameterMm * 10) / 10 : undefined;
      const featureKey = diaBucket !== undefined ? `${key}@${diaBucket}` : key;
      // An operation on the stock itself (the cut round a plate part's outline) is not one of the part's features of that operation's
      // name (its cutouts): it keeps a row of its own.
      const groupKey = op.source === 'stock' ? `${featureKey}@stock` : featureKey;
      const g = groups.get(groupKey);
      if (g) {
        g.timeSec += op.timeSec; g.count += op.count ?? 1;
        for (const id of op.featureIds ?? []) if (!g.featureIds.includes(id)) g.featureIds.push(id);
      }
      else groups.set(groupKey, {
        timeSec: op.timeSec, count: op.count ?? 1, diameterMm: diaBucket,
        cadFeatureType: op.cadFeatureType, featureIds: [...(op.featureIds ?? [])],
      });
    }

    // Validate each distinct real candidate name against the live
    // process_taxonomy_operations catalog exactly once (not per occurrence —
    // that would push the same disclosed-mismatch warning repeatedly for a
    // part with several holes of the same type). Reuses the SAME
    // resolveOperationName mechanism the turned path's Rough Turning/Finish
    // Turning/Drilling/Tapping/Parting lines already trust — never a second,
    // independently-invented validation. On an exact match this returns the
    // candidate unchanged; on a mismatch it discloses a warning and still
    // returns the candidate (never fabricates a different name, never blocks).
    const resolvedNameCache = new Map<string, string>();
    const resolveCached = (candidate: string): string => {
      let resolved = resolvedNameCache.get(candidate);
      if (resolved === undefined) {
        resolved = resolveOperationName(machineClass, candidate, realOperationCategories, warnings);
        resolvedNameCache.set(candidate, resolved);
      }
      return resolved;
    };

    const result: FeatureOp[] = [];
    for (const [groupKey, { timeSec, count, diameterMm, cadFeatureType, featureIds }] of groups) {
      const key = resolveCached(groupKey.split('@')[0]!);
      const diaLabel = diameterMm ? ` Ø${diameterMm.toFixed(1)}mm` : '';
      const label = count > 1 ? `${key}${diaLabel} ×${count}` : `${key}${diaLabel}`;
      // Real CAD feature_type when this op traces to one detected feature;
      // absent (never a guessed string) when it doesn't — e.g. "Bulk
      // Milling" from an unrecognized feature, which has no feature_type to
      // highlight against.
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

  /**
   * Build Laser Cutting feature breakdown from sheet metal geometry inputs.
   *
   * Uses the same resolved laserParams (power + material + thickness aware,
   * from sm_lookup_laser_cut) that computeCostSummary already used for the
   * dollar cost — so the displayed "why" breakdown and the cycle time driving
   * the total always agree. There is deliberately no fallback branch: a
   * caller passing laserParams with dataFound=false (or omitting it) means
   * the real lookup did not resolve, and this must show that honestly (0,
   * matching the process line's own $0/gap state) rather than compute a
   * plausible-looking sub-time from a generic, power-blind thickness table.
   * Confirmed live bug this replaced: a caller passed the resolver's zeroed
   * placeholder object (cuttingSpeedMPerMin: 0, dataFound: false — e.g. for
   * "Quattro", whose real laser power is unverified) straight through; the
   * old `if (laserParams)` truthy-check treated that placeholder as resolved
   * data and divided cutLengthMm by a speed of 0, producing Infinity/NaN
   * silently rendered as "0.0 min" — looking like a fast, real result
   * instead of the missing-data gap it actually was.
   */
  private buildLaserFeatureBreakdown(
    cutLengthMm: number,
    pierceCount: number,
    laserParams?: LaserCutParams | null,
  ): FeatureOp[] {
    const resolved = !!laserParams?.dataFound;
    const result: FeatureOp[] = [];
    if (cutLengthMm > 0) {
      const cuttingTimeSec = resolved ? (cutLengthMm / (laserParams!.cuttingSpeedMPerMin * 1000)) * 60 : 0;
      result.push({ name: `Cut path ${(cutLengthMm / 1000).toFixed(2)}m`, timeSec: Math.round(cuttingTimeSec * 10) / 10, featureType: 'laser_cut', count: 1 });
    }
    if (pierceCount > 0) {
      const pierceSec = resolved ? laserParams!.pierceTimeMin * 60 * pierceCount : 0;
      result.push({ name: `Pierces ×${pierceCount}`, timeSec: Math.round(pierceSec * 10) / 10, featureType: 'pierce', count: pierceCount });
    }
    return result;
  }

  /**
   * Build Press Brake feature breakdown from bend count and radii.
   *
   * Uses the same resolved per-bend stroke time (strokePerBendSec, from
   * sm_lookup_manual_stroke) that computeCostSummary already used for the dollar
   * cost — so the displayed "why" breakdown and the cycle time driving the total
   * always agree. Deliberately no fallback branch: strokePerBendSec is null
   * exactly when the real lookup didn't resolve (the caller already gates on
   * smStrokeResult.dataFound), and this must show that honestly (0, matching
   * the process line's own $0/gap state) rather than compute a plausible-
   * looking per-bend time from a generic, unvalidated thickness table.
   *
   * Includes the per-part load/unload handling time as its own line — cost-
   * engine.ts's pressBrakeMin total is stroke time + handlingTimeMin*60, so
   * without this the sum of the visible rows fell short of the displayed
   * total cycle time by exactly the handling time, looking like the numbers
   * didn't add up (they did; the breakdown just hid one real component).
   */
  private buildPressBrakeFeatureBreakdown(
    bendCount: number,
    bendRadii: number[],
    strokePerBendSec?: number | null,
    handlingTimeMin?: number | null,
  ): FeatureOp[] {
    if (bendCount <= 0) return [];
    const secPerBend = strokePerBendSec ?? 0;

    const bendRows: FeatureOp[] = bendRadii.length === 0
      ? [{ name: `Bends ×${bendCount}`, timeSec: Math.round(bendCount * secPerBend), featureType: 'bend', count: bendCount }]
      : (() => {
          // Group by radius (0.5mm buckets)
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

  /**
   * Deburring feature breakdown: the burr edge at the selected machine's own
   * time per mm — the same rate resolveDeburrCalc prices the line with, so the
   * breakdown and the cycle time always agree.
   */
  private buildDeburrFeatureBreakdown(deburr: MHRRateInput): FeatureOp[] {
    const req = deburr.selection?.requirement;
    const cand = deburr.selection?.balanced?.candidate;
    if (req?.kind !== 'deburr' || !cand) return [];
    const rate = deburrSecPerMm(cand, req);
    if (!rate) return [];
    return [{
      name: `Burr edge ${(req.burrEdgeLengthMm / 1000).toFixed(2)} m × ${rate.secPerMm.toPrecision(3)} s/mm (${cand.machineName})`,
      timeSec: Math.round(req.burrEdgeLengthMm * rate.secPerMm),
      featureType: 'deburr_edge',
      count: 1,
    }];
  }

  // Build PEM Insertion feature breakdown from the resolved sm_lookup_pem_hardware
  // matches per hole-diameter group — same match data smPemCount/smPemTotalSecSum
  // above are already built from, just surfaced as named rows instead of only a
  // summed total. This is what lets the standalone Calculator dialog (opened via
  // the cycle-time icon on a saved PEM Insertion line) pre-fill "Insertion Cycle
  // Time" / "No. of Insertions" from the real match instead of the calculator
  // schema's blank/"1" placeholder — see ProcessCostDialog.tsx's featureBreakdown
  // read for the precedent (Inspection calculator does the same from its own
  // per-feature-type rows).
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

  /**
   * Build Tapping feature breakdown from resolved thread groups, using the
   * exact same computeTapCycleSec() physics that computeCostSummary already
   * used for the dollar cost — so the displayed breakdown and the cycle time
   * driving the total always agree. One row per thread-size group (naming the
   * real detected size/qty/depth so it's clear why the operation exists), plus
   * a single operation-level Unload row. depth is labelled "(assumed)" when no
   * real depth was extracted (drawing-OCR'd threads never carry depth).
   */
  private buildTappingFeatureBreakdown(
    threads: Array<{ size: string; count: number; pitchMm?: number; depthMm?: number; isThrough?: boolean }>,
    sheetThicknessMm: number,
    materialGrade: string | null,
  ): FeatureOp[] {
    if (threads.length === 0) return [];
    // A sheet is tapped through its thickness; a hole in solid stock, for its thread engagement (tapEngagementDepthMm).
    const fallbackDepthMm = sheetThicknessMm > 0 ? sheetThicknessMm : null;
    const result: FeatureOp[] = [];
    for (const t of threads) {
      const b = computeTapCycleSec(t.size, t.count, t.pitchMm, t.depthMm, fallbackDepthMm, materialGrade);
      const pitchLabel = b.pitchMm ? `×${b.pitchMm}` : '';
      const depthLabel = `${b.depthMm}mm${b.depthIsAssumed ? ' assumed' : ''}`;
      const throughLabel = t.isThrough === true ? ', thru' : t.isThrough === false ? ', blind' : '';
      result.push({
        name: `${t.size}${pitchLabel} ×${t.count} (depth ${depthLabel}${throughLabel}, ${b.materialFamily} @ ${b.surfaceSpeedMMin}m/min)`,
        timeSec: Math.round(b.perHoleSec * t.count),
        featureType: 'tap',
        count: t.count,
      });
    }
    // Tool change is charged once per distinct thread-size group inside
    // computeTapCycleSec()'s totalSec but not inside perHoleSec — surface it
    // as its own row per group so the breakdown sums to the real total.
    for (const t of threads) {
      const b = computeTapCycleSec(t.size, t.count, t.pitchMm, t.depthMm, fallbackDepthMm, materialGrade);
      result.push({
        name: `${t.size} tool change`,
        timeSec: Math.round(b.toolChangeSec),
        featureType: 'tap_tool_change',
        count: 1,
      });
    }
    result.push({ name: 'Unload', timeSec: Math.round(TAP_UNLOAD_SEC), featureType: 'tap_unload', count: 1 });
    return result;
  }

  /**
   * Deslag / deburr cycle time for the machine selected on the deburr line:
   * burr edge length (the cut length) x that machine's own time per mm
   * (DeburrRequirement / deburrSecPerMm — the rule the selector ranked with).
   * No selected machine or no rate on file -> a reported gap, never a default.
   */
  private async resolveDeburrCalc(accessToken: string, deburr: MHRRateInput): Promise<ManufacturingPhysicsResult> {
    const req = deburr.selection?.requirement;
    const cand = deburr.selection?.balanced?.candidate;
    if (req?.kind !== 'deburr' || !cand?.machineId) return this.emptyPhysicsResult(['Total Time']);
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
        'Burr Edge Length': 'CAD feature extraction — cut edge length (the burr sits on the cut edge)',
        'Deburr Time Per mm': rate?.source ?? `no deburr time rate on file for "${cand.machineName}"`,
      },
      ...(rate && deburrTimeRef(cand, req.manualDeburr) ? { seedRefs: { 'Deburr Time Per mm': deburrTimeRef(cand, req.manualDeburr)! } } : {}),
    });
  }

  /**
   * The part's quote: its family route (computeCostSummary) plus the shared
   * secondary operations (heat / surface / other) selected for it.
   */
  /**
   * A plain molded part's press and cavities (user decision 2026-11-25): the engine prices every reference cavity layout on every real press
   * at the location that holds one cavity of the part, and keeps the lowest cost per part (piece cost plus the mold over annual volume x
   * production life; costMoldOnPresses). A press the user picked stays the only press. With no real press, the selected press is used as
   * before. The press costed leads the line's machine selection.
   */
  private async moldOnPresses(a: {
    imInput: InjectionMoldingCostInput;
    selection: MachineSelectionResult | undefined;
    item: BOMItemResponseDto;
    grade: string | null;
    material: Parameters<typeof injectionPressRequirements>[0]['material'];
    reference: PlasticReference | null;
    location: string;
    accessToken: string;
  }): Promise<{ result: ReturnType<typeof computeInjectionMoldedCostSummary>; costedInput: InjectionMoldingCostInput; selection: MachineSelectionResult | undefined }> {
    const { imInput, selection } = a;
    const usdToLocal = imInput.usdToLocal ?? 1;
    const asSelected = (): MoldingPress => ({
      mhrRate: imInput.mhrRate, machineClampTonnes: imInput.machineClampTonnes ?? null, machineShotCapacityG: imInput.machineShotCapacityG ?? null,
      tieBarXMm: selection?.balanced.candidate.capability.tieBarXMm ?? null, tieBarYMm: selection?.balanced.candidate.capability.tieBarYMm ?? null,
      pressTiming: imInput.pressTiming ?? null, goodPartYield: imInput.goodPartYield ?? null,
    });
    let candidates: MachineCandidate[] = [];
    if (a.reference && !selection?.overridden) {
      const client = this.databaseService.getClient(a.accessToken);
      const req = injectionPressRequirements({ item: a.item, grade: a.grade, material: a.material, reference: a.reference });
      candidates = (await fetchMachinePool(client, a.location))
        .filter((c) => c.machineClass === 'injection_molding' && c.machineId && c.capability.maxTonnage != null && c.capability.shotCapacityGrams != null)
        .filter((c) => evaluateIMCandidate(c, req).capable);
    }
    if (candidates.length === 0) {
      const press = asSelected();
      const out = costMoldOnPresses(imInput, [press]);
      return { result: out.result, costedInput: moldingInputOn(imInput, press, out.result.injectionMolding?.cavityCount), selection };
    }
    const records = await this.plasticReferenceService.getPressRecords(this.databaseService.getClient(a.accessToken), candidates.map((c) => c.machineId!));
    const presses = candidates.map((c) => moldingPressOf(c, records, usdToLocal));
    const out = costMoldOnPresses(imInput, presses);
    const chosen = candidates[out.press]!;
    const im = out.result.injectionMolding;
    const reason = im?.cavityConstrainedBy === 'lowest_cost'
      ? `Costed here: ${im.cavityCount} cavit${im.cavityCount === 1 ? 'y' : 'ies'} on this press is the lowest cost per part, mold included`
      : 'Costed here: the lowest cost per part among the presses that hold the mold';
    return {
      result: out.result,
      costedInput: moldingInputOn(imInput, presses[out.press]!, out.result.injectionMolding?.cavityCount),
      selection: selection ? selectionCostedOn(selection, chosen, reason, usdToLocal) : selection,
    };
  }

  /** The other molding process (Structural Foam, Compression, Reaction Injection) the part's active saved rows were applied from, or null (injection tiers and every other case). */
  private async appliedOtherMoldingRouteId(id: string, accessToken: string): Promise<OtherMoldingRouteId | null> {
    const { data, error } = await this.databaseService.getClient(accessToken).from('process_cost_records').select('notes').eq('bom_item_id', id).eq('is_active', true);
    if (error) return null;
    return appliedOtherMoldingRouteId(((data ?? []) as Array<{ notes: string | null }>).map((r) => r.notes));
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
    const dto = await this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears);
    const item = await this.items.findOne(id, userId, accessToken);
    const location = dto.resolvedInputs.location ?? requestedLocation;
    const sec = await this.resolveSecondaryOperations(item, location, dto.resolvedInputs.batchSize, accessToken, dto.toUsdRate ?? 1);
    const summary = appendLines(dto, sec.lines);
    // A molded part number's first article inspection (its dimensional inspection): a one-off on the CMM, with the tooling, not in the piece cost.
    const fai = dto.family === 'plastic_molded' && sec.firstArticle
      ? { firstArticleInspection: firstArticleSummary(sec.firstArticle, dto.resolvedInputs.annualVolume, dto.resolvedInputs.productionLifeYears) }
      : {};
    return {
      ...summary, ...fai, ...(await this.realSustainability(summary, location, accessToken)), secondaryOperations: sec.dto,
      // A part costed from its drawing also says what its measurement left out: machining that is not in the cost.
      costGaps: [...costGapsOf(summary), ...[unmeasuredFeaturesGap((item.featureGraph as { summary?: Record<string, unknown> } | null | undefined)?.summary?.['drawingMeasure'])].filter((gap): gap is string => gap !== null)],
    };
  }

  /**
   * The sustainability panel from real factors (sustainability.ts), over every line the summary prices (secondary operations included):
   * the location's grid, the material class's embodied carbon (sustainability-factors.constants.ts, published sources) and each line's own
   * machine power (mhr_records.machine_power_kw). The engines' weights, scrap and waste are kept. Before this the panel used India's grid
   * for every location, 2 kg CO2e/kg for any grade not spelt as a short code (aluminium included), and 4 kW for any class not in a table.
   */
  private async realSustainability(summary: { sustainability?: SustainabilitySummaryDto; processLines: ProcessLineCost[]; materialGrade: string; family: string; resolvedInputs: { batchSize: number } }, location: string, accessToken: string) {
    if (!summary.sustainability) return {};
    const pool = await fetchMachinePool(this.databaseService.getClient(accessToken), location);
    const power = new Map(pool.map((c) => [`${c.machineClass}|${c.machineName}`, c.machinePowerKw]));
    return {
      sustainability: applySustainabilityFactors(summary.sustainability, summary.processLines, {
        grid: gridCarbonFactor(location),
        material: materialCarbonFactor(summary.materialGrade),
        machinePowerKw: (l) => power.get(`${l.machineClass}|${l.machineName ?? ''}`) ?? null,
        stock: stockOf(summary.family),
        batchSize: summary.resolvedInputs.batchSize,
      }),
    };
  }

  /** The design-for-casting checks of a sand-cast item's casting analysis. */
  async getSandDfm(id: string, userId: string, accessToken: string) {
    const item = await this.items.findOne(id, userId, accessToken);
    const grade = ((item as any).materialGrade ?? (item as any).material ?? null) as string | null;
    return this.sandCostService.dfm({
      bomItemId: id, sourcePath: castingSourcePath({ file_3d_path: (item as any).file3dPath ?? (item as any).file_3d_path, file_step_path: (item as any).fileStepPath ?? (item as any).file_step_path }), grade,
      client: this.databaseService.getUserClient(accessToken), accessToken,
    });
  }

  /**
   * A summary with no price: the part cannot be costed yet and `missingInputs` says what is missing. Every money field is 0 and in USD
   * (nothing to convert, so no FX lookup).
   */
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
      materialCost: 0, materialGrade: '', grossWeightKg: 0,
      materialCostPerKg: 0, materialSource: 'default' as const,
      processLines: [], totalProcessCost: 0, totalCost: 0,
      cycleTimes: { laserMin: 0, pressBrakeMin: 0, tappingMin: 0, deburrMin: 0, totalMin: 0 },
      batchSize, family,
      warnings,
      ratesSource: 'none',
      currency: 'USD', currencySymbol: '$', toUsdRate: 1,
      sustainability: {
        netWeightKg: 0, scrapKg: 0, wasteCostInr: 0, materialUtilizationPct: 0,
        materialCo2Kg: 0, materialCo2PerKg: 0, materialCo2Source: 'default' as const,
        processCo2Breakdown: [], totalProcessEnergyKwh: 0, totalProcessCo2Kg: 0,
        totalCo2Kg: 0, co2PerKgPart: 0, co2Contributors: [], recyclabilityPct: 0,
        sustainabilityScore: 0,
        scoreBreakdown: { materialEfficiency: 0, carbonIntensity: 0, recyclability: 0, processEnergy: 0 },
        opportunities: [], factorsSource: 'default',
      },
    } as unknown as CostSummaryResponseDto;
  }

  /**
   * Runs one costing of a part in the region its scenario names (scenario_overrides.costRegion, cost-region.ts): the machine and labour rates
   * the costing reads are then that region's. A part that names none, the default region, an unknown name, or a costing asked for another
   * location than the region's: the stored rates, as before.
   */
  private async inCostRegion<T>(id: string, accessToken: string, requestedLocation: string | undefined, fn: () => Promise<T>): Promise<T> {
    const client = this.databaseService.getClient(accessToken);
    // Read for every costing, never from the request cache: an apply writes the scenario and costs the part in one request.
    const { data } = await client.from('bom_items').select('scenario_overrides').eq('id', id).maybeSingle();
    const scenario = (data as { scenario_overrides?: Record<string, unknown> | null } | null)?.scenario_overrides ?? null;
    // A what-if asks for a region of its own (runAskingCostRegion): it stands in for the one the scenario names.
    const whatIf = askedCostRegion();
    const named = whatIf ? whatIf.region : namedCostRegion(scenario);
    if (!named) return fn();
    // The location the costing resolves: the one asked for, else the scenario's (costing-inputs.ts).
    const savedLocation = typeof scenario?.['location'] === 'string' ? scenario['location'] : null;
    const location = requestedLocation || savedLocation;
    if (!location) return fn();
    return runWithCostRegion(regionToCostIn(location, named, await loadCostRegions(client, location)), fn);
  }

  /**
   * The family route's quote, before the shared secondary operations. One costing is one scope: what it resolves of its material holds
   * for all of it, whoever called (a request has a scope already; a job outside a request gets its own).
   */
  private computeCostSummary(...args: Parameters<BomItemCostingService['computeCostSummaryInScope']>): Promise<CostSummaryResponseDto> {
    return runWithRequestCache(() => this.inCostRegion(args[0], args[2], args[4], () => this.computeCostSummaryInScope(...args)));
  }

  private async computeCostSummaryInScope(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    /** Price the part on this process (route comparison): a die-casting process, or a forging route (forging-route.ts FORGING_ROUTES); else the scenario choice / cheapest feasible. */
    forceDieCastingProcess?: string,
    /** Die casting: filled with the process lines in the factory local currency, before the display conversion (apply-route persists these). */
    localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
    /** Price the part as this family (a Casting part is priced as each casting family); else the family the part resolves to. */
    forceFamily?: string,
    /** 2-Model Machining with no blank model: the part priced as its own blank (two-model/derived-blank.ts). The casting adds its machining
     *  allowance metal, and reports it and the faces it holds as cast here. */
    derivedBlank?: DerivedBlankOut,
  ): Promise<CostSummaryResponseDto> {
    const item = await this.items.findOne(id, userId, accessToken);
    // The generic Casting process: priced by every casting process, the cheapest fully costed one quoted (casting-process-choice.ts).
    // Where the deployment does not cost Casting, the part falls through to the family resolution below, which says so.
    if (!forceFamily && isCastingChoice(item) && this.materialResolutionService.costsProcessGroup(CASTING_PROCESS_GROUP)) {
      const { chosen, note, local } = await this.priceCastingFamilies(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, forceDieCastingProcess);
      if (localLinesOut) Object.assign(localLinesOut, local);
      return { ...chosen, warnings: [note, ...chosen.warnings] };
    }

    // ── Canonical costing inputs ──────────────────────────────────────────────
    // Resolved ONCE, here, from the request + the persisted scenario + the
    // bom_items row. Everything below reads these; nothing downstream applies a
    // fallback of its own. See costing-inputs.ts for the priority chain and the
    // single home of every default.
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

    const sheetThicknessMm = resolveEffectiveSheetThicknessMm(item.scenarioOverrides, summary.sheetThicknessMm, item.sheetThicknessMm ?? 0);

    // Costing/pricing material grade: the engineer's own explicit selection
    // ONLY (via the Material Grade Browse/combobox picker) — never the
    // drawing title block or any other CAD/drawing-derived text.
    //
    // Root cause fixed 2026-09-18: this used to read "Drawing analysis
    // material always wins — auto-fill material (from geometry heuristics)
    // is a fallback only," and unconditionally let the drawing's raw
    // title-block text (often generic, e.g. "ALUMINIUM" with no alloy
    // number, and never confirmed by anyone) silently outrank — and price
    // against — whatever the engineer had actually selected (e.g.
    // "Aluminum, ANSI 6061", a real exact raw_materials row). A guessed or
    // extracted material must never silently drive a quote; auto-fill.service.ts
    // already applies this same rule for geometry-heuristic guesses (it
    // writes an empty materialGrade suggestion — "the engineer picks the
    // material" — precisely so nothing unconfirmed reaches costing). Drawing
    // text remains a visible SUGGESTION only (Material Grade section's
    // "DRAWING" badge + Apply button) — applying it is itself an explicit
    // selection and lands here the same way any other pick does.
    const itemGrade = item.materialGrade ?? (item as any).material ?? null;

    // ── Assembly ────────────────────────────────────────────────────────────
    // An assembly's own work: its BOM children loaded and joined (costing/assembly). It has no material or model of its own, so it is priced
    // before the material gate; each child's own cost is added to it by the BOM roll-up, never here.
    const ownWorkFamily = this.materialResolutionService.familyToPrice(forceFamily, this.resolveEffectiveFamily({ item, fg, grade: itemGrade, sheetThicknessMm })).family;
    if (ownWorkFamily === ASSEMBLY_FAMILY) {
      return this.assemblyCostSummary(item, costingInputs, location, accessToken, forceDieCastingProcess, localLinesOut);
    }
    // ── Part Assembly ───────────────────────────────────────────────────────
    // A weldment's welding (costing/part-assembly): its components welded as the Cost Guide's weld table says. Like an assembly it is
    // priced before the material gate, and its components' own costs are the BOM roll-up's.
    if (ownWorkFamily === PART_ASSEMBLY_FAMILY) {
      return this.partAssemblyCostSummary(item, costingInputs, location, accessToken, forceDieCastingProcess, localLinesOut);
    }
    // ── PCB ─────────────────────────────────────────────────────────────────
    // A printed circuit board: measured from its board files and priced by costing/pcb. Its laminates come from its stack-up, not from a
    // material grade, so it too is priced before the material gate.
    if (ownWorkFamily === PCB_FAMILY) {
      return this.pcbCostSummary(item, costingInputs, location, accessToken, forceDieCastingProcess, localLinesOut);
    }

    // Scenario gate: refuse to cost without a material grade. Silently defaulting to
    // mild steel produces numbers the engineer might quote; a blocked state forces the
    // explicit Apply action and eliminates ambiguous estimates.
    if (!itemGrade) {
      // All money fields below are 0 (no material grade = no scenario to price
      // yet) — nothing to convert, so this response is USD/$ directly, no FX
      // lookup needed. (Once a grade is set, the priced path below normalizes
      // to the scenario's chosen currency, or USD by default — see
      // normalizeCostSummaryToCurrency — but there is nothing to display
      // differently here since every figure is 0 either way.)
      return this.unpricedSummary({ costingInputs, batchSize, family: 'unknown', missingInputs: ['materialGrade'], warnings: [] });
    }

    // ── Scenario-applied gate ────────────────────────────────────────────────
    // A resolvable grade is not an applied scenario. This endpoint priced a part
    // the moment a grade could be DERIVED — from the drawing title block, say —
    // and returned a complete quote (confirmed live: material $0.04, process
    // $16.30) for a scenario the engineer had never applied. The Cost Guide hid
    // those figures behind its own "no committed material record" rule, so the
    // API and the screen disagreed about whether the part had a price, and every
    // other consumer (cost report, Copilot, any future caller) saw the
    // speculative one.
    //
    // The scenario is applied when a raw material record is committed — exactly
    // the condition the Cost Guide already used, now decided in one place.
    // Geometry stays: cycle times, machine selection and warnings are real
    // regardless. Only money is withheld.
    const { data: committedMaterialRows, error: committedMaterialError } = await this.databaseService
      .getClient(accessToken)
      .from('raw_material_cost_records')
      .select('id')
      .eq('bom_item_id', id)
      .eq('is_active', true)
      .limit(1);
    if (committedMaterialError) {
      // Cannot tell whether a scenario is applied. Withhold rather than guess —
      // showing a price that may not be real is the failure being removed here.
      this.logger.warn(
        `raw_material_cost_records lookup failed for bom_item ${id} - costs withheld: ${committedMaterialError.message}`,
        'BOMItemsService',
      );
    }
    const scenarioApplied = (committedMaterialRows?.length ?? 0) > 0;

    // Override > material > geometry — one precedence chain for both costing
    // endpoints (see resolveEffectiveFamily).
    // The family this run prices: the forced one (a route comparison, a casting process of a Casting part), else the part's own; "not
    // costed" where the deployment does not cost it (material-resolution.service.ts).
    const familyResolution = this.materialResolutionService.familyToPrice(forceFamily, this.resolveEffectiveFamily({ item, fg, grade: itemGrade, sheetThicknessMm }));
    let family = familyResolution.family;
    // 2-Model Machining (user decision 2026-11-18): priced from the part's own model, its blank derived from it (two-model/derived-blank.ts).
    // A blank that cannot be derived or costed is a named gap, said once the rates are known; never priced from bar stock instead.
    let twoModelGap: string | null = null;
    if (family === TWO_MODEL_FAMILY) {
      const derived = await this.derivedTwoModelSummary(item, id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localLinesOut);
      if ('summary' in derived) return derived.summary;
      twoModelGap = derived.gap;
      family = isMachiningFamily(item.familyClassification) ? item.familyClassification! : 'milled';
    }
    // A family with no cost model is not priced as sheet metal (the path below) with zeros for its geometry: it says what is missing.
    if (!hasCostModel(family)) {
      return this.unpricedSummary({
        costingInputs, batchSize, family, missingInputs: ['partFamily'],
        warnings: [familyResolution.familySource === 'process' && familyResolution.warning
          ? familyResolution.warning
          : `No cost model for part family "${family}": press Apply Scenario (it extracts the CAD features first).`],
      });
    }

    // Volume and bounding box come from the CAD analysis. Without them a solid part's cost would be computed from zeros.
    if (item.file3dPath && family !== 'sheet_metal' && !hasMeasuredGeometry(item)) {
      return this.unpricedSummary({
        costingInputs, batchSize, family, missingInputs: ['geometry'],
        warnings: ['The part has no measured volume or bounding box: press Apply Scenario (it extracts the CAD features first).'],
      });
    }

    const cutLengthMm = (summary.cutLengthMm ?? item.cutLengthMm ?? 0) as number;
    const pierceCount = (summary.pierceCount ?? item.pierceCount ?? 0) as number;
    const geoBendCount = (summary.bendCount ?? item.bendCount ?? 0) as number;
    const measuredFlatAreaMm2 = (summary.flatPatternAreaMm2 ?? item.flatPatternAreaMm2 ?? 0) as number;
    // Fix 1: For CNC parts, prefer the feature recognizer's breakdown (through + blind holes)
    // over the raw cylinder count from manufacturing_features.holes.count which includes
    // all cylindrical faces (OD steps, groove IDs) — not just machined holes.
    const cncFeatureSummary = machiningFeatureCounts(fg?.machining_features);
    const holeCount = (
      cncFeatureSummary !== null && isMachiningFamily(family)
        ? cncFeatureSummary.drilledHoles
        : (summary.holeCount ?? item.holeCount ?? 0)
    ) as number;
    // Drawing analysis returns threads as [{ spec, count }] or [{ size, count }]: normalised to { size, count, pitchMm } (drawingThreadsOf).
    const drawingThreads = drawingThreadsOf(item.drawingIntelligence);
    // The threads every non-machining family taps (sheet metal after its holes are cut): the drawing's merged with the CAD's own tapped
    // holes (resolveThreads), so a part with no drawing callout is still tapped where its model is. A machining family merges them where
    // its engine input is built (resolveThreads), from its machining features.
    const threads = isMachiningFamily(family) ? drawingThreads : this.resolveThreads(drawingThreads, fg);

    // Reconcile bend count + blank area across CAD / drawing / route before costing
    const geo = family === 'sheet_metal'
      ? this.resolveSheetGeometryInputs({
          item, fg,
          geoBendCount,
          flatPatternAreaMm2: measuredFlatAreaMm2,
          sheetThicknessMm,
        })
      : null;
    const bendCount = geo?.bendCount ?? geoBendCount;
    const flatPatternAreaMm2 = geo?.flatPatternAreaMm2 ?? measuredFlatAreaMm2;

    // Does the 2D drawing describe the same part as the 3D CAD model? See
    // buildDrawingCadConsistency's own doc comment.
    const drawingCadConsistency = this.buildDrawingCadConsistency({
      item, fg, family, geoBendCount, drawingBendCount: geo?.drawingBendCount ?? null,
    });

    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];
    // One FX snapshot for this whole request — every conversion below (material,
    // each process line, at the final normalizeCostSummaryToCurrency call) uses
    // these exact rates, never a re-fetched/possibly-different one mid-request.
    // (Only used as the budget-rate fallback when no scenario FX snapshot
    // applies — see resolveDisplayCurrency.)
    const rates = await this.exchangeRateService.getSnapshot(accessToken, await this.items.organizationOfItem(id, accessToken));
    // Placeholder — the real, final currency/toUsdRate is set by
    // normalizeCostSummaryToCurrency right before each return below.
    const currencyMeta = { currency: locInfo.code, currencySymbol: locInfo.symbol, toUsdRate: 1 };

    const materialWarnings: string[] = [];
    if (familyResolution.warning) materialWarnings.push(familyResolution.warning);
    // Every real disagreement, in every branch's own warnings — the real
    // numbers, never a vague "mismatch" with nothing to act on.
    materialWarnings.push(...drawingCadConsistency.filter((m) => m.status === 'mismatch').map((m) => m.message));
    // The checks of the numbers the sheet-metal quote prices from (bend and hole counts, cut length: geometry-reconciliation.ts). A hydroformed
    // or roll formed part is priced from its own measurement instead, so they say nothing about its quote (and would name a press brake line it has not).
    if (family === 'sheet_metal' && !isHydroforming(item) && !isRollForming(item)) materialWarnings.push(...reconcileSheetGeometry(fg).map((f) => f.message));
    // The grade this process prices: the part's own, or, when the process prices only its own materials and the grade is not one of them,
    // its closest own material, said in the warnings (process-materials.ts). Every engine below prices this grade.
    const pricedGrade = await this.materialResolutionService.gradeForProcess(accessToken, itemGrade, family, processGroupOf(item));
    if (pricedGrade.note) materialWarnings.push(pricedGrade.note);
    const grade = pricedGrade.grade;
    // The whole resolved material is kept: a part whose applied route is another molding process is priced by that process's engine in the route comparison, from this row.
    // A machined part's material is priced on the form its stock model chose (stockMachiningPriceForm).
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
      materialCostPerKg, materialDensityKgM3, materialSource, utsMpa, shearStrengthMpa, utsSource, materialRecord,
      meltingTempC, moldTempC, ejectionTempC, specificHeatMeltJgC, thermalConductivityMeltWMK, densityOfMeltKgM3, materialType, stockForm, matlState, clampProperties,
    } = resolvedMaterial;
    // Real per-grade Injection Molding thermal properties (Phase 1
    // materials-data foundation, 2026-09-02) — same resolved material row as
    // materialCostPerKg/materialDensityKgM3 above, never a second lookup.
    // Harmless (unused) for every non-Injection-Molding-family quote.
    const realResinInputs = {
      meltingTempC, moldTempC, ejectionTempC, specificHeatMeltJgC, thermalConductivityMeltWMK, densityOfMeltKgM3,
    };

    const costOverrides = await this.overrides.fetchCostOverrides(id, accessToken, location);

    const physics = {
          requirements: await this.buildPartRequirements({
            family,
            grade,
            sheetThicknessMm,
            bendCount,
            flatPatternAreaMm2,
            flatLenMm: ((item as any).maxLength ?? (item as any).max_length ?? null) as number | null,
            flatWidMm: ((item as any).maxWidth ?? (item as any).max_width ?? null) as number | null,
            bboxXMm: (((item as any).maxLength ?? 0) as number),
            bboxYMm: (((item as any).maxWidth ?? 0) as number),
            bboxZMm: (((item as any).maxHeight ?? 0) as number),
            turnedGeometry: this.resolveTurnedGeometry(fg, {
              length: ((item as any).maxLength ?? 0) as number,
              width: ((item as any).maxWidth ?? 0) as number,
              height: ((item as any).maxHeight ?? 0) as number,
            }),
            weightKg: (((item as any).weight ?? 0) as number),
            machinedPiece: await this.machinedPieceOf(item, fg, family, location, materialDensityKgM3),
            bendLengthsMm: realBendLengthsMm(fg),
            utsMpa,
            materialClamp: clampProperties,
            materialMeltDensityKgM3: densityOfMeltKgM3,
            extrudedFlangeCount: fg?.summary?.extrudedFlangeCount ?? 0,
            burlDiameterMm: estimateBurlDiameterMm(threads, (fg?.summary?.holeDiameters ?? []) as number[]),
            cutLengthMm,
            punchHitPerimeterMm: largestPunchHitPerimeterMm(fg?.summary?.holeDiameters as number[] | undefined),
            materialShearStrengthMpa: shearStrengthMpa,
            location,
            accessToken,
          }),
          overrides: await this.overrides.fetchMachineOverrides(id, accessToken, location),
        };

    if (twoModelGap) {
      const gapSummary = { ...twoModelGapSummary(twoModelGap, { materialGrade: grade, batchSize, ratesSource: RATES_SOURCE_LABEL }), ...currencyMeta };
      // Its lines are what Apply writes (the gap as a No Cost Feature): handed over in the factory currency like every other family's.
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(gapSummary.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(gapSummary, rates, locInfo.code, item.scenarioOverrides),
        resolvedInputs: costingInputs,
      };
    }

    const mhrRates = await this.rates.resolveMHRRates(accessToken, location, physics, rates);

    // Audit trail — non-blocking; costing must never wait on or fail with it. A quote made only for comparison (the part as if it
    // had no blank) is not the part's quote: it leaves no trail.
    if (!this.quotedFromStock.getStore()) void this.writeSelectionSnapshots(id, accessToken, mhrRates, location);

    if (isMachiningFamily(family)) {

      const bbox = {
        length: ((item as any).maxLength ?? 0) as number,
        width:  ((item as any).maxWidth  ?? 0) as number,
        height: ((item as any).maxHeight ?? 0) as number,
      };
      // The part's stock by the stock model (costing/stock), on every route below: the stock bought per part as the material and, for a
      // Stock Machining part, the band saw. Null for a multi-spindle's part, whose bar is its own engine's.
      const stock = usesStockModel(item, family) ? await this.stockMachiningRoutes(item, fg, family as MachiningFamily, {
        location, accessToken, batchSize, usdToLocal: locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code), fx: rates,
        material: {
          name: materialRecord?.name ?? null, grade, densityKgM3: materialDensityKgM3, pricesPerKg: resolvedMaterial.stockFormPricesPerKg, priceBorrowedFrom: resolvedMaterial.stockFormPriceBorrowedFrom,
          record: materialRecord ? { id: materialRecord.id, name: materialRecord.name, densityColumn: materialRecord.columns.densityKgM3 } : null,
        },
      }) : null;
      // The milling engine prices no parting, so a mill's piece is sawn; a lathe's is cut off as its class says (a bar-fed lathe parts it off the bar).
      const stockCutOffFor = (cls: string): StockCutOff => (family === 'milled' ? 'saw' : stockCutOffOf(cls));

      // Fix 3 + 4: Feature-based cycle time from feature_graph_v2.
      // machinabilityRating from machining_features.material_machinability or raw_materials.
      const matClass = detectMaterialClass(grade);
      const machinabilityRating = (fg?.machining_features?.material_machinability ?? null) as number | null;
      const machinabilityFactor = machinabilityRating != null ? machinabilityRating / 75 : 1.0;

      // Normalize FGV2 once — auto-fill stores it at root-level (featureGraph.feature_graph_v2)
      // AND it is embedded inside machining_features. Resolve once and use the single variable
      // everywhere so every consumer is consistent and this fallback chain isn't duplicated.
      const normalizedFGV2 = fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2 ?? null;
      const fgv2Features = (normalizedFGV2?.features ?? null) as unknown[] | null;

      // Stage 2 pipeline log — confirms which storage path had the data
      this.logger.debug(
        `[fgv2] root=${fg?.feature_graph_v2 ? 'present' : 'null'} ` +
        `nested=${fg?.machining_features?.feature_graph_v2 ? 'present' : 'null'} ` +
        `features=${fgv2Features?.length ?? 'null'} ` +
        `cncKeys=${Object.keys(fg?.machining_features ?? {}).join(',')}`,
      );

      // Real, hardness-matched Counterbore/Chamfer/Deburr/Ream data
      // (MachiningLookupService — tblCounterboring/tblChamfering/
      // tblDeburring/tblReaming) resolved once per part, reused across
      // every candidate machine class below via baseCncInput's spread.
      const [chamferParams, deburrParams, gunDrillTable, deepBoreMaterials, cylindricalGrindingParams, internalGrindingParams, jigBoreTable, keywayBroach, wireEdmParams, workbook, roundingParams, surfaceGrindingParams, operationSizeRanges, capabilityRuleSet] = await Promise.all([
        this.machiningLookup.getChamferParams(matClass),
        this.machiningLookup.getDeburrParams(matClass),
        this.machiningLookup.getGunDrillingTable(),
        this.machiningLookup.getDeepBoreMaterials(),
        this.machiningLookup.getCylindricalGrindingParams(matClass),
        this.machiningLookup.getInternalGrindingParams(matClass),
        this.machiningLookup.getFinishBoringTable(),
        this.machiningLookup.getKeywayBroachReference(),
        this.machiningLookup.getWireEdmParams(matClass),
        this.machiningWorkbookInput(rates, locInfo.code, { accessToken, grade, family, location }),
        this.machiningLookup.getRoundingParams(matClass),
        this.machiningLookup.getSurfaceGrindingParams(matClass),
        this.machiningLookup.getOperationSizeRanges(),
        this.machiningLookup.getCapabilityRules(),
      ]);
      const machiningCalculators = await this.resolveMachiningCalculators(accessToken, id);
      // A milled part is milled from the sawn piece, whatever mill makes it: its plan mills away the stock around the part (and, for a
      // plate part under Perimeter Milling with Drop-off, cuts round its outline first). A turned part's routes here are lathes, which turn
      // the stock off.
      const featurePlan = await this.machiningFeaturePlan(
        item, fg, grade, accessToken, stock?.asSuppliedFaceIds, family === 'milled' ? stock?.input('saw').blankResult : undefined,
        family === 'milled' ? stock?.millOps : undefined,
      );
      materialWarnings.push(...featurePlan.warnings);
      const { deepHoleSplit, keywaySplit, wireEdmSplit, featureOps, latheMilling, liveTool, turnedGrooves, heatTreatment } = featurePlan;

      // Stage 4 pipeline log — confirms what the cost engine receives
      this.logger.debug(
        `[CNC cost] grade=${grade ?? 'null'} family=${family} stock=${stock?.input('saw').blankResult?.sizeLabel ?? 'none'} ` +
        `featureOps=${featureOps?.length ?? 'bbox-fallback'} threads=${JSON.stringify(threads)} ` +
        `surface=${surfaceCalloutOf(item) ?? 'none'}`,
      );

      // Surface treatment is a shared secondary operation (appendSecondaryOperations), not an engine line.
      const surfaceTreatmentDbRate = null;

      // Every class the part can be quoted on (primaryMachiningRates), and the stations its other lines run on.
      const primaryRateByClass = this.primaryMachiningRates(mhrRates);
      const cncMachineClassesForIdentity = [
        ...[...primaryRateByClass.values()].map((r) => r.machineClass),
        mhrRates.deburring.machineClass,
        mhrRates.inspection.machineClass,
        mhrRates.tapping.machineClass,
      ];
      const cncProcessIdentities = await this.rates.resolveProcessIdentities(accessToken, cncMachineClassesForIdentity, family);
      // Real, distinct operation names per machine class (Rough Turning,
      // Finish Turning, Drilling, Parting, Tapping, ...) — used to confirm
      // the CNC cost engine's own per-line operation labels against the
      // live process_taxonomy_operations catalog instead of trusting a
      // string literal in cost-machining-engine.ts to still match it.
      const realOperationCategories = await this.resolveMachiningOperationCategories(accessToken, cncMachineClassesForIdentity);

      // What the tolerance engine decided of the part's features, read once: it prices their finer operations and, having judged the finish, stands in for the engine's own trigger.
      const toleranceNeed = await this.featureToleranceService.getMachiningNeed(id, accessToken, undefined, family);
      const baseCncInput: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'> = {
        // Each mill's own CAM time is set per route below (camTimeFor).
        cam: null,
        camOnly: millingTimedByCam(item),
        fromDrawing: costedFromDrawing(item),
        volume: (item.volume ?? 0) as number,
        surfaceArea: (item.surfaceArea ?? 0) as number,
        maxLength: bbox.length,
        maxWidth:  bbox.width,
        maxHeight: bbox.height,
        holeCount,
        holeGroups: this.resolveMachiningHoleGroups(fg, summary),
        sharpEdgeLengthMm: (fg?.machining_features?.edges?.sharp_edge_length_mm ?? null) as number | null,
        sharpEdgeFaceIds: (fg?.machining_features?.edges?.sharp_edge_face_ids ?? null) as number[] | null,
        pocketCount: machiningFeatureCounts(fg?.machining_features)?.pockets ?? 0,
        materialGrade: grade,
        materialCostPerKg,
        materialDensityKgM3,
        materialSource,
        // A turned part's external threads are turned and its knurls rolled on its Rings, its other threads tapped
        // (resolveTurnedThreading, the route comparison's too); a milled part taps every thread.
        ...(isTurnedFamily(family) ? this.resolveTurnedThreading(item, fg) : { threads: this.resolveThreads(threads, fg) }),
        tightestToleranceMm: ((item as any).tightestToleranceMm ?? null) as number | null,
        gdtFeatureCount: resolveGdtCallouts(fg, item.drawingIntelligence).length,
        batchSize,
        family,
        finishedWeightKg: ((item as any).weight ?? 0) as number,
        // Real, Machining-specific manual_deburr rate preferred over the
        // generic (Sheet-Metal-sourced) deburring class when it's actually
        // on file for this location — see preferRealRate()'s own doc comment.
        deburrRate: preferRealRate(mhrRates.manualDeburr, mhrRates.deburring),
        inspectionRate: preferRealRate(mhrRates.machiningInspection, mhrRates.inspection), xrfRate: mhrRates.xrf,
        surfaceTreatment: null,
        surfaceTreatmentDbRate,
        // memory/Machining inspection (inspection-reference.ts): the reference values and the holes it inspects.
        inspectedFeatures: inspectedOccurrences(fg?.feature_graph_v2?.features as any),
        location,
        machinabilityRating: machinabilityRating ?? undefined,
        millingRemovalRateMm3PerMin: await this.machiningLookup.getMillingRemovalRate(detectMaterialClass(grade)),
        millingFinishing: await this.machiningLookup.getMillingFinishing(detectMaterialClass(grade)),
        rapidTransferDistanceFactor: await this.machiningRapidTransferFactor(),
        partSetup: await this.partSetupInput(await this.partSetupSides(fg, item, accessToken)),
        featureOps: featureOps,
        latheMilling,
        processIdentityByMachineClass: cncProcessIdentities,
        deburrLinearSpeedMmPerSec: deburrParams.dataFound ? deburrParams.linearSpeedMmPerSec : null,
        deburrMatch: deburrParams.dataFound ? deburrParams.match ?? null : null,
        machiningCalculators,
        workholderTable: await this.machiningLookup.getWorkholderTable(),
        workholding: await this.machiningWorkholdingInput(grade, fgv2Features, {
          item, fg, family, location, accessToken, rates, localCode: locInfo.code, mill: mhrRates.mill3ax, annualVolume, productionLifeYears,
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
        workbook,
        realOperationCategories,
      };

      // ── Multi-Spindle Machining ──────────────────────────────────────────────
      // A turned part made from bar on a CNC multi-spindle or twin-spindle turning center (costing/multi-spindle): its operations (the turning
      // engine's, on the part's bar) laid out over each machine's stations, priced on the 6-spindle, 8-spindle and twin-spindle routes, the
      // cheapest quoted unless the Cost Guide sets one. The bar is the scenario's stock form when a bar feeder takes it, else round bar.
      if (family === 'turned' && isMultiSpindle(item)) {
        const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
        const scenarioForm = resolveScenarioStockForm(item.scenarioOverrides);
        const barForm = BAR_FORM_OF_STOCK[scenarioForm ?? 'round_bar'];
        const barMaterial = barForm ? resolvedMaterial : await this.resolveMaterialForFamily({
          accessToken, grade, family, materialCol: locInfo.materialCol, rates, locCurrencyCode: locInfo.code, location, stockForm: 'round_bar', warnings: [],
        });
        const formNote = barForm ? null : `A multi-spindle is fed round, hex or square bar: the ${String(scenarioForm).replace(/_/g, ' ')} stock form is priced as round bar.`;
        const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
        const multiSpindle: MultiSpindleCostResult = this.multiSpindleCostService
          ? await this.multiSpindleCostService.price({
            client: this.databaseService.getClient(accessToken), accessToken, location,
            turning: baseCncInput,
            turningRate: mhrRates.simultaneousTurning,
            tappingRate: this.rates.inheritCncTappingRate(mhrRates.tapping, mhrRates.simultaneousTurning),
            liveHoles: liveTool.holes,
            form: barForm ?? 'round',
            material: {
              id: barMaterial.materialRecord?.id ?? null,
              name: barMaterial.materialRecord?.name ?? grade ?? 'the material',
              densityKgM3: barMaterial.materialDensityKgM3 > 0 ? barMaterial.materialDensityKgM3 : null,
              pricePerKgUsd: barMaterial.materialCostPerKg > 0 ? barMaterial.materialCostPerKg / usdToLocal : null,
              priceSource: `${barMaterial.materialRecord?.name ?? grade ?? 'the material'}: its ${(barForm ?? 'round')} bar price at ${location} (Raw Materials)`,
            },
            ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
            overrides: item.scenarioOverrides, batchSize, usdToLocal, costContext: zeroCtx,
          })
          : { quote: null, bar: null, part: null, missing: ['the multi-spindle cost service is not available'], warnings: [] };
        const msResult = {
          ...buildMultiSpindleCostSummary({
            multiSpindle, materialGrade: grade, materialCostPerKg: barMaterial.materialCostPerKg, materialSource: barMaterial.materialSource, batchSize,
            warnings: [...materialWarnings, ...(formNote ? [formNote] : [])], ratesSource: RATES_SOURCE_LABEL,
          }),
          ...currencyMeta,
          drawingCadConsistency,
        };
        this.overrides.applyCostOverrides(msResult, costOverrides);
        if (costOverrides.size > 0) msResult.costOverrides = Object.fromEntries(costOverrides);
        if (localLinesOut) {
          localLinesOut.lines = JSON.parse(JSON.stringify(msResult.processLines)) as ProcessLineCost[];
          localLinesOut.localCurrency = locInfo.code;
        }
        return { ...this.normalizeCostSummaryToCurrency(msResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
      }

      // Single source of truth with Route Comparison: every route the comparison prices for the part is priced here on the same machines
      // (primaryMachiningRates, milledRouteMachines), stated by the same facts (machiningRouteStanding) and chosen by the same rule
      // (quotedMachiningRoute): the Cost tab quotes the route the comparison recommends. Two prices for the same part is a P0 for quoting.
      const axisRequirement = await this.millClassNeed(item, fg, accessToken);
      const requiredClass = axisRequirement.required as MachineClassId | null;

      // Discovered from the database (real mhr_records rows joined through
      // process_taxonomy.machining_route_role), not a fixed 3-member array —
      // see machine-discovery.service.ts. A milled part's machines are the mills and the turning machines the operation catalog says
      // make its every feature, each with that verdict; a turned part's are the turning machines.
      const milledMachines = family === 'milled' ? await this.milledRouteMachines(fg, location, accessToken, primaryRateByClass) : null;
      const discoveredPrimaryClasses = milledMachines ? milledMachines.discoveredMills
        : await this.machineDiscoveryService.getEligibleClasses('primary_turning', location, accessToken);
      if (discoveredPrimaryClasses.length === 0) {
        throw new Error(
          `No primary ${family === 'milled' ? 'milling' : 'turning'} machine classes discovered for ` +
          `location "${location}" — process_taxonomy.machining_route_role (migration 780) and ` +
          'mhr_records.canonical_process_id (migration 781) must be run against the live database ' +
          'before Machining parts can be costed.',
        );
      }
      const candidateClasses: Array<{ cls: MachineClassId; rate: MHRRateInput; compatibility?: RouteCompatibility | null }> = milledMachines
        ? milledMachines.priced.map((m) => ({ cls: m.cls, rate: primaryRateByClass.get(m.cls)!, compatibility: m.compatibility }))
        : discoveredPrimaryClasses.filter((cls) => primaryRateByClass.has(cls)).map((cls) => ({ cls: cls as MachineClassId, rate: primaryRateByClass.get(cls)! }));

      const finer = await this.finerOperations({ id, accessToken, family, grade, mhrRates, batchSize, routeClasses: candidateClasses.map((c) => c.cls), need: toleranceNeed });
      // A mill whose axes cannot take every setup leaves those setups to the capable mill that makes them for the least (user decision
      // 2026-12-03), as the route comparison prices it. The pair is quoted here only once it is verified (composedRoute): the Cost tab
      // quotes the route the comparison recommends.
      const holdsThePart = (cls: MachineClassId, rate: MHRRateInput) => {
        const candidate = rate.selection?.balanced?.candidate;
        return checkMachiningCapability(cls, baseCncInput.maxLength, baseCncInput.maxWidth, baseCncInput.maxHeight, baseCncInput.finishedWeightKg, candidate?.capability, candidate?.capabilitySource).overallCapable
          && hasMachineRate(rate);
      };
      const transferClasses = family === 'milled'
        ? candidateClasses.filter(({ cls, rate }) => holdsThePart(cls, rate) && meetsRequiredMilledClass(cls, requiredClass)).map((c) => c.cls)
        : [];
      const { splits: setupSplits, unreachedFaces } = family === 'milled'
        ? await this.milledSetupSplits({
            item, fg, grade, accessToken, asSuppliedFaceIds: stock?.asSuppliedFaceIds, featureOps,
            classes: candidateClasses.map((c) => c.cls), canTransfer: transferClasses.length > 0,
          })
        : { splits: new Map<MachineClassId, MilledSetupSplit>(), unreachedFaces: 0 };
      const rateOfClass = (cls: MachineClassId) => candidateClasses.find((c) => c.cls === cls)!.rate;
      const cams = family === 'milled' && millingTimedByCam(item) ? await this.camTimeFor(id, accessToken, candidateClasses.map((c) => c.rate)) : null;
      // A turned part's lathe programs time its lathe lines on every lathe that turns it (latheCamTimeFor).
      // The mills its work off the turning axis can go to, after a lathe with no live tool (turnedWithMill), are timed too.
      const millsAfter = family !== 'milled' && (liveTool.holes.length > 0 || liveTool.milled.length > 0)
        ? await this.millsAfterALathe(location, accessToken, primaryRateByClass, baseCncInput) : [];
      const latheCams = family !== 'milled'
        ? await this.latheCamTimeFor(id, accessToken, [...candidateClasses.map((c) => c.rate), ...millsAfter.map((m) => m.rate)])
        : null;
      const costedRoutes = candidateClasses.map(({ cls, rate, compatibility }) => {
        const tappingRate = this.rates.inheritCncTappingRate(mhrRates.tapping, rate);
        const input: MachiningCostInput = {
          ...baseCncInput, ...(stock ? stock.input(stockCutOffFor(cls)) : {}), mhrRate: rate, tappingRate, cam: cams?.on(rate) ?? null,
          latheCam: latheCams?.on(rate) ?? null,
        };
        const engineCost =
          family === 'milled'
            ? computeMillingCostSummary(input, cls)
            : computeTurningCostSummary(input, cls);
        // The route's quote with the stock on it: the Band Saw line before the machining, the stock bought per part as the material.
        const alone = withFinerOperations(stock ? stock.apply(engineCost, stockCutOffFor(cls)) : engineCost, finer.price?.(rate), cls);
        // The same route with the setups it cannot take made on another mill, when that pair is verified.
        // Programs generated from the model are setups any mill runs (cam/generate.py): the mill makes the whole part by them, never split.
        const split = cams?.base?.source === 'generated' ? null : setupSplits.get(cls) ?? null;
        const allSetups = baseCncInput.partSetup?.setups ?? null;
        const offer = split
          ? this.transferOffer(
              { base: { ...baseCncInput, ...(stock ? stock.input('saw') : {}), cam: null }, classes: transferClasses, rateOf: rateOfClass, tapping: mhrRates.tapping },
              { ops: split.away, threads: [], setups: split.awaySetups, approaches: split.awayApproaches }, cls,
            )
          : null;
        const pair = split && offer ? (() => {
          const stays = computeMillingCostSummary({
            // The programs time the whole part on one machine: a route split over two mills is timed by its calculators.
            ...input, featureOps: split.stay, cam: null,
            ...(baseCncInput.partSetup && allSetups !== null ? { partSetup: { ...baseCncInput.partSetup, setups: Math.max(1, allSetups - split.awaySetups), approaches: split.stayApproaches } } : {}),
          }, cls);
          const made = this.composedRoute({
            cls, rate, ownCost: stock ? stock.apply(stays, stockCutOffFor(cls)) : stays, offer, awaySetups: split.awaySetups,
            ownSides: allSetups === null ? null : allSetups - split.awaySetups, allSetups, unreachedFaces,
            ownHolds: holdsThePart(cls, rate), awayHolds: holdsThePart(offer.cls, rateOfClass(offer.cls)), finer,
          });
          return made.findings.length === 0 ? { cost: made.cost, split, offer } : null;
        })() : null;
        const selectedCandidate = rate.selection?.balanced?.candidate;
        // A mill is checked for its envelope (its class is gated below). A lathe is checked as the route comparison checks
        // it (checkLatheCapability): its envelope, and the live tool the part's cross holes, keyways and slots need.
        const lathe = family === 'milled' ? null : checkLatheCapability(
          cls,
          { maxLength: baseCncInput.maxLength, maxWidth: baseCncInput.maxWidth, maxHeight: baseCncInput.maxHeight, weightKg: baseCncInput.finishedWeightKg, liveTool },
          { name: rate.machineName ?? this.humanizeMachineClass(cls), capability: selectedCandidate?.capability, capabilitySource: selectedCandidate?.capabilitySource },
        );
        // A lathe with no live tool, with the work off its axis made on a mill after it: quoted once that pair is verified, as the comparison offers it.
        const made = lathe && !lathe.hasTheLiveTool && latheCams && baseCncInput.partSetup ? this.turnedWithMill({
          cls, rate, input, mills: millsAfter, camOf: latheCams.onTwo, tapping: mhrRates.tapping, partSetup: baseCncInput.partSetup, liveTool,
          withStock: (quote) => (stock ? stock.apply(quote, stockCutOffFor(cls)) : quote), latheHolds: lathe.holdsThePart && hasMachineRate(rate), finer,
        }) : null;
        const withMill = made?.findings.length === 0 ? made : null;
        // A route names its machines with the setups each takes: the pair's two, or its one.
        // The machine's setups for the part: a mill's clampings, a lathe's chuckings.
        const cost: CostSummaryDto = pair?.cost ?? withMill?.cost ?? (alone.setupCount != null
          ? { ...alone, setupsByMachine: [{ machineClass: cls, label: this.humanizeMachineClass(cls), setups: alone.setupCount }] }
          : alone);
        const capability = lathe ?? checkMachiningCapability(
          cls, baseCncInput.maxLength, baseCncInput.maxWidth, baseCncInput.maxHeight,
          baseCncInput.finishedWeightKg,
          selectedCandidate?.capability, selectedCandidate?.capabilitySource,
        );
        // Root cause of a live $0.00 quote (2026-09-18): a machine class with
        // NO real mhr_records/benchmark rate on file (rate.source ===
        // 'no_db_rate', rate = 0 — see makeDefault()) still passed the
        // geometric/complexity capability gate, so a route that is cheapest
        // ONLY because its price is an artefact of missing data would win
        // the "lowest cost" pick and silently show as a
        // fully-priced $0 quote — the exact defect findRouteDataGaps'
        // own doc comment describes for missing physics data, just for a
        // missing RATE instead. A no_db_rate candidate is still costed and
        // returned (so its $0 lines and warnings are visible if a user picks
        // it manually) but never auto-recommended over a candidate that has
        // a real rate (hasMachineRate: the comparison's routes are held to it too).
        const hasRealRate = hasMachineRate(rate);
        // A verified pair makes the whole part: the class the features demand is met by the mill that takes the setups this one leaves.
        // A lathe with no live tool is capable with the mill that makes that work, as long as it holds the part itself.
        const capable =
          (withMill && lathe ? lathe.holdsThePart : capability.overallCapable) && hasRealRate &&
          (family !== 'milled' || pair !== null || meetsRequiredMilledClass(cls, requiredClass));
        const liveToolWarnings = withMill ? [this.offAxisOnAMill(cls, withMill.mill, liveTool)] : lathe?.liveToolWarnings ?? [];
        return { ...machiningRouteStanding(cls, cost, capable, compatibility), compatibility, cls, cost, hasRealRate, liveToolWarnings, pair };
      });

      const recommended = quotedMachiningRoute(costedRoutes);
      if (!recommended) throw new Error(`None of the ${family === 'milled' ? 'milling' : 'turning'} machine classes discovered for "${location}" (${discoveredPrimaryClasses.join(', ')}) is one the machining engines price.`);
      const cncResult = { ...recommended.cost, ...currencyMeta };
      // The stock of the quoted route: a bar-fed lathe's is the bar it parts the piece off, any other machine's the sawn piece.
      const quotedCutOff = stockCutOffFor(recommended.cls);
      const quotedBlank = stock?.input(quotedCutOff).blankResult;
      // A plate part's roughing techniques are stated on the quoted mill: the bulk each leaves round the part, and what the perimeter cut
      // costs at that mill's rate (the mill's own line prices it the same way).
      const quotedRate = candidateClasses.find((c) => c.cls === recommended.cls)?.rate;
      const roughingOnMill = family === 'milled' && featurePlan.stockAround && quotedRate ? {
        partMm3: featurePlan.stockAround.partMm3, featureRemovedMm3: featurePlan.stockAround.featureRemovedMm3,
        facedFraction: featurePlan.stockAround.pieceMm3 > 0 ? featurePlan.stockAround.facedMm3 / featurePlan.stockAround.pieceMm3 : 0,
        operationCost: (seconds: number) => millingOperationsCost(machiningCalculators, recommended.cls, [{ name: PERIMETER_MILLING, timeSec: seconds, source: 'stock' }], {
          mhrRate: quotedRate, location, partBoxLengthMm: bbox.length, rapidTransferDistanceFactor: baseCncInput.rapidTransferDistanceFactor ?? null,
        }),
      } : undefined;
      const stockBreakdown = stock ? stockMachiningBreakdown(stock.plan, quotedCutOff, batchSize, roughingOnMill) : undefined;
      if (stockBreakdown) cncResult.stockMachining = stockBreakdown;
      if (!recommended.isFeasible) {
        cncResult.warnings.push(
          !costedRoutes.some((r) => r.hasRealRate)
            ? 'No candidate machine class has a real MHR rate on file for this location — showing the least-incomplete option; add a machine rate to quote accurately.'
            : 'No costed route fully satisfies the part envelope/complexity — showing the closest option; review machine capability.',
        );
      } else if (recommended.compatibility?.status === 'incompatible') {
        // Every machine that can hold the part lacks an operation one of its features needs: the quote stands on the best there is, and says so.
        cncResult.warnings.push(catalogGapSummary(this.humanizeMachineClass(recommended.cls), BomItemCostingService.catalogFeatures(fg), recommended.compatibility.incompatibilities));
      }
      // What the quoted lathe's live tool cannot make, or that its live tooling is not on file: said here as on its route in the comparison.
      cncResult.warnings.push(...recommended.liveToolWarnings);
      cncResult.warnings.push(...materialWarnings);
      if (family === 'milled' && !requiredClass) cncResult.warnings.push(axisRequirement.reason);
      if (recommended.pair) {
        const { split, offer } = recommended.pair;
        cncResult.warnings.push(`${split.awaySetups} setup${split.awaySetups === 1 ? '' : 's'} the ${this.humanizeMachineClass(recommended.cls)} cannot take ${split.awaySetups === 1 ? 'is' : 'are'} made on the ${this.humanizeMachineClass(offer.cls)}, as its own operation with its own setup: this pair is the lowest-cost verified route.`);
      }
      cncResult.drawingCadConsistency = drawingCadConsistency;
      this.attachMachineSelections(cncResult.processLines, mhrRates);
      // Attach eMithran-style feature-level breakdown to the primary milling
      // process line. Was string-matching on the displayed process NAME
      // ('CNC Milling'/.includes('Milling')/.includes('Turning')) — broke the
      // moment that name became the real, class-specific process name
      // (e.g. "5 Axis Mill", which does not contain the substring "Milling").
      // Matching on the real resolved machineClass instead is strictly more
      // correct and no longer coupled to what label happens to be displayed.
      // The sequencer's ops are milling operations (Facing, Rough Milling,
      // Center Drilling, ...): they describe a milled route only. A turned
      // route's lines carry their own per-operation calculation trace, so a
      // milling breakdown is never attached to a lathe line.
      const recommendedIsMilling = getEnginesForFamily('milling').some((e) => e.machineClass === recommended.cls);
      if (featureOps && featureOps.length > 0 && recommendedIsMilling) {
        // Each operation under the line that times it (attachMilledFeatureBreakdown), as every milled route of the comparison has it.
        const breakdownOn = (cls: MachineClassId, ops: OperationLine[]) => {
          this.attachMilledFeatureBreakdown(cncResult.processLines, cls, ops, {
            rate: candidateClasses.find((c) => c.cls === cls)?.rate, location, calculators: machiningCalculators, realOperationCategories, warnings: cncResult.warnings,
          });
        };
        // A pair of mills: each mill's lines carry the operations it makes.
        breakdownOn(recommended.cls, recommended.pair ? recommended.pair.split.stay : featureOps);
        if (recommended.pair) breakdownOn(recommended.pair.offer.cls, recommended.pair.split.away);
      }
      // Each line of the quoted route says how many of its machine's setups its own features are reached in.
      this.attachLineSetups(cncResult.processLines, await this.lineSetupsContext(fg), cncResult.setupsByMachine, recommended.pair
        ? new Map([[recommended.cls as string, recommended.pair.split.stayApproaches], [recommended.pair.offer.cls as string, recommended.pair.split.awayApproaches]])
        : undefined);
      // Inherited tapping runs on the recommended route's machine — surface
      // THAT machine on the Tapping line's selector, not the class default.
      if (mhrRates.tapping.source !== 'mhr_database') {
        const primaryRate = candidateClasses.find((c) => c.cls === recommended.cls)?.rate;
        const tapSelection = this.synthesizeInheritedTappingSelection(primaryRate?.selection);
        for (const line of cncResult.processLines) {
          if (line.process === 'Tapping') line.machineSelection = tapSelection;
        }
      }
      this.rates.appendRateWarnings(cncResult, location);
      this.overrides.applyCostOverrides(cncResult, costOverrides);
      if (costOverrides.size > 0) cncResult.costOverrides = Object.fromEntries(costOverrides);
      // Root cause (confirmed live, 2026-09-18): the real stock FORM/SIZE
      // (round bar Ø, hex bar, etc.) is derived purely from real geometry
      // (bounding box / cross-section) — it does not need material density
      // at all. Gating the whole blankSpec on materialDensityKgM3 > 0 meant
      // a part whose material grade doesn't yet resolve to a real
      // raw_materials density (e.g. a generic "ALUMINIUM" family string
      // instead of a specific grade) showed NO stock section whatsoever,
      // not even the real, density-independent form/size — reported live
      // as "stock type is missing". Fixed: blankSpec is now populated
      // whenever real geometry exists; only the density-DEPENDENT fields
      // (gross weight, waste, utilization) are honestly zeroed and
      // disclosed when density hasn't resolved, rather than hiding the
      // whole real form/size.
      if (quotedBlank && quotedBlank.billetVolMm3 > 0) {
        const hasRealDensity = materialDensityKgM3 > 0;
        // The stock bought per part: the piece itself, or its share of a whole bar or plate when the stock model states one.
        const stockVolMm3 = quotedBlank.purchasedVolMm3 ?? quotedBlank.billetVolMm3;
        const blankGrossKg  = hasRealDensity ? stockVolMm3 / 1e9 * materialDensityKgM3 : 0;
        let blankNetKg = ((item as any).weight ?? 0) as number;
        // Root cause (confirmed live, 2026-09-19): bom_items.weight is written
        // 0 at CAD-import time (density unknown yet — see
        // auto-fill.service.ts's own "weight follows once a real material is
        // chosen" comment) and nothing ever backfilled it once a real grade
        // resolved a real density. update() now closes this for every FUTURE
        // material-grade commit (see its own doc comment), but an item whose
        // grade was already set before that fix landed still carries a stale
        // weight: 0 forever — Blank Stock showed "Net weight: 0.000 kg" next
        // to a real, nonzero Utilization % (blankResult.utilizationPct,
        // derived independently from real volume). Self-heal it here, the
        // same non-blocking-write-during-cost-summary pattern
        // writeSelectionSnapshots already uses just above: compute once from
        // the real part volume and the SAME resolved density already in
        // scope, use it immediately for THIS response, and persist so every
        // later read is correct without the user re-touching material grade.
        if (blankNetKg <= 0 && hasRealDensity) {
          const partVolMm3 = (item.volume ?? 0) as number;
          if (partVolMm3 > 0) {
            blankNetKg = Math.round((partVolMm3 / 1e9) * materialDensityKgM3 * 1000) / 1000;
            void this.databaseService.getClient(accessToken)
              .from('bom_items')
              .update({ weight: blankNetKg })
              .eq('id', item.id)
              .then(({ error }: { error: { message: string } | null }) => {
                if (error) this.logger.warn(`Failed to backfill weight for ${item.id}: ${error.message}`);
              });
          }
        }
        const blankWasteKg  = hasRealDensity ? Math.max(0, blankGrossKg - blankNetKg) : 0;
        const blankUtilPct  = hasRealDensity
          ? (quotedBlank.utilizationPct ?? (blankGrossKg > 0 ? (blankNetKg / blankGrossKg) * 100 : 0))
          : 0;
        const densityGapNote = hasRealDensity
          ? null
          : 'Material grade not matched to a specific raw_materials density — gross weight/utilization not shown until a real grade is picked.';
        const formNote = quotedBlank.requestedFormUnavailable?.reason ?? null;
        cncResult.blankSpec = {
          form:           quotedBlank.form as BlankSpecDto['form'],
          sizeLabel:      quotedBlank.sizeLabel,
          grossWeightKg:  Math.round(blankGrossKg * 1000) / 1000,
          netWeightKg:    Math.round(blankNetKg * 1000) / 1000,
          utilizationPct: Math.round(blankUtilPct * 10) / 10,
          wasteKg:        Math.round(blankWasteKg * 1000) / 1000,
          wasteCost:      r2(blankWasteKg * materialCostPerKg),
          stockVolumeMm3: Math.round(stockVolMm3),
          ...(hasRealDensity ? { densityKgM3: materialDensityKgM3 } : {}),
          ...((formNote || densityGapNote)
            ? { stockFormOverrideNote: [formNote, densityGapNote].filter(Boolean).join(' ') }
            : {}),
        };
      }
      return {
        ...this.normalizeCostSummaryToCurrency(
          cncResult,
          rates, locInfo.code, item.scenarioOverrides),
        resolvedInputs: costingInputs,
      };
    }

    // ── Composites ──────────────────────────────────────────────────────────
    // The laminate measured on its tool (cad-engine composites/feature_extractor.py, via auto-fill's compositeLaminate) and memory/Composites
    // price every layup route (composites-route.ts): hand layup, tape layup, fiber placement, each with its tool clean, mold preparation, ply
    // cutting, bagging, autoclave cure and bench work.
    if (family === 'composite') {
      const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
      const composites = this.compositesCostService
        ? await this.compositesCostService.price({
          client: this.databaseService.getClient(accessToken), accessToken, location, grade,
          laminate: (summary.compositeLaminate ?? null) as CompositeLaminateSummary | null,
          ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
          overrides: item.scenarioOverrides, batchSize, usdToLocal, costContext: zeroCtx,
        })
        : { route: null, routes: [], gaps: [], note: null, missing: ['the composites cost service is not available'], warnings: [] };
      const compositesResult = {
        ...buildCompositesCostSummary({
          composites, materialGrade: grade, materialCostPerKg, materialSource, batchSize, warnings: [...materialWarnings], ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(compositesResult, costOverrides);
      if (costOverrides.size > 0) compositesResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(compositesResult.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return { ...this.normalizeCostSummaryToCurrency(compositesResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
    }

    // ── Additive Manufacturing and Rapid Prototyping ────────────────────────
    // The build measured by the cad-engine (additive/feature_extractor.py, via auto-fill's additiveBuild: each build direction's height,
    // footprint, overhang and supports, and the holes and voids cleaning clears) priced in the part's domain (additive-domain.ts): memory/
    // Additive Manufacturing (metal sintering, laser sintering, material jetting, stereolithography) or, when its Process is Rapid
    // Prototyping, memory/Rapid prototyping (laser sintering, 3D printing, stereolithography), each route with its post steps, on the
    // machines that build the material.
    if (family === 'additive') {
      const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
      const domain = additiveDomainOf(processGroupOf(item));
      const additive = this.additiveCostService
        ? await this.additiveCostService.price({
          domain, client: this.databaseService.getClient(accessToken), accessToken, location, grade,
          build: (summary.additiveBuild ?? null) as AdditiveBuildSummary | null,
          ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
          overrides: item.scenarioOverrides, batchSize, usdToLocal, costContext: zeroCtx,
        })
        : { domain, route: null, routes: [], gaps: [], note: null, missing: ['the additive cost service is not available'], warnings: [] };
      const additiveResult = {
        ...buildAdditiveCostSummary({
          additive, materialGrade: grade, materialCostPerKg, materialSource, batchSize, warnings: [...materialWarnings], ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(additiveResult, costOverrides);
      if (costOverrides.size > 0) additiveResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(additiveResult.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return { ...this.normalizeCostSummaryToCurrency(additiveResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
    }

    // ── Bar and Tube Fabrication ───────────────────────────────────────────────
    // The stock measured by the cad-engine (bar_tube/feature_extractor.py, via auto-fill's barTubeGeometry: section, developed length, bends,
    // openings, end cuts and forms) and memory/Bar and tube fab price both routes (bar-tube-route.ts): saw and punch, and tube laser.
    if (family === 'bar_tube') {
      const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
      const barTube = this.barTubeCostService
        ? await this.barTubeCostService.price({
          client: this.databaseService.getClient(accessToken), accessToken, location, grade,
          geometry: (summary.barTubeGeometry ?? null) as BarTubeGeometrySummary | null,
          envelope: { sidesMm: [item.maxLength ?? 0, item.maxWidth ?? 0, item.maxHeight ?? 0], volumeMm3: item.volume ?? null },
          amortizationParts: annualVolume && productionLifeYears ? annualVolume * productionLifeYears : null,
          ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
          overrides: item.scenarioOverrides, batchSize, usdToLocal, costContext: zeroCtx,
        })
        : { route: null, routes: [], gaps: [], part: null, note: null, missing: ['the bar and tube cost service is not available'], warnings: [] };
      const barTubeResult = {
        ...buildBarTubeCostSummary({
          barTube, materialGrade: grade, materialCostPerKg, materialSource, batchSize, warnings: [...materialWarnings], ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(barTubeResult, costOverrides);
      if (costOverrides.size > 0) barTubeResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(barTubeResult.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return { ...this.normalizeCostSummaryToCurrency(barTubeResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
    }

    // ── Roto & Blow Molding ───────────────────────────────────────────────────
    // The shell measured by the cad-engine (roto_blow/feature_extractor.py, via auto-fill's rotoBlowGeometry: wall, inside, spout, parting line,
    // envelope, holes and voids) and memory/Roto & blow molding price both routes (roto-blow-route.ts): extrusion blow molding and rotational
    // molding, each with the operations its features take, on the machines that make the part; the molds are tooling.
    if (family === 'roto_blow') {
      const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
      const rotoBlow = this.rotoBlowCostService
        ? await this.rotoBlowCostService.price({
          client: this.databaseService.getClient(accessToken), accessToken, location, grade,
          geometry: (summary.rotoBlowGeometry ?? null) as RotoBlowGeometrySummary | null,
          amortizationParts: annualVolume && productionLifeYears ? annualVolume * productionLifeYears : null,
          ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
          overrides: item.scenarioOverrides, batchSize, usdToLocal, costContext: zeroCtx,
        })
        : { route: null, routes: [], gaps: [], part: null, note: null, missing: ['the Roto & Blow Molding cost service is not available'], warnings: [] };
      const rotoBlowResult = {
        ...buildRotoBlowCostSummary({
          rotoBlow, materialGrade: grade, materialCostPerKg, materialSource, batchSize, warnings: [...materialWarnings], ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(rotoBlowResult, costOverrides);
      if (costOverrides.size > 0) rotoBlowResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(rotoBlowResult.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return { ...this.normalizeCostSummaryToCurrency(rotoBlowResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
    }

    // ── Sheet Metal - Hydroforming ────────────────────────────────────────────
    // A sheet-metal part whose Process is Sheet Metal - Hydroforming: measured by the cad-engine for hydroforming (sheet_metal/features/
    // hydroform.py, via auto-fill's hydroformGeometry) and priced by memory/Sheetmetal Hydroforming (hydroforming-route.ts): the blank cut on
    // the offline blanking press and formed by Deep Draw or Fluid Cell, as memory's rule picks unless the Cost Guide sets one; the tool is tooling.
    if (family === 'sheet_metal' && isHydroforming(item)) {
      const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
      const o = item.scenarioOverrides ?? {};
      const tray = Number(o[HYDROFORMING_KEYS.partsPerTray]);
      const hydroforming = this.hydroformingCostService
        ? await this.hydroformingCostService.price({
          client: this.databaseService.getClient(accessToken), accessToken, itemId: id, userId, location,
          material: {
            id: materialRecord?.id ?? null, name: materialRecord?.name ?? grade, materialType: materialType ?? null,
            densityKgM3: materialDensityKgM3 > 0 ? materialDensityKgM3 : null,
            costPerKgUsd: materialCostPerKg > 0 ? materialCostPerKg / usdToLocal : null,
            utsMpa: utsSource === 'db' ? utsMpa : null, shearStrengthMpa,
          },
          // Absent (an analysis from before the measurement) and null (nothing the engine could measure) are told apart.
          thicknessMm: sheetThicknessMm, geometry: summary.hydroformGeometry as Record<string, unknown> | null | undefined, summary,
          partVolumeMm3: Number(item.volume) > 0 ? Number(item.volume) : null,
          // The features each step's catalog rows name (the process tree highlights them).
          graphFeatures: Array.isArray(fg?.feature_graph_v2?.features) ? fg.feature_graph_v2.features : [],
          amortizationParts: annualVolume && productionLifeYears ? annualVolume * productionLifeYears : null,
          ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
          overrides: item.scenarioOverrides, batchSize, usdToLocal, costContext: zeroCtx,
        })
        : { route: null, routes: [], rule: null, part: null, nest: null, note: null, missing: [`the ${HYDROFORMING_PROCESS_GROUP} cost service is not available`], warnings: [] };
      const hydroformingResult = {
        ...buildHydroformingCostSummary({
          hydroforming, materialGrade: grade, materialCostPerKg, materialSource, batchSize, warnings: [...materialWarnings], ratesSource: RATES_SOURCE_LABEL,
          scenario: {
            partsPerTray: Number.isFinite(tray) && tray >= 1 ? Math.floor(tray) : null,
            intensifier: o[HYDROFORMING_KEYS.intensifier] === true || o[HYDROFORMING_KEYS.intensifier] === 'true',
          },
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(hydroformingResult, costOverrides);
      if (costOverrides.size > 0) hydroformingResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(hydroformingResult.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return { ...this.normalizeCostSummaryToCurrency(hydroformingResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
    }

    // ── Sheet Metal Roll Forming ──────────────────────────────────────────────
    // A sheet-metal part whose Process is Sheet Metal Roll Forming: measured by the cad-engine as a profile (sheet_metal/features/roll_form.py,
    // via auto-fill's rollFormGeometry) and priced by memory/Sheet metal roll forming (roll-forming-route.ts): a coil line, uncoiled, flattened,
    // punched, roll formed, welded when closed and cut off by scissor or blade, as memory's rule picks unless the Cost Guide sets one; the rolls
    // and the press dies are tooling.
    if (family === 'sheet_metal' && isRollForming(item)) {
      const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
      const measuredBends = Number(summary.bendCount ?? item.bendCount ?? Number.NaN);
      const rollForming: RollFormingCostResult = this.rollFormingCostService
        ? await this.rollFormingCostService.price({
          client: this.databaseService.getClient(accessToken), accessToken, location, grade,
          // Absent (an analysis from before the measurement) and null (not a profile) are told apart.
          geometry: summary.rollFormGeometry as Record<string, unknown> | null | undefined,
          sheetThicknessMm: sheetThicknessMm > 0 ? sheetThicknessMm : null,
          // Why a part measured as no profile is not one: a solid read as a thin sheet, a flat part, or bends running more than one way.
          sheet: {
            partVolumeMm3: Number(item.volume) > 0 ? Number(item.volume) : null,
            flatPatternAreaMm2: measuredFlatAreaMm2 > 0 ? measuredFlatAreaMm2 : null,
            bendCount: Number.isFinite(measuredBends) ? measuredBends : null,
          },
          amortizationParts: annualVolume && productionLifeYears ? annualVolume * productionLifeYears : null,
          ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
          overrides: item.scenarioOverrides, batchSize, usdToLocal, costContext: zeroCtx,
        })
        : { route: null, routes: [], rule: null, part: null, material: null, note: null, missing: [`the ${ROLL_FORMING_PROCESS_GROUP} cost service is not available`], warnings: [] };
      const rollFormingResult = {
        ...buildRollFormingCostSummary({
          rollForming, materialGrade: grade, materialCostPerKg, materialSource, batchSize, warnings: [...materialWarnings], ratesSource: RATES_SOURCE_LABEL,
        }),
        ...currencyMeta,
        drawingCadConsistency,
      };
      this.overrides.applyCostOverrides(rollFormingResult, costOverrides);
      if (costOverrides.size > 0) rollFormingResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(rollFormingResult.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return { ...this.normalizeCostSummaryToCurrency(rollFormingResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
    }

    // ── Casting (die / sand / investment) ────────────────────────────────────
    // The part's measured casting geometry (cad-engine casting extractor, via
    // auto-fill's casting* summary keys) and memory/Die Casting data price the
    // casting line; see casting-cost-summary.ts for what is and is not charged.
    const castingProcess = castingProcessOfFamily(family);
    // A forged part shares the casting block's machining after the primary process (a feature forging leaves short, a hole it cannot pierce).
    // A powder metal part too: machining after pressing (a hole across the press direction, a tolerance pressing does not hold).
    if (castingProcess || family === 'forged' || family === 'powder_metal') {
      const castingWarnings = [...materialWarnings];
      const client = this.databaseService.getClient(accessToken);
      const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
      // HR Rates holds USD; every Cost Summary line is in the location's currency.
      const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
      const local = <M extends { machineRatePerHr: number | null; labourRatePerHr: number | null }>(ms: M[]): M[] => ms.map((m) => ({
        ...m,
        machineRatePerHr: m.machineRatePerHr != null ? m.machineRatePerHr * usdToLocal : null,
        labourRatePerHr: m.labourRatePerHr != null ? m.labourRatePerHr * usdToLocal : null,
      }));
      const count = (k: string) => Number(summary[k] ?? 0) || 0;
      const fp = summary.castingPartingFootprintMm as unknown;
      const footprintMm: [number, number] | null = Array.isArray(fp) && fp.length === 2 && fp.every((x) => Number(x) > 0) ? [Number(fp[0]), Number(fp[1])] : null;
      const geometry: CastingGeometry = {
        projectedAreaMm2: (summary.castingProjectedAreaMm2 as number | null) ?? null,
        footprintMm,
        wallNominalMm: (summary.castingWallNominalMm as number | null) ?? null,
        wallMaxMm: (summary.castingWallMaxMm as number | null) ?? null,
        partVolumeMm3: ((item.volume ?? 0) as number) || null,
        partLengthMm: Math.max(((item as any).maxLength ?? 0) as number, ((item as any).maxWidth ?? 0) as number, ((item as any).maxHeight ?? 0) as number) || null,
      };
      // The engineer's choice (Cost Guide "Machining required?"): false = no
      // machining group whatever the features need; true or unset = the
      // features that need machining are machined.
      const machiningChoice = item.scenarioOverrides?.['requiresSecondaryMachining'];

      // Machining after the casting: every feature whose required tolerance
      // the casting process cannot hold, or that it cannot cast (machining-
      // need.ts), priced by its cheapest capable operation on a real HR Rates
      // machine (secondary-machining-cost.ts). No feature short = no line. It
      // depends on the casting process (its capabilities and castable holes).
      // The primary process the part leaves for machining, as the warnings name it: a casting or a forging.
      const nearNet = family === 'forged' ? 'forging' : family === 'powder_metal' ? 'pressing' : 'casting';
      const priceMachiningAfter = async (primaryProcess: string | undefined) => {
        const warnings: string[] = [];
        const need = await this.featureToleranceService.getMachiningNeed(id, accessToken, primaryProcess, forceFamily);
        const neededCount = need.result?.features.filter((f) => f.verdict === 'needs_machining').length ?? 0;
        if (!need.assessed) {
          warnings.push(`Machining after ${nearNet} not assessed: ${need.reason}${need.missing.length ? ` (${need.missing.join(', ')})` : ''}`);
          return { need, warnings, secondaryMachining: null };
        }
        if (machiningChoice === false) {
          if (neededCount > 0) warnings.push(`Machining required is set to No, but ${neededCount} feature${neededCount === 1 ? '' : 's'} need machining (tolerances or castability, GD&T tab): no machining is costed.`);
          return { need, warnings, secondaryMachining: null };
        }
        if (!need.result?.machiningRequired) {
          if (machiningChoice === true) warnings.push('Machining required is set to Yes, but no feature needs machining: enter the required tolerances in the GD&T tab.');
          return { need, warnings, secondaryMachining: null };
        }
        const deburrMachine = preferRealRate(mhrRates.manualDeburr, mhrRates.deburring);
        // Tool access (setup-axis-rule.ts): the machined features' tool axes
        // (cad-engine tool_axis) give the distinct setups and the least mill
        // class that takes them (memory/Machining perpendicularCountFor3AM,
        // maxOblique4AMSetups). Holes and faces are drilled and milled on it.
        const machinedLabels = new Set((need.result.features ?? []).filter((f) => f.verdict === 'needs_machining').map((f) => f.label));
        const machined = need.instances.filter((i) => machinedLabels.has(i.label));
        const axisReq = requiredMilledClassFromToolAxes(
          [{ occurrences: machined.map((i) => ({ tool_axis: i.toolAxis, tool_axis_bidirectional: i.toolAxisBidirectional })) }],
          (await this.machiningLookup.getSetupAxisRule()).rule,
        );
        const mill = axisReq.required === '5_axis_mill' ? mhrRates.mill5ax : axisReq.required === '4_axis_mill' ? mhrRates.mill4ax : mhrRates.mill3ax;
        const setups = axisReq.principalSetups + axisReq.obliqueSetups;
        const noAxis = machined.filter((i) => !i.toolAxis).map((i) => i.label);
        const accessNotes: string[] = [];
        if (axisReq.required == null) accessNotes.push(`Machining after ${nearNet}: ${axisReq.reason} Holes and faces are costed on the 3 axis mill.`);
        else if (noAxis.length) accessNotes.push(`Machining after ${nearNet}: ${noAxis.join(', ')} ha${noAxis.length === 1 ? 's' : 've'} no single tool axis (curved or stepped): machined within the ${setups} setup${setups === 1 ? '' : 's'} the other features need.`);
        // Reorienting the part between setups: memory/Machining componentLoadTime
        // (no lifting equipment), the first row that holds the part weight and size.
        const handling: Record<string, { sec: number; name: string }> = {};
        if (axisReq.required != null && setups > 1) {
          const partKg = materialDensityKgM3 > 0 && (item.volume ?? 0) > 0 ? ((item.volume as number) / 1e9) * materialDensityKgM3 : null;
          const maxDim = Math.max(((item as any).maxLength ?? 0) as number, ((item as any).maxWidth ?? 0) as number, ((item as any).maxHeight ?? 0) as number);
          const row = partKg != null ? ((await this.machiningLookup.getComponentLoadTime()) ?? [])
            .filter((r: any) => r.equipment === 'None' && Number(r.weight_kg) >= partKg && Number(r.part_max_dimension_mm) >= maxDim)
            .sort((a: any, b: any) => Number(a.weight_kg) - Number(b.weight_kg) || Number(a.part_max_dimension_mm) - Number(b.part_max_dimension_mm))[0] : undefined;
          const per = row ? Number(row.reorientation_time_s) : NaN;
          if (row && per > 0) handling[mill.machineClass] = { sec: per * (setups - 1), name: `Reorient ${setups - 1} × ${per} s (componentLoadTime, ≤ ${row.weight_kg} kg, ≤ ${row.part_max_dimension_mm} mm)` };
          else accessNotes.push(`Machining after ${nearNet}: part reorientation between the ${setups} setups not costed (componentLoadTime has no row for a ${partKg != null ? Math.round(partKg * 100) / 100 : '?'} kg, ${Math.round(maxDim)} mm part).`);
        }
        // Bench work after machining (user decision 2026-10-04): the memory/
        // Machining Bench Operation steps, timed by its reference variables;
        // Spark Testing only on a steel or an iron (bench-steps.ts).
        const bench = benchStepsFor(await this.resolveBenchSteps(), materialType, grade);
        warnings.push(...bench.notes);
        const benchSteps = bench.steps;
        const machiningClasses = [mill, mhrRates.jigBore, mhrRates.gunDrill, mhrRates.deepBoreMachine, mhrRates.surfaceGrinder,
          mhrRates.internalGrinder, mhrRates.cylindricalGrinder, mhrRates.jigGrind, deburrMachine, mhrRates.manualBenchCell].map((r) => r?.machineClass).filter((c): c is string => !!c);
        const [pricing, machiningIdentities] = await Promise.all([
          this.featureMachiningPricing(id, accessToken, grade, mhrRates, fg),
          this.rates.resolveProcessIdentities(accessToken, machiningClasses, 'milled'),
        ]);
        return { need, warnings, secondaryMachining: priceSecondaryMachining({
          need: need.result,
          instances: need.instances,
          calculators: pricing.calculators,
          lookupContext: pricing.lookupContext,
          identityFor: (machineClass) => (machiningIdentities as Record<string, { processGroup: string; processRoute: string; operation: string }>)[machineClass],
          deburr: { machine: deburrMachine },
          bench: { machine: mhrRates.manualBenchCell, steps: benchSteps, referenceSetupTimeHr: await this.rates.machiningReferenceSetupHr(mhrRates.manualBenchCell, accessToken) },
          machineFor: pricing.machineFor(mill),
          batchSize,
          costContext: FEATURE_MACHINING_COST_CONTEXT,
          handling,
          gapUnpriced: true,
          disclosures: [
            ...(axisReq.required != null ? [`Machining after ${nearNet}: ${setups} setup${setups === 1 ? '' : 's'} from the machined features' tool axes (${axisReq.reason}) on the ${axisReq.required.replace(/_/g, ' ')}; access is checked by feature direction, not for obstruction by other part geometry.`] : []),
            ...accessNotes,
          ],
        }) };
      };

      // The catalog operation each feature receives from the casting line,
      // from that process's own catalog rows (migration 844).
      const attachCatalogOperations = async (line: ProcessLineCost | undefined, processName: string, need: Awaited<ReturnType<typeof priceMachiningAfter>>['need']) => {
        if (!line || !need.assessed) return [] as string[];
        const { data: rows } = await cachedRead(`die-casting-catalog-operations:${processName}`, async () => {
          const { data: proc } = await client.from('process_taxonomy').select('id')
            .eq('process_group', 'Die Casting').eq('process_name', processName).maybeSingle();
          return proc
            ? await client.from('process_taxonomy_operations').select('raw_compound_string').eq('canonical_process_id', (proc as { id: string }).id)
            : { data: null };
        });
        const catalog = topLevelCatalogRows(((rows ?? []) as Array<{ raw_compound_string: string }>).map((r) => r.raw_compound_string));
        if (catalog.length === 0) return [`${processName} catalog operations not found (migration 844): operations per feature not shown.`];
        line.featureOperations = selectCastingOperations({
          instances: need.instances,
          catalog,
          need: machiningChoice === false ? null : need.result,
          pullAxis: Array.isArray(summary.castingSetupAxis) ? (summary.castingSetupAxis as number[]) : null,
          notFormedOperation: CASTING_NOT_FORMED_OPERATION[processName]!,
        });
        return [];
      };

      // ── Powder metal ─────────────────────────────────────────────────────────
      // The part measured along its press direction (the same die-direction measurements as a forging, auto-fill's forging* summary keys) and
      // memory/Powder metal price the press-and-sinter route (powder-metal-route.ts); then the machining after pressing, as after a casting.
      if (!castingProcess && family === 'powder_metal') {
        const pm = this.powderMetalCostService
          ? await this.powderMetalCostService.price({
            client, accessToken, location, grade,
            measurements: {
              volumeMm3: ((item.volume ?? 0) as number) || null,
              projectedAreaMm2: (summary.forgingProjectedAreaMm2 as number | null) ?? null,
              dieDepthMm: (summary.forgingDieDepthMm as number | null) ?? null,
              planLengthMm: (summary.forgingPlanLengthMm as number | null) ?? null,
              planWidthMm: (summary.forgingPlanWidthMm as number | null) ?? null,
              holes: Array.isArray(summary.forgingHoles) ? (summary.forgingHoles as ForgingHole[]) : [],
            },
            overrides: item.scenarioOverrides, batchSize, usdToLocal, costContext: zeroCtx,
          })
          : { route: null, missing: ['the powder metal cost service is not available'], warnings: [] };
        const m = await priceMachiningAfter('Powder Metal');
        const pmResult = {
          ...buildPowderMetalCostSummary({
            powderMetal: pm, materialGrade: grade, materialCostPerKg, materialSource, batchSize, warnings: [...materialWarnings, ...m.warnings], ratesSource: RATES_SOURCE_LABEL,
            secondaryMachining: m.secondaryMachining,
          }),
          ...currencyMeta,
          drawingCadConsistency,
        };
        this.overrides.applyCostOverrides(pmResult, costOverrides);
        if (costOverrides.size > 0) pmResult.costOverrides = Object.fromEntries(costOverrides);
        if (localLinesOut) {
          localLinesOut.lines = JSON.parse(JSON.stringify(pmResult.processLines)) as ProcessLineCost[];
          localLinesOut.localCurrency = locInfo.code;
        }
        return { ...this.normalizeCostSummaryToCurrency(pmResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
      }

      // ── Forging ──────────────────────────────────────────────────────────────
      // The part measured along its die direction (cad-engine forging/feature_extractor.py, via auto-fill's forging* summary keys) and
      // memory/Forging price every forging route (forging-route.ts); then the machining after forging, as after a casting. A forged part is the
      // one family in this block with no casting process.
      if (!castingProcess) {
        // The faces and walls machined after forging (the machining need of this process): the blank carries stock over them.
        const forgingNeed = await this.featureToleranceService.getMachiningNeed(id, accessToken, 'Forging', forceFamily);
        const areaOf = new Map(forgingNeed.instances.map((i) => [i.label, i.areaMm2 ?? 0]));
        const machinedAreaMm2 = forgingNeed.assessed && machiningChoice !== false
          ? (forgingNeed.result?.features ?? []).filter((f) => f.verdict === 'needs_machining' && f.featureType !== 'SimpleHole').reduce((t, f) => t + (areaOf.get(f.label) ?? 0), 0)
          : 0;
        const forging = this.forgingCostService
          ? await this.forgingCostService.price({
            client, accessToken, location, grade,
            measurements: {
              volumeMm3: ((item.volume ?? 0) as number) || null,
              projectedAreaMm2: (summary.forgingProjectedAreaMm2 as number | null) ?? null,
              partingPerimeterMm: (summary.forgingPartingPerimeterMm as number | null) ?? null,
              dieDepthMm: (summary.forgingDieDepthMm as number | null) ?? null,
              planLengthMm: (summary.forgingPlanLengthMm as number | null) ?? null,
              planWidthMm: (summary.forgingPlanWidthMm as number | null) ?? null,
              holes: Array.isArray(summary.forgingHoles) ? (summary.forgingHoles as ForgingHole[]) : [],
              machinedAreaMm2,
            },
            ...(forceDieCastingProcess ? { forceRoute: forceDieCastingProcess } : {}),
            overrides: item.scenarioOverrides, batchSize, annualVolume: annualVolume ?? null, productionLifeYears: productionLifeYears ?? null,
            usdToLocal, costContext: zeroCtx,
          })
          : { route: null, routes: [], gaps: [], note: null, missing: ['the forging cost service is not available'], warnings: [] };
        const m = await priceMachiningAfter('Forging');
        const forgingResult = {
          ...buildForgingCostSummary({
            forging, materialGrade: grade, materialCostPerKg, materialSource, batchSize, warnings: [...materialWarnings, ...m.warnings], ratesSource: RATES_SOURCE_LABEL,
            secondaryMachining: m.secondaryMachining,
          }),
          ...currencyMeta,
          drawingCadConsistency,
        };
        this.overrides.applyCostOverrides(forgingResult, costOverrides);
        if (costOverrides.size > 0) forgingResult.costOverrides = Object.fromEntries(costOverrides);
        if (localLinesOut) {
          localLinesOut.lines = JSON.parse(JSON.stringify(forgingResult.processLines)) as ProcessLineCost[];
          localLinesOut.localCurrency = locInfo.code;
        }
        return { ...this.normalizeCostSummaryToCurrency(forgingResult, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
      }

      let finishing: {
        melting: ProcessLineCost | null; trim: ProcessLineCost | null; grinding: ProcessLineCost | null;
        cleaning: ProcessLineCost | null; inspection: ProcessLineCost | null; warnings: string[];
      } | null = null;
      let route: {
        line: HpdcResult | null; secondaryMachining: { lines: ProcessLineCost[]; warnings: string[] } | null;
        dieTooling: DieToolingResult | null; cores: CoreRouteResult | null; warnings: string[];
      };
      let processChoice: DieCastingProcessChoiceDto | null = null;
      // Sand casting: the route (sand-cost.service.ts), or what keeps it from being built.
      let sandResult: SandCostResult | null = null;
      // Investment casting: the route (investment-cost.service.ts), or what keeps it from being built.
      let investmentResult: InvestmentCostResult | null = null;
      // Sand casting: the stock left on each machined feature (machining-allowance.ts), shown and never costed.
      let machiningAllowance: MachiningAllowanceResult | null = null;
      // Die casting: what the metal calculators of the summary need.
      let metal: {
        calculators: ReferenceCalculators; alloy: { id: string | null; name: string; densityKgM3: number | null; yieldLossFactor: number | null } | null;
        meltedKg: number | null; calculatorRuns: Record<string, CalculatorRunDto>;
      } | null = null;

      if (castingProcess === 'die_casting') {
        const [refSet, castingAlloy, hpdcMachines, gdcMachines, toolingRef, coreRef, coremakers, coaters, airDryers, ovens, furnaces, melters, castingCalcs] = await Promise.all([
          this.castingReferenceService.getReference(),
          this.castingReferenceService.getMaterial(client, grade),
          this.castingReferenceService.getDieCastingMachines(client, location, HPDC_MACHINE_CLASS_ID),
          this.castingReferenceService.getDieCastingMachines(client, location, GDC_MACHINE_CLASS_ID),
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
        const alloyRef = castingAlloy ? { id: castingAlloy.id, name: castingAlloy.name, densityKgM3: castingAlloy.densityKgM3, yieldLossFactor: castingAlloy.yieldLossFactor } : null;

        // Cleaning after casting and Visual Inspection at the end (memory/Die
        // Casting machines and tblVisualInspection), every die-cast part,
        // whichever die-casting process casts it.
        const [trimPresses, grinders, cleaners, inspectors] = await Promise.all([
          readFinishingMachines(client, 'die_casting_trim', location),
          readFinishingMachines(client, 'die_casting_finishing', location),
          readFinishingMachines(client, 'die_casting_cleaning', location),
          readFinishingMachines(client, 'die_casting_visual_inspection', location),
        ]);
        // The part weight every finishing line uses (calculator Net Material Usage).
        const netRun = castingAlloy && (item.volume ?? 0) > 0 && castingAlloy.densityKgM3 != null
          ? runReferenceCalculator(castingCalcs, 'Net Material Usage', {
              'Part Volume': castingSeed.cad(item.volume as number, 'part volume (mm³)', 'part_volume'),
              Density: castingSeed.alloy(castingAlloy, 'density_kg_m3', 'Density (kg/m^3)', castingAlloy.densityKgM3),
            }, 'Net Usage')
          : null;
        const partMassKg = netRun?.value ?? null;
        const c = cleaningLine({
          machines: local(cleaners), calculators: castingCalcs,
          partWeight: netRun?.value != null ? castingSeed.calculator(netRun.value, 'Net Material Usage', netRun, 'part_volume') : null,
          partDimsMm: [((item as any).maxLength ?? 0) as number, ((item as any).maxWidth ?? 0) as number, ((item as any).maxHeight ?? 0) as number],
          batchSize, processGroup: 'Die Casting', machineClass: 'die_casting_cleaning', costContext: zeroCtx,
          usePreferredMachines: refSet.reference?.usePreferredMachines,
        });
        const v = visualInspectionLine({
          machines: local(inspectors), calculators: castingCalcs, rows: refSet.reference?.visualInspection ?? [], partMassKg,
          surfaceAreaMm2: ((item.surfaceArea ?? 0) as number) || null,
          batchSize, processGroup: 'Die Casting', machineClass: 'die_casting_visual_inspection', costContext: zeroCtx,
          usePreferredMachines: refSet.reference?.usePreferredMachines,
        });
        const t = trimLine({
          machines: local(trimPresses), calculators: castingCalcs, alloy: castingAlloy, partsPerStroke: refSet.reference?.variables.defaultNumberOfTrimmedParts ?? null,
          partingPerimeterMm: (summary.castingPartingPerimeterMm as number | null) ?? null, partMassKg,
          dimensions: refSet.reference?.grindingDimensions ?? [], shearStrengthMpa: castingAlloy?.shearStrengthMpa ?? null,
          batchSize, processGroup: 'Die Casting', machineClass: 'die_casting_trim', costContext: zeroCtx,
          usePreferredMachines: refSet.reference?.usePreferredMachines,
        });
        const cutCode = castingAlloy?.cutCode ?? null;
        const speedFactor = cutCode != null ? refSet.reference?.grindingSpeedFactorByCutCode.get(cutCode) ?? null : null;
        // Finishing grinds the parting-line flash and, for a pressure die, the
        // ingate stubs; priced per process route, below.
        const partLengthMm = Math.max(((item as any).maxLength ?? 0) as number, ((item as any).maxWidth ?? 0) as number, ((item as any).maxHeight ?? 0) as number) || null;
        const gateVars = refSet.reference?.variables;
        const grindingFor = (processName: string) => partingLineGrindingLine({
          machines: local(grinders), calculators: castingCalcs, partMassKg, cutCode,
          partingPerimeterMm: (summary.castingPartingPerimeterMm as number | null) ?? null,
          dimensions: refSet.reference?.grindingDimensions ?? [],
          speedFactor,
          speedFactorNote: cutCode == null
            ? `${grade ?? 'the alloy'} has no Cut Code in memory, so its tblGrindingSpeedMaterialFactor is not known`
            : `tblGrindingSpeedMaterialFactor has no row for Cut Code ${cutCode}`,
          gates: processName === HPDC_PROCESS
            ? { ground: true }
            : { ground: false, reason: 'gravity gates and risers are not sized: memory gives the 1:2:5 gating ratio but no sprue area' },
          wallMaxMm: (summary.castingWallMaxMm as number | null) ?? null, partLengthMm,
          variables: {
            additionalRunnerThickness: gateVars?.additionalRunnerThickness ?? NaN, runnerAspectRatio: gateVars?.runnerAspectRatio ?? NaN,
            ingateAreaToRunnerArea: gateVars?.ingateAreaToRunnerArea ?? NaN, ingateGap: gateVars?.ingateGap ?? NaN,
          },
          batchSize, processGroup: 'Die Casting', machineClass: 'die_casting_finishing', costContext: zeroCtx,
          usePreferredMachines: refSet.reference?.usePreferredMachines,
        });
        // Melting and grinding are priced per process route, below.
        finishing = {
          melting: null, trim: t.line, grinding: null, cleaning: c.line, inspection: v.line,
          warnings: [...t.warnings, ...c.warnings, ...v.warnings],
        };

        // The die, amortised over its life (die-tooling.ts): on the machine the
        // line is priced on, with the cavity layout it costed.
        const featureCount = ['castingSimpleHoleCount', 'castingMultiStepHoleCount', 'castingComboVoidCount', 'castingVoidCount',
          'castingSlideBundleCount', 'castingPlanarFaceCount', 'castingCurvedWallCount', 'castingCurvedSurfaceCount',
          'castingSharpEdgeCount'].reduce((s, k) => s + count(k), 0);
        const dieToolingFor = (line: HpdcResult): { dieTooling: DieToolingResult | null; warnings: string[] } => {
          if (!line.machine || !line.cavities || line.cavities.constrainedBy === 'unverified') return { dieTooling: null, warnings: [] };
          if (!toolingRef.reference) return { dieTooling: null, warnings: [`Die tooling not costed: reference data missing (${toolingRef.missing.join(', ')}).`] };
          if (!footprintMm) return { dieTooling: null, warnings: ['Die tooling not costed: parting-plane footprint not known.'] };
          const gravity = line.processName === GDC_PROCESS;
          let borders: DieBorders;
          if (gravity) borders = permanentMoldBorders(toolingRef.reference).borders;
          else {
            if (line.machine.clampingForceKn == null) return { dieTooling: null, warnings: ['Die tooling not costed: press force not known.'] };
            const b = pressDieBorders(toolingRef.reference, line.machine.clampingForceKn);
            if ('reason' in b) return { dieTooling: null, warnings: [`Die tooling not costed: ${b.reason}`] };
            borders = b.borders;
          }
          return {
            dieTooling: computeDieTooling({
              reference: toolingRef.reference, calculators: castingCalcs, borders,
              pressForceKn: gravity ? null : line.machine.clampingForceKn,
              cavities: line.cavities, footprintMm,
              pullExtentMm: (summary.castingPullExtentMm as number | null) ?? null,
              projectedAreaMm2: geometry.projectedAreaMm2 ?? 0,
              surfaceAreaMm2: ((item.surfaceArea ?? 0) as number) || null,
              featureCount,
              slideCount: count('castingSlideBundleCount'),
              // Each slide bundle's measured extent (cad-engine feature_extent: the
              // longest side of its oriented box) sizes its slide.
              slideWidthsMm: ((fg?.feature_graph_v2?.features ?? []) as Array<{ feature_type?: string; occurrences?: Array<{ extent_mm?: unknown }> }>)
                .filter((f) => f.feature_type === 'SlideBundle')
                .flatMap((f) => f.occurrences ?? [])
                .map((o) => (typeof o.extent_mm === 'number' && o.extent_mm > 0 ? o.extent_mm : null)),
              materialType: castingAlloy?.materialType ?? null,
              annualVolume: annualVolume ?? null,
              productionLifeYears: productionLifeYears ?? null,
              location,
            }),
            warnings: [],
          };
        };

        // Both die-casting processes are priced in full (casting line, its
        // machining after casting, its catalog operations, its die); the Cost
        // Guide choice or the cheapest feasible one is quoted.
        const cavityCountOverride = resolveScenarioCavityCount(item.scenarioOverrides);
        // Measured cores (cad-engine core_geometry); null when the analysis predates it.
        const rawCores = summary.castingCores as unknown;
        const measuredCores: CastingCore[] | null = Array.isArray(rawCores)
          ? rawCores.map((c: any) => ({ volumeMm3: Number(c.volume_mm3), boxMm: [Number(c.box_mm[0]), Number(c.box_mm[1]), Number(c.box_mm[2])] as [number, number, number], areaMm2: Number(c.area_mm2) }))
          : null;
        const priceDieCastRoute = async (processName: string) => {
          const line = processName === GDC_PROCESS
            ? computeGdc({
                reference: refSet.reference, referenceMissing: refSet.missing, calculators: castingCalcs, material: castingAlloy, materialGrade: grade,
                geometry, machines: local(gdcMachines), batchSize, cavityCountOverride,
                coreCount: measuredCores?.length ?? null,
                costContext: zeroCtx,
              })
            : computeHpdc({
                reference: refSet.reference, referenceMissing: refSet.missing, calculators: castingCalcs, material: castingAlloy, materialGrade: grade,
                geometry, machines: local(hpdcMachines), batchSize, cavityCountOverride,
                // Inspection sampling and yield loss are charged on their own
                // lines (Visual Inspection, material Yield Loss Factor).
                costContext: zeroCtx,
              });
          const m = await priceMachiningAfter(processName);
          const opWarnings = await attachCatalogOperations(line.processLines[0], processName, m.need);
          const t = dieToolingFor(line);
          const wall = refSet.reference
            ? wallFeasibility(refSet.reference, processName, castingAlloy?.materialType ?? null, geometry.wallNominalMm, geometry.wallMaxMm)
            : { feasible: null, detail: 'die casting reference data not staged' };
          // Gravity die casting cores are sand cores: made, coated and dried
          // before the pour. A pressure die forms the same regions with its
          // own slides and pins (the die), so it has no core route.
          let cores: CoreRouteResult | null = null;
          const coreWarnings: string[] = [];
          if (processName === GDC_PROCESS && measuredCores && measuredCores.length > 0) {
            if (!coreRef.reference) coreWarnings.push(`Sand cores not costed: reference data missing (${coreRef.missing.join(', ')}).`);
            else {
              cores = priceCoreRoute({
                reference: coreRef.reference, calculators: castingCalcs, cores: measuredCores,
                coremakers: local(coremakers), coaters: local(coaters), airDryers: local(airDryers), ovens: local(ovens),
                batchSize, usdToLocal, annualVolume: annualVolume ?? null, productionLifeYears: productionLifeYears ?? null,
                costContext: zeroCtx,
              });
            }
          }
          // Melting, per kg of this process's melted metal (calculator Melting).
          const ductile = melters.find((mm) => mm.name === 'Induction - DI');
          const ductileRaw = ductile?.specs['conversion_cost_usd_per_kg'];
          const ductileUsd = ductileRaw != null && ductileRaw !== '' && Number.isFinite(Number(ductileRaw)) ? Number(ductileRaw) : null;
          const melt = meltingLine({
            furnaces: furnaces, calculators: castingCalcs,
            ductileIron: ductile && ductileUsd != null ? { id: ductile.id, name: ductile.name, costPerKg: ductileUsd * usdToLocal } : null,
            regionConvFactor: refSet.reference?.variables.regionConvFactor ?? NaN,
            furnaceCapacitySafetyFactor: refSet.reference?.variables.furnaceCapacitySafetyFactor ?? NaN,
            shotVolumeMm3: line.shotVolumeMm3, shotVolumeRun: line.shotVolumeRun, cavities: line.cavities?.count ?? null, cavitiesRef: line.cavities?.ref ?? null,
            alloy: castingAlloy, densityKgM3: castingAlloy?.densityKgM3 ?? null,
            injectionTempC: castingAlloy?.injectionTempC ?? null,
            batchSize, processGroup: 'Die Casting', machineClass: 'die_casting_melting',
          });
          const grinding = grindingFor(processName);
          return {
            processName, line, secondaryMachining: m.secondaryMachining, dieTooling: t.dieTooling, cores, wall, melting: melt.line, meltedKg: melt.meltedKg, grinding: grinding.line,
            warnings: [...m.warnings, ...opWarnings, ...t.warnings, ...coreWarnings, ...melt.warnings, ...grinding.warnings],
          };
        };
        const routes = await Promise.all([HPDC_PROCESS, GDC_PROCESS].map(priceDieCastRoute));
        const options: DieCastingProcessOptionDto[] = routes.map((r) => {
          const castLine = r.line.processLines[0];
          const costed = !!castLine && !castLine.physicsGap;
          const s = buildCastingCostSummary({
            family, process: castingProcess, hpdc: r.line, materialGrade: grade, materialCostPerKg, materialDensityKgM3,
            materialSource, partVolumeMm3: (item.volume ?? 0) as number, batchSize, warnings: [], ratesSource: RATES_SOURCE_LABEL,
            secondaryMachining: r.secondaryMachining, finishing: finishing ? { ...finishing, melting: r.melting, grinding: r.grinding } : finishing, dieTooling: r.dieTooling, cores: r.cores,
            calculators: castingCalcs, alloy: alloyRef, meltedKg: r.meltedKg,
          });
          const pieceCost = costed ? s.totalCost : null;
          // Die + coreboxes per part; not amortised when either is not (cores
          // present but their corebox not amortised).
          const coreboxPerPart = r.cores ? r.cores.corebox?.perPartUsd ?? null : 0;
          const toolingPerPart = r.dieTooling?.perPartUsd != null && coreboxPerPart != null
            ? (r.dieTooling.perPartUsd + coreboxPerPart) * usdToLocal : null;
          const feasible = !costed ? false : r.wall.feasible;
          return {
            process: r.processName,
            feasible,
            detail: !costed ? castLine?.physicsGap?.gapType === 'missing_lookup' ? castLine.physicsGap.requiredAction : (castLine?.physicsGap as { reason?: string } | undefined)?.reason ?? 'casting line not costed' : r.wall.detail,
            pieceCost: pieceCost != null ? Math.round(pieceCost * 100) / 100 : null,
            toolingPerPart: toolingPerPart != null ? Math.round(toolingPerPart * 10000) / 10000 : null,
            // Set by chooseDieCastingProcess on the basis every option shares.
            total: null,
          };
        });
        processChoice = chooseDieCastingProcess(options, forceDieCastingProcess ?? resolveScenarioDieCastingProcess(item.scenarioOverrides, [HPDC_PROCESS, GDC_PROCESS]));
        const chosen = routes.find((r) => r.processName === processChoice!.chosen)!;
        const other = options.find((o) => o.process !== chosen.processName)!;
        castingWarnings.push(
          processChoice.chosenBy === 'user'
            ? `${chosen.processName} set in the Cost Guide.`
            : processChoice.chosenBy === 'auto'
              ? `${chosen.processName} chosen: cheapest feasible die-casting process (piece cost + die tooling per part).${other.feasible === false ? ` ${other.process} not feasible: ${other.detail}` : ''}`
              : `No die-casting process is feasible for this part: ${options.map((o) => `${o.process}: ${o.detail}`).join('; ')}`,
        );
        if (processChoice.basis === 'piece_only') castingWarnings.push('Die tooling per part is not amortised for every die-casting process (annual volume / production life not set, or a die not priced), so HPDC and GDC are compared on piece cost alone.');
        route = { line: chosen.line, secondaryMachining: chosen.secondaryMachining, dieTooling: chosen.dieTooling, cores: chosen.cores, warnings: chosen.warnings };
        if (finishing) finishing = { ...finishing, melting: chosen.melting, grinding: chosen.grinding };
        metal = { calculators: castingCalcs, alloy: alloyRef, meltedKg: chosen.meltedKg, calculatorRuns: t.forceRun ? { 'Trim Force': t.forceRun } : {} };
      } else if (castingProcess === 'sand_casting') {
        // Sand casting: the route from the sand reference data, the HR Rates machines and the sand calculators; machining after casting is
        // assessed for the process as for the others.
        const m = await priceMachiningAfter(undefined);
        const bbox = [(item as any).maxLength, (item as any).maxWidth, (item as any).maxHeight].map((v) => Number(v ?? 0));
        const sandInput: Parameters<SandCostService['price']>[0] = {
          client, accessToken, location, grade,
          bomItemId: id, sourcePath: castingSourcePath({ file_3d_path: (item as any).file3dPath ?? (item as any).file_3d_path, file_step_path: (item as any).fileStepPath ?? (item as any).file_step_path }),
          stableFaceIds: (fg?.feature_graph_v2?.metadata?.stable_face_ids as Record<string, string> | undefined) ?? null,
          measurements: {
            volumeMm3: ((item.volume ?? 0) as number) || null,
            surfaceAreaMm2: Number((item as any).surfaceArea ?? (item as any).surface_area ?? 0) || null,
            bboxMm: bbox,
            footprintMm,
            drawDepthMm: Number(summary.castingPullExtentMm ?? 0) || null,
            wallNominalMm: geometry.wallNominalMm,
            partingPerimeterMm: (summary.castingPartingPerimeterMm as number | null) ?? null,
            rawCores: summary.castingCores as unknown,
          },
          overrides: item.scenarioOverrides, batchSize, annualVolume: annualVolume ?? null, productionLifeYears: productionLifeYears ?? null,
          usdToLocal, costContext: zeroCtx,
          toUsd: (value, currency) => { try { return value * rates.convertStrict(currency, 'USD'); } catch { return null; } },
        };
        sandResult = await this.sandCostService.price(sandInput);
        const allowanceWarnings: string[] = [];
        route = { line: null, secondaryMachining: m.secondaryMachining, dieTooling: null, cores: null, warnings: [...m.warnings, ...sandResult.warnings] };
        if (this.machiningAllowance) {
          const rmag = item.scenarioOverrides?.['machiningAllowanceRmag'];
          const allowance = await this.machiningAllowance.resolve({
            bomItemId: id, accessToken, need: m.need,
            largestDimensionMm: Math.max(...bbox) || null,
            materialFamily: (await this.sandCostService.getMaterial(client, grade))?.materialType ?? null,
            mouldingMethod: mouldingMethodOf(sandResult.route?.mouldingProcess),
            rmag: typeof rmag === 'string' && /^[A-K]$/.test(rmag) ? rmag : null,
          });
          machiningAllowance = allowance.result;
          route.warnings.push(...allowance.warnings);
          allowanceWarnings.push(...allowance.warnings);
        }
        if (derivedBlank) {
          // A derived 2-Model blank carries the metal its machining takes off: priced again on the part's volume plus the allowance.
          const extra = allowanceVolume(machiningAllowance, fg);
          derivedBlank.allowanceVolumeMm3 = extra.volumeMm3;
          derivedBlank.allowanceNotes = extra.notes;
          { const held = asPrimaryFaceIds(m.need.result); derivedBlank.asSuppliedFaceIds = held.faceIds; derivedBlank.asSuppliedFeatures = held.count; }
          if (extra.volumeMm3 > 0) {
            sandResult = await this.sandCostService.price({ ...sandInput, measurements: { ...sandInput.measurements, volumeMm3: (sandInput.measurements.volumeMm3 ?? 0) + extra.volumeMm3 } });
            route = { line: null, secondaryMachining: m.secondaryMachining, dieTooling: null, cores: null, warnings: [...m.warnings, ...sandResult.warnings, ...allowanceWarnings] };
          }
        }
      } else {
        // Investment casting: the lost wax route from the investment reference data, the HR Rates machines and the investment calculators
        // (investment-cost.service.ts); machining after casting is assessed for the process as for the others.
        const m = await priceMachiningAfter(undefined);
        if (this.investmentCostService) investmentResult = await this.investmentCostService.price({
          client, accessToken, location, grade,
          measurements: {
            volumeMm3: ((item.volume ?? 0) as number) || null,
            surfaceAreaMm2: Number((item as any).surfaceArea ?? (item as any).surface_area ?? 0) || null,
            bboxMm: [(item as any).maxLength, (item as any).maxWidth, (item as any).maxHeight].map((v) => Number(v ?? 0)),
            wallMaxMm: geometry.wallMaxMm, wallNominalMm: geometry.wallNominalMm,
            slides: count('castingSlideBundleCount'),
          },
          overrides: item.scenarioOverrides, batchSize, annualVolume: annualVolume ?? null, productionLifeYears: productionLifeYears ?? null,
          usdToLocal, costContext: zeroCtx,
          toUsd: (value, currency) => { try { return value * rates.convertStrict(currency, 'USD'); } catch { return null; } },
        });
        route = { line: null, secondaryMachining: m.secondaryMachining, dieTooling: null, cores: null, warnings: [...m.warnings, ...(investmentResult?.warnings ?? [])] };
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
          ...(metal ? { calculators: metal.calculators, alloy: metal.alloy, meltedKg: metal.meltedKg, calculatorRuns: metal.calculatorRuns } : {}),
        }),
        ...currencyMeta,
        drawingCadConsistency,
        ...(machiningAllowance ? { machiningAllowance } : {}),
      };
      // No appendRateWarnings: it reads any uncosted line as "no machine in HR
      // Rates", but a casting line can be uncosted for its material or geometry;
      // the casting engines name the actual gap, machines included.
      // The sand-casting report: each feature under the catalog operation that makes it (sand-catalog-operations.ts). The casting analysis's
      // features carry their cores; the cad-engine's do not, so without an analysis a hole is undecided between mould and core.
      if (sandResult && this.sandCatalogOperations) {
        const v2 = ((fg?.feature_graph_v2?.features ?? []) as Array<{ id?: string; feature_type?: string; diameter_mm?: number | null }>)
          .filter((x) => typeof x.id === 'string' && typeof x.feature_type === 'string')
          .map((x) => ({ id: x.id!, type: x.feature_type!, core: null, diameterMm: x.diameter_mm ?? null }));
        castingResult.warnings.push(...await this.sandCatalogOperations.attach({
          lines: castingResult.processLines,
          features: sandResult.analysisFeatures ?? v2,
          coresLinked: !!sandResult.analysisFeatures,
          accessToken,
        }));
      }
      this.overrides.applyCostOverrides(castingResult, costOverrides);
      if (costOverrides.size > 0) castingResult.costOverrides = Object.fromEntries(costOverrides);
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(castingResult.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(castingResult, rates, locInfo.code, item.scenarioOverrides),
        resolvedInputs: costingInputs,
      };
    }

    if (family === 'plastic_molded') {
      // The selected press's real clamp tonnage and shot capacity, from its own machine record. No name-pattern guess and no "0.9 x tonnage" shot
      // rule: without them the engine does not size cavities and marks the molding line incomplete.
      const selectedImCandidate = mhrRates.injectionMolding.selection?.balanced?.candidate;
      // The press's own HR Rates row: injection rate, dry cycle, good-part yield.
      const pressRecord = selectedImCandidate?.machineId
        ? (await this.plasticReferenceService.getPressRecords(this.databaseService.getClient(accessToken), [selectedImCandidate.machineId])).get(selectedImCandidate.machineId) ?? null
        : null;
      const activePlasticRef = await this.plasticReferenceService.getReference();
      // What every molding of the part shares (the reference, the rates, the volumes); the part (or a shot) adds its geometry and material.
      const moldingFacts = {
        calculators: await this.calculatorCatalogService.loadPlasticMoldingCalculators(accessToken),
        calculatorOverrides: overridesByCalculator(await CalculatorFieldOverridesService.rows(this.databaseService.getClient(accessToken), id)),
        family, location, batchSize, annualVolume, productionLifeYears,
        plasticReference: { plasticReference: activePlasticRef.reference, plasticReferenceMissing: activePlasticRef.missing },
        electricity: electricityUsd(await loadLocationElectricity(this.databaseService.getClient(accessToken), location), location,
          (value: number, currency: string) => { try { return value * rates.convertStrict(currency, 'USD'); } catch { return null; } }),
        currencySymbol: locInfo.symbol,
        usdToLocal: locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code),
        deburrRate: mhrRates.deburring,
        inspectionRate: mhrRates.inspection,
        cavityCountOverride: resolveScenarioCavityCount(item.scenarioOverrides),
      };
      const imInput: InjectionMoldingCostInput = {
        ...buildMoldingCommonInput({
          ...moldingFacts,
          item, summary, cadFaceCount: cadFaceCount((item as { featureGraph?: unknown }).featureGraph), grade,
          material: moldingMaterialOf(resolvedMaterial),
        }),
        mhrRate: mhrRates.injectionMolding,
        machineClampTonnes: selectedImCandidate?.capability?.maxTonnage ?? null,
        machineShotCapacityG: selectedImCandidate?.capability?.shotCapacityGrams ?? null,
        pressTiming: pressRecord,
        goodPartYield: pressRecord?.goodPartYield ?? null,
      };
      // Assembly Molding (insert molding): the same engine on an insert press, with the inserts loaded every shot (plastic-molding/insert).
      const insertMolding = isInsertMolding(item);
      // Assembly Plastic Molding (multi-shot): each shot (a BOM child, or the part and the Cost Guide's materials) on a multi-shot press (plastic-molding/multi-shot).
      const multiShot = isMultiShot(item);
      // A shot's injection input: the shared facts with its own item (geometry) and material.
      const shotInputOf = async (shotItem: BOMItemResponseDto, shotGrade: string | null): Promise<InjectionMoldingCostInput> => {
        const m = await this.resolveMaterialForFamily({
          accessToken, grade: shotGrade, family, materialCol: locInfo.materialCol, rates, locCurrencyCode: locInfo.code, location, stockForm: null, warnings: materialWarnings,
        });
        const shotFg = (shotItem as { featureGraph?: { summary?: Record<string, unknown> } }).featureGraph;
        return {
          ...imInput,
          ...buildMoldingCommonInput({
            ...moldingFacts, item: shotItem, summary: (shotFg?.summary ?? summary) as typeof summary,
            cadFaceCount: cadFaceCount(shotFg) ?? imInput.cadFaceCount ?? null, grade: shotGrade, material: moldingMaterialOf(m),
          }),
        };
      };
      const moldingResult = insertMolding
        ? { ...(await this.priceInsertMolding({ id, item, imInput, mhrRates, accessToken, location, batchSize, forceRoute: forceDieCastingProcess })), ...currencyMeta }
        : multiShot
          ? { ...(await this.priceMultiShot({ id, item, grade, imInput, shotInputOf, accessToken, location, batchSize, forceRoute: forceDieCastingProcess })), ...currencyMeta }
          : null;
      // The plain molded part: the engine prices every cavity layout on every capable press and keeps the lowest cost per part (moldOnPresses).
      const plain = insertMolding || multiShot ? null : await this.moldOnPresses({
        imInput, selection: mhrRates.injectionMolding.selection, item, grade, material: resolvedMaterial,
        reference: activePlasticRef.reference, location, accessToken,
      });
      const imResult = moldingResult ?? { ...plain!.result, ...currencyMeta };
      // What each CAD driver is worth: the same engine, run again with one driver moved one step, on the press and cavities costed.
      if (plain) imResult.driverImpacts = driverImpacts(plain.costedInput, imResult);
      imResult.warnings.push(...materialWarnings);
      // The applied route decides the process the part is priced in: another molding process (Structural Foam, Compression, Reaction Injection) is priced by its own engine
      // in the route comparison, and the summary adopts that route, so the Cost tab, the saved rows and the comparison state one price.
      const appliedOther = insertMolding || multiShot ? null : await this.appliedOtherMoldingRouteId(id, accessToken);
      if (appliedOther) {
        const comparison = await this.plasticRouteComparison.compare({
          item, summary, grade, mhrRates, rates, location, batchSize, annualVolume, productionLifeYears, accessToken,
          locationInfo: locInfo, comparisonWarnings: [], material: resolvedMaterial,
        });
        projectMoldingRoute(imResult, comparison.routes.find((r) => r.routeId === appliedOther), appliedOther);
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

      // Clamp / shot sizing against the selected press is computed by the engine
      // (reference clamp model, clamp-force.ts) and returned on injectionMolding.

      this.attachMachineSelections(imResult.processLines, plain?.selection ? { ...mhrRates, injectionMolding: { ...mhrRates.injectionMolding, selection: plain.selection } } : mhrRates);
      this.rates.appendRateWarnings(imResult, location);
      this.overrides.applyCostOverrides(imResult, costOverrides);
      if (costOverrides.size > 0) imResult.costOverrides = Object.fromEntries(costOverrides);
      // The lines in the factory currency, before the display conversion: Apply persists these (an insert molding route is the quote priced on it).
      if (localLinesOut) {
        localLinesOut.lines = JSON.parse(JSON.stringify(imResult.processLines)) as ProcessLineCost[];
        localLinesOut.localCurrency = locInfo.code;
      }
      return {
        ...this.normalizeCostSummaryToCurrency(imResult, rates, locInfo.code, item.scenarioOverrides),
        resolvedInputs: costingInputs,
      };
    }

    // ── Sheet Metal: pre-resolve lookup tables and run nesting engine ──────────
    // Laser wattage genuinely changes cutting speed (unlike e.g. press-brake
    // tonnage requirement, which is intrinsic to the part, not the machine) —
    // so it must come from whichever machine is ACTUALLY saved for this part's
    // Laser Cut row, not the class-wide "recommended" candidate. A user who
    // manually picks a different-wattage machine via Edit Process Cost expects
    // its real cutting speed, not the default recommendation's.
    // Manufacturing Physics Calculator architecture: laser power is a REAL
    // machine capability (mhr_records.power_kw, populated only from verified
    // OEM/machine data — migration 450) — never a hardcoded class-wide
    // assumption (the old ": 6000" fallback) and never inferred from a
    // machine's name string at calculation time (that regex is a one-time
    // backfill/migration diagnostic only, never a production source — see
    // selector.ts's hydrateCapability, which no longer parses fiber_laser
    // power from names for exactly this reason). No real capability on file
    // for either the saved machine or the class-wide candidate is a genuine
    // MISSING_MACHINE_DATA gap, reported plainly instead of guessing a
    // wattage that has nothing to do with the actual selected machine.
    let smLaserPowerW: number | null = (mhrRates.laser.selection?.balanced?.candidate as any)?.capability?.powerKw
      ? (mhrRates.laser.selection!.balanced.candidate as any).capability.powerKw * 1000
      : null;
    let smLaserMachineName: string | null = (mhrRates.laser.selection?.balanced?.candidate as any)?.machineName ?? mhrRates.laser.machineName ?? null;
    // 'seed' means a real, sourced-but-not-this-unit's-own-verified value
    // (selector.ts's hydrateCapability/MACHINE_CLASS_DEFAULTS convention —
    // e.g. Salvagnini L3-30's power, migration 459: a documented typical
    // config, not this specific unit's nameplate). Tracked separately from
    // smLaserPowerW itself so the calculator can still RUN with it (the
    // user explicitly chose disclosed-estimate-over-blocked for this case)
    // while the resulting cycle time is disclosed as 'derived', never
    // silently 'verified' — never let "the number exists" imply "the
    // number is a verified machine spec."
    let smLaserPowerEstimated = (mhrRates.laser.selection?.balanced?.candidate as any)?.capabilitySource === 'seed';
    // Technology must track the SAME machine smLaserPowerW came from — never
    // the class-wide candidate independently. mhrRates.laser (resolveLaserSlot)
    // picks whichever of fiber_laser/co2_laser has real rate data for this
    // location; the part's actually-SAVED laser machine can be the other
    // technology. Using the class-wide pick's technology while using the
    // saved machine's power is exactly how a real fiber machine (e.g.
    // "Salvagnini L3-30 2KW Fiber") could get silently filtered as if it
    // were co2 (or vice versa) — a real machine's cutting-speed row would
    // never be found, reported as a missing-lookup gap that isn't real.
    let smLaserTechnology: 'fiber' | 'co2' = mhrRates.laser.machineClass === 'co2_laser' ? 'co2' : 'fiber';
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
        const savedPowerKw = savedMachine?.power_kw != null ? Number(savedMachine.power_kw) : null;
        if (savedPowerKw && savedPowerKw > 0) {
          smLaserPowerW = savedPowerKw * 1000;
          smLaserMachineName = savedLaserRow.machine_name ?? smLaserMachineName;
          smLaserPowerEstimated = (savedMachine as any)?.capability_source === 'seed';
        }
        if (savedMachine?.machine_class === 'co2_laser' || savedMachine?.machine_class === 'fiber_laser') {
          smLaserTechnology = savedMachine.machine_class === 'co2_laser' ? 'co2' : 'fiber';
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

    // Shear strength/UTS: reuse the SAME values resolveMaterialForFamily already
    // resolved above (real raw_materials row, exact-then-tokenized match) —
    // previously this ran a SEPARATE, weaker exact-only query here, meaning
    // tonnage/blank-allowance could silently use a different UTS than the one
    // machine selection just used for the exact same part.
    const smShearStrengthMpa = shearStrengthMpa;
    const smUtsMpa = utsMpa;

    // Scrap recovery credit (~30% of material price) — a distinct concern from
    // shear/UTS (sheetScrapPricePerKg).
    const smScrapPricePerKg = await this.sheetScrapPricePerKg(grade, locInfo.code, rates);

    // Determine part complexity from feature graph or item complexity field
    const smComplexityRaw = ((item as any).complexity ?? fg?.summary?.complexity ?? 'medium') as string;
    const smComplexity: 'simple' | 'medium' | 'complex' =
      smComplexityRaw === 'simple' ? 'simple' : smComplexityRaw === 'complex' ? 'complex' : 'medium';
    const lookupComplexity: 'simple' | 'inter' | 'complex' =
      smComplexity === 'simple' ? 'simple' : smComplexity === 'complex' ? 'complex' : 'inter';
    const strokeComplexity: 'simple' | 'complex' =
      smComplexity === 'complex' ? 'complex' : 'simple';

    // Bend length + tonnage for press brake — needed by Table 3A/Table 4
    // lookups AND the "Bending Line Length"/"Selected Tonnage" calculator
    // display. Real per-bend length (longest real bend line — see
    // buildPartRequirements' identical convention) when the cad-engine has
    // it; falls back to the flat-pattern's own overall dimension only when
    // it doesn't (mesh-inference-only parts). Tonnage uses the SAME
    // recommendedBendTonnage formula/real UTS that machine selection's
    // pressBrakeRequirement uses — sized to this one longest bend, not
    // summed across bendCount (a brake bends one line at a time).
    const smRealBendLengths = realBendLengthsMm(fg);
    const smBendLength = smRealBendLengths.length > 0
      ? Math.max(...smRealBendLengths)
      : (bendCount > 0 ? (((item as any).maxLength ?? 200) as number) : 200);
    // 0, not a plausible-looking tonnage guess, when UTS is unavailable (grade
    // matches no approved family) — resolveStrokeLookupTonnage already prefers
    // the selected machine's real capacity over this estimate, so 0 correctly
    // falls through to "no requirement known" rather than fabricating one.
    const smRequiredTonnage = bendCount > 0
      ? Math.ceil(recommendedBendTonnage(smUtsMpa, sheetThicknessMm, smBendLength) ?? 0)
      : 0;
    // Stroke time is a property of the MACHINE, not of this one bend's
    // minimum required force — see resolveStrokeLookupTonnage's own doc
    // comment. Uses the selected press brake's real tonnage capacity
    // (mhr_records.max_tonnage, live DB) when machine selection resolved
    // one; falls back to the required-force estimate otherwise.
    const smStrokeTonnage = this.rates.resolveStrokeLookupTonnage(smRequiredTonnage, mhrRates.pressBrake);

    // Resolve all lookup tables in parallel. Each (besides laser, which already carries its
    // own dataFound) now reports whether it found real DB data or fell back to a generic
    // constant — surfaced as a warning below rather than silently blended into the total.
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
        // Technology (smLaserTechnology, resolved above) tracks the SAME
        // machine smLaserPowerW came from — never the class-wide candidate
        // independently (see that variable's own doc comment for why).
        ? this.smLookup.getLaserParams(grade, sheetThicknessMm, smLaserPowerW, smLaserTechnology)
        // MISSING_MACHINE_DATA — no real power_kw for this machine (warned
        // above). Never guess a wattage to run the query anyway.
        : Promise.resolve({ cuttingSpeedMPerMin: 0, pierceTimeMin: 0, kerfMm: 0, dataFound: false }),
      this.smLookup.getHandlingTime(
        // Use gross weight estimate for handling lookup
        flatPatternAreaMm2 * sheetThicknessMm / 1e9 * materialDensityKgM3 * 1.05,
      ),
      this.smLookup.getToolSetupTime('brake', Math.min(smBendLength, 500)),
      bendCount > 0
        ? this.smLookup.getManualStrokeTimeForPressBrake(sheetThicknessMm, smStrokeTonnage, strokeComplexity, mhrRates.pressBrake.machineName)
        : Promise.resolve({
            secondsPerBend: 0,
            dataFound: true,
            resolution: { table: 'sm_lookup_manual_stroke', policy: 'EXACT_MATCH' as const, queryParams: [], matchedRow: null, nearestRows: [] },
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
    // Tapping/counterbore/countersink/PEM/burring/ream setup times — see
    // migration 416. A key absent from the DB table falls back to its own
    // default-rates.ts constant inside cost-engine.ts (disclosed below).
    const smOpSetupMinByOp = {
      tapping:        this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'tapping').minutes,
      counterbore:    this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'counterbore').minutes,
      countersink:    this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'countersink').minutes,
      pem_insertion:  this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'pem_insertion').minutes,
      burring:        this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'burring').minutes,
      ream:           this.smLookup.resolveOpSetupMin(smOpSetupTimesResult, 'ream').minutes,
    };
    for (const op of ['tapping', 'counterbore', 'countersink', 'pem_insertion', 'burring', 'ream'] as const) {
      if (!smOpSetupTimesResult.dataFound.has(op)) {
        materialWarnings.push(`Setup time for '${op}' from fallback — seed sm_lookup_op_setup_time for this operation.`);
      }
    }
    // Total stroke time across all bends — kept separate from the per-bend value so
    // buildPressBrakeFeatureBreakdown can use the exact same real per-bend figure below.
    const smStrokeTimeSec = smStrokeResult.secondsPerBend * bendCount;

    // Laser cycle time — evaluated from the real "Sheet Metal - Laser Cutting
    // Manufacturing" DB calculator's Cutting Time/Piercing Time/Total Time
    // formulas (the exact same formulas the interactive "Edit Process Cost"
    // calculator dialog runs), seeded with the same real CAD/DB-lookup values
    // resolved above — not re-implemented as a second hardcoded formula in
    // cost-engine.ts. See evaluateCalculatorFields() and cost-engine.ts's
    // Laser Cutting block, which falls back to its own inline arithmetic only
    // if this returns undefined (e.g. laserParams unavailable).
    const smLaserCalc = (cutLengthMm > 0 || pierceCount > 0)
      ? await this.resolvePhysicsQuantity(accessToken, {
          // Root-caused 2026-09-10: this was hardcoded 'fiber_laser' even
          // though smLaserTechnology/smLaserParams above already resolve
          // per the ACTUAL selected machine (fiber or co2). Harmless while
          // co2_laser had zero real data (any gap looked the same either
          // way), but wrong on its face — a real co2 machine's calculator
          // resolution and gap context must come from its own real
          // process_calculator_mappings row (machine_class=co2_laser,
          // migration 722), not fiber_laser's, now that migration 727 seeds
          // real co2 cutting-speed/pierce-time data behind it.
          machineClass: smLaserTechnology === 'co2' ? 'co2_laser' : 'fiber_laser',
          process: 'Laser Cutting',
          targetFieldNames: ['Total Time'],
          seedScope: {
            'Cutting Length': cutLengthMm,
            'No Of Starts': pierceCount,
            ...(smLaserParams.dataFound ? {
              'Cutting Speed': smLaserParams.cuttingSpeedMPerMin,
              'Piercing Time Per Start': smLaserParams.pierceTimeMin,
            } : {}),
          },
          seedProvenance: {
            'Cutting Length': 'CAD feature extraction — total cut path length',
            'No Of Starts': 'CAD feature extraction — pierce/start count',
            // "estimated" is a deriveConfidence() marker word — a power drawn
            // from disclosed model-spec seed data (not this unit's own
            // verified nameplate) must never let this line read as
            // 'verified' just because a real, sourced row was found for it.
            'Cutting Speed': `sm_lookup_laser_cut (laser_technology=${smLaserTechnology}) — ${grade || 'material'}, ${sheetThicknessMm}mm sheet` +
              (smLaserPowerEstimated ? ` at an ESTIMATED (not verified) machine power` : ''),
            'Piercing Time Per Start': `sm_lookup_laser_cut (laser_technology=${smLaserTechnology}) — same row as Cutting Speed`,
          },
          seedRefs: laserCutSeedRefs(smLaserParams),
          lookupTableByField: {
            'Cutting Speed': 'sm_lookup_laser_cut',
            'Piercing Time Per Start': 'sm_lookup_laser_cut',
          },
          // When power itself isn't on file, sm_lookup_laser_cut is never
          // even queried (getLaserParams isn't called — see smLaserPowerW's
          // ternary above) — the generic gap template's default "no rows on
          // file for this table" would misreport a genuine upstream
          // MISSING_MACHINE_DATA block (already warned separately) as if it
          // were a table-coverage gap. Supplying the real reason here (still
          // through LookupResolution's own real queryParams field, not a
          // separate ad-hoc string) makes the Calculation Trace panel show
          // the actual blocker instead of a misleading "add a row" message.
          ...(smLaserPowerW == null ? {
            lookupResolutions: {
              'Cutting Speed': {
                table: 'sm_lookup_laser_cut',
                policy: await this.smLookup.resolveLookupPolicy('sm_lookup_laser_cut', 'INTERPOLATE'),
                queryParams: [{
                  column: 'laser_power_w',
                  value: `unknown — ${smLaserMachineName ?? 'the selected laser'} has no verified power_kw on file (never inferred from its name)`,
                }],
                matchedRow: null,
                nearestRows: [],
              },
            },
          } : {}),
        })
      : this.emptyPhysicsResult(['Total Time']);
    const smLaserCycleTimeSec = smLaserCalc.outputs['Total Time'];

    // Press brake cycle/setup time — evaluated from the real "Sheet Metal -
    // Bending Manufacturing" DB calculator's Cycle Time / Setup Time formulas.
    // Migrations 377/443/444 keep this calculator's own formula multiplying
    // by bend count itself: Cycle Time = ({Time Per Stroke} * {No Of Bends})
    // + ({Sheet Loading Time} * 60). 'Time Per Stroke' (renamed from the
    // field's original name 'Stroke Time Per Bend' via an interactive
    // Calculator Builder edit — see migration 443) is therefore fed the RAW,
    // single-bend value (smStrokeResult.secondsPerBend), NOT a pre-multiplied
    // total — the formula itself does the multiplication. 'Shoulder Width' mirrors
    // the same 8×thickness approximation already used just above for
    // smRequiredTonnage, so this evaluation is internally consistent with the
    // tonnage this part was already sized against.
    const smBendCalc = bendCount > 0
      ? await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'press_brake',
          process: 'Press Brake',
          targetFieldNames: ['Cycle Time', 'Setup Time'],
          seedScope: {
            Thickness: sheetThicknessMm,
            'Bending Line Length': smBendLength,
            'Shoulder Width': bendShoulderWidthMm(sheetThicknessMm),
            // Omitted entirely (not passed as undefined) when the real stroke-
            // time lookup found no matching row — leaves the formula unable
            // to resolve this symbol, so resolvePhysicsQuantity correctly
            // reports a real LookupGap instead of a guessed number. UTS is
            // omitted the same way when the grade has no verified or approved-
            // family value (P0.7 — no mild-steel 410 MPa fallback here anymore).
            ...(smUtsMpa != null ? { UTS: smUtsMpa } : {}),
            'No Of Bends': bendCount,
            ...(smStrokeResult.dataFound ? { 'Time Per Stroke': smStrokeResult.secondsPerBend } : {}),
            ...(smHandlingResult.dataFound ? { 'Sheet Loading Time': smHandlingMin } : {}),
            ...(smBrakeSetupResult.dataFound ? { 'Tool Loading Time': smBrakeSetupMin } : {}),
            'Lot Size': batchSize,
          },
          seedProvenance: {
            Thickness: 'BOM sheet thickness',
            'Bending Line Length': smRealBendLengths.length > 0
              ? `CAD feature extraction — longest of ${smRealBendLengths.length} bend lines`
              : (((item as any).maxLength != null) ? 'CAD/BOM part geometry — max length (flat-pattern proxy: no per-bend lengths in this analysis)' : 'Default (200mm, no CAD length available)'),
            'Shoulder Width': `8 × sheet thickness: ${BEND_SHOULDER_RULE_SOURCE}`,
            UTS: 'raw_materials — material grade Ultimate Tensile Strength (verified DB value, or an approved material-family default; omitted when neither is available)',
            'No Of Bends': 'CAD/drawing feature extraction — bend count',
            'Time Per Stroke': this.rates.describeStrokeTimeProvenance(sheetThicknessMm, strokeComplexity, smStrokeResult.resolution, smStrokeResult.roundedFromTonnage),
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
            stroke: smStrokeResult, handling: smHandlingResult, toolSetup: smBrakeSetupResult,
            material: materialRecord, utsFromRecord: utsSource === 'db', machineName: mhrRates.pressBrake.machineName, uts: { mpa: smUtsMpa, grade },
            thickness: {
              mm: sheetThicknessMm,
              ref: sheetThicknessRef({ scenarioOverrides: item.scenarioOverrides, detectedMm: summary.sheetThicknessMm, bomMm: item.sheetThicknessMm }),
            },
          }),
        })
      : this.emptyPhysicsResult(['Cycle Time', 'Setup Time']);
    const smBendCycleTimeSec = smBendCalc.outputs['Cycle Time'];
    const smBendSetupTimeMin = smBendCalc.outputs['Setup Time'];

    if (!smHandlingResult.dataFound) {
      materialWarnings.push('Material handling time from fallback — seed sm_lookup_handling_time for accurate estimates.');
    }
    if (!smBrakeSetupResult.dataFound) {
      materialWarnings.push('Press brake tool setup time from fallback — seed sm_lookup_tool_setup for accurate estimates.');
    }
    if (bendCount > 0 && !smStrokeResult.dataFound) {
      materialWarnings.push('Press brake stroke time from fallback — seed sm_lookup_manual_stroke for accurate cycle times.');
    }
    if (!smSamplingResult.dataFound) {
      // "from fallback" implied a substituted rate; there is none. getSamplingRate
      // returns 0 when sm_lookup_sampling_plan has no row for this batch size, so
      // the QA-sampling term contributes nothing and the gap is what is reported.
      materialWarnings.push(
        'No sampling plan on file for this batch size — inspection sampling is unresolved and adds no cost. ' +
        'Seed sm_lookup_sampling_plan for this batch size to quote it.',
      );
    }
    if (!smInspectionResult.dataFound) {
      materialWarnings.push('Per-piece inspection time from fallback — seed sm_lookup_inspection_time for this complexity tier.');
    }

    const smTappingCalc = await this.resolveTappingCycleTimeSec(accessToken, threads, sheetThicknessMm, grade);

    // Deslag / deburr — the selected machine (Deslag or Manual Deburr, ranked
    // by cost per part) priced with its own real time per mm of burr edge.
    const smDeburrCalc = await this.resolveDeburrCalc(accessToken, mhrRates.deburring);
    const smDeburrCycleTimeSec = smDeburrCalc.outputs['Total Time'];

    // ── Feature-driven secondary hole operations ──────────────────────────────
    // Counterboring / Countersinking / PEM Insertion / Hole Extrusion (Burring)
    // physics, resolved by the SAME method getRouteComparison uses. This block
    // used to live inline here, which is precisely why the route comparison
    // could not offer these operations at all: it had no way to obtain their
    // inputs, so every route silently dropped them.
    // Hoisted here (used both by the resolver call below and by the
    // computeCostSummary input further down) — previously declared lower.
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
      thicknessRef: sheetThicknessRef({ scenarioOverrides: item.scenarioOverrides, detectedMm: summary.sheetThicknessMm, bomMm: item.sheetThicknessMm }),
      utsRef: utsRef({ material: materialRecord, fromRecord: utsSource === 'db', mpa: smUtsMpa, grade }),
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


    // Compute nesting if we have flat pattern dimensions.
    // Prefer the cad-engine's true unfolded flat-pattern bounding rectangle
    // (summary.flatPatternBoundingLengthMm/WidthMm, from its 2D unfold
    // solver) over the folded 3D part's own maxLength/maxWidth -- for any
    // bent part these are two genuinely different rectangles (unfolding
    // adds developed length at each bend), so packing against the folded
    // envelope overcounts real nesting capacity. Only fall back to the
    // folded box when the unfold solver couldn't resolve a layout for this
    // part -- disclosed via nestingDimensionSource/Confidence below, never
    // silent.
    const blankLMm = ((item as any).maxLength ?? 0) as number;
    const blankWMm = ((item as any).maxWidth ?? 0) as number;
    const trueFlatLMm = Number((summary as any).flatPatternBoundingLengthMm ?? 0);
    const trueFlatWMm = Number((summary as any).flatPatternBoundingWidthMm ?? 0);
    const nestingDims = resolveNestingDimensions(trueFlatLMm, trueFlatWMm, blankLMm, blankWMm);
    const { source: nestingDimensionSource, confidence: nestingDimensionConfidence } = nestingDims;
    const nestLMm = nestingDims.lengthMm;
    const nestWMm = nestingDims.widthMm;
    const hasValidDimensions = nestLMm > 0 && nestWMm > 0 && sheetThicknessMm > 0 && materialDensityKgM3 > 0;
    // Net weight resolves through the "Sheet Metal - Net Material Usage"
    // calculator (physics_key='sheet_metal_net_usage') -- the SAME real
    // formula this line always computed (area × thickness / 1e9 × density),
    // now the calculator's own authoritative implementation instead of a
    // second, independent copy of the arithmetic here. If the calculator
    // mapping genuinely isn't resolvable yet (gap), fall back to computing
    // the identical formula directly -- never a degraded approximation, and
    // never a silent $0 that would break every downstream nesting/costing
    // calculation below.
    const smNetWeightCalc = hasValidDimensions
      ? await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'sheet_metal_net_usage',
          process: 'Net Usage',
          targetFieldNames: ['Net Usage'],
          seedScope: {
            'Flat Pattern Area': flatPatternAreaMm2,
            'Thickness': sheetThicknessMm,
            'Material Density': materialDensityKgM3,
          },
          seedProvenance: {
            'Flat Pattern Area': 'CAD flat-pattern geometry',
            'Thickness': 'Effective CAD thickness (override-aware)',
            'Material Density': 'raw_materials lookup',
          },
          seedRefs: {
            ...materialSeedRefs(materialRecord, { 'Material Density': 'densityKgM3' }),
            Thickness: sheetThicknessRef({ scenarioOverrides: item.scenarioOverrides, detectedMm: summary.sheetThicknessMm, bomMm: item.sheetThicknessMm }),
          },
        })
      : null;
    const smNetWeightKg = !hasValidDimensions
      ? 0
      : smNetWeightCalc?.outputs['Net Usage'] ??
        (flatPatternAreaMm2 * sheetThicknessMm / 1e9) * materialDensityKgM3;
    const smPartAllowanceMm = hasValidDimensions
      ? computePartAllowanceMm(await this.smLookup.getPartSpacingTable(), sheetThicknessMm)
      : null;
    // The sheet the part is nested on: the selected fiber laser's own
    // nominal sheet, else the reference standard sheet.
    const smNestingSheet = hasValidDimensions
      ? await this.nesting.resolveNestingSheet(mhrRates.fiberLaser?.machineName)
      : null;
    let smNestingResult = hasValidDimensions && smNetWeightKg > 0 && smPartAllowanceMm != null && smNestingSheet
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

    // Real (true-shape) nest is the material-costing source of truth --
    // evaluated across EVERY viable standard sheet (never rectangle-grid-
    // prefiltered) and selected by lowest gross weight/part, per
    // resolveTrueShapeNestCosting's own doc comment. Rectangle-grid
    // (smNestingResult, computed above, unchanged) is kept as-is and used
    // ONLY as the disclosed fallback when no real outline exists yet or
    // every true-shape candidate genuinely fails.
    let smNestingMethod: 'true_shape' | 'rectangle_grid_fallback' = 'rectangle_grid_fallback';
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
    if (hasValidDimensions && smNetWeightKg > 0 && smPartAllowanceMm != null && smNestingSheet) {
      const nestingSheet = smNestingSheet;
      const partAllowanceMm = smPartAllowanceMm;
      const hasQty = typeof batchSize === 'number' && batchSize > 0;
      // Gross usage resolves through the "Sheet Metal - Gross Material Usage
      // (Nesting)" calculator (physics_key='sheet_metal_gross_usage_nesting')
      // -- the SAME resolveTrueShapeNestCosting evaluation this always ran,
      // now the calculator's own authoritative implementation. If the
      // calculator mapping itself isn't resolvable yet (calculatorId null --
      // e.g. its migration hasn't been applied to this DB yet), fall back to
      // calling the underlying evaluation directly: never a degraded
      // approximation, never a regression versus today's behavior, just a
      // temporary loss of the calculator-audit-trail metadata below until
      // the migration lands. A genuine domain gap from a RESOLVED calculator
      // (no verified CAD outline, or every candidate sheet failed) keeps
      // falling through to the pre-existing, separately-labeled
      // rectangle-grid fallback exactly as it always has.
      const trueShapeCalc = await this.resolvePhysicsQuantity(accessToken, {
        machineClass: 'sheet_metal_gross_usage_nesting',
        process: 'Gross Usage',
        targetFieldNames: [
          'Selected Sheet Width', 'Selected Sheet Length', 'Parts Per Sheet', 'Sheet Weight',
          'Gross Weight Per Part', 'Scrap Weight Per Part', 'Utilisation',
          ...(hasQty ? ['Sheets Required', 'Planned Parts', 'Excess Positions', 'Actual Batch Gross Material'] : []),
        ],
        seedScope: {
          'Thickness': sheetThicknessMm,
          ...(smShearStrengthMpa != null ? { 'Shear Strength': smShearStrengthMpa } : {}),
          'Net Weight Per Part': smNetWeightKg,
          'Material Density': materialDensityKgM3,
          'Edge Allowance': EDGE_ALLOWANCE_MM,
          'Sheet Width': nestingSheet.widthMm,
          'Sheet Length': nestingSheet.lengthMm,
          ...(hasQty ? { 'Batch Quantity': batchSize } : {}),
        },
        seedProvenance: {
          'Thickness': 'Effective CAD thickness (override-aware)',
          'Shear Strength': 'raw_materials lookup',
          'Net Weight Per Part': 'Sheet Metal - Net Material Usage calculator',
          'Material Density': 'raw_materials lookup',
          'Edge Allowance': 'Sheet Metal Calculators default (memory/Sheetmetal/Sheet_Metal_Calculators.md)',
          'Sheet Width': nestingSheet.source,
          'Sheet Length': nestingSheet.source,
          ...(hasQty ? { 'Batch Quantity': 'Order/batch quantity' } : {}),
        },
        seedRefs: {
          ...materialSeedRefs(materialRecord, { 'Material Density': 'densityKgM3', 'Shear Strength': 'shearStrengthMpa' }),
          Thickness: sheetThicknessRef({ scenarioOverrides: item.scenarioOverrides, detectedMm: summary.sheetThicknessMm, bomMm: item.sheetThicknessMm }),
          ...(hasQty ? { 'Batch Quantity': { kind: 'costingInput' as const, field: 'batchSize' as const } } : {}),
          // The net weight is the Net Material Usage calculator's result (the fallback formula, when that calculator is not mapped, has no steps).
          ...(smNetWeightCalc?.outputs['Net Usage'] != null
            ? { 'Net Weight Per Part': { kind: 'calculation' as const, name: 'Sheet Metal - Net Material Usage', evidence: 'flat_pattern_area' as const, steps: smNetWeightCalc.trace } }
            : {}),
          ...(nestingSheet.fromStandardSheet
            ? { 'Sheet Width': smVariableRef('standardSheetWidth'), 'Sheet Length': smVariableRef('standardSheetLength') }
            : {}),
        },
        itemId: item.id,
        userId,
      });

      const trueShape = trueShapeCalc.calculatorId === null
        // Safety net: calculator mapping not resolvable (e.g. migration not
        // yet applied to this DB) -- call the same underlying evaluation the
        // calculator itself wraps, exactly as before this reroute existed.
        ? await this.nesting.resolveTrueShapeNestCosting(
            item.id, summary, smNetWeightKg, materialDensityKgM3, sheetThicknessMm,
            partAllowanceMm, EDGE_ALLOWANCE_MM, userId, accessToken, nestingSheet, (item.featureGraph as any)?.classification,
          )
        : trueShapeCalc.gap
          ? { selection: null as null, reason: trueShapeCalc.gap.gapType === 'unsupported_operation' ? trueShapeCalc.gap.reason : `${trueShapeCalc.gap.gapType} — see calculator ${trueShapeCalc.calculatorId}` }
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
        const trueScrapWeightPerPartKg = Math.max(0, best.grossWeightPerPartKg - smNetWeightKg);
        const trueGrossMaterialCost = best.grossWeightPerPartKg * materialCostPerKg;
        const trueScrapRecoveryCost = trueScrapWeightPerPartKg * (smScrapPricePerKg ?? 0) * 0.90;
        const trueNetMaterialCost = Math.max(0, trueGrossMaterialCost - trueScrapRecoveryCost);
        const trueSheetsRequired = hasQty ? Math.ceil(batchSize / best.partsPerSheet) : undefined;
        materialWarnings.push(
          `Material cost computed from the real flat-pattern silhouette nest (cad-engine), evaluated across ` +
          `all viable standard sheet sizes -- selected ${best.sheetWidthMm}x${best.sheetLengthMm}mm at ` +
          `${best.partsPerSheet} parts/sheet, ${best.utilisationPct}% utilization (net/gross weight).`,
        );
        smNestingResult = smNestingResult ? {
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
          plannedParts: trueSheetsRequired != null ? best.partsPerSheet * trueSheetsRequired : undefined,
          excessPositions: trueSheetsRequired != null ? best.partsPerSheet * trueSheetsRequired - batchSize : undefined,
          actualBatchGrossMaterialKg: trueSheetsRequired != null
            ? Math.round(trueSheetsRequired * best.sheetWeightKg * 1000) / 1000
            : undefined,
        } : undefined;
      } else {
        smNestingFallbackReason = trueShape.reason;
        materialWarnings.push(`Material cost computed from rectangle-grid nesting (fallback) -- ${trueShape.reason}.`);
      }
    }

    // Surface treatment is a shared secondary operation (appendSecondaryOperations), not an engine line.
    const smTreatment = null;
    const smSurfaceTreatmentDbRate = null;
    const smProcessIdentities = await this.rates.resolveProcessIdentities(accessToken, [
      mhrRates.laser.machineClass,
      mhrRates.pressBrake.machineClass,
      mhrRates.deburring.machineClass,
      mhrRates.tapping.machineClass,
      mhrRates.drillPress.machineClass,
      mhrRates.pemPress.machineClass,
      mhrRates.holeForming.machineClass,
      mhrRates.inspection.machineClass,
    ], family);

    // ── Inspection candidates — real CAD + drawing-intelligence data only ─────
    // See costing/inspection-engine.ts: fields are populated only where real
    // data exists today (per-hole diameter is real; per-hole tolerance/
    // criticality and bend angle are not extracted anywhere in the sheet-metal
    // pipeline yet — both already-disclosed gaps, not fabricated here either).
    const smBendRadiiForInspection = (fg?.summary?.bendRadii ?? []) as number[];
    const smInspectionHoles = smHoleDiameters.length > 0
      ? smHoleDiameters.map((d) => ({ diameterMm: d }))
      : Array.from({ length: boundedFeatureCount(holeCount) }, () => ({}));
    const smInspectionBends = smRealBendLengths.length > 0
      ? smRealBendLengths.map((len, i) => ({ lengthMm: len, radiusMm: smBendRadiiForInspection[i] }))
      : Array.from({ length: boundedFeatureCount(bendCount) }, () => ({}));
    const smDrawingIntel = (item.drawingIntelligence ?? null) as Record<string, any> | null;
    // GD&T: STEP-model PMI, else drawing callouts (resolveGdtCallouts).
    // Full GdtCallout[] (not just type/toleranceMm): the engine's own
    // escalation math reads only those two fields, but the emitted line
    // needs datum/source/faceIds too, for the Manufacturing Process tree.
    const smGdtCallouts = resolveGdtCallouts(fg, item.drawingIntelligence);
    const smCmmRate = await this.rates.resolveCmmSpecificRate(accessToken, location, rates, materialWarnings);
    const smGenericInspectionRate = await this.rates.resolveGenericInspectionRate(accessToken, location, rates, materialWarnings);

    // Manufacturing Physics Calculator architecture: Inspection's real
    // sampling/method-escalation/per-feature-time decisions stay in
    // planInspection() (legitimate real input resolution, same role Press
    // Brake's tonnage calc plays elsewhere) — the final cycle-time SUM comes
    // from the real "Sheet Metal - Inspection" DB calculator via
    // resolvePhysicsQuantity, not a second, independent addition in this
    // file or cost-engine.ts.
    const smInspectionInput: InspectionInput = {
      holes: smInspectionHoles,
      bends: smInspectionBends,
      sheetThicknessMm,
      hasOverallDimensions: blankLMm > 0 && blankWMm > 0 && (((item as any).maxHeight ?? 0) as number) > 0,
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
          // Each check time with its row of inspection_operation_defaults and where that time comes from (migration 1163).
          seedProvenance: inspectionSeedProvenance(smInspectionPlan),
          seedRefs: inspectionSeedRefs(smInspectionPlan, smInspectionInput),
        });
    const smInspectionLineResult = finalizeInspectionLine(smInspectionInput, smInspectionPlan, {
      cycleTimeSec: smInspectionCalc.outputs['Total Time'],
      calculatorId: smInspectionCalc.calculatorId,
      calculatorVersion: smInspectionCalc.calculatorVersion,
      gap: smInspectionCalc.gap,
      confidence: smInspectionCalc.confidence,
    });

    // Manufacturing Physics Calculator architecture: Reaming cycle time
    // comes from the real "Machining - Reaming" DB calculator ONLY (real
    // rigid-reaming physics — RPM from cutting speed/diameter, machining
    // time from feed rate, using real HSS reaming speed/feed data — see
    // default-rates.ts's REAM_SURFACE_SPEED_M_MIN_BY_MATERIAL for
    // citations), one call per real hole-diameter group (mirrors
    // Counterboring's aggregation). Same part-level trigger/approximation as
    // before (tightTolerance < threshold -> ream ALL holes) — only the time
    // PHYSICS changed, not the scoping.
    // Reaming physics moved into resolveSecondaryHoleOperationInputs alongside
    // the other feature-driven hole operations, so route comparison resolves it
    // the same way this path does.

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
        // New lookup-driven inputs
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
        directLaborRatePerHr:  mhrRates.directLaborRate  ?? undefined,
        qaInspectorRatePerHr:  mhrRates.qaInspectorRate  ?? undefined,
        // Feature-driven secondary hole operations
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
      smResult.geometryProvenance = { bendSource: geo.bendSource, blankAreaSource: geo.blankAreaSource };
    }
    this.attachMachineSelections(smResult.processLines, mhrRates);
    // Attach eMithran-style feature breakdowns to laser + press brake + deburr lines
    {
      const bendRadii = (fg?.summary?.bendRadii ?? []) as number[];
      const laserLine = smResult.processLines.find((l) => l.process === 'Laser Cutting');
      if (laserLine) {
        laserLine.featureBreakdown = this.buildLaserFeatureBreakdown(
          cutLengthMm, pierceCount, smLaserParams,
        );
        if (smLaserCalc.trace.length) laserLine.calculationTrace = smLaserCalc.trace;
      }
      const pbLine = smResult.processLines.find((l) => l.process === 'Press Brake');
      if (pbLine) {
        pbLine.featureBreakdown = this.buildPressBrakeFeatureBreakdown(
          bendCount, bendRadii,
          smStrokeResult.dataFound ? smStrokeResult.secondsPerBend : null,
          smHandlingMin,
        );
        if (smBendCalc.trace.length) pbLine.calculationTrace = smBendCalc.trace;
      }
      const deburrLine = smResult.processLines.find((l) => l.process === 'Deburring');
      if (deburrLine) {
        deburrLine.featureBreakdown = this.buildDeburrFeatureBreakdown(mhrRates.deburring);
        if (smDeburrCalc.trace.length) deburrLine.calculationTrace = smDeburrCalc.trace;
      }
      const tappingLine = smResult.processLines.find((l) => l.process === 'Tapping');
      if (tappingLine) {
        tappingLine.featureBreakdown = this.buildTappingFeatureBreakdown(threads, sheetThicknessMm, grade);
        if (smTappingCalc.trace.length) tappingLine.calculationTrace = smTappingCalc.trace;
      }
      // Counterboring / Countersinking: the calculation of each, one calculator run per hole diameter (resolveHoleOperationCycleTimeSec).
      for (const [process, calc] of [['Counterboring', smCounterboreCalc], ['Countersinking', smCountersinkCalc]] as const) {
        const holeLine = smResult.processLines.find((l) => l.process === process);
        if (holeLine && calc.trace.length) holeLine.calculationTrace = calc.trace;
      }
      const pemLine = smResult.processLines.find((l) => l.process === 'PEM Insertion');
      if (pemLine) {
        pemLine.featureBreakdown = this.buildPemFeatureBreakdown(smThroughHoleGroups, smPemResolved);
      }
    }
    // P0.2: process_cost_records is the applied-quote authority (Manufacturing
    // Process section, Excel export, BOM/project rollups, and the AI assistant
    // all already treat it this way -- see plan doc). Once a route has been
    // applied for this part, Cost Summary must show THAT persisted result for
    // its cutting/bending lines, not a fresh live recompute -- which, for
    // cutting, only ever knows how to fabricate a Laser Cutting line, even
    // after the user applied Turret Punch or Waterjet. Scoped to exactly the
    // two families where a live-vs-persisted divergence was found possible:
    // cutting (fiber_laser/co2_laser/turret_punch/waterjet -- mutually
    // exclusive alternatives for the same operation) and press_brake
    // (independently overridable via the Edit Process Cost dialog). Every
    // other resolvePhysicsQuantity-driven line (tapping, PEM, deburr, ...)
    // already uses the identical calculator call in both this method and
    // getRouteComparison(), so no divergence risk exists there -- not touched.
    const routeCoreProcessClasses = getRouteCoreProcessClasses();
    try {
      const client = this.databaseService.getClient(accessToken);
      const { data: appliedRows, error: appliedRowsError } = await client
        .from('process_cost_records')
        // The COMPLETE active generation. op_nbr/batch_size/location/notes are
        // what selectAppliedGeneration validates the snapshot against; currency +
        // cost_currency_basis (migration 707) are the denomination contract.
        // line_hourly_rate / line_labour_rate / engine_version /
        // setup_time_source are the costed-operation provenance (migration
        // 718). A column that is selected but never read is dead weight; a
        // column that is READ but never selected is silently undefined, which
        // is how buildLineFromAppliedRecord would quietly fall back to the
        // legacy direct_rate interpretation on every row. Both halves are
        // needed, so they are added here and in the reader together.
        // calculator_id / calculator_version / calculator_run (migration 1097): the calculation behind each cycle, read back onto the line.
        .select('op_nbr, machine_class, machine_name, mhr_id, operation, process_group, process_route, cycle_time, setup_time, direct_rate, setup_cost_per_part, total_cycle_cost_per_part, total_cost_per_part, currency, cost_currency_basis, batch_size, location, notes, line_hourly_rate, line_labour_rate, engine_version, setup_time_source, charge_basis, calculator_id, calculator_version, calculator_run')
        .eq('bom_item_id', id)
        .eq('is_active', true);
      // No machine_class filter. It used to be
      // .in('machine_class', [...getRouteCoreProcessClasses()]), which meant
      // secondary operations were never even fetched, so the Cost Guide could
      // only ever recompute them. An applied route is a complete snapshot, so
      // the read is now the complete active generation.
      //
      // getRouteCoreProcessClasses() itself is unchanged and still used for
      // route assembly and selection -- it is simply not what decides which
      // persisted operations are authoritative.
      // P0.6: the PostgREST client returns errors on the {error} field rather than
      // throwing -- this was previously never checked, so a real DB failure (not
      // "no applied route yet", a genuine query error) fell through indistinguishable
      // from the honest empty-result case, silently reverting to the live
      // pre-apply preview with no record anywhere that the applied-route read
      // actually failed. Logged, not thrown -- the live preview is still the
      // correct fallback behavior; only the silence was the bug.
      if (appliedRowsError) {
        this.logger.warn(
          `process_cost_records lookup failed for bom_item ${id} -- falling back to live pre-apply preview: ${appliedRowsError.message}`,
          'BOMItemsService',
        );
      } else if (appliedRows && appliedRows.length > 0) {
        // An applied route is a COMPLETE snapshot: the whole active generation
        // is authoritative, or none of it is.
        //
        // This replaced a per-row partition that overlaid only the core
        // cutting/forming classes and let every secondary operation be
        // recomputed live. Measured on item 83e8d472: Standard Press, Deburring
        // and PEM matched exactly, but the persisted CMM row (machine_rate 0,
        // written when no inspection resource resolved) read 0.21 while the
        // live engine resolved a $40/hr bench and charged 0.39 -- the entire
        // 0.18 gap between the persisted generation and the Cost Guide total.
        // Two of the three secondary lines agreeing by luck is exactly what
        // made the hybrid dangerous.
        //
        // selectAppliedGeneration fails closed: an incomplete, mixed,
        // wrong-batch, wrong-location or wrong-currency generation yields the
        // live summary with a reason, never a blend of the two.
        const verdict = selectAppliedGeneration(
          appliedRows as unknown as AppliedProcessCostRecord[],
          {
            summaryCurrency: locInfo.code,
            resolvedBatchSize: costingInputs.batchSize,
            resolvedLocation: location,
          },
        );
        if (verdict.usable) {
          // Detect drift BEFORE the overlay replaces the live lines: this is the
          // only moment both the snapshot and the engine's current answer exist
          // side by side.
          //
          // The snapshot still wins -- a rate that resolves differently must
          // never move an applied quote. But a stale snapshot must not be
          // invisible either: item 83e8d472 carried a CMM row written with
          // machine_rate 0 while an inspection bench had been on file since
          // July, and neither silently recomputing it (the old hybrid) nor
          // silently freezing it tells anyone. So it is disclosed, and re-apply
          // is the explicit refresh.
          const drift = detectAppliedGenerationDrift(
            verdict.rows, smResult.processLines, getProcessLabelForClass(),
          );
          Object.assign(smResult, applyPersistedRouteToSummary(
            smResult,
            verdict.rows,
            getProcessLabelForClass(),
          ));
          if (drift.length > 0) {
            const detail = drift
              .map((d) => `${d.process} costed ${d.persistedTotalCost} in the applied route, ` +
                          `currently ${d.liveTotalCost}`)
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
          // Server-side and auditable. Showing live values where a route was
          // applied is a real change in what the user sees, so it must never be
          // silent -- surfacing it in the response DTO is a follow-up.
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
      // No applied route yet (first-time costing, nothing in process_cost_records
      // for this item) is NOT expected to reach here (an empty/no-row result is
      // not an exception) -- this catch is for a genuine thrown error (e.g.
      // applyPersistedRouteToSummary itself throwing on malformed data).
      this.logger.warn(
        `Applied-route overlay threw for bom_item ${id} -- falling back to live pre-apply preview: ${e instanceof Error ? e.message : String(e)}`,
        'BOMItemsService',
      );
    }
    // The catalog operations each step performs on the part CAD features. Attached HERE, after the
    // applied-route overlay above: the overlay replaces the live lines with lines rebuilt from the saved
    // process records, and anything attached before it was lost for every part with an applied route
    // (the Manufacturing Process tree then fell back to its legacy Flat Pattern / bend-radius rows).
    // Runs on whichever lines the summary ends up with, live or applied.
    smResult.warnings.push(...await this.smCatalogOperations.attach({
      lines: smResult.processLines,
      features: (fg?.feature_graph_v2?.features ?? []) as SheetMetalFeature[],
      threads,
      thicknessMm: sheetThicknessMm,
      family,
      accessToken,
    }));
    await this.attachSavedMachineExplanations(smResult.processLines, id, accessToken, location);
    this.rates.appendRateWarnings(smResult, location);
    this.overrides.applyCostOverrides(smResult, costOverrides);
    if (costOverrides.size > 0) smResult.costOverrides = Object.fromEntries(costOverrides);
    // Stock sheets the Nest view offers (it ranks them by yield and
    // recommends the best 3): see resolveNestCandidateSheets.
    const smCandidateSheets = flatPatternAreaMm2 > 0 && sheetThicknessMm > 0
      ? await this.nesting.resolveNestCandidateSheets(mhrRates.fiberLaser, smNestingSheet)
      : [];
    if (flatPatternAreaMm2 > 0 && sheetThicknessMm > 0 && materialDensityKgM3 > 0) {
      if (smNestingResult) {
        smResult.blankSpec = {
          form:           'sheet',
          ...(smCandidateSheets.length ? { candidateSheets: smCandidateSheets } : {}),
          sizeLabel:      `${smNestingResult.sheetWidthMm}×${smNestingResult.sheetLengthMm}×${sheetThicknessMm}mm (${smNestingResult.partsPerSheet} parts/sheet)`,
          grossWeightKg:  smNestingResult.grossWeightPerPartKg,
          netWeightKg:    smNestingResult.grossWeightPerPartKg - smNestingResult.scrapWeightPerPartKg,
          utilizationPct: smNestingResult.utilisationPct,
          wasteKg:        smNestingResult.scrapWeightPerPartKg,
          wasteCost:      smNestingResult.scrapWeightPerPartKg * materialCostPerKg,
          nestingDimensionSource,
          nestingDimensionConfidence,
          // Theoretical per-position basis for grossWeightKg above.
          sheetWidthMm:   smNestingResult.sheetWidthMm,
          sheetLengthMm:  smNestingResult.sheetLengthMm,
          partsPerSheet:  smNestingResult.partsPerSheet,
          ...(smNestingSheet ? { sheetSource: smNestingSheet.source } : {}),
          ...(smPartAllowanceMm != null ? { kerfMm: smPartAllowanceMm } : {}),
          edgeMarginMm:   EDGE_ALLOWANCE_MM,
          // The FULL physical stock-sheet weight -- see BlankSpecDto's own
          // doc comment for why this is exposed separately from
          // grossWeightKg (which is already per-part).
          sheetWeightKg:  smNestingResult.sheetWeightKg,
          // Actual batch sheet consumption -- distinct from grossWeightKg,
          // never used to derive it. See NestingResult's own doc comment.
          sheetsRequired:             smNestingResult.sheetsRequired,
          plannedParts:               smNestingResult.plannedParts,
          excessPositions:            smNestingResult.excessPositions,
          actualBatchGrossMaterialKg: smNestingResult.actualBatchGrossMaterialKg,
          nestingMethod: smNestingMethod,
          ...(smNestingFallbackReason && { nestingFallbackReason: smNestingFallbackReason }),
          // Present only once the "Sheet Metal - Gross Material Usage
          // (Nesting)" calculator's mapping is resolvable on this DB (see
          // resolvePhysicsQuantity's calculatorId===null safety net above) --
          // absent, never fabricated, until that migration is applied.
          ...(smCalculatorId && { calculatorId: smCalculatorId }),
          ...(smCalculatorVersion != null && { calculatorVersion: smCalculatorVersion }),
          ...(smCalculationTrace && { calculationTrace: smCalculationTrace }),
          ...(smCalculatorConfidence && { confidence: smCalculatorConfidence }),
        };
      } else {
        const effL = blankLMm > 0 ? blankLMm : Math.sqrt(flatPatternAreaMm2);
        const effW = blankLMm > 0
          ? (blankWMm > 0 ? blankWMm : flatPatternAreaMm2 / blankLMm)
          : Math.sqrt(flatPatternAreaMm2);
        smResult.blankSpec = {
          form:           'sheet',
          ...(smCandidateSheets.length ? { candidateSheets: smCandidateSheets } : {}),
          sizeLabel:      `${Math.round(effL)}×${Math.round(effW)}×${sheetThicknessMm}mm`,
          grossWeightKg:  smResult.grossWeightKg,
          netWeightKg:    smResult.sustainability.netWeightKg,
          utilizationPct: smResult.sustainability.materialUtilizationPct,
          wasteKg:        Math.max(0, smResult.grossWeightKg - smResult.sustainability.netWeightKg),
          wasteCost:      smResult.sustainability.wasteCostInr,
        };
      }
    }
    return {
      ...this.withholdCostsUntilScenarioApplied(
        this.normalizeCostSummaryToCurrency(smResult, rates, locInfo.code, item.scenarioOverrides),
        scenarioApplied,
      ),
      resolvedInputs: costingInputs,
    };
  }

  /**
   * Route comparison for a die-cast part: High Pressure and Gravity Die
   * Casting, each a complete route (getCostSummary forced to that process).
   * The recommendation is the cheapest feasible one (chooseDieCastingProcess
   * with no Cost Guide override), the same rule Auto routing quotes.
   * Values are already in the display currency (getCostSummary normalizes).
   */
  private async dieCastingRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const processes = [...DIE_CASTING_PROCESSES];
    const local = processes.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const summaries = await Promise.all(processes.map((p, i) =>
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, p, local[i], 'die_cast')));
    const choice = summaries[0]!.dieCastingProcess;
    const auto = choice ? chooseDieCastingProcess(choice.options, null) : null;
    const routes: RouteResultDto[] = processes.map((p, i) => {
      const s = summaries[i]!;
      const option = s.dieCastingProcess?.options.find((o) => o.process === p) ?? null;
      // A summary that priced nothing (no material grade) has no process options: not feasible, and the missing input is the reason.
      const unpriced = unpricedReason(s);
      const feasible = !unpriced && option?.feasible !== false;
      const gaps = findRouteDataGaps(s.processLines);
      return {
        routeId: dieCastingRouteId(p),
        routeLabel: p,
        processFamily: 'cutting',
        toolingVolumeNote: null,
        autoRoutable: true, // cutting-family route: always eligible, as before
        processLines: s.processLines,
        materialCost: s.materialCost,
        abrasiveCost: 0,
        totalProcessCost: s.totalProcessCost,
        totalCost: feasible ? s.totalCost : null,
        isFeasible: feasible,
        dataComplete: gaps.length === 0,
        dataGaps: gaps,
        cycleTimes: { cuttingMin: 0, pressBrakeMin: 0, tappingMin: 0, deburrMin: 0, totalMin: s.cycleTimes.totalMin },
        badges: { lowestCost: auto?.chosen === p && auto.chosenBy === 'auto', fastest: false, bestQuality: false },
        capability: {
          cuttingCapable: feasible, pressBrakeCapable: feasible, overallCapable: feasible, confidence: 'high',
          estimatedTonnage: null, reasonCodes: unpriced ? ['INPUT_MISSING'] : [], warnings: feasible ? [] : [unpriced ?? option?.detail ?? 'not feasible'],
        },
        warnings: [...(option ? [`${p}: ${option.detail}`] : []), ...s.warnings],
        ratesSource: s.ratesSource,
      };
    });
    // The same routes in the factory local currency, for apply-route to persist.
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: local[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = local[0]!.localCurrency;
    }
    const first = summaries[0]!;
    return {
      bomItemId: id,
      batchSize: first.batchSize,
      recommendedRouteId: auto && auto.chosenBy === 'auto' ? dieCastingRouteId(auto.chosen) : null,
      materialCost: first.materialCost,
      materialGrade: first.materialGrade,
      grossWeightKg: first.grossWeightKg,
      materialCostPerKg: first.materialCostPerKg,
      materialSource: first.materialSource,
      routes,
      comparisonWarnings: auto?.chosenBy === 'none_feasible' ? ['No die-casting process is feasible for this part.'] : [],
      currency: first.currency ?? 'USD',
      currencySymbol: first.currencySymbol ?? '$',
      ...(first.toUsdRate != null ? { toUsdRate: first.toUsdRate } : {}),
      ...(first.usdToDisplayRate != null ? { usdToDisplayRate: first.usdToDisplayRate } : {}),
      resolvedInputs: first.resolvedInputs,
    };
  }

  /**
   * A forged part's route comparison: every forging route (hydraulic press, hammer, mechanical press, open die, ring rolling), each the full Cost
   * Summary priced on that route, as the die-casting processes are. The recommended one is the route the quote chose, so they cannot disagree.
   */
  private async forgingRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = FORGING_ROUTES.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, 'forged'),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], 'forged')),
    ]);
    const routes = keys.map((key, i) => forgingRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.forging?.complete ? forgingRouteId(quote!.forging.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No forging route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * A composite part's route comparison: every layup route (hand layup, tape layup, fiber placement), each the full Cost Summary priced on
   * that route, as the forging routes are. The recommended one is the route the quote chose, so they cannot disagree.
   */
  private async compositesRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = COMPOSITES_ROUTES.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, 'composite'),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], 'composite')),
    ]);
    const routes = keys.map((key, i) => compositesRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.composites?.complete ? compositesRouteId(quote!.composites.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No layup route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * An insert-molded part (Assembly Molding): every load method priced on the insert press the part needs, the inserts loaded every shot
   * (overlapped on a rotary or shuttle table), the route forced (comparison), set in the Cost Guide, or the cheapest complete one quoted.
   */
  private async priceInsertMolding(a: {
    id: string; item: BOMItemResponseDto; imInput: InjectionMoldingCostInput; mhrRates: Awaited<ReturnType<RateResolutionService['resolveMHRRates']>>;
    accessToken: string; location: string; batchSize: number; forceRoute?: string;
  }): Promise<CostSummaryDto> {
    const client = this.databaseService.getClient(a.accessToken);
    const candidate = a.mhrRates.insertInjectionMolding.selection?.balanced?.candidate;
    const press = candidate?.machineId ? (await this.plasticReferenceService.getPressRecords(client, [candidate.machineId])).get(candidate.machineId) ?? null : null;
    const pressInput: InjectionMoldingCostInput = {
      ...a.imInput,
      mhrRate: a.mhrRates.insertInjectionMolding,
      machineClampTonnes: candidate?.capability?.maxTonnage ?? null,
      machineShotCapacityG: candidate?.capability?.shotCapacityGrams ?? null,
      pressTiming: press,
      goodPartYield: press?.goodPartYield ?? null,
    };
    const inserts = insertsOf(await componentsOf(await this.items.findChildren(a.id, a.accessToken), async (grade) => {
      const d = await this.items.materialDensity(grade, a.accessToken);
      return d.density_g_cm3 != null && d.density_g_cm3 > 0 ? d.density_g_cm3 * 1000 : null;
    }), a.item.scenarioOverrides, a.imInput.signals?.insertCount ?? null);
    const inputs = this.insertMoldingService
      ? await this.insertMoldingService.inputs(client, a.accessToken, a.location)
      : { ok: false as const, missing: ['the insert molding service is not available'] };
    if (!inputs.ok) {
      const reason = `Insert loading cannot be costed: ${inputs.missing.join('; ')}`;
      return { ...appendLines(computeInjectionMoldedCostSummary(pressInput), [gapLine('Insert Pick and Place', INSERT_MOLDING_PROCESS_GROUP, 'assembly_molding_insert_pick_and_place', reason)]), warnings: [reason] };
    }
    // Only a rotary or shuttle table is a table: the press records also say "No table".
    const rawTable = press?.tableConfiguration ?? null;
    const tableConfiguration = isTablePress(rawTable) ? rawTable : null;
    const pressName = press?.record?.name ?? a.mhrRates.insertInjectionMolding.machineName ?? null;
    const usdToLocal = a.imInput.usdToLocal ?? 1;
    const routes = priceInsertRoutes({
      ...inputs, inserts, batchSize: a.batchSize,
      costContext: { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 },
      press: { name: pressName, tablePress: isTablePress(tableConfiguration), record: press?.record ?? null, tableConfiguration: rawTable },
      toLocal: (l) => (usdToLocal === 1 ? l : lineToLocal(l, usdToLocal)),
      // The molding's insert operations (the pull test) count the inserts the loading loads: BOM, Cost Guide or CAD.
      // Each load method prices every cavity layout the insert press holds (its loading grows with the cavities) and keeps the lowest cost per part.
      runEngine: (shot) => costMoldOnPresses({
        ...pressInput, shotCycle: shot, inserts,
        signals: { ...pressInput.signals, insertCount: inserts.reduce((n, i) => n + i.perPart, 0) || (pressInput.signals?.insertCount ?? 0) },
      }, [{
        mhrRate: pressInput.mhrRate, machineClampTonnes: pressInput.machineClampTonnes ?? null, machineShotCapacityG: pressInput.machineShotCapacityG ?? null,
        pressTiming: pressInput.pressTiming ?? null, goodPartYield: pressInput.goodPartYield ?? null,
        tieBarXMm: candidate?.capability?.tieBarXMm ?? null, tieBarYMm: candidate?.capability?.tieBarYMm ?? null,
      }]).result,
      appendLines,
    });
    const chosen = chooseInsertRoute(routes, a.forceRoute ?? (a.item.scenarioOverrides?.[INSERT_MOLDING_ROUTE_KEY] as string | undefined));
    // One short line each: the Workflow Builder lists every route with its cost, so the note does not repeat them.
    const why = a.forceRoute ? 'route comparison'
      : routes.some((r) => r.key === a.item.scenarioOverrides?.[INSERT_MOLDING_ROUTE_KEY]) ? 'set in the Cost Guide'
      : 'cheapest complete route';
    const quoteNote = chosen.complete || a.forceRoute ? `Insert molding: ${chosen.label} quoted (${why}).` : 'Insert molding: no load method is fully costed yet.';
    const toolingNote = isTablePress(tableConfiguration)
      ? `${String(tableConfiguration)} table: the second lower mold half is not in the tooling cost.`
      : null;
    return {
      ...chosen.summary,
      warnings: [quoteNote, ...(toolingNote ? [toolingNote] : []), ...chosen.summary.warnings],
      insertMolding: {
        route: chosen.key, routeLabel: chosen.label, complete: chosen.complete, inserts,
        cadInsertCandidates: a.imInput.signals?.insertCount ?? null,
        loaderName: chosen.loaderName, loadSecPerPart: chosen.loadSecPerPart,
        press: {
          name: pressName, tableConfiguration, tablePress: isTablePress(tableConfiguration),
          // No press selected: the selector's own reasons (the part's clamp, shot, tie bars or daylight against the insert presses).
          // What is wrong with the material itself (a metal, 3D-printing feedstock) is the reason first; the selector's comes after.
          reasons: candidate?.machineId ? [] : [
            ...(materialGapOf(chosen.summary) ? [materialGapOf(chosen.summary)!] : []),
            ...(a.mhrRates.insertInjectionMolding.selection?.balanced?.reasons ?? ['HR Rates has no insert molding press for this location']),
          ],
        },
        moldingCycleSec: chosen.moldingCycleSec, shotSec: chosen.shotSec, toolingNote,
        options: routes.map((r) => ({
          route: r.key, label: r.label, complete: r.complete, totalCost: r.complete ? r.summary.totalCost : null,
          reason: r.complete ? null : r.summary.processLines.filter((l) => l.physicsGap).map((l) => `${l.process}: ${l.physicsGap && 'reason' in l.physicsGap ? l.physicsGap.reason : 'not costed'}`).join('; '),
        })),
      },
    };
  }

  /**
   * A multi-shot molded part (Assembly Plastic Molding; decisions 2026-11-19). The shots are its BOM children that are moldable plastics (each its
   * own CAD and material), else the part and the Cost Guide's extra materials (each a share of its volume); its other children are components
   * loaded by Pick and Place. Each press orientation is a route, priced on the cheapest press of it that molds the shots
   * (plastic-molding/multi-shot/multi-shot.ts); the cheapest complete route is quoted unless one is set.
   */
  private async priceMultiShot(a: {
    id: string; item: BOMItemResponseDto; grade: string | null; imInput: InjectionMoldingCostInput;
    shotInputOf: (item: BOMItemResponseDto, grade: string | null) => Promise<InjectionMoldingCostInput>;
    accessToken: string; location: string; batchSize: number; forceRoute?: string;
  }): Promise<CostSummaryDto> {
    const client = this.databaseService.getClient(a.accessToken);
    // The part alone with the molding a gap: the reason it cannot be priced as multi-shot, never an injection quote in its place.
    // The multi-shot breakdown still comes with it: the Cost Guide shows the shots so far, so the second can be added there.
    const notPriced = (reason: string, shotsSoFar?: MultiShotShot[]): CostSummaryDto => {
      const base = computeInjectionMoldedCostSummary(a.imInput);
      const shots = shotsSoFar ?? [{ name: a.item.name, source: 'part' as const, itemId: a.id, grade: a.grade, volumePct: null, input: a.imInput }];
      // The molding step stays where the injection line was, ahead of the trimming after it: the route reads in the order the part is made.
      const at = Math.max(0, base.processLines.findIndex((l) => l.process === 'Injection Molding'));
      const withGap = appendLines({ ...base, processLines: base.processLines.filter((l) => l.process !== 'Injection Molding') },
        [gapLine('Multi-Shot Molding', MULTI_SHOT_PROCESS_GROUP, MULTI_SHOT_PRESS_CLASS, reason)]);
      const gap = withGap.processLines[withGap.processLines.length - 1]!;
      return {
        ...withGap,
        processLines: [...withGap.processLines.slice(0, at), gap, ...withGap.processLines.slice(at, -1)],
        warnings: [reason],
        multiShot: {
          route: '', routeLabel: '', complete: false,
          shots: shots.map((s) => ({ name: s.name, source: s.source, itemId: s.itemId, grade: s.grade, volumePct: s.volumePct, volumeMm3: Math.round(s.input.volume), cycleSec: null, clampT: null, shotGppsG: null })),
          components: [],
          press: { name: null, orientation: null, units: null, stations: null, rotatingStack: false, indexSec: null, reasons: [reason] },
          cycleSec: null, loaderName: null, loadSecPerPart: null, options: [],
        },
      };
    };
    const inputs = this.multiShotService
      ? await this.multiShotService.inputs(client, a.accessToken, a.location)
      : { ok: false as const, missing: ['the multi-shot service is not available'] };
    if (!inputs.ok) return notPriced(`Multi-shot molding cannot be costed: ${inputs.missing.join('; ')}`);

    // The shots and the components, from the BOM.
    const children = await this.items.findChildren(a.id, a.accessToken);
    const childShots: MultiShotShot[] = [];
    const componentChildren: BOMItemResponseDto[] = [];
    for (const c of children) {
      const input = await a.shotInputOf(c, c.materialGrade ?? null);
      const moldable = input.materialClamp?.injectionPressureMaxMpa != null && !isMetalType(input.materialType) && (c.volume ?? 0) > 0;
      if (moldable) childShots.push({ name: c.name, source: 'bom', itemId: c.id, grade: c.materialGrade ?? null, volumePct: null, input });
      else componentChildren.push(c);
    }
    const entries = shotEntriesOf(a.item.scenarioOverrides);
    let shots: MultiShotShot[];
    if (childShots.length >= 2) {
      shots = childShots;
    } else {
      // The part is the first shot (its own material, the volume the extra shots leave), then the Cost Guide's materials, else a single shot child.
      const extraPct = entries.reduce((t, e) => t + e.volumePct, 0);
      const firstPct = entries.length > 0 ? 100 - extraPct : null;
      const scaled = (pct: number | null): BOMItemResponseDto => (pct == null ? a.item : { ...a.item, volume: (a.item.volume ?? 0) * pct / 100 } as BOMItemResponseDto);
      const part: MultiShotShot = { name: a.item.name, source: 'part', itemId: a.id, grade: a.grade, volumePct: firstPct, input: firstPct == null ? a.imInput : await a.shotInputOf(scaled(firstPct), a.grade) };
      const extra = await Promise.all(entries.map(async (e, i): Promise<MultiShotShot> => ({
        name: `Shot ${i + 2}`, source: 'cost_guide', itemId: null, grade: e.grade, volumePct: e.volumePct, input: await a.shotInputOf(scaled(e.volumePct), e.grade),
      })));
      shots = extraPct > 0 && extraPct < 100 ? [part, ...extra] : childShots.length === 1 ? [part, childShots[0]!] : [part];
    }
    // One shot is still molded and priced, on the multi-shot press (every press takes it), never refused (the user's decision 2026-11-20,
    // Apply never fails): the second shot, not given, is a No Cost Feature until it is added.
    const oneShotReason = 'Second shot: none given, so it is not costed and the part is priced as its one shot on the multi-shot press. Add the shots as '
      + 'BOM children (each with its CAD and material), or a second material in the Cost Guide.';
    const missingShot = shots.length < 2 ? noCostFeatureLine({ reason: oneShotReason, processGroup: MULTI_SHOT_PROCESS_GROUP }) : null;
    // What each shot needs of a press, as the injection engine derives it from its material and geometry.
    const needs: ShotNeed[] = shots.map((shot) => {
      const im = computeInjectionMoldedCostSummary(shot.input).injectionMolding;
      return { clampT: im?.clampRequiredT ?? null, shotGppsG: im?.shotRequiredG ?? null, reason: null };
    });
    const components: MoldInsert[] = (await componentsOf(componentChildren, async (g) => {
      const d = await this.items.materialDensity(g, a.accessToken);
      return d.density_g_cm3 != null && d.density_g_cm3 > 0 ? d.density_g_cm3 * 1000 : null;
    })).map((c) => ({ id: c.id, name: c.name, perPart: c.quantity, massKg: c.massKg, source: 'bom' as const }));

    const usdToLocal = a.imInput.usdToLocal ?? 1;
    const routes = priceMultiShotRoutes({
      shots, needs, presses: inputs.presses, components, batchSize: a.batchSize,
      loading: {
        ref: inputs.ref, spec: inputs.spec, calculators: inputs.calculators, loaders: inputs.loaders,
        costContext: { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 },
      },
      mold: { surfaceAreaMm2: shots.reduce((t, s) => t + (s.input.surfaceArea > 0 ? s.input.surfaceArea : 0), 0), designHoursFactor: MULTI_SHOT_DESIGN_HOURS_FACTOR, tryouts: inputs.tryouts },
      onPress: (shot, press) => ({
        ...shot.input,
        // The engine works in the factory currency; HR Rates are USD (as the loader line is converted by toLocal).
        mhrRate: {
          rate: (press.machine.machineRatePerHr ?? 0) * usdToLocal, source: press.machine.machineRatePerHr != null ? 'mhr_database' : 'no_db_rate',
          machineClass: MULTI_SHOT_PRESS_CLASS, machineName: press.machine.name, commodityCode: null,
          labourRate: press.machine.labourRatePerHr != null ? press.machine.labourRatePerHr * usdToLocal : null, operators: press.machine.operators ?? 1,
          // The press's own setup (mhr_records.setup_time_hr: 2 / 3 / 4 h by its injection units), as Apply persists it.
          setupTimeHr: press.machine.setupTimeHr,
        },
        // A multi-shot part's inserts are the components loaded every shot (not the CAD's insert candidates): they decide the insert operations.
        signals: { ...shot.input.signals, insertCount: components.reduce((t, c) => t + c.perPart, 0) },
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
    const chosen = chooseMultiShotRoute(routes, a.forceRoute ?? (a.item.scenarioOverrides?.[MULTI_SHOT_ROUTE_KEY] as string | undefined));
    const why = a.forceRoute ? 'route comparison'
      : routes.some((r) => r.key === a.item.scenarioOverrides?.[MULTI_SHOT_ROUTE_KEY]) ? 'set in the Cost Guide' : 'cheapest complete route';
    const quoteNote = chosen.complete || a.forceRoute ? `Multi-shot molding: ${chosen.label} quoted (${why}).` : 'Multi-shot molding: no press orientation is fully costed yet.';
    const p = chosen.press;
    const moldGap = chosen.summary.processLines.find((l) => l.machineClass === MULTI_SHOT_PRESS_CLASS && l.physicsGap);
    return {
      ...chosen.summary,
      ...(missingShot ? { processLines: [...chosen.summary.processLines, missingShot] } : {}),
      warnings: [quoteNote, ...(missingShot ? [oneShotReason] : []), ...chosen.summary.warnings],
      multiShot: {
        route: chosen.key, routeLabel: chosen.label, complete: chosen.complete,
        shots: shots.map((s, i) => ({
          name: s.name, source: s.source, itemId: s.itemId, grade: s.grade, volumePct: s.volumePct, volumeMm3: Math.round(s.input.volume),
          cycleSec: chosen.shotCycles[i] ?? null, clampT: needs[i]!.clampT, shotGppsG: needs[i]!.shotGppsG,
        })),
        components: components.map((c) => ({ id: c.id, name: c.name, perPart: c.perPart, massKg: c.massKg })),
        press: {
          name: p?.machine.name ?? null, orientation: p?.orientation ?? null, units: p?.units ?? null, stations: p?.stations ?? null,
          rotatingStack: p?.rotatingStack ?? false, indexSec: p?.indexSec ?? null,
          reasons: p ? [] : [moldGap?.physicsGap && 'reason' in moldGap.physicsGap ? moldGap.physicsGap.reason : 'No multi-shot press molds the shots.'],
        },
        cycleSec: chosen.cycleSec, loaderName: chosen.loaderName, loadSecPerPart: chosen.loadSecPerPart,
        options: routes.map((r) => ({
          route: r.key, label: r.label, complete: r.complete, totalCost: r.complete ? r.summary.totalCost : null,
          reason: r.complete ? null : r.summary.processLines.filter((l) => l.physicsGap).map((l) => `${l.process}: ${l.physicsGap && 'reason' in l.physicsGap ? l.physicsGap.reason : 'not costed'}`).join('; '),
        })),
      },
    };
  }

  /** A multi-shot molded part's route comparison: each press orientation, the full Cost Summary priced on it. The recommended one is the quote's. */
  private async multiShotRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = MULTI_SHOT_ROUTES.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i])),
    ]);
    const routes = keys.map((key, i) => multiShotRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.multiShot?.complete ? multiShotRouteId(quote!.multiShot.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No multi-shot route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * A Multi-Spindle Machining part's route comparison: the 6-spindle, 8-spindle and twin-spindle routes, each the full Cost Summary priced on
   * that route. The recommended one is the route the quote chose.
   */
  private async multiSpindleRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: MultiSpindleRouteKey[] = MULTI_SPINDLE_ROUTES.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i])),
    ]);
    const routes = keys.map((key, i) => multiSpindleRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.multiSpindle?.complete ? multiSpindleRouteId(quote!.multiSpindle.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No multi-spindle route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * An insert-molded part's route comparison: each load method the full Cost Summary priced on it. The recommended one is the route the quote chose.
   */
  private async insertMoldingRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = INSERT_MOLDING_ROUTES.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i])),
    ]);
    const routes = keys.map((key, i) => insertMoldingRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.insertMolding?.complete ? insertMoldingRouteId(quote!.insertMolding.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No insert molding route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * An assembly's Cost Summary: its own work, priced by the assembly engine on its children (assembly-cost.service.ts), in the location's
   * currency and then the display currency, with the Cost Guide's cost overrides applied like any quote.
   */
  private async assemblyCostSummary(
    item: BOMItemResponseDto, costingInputs: ReturnType<typeof resolveCostingInputs>, location: string, accessToken: string,
    forceRoute?: string, localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
  ): Promise<CostSummaryResponseDto> {
    const { batchSize } = costingInputs;
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];
    const rates = await this.exchangeRateService.getSnapshot(accessToken, await this.items.organizationOfItem(item.id, accessToken));
    const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
    const [costOverrides, children] = await Promise.all([
      this.overrides.fetchCostOverrides(item.id, accessToken, location),
      this.items.findChildren(item.id, accessToken),
    ]);
    const assembly: AssemblyCostResult = this.assemblyCostService
      ? await this.assemblyCostService.price({
        client: this.databaseService.getClient(accessToken), accessToken, location, item, children,
        // The density the rest of costing weighs a part by (material_density_lookup, then the caller's raw materials), g/cm³ to kg/m³.
        densityOf: async (grade) => {
          const d = await this.items.materialDensity(grade, accessToken);
          return d.density_g_cm3 != null && d.density_g_cm3 > 0 ? d.density_g_cm3 * 1000 : null;
        },
        ...(forceRoute ? { forceRoute } : {}),
        overrides: item.scenarioOverrides, batchSize, usdToLocal,
        costContext: { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 },
      })
      : { materialOfParts: false, route: null, routes: [], gaps: [], components: [], joints: [], note: null, missing: ['the assembly cost service is not available'], warnings: [] };
    const result = {
      ...buildAssemblyCostSummary({ assembly, batchSize, warnings: [], ratesSource: RATES_SOURCE_LABEL }),
      currency: locInfo.code, currencySymbol: locInfo.symbol, toUsdRate: 1,
    } as CostSummaryDto & { costOverrides?: Record<string, unknown> };
    this.overrides.applyCostOverrides(result, costOverrides);
    if (costOverrides.size > 0) result.costOverrides = Object.fromEntries(costOverrides);
    if (localLinesOut) {
      localLinesOut.lines = JSON.parse(JSON.stringify(result.processLines)) as ProcessLineCost[];
      localLinesOut.localCurrency = locInfo.code;
    }
    return { ...this.normalizeCostSummaryToCurrency(result, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
  }

  /** A printed circuit board's quote (costing/pcb): every fabrication route priced, the quoted one in the summary. */
  private async pcbCostSummary(
    item: BOMItemResponseDto, costingInputs: ReturnType<typeof resolveCostingInputs>, location: string, accessToken: string,
    forceRoute?: string, localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
  ): Promise<CostSummaryResponseDto> {
    const { batchSize, annualVolume, productionLifeYears } = costingInputs;
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];
    const rates = await this.exchangeRateService.getSnapshot(accessToken, await this.items.organizationOfItem(item.id, accessToken));
    const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
    const costOverrides = await this.overrides.fetchCostOverrides(item.id, accessToken, location);
    const summary = ((item.featureGraph as { summary?: Record<string, unknown> } | undefined)?.summary ?? {});
    // The board's components as BOM children (their purchase cost is their own rollup): they say the board is assembled when no Pick Place file does.
    const bomComponents = (await this.items.findChildren(item.id, accessToken)).reduce((s, c) => s + (Number(c.quantity) > 0 ? Number(c.quantity) : 1), 0);
    const pcb: PcbCostResult = this.pcbCostService
      ? await this.pcbCostService.price({
        client: this.databaseService.getClient(accessToken), accessToken, location,
        geometry: (summary['pcbGeometry'] ?? null) as PcbGeometrySummary | null,
        modelGeometry: (summary['pcbModelGeometry'] ?? null) as PcbModelGeometry | null, modelName: item.file3dPath ? item.file3dPath.split('/').pop()!.replace(/^\d+_/, '') : null,
        ...(forceRoute ? { forceRoute } : {}),
        overrides: item.scenarioOverrides, batchSize, annualVolume: annualVolume ?? null,
        amortizationParts: annualVolume && productionLifeYears ? annualVolume * productionLifeYears : null, usdToLocal, bomComponents,
        costContext: { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 },
      })
      : { route: null, routes: [], gaps: [], part: null, stackup: null, nest: null, finishOptions: [], assembly: null, note: null, missing: ['the PCB cost service is not available'], warnings: [] };
    const result = {
      ...buildPcbCostSummary({ pcb, batchSize, warnings: [], ratesSource: RATES_SOURCE_LABEL }),
      currency: locInfo.code, currencySymbol: locInfo.symbol, toUsdRate: 1,
    } as CostSummaryDto & { costOverrides?: Record<string, unknown> };
    this.overrides.applyCostOverrides(result, costOverrides);
    if (costOverrides.size > 0) result.costOverrides = Object.fromEntries(costOverrides);
    if (localLinesOut) {
      localLinesOut.lines = JSON.parse(JSON.stringify(result.processLines)) as ProcessLineCost[];
      localLinesOut.localCurrency = locInfo.code;
    }
    return { ...this.normalizeCostSummaryToCurrency(result, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
  }

  /** A printed circuit board's route comparison: each fabrication route the full Cost Summary priced on that route. */
  private async pcbRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: PcbRouteKey[] = PCB_ROUTES.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, PCB_FAMILY),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], PCB_FAMILY)),
    ]);
    const routes = keys.map((key, i) => pcbRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.pcb?.complete && quote!.pcb.route ? pcbRouteId(quote!.pcb.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: 0,
      materialCostPerKg: 0,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No PCB route is both feasible and fully costed.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * An assembly's route comparison: each route (manual, robotic welding) the full Cost Summary priced on that route, as the additive routes
   * are. The recommended one is the route the quote chose.
   */
  private async assemblyRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = ASSEMBLY_ROUTES.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, ASSEMBLY_FAMILY),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], ASSEMBLY_FAMILY)),
    ]);
    const routes = keys.map((key, i) => assemblyRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.assembly?.complete && quote!.assembly.route ? assemblyRouteId(quote!.assembly.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: 0,
      materialGrade: quote!.materialGrade,
      grossWeightKg: 0,
      materialCostPerKg: 0,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No assembly route is both feasible and fully costed.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * A weldment's cost summary (Process Part Assembly): its components (the BOM children, or the part itself) welded as the Cost Guide's weld
   * table says, on the cheapest complete route or the one set (costing/part-assembly).
   */
  private async partAssemblyCostSummary(
    item: BOMItemResponseDto, costingInputs: ReturnType<typeof resolveCostingInputs>, location: string, accessToken: string,
    forceRoute?: string, localLinesOut?: { lines?: ProcessLineCost[]; localCurrency?: string },
  ): Promise<CostSummaryResponseDto> {
    const { batchSize } = costingInputs;
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO.Other;
    const rates = await this.exchangeRateService.getSnapshot(accessToken, await this.items.organizationOfItem(item.id, accessToken));
    const usdToLocal = locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code);
    const [costOverrides, children] = await Promise.all([
      this.overrides.fetchCostOverrides(item.id, accessToken, location),
      this.items.findChildren(item.id, accessToken),
    ]);
    const partAssembly: PartAssemblyCostResult = this.partAssemblyCostService
      ? await this.partAssemblyCostService.price({
        client: this.databaseService.getClient(accessToken), accessToken, location, item, children,
        // The density the rest of costing weighs a part by (material_density_lookup, then the caller's raw materials), g/cm³ to kg/m³.
        densityOf: async (grade) => {
          const d = await this.items.materialDensity(grade, accessToken);
          return d.density_g_cm3 != null && d.density_g_cm3 > 0 ? d.density_g_cm3 * 1000 : null;
        },
        ...(forceRoute ? { forceRoute } : {}),
        overrides: item.scenarioOverrides, batchSize, usdToLocal,
        costContext: { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 },
      })
      : {
        materialOfParts: false, route: null, routes: [], gaps: [], components: [], welds: [], weldment: { massKg: null }, thickness: { mm: null, source: '' },
        material: { name: null, cutCodeFamily: null }, note: null, missing: ['the Part Assembly cost service is not available'], warnings: [],
      };
    const result = {
      ...buildPartAssemblyCostSummary({ partAssembly, batchSize, warnings: [], ratesSource: RATES_SOURCE_LABEL }),
      currency: locInfo.code, currencySymbol: locInfo.symbol, toUsdRate: 1,
    } as CostSummaryDto & { costOverrides?: Record<string, unknown> };
    this.overrides.applyCostOverrides(result, costOverrides);
    if (costOverrides.size > 0) result.costOverrides = Object.fromEntries(costOverrides);
    if (localLinesOut) {
      localLinesOut.lines = JSON.parse(JSON.stringify(result.processLines)) as ProcessLineCost[];
      localLinesOut.localCurrency = locInfo.code;
    }
    return { ...this.normalizeCostSummaryToCurrency(result, rates, locInfo.code, item.scenarioOverrides), resolvedInputs: costingInputs };
  }

  /** A weldment's route comparison: each route (manual, robotic welding) the full Cost Summary priced on that route, as an assembly's are. */
  private async partAssemblyRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys = PART_ASSEMBLY_ROUTES.map((r) => r.key);
    const locals: { lines?: ProcessLineCost[]; localCurrency?: string }[] = keys.map(() => ({}));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, PART_ASSEMBLY_FAMILY),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], PART_ASSEMBLY_FAMILY)),
    ]);
    const routes = keys.map((key, i) => partAssemblyRouteFor(key, summaries[i]));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i].lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0].localCurrency;
    }
    const recommended = quote.partAssembly?.complete && quote.partAssembly.route ? partAssemblyRouteId(quote.partAssembly.route) : null;
    return {
      bomItemId: id,
      batchSize: quote.batchSize,
      recommendedRouteId: recommended,
      materialCost: 0,
      materialGrade: quote.materialGrade,
      grossWeightKg: 0,
      materialCostPerKg: 0,
      materialSource: quote.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No weldment route is both feasible and fully costed.'],
      currency: quote.currency ?? 'USD',
      currencySymbol: quote.currencySymbol ?? '$',
      ...(quote.toUsdRate != null ? { toUsdRate: quote.toUsdRate } : {}),
      ...(quote.usdToDisplayRate != null ? { usdToDisplayRate: quote.usdToDisplayRate } : {}),
      resolvedInputs: quote.resolvedInputs,
    };
  }

  /**
   * A bar and tube part's route comparison: saw and punch, and tube laser, each the full Cost Summary priced on that route, as the additive
   * routes are. The recommended one is the route the quote chose.
   */
  private async barTubeRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    // The routes of the part's kind (bought stock, plate or an extruded profile), as the quote lists them; the saw and laser when it lists none.
    const quote = await this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, 'bar_tube');
    const listed = (quote.barTube?.options ?? []).map((o) => o.route).filter((k): k is BarTubeRouteKey => BAR_TUBE_ROUTES.some((r) => r.key === k));
    const keys: BarTubeRouteKey[] = listed.length ? listed : ['saw', 'laser'];
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const summaries = await Promise.all(
      keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], 'bar_tube')),
    );
    const routes = keys.map((key, i) => barTubeRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.barTube?.complete ? barTubeRouteId(quote!.barTube.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No bar and tube route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * A blow molded or rotomolded part's route comparison: extrusion blow molding and rotational molding, each the full Cost Summary priced on
   * that route, as the additive routes are. The recommended one is the route the quote chose.
   */
  private async rotoBlowRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: RotoBlowRouteKey[] = ROTO_BLOW_ROUTES.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, 'roto_blow'),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], 'roto_blow')),
    ]);
    const routes = keys.map((key, i) => rotoBlowRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.rotoBlow?.complete ? rotoBlowRouteId(quote!.rotoBlow.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No Roto & Blow Molding route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * A hydroformed part's route comparison: Hydroform Deep Draw and Hydroform Fluid Cell, each the full Cost Summary priced on that route. The
   * recommended one is the route the quote chose (memory's rule, unless the Cost Guide sets one); the cheapest complete one is badged.
   */
  private async hydroformingRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: HydroformingRouteKey[] = HYDROFORMING_ROUTES.map((r) => r.key);
    const locals = keys.map((): { lines?: ProcessLineCost[]; localCurrency?: string } => ({}));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, 'sheet_metal'),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], 'sheet_metal')),
    ]);
    const routes = keys.map((key, i) => hydroformingRouteFor(key, summaries[i]));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i].lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0].localCurrency;
    }
    const recommended = quote.hydroforming?.complete ? hydroformingRouteId(quote.hydroforming.route) : null;
    const cheapest = routes.filter((r) => r.isFeasible && r.totalCost != null).sort((a, b) => (a.totalCost ?? 0) - (b.totalCost ?? 0))[0]?.routeId ?? null;
    return {
      bomItemId: id,
      batchSize: quote.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote.materialCost,
      materialGrade: quote.materialGrade,
      grossWeightKg: quote.grossWeightKg,
      materialCostPerKg: quote.materialCostPerKg,
      materialSource: quote.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === cheapest } })),
      comparisonWarnings: recommended ? [] : [`No ${HYDROFORMING_PROCESS_GROUP} route is both feasible and fully costed for this part.`],
      currency: quote.currency ?? 'USD',
      currencySymbol: quote.currencySymbol ?? '$',
      ...(quote.toUsdRate != null ? { toUsdRate: quote.toUsdRate } : {}),
      ...(quote.usdToDisplayRate != null ? { usdToDisplayRate: quote.usdToDisplayRate } : {}),
      resolvedInputs: quote.resolvedInputs,
    };
  }

  /**
   * A roll formed part's route comparison: the Scissor and the Blade Cut-Off line, each the full Cost Summary priced on that route. The recommended
   * one is the route the quote chose (memory's rule, unless the Cost Guide sets one); the cheapest complete one is badged.
   */
  private async rollFormingRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const keys: RollFormingRouteKey[] = ROLL_FORMING_ROUTES.map((r) => r.key);
    const locals = keys.map((): { lines?: ProcessLineCost[]; localCurrency?: string } => ({}));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, 'sheet_metal'),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], 'sheet_metal')),
    ]);
    const routes = keys.map((key, i) => rollFormingRouteFor(key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.rollForming?.complete ? rollFormingRouteId(quote!.rollForming.route) : null;
    const cheapest = routes.filter((r) => r.isFeasible && r.totalCost != null).sort((a, b) => (a.totalCost ?? 0) - (b.totalCost ?? 0))[0]?.routeId ?? null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === cheapest } })),
      comparisonWarnings: recommended ? [] : [`No ${ROLL_FORMING_PROCESS_GROUP} route is both feasible and fully costed for this part.`],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /**
   * A part built layer by layer: its route comparison, every build route of its domain (Additive Manufacturing: metal sintering, laser
   * sintering, material jetting, stereolithography; Rapid Prototyping: laser sintering, 3D printing, stereolithography), each the full Cost
   * Summary priced on that route, as the composites routes are. The recommended one is the route the quote chose.
   */
  private async additiveRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
    domain = ADDITIVE,
  ): Promise<RouteComparisonResponseDto> {
    const keys = domain.routes.map((r) => r.key);
    const locals = keys.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const [quote, ...summaries] = await Promise.all([
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, undefined, 'additive'),
      ...keys.map((key, i) => this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, key, locals[i], 'additive')),
    ]);
    const routes = keys.map((key, i) => additiveRouteFor(domain, key, summaries[i]!));
    if (localCurrencyOut) {
      localCurrencyOut.routes = routes.map((r, i) => ({ ...r, processLines: locals[i]!.lines ?? [] }));
      localCurrencyOut.localCurrency = locals[0]!.localCurrency;
    }
    const recommended = quote!.additive?.complete ? additiveRouteId(quote!.additive.route) : null;
    return {
      bomItemId: id,
      batchSize: quote!.batchSize,
      recommendedRouteId: recommended,
      materialCost: quote!.materialCost,
      materialGrade: quote!.materialGrade,
      grossWeightKg: quote!.grossWeightKg,
      materialCostPerKg: quote!.materialCostPerKg,
      materialSource: quote!.materialSource,
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === recommended } })),
      comparisonWarnings: recommended ? [] : ['No build route is both feasible and fully costed for this part.'],
      currency: quote!.currency ?? 'USD',
      currencySymbol: quote!.currencySymbol ?? '$',
      ...(quote!.toUsdRate != null ? { toUsdRate: quote!.toUsdRate } : {}),
      ...(quote!.usdToDisplayRate != null ? { usdToDisplayRate: quote!.usdToDisplayRate } : {}),
      resolvedInputs: quote!.resolvedInputs,
    };
  }

  /** A Casting part priced as each casting family; the one to quote, the note on how it was chosen, and its lines in the factory currency. */
  private async priceCastingFamilies(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number, forceDieCastingProcess?: string,
  ): Promise<{ family: string; chosen: CostSummaryResponseDto; note: string; local: { lines?: ProcessLineCost[]; localCurrency?: string } }> {
    const families = familiesOfProcessGroup(CASTING_PROCESS_GROUP);
    const locals = families.map(() => ({} as { lines?: ProcessLineCost[]; localCurrency?: string }));
    const summaries = await Promise.all(families.map((family, i) =>
      this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, forceDieCastingProcess, locals[i], family)));
    const { chosen, note } = chooseCastingFamily(families.map((family, i) => castingFamilyOption(family, summaries[i]!)));
    const at = families.indexOf(chosen.family);
    // The family that was priced, not the summary's own: a summary that could not be priced at all (no material grade) names no family.
    return { family: chosen.family, chosen: summaries[at]!, note, local: locals[at]! };
  }

  /**
   * A Casting part's route comparison: the routes of every casting process (both die-casting processes, sand, investment), each the full quote on
   * that process. The recommended one is the route of the family the quote chose, so the comparison and the quote cannot disagree.
   */
  private async castingRouteComparison(
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const args = [id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears] as const;
    const locals = [0, 1, 2].map(() => ({} as { routes?: RouteResultDto[]; localCurrency?: string }));
    const [quote, die, sand, investment] = await Promise.all([
      this.priceCastingFamilies(...args),
      this.dieCastingRouteComparison(...args, locals[0]),
      this.singleCastingRouteComparison('sand_cast', sandCastingRoute, 'The sand-casting route could not be fully costed for this part.', ...args, locals[1]),
      this.singleCastingRouteComparison('investment_cast', investmentCastingRoute, 'The investment casting route could not be fully costed for this part.', ...args, locals[2]),
    ]);
    const byFamily: Record<string, RouteComparisonResponseDto> = { die_cast: die, sand_cast: sand, investment_cast: investment };
    const quoted = byFamily[quote.family]!;
    if (localCurrencyOut) {
      localCurrencyOut.routes = locals.flatMap((l) => l.routes ?? []);
      localCurrencyOut.localCurrency = locals.find((l) => l.localCurrency)?.localCurrency;
    }
    const routes = [...die.routes, ...sand.routes, ...investment.routes];
    return {
      ...quoted,
      recommendedRouteId: quoted.recommendedRouteId,
      // One route is the cheapest of them all, not one per casting process.
      routes: routes.map((r) => ({ ...r, badges: { ...r.badges, lowestCost: r.routeId === quoted.recommendedRouteId } })),
      comparisonWarnings: [quote.note, ...(quoted.recommendedRouteId ? [] : ['No casting route is both feasible and fully costed for this part.'])],
    };
  }

  /**
   * The route comparison of a casting with one route (sand, investment): the cost summary as quoted, as that route; the local-currency lines are
   * what Apply saves.
   */
  private async singleCastingRouteComparison(
    family: string, routeOf: (summary: CostSummaryResponseDto) => RouteResultDto, incomplete: string,
    id: string, userId: string, accessToken: string,
    requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const local: { lines?: ProcessLineCost[]; localCurrency?: string } = {};
    const summary = await this.computeCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, undefined, local, family);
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
      ...(summary.usdToDisplayRate != null ? { usdToDisplayRate: summary.usdToDisplayRate } : {}),
      resolvedInputs: summary.resolvedInputs,
    };
  }

  /**
   * Route comparison: every candidate route (computeRouteComparison), each
   * with the same selected shared secondary operations appended, so a route's
   * total is what the quote would be on it.
   */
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
    const cmp = await this.computeRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    const item = await this.items.findOne(id, userId, accessToken);
    const sec = await this.resolveSecondaryOperations(item, cmp.resolvedInputs.location ?? requestedLocation, cmp.resolvedInputs.batchSize, accessToken, cmp.toUsdRate ?? 1);
    if (sec.lines.length === 0) return cmp;
    // The selected lines go on every route the part has (routesTakingSecondary); apply-route persists the local-currency routes, which carry
    // the same lines.
    if (localCurrencyOut?.routes) {
      const takesLocal = routesTakingSecondary(localCurrencyOut.routes);
      localCurrencyOut.routes = localCurrencyOut.routes.map((r) => (takesLocal(r) ? { ...r, processLines: [...r.processLines, ...sec.localLines] } : r));
    }
    const takes = routesTakingSecondary(cmp.routes);
    const extra = sec.lines.reduce((t, l) => t + l.totalCost, 0);
    return {
      ...cmp,
      routes: cmp.routes.map((r) => (takes(r) ? {
        ...r,
        processLines: [...r.processLines, ...sec.lines],
        totalProcessCost: r.totalProcessCost + extra,
        totalCost: r.totalCost != null ? r.totalCost + extra : null,
      } : r)),
    };
  }

  /**
   * The shared secondary operations of a part: every heat-treatment, surface-
   * treatment and other secondary option SecondaryProcessService prices for
   * it, the selection (saved scenario, else the drawing callouts) and the
   * selected ones as quote lines in the display currency (`conv` = location
   * to display rate).
   */
  private async resolveSecondaryOperations(item: any, location: string, batchSize: number, accessToken: string, conv: number) {
    const machineOverrides = await this.overrides.fetchMachineOverrides(item.id, accessToken, location);
    const all = await this.secondaryProcessService.compute({ item, location, batchSize, accessToken, organizationId: await this.items.organizationOfItem(item.id, accessToken), machineOverrides });
    const surfaceCallout = matchSurfaceTreatmentCallout(surfaceCalloutOf(item));
    const drawing: SecondarySelection = {
      heat: all.heatTreatmentCalloutProcess ? [all.heatTreatmentCalloutProcess] : [],
      surface: surfaceCallout ? [surfaceCallout] : [],
      other: all.chemicalMillingCallout ? all.chemicalMillingLines.filter((l) => l.status !== 'not_applicable').map((l) => l.process) : [],
    };
    const { selection, source } = resolveSecondarySelection(item.scenarioOverrides, drawing);
    const byGroup: Record<SecondaryGroup, SecondaryResultLike[]> = {
      heat: all.heatTreatmentLines,
      surface: all.surfaceLines,
      other: [...all.lines, ...all.chemicalMillingLines],
    };
    const lines: ProcessLineCost[] = [];
    const localLines: ProcessLineCost[] = [];
    const dtoGroup = (g: SecondaryGroup): SecondaryOptionDto[] => byGroup[g].map((r) => {
      const selected = selection[g].includes(r.process);
      if (selected) {
        lines.push(secondaryProcessLine(r, g, conv, batchSize));
        localLines.push(secondaryProcessLine(r, g, 1, batchSize));
      }
      return {
        process: r.process, status: r.status, reason: r.reason,
        costPerPart: r.status === 'costed' && r.local.costPerPart != null ? r.local.costPerPart * conv : null,
        fromDrawing: drawing[g].includes(r.process), selected,
        machineName: r.machine?.name ?? null,
        cycleTimeSec: r.status === 'costed' ? r.cycleTimeSec : null,
        ...(r.provisional ? { provisional: true } : {}),
      };
    });
    const dto: SecondaryOperationsDto = {
      source, heat: dtoGroup('heat'), surface: dtoGroup('surface'), other: dtoGroup('other'), dataWarnings: all.dataWarnings,
    };
    return { lines, localLines, dto, firstArticle: all.firstArticle };
  }

  /** Every candidate route of the part, in one scope, as computeCostSummary is. */
  private computeRouteComparison(...args: Parameters<BomItemCostingService['computeRouteComparisonInScope']>): ReturnType<BomItemCostingService['computeRouteComparisonInScope']> {
    return runWithRequestCache(() => this.inCostRegion(args[0], args[2], args[4], () => this.computeRouteComparisonInScope(...args)));
  }

  private async computeRouteComparisonInScope(
    id: string,
    userId: string,
    accessToken: string,
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
    /**
     * P1b-iv-c. When supplied, this is filled with the routes as the ENGINES
     * computed them -- factory-local currency, before
     * normalizeRouteComparisonToCurrency runs.
     *
     * applyRoute needs those, not the response values: the response is the
     * display currency, and persisting display money is what produced the
     * 83.5x double conversion. The returned response is unchanged, so no other
     * caller is affected, and the local values are never serialised to a
     * client -- conversion still happens exactly once, at the response edge.
     */
    localCurrencyOut?: { routes?: RouteResultDto[]; localCurrency?: string },
  ): Promise<RouteComparisonResponseDto> {
    const item = await this.items.findOne(id, userId, accessToken);

    // ── Canonical costing inputs ──────────────────────────────────────────────
    // Resolved ONCE, here, from the request + the persisted scenario + the
    // bom_items row. Everything below reads these; nothing downstream applies a
    // fallback of its own. See costing-inputs.ts for the priority chain and the
    // single home of every default.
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

    const sheetThicknessMm = resolveEffectiveSheetThicknessMm(item.scenarioOverrides, summary.sheetThicknessMm, item.sheetThicknessMm ?? 0);
    // Grade precedence: same rule as getCostSummary, by construction — the
    // engineer's own explicit Material Grade selection only, never the
    // drawing title block. See getCostSummary's full comment for the root
    // cause this fixes.
    const itemGrade = item.materialGrade ?? (item as any).material ?? null;

    // Override > material > geometry — same resolver as getCostSummary, by
    // construction (summary ≡ route invariant).
    const familyResolutionRC = this.resolveEffectiveFamily({ item, fg, grade: itemGrade, sheetThicknessMm });
    const family = familyResolutionRC.family;
    // A chosen Process with no cost model has no route to compare or apply: say so, instead of listing sheet-metal routes for it.
    if (familyResolutionRC.familySource === 'process' && !hasCostModel(family)) throw new BadRequestException(familyResolutionRC.warning!);

    // Die casting: one complete route per die-casting process, each the full
    // Cost Summary priced on that process (the same engines and the same code
    // path as the quote, so the comparison can never disagree with it).
    // The generic Casting process: the routes of every casting process, the one the quote chose recommended.
    if (isCastingChoice(item)) {
      return this.castingRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    if (castingProcessOfFamily(family) === 'die_casting') {
      return this.dieCastingRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Sand casting: one route, the cost summary as quoted (sand-route-comparison.ts).
    if (castingProcessOfFamily(family) === 'sand_casting') {
      return this.singleCastingRouteComparison('sand_cast', sandCastingRoute, 'The sand-casting route could not be fully costed for this part.',
        id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Investment casting: one route, the cost summary as quoted (investment-route-comparison.ts).
    if (castingProcessOfFamily(family) === 'investment_casting') {
      return this.singleCastingRouteComparison('investment_cast', investmentCastingRoute, 'The investment casting route could not be fully costed for this part.',
        id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Powder metal: one route, the cost summary as quoted (powder-metal-route-comparison.ts).
    if (family === 'powder_metal') {
      return this.singleCastingRouteComparison('powder_metal', powderMetalRoute, 'The powder metal route could not be fully costed for this part.',
        id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // 2-Model Machining: one route, the cost summary as quoted (the source component and the machining of what it does not supply).
    if (family === TWO_MODEL_FAMILY) {
      return this.singleCastingRouteComparison(TWO_MODEL_FAMILY, twoModelRoute, 'The 2-Model Machining part could not be fully costed: the quote says what is missing.',
        id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Composites: one complete route per layup route, each the full quote on that route (composites-route-comparison.ts).
    // Additive Manufacturing: one route per build process, each the full quote on that route (additive-route-comparison.ts).
    // Assembly: the manual and robotic welding routes, each the full quote on that route (assembly-route-comparison.ts).
    // Assembly Molding: one route per insert load method, each the full quote on that route (insert-molding-route-comparison.ts).
    if (family === 'plastic_molded' && isInsertMolding(item)) {
      return this.insertMoldingRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Assembly Plastic Molding: one route per press orientation, each the full quote on that route (multi-shot-route-comparison.ts).
    if (family === 'plastic_molded' && isMultiShot(item)) {
      return this.multiShotRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Multi-Spindle Machining: the 6-spindle, 8-spindle and twin-spindle routes, each the full quote on that route (multi-spindle-route-comparison.ts).
    if (family === 'turned' && isMultiSpindle(item)) {
      return this.multiSpindleRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    if (family === ASSEMBLY_FAMILY) {
      return this.assemblyRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    if (family === PART_ASSEMBLY_FAMILY) {
      return this.partAssemblyRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // PCB: routed or stamped x flying probe or bed of nails, each the full quote on that route (pcb-route-comparison.ts).
    if (family === PCB_FAMILY) {
      return this.pcbRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Bar and Tube Fabrication: saw and punch against tube laser, each the full quote on that route (bar-tube-route-comparison.ts).
    if (family === 'bar_tube') {
      return this.barTubeRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Roto & Blow Molding: extrusion blow molding and rotational molding, each the full quote on that route (roto-blow-route-comparison.ts).
    if (family === 'roto_blow') {
      return this.rotoBlowRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Sheet Metal - Hydroforming: Deep Draw and Fluid Cell, each the full quote on that route (hydroforming-route-comparison.ts).
    if (family === 'sheet_metal' && isHydroforming(item)) {
      return this.hydroformingRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Sheet Metal Roll Forming: the Scissor and the Blade Cut-Off line, each the full quote on that route (roll-forming-route-comparison.ts).
    if (family === 'sheet_metal' && isRollForming(item)) {
      return this.rollFormingRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    if (family === 'additive') {
      return this.additiveRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut,
        additiveDomainOf(processGroupOf(item)));
    }
    if (family === 'composite') {
      return this.compositesRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }
    // Forging: one complete route per forging route, each the full quote on that route (forging-route-comparison.ts).
    if (family === 'forged') {
      return this.forgingRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears, localCurrencyOut);
    }

    // The grade this process prices, as the cost summary does (gradeForProcess): a part whose grade is not a material of its process is
    // compared on the process's closest own material.
    const pricedGradeRC = itemGrade ? await this.materialResolutionService.gradeForProcess(accessToken, itemGrade, family, processGroupOf(item)) : null;
    const grade = pricedGradeRC?.grade ?? null;

    const cutLengthMm     = (summary.cutLengthMm      ?? item.cutLengthMm      ?? 0) as number;
    const pierceCount     = (summary.pierceCount       ?? item.pierceCount      ?? 0) as number;
    const geoBendCount    = (summary.bendCount         ?? item.bendCount        ?? 0) as number;
    const measuredFlatAreaMm2 = (summary.flatPatternAreaMm2 ?? item.flatPatternAreaMm2 ?? 0) as number;
    // Fix 1 (route comparison): same CNC hole-count logic as getCostSummary — prefer
    // feature recognizer counts over raw cylinder count to keep summary ≡ route invariant.
    const cncFeatureSummaryRC = machiningFeatureCounts(fg?.machining_features);
    const holeCount = (
      cncFeatureSummaryRC !== null && isMachiningFamily(family)
        ? cncFeatureSummaryRC.drilledHoles
        : (summary.holeCount ?? item.holeCount ?? 0)
    ) as number;

    // Same geometry reconciliation as getCostSummary — the two endpoints must
    // price identical inputs or the summary and comparison diverge silently.
    const geo = family === 'sheet_metal'
      ? this.resolveSheetGeometryInputs({
          item, fg,
          geoBendCount,
          flatPatternAreaMm2: measuredFlatAreaMm2,
          sheetThicknessMm,
        })
      : null;
    const bendCount = geo?.bendCount ?? geoBendCount;
    // Confident continuous-curvature detections from real B-Rep -- see
    // cad-engine/sheet_metal/features/rolled_form.py. Ambiguous candidates are
    // deliberately excluded upstream, so this is evidence, never a guess.
    const rcRolledFormCount = Number((fg?.summary as any)?.rolledFormCount ?? 0) || 0;
    const flatPatternAreaMm2 = geo?.flatPatternAreaMm2 ?? measuredFlatAreaMm2;
    // Drawing analysis returns threads as [{ spec, count }] or [{ size, count }]: normalised to { size, count, pitchMm } (drawingThreadsOf).
    const drawingThreads = drawingThreadsOf(item.drawingIntelligence);
    // The threads every non-machining family taps (sheet metal after its holes are cut): the drawing's merged with the CAD's own tapped
    // holes (resolveThreads), so a part with no drawing callout is still tapped where its model is. A machining family merges them where
    // its engine input is built (resolveThreads), from its machining features.
    const threads = isMachiningFamily(family) ? drawingThreads : this.resolveThreads(drawingThreads, fg);

    // Does the 2D drawing describe the same part as the 3D CAD model? Same
    // resolver as getCostSummary — the summary ≡ route invariant extends to
    // this too, not just the costed numbers.
    const drawingCadConsistency = this.buildDrawingCadConsistency({
      item, fg, family, geoBendCount, drawingBendCount: geo?.drawingBendCount ?? null,
    });

    // Flat pattern dimensions — from bom_items.max_length / max_width (set by CAD pipeline).
    // Access both camelCase and snake_case to handle FIELD_MAPPING variations safely.
    const flatPatternLengthMm = ((item as any).maxLength ?? (item as any).max_length ?? null) as number | null;
    const flatPatternWidthMm  = ((item as any).maxWidth  ?? (item as any).max_width  ?? null) as number | null;

    // Real, already-resolved part input — reused below (sheet-metal forming
    // tooling-economics note) and separately by the injection-molding tier
    // block further down this method (its own local `annualVolume` there).
    const annualVolumeRC = annualVolume;

    // ── Shared warnings ────────────────────────────────────────────────────────
    const comparisonWarnings: string[] = [];
    if (!grade) comparisonWarnings.push('Material grade not set — default mild steel rates applied');
    if (geo) comparisonWarnings.push(...geo.warnings);
    if (familyResolutionRC.warning) comparisonWarnings.push(familyResolutionRC.warning);
    if (pricedGradeRC?.note) comparisonWarnings.push(pricedGradeRC.note);
    comparisonWarnings.push(...drawingCadConsistency.filter((m) => m.status === 'mismatch').map((m) => m.message));
    if (family === 'sheet_metal') comparisonWarnings.push(...reconcileSheetGeometry(fg).map((f) => f.message));

    // ── Material cost — same resolver as getCostSummary, by construction ──────
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];
    // One FX snapshot for this whole request — see getCostSummary's identical comment.
    const rates = await this.exchangeRateService.getSnapshot(accessToken, await this.items.organizationOfItem(id, accessToken));

    // Resolved ONCE here (before capabilityGeometry AND buildPartRequirements
    // below) so the tonnage capability check, machine selection, and $ cost
    // all consume the exact same real per-part UTS — previously capabilityGeometry
    // called resolveUtsMpa(grade) (the hardcoded fallback table) directly,
    // independently of this resolver's real raw_materials lookup, and could
    // silently disagree with it.
    const resolvedMaterial = await this.resolveMaterialForFamily({
        accessToken,
        grade,
        family,
        materialCol: locInfo.materialCol,
        rates,
        locCurrencyCode: locInfo.code,
        location,
        stockForm: resolveScenarioStockForm(item.scenarioOverrides),
        // A machined part's material is priced on the form its stock model chose, as on the cost summary.
        ...(await this.stockMachiningPriceForm(item, fg, family, location)),
        warnings: comparisonWarnings,
      });
    const {
      materialCostPerKg, materialDensityKgM3, materialSource, utsMpa, shearStrengthMpa: rcShearStrengthMpa,
      utsSource: rcUtsSource, materialRecord: rcMaterialRecord,
      meltingTempC: rcMeltingTempC, moldTempC: rcMoldTempC, ejectionTempC: rcEjectionTempC,
      specificHeatMeltJgC: rcSpecificHeatMeltJgC, thermalConductivityMeltWMK: rcThermalConductivityMeltWMK,
      cureTimeMinFromMaterial: rcCureTimeMinFromMaterial,
      materialType: rcMaterialType,
      stockForm: rcStockForm,
      matlState: rcMatlState,
      clampProperties: rcClampProperties,
      densityOfMeltKgM3: rcDensityOfMeltKgM3,
    } = resolvedMaterial;
    // Real per-grade Injection Molding thermal/cure-time properties — same
    // resolved material row as materialCostPerKg/materialDensityKgM3 above.
    const rcRealResinInputs = {
      meltingTempC: rcMeltingTempC, moldTempC: rcMoldTempC, ejectionTempC: rcEjectionTempC,
      specificHeatMeltJgC: rcSpecificHeatMeltJgC, thermalConductivityMeltWMK: rcThermalConductivityMeltWMK,
      densityOfMeltKgM3: rcDensityOfMeltKgM3,
    };

    const rcRealBendLengths = realBendLengthsMm(fg);
    const realMaxBendLengthMm = rcRealBendLengths.length > 0 ? Math.max(...rcRealBendLengths) : null;
    const capabilityGeometry: PartGeometryForCapability = {
      sheetThicknessMm,
      flatPatternLengthMm,
      flatPatternWidthMm,
      // Real per-bend length when the CAD engine has it; falls back to the
      // longest flat-pattern edge as a conservative upper bound otherwise
      // (real bend lines are ≤ the longest edge, so tonnage errs safe).
      bendLengthMm: bendCount > 0
        ? (realMaxBendLengthMm ?? (Math.max(flatPatternLengthMm ?? 0, flatPatternWidthMm ?? 0) || null))
        : null,
      materialUtsMpa: utsMpa,
      // Real turret-punch force inputs — see estimateTurretPunchTonnage's doc
      // comment. The perimeter of the largest punched hole (one hit); null when
      // the part has no punched hole.
      punchCutLengthMm: largestPunchHitPerimeterMm(fg?.summary?.holeDiameters as number[] | undefined) || null,
      materialShearStrengthMpa: rcShearStrengthMpa,
      // Real material grade — only used for laser material-family-specific
      // thickness limits when a real per-machine capability is available.
      materialGrade: grade,
    };

    const thk = sheetThicknessMm > 0 ? sheetThicknessMm : 2.0;
    const volumeMm3 = flatPatternAreaMm2 * thk;
    const netWeightKg = (volumeMm3 / 1e9) * materialDensityKgM3;
    // Sheet metal: use the SAME true-shape nesting result getCostSummary uses
    // as its material-costing source of truth (resolveTrueShapeNestCosting —
    // sheet weight ÷ parts-per-sheet, no extra markup) rather than this
    // endpoint's own independent flat markup, so Route Comparison and Cost
    // Summary can never silently disagree on gross usage/utilization for the
    // identical part. resolveTrueShapeNestCosting caches its result on the
    // item (trueNestCostingCache), so when getCostSummary has already run
    // for this item/thickness/allowance this is a cache hit, not a second
    // expensive nest evaluation. Falls back to the flat MATERIAL_OVERHEAD_PCT
    // markup only when no real flat-pattern outline exists yet or every
    // candidate sheet genuinely fails — same last-resort role this constant
    // already plays in cost-engine.ts — never a substitute for a resolvable
    // true-shape result.

    // ── MHR rates ──────────────────────────────────────────────────────────────
    const physics = {
          requirements: await this.buildPartRequirements({
            family,
            grade,
            sheetThicknessMm,
            bendCount,
            flatPatternAreaMm2,
            flatLenMm: flatPatternLengthMm,
            flatWidMm: flatPatternWidthMm,
            bboxXMm: (((item as any).maxLength ?? 0) as number),
            bboxYMm: (((item as any).maxWidth ?? 0) as number),
            bboxZMm: (((item as any).maxHeight ?? 0) as number),
            turnedGeometry: this.resolveTurnedGeometry(fg, {
              length: ((item as any).maxLength ?? 0) as number,
              width: ((item as any).maxWidth ?? 0) as number,
              height: ((item as any).maxHeight ?? 0) as number,
            }),
            weightKg: (((item as any).weight ?? 0) as number),
            machinedPiece: await this.machinedPieceOf(item, fg, family, location, materialDensityKgM3),
            bendLengthsMm: realBendLengthsMm(fg),
            utsMpa,
            materialClamp: rcClampProperties,
            materialMeltDensityKgM3: rcDensityOfMeltKgM3,
            extrudedFlangeCount: fg?.summary?.extrudedFlangeCount ?? 0,
            burlDiameterMm: estimateBurlDiameterMm(threads, (fg?.summary?.holeDiameters ?? []) as number[]),
            cutLengthMm,
            punchHitPerimeterMm: largestPunchHitPerimeterMm(fg?.summary?.holeDiameters as number[] | undefined),
            materialShearStrengthMpa: rcShearStrengthMpa,
            location,
            accessToken,
          }),
          overrides: await this.overrides.fetchMachineOverrides(id, accessToken, location),
        };

    const mhrRates = await this.rates.resolveMHRRates(accessToken, location, physics, rates);

    let grossWeightKg = netWeightKg * (1 + MATERIAL_OVERHEAD_PCT / 100);
    const partAllowanceMm = family === 'sheet_metal' && netWeightKg > 0
      ? computePartAllowanceMm(await this.smLookup.getPartSpacingTable(), sheetThicknessMm)
      : null;
    // Same sheet as getCostSummary: the selected fiber laser's nominal sheet,
    // else the standard sheet — so this is a cache hit on the same nest.
    const nestingSheet = partAllowanceMm != null
      ? await this.nesting.resolveNestingSheet(mhrRates.fiberLaser?.machineName)
      : null;
    if (partAllowanceMm != null && nestingSheet) {
      const trueShape = await this.nesting.resolveTrueShapeNestCosting(
        item.id, summary, netWeightKg, materialDensityKgM3, sheetThicknessMm,
        partAllowanceMm, EDGE_ALLOWANCE_MM, userId, accessToken, nestingSheet, (item.featureGraph as any)?.classification,
      );
      if (trueShape.selection) {
        grossWeightKg = trueShape.selection.grossWeightPerPartKg;
      }
    }
    const materialCost = r2(grossWeightKg * materialCostPerKg);

    // ── Shared eMithranTerms() context (Platform Architecture Remediation
    // Phase 1, engine registry unification) — resolved ONCE here, identically
    // to how getCostSummary resolves the same values for its own 9 inline
    // blocks, so every engine invoked below (the cutting/forming loop and the
    // 4 secondary-op engines) shares the exact same cost-composition inputs
    // computeCostSummary uses. Closes the divergence where this comparison
    // path used to omit inspection-sampling/yield-loss cost entirely.
    const rcComplexityRaw = ((item as any).complexity ?? fg?.summary?.complexity ?? 'medium') as string;
    const rcLookupComplexity: 'simple' | 'inter' | 'complex' =
      rcComplexityRaw === 'simple' ? 'simple' : rcComplexityRaw === 'complex' ? 'complex' : 'inter';
    const [rcSamplingForCost, rcInspectionMinResult] = await Promise.all([
      this.smLookup.getSamplingRate(batchSize),
      this.smLookup.getInspectionTime(rcLookupComplexity),
    ]);
    const rcSamplingRate = rcSamplingForCost.rate;
    const rcInspectionTimeMin = rcInspectionMinResult.minutes;
    // Scrap recovery credit (~30% of material price) — the same read as
    // getCostSummary's smScrapPricePerKg.
    const rcScrapPricePerKg = await this.sheetScrapPricePerKg(grade, locInfo.code, rates);
    const rcEMithranCtx = {
      dlrPerHr: mhrRates.directLaborRate ?? 0,
      qairPerHr: mhrRates.qaInspectorRate ?? 0,
      inspTimeMin: rcInspectionTimeMin,
      samplingRate: rcSamplingRate,
      // No per-part yield source exists yet: the default is used and disclosed once.
      yieldPct: resolveYieldPct(null, 'Yield', comparisonWarnings),
      netMatCost: materialCost,
      netWeightKg,
      scrapPricePerKg: rcScrapPricePerKg,
    };

    // Derive laser power from machine selection (same pattern as getCostSummary
    // — real mhr_records.power_kw only, no hardcoded class-wide assumption, no
    // name-inference; see getCostSummary's own doc comment on this same field).
    const rcLaserPowerW: number | null = (mhrRates.laser.selection?.balanced?.candidate as any)?.capability?.powerKw
      ? (mhrRates.laser.selection!.balanced.candidate as any).capability.powerKw * 1000
      : null;
    // See getCostSummary's smLaserPowerEstimated for the full rationale —
    // 'seed' capability (e.g. Salvagnini L3-30, migration 459) is a real,
    // sourced, disclosed estimate, never equivalent to a verified nameplate
    // reading. Tracked here so route comparison's confidence never silently
    // reads 'verified' off the back of it either.
    const rcLaserPowerEstimated = (mhrRates.laser.selection?.balanced?.candidate as any)?.capabilitySource === 'seed';
    if (rcLaserPowerW == null) {
      const rcLaserMachineName = (mhrRates.laser.selection?.balanced?.candidate as any)?.machineName ?? mhrRates.laser.machineName ?? null;
      comparisonWarnings.push(
        `MISSING_MACHINE_DATA: real laser power not on file for ` +
        `${rcLaserMachineName ? `"${rcLaserMachineName}"` : 'the selected laser'} — ` +
        `add a verified power_kw to this machine's mhr_records row to resolve Laser Cut cycle time.`,
      );
    } else if (rcLaserPowerEstimated) {
      const rcLaserMachineName = (mhrRates.laser.selection?.balanced?.candidate as any)?.machineName ?? mhrRates.laser.machineName ?? null;
      comparisonWarnings.push(
        `ESTIMATED (not verified): ${rcLaserMachineName ?? 'the selected laser'}'s power ` +
        `(${rcLaserPowerW}W) is a disclosed engineering estimate from documented model specs, ` +
        `not a nameplate/PO reading of this specific unit — verify before finalizing this quote.`,
      );
    }
    // Use material-specific laser params when material is known — makes route comparison
    // cycle times consistent with the cost summary tab. Technology must match the
    // ACTUAL selected laser's class (fiber vs co2, migration 457) — never assume fiber.
    const rcLaserTechnology: 'fiber' | 'co2' = mhrRates.laser.machineClass === 'co2_laser' ? 'co2' : 'fiber';
    const rcLaserParams = (grade && rcLaserPowerW != null) ? await this.smLookup.getLaserParams(grade, thk, rcLaserPowerW, rcLaserTechnology) : null;

    // Manufacturing Physics Calculator architecture: laser cycle time comes
    // from the real "Sheet Metal - Laser Cutting Manufacturing" DB calculator
    // ONLY, via the same resolvePhysicsQuantity call getCostSummary uses — so
    // route comparison (and whatever applyRoute persists) can never silently
    // diverge from the cost-summary tab for the identical part. Resolved once
    // here (not inside the engine loop below) since only the fiber_laser
    // engine has a registered calculator; waterjet/turret keep their own
    // params-based formulas until their own migration.
    // Calculator traces by calculator id, attached to the route lines once they are
    // assembled: the Edit Process Cost calculators open pre-filled from these inputs.
    const rcTraces = new Map<string, CalculationTraceStep[]>();
    const rcLaserCalc = (cutLengthMm > 0 || pierceCount > 0)
      ? await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'fiber_laser',
          process: 'Laser Cutting',
          targetFieldNames: ['Total Time'],
          seedScope: {
            'Cutting Length': cutLengthMm,
            'No Of Starts': pierceCount,
            ...(rcLaserParams?.dataFound ? {
              'Cutting Speed': rcLaserParams.cuttingSpeedMPerMin,
              'Piercing Time Per Start': rcLaserParams.pierceTimeMin,
            } : {}),
          },
          seedProvenance: {
            'Cutting Length': 'CAD feature extraction — total cut path length',
            'No Of Starts': 'CAD feature extraction — pierce/start count',
            'Cutting Speed': `sm_lookup_laser_cut — ${grade || 'material'}, ${thk}mm sheet` +
              (rcLaserPowerEstimated ? ` at an ESTIMATED (not verified) machine power` : ''),
            'Piercing Time Per Start': 'sm_lookup_laser_cut — same row as Cutting Speed',
          },
          seedRefs: laserCutSeedRefs(rcLaserParams),
          lookupTableByField: {
            'Cutting Speed': 'sm_lookup_laser_cut',
            'Piercing Time Per Start': 'sm_lookup_laser_cut',
          },
          // See the matching comment on getCostSummary's own smLaserCalc call
          // — when power itself isn't on file, the table is never queried at
          // all, so the generic "no rows on file" gap wording would
          // misreport a real MISSING_MACHINE_DATA block as a coverage gap.
          ...(rcLaserPowerW == null ? {
            lookupResolutions: {
              'Cutting Speed': {
                table: 'sm_lookup_laser_cut',
                policy: await this.smLookup.resolveLookupPolicy('sm_lookup_laser_cut', 'INTERPOLATE'),
                queryParams: [{
                  column: 'laser_power_w',
                  value: `unknown — ${(mhrRates.laser.selection?.balanced?.candidate as any)?.machineName ?? mhrRates.laser.machineName ?? 'the selected laser'} has no verified power_kw on file (never inferred from its name)`,
                }],
                matchedRow: null,
                nearestRows: [],
              },
            },
          } : {}),
        })
      : this.emptyPhysicsResult(['Total Time']);
    const rcLaserCycleTimeSec = rcLaserCalc.outputs['Total Time'];

    // CO2 laser: real cycle-time source since migration 727 (2026-09-10) —
    // until then this was a deliberate, documented gap (migration 457 seeded
    // ZERO co2 rows because no published CO2 table met this app's sourcing
    // bar at the time). memory/sheetmetal/lookuptable/sheet_metal_nesting_
    // cut_rate_combined.json (added 2026-08-20, after migration 457) turned
    // out to carry real, carefully-sourced 'Laser Cut' machineType rows —
    // exactly the real technology this app's co2_laser class covers (see
    // migration 722's cross-file reconciliation) — so migration 727 seeded
    // them. Same real resolution pattern as fiber_laser above (own power,
    // own getLaserParams('co2') call, own resolvePhysicsQuantity call against
    // the SAME registered "Laser Cut" calculator fiber_laser's collapsed slot
    // can also resolve through — process_calculator_mappings' real "Laser
    // Cut" row already carries co2_laser's machine_class post-722, so this
    // is the real, live calculator, not a second formula) — never a second,
    // parallel cost formula, and still fails closed with a real, structured
    // gap (not fiber substitution) for any material/thickness/power this
    // migration's real data doesn't cover.
    const rcCo2LaserPowerW: number | null = (mhrRates.co2Laser.selection?.balanced?.candidate as any)?.capability?.powerKw
      ? (mhrRates.co2Laser.selection!.balanced.candidate as any).capability.powerKw * 1000
      : null;
    const rcCo2LaserPowerEstimated = (mhrRates.co2Laser.selection?.balanced?.candidate as any)?.capabilitySource === 'seed';
    const rcCo2LaserParams = (grade && rcCo2LaserPowerW != null) ? await this.smLookup.getLaserParams(grade, thk, rcCo2LaserPowerW, 'co2') : null;
    const rcCo2LaserCalc = (cutLengthMm > 0 || pierceCount > 0)
      ? await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'co2_laser',
          process: 'Laser Cutting',
          targetFieldNames: ['Total Time'],
          seedScope: {
            'Cutting Length': cutLengthMm,
            'No Of Starts': pierceCount,
            ...(rcCo2LaserParams?.dataFound ? {
              'Cutting Speed': rcCo2LaserParams.cuttingSpeedMPerMin,
              'Piercing Time Per Start': rcCo2LaserParams.pierceTimeMin,
            } : {}),
          },
          seedProvenance: {
            'Cutting Length': 'CAD feature extraction — total cut path length',
            'No Of Starts': 'CAD feature extraction — pierce/start count',
            'Cutting Speed': `sm_lookup_laser_cut (laser_technology=co2) — ${grade || 'material'}, ${thk}mm sheet` +
              (rcCo2LaserPowerEstimated ? ` at an ESTIMATED (not verified) machine power` : ''),
            'Piercing Time Per Start': 'sm_lookup_laser_cut (laser_technology=co2) — same row as Cutting Speed',
          },
          seedRefs: laserCutSeedRefs(rcCo2LaserParams),
          lookupTableByField: {
            'Cutting Speed': 'sm_lookup_laser_cut',
            'Piercing Time Per Start': 'sm_lookup_laser_cut',
          },
          ...(rcCo2LaserPowerW == null ? {
            lookupResolutions: {
              'Cutting Speed': {
                table: 'sm_lookup_laser_cut',
                policy: await this.smLookup.resolveLookupPolicy('sm_lookup_laser_cut', 'INTERPOLATE'),
                queryParams: [{
                  column: 'laser_power_w',
                  value: `unknown — ${(mhrRates.co2Laser.selection?.balanced?.candidate as any)?.machineName ?? mhrRates.co2Laser.machineName ?? 'the selected laser'} has no verified power_kw on file (never inferred from its name)`,
                }],
                matchedRow: null,
                nearestRows: [],
              },
            },
          } : {}),
        })
      : this.emptyPhysicsResult(['Total Time']);
    const rcCo2LaserCycleTimeSec = rcCo2LaserCalc.outputs['Total Time'];

    // 3D laser: priced from the fiber cut-speed table at the selected machine's
    // own laser power (owner decision 2026-10-14: memory does not state the
    // technology of the 3D machines, 2-5 kW). Same Laser Cut calculator as the
    // fiber class, so there is no second formula; a power that is not on file
    // is a data gap, never a guess.
    const rcLaser3dCandidate = mhrRates.laser3d.selection?.balanced?.candidate as any;
    const rcLaser3dPowerW: number | null = rcLaser3dCandidate?.capability?.powerKw ? rcLaser3dCandidate.capability.powerKw * 1000 : null;
    const rcLaser3dParams = (grade && rcLaser3dPowerW != null) ? await this.smLookup.getLaserParams(grade, thk, rcLaser3dPowerW, 'fiber') : null;
    const rcLaser3dCalc = (cutLengthMm > 0 || pierceCount > 0)
      ? await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'fiber_laser',
          process: 'Laser Cutting',
          targetFieldNames: ['Total Time'],
          seedScope: {
            'Cutting Length': cutLengthMm,
            'No Of Starts': pierceCount,
            ...(rcLaser3dParams?.dataFound ? {
              'Cutting Speed': rcLaser3dParams.cuttingSpeedMPerMin,
              'Piercing Time Per Start': rcLaser3dParams.pierceTimeMin,
            } : {}),
          },
          seedProvenance: {
            'Cutting Length': 'CAD feature extraction — total cut path length',
            'No Of Starts': 'CAD feature extraction — pierce/start count',
            'Cutting Speed': `sm_lookup_laser_cut (fiber) — ${grade || 'material'}, ${thk}mm sheet at ${rcLaser3dPowerW ?? 'unknown'} W (selected 3D laser)`,
            'Piercing Time Per Start': 'sm_lookup_laser_cut (fiber) — same row as Cutting Speed',
          },
          seedRefs: laserCutSeedRefs(rcLaser3dParams),
          lookupTableByField: {
            'Cutting Speed': 'sm_lookup_laser_cut',
            'Piercing Time Per Start': 'sm_lookup_laser_cut',
          },
          ...(rcLaser3dPowerW == null ? {
            lookupResolutions: {
              'Cutting Speed': {
                table: 'sm_lookup_laser_cut',
                policy: await this.smLookup.resolveLookupPolicy('sm_lookup_laser_cut', 'INTERPOLATE'),
                queryParams: [{
                  column: 'laser_power_w',
                  value: `unknown — ${rcLaser3dCandidate?.machineName ?? mhrRates.laser3d.machineName ?? 'the selected 3D laser'} has no verified power_kw on file (never inferred from its name)`,
                }],
                matchedRow: null,
                nearestRows: [],
              },
            },
          } : {}),
        })
      : this.emptyPhysicsResult(['Total Time']);
    const rcLaser3dCycleTimeSec = rcLaser3dCalc.outputs['Total Time'];

    // Reference lookups for the cutting engines, resolved ONCE here and passed to the
    // engines as plain numbers, so this is the only place they are resolved (an engine
    // never falls back to its own hardcoded, material-blind table). Each depends only
    // on the material, the thickness or the machine already selected above, never on
    // another lookup, so they run together instead of one round trip after another.
    //  - waterjet / oxyfuel / plasma: material + thickness (sm_lookup_waterjet_cut,
    //    sm_reference_data 'nestingCutRate:*', migration 398 / 492)
    //  - router: the selected machine's feed (sm_reference_data 'routerMachine:*')
    //  - laser punch / turret / roll bending / progressive die: per SELECTED machine
    //    (sm_reference_data 'laserPunchMachine:*', 'turretPunchMachine:*', ...)
    //  - tooling thresholds, hard-tooling variables and component costs: Progressive
    //    Die / Tandem Press only, independent of which engine is being costed.
    const [
      rcWaterjetParams, rcRouterParams, rcOxyfuelParams, rcLaserPunchParams, rcTurretPunchMachineParams,
      rcPlasmaCutParams, rcPlasmaPunchParams, rcRollBending2Params, rcRollBending3Params, rcRollBending4Params,
      rcProgressiveDieSetupMin, rcToolingVolumeThresholds, rcProgDieToolingVars, rcToolingComponentCosts,
    ] = await Promise.all([
      grade ? this.smLookup.getWaterjetParams(grade, thk) : null,
      this.smLookup.getRouterMachineParams(mhrRates.router.machineName),
      grade ? this.smLookup.getOxyfuelParams(grade, thk) : null,
      this.smLookup.getLaserPunchMachineParams(mhrRates.laserPunch.machineName),
      this.smLookup.getTurretPunchMachineParams(mhrRates.turret.machineName, rcLookupComplexity),
      this.smLookup.getPlasmaCutParams(mhrRates.plasmaCut.machineName, grade, thk),
      this.smLookup.getPlasmaPunchParams(mhrRates.plasmaPunch.machineName, grade, thk),
      this.smLookup.getRollBendingMachineParams(mhrRates.rollBending2.machineName),
      this.smLookup.getRollBendingMachineParams(mhrRates.rollBending3.machineName),
      this.smLookup.getRollBendingMachineParams(mhrRates.rollBending4.machineName),
      this.smLookup.getProgressiveDieMachineSetupMin(mhrRates.progressiveDiePress.machineName),
      this.smLookup.getToolingAnnualVolumeThresholds(),
      this.smLookup.getProgressiveDieToolingVariables(),
      this.smLookup.getToolingComponentCosts(),
    ]);
    // Distinct hole-diameter groups — same real, already-extracted data the
    // hole-extrusion/counterbore/countersink engines already group by,
    // reused here because a progressive-die punch is sized per hole diameter,
    // not per physical hole.
    const rcHoleGroupCount = Array.isArray((fg?.summary as any)?.holeGroups)
      ? ((fg?.summary as any).holeGroups as unknown[]).length
      : 0;

    // Hard-tooling volume gate — see hardToolingVolumeCapability.
    const toolingVolumeFor = (machineClass: string) =>
      hardToolingVolumeCapability(machineClass, annualVolumeRC, rcToolingVolumeThresholds);

    const attachToRoutes = async (dto: Omit<RouteComparisonDto, 'recommendedRouteId'>): Promise<RouteComparisonResponseDto> => {
      // The routes are independent, so their catalog operations resolve together: the same
      // catalog and kind reads are shared through the request cache, not awaited route by route.
      const routeWarnings = await Promise.all(dto.routes.map(async (route) => {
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
          // Injection, structural foam, reaction injection and compression routes: each line resolves against its own process's catalog rows,
          // and the route carries what its own process can do with the recognised features.
          const plastic = await this.plasticCatalogOperations.attach({
            lines: route.processLines,
            graph: ((fg?.summary as any)?.plasticFeatureGraph ?? null) as PlasticFeatureGraph | null,
            rules: (await this.plasticReferenceService.getReference()).reference?.featureRules ?? null,
            family,
            accessToken,
          });
          route.featureRecognition = plastic.featureRecognition;
          route.compatibility = routeCompatibility(plastic.featureRecognition);
          warnings = plastic.warnings;
        }
        // Inherited tapping runs on THIS route's primary machine — surface that
        // machine on the Tapping line, not the "class default (tapping)" panel.
        if (mhrRates.tapping.source !== 'mhr_database') {
          // The route's machine is its first line after the stock's own (a Stock Machining route starts with its Band Saw, a plate cut
          // out by a cutting process with that process's line).
          const primaryLine =
            route.processLines.find((l) => l.process === 'Setup') ?? route.processLines.find((l) => l.processGroup !== STOCK_MACHINING_PROCESS_GROUP && !l.stockStep)
            ?? route.processLines[0];
          const primarySelection = primaryLine
            ? (Object.values(mhrRates) as MHRRateInput[]).find((r) => r && typeof r.machineClass === 'string' && r.machineClass === primaryLine.machineClass)
                ?.selection
            : undefined;
          const tapSelection = this.synthesizeInheritedTappingSelection(primarySelection);
          for (const line of route.processLines) {
            if (line.process === 'Tapping') line.machineSelection = tapSelection;
          }
        }
        return warnings;
      }));
      // The routes share one feature graph, so a note about it (the types not assessed yet) comes back once per route: say it once.
      dto.comparisonWarnings.push(...new Set(routeWarnings.flat()));
      // Compatibility is known only now: the badges are decided again over the compatible routes, so a badge never names a route the recommendation excludes.
      if (family === 'plastic_molded') assignMoldingRouteBadges(dto.routes);
      this.rates.appendRateWarnings(
        { processLines: dto.routes.flatMap((r) => r.processLines), warnings: dto.comparisonWarnings },
        location,
      );
      // Snapshot the pre-conversion routes for applyRoute (P1b-iv-c). Taken
      // here, immediately before the one conversion point, so what the writer
      // persists is exactly what the engines charged.
      if (localCurrencyOut) {
        localCurrencyOut.routes = JSON.parse(JSON.stringify(dto.routes)) as RouteResultDto[];
        localCurrencyOut.localCurrency = locInfo.code;
      }
      const normalized = this.normalizeRouteComparisonToCurrency(dto, rates, locInfo.code, item.scenarioOverrides);
      const recommendation = family === 'plastic_molded'
        ? moldingRecommendation(normalized.routes.filter(isRecommendable), resolveScenarioMoldingRoute(item.scenarioOverrides))
        : { routeId: selectRecommendedRoute(normalized.routes.filter(isRecommendable))?.routeId ?? null, basis: undefined, note: null };
      return {
        ...normalized,
        comparisonWarnings: recommendation.note ? [...normalized.comparisonWarnings, recommendation.note] : normalized.comparisonWarnings,
        ...(recommendation.basis ? { rankingBasis: recommendation.basis } : {}),
        // Computed AFTER currency normalisation so the comparison is made on the
        // figures the caller actually receives, not pre-conversion ones.
        //
        // Restricted to processFamily === 'cutting' by explicit product
        // decision: automatic routing must always stage a cut → bend → finish
        // chain the Workflow Builder can walk step by step, never a
        // single-operation forming route (Standard/Tandem/Progressive-Die
        // Press, Roll Bending) even when one is cheaper — those stay visible,
        // priced, and manually selectable via the Route Comparison card, just
        // never the automatic pick. A no-op for CNC/injection-molding routes,
        // which are always tagged 'cutting' already (they have no forming
        // concept), so this touches sheet-metal recommendation only.
        //
        // ALSO restricted to VALID_ROUTE_IDS (apply-route.dto.ts) — the same
        // real source of truth ApplyRouteDto validates against. Root-caused
        // live: the Injection Molding branch pushes 3 real process
        // alternatives (im-compression-molding/im-reaction-injection-molding/
        // im-structural-foam-molding) into this same array, tagged 'cutting',
        // *only* so the lowestCost/fastest badges consider them (see that
        // branch's own comment) — never meant to be auto-applied, since none
        // of the 3 ids are registered apply targets. Without this filter,
        // whichever of them was cheapest could become recommendedRouteId,
        // Auto routing would send it straight to ApplyRouteDto, and it would
        // fail outright with "ID must be one of the following values...".
        // Gating on VALID_ROUTE_IDS closes this for good: a route can never
        // be recommended unless it is also genuinely applyable, for any
        // current or future route id, not just these 3.
        recommendedRouteId: recommendation.routeId,
        // Every route incompatible: nothing is recommended and nothing is chosen in its place; the message says so.
        noCompatibleProcessMessage: noCompatibleProcess(normalized.routes) ? NO_COMPATIBLE_PROCESS_MESSAGE : null,
        resolvedInputs: costingInputs,
      };
    };

    // Resolve surface treatment and waterjet abrasive from DB — used by CNC and SM route paths.
    // Both are non-blocking: null / 0 triggers warnings in the cost engine, not crashes.
    // Surface treatment is a shared secondary operation (appendSecondaryOperations), not an engine line.
    const cncSurfaceTreatmentDbRate = null;
    const waterjetAbrasivePricePerKg = await this.resolveConsumablePrice(accessToken, 'garnet_abrasive', location, locInfo.code, rates);

    if (isMachiningFamily(family)) {
      // Same real Deburr/Ream data getCostSummary resolves — route
      // comparison must price these identically, not diverge from the
      // primary quote (see this file's own "Single source of truth" rule
      // for CNC route selection).
      const routeMatClass = detectMaterialClass(grade);
      const [routeDeburrParams, routeCylindricalGrindingParams, routeInternalGrindingParams, routeJigBoreTable, routeKeywayBroach, routeWireEdmParams, routeWorkbook] = await Promise.all([
        this.machiningLookup.getDeburrParams(routeMatClass),
        this.machiningLookup.getCylindricalGrindingParams(routeMatClass),
        this.machiningLookup.getInternalGrindingParams(routeMatClass),
        this.machiningLookup.getFinishBoringTable(),
        this.machiningLookup.getKeywayBroachReference(),
        this.machiningLookup.getWireEdmParams(routeMatClass),
        this.machiningWorkbookInput(rates, locInfo.code, { accessToken, grade, family, location }),
      ]);
      const routeDeburrLinearSpeed = routeDeburrParams.dataFound ? routeDeburrParams.linearSpeedMmPerSec : null;
      // What the part's stock is priced from, for every route builder below.
      const stockMaterial: StockRouteMaterial = {
        usdToLocal: locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code), fx: rates,
        material: {
          name: rcMaterialRecord?.name ?? null, grade, densityKgM3: materialDensityKgM3, pricesPerKg: resolvedMaterial.stockFormPricesPerKg, priceBorrowedFrom: resolvedMaterial.stockFormPriceBorrowedFrom,
          record: rcMaterialRecord ? { id: rcMaterialRecord.id, name: rcMaterialRecord.name, densityColumn: rcMaterialRecord.columns.densityKgM3 } : null,
        },
      };
      // The workholding each route's setups are held by, its made items costed as the Cost tab costs them: a route of two machines is
      // then verified on the same facts in both (composedRoute), and the comparison never recommends a pair the Cost tab does not quote.
      const routeWorkholding = await this.machiningWorkholdingInput(grade, graphFeaturesOf(fg), {
        item, fg, family, location, accessToken, rates, localCode: locInfo.code, mill: mhrRates.mill3ax, annualVolume, productionLifeYears,
      });
      if (family === 'milled') {
        return attachToRoutes(await this.buildMilledRoutes(
          id, item, fg, summary, grade, materialCostPerKg, materialDensityKgM3,
          materialSource, mhrRates, batchSize, comparisonWarnings, locInfo, location, stockMaterial,
          cncSurfaceTreatmentDbRate, routeDeburrLinearSpeed,
          routeJigBoreTable, routeCylindricalGrindingParams, routeInternalGrindingParams, routeKeywayBroach, routeWireEdmParams,
          accessToken, routeWorkbook, routeWorkholding,
        ));
      }
      const turned = await this.buildTurnedRoutes(
        id, item, fg, summary, grade, materialCostPerKg, materialDensityKgM3,
        materialSource, mhrRates, batchSize, comparisonWarnings, locInfo, location, stockMaterial,
        cncSurfaceTreatmentDbRate, routeDeburrLinearSpeed,
        routeCylindricalGrindingParams, routeInternalGrindingParams, routeJigBoreTable, routeKeywayBroach, routeWireEdmParams,
        routeWorkbook,
        accessToken,
        family as MachiningFamily,
        routeWorkholding,
      );
      // A mill the operation catalog says can make every feature of this turned part is priced as its milled route,
      // beside the lathes. (The mills it rules out are already listed by buildTurnedRoutes.)
      const millable = new Set((await this.machiningVerdicts('primary_milling', fg, location, accessToken))
        .filter((m) => m.verdict?.status === 'compatible').map((m) => m.cls));
      if (millable.size > 0) {
        const milled = await this.buildMilledRoutes(
          id, item, fg, summary, grade, materialCostPerKg, materialDensityKgM3,
          materialSource, mhrRates, batchSize, [], locInfo, location, stockMaterial,
          cncSurfaceTreatmentDbRate, routeDeburrLinearSpeed,
          routeJigBoreTable, routeCylindricalGrindingParams, routeInternalGrindingParams, routeKeywayBroach, routeWireEdmParams,
          accessToken, routeWorkbook, routeWorkholding,
        );
        // Fastest and best quality are awarded among the lathes; a mill route joins the ranking by its cost alone, so lowest cost is
        // decided again over all of them: it names the route the comparison recommends.
        turned.routes.push(...milled.routes.filter((r) => millable.has(r.routeId))
          .map((r) => ({ ...r, badges: { lowestCost: false, fastest: false, bestQuality: false } })));
        BomItemCostingService.badgeLowestCost(turned.routes);
      }
      return attachToRoutes(turned);
    }
    if (family === 'unknown') {
      return {
        bomItemId: id, batchSize, resolvedInputs: costingInputs, recommendedRouteId: null, materialCost: 0,
        materialGrade: grade ?? '', grossWeightKg: 0,
        materialCostPerKg: 0, materialSource,
        currency: locInfo.code, currencySymbol: locInfo.symbol,
        routes: [{
          routeId: '3_axis_mill' as const,
          routeLabel: 'Upload 3D Model for Routing',
          processFamily: 'cutting' as const,
          toolingVolumeNote: null,
          autoRoutable: true, // cutting-family route: always eligible, as before
          processLines: [],
          materialCost: 0,
          abrasiveCost: 0,
          totalProcessCost: 0,
          isFeasible: false,
          // Placeholder row shown when no 3D model has been uploaded — there are
          // no process lines to be incomplete about.
          dataComplete: true,
          dataGaps: [],
          totalCost: null,
          cycleTimes: { cuttingMin: 0, pressBrakeMin: 0, tappingMin: 0, deburrMin: 0, totalMin: 0 },
          badges: { lowestCost: false, fastest: false, bestQuality: false },
          capability: {
            cuttingCapable: false, pressBrakeCapable: false, overallCapable: false,
            confidence: 'low' as const, estimatedTonnage: null,
            reasonCodes: [], warnings: ['No 3D model analysed'],
          },
          warnings: ['Upload a 3D model to generate accurate process routes and cost estimates.'],
          ratesSource: 'none',
        }],
        comparisonWarnings: ['No 3D model analysed — upload a STEP/STL file for accurate routing.'],
      };
    }
    if (family === 'plastic_molded') {
      const plastic = await this.plasticRouteComparison.compare({
        item, summary, grade, mhrRates, rates, location, batchSize, annualVolume, productionLifeYears, accessToken,
        locationInfo: locInfo, comparisonWarnings, material: resolvedMaterial,
      });
      return attachToRoutes({
        bomItemId: id, batchSize,
        materialCost: plastic.materialCost,
        materialGrade: grade ?? '', grossWeightKg: plastic.grossWeightKg, materialCostPerKg, materialSource,
        currency: locInfo.code, currencySymbol: locInfo.symbol,
        routes: plastic.routes, comparisonWarnings: plastic.comparisonWarnings, materialNote: plastic.materialNote,
        drawingCadConsistency,
      });
    }

    if (family !== 'sheet_metal') {
      return {
        bomItemId: id, batchSize, resolvedInputs: costingInputs, recommendedRouteId: null, materialCost: 0,
        materialGrade: grade ?? '', grossWeightKg: 0,
        materialCostPerKg: 0, materialSource,
        currency: locInfo.code, currencySymbol: locInfo.symbol,
        routes: [],
        comparisonWarnings: [`Route comparison not available for part family: ${family}`],
      };
    }

    // Sheet metal warnings (only relevant for sheet metal path)
    if (flatPatternAreaMm2 === 0) comparisonWarnings.push('Flat pattern area is 0 — material cost may be inaccurate');
    if (sheetThicknessMm === 0) comparisonWarnings.push('Sheet thickness is 0 — cutting speed lookup defaulting to 2.0 mm');

    // ── Capability checks ──────────────────────────────────────────────────────
    // Press brake capability is shared across every cutting route (all of them
    // route through press brake for bending) — computed once here. Each cutting
    // engine's own capability check happens inside the registry loop below,
    // merged with this shared one via mergeCuttingAndPressBrakeCapability.
    const pbCapability = checkMachineCapability(
      mhrRates.pressBrake.machineClass,
      mhrRates.pressBrake.commodityCode,
      capabilityGeometry,
      mhrRates.pressBrake.selection?.balanced?.candidate?.capability,
      mhrRates.pressBrake.selection?.balanced?.candidate?.capabilitySource,
    );

    const CONF_RANK = { high: 2, medium: 1, low: 0 } as const;
    const minConf = (a: "high" | "medium" | "low", b: "high" | "medium" | "low"): "high" | "medium" | "low" =>
      CONF_RANK[a] <= CONF_RANK[b] ? a : b;
    // pb is null for a 'forming' route (Standard/Tandem Press, Progressive Die,
    // Roll Bending 2/3/4) — those machines bend as part of their own process
    // (see shouldAddSeparatePressBrakeLine's doc comment) and never get a
    // separate Press Brake step, so their feasibility must not depend on
    // whether a Press Brake machine can also handle this part. When pb is
    // null, `cutting` already holds that engine's OWN real capability check
    // (including its own real estimatedTonnage, e.g. press/die force) — used
    // as-is rather than discarded.
    const mergeCuttingAndPressBrakeCapability = (cutting: MachineCapabilityCheck, pb: MachineCapabilityCheck | null): RouteCapability => ({
      cuttingCapable:    cutting.capable,
      pressBrakeCapable: pb ? pb.capable : true,
      overallCapable:    pb ? (cutting.capable && pb.capable) : cutting.capable,
      confidence:        pb ? minConf(cutting.confidence, pb.confidence) : cutting.confidence,
      estimatedTonnage:  pb ? pb.estimatedTonnage : cutting.estimatedTonnage,
      reasonCodes:       pb ? [...cutting.reasonCodes, ...pb.reasonCodes] : cutting.reasonCodes,
      warnings:          pb ? [...cutting.reasons, ...pb.reasons] : cutting.reasons,
    });

    // Real cycle-time/setup-time lookups shared by the cutting-route loop below
    // and the shared press-brake/deburr lines here — resolved once, disclosed
    // via comparisonWarnings when a table has no row yet (never silent).
    // See migrations 413 (deburr), 414 (turret punch), 415 (waterjet abrasive),
    // 416 (setup times).
    const [rcOpSetupTimes, rcAbrasiveRate, rcRealAbrasiveRate, rcHandlingAllowance, rcNozzleRate] = await Promise.all([
      this.smLookup.getOpSetupTimes(),
      this.smLookup.getWaterjetAbrasiveRate(),
      this.smLookup.getWaterjetAbrasiveRateForMachine(mhrRates.waterjet.machineName),
      this.smLookup.getHandlingAllowanceUsd('turret_punch', grossWeightKg),
      this.waterjetNozzleRate(locInfo.code, rates),
    ]);
    // The specific selected machine's own real abrasive rate (machine_library.json,
    // via sm_reference_data) always wins over the generic pump-tier average when
    // it's on file — see getWaterjetAbrasiveRateForMachine's own doc comment.
    const effectiveAbrasiveRate = rcRealAbrasiveRate.dataFound ? rcRealAbrasiveRate : rcAbrasiveRate;
    const rcPbSetupMin = this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'press_brake');
    if (!rcPbSetupMin.dataFound) {
      comparisonWarnings.push("Press brake setup time from fallback — seed sm_lookup_op_setup_time for 'press_brake'");
    }
    if (!effectiveAbrasiveRate.dataFound) {
      comparisonWarnings.push('Waterjet abrasive consumption rate from fallback — seed sm_lookup_waterjet_abrasive_rate, or add this machine to the machine library reference data');
    }

    // ── Shared process lines (computed once, reused across all three routes) ───

    const pbLines: ProcessLineCost[] = [];
    let pressBrakeMin = 0;
    if (bendCount > 0) {
      // Manufacturing Physics Calculator architecture: cycle/setup time come
      // from the real "Sheet Metal - Bending Manufacturing" DB calculator
      // ONLY, via the same resolvePhysicsQuantity call getCostSummary uses —
      // so route comparison (and whatever applyRoute persists from it) can
      // never silently diverge from the cost-summary tab or the interactive
      // Cycle Time calculator for the same part. No second, independent
      // formula and no PRESS_BRAKE_SEC_PER_BEND fallback here anymore — a
      // real coverage gap surfaces as a structured warning, not a guess.
      const rcBendComplexity: 'simple' | 'complex' =
        (((item as any).complexity ?? fg?.summary?.complexity) === 'complex') ? 'complex' : 'simple';
      const rcBendLengthMm = capabilityGeometry.bendLengthMm ?? 200;
      const rcBendTonnage = Math.ceil(
        recommendedBendTonnage(utsMpa, thk, rcBendLengthMm) ?? 0,
      );
      // See resolveStrokeLookupTonnage's own doc comment — stroke time
      // belongs to the selected press brake's real tonnage capacity, not
      // this bend's own minimum required force.
      const rcBendStrokeTonnage = this.rates.resolveStrokeLookupTonnage(rcBendTonnage, mhrRates.pressBrake);
      const [rcStrokeResult, rcHandlingResult, rcBrakeSetupResult] = await Promise.all([
        this.smLookup.getManualStrokeTimeForPressBrake(thk, rcBendStrokeTonnage, rcBendComplexity, mhrRates.pressBrake.machineName),
        this.smLookup.getHandlingTime(flatPatternAreaMm2 * thk / 1e9 * materialDensityKgM3 * 1.05),
        this.smLookup.getToolSetupTime('brake', Math.min(rcBendLengthMm, 500)),
      ]);
      if (!rcStrokeResult.dataFound) {
        comparisonWarnings.push('Press brake stroke time from fallback — seed sm_lookup_manual_stroke for accurate cycle times.');
      }
      if (!rcHandlingResult.dataFound) {
        comparisonWarnings.push('Material handling time from fallback — seed sm_lookup_handling_time for accurate estimates.');
      }
      if (!rcBrakeSetupResult.dataFound) {
        comparisonWarnings.push('Press brake tool setup time from fallback — seed sm_lookup_tool_setup for accurate estimates.');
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
          ...(rcStrokeResult.dataFound ? { 'Time Per Stroke': rcStrokeResult.secondsPerBend } : {}),
          ...(rcHandlingResult.dataFound ? { 'Sheet Loading Time': rcHandlingResult.minutes } : {}),
          ...(rcBrakeSetupResult.dataFound ? { 'Tool Loading Time': rcBrakeSetupResult.minutes } : {}),
          'Lot Size': batchSize,
        },
        seedProvenance: {
          Thickness: 'BOM sheet thickness',
          'Bending Line Length': 'CAD/BOM part geometry — max bend length',
          'Shoulder Width': `8 × sheet thickness: ${BEND_SHOULDER_RULE_SOURCE}`,
          UTS: 'raw_materials — material grade Ultimate Tensile Strength',
          'No Of Bends': 'CAD/drawing feature extraction — bend count',
          'Time Per Stroke': this.rates.describeStrokeTimeProvenance(thk, rcBendComplexity, rcStrokeResult.resolution, rcStrokeResult.roundedFromTonnage),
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
          stroke: rcStrokeResult, handling: rcHandlingResult, toolSetup: rcBrakeSetupResult,
          material: rcMaterialRecord, utsFromRecord: rcUtsSource === 'db', machineName: mhrRates.pressBrake.machineName, uts: { mpa: utsMpa, grade },
          thickness: {
            mm: thk,
            ref: sheetThicknessRef({ scenarioOverrides: item.scenarioOverrides, detectedMm: summary.sheetThicknessMm, bomMm: item.sheetThicknessMm, fallbackMm: 2.0 }),
          },
        }),
      });

      if (rcBendCalc.calculatorId) rcTraces.set(rcBendCalc.calculatorId, rcBendCalc.trace);
      const pbRate = mhrRates.pressBrake;
      const rcCycleTimeSec = rcBendCalc.outputs['Cycle Time'];
      const rcSetupTimeSec = rcBendCalc.outputs['Setup Time'];
      // Platform Architecture Remediation Phase 1 — same registered
      // computePressBrakeCost() engine computeCostSummary() now calls,
      // instead of hand-rolled rate×time arithmetic that omitted labor/
      // inspection-sampling/yield-loss cost. Cycle-time/setup-time
      // resolution above (rcBendCalc) is unchanged — only the final cost
      // composition is now shared.
      const pbResult = computePressBrakeCost({
        bendCount, batchSize,
        rate: pbRate,
        cycleTimeSecFromCalculator: typeof rcCycleTimeSec === 'number' ? rcCycleTimeSec : undefined,
        setupTimeMinFromCalculator: typeof rcSetupTimeSec === 'number' ? rcSetupTimeSec : undefined,
        // Real sm_lookup_op_setup_time press_brake row; null on a miss (setup
        // then comes from the machine, or is not costed — no class constant).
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

    // Deburring physics only — the LINE is built by the canonical composer
    // below, from the same engine the primary quote path uses.
    let rcDeburrPhysics: ManufacturingPhysicsResult | null = null;
    // Real process_calculator_mappings identity per machine class for every line
    // built inline in this method (deburr/tapping/laser/turret/waterjet below) —
    // resolved from the DB once, never hardcoded. A class absent from the map is
    // simply omitted from its line rather than fabricated.
    const routeCompareProcessIdentities = await this.rates.resolveProcessIdentities(accessToken, [
      mhrRates.deburring.machineClass,
      mhrRates.tapping.machineClass,
      mhrRates.laser.machineClass,
      // The second gate on a route being offered. `laser` is the collapsed
      // single-line slot, so asking only for it meant the other laser
      // technology had no catalog identity either — and a route needs BOTH an
      // identity and a rate. Fiber and CO2 are separate machine classes with
      // separate real fleets and must be compared as separate routes.
      mhrRates.fiberLaser.machineClass,
      mhrRates.co2Laser.machineClass,
      // Genuinely distinct real 3D/tube laser machine pool — see
      // default-rates.constants.ts's laser_3d entry.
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
    ], family);

    // Which of those processes really produce the blank, per the seeded catalog
    // taxonomy. See resolveCutFeatureCoverage / routeProducesBlank.
    const cutFeatureCoverage = await this.resolveCutFeatureCoverage(accessToken);
    const blankCapableClasses = cutFeatureCoverage === null
      ? null
      : new Set([...cutFeatureCoverage].filter(([, features]) => features.has('Blank')).map(([cls]) => cls));
    if (cutFeatureCoverage === null) {
      comparisonWarnings.push(
        'Cutting-capability taxonomy unavailable (process_taxonomy_operations) — every route is treated as producing its own blank and every hole it needs, so a route that in fact cannot is not being held back from the recommendation.',
      );
    }
    // The hole/cutout feature types this part has, from its own feature graph.
    const partCutFeatures = requiredCutFeatures(fg?.feature_graph_v2?.features);

    // Disclosed gap: active Sheet Metal cutting-shaped catalog rows (Sheet
    // Cutting / Laser Cutting / Waterjet Cutting routes) whose machine_class has
    // no registered ManufacturingProcessEngine — e.g. Plasma Cutting, Co2 Laser
    // Cutting on file today. Never silently dropped: surfaced once here as a
    // comparisonWarnings entry so the gap is visible, not fabricated into a cost.
    try {
      const registeredCuttingClasses = new Set(getEnginesForFamily('sheet_metal_cutting').map((e) => e.machineClass));
      const { data: cuttingCatalogRows } = await this.databaseService
        .getClient(accessToken)
        .from('process_calculator_mappings')
        .select('machine_class, operation')
        .eq('process_group', 'Sheet Metal')
        .in('process_route', ['Sheet Cutting', 'Laser Cutting', 'Cutting', 'Sheet Metal Fabrication'])
        .eq('is_active', true)
        .not('machine_class', 'is', null);
      const ungatedOps = [...new Set(
        (cuttingCatalogRows ?? [])
          .filter((r: any) => !registeredCuttingClasses.has(r.machine_class))
          .map((r: any) => r.operation),
      )];
      if (ungatedOps.length > 0) {
        comparisonWarnings.push(
          `${ungatedOps.length} catalog cutting operation(s) have no cost engine implemented yet (${ungatedOps.join(', ')}) — not offered as a route`,
        );
      }
    } catch (err: any) {
      this.logger.warn(`Disclosed cutting-gap check failed: ${err.message}`);
    }

    if (cutLengthMm > 0) {
      // Same helper as getCostSummary, so route comparison and the cost
      // summary can never price the deburr line differently.
      const rcDeburrCalc = await this.resolveDeburrCalc(accessToken, mhrRates.deburring);
      rcDeburrPhysics = rcDeburrCalc;
      if (rcDeburrCalc.calculatorId) rcTraces.set(rcDeburrCalc.calculatorId, rcDeburrCalc.trace);
    }

    // Inspection (general-purpose, tiered — see costing/inspection-engine.ts).
    // Route-independent: resolved once here, then handed to the canonical
    // composer, which places it in the sequence.
    let rcInspection: ReturnType<typeof finalizeInspectionLine> | null = null;
    {
      const [rcInspectionOperationDefaults, rcInspectionRules, rcSamplingResult] = await Promise.all([
        this.smLookup.getInspectionOperationDefaults(),
        this.inspectionKnowledge.getInspectionRules(accessToken),
        this.smLookup.getSamplingRate(batchSize),
      ]);
      const rcHoleDiameters = (summary.holeDiameters ?? []) as number[];
      // summary-only on purpose: these are paired index-for-index with rcBendRadii (same pass)
      const rcBendLengths = (summary.bendLengths ?? []) as number[];
      const rcBendRadii = (summary.bendRadii ?? []) as number[];
      const rcDrawingIntel = (item.drawingIntelligence ?? null) as Record<string, any> | null;
      const rcGdtCallouts = resolveGdtCallouts(fg, item.drawingIntelligence);
      const rcCmmRate = await this.rates.resolveCmmSpecificRate(accessToken, location, rates, comparisonWarnings);
      const rcGenericInspectionRate = await this.rates.resolveGenericInspectionRate(accessToken, location, rates, comparisonWarnings);
      const rcInspectionInput: InspectionInput = {
        holes: rcHoleDiameters.length > 0 ? rcHoleDiameters.map((d) => ({ diameterMm: d })) : Array.from({ length: boundedFeatureCount(holeCount) }, () => ({})),
        bends: rcBendLengths.length > 0 ? rcBendLengths.map((len, i) => ({ lengthMm: len, radiusMm: rcBendRadii[i] })) : Array.from({ length: boundedFeatureCount(bendCount) }, () => ({})),
        sheetThicknessMm,
        hasOverallDimensions: (flatPatternLengthMm ?? 0) > 0 && (flatPatternWidthMm ?? 0) > 0 && (((item as any).maxHeight ?? 0) as number) > 0,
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
      // Manufacturing Physics Calculator architecture: same pattern as
      // getCostSummary — plan the real sampling/method/per-feature-time
      // decisions, resolve the sum via the real calculator, finalize the
      // line. See getCostSummary's identical block for the full rationale.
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
            // Each check time with its row of inspection_operation_defaults and where that time comes from (migration 1163).
            seedProvenance: inspectionSeedProvenance(rcInspectionPlan),
            seedRefs: inspectionSeedRefs(rcInspectionPlan, rcInspectionInput),
          });
      const rcInspectionResult = finalizeInspectionLine(rcInspectionInput, rcInspectionPlan, {
        cycleTimeSec: rcInspectionCalc.outputs['Total Time'],
        calculatorId: rcInspectionCalc.calculatorId,
        calculatorVersion: rcInspectionCalc.calculatorVersion,
        gap: rcInspectionCalc.gap,
        confidence: rcInspectionCalc.confidence,
      });
      rcInspection = rcInspectionResult;
      if (rcInspectionCalc.calculatorId) rcTraces.set(rcInspectionCalc.calculatorId, rcInspectionCalc.trace);
    }

    // ── Feature-driven operations — the canonical composer ─────────────────────
    // Resolved through the SAME method and composed by the SAME function the
    // primary quote path uses. Before this, route comparison built four of these
    // operations itself and had no way to obtain the inputs for the rest, so
    // every route silently dropped PEM Insertion, Counterboring, Countersinking,
    // Reaming and Surface Treatment — the operation set a route was priced on
    // was not the operation set that would actually be applied.
    // Tapping physics — the same resolveTappingCycleTimeSec() helper the primary
    // quote path uses. depthMm is stripped (always undefined) here: real depth is
    // never extracted for drawing-OCR'd threads on this path.
    const rcTappingPhysics = threads.length > 0
      ? await this.resolveTappingCycleTimeSec(
          accessToken, threads.map((t) => ({ ...t, depthMm: undefined })), sheetThicknessMm, grade,
        )
      : null;

    // Per-operation setup minutes from the same real sm_lookup_op_setup_time
    // rows the primary quote path reads — never a per-path constant.
    const rcOpSetupMinByOp = {
      tapping:        this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'tapping').minutes,
      counterbore:    this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'counterbore').minutes,
      countersink:    this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'countersink').minutes,
      pem_insertion:  this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'pem_insertion').minutes,
      burring:        this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'burring').minutes,
      ream:           this.smLookup.resolveOpSetupMin(rcOpSetupTimes, 'ream').minutes,
    };

    const rcSecondary = await this.resolveSecondaryHoleOperationInputs(accessToken, {
      summary,
      sheetThicknessMm,
      materialGrade: grade,
      threads,
      utsMpa,
      // Same real complexity signal the primary path uses for stroke lookups.
      strokeComplexity: (((item as any).complexity ?? fg?.summary?.complexity) === 'complex') ? 'complex' : 'simple',
      holeFormingRate: mhrRates.holeForming,
      holeDiametersMm: (summary.holeDiameters ?? []) as number[],
      holeCount,
      tightestToleranceMm: ((item as any).tightestToleranceMm ?? null) as number | null,
      thicknessRef: sheetThicknessRef({ scenarioOverrides: item.scenarioOverrides, detectedMm: summary.sheetThicknessMm, bomMm: item.sheetThicknessMm }),
      utsRef: utsRef({ material: rcMaterialRecord, fromRecord: rcUtsSource === 'db', mpa: utsMpa, grade }),
    });
    comparisonWarnings.push(...rcSecondary.warnings);

    const rcFeatureDriven = composeFeatureDrivenOperations({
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
      // Deburring / Tapping physics resolved above by this method's own calls —
      // the same helpers getCostSummary uses.
      deburrCycleTimeSecFromCalculator: typeof rcDeburrPhysics?.outputs['Total Time'] === 'number'
        ? (rcDeburrPhysics.outputs['Total Time'] as number) : undefined,
      deburrCalculatorId: rcDeburrPhysics?.calculatorId ?? null,
      deburrCalculatorVersion: rcDeburrPhysics?.calculatorVersion ?? null,
      deburrPhysicsGap: rcDeburrPhysics?.gap ?? null,
      deburrConfidence: rcDeburrPhysics?.confidence,
      tappingCycleTimeSecFromCalculator: typeof rcTappingPhysics?.cycleTimeSec === 'number'
        ? rcTappingPhysics.cycleTimeSec : undefined,
      tappingCalculatorId: rcTappingPhysics?.calculatorId ?? null,
      tappingCalculatorVersion: rcTappingPhysics?.calculatorVersion ?? null,
      tappingPhysicsGap: rcTappingPhysics?.gap ?? null,
      tappingConfidence: rcTappingPhysics?.confidence,
      // Burring / Counterbore / Countersink / PEM / Ream, from the shared resolver.
      extrudedFlangeCount: rcSecondary.extrudedFlangeCount,
      burringCycleTimeSecFromCalculator: typeof rcSecondary.burringTotalSec === 'number'
        ? rcSecondary.burringTotalSec : undefined,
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
    }, rcEMithranCtx);
    comparisonWarnings.push(...rcFeatureDriven.warnings);
    const tappingMin = rcFeatureDriven.cycleMinutes.tappingMin;
    const deburrMin = rcFeatureDriven.cycleMinutes.deburrMin;

    // ── Cutting lines per route ────────────────────────────────────────────────
    // Computed generically below by the registry loop (after assembleRoute is
    // defined) — one engine.computeCost() call per registered process, no
    // per-machine-class block here anymore. See manufacturing-process-registry.ts's
    // doc comment for why membership there — not a process_calculator_mappings
    // catalog row existing — is what makes a cutting method real.

    // ── Assemble RouteResultDto ────────────────────────────────────────────────
    // A drawn shell (CAD Form/drawn): cutting/bending routes cannot make it,
    // and the hydroforming route is added below. See drawnShellNeedsDrawing.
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
      // Burring + Tapping run BEFORE Press Brake + Deburr: the M3 threads sit
      // in the extruded collar (burl), so the collar must be formed and
      // tapped while the part is still flat — tapping into an already-bent
      // flange risks tool access/interference, and bending after tapping
      // means handling an already-threaded (and already-bent) part through
      // deburr instead of a flat blank. Real geometry-driven ordering call,
      // not an arbitrary reshuffle — see REAL_PROCESS_ORDER (page.tsx) for
      // the matching frontend sequencing.
      //
      // Root-caused 2026-09-04: a 'forming' route (Standard Press/Tandem
      // Press/Progressive Die/Roll Bending 2/3/4) used to ALWAYS get pbLines
      // appended too, double-charging bending — once via the press/roll's
      // own real process line, again via a separate Press Brake operation —
      // even though these are exactly the machine classes whose own real
      // registered catalog taxonomy (process_calculator_mappings, e.g.
      // "Std Press:Std Press//StraightBend", "Tandem Press:Bending//
      // StraightBend", "Progressive Die:Die Station:Bending//StraightBend",
      // "2/3/4 Roll Bending:...//StraightBend") confirms they perform
      // bending as part of their own process, not a downstream operation. A
      // 'cutting' route (Laser/Turret/Waterjet/etc.) still gets pbLines —
      // none of those machines can bend, a separate Press Brake step there
      // is real and correct. This does not change what a forming route's
      // own line costs (still the real press-stroke/roll-bending formula,
      // unchanged) — it only stops adding a second, redundant bending charge
      // on top for the 6 classes whose own real taxonomy already covers it.
      const includePressBrake = shouldAddSeparatePressBrakeLine(processFamily);
      // The one canonical final operation sequence: this route's own core
      // operations with the feature-driven ones placed around them. A forming
      // route passes no separate Press Brake because it bends in-process.
      const allLinesCore = composeOperationSequence({
        coreCutting: cuttingLines,
        coreForming: includePressBrake ? pbLines : [],
        featureDriven: rcFeatureDriven,
      });

      // Real hard-tooling cost — the replacement for the $0 these two classes
      // charged before this existed. See progressive-die-tooling-engine.ts.
      // Computed here (not inside PressStrokeEngine) because it needs real
      // feature counts (hole/thread groups) that engine never took as input,
      // and because it is a route-level economic line, not a machine
      // operation. Appended into the line list itself (not a sidecar DTO
      // field) so totalCost/selectRecommendedRoute/badges include it with
      // zero ranking-logic changes — the same reason a sidecar-only tooling
      // field on the Injection Molding side let its own $0-tooling bug
      // reach route comparison unnoticed.
      const progDieToolingResult = (machineClass === 'progressive_die_press' || machineClass === 'tandem_press')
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
        ? buildProgressiveDieToolingLine(machineClass as 'progressive_die_press' | 'tandem_press', progDieToolingResult)
        : [];
      const allLines = [...allLinesCore, ...progDieToolingLines];

      // Same predicate apply-route enforces before writing any record, so a
      // route that can be ranked is a route that can actually be applied.
      // progressiveDieToolingDataGap adds the one gap findRouteDataGaps cannot
      // see on its own: a real, itemized tooling cost whose toolmaker-labor
      // majority is genuinely unpriced (no toolroom rate exists anywhere on
      // file) — see that function's own doc comment.
      const progDieToolingGap = progDieToolingResult
        ? progressiveDieToolingDataGap(machineClass, progDieToolingResult)
        : null;
      const dataGaps = [...findRouteDataGaps(allLines), ...(progDieToolingGap ? [progDieToolingGap] : [])];
      // A waterjet's garnet is one of the lines (its engine's "Waterjet Abrasive" line): abrasiveCost only states it for display.
      const totalProcessCost = r2(allLines.reduce((s, l) => s + l.totalCost, 0));
      const totalCost = r2(materialCost + totalProcessCost);
      const { totalCo2Kg, totalProcessEnergyKwh, wasteCostInr, sustainabilityScore } =
        computeSustainability(grade, materialCostPerKg, netWeightKg, grossWeightKg, batchSize, allLines);
      const effectivePressBrakeMin = includePressBrake ? pressBrakeMin : 0;

      // A roll bender cannot crease. See rollBendingGeometryCapability for the
      // full reasoning and for what it deliberately does NOT claim. Folded in
      // here rather than inside the engine because feasibility is a property of
      // the ROUTE (this is the one place isFeasible is decided for every family),
      // and because an infeasible route must still be costed and shown for
      // comparison — never silently dropped.
      const rollGeom = rollBendingGeometryCapability(machineClass, bendCount, rcRolledFormCount);
      // A cutting process must be able to cut the holes this part has; see
      // cuttingFeatureCoverage. Forming routes are judged by the gates above.
      const cutCoverage = processFamily === 'cutting'
        ? cuttingFeatureCoverage(machineClass, partCutFeatures, cutFeatureCoverage)
        : { capable: true as const };
      const routeCapabilityWarnings = [
        ...capability.warnings,
        ...(rollGeom.capable ? [] : [rollGeom.reason]),
        ...(cutCoverage.capable ? [] : [cutCoverage.reason]),
      ];

      // Does this route's own process cut the blank, or does one have to come
      // from somewhere else first? Sourced from the catalog taxonomy's real
      // `//Blank` operations — see routeProducesBlank. A route that produces no
      // blank stays visible, costed and manually selectable; it is only barred
      // from being recommended or badged as the cheapest, because it is priced
      // over a smaller scope of work than the routes it is compared against.
      const producesBlank = routeProducesBlank(machineClass, blankCapableClasses);
      const rolledFormWarning = rolledFormNeedsRollBender(processFamily, machineClass, rcRolledFormCount);
      const toolingVolume = toolingVolumeFor(machineClass);

      return {
        routeId, routeLabel,
        processFamily,
        toolingVolumeNote: toolingVolume.note,
        autoRoutable: isAutoRoutable(processFamily, toolingVolume),
        processLines: allLines,
        materialCost, abrasiveCost, totalProcessCost,
        isFeasible: capability.overallCapable && rollGeom.capable && cutCoverage.capable && !rcDrawnShellReason && toolingVolume.capable,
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
          ...((!includePressBrake && bendCount > 0) ? [
            'Bending performed in-process by this press/roll (real registered catalog capability) — no separate Press Brake operation added.',
          ] : []),
          ...(producesBlank ? [] : [
            'This process has no blanking operation in the catalog — the blank must be produced by a separate upstream cutting operation, which this route does not include or price.',
          ]),
          // The other half of the rolled-form signal: a press brake cannot make
          // the curvature this part actually has. See rolledFormNeedsRollBender.
          ...(rolledFormWarning ? [rolledFormWarning] : []),
          ...(rcDrawnShellReason ? [rcDrawnShellReason] : []),
          ...(toolingVolume.reason ? [toolingVolume.reason] : []),
          // Real, itemized hard-tooling cost + its disclosed scope limits —
          // see progressive-die-tooling-engine.ts's own warnings.
          ...(progDieToolingResult?.warnings ?? []),
        ],
        ratesSource: RATES_SOURCE_LABEL,
        sustainability: { totalCo2Kg, totalProcessEnergyKwh, wasteCostInr, sustainabilityScore },
      };
    };

    // Each cutting route is offered only when BOTH are true: (1) this app has a
    // real, engineering-verified ManufacturingProcessEngine registered for the
    // machine class (MANUFACTURING_PROCESS_REGISTRY, via getEnginesForFamily —
    // never inferred from the catalog) and (2) the real process_calculator_
    // mappings catalog has an active row for that class for this part's family
    // (routeCompareProcessIdentities, resolved from the DB above — never
    // assumed). A route whose catalog mapping gets deactivated in the admin UI
    // stops being offered without any code change; a machine class with no
    // registered engine never gets offered no matter what the catalog says.
    // Neither condition alone is enough — this is the "engineering-gated, not
    // just data-driven" rule.
    //
    // Route id/label (ROUTE_ID_FOR_CLASS/ROUTE_LABEL_FOR_CLASS, imported from
    // manufacturing-process-registry.ts — shared with apply-route.dto.ts's
    // request validation) are a cosmetic UX lookup, not a candidacy gate —
    // falling back to the raw machine class keeps a future registered engine
    // (before its id/label are added there) visible rather than silently dropped.
    //
    // Local lookup by machine class, built from resolveMHRRates' existing fixed
    // fields — kept local rather than changing that method's return shape,
    // which has a dozen other unrelated fields (pressBrake, deburring,
    // injectionMolding, ...) read throughout getCostSummary and elsewhere.
    // Registering a future engine here means adding one field to resolveMHRRates
    // and one line to this map, same order of effort as today's registry entry.
    const mhrRatesByClass = new Map<string, MHRRateInput>([
      [mhrRates.laser.machineClass, mhrRates.laser],
      // Fiber and CO2 are separate routes, so both need a rate here. Listed
      // after `laser` deliberately: when resolveLaserSlot picked one of them,
      // these two entries restate it identically and add the one it dropped —
      // which is the route that used to disappear without a word.
      [mhrRates.fiberLaser.machineClass, mhrRates.fiberLaser],
      [mhrRates.co2Laser.machineClass, mhrRates.co2Laser],
      // Genuinely distinct real 3D/tube laser machine pool — see
      // default-rates.constants.ts's laser_3d entry.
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

    // Turret Punching cycle time: the "Sheet Metal - TPP Manufacturing" DB calculator
    // (punching + tool changes + nibbling, migration 904), seeded with the selected
    // machine's own rates. Run only when every machine input is on file; otherwise the
    // engine reports why as a data gap, never a default.
    const rcToolChanges = pierceCount > 0 ? distinctHoleDiameterCount(summary.holeDiameters as number[] | undefined) : 0;
    const rcTurretMissing = turretMissingInputs(mhrRates.turret.machineName, rcTurretPunchMachineParams)
      ?? (rcToolChanges == null ? 'no hole diameters were recorded for this part, so the tool changes cannot be counted (re-analyse the part)' : null);
    const rcTurretCalc = (cutLengthMm > 0 || pierceCount > 0) && rcTurretMissing == null && rcTurretPunchMachineParams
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
            'Tool Changes': 'CAD feature extraction — distinct punched hole diameters (holes of one diameter share a tool)',
            'Tool Change Time (s)': `${mhrRates.turret.machineName} — tool_change_time_s (machine library)`,
            'Nibble Length (mm)': 'CAD feature extraction — total cut path length',
            'Nibble Speed (mm/min)': `${mhrRates.turret.machineName} — nibble rate x tool step (diameter - overlap)`,
            'Lot size': 'Batch Size entered on this process cost form',
          },
          seedRefs: turretSeedRefs(mhrRates.turret.machineName, rcTurretPunchMachineParams),
        })
      : this.emptyPhysicsResult(['Cycle Time (sec)']);
    const rcTurretCycleTimeSec = rcTurretCalc.outputs['Cycle Time (sec)'];
    const rcTurretGap: PhysicsGap | null = rcTurretCalc.gap ?? (
      (cutLengthMm > 0 || pierceCount > 0) && rcTurretMissing != null
        ? { gapType: 'unsupported_operation', process: 'Turret Punching', machineClass: 'turret_punch', reason: `Not priced: ${rcTurretMissing}.` }
        : null
    );

    // Waterjet cycle time: the "Sheet Metal - Waterjet Cutting Manufacturing" DB calculator (cut
    // length + lead-in per start at the material cutting speed x the cut-time adjustment, plus the
    // machine nozzle delay per pierce; migration 905). Run only when every input is on file;
    // otherwise the engine reports why as a data gap, never a default.
    const [rcWaterjetDelaySec, rcWaterjetTubeMm, rcWaterjetRefTubeMm, rcWaterjetVars] = await Promise.all([
      this.smLookup.getWaterjetNozzleDelaySec(mhrRates.waterjet.machineName),
      this.smLookup.getWaterjetMixingTubeMm(mhrRates.waterjet.machineName),
      this.smLookup.getWaterjetMixingTubeMm(WATERJET_REFERENCE_MACHINE),
      this.smLookup.getNumericVariables(['standardWaterjetCutLeadInAmount', 'waterjetCutTimeAdjustmentFactor']),
    ]);
    const rcWaterjetLeadIn = rcWaterjetVars.get('standardWaterjetCutLeadInAmount') ?? null;
    const rcWaterjetAdjustment = rcWaterjetVars.get('waterjetCutTimeAdjustmentFactor') ?? null;
    const rcWaterjetSpeedFactor = waterjetSpeedFactor(rcWaterjetTubeMm, rcWaterjetRefTubeMm);
    const rcWaterjetMissing = waterjetMissingInputs({
      machineName: mhrRates.waterjet.machineName,
      speedFactor: rcWaterjetSpeedFactor,
      hasCuttingSpeed: !!rcWaterjetParams?.dataFound,
      nozzleDelaySec: rcWaterjetDelaySec,
      leadInMm: rcWaterjetLeadIn,
      adjustmentFactor: rcWaterjetAdjustment,
    });
    const rcWaterjetCalc = (cutLengthMm > 0 || pierceCount > 0) && rcWaterjetMissing == null
      ? await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'waterjet',
          process: 'Waterjet Cutting',
          targetFieldNames: ['Total Time', 'Cutting Time'],
          seedScope: {
            'Cutting Length': cutLengthMm,
            'No Of Starts': pierceCount,
            'Lead In Per Start': rcWaterjetLeadIn!,
            'Cutting Speed': rcWaterjetParams!.cuttingSpeedMmPerMin * rcWaterjetSpeedFactor!,
            'Cut Time Adjustment Factor': rcWaterjetAdjustment!,
            'Pierce Delay Per Start': rcWaterjetDelaySec!,
            'Lot Size': batchSize,
          },
          seedProvenance: {
            'Cutting Length': 'CAD feature extraction — total cut path length',
            'No Of Starts': 'CAD feature extraction — pierce/start count',
            'Lead In Per Start': 'Sheet metal variable standardWaterjetCutLeadInAmount (lead-in and lead-out of each start)',
            'Cutting Speed': `ESTIMATE: sm_lookup_waterjet_cut — ${grade || 'material'}, ${thk}mm sheet (reference tier, curve fitted to two published anchor points) x ${rcWaterjetSpeedFactor!.toFixed(3)} for ${mhrRates.waterjet.machineName} mixing tube ${rcWaterjetTubeMm} mm vs ${WATERJET_REFERENCE_MACHINE} ${rcWaterjetRefTubeMm} mm; the machine reference data has no cut-speed model`,
            'Cut Time Adjustment Factor': 'Sheet metal variable waterjetCutTimeAdjustmentFactor (acceleration and deceleration)',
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
    const rcWaterjetGap: PhysicsGap | null = rcWaterjetCalc.gap ?? (
      (cutLengthMm > 0 || pierceCount > 0) && rcWaterjetMissing != null
        ? { gapType: 'unsupported_operation', process: 'Waterjet Cutting', machineClass: 'waterjet', reason: `Not priced: ${rcWaterjetMissing}.` }
        : null
    );

    const routes: RouteResultDto[] = [];
    // Standard Press / Tandem Press / Progressive Die / Roll Bending are a
    // real, registered engine family (sheet_metal_forming) but not a
    // cutting technology — dispatched alongside the cutting engines here
    // (the one real cost-computation call site) so route-comparison summary
    // consumers see them, but each route's real processFamily (below) is
    // set from which of these two real getEnginesForFamily buckets actually
    // produced it — never guessed — so a mutually-exclusive "pick one
    // cutting method" consumer (the Workflow Builder) can filter to
    // processFamily==='cutting' and never show a forming route as if it
    // were a cutting alternative (it structurally isn't: no separate Press
    // Brake/Deburr step of its own).
    const formingMachineClasses = new Set(getEnginesForFamily('sheet_metal_forming').map((e) => e.machineClass));
    for (const engine of [...getEnginesForFamily('sheet_metal_cutting'), ...getEnginesForFamily('sheet_metal_forming')]) {
      const identity = routeCompareProcessIdentities[engine.machineClass];
      const rate = mhrRatesByClass.get(engine.machineClass);
      if (!identity || !rate) continue; // no active catalog mapping, or no resolved rate — not offered, not fabricated

      const cutResult = engine.computeCost({
        sheetThicknessMm, cutLengthMm, pierceCount, holeCount, batchSize, grade, rate,
        processIdentity: identity,
        abrasivePricePerKg: waterjetAbrasivePricePerKg,
        routerParams: rcRouterParams,
        oxyfuelParams: rcOxyfuelParams,
        laserPunchParams: rcLaserPunchParams,
        plasmaCutParams: rcPlasmaCutParams,
        plasmaPunchParams: rcPlasmaPunchParams,
        flatPatternLengthMm,
        flatPatternWidthMm,
        ...(engine.machineClass === 'roll_bending_2' ? { rollBendingParams: rcRollBending2Params } : {}),
        ...(engine.machineClass === 'roll_bending_3' ? { rollBendingParams: rcRollBending3Params } : {}),
        ...(engine.machineClass === 'roll_bending_4' ? { rollBendingParams: rcRollBending4Params } : {}),
        ...(engine.machineClass === 'progressive_die_press' ? { progressiveDieSetupMinFromMachine: rcProgressiveDieSetupMin } : {}),
        abrasiveKgPerMin: effectiveAbrasiveRate.kgPerMin,
        opSetupMin: this.smLookup.resolveOpSetupMin(rcOpSetupTimes, engine.machineClass).minutes,
        partWeightKg: grossWeightKg,
        // Platform Architecture Remediation Phase 1 — threading these closes
        // the divergence where Turret/Waterjet/Router/Standard-Press/Tandem-
        // Press routes used to omit labor/inspection-sampling/yield-loss cost
        // entirely (only Laser Cutting's separate primary-path formula had
        // them). Same shared context every other engine call in this method
        // now uses.
        ...rcEMithranCtx,
        ...(engine.machineClass === 'turret_punch' ? {
          handlingAllowance: { ...rcHandlingAllowance, usdToLocal: locInfo.code === 'USD' ? 1 : rates.convertStrict('USD', locInfo.code) },
          cuttingSecFromCalculator: rcTurretCycleTimeSec,
          calculatorId: rcTurretCalc.calculatorId,
          calculatorVersion: rcTurretCalc.calculatorVersion,
          physicsGap: rcTurretGap,
          confidence: rcTurretCalc.confidence,
        } : {}),
        ...(engine.machineClass === 'waterjet' ? {
          nozzleRate: rcNozzleRate,
          cuttingSecFromCalculator: rcWaterjetCycleSec,
          ...(rcWaterjetCuttingMin != null ? { activeCuttingSecFromCalculator: rcWaterjetCuttingMin * 60 } : {}),
          calculatorId: rcWaterjetCalc.calculatorId,
          calculatorVersion: rcWaterjetCalc.calculatorVersion,
          physicsGap: rcWaterjetGap,
          confidence: rcWaterjetCalc.confidence,
        } : {}),
        ...(engine.machineClass === 'fiber_laser' ? {
          cuttingSecFromCalculator: rcLaserCycleTimeSec,
          calculatorId: rcLaserCalc.calculatorId,
          calculatorVersion: rcLaserCalc.calculatorVersion,
          physicsGap: rcLaserCalc.gap,
          confidence: rcLaserCalc.confidence,
        } : {}),
        // co2_laser: real cycle time since migration 727 -- see rcCo2LaserCalc
        // above. Same shape as fiber_laser's own block: cuttingSecFromCalculator
        // when the real co2 lookup resolved, a real structured physicsGap
        // (never fiber substitution) when it didn't.
        ...(engine.machineClass === 'laser_3d' ? {
          cuttingSecFromCalculator: rcLaser3dCycleTimeSec,
          calculatorId: rcLaser3dCalc.calculatorId,
          calculatorVersion: rcLaser3dCalc.calculatorVersion,
          physicsGap: rcLaser3dCalc.gap,
          confidence: rcLaser3dCalc.confidence,
        } : {}),
        ...(engine.machineClass === 'co2_laser' ? {
          cuttingSecFromCalculator: rcCo2LaserCycleTimeSec,
          calculatorId: rcCo2LaserCalc.calculatorId,
          calculatorVersion: rcCo2LaserCalc.calculatorVersion,
          physicsGap: rcCo2LaserCalc.gap,
          confidence: rcCo2LaserCalc.confidence,
        } : {}),
      });
      const isFormingRoute = formingMachineClasses.has(engine.machineClass);
      const routeCapability = mergeCuttingAndPressBrakeCapability(
        engine.checkCapability(
          capabilityGeometry,
          rate.commodityCode,
          rate.selection?.balanced?.candidate?.capability,
          rate.selection?.balanced?.candidate?.capabilitySource,
        ),
        isFormingRoute ? null : pbCapability,
      );
      routes.push(assembleRoute(
        (ROUTE_ID_FOR_CLASS[engine.machineClass] ?? engine.machineClass) as RouteId,
        ROUTE_LABEL_FOR_CLASS[engine.machineClass] ?? engine.machineClass,
        cutResult.processLines, cutResult.cuttingMin, cutResult.abrasiveCost, cutResult.warnings, routeCapability,
        isFormingRoute ? 'forming' : 'cutting',
        engine.machineClass,
      ));
    }

    // A drawn shell is not cut and bent: its routes above are infeasible (drawnShellNeedsDrawing says to set the Process to Sheet Metal -
    // Hydroforming, whose own comparison prices the drawing: hydroformingRouteComparison).

    // ── Badges — only assigned among capable, fully-costed routes ─────────────
    // dataComplete is part of the gate, not just capability: a route whose
    // operation has no real cycle-time data on file costs $0 for that
    // operation, which previously made absent data look like the cheapest
    // option and won it the "Lowest cost" badge outright (confirmed live:
    // Tandem Press at $0.68 and 2-Axis Router at $0.80 both ranked ahead of
    // every fully-costed route purely because their own line was $0). The
    // routes stay in the comparison with their real missing-data warnings; they
    // are only barred from being presented, or auto-selected, as the optimum.
    // Same eligibility as selectRecommendedRoute, so the badge and the automatic
    // recommendation can never name different routes: physically capable, feasible
    // as a route, actually producing the blank it is being priced against, and
    // fully costed.
    //
    // processFamily === 'cutting' is part of this gate by explicit product
    // decision: a 'forming' route (Standard/Tandem/Progressive-Die Press, Roll
    // Bending) produces the finished part in one single operation with no
    // separate Press Brake step, so the Workflow Builder — whose whole
    // contract is staging a cut → bend → finish chain it can then edit step by
    // step — has nothing to build from one. Auto routing and these top badges
    // must therefore only ever pick among the 'Cut, then form and finish'
    // alternatives; a forming route stays fully visible, priced, and manually
    // selectable via the Route Comparison card, just never the automatic pick.
    const isEligible = (r: RouteResultDto) =>
      r.processFamily === 'cutting' &&
      r.capability.overallCapable && r.isFeasible && r.producesBlank !== false && r.dataComplete;
    const capableRoutes = routes.filter(isEligible);

    if (capableRoutes.length > 0) {
      // Awarded over exactly the set the minimum was taken from — an incomplete
      // route that happened to tie the minimum used to still collect the badge.
      const minCost = Math.min(...capableRoutes.map((r) => r.totalCost ?? Infinity));
      routes.forEach((r) => {
        r.badges.lowestCost = isEligible(r) && r.totalCost === minCost;
      });

      const minTime = Math.min(...capableRoutes.map((r) => r.cycleTimes.totalMin));
      routes.forEach((r) => {
        r.badges.fastest = isEligible(r) && r.cycleTimes.totalMin === minTime;
      });

      const gUpper = (grade ?? "").toUpperCase();
      const heatSensitive = ["STAINLESS", "SS3", "SS4", "INCONEL", "TITANIUM", "SPRING", "HARDENED", "HARDOX"]
        .some((m) => gUpper.includes(m));
      const bestQualityId: RouteId = heatSensitive || thk > 8 ? "sm-waterjet" : "sm-laser";
      routes.forEach((r) => {
        r.badges.bestQuality = r.routeId === bestQualityId && r.capability.overallCapable;
      });
    }
    // If capableRoutes is empty — all badges remain false (suppressed)

    if (rcLaserCalc.calculatorId) rcTraces.set(rcLaserCalc.calculatorId, rcLaserCalc.trace);
    // The secondary hole operations and tapping: their calculation by calculator, like the cutting and forming lines above.
    for (const calc of [rcTappingPhysics, rcSecondary.counterboreCalc, rcSecondary.countersinkCalc]) {
      if (calc?.calculatorId && calc.trace.length) rcTraces.set(calc.calculatorId, calc.trace);
    }
    if (rcTurretCalc.calculatorId) rcTraces.set(rcTurretCalc.calculatorId, rcTurretCalc.trace);
    if (rcWaterjetCalc.calculatorId) rcTraces.set(rcWaterjetCalc.calculatorId, rcWaterjetCalc.trace);
    for (const route of routes) {
      for (const line of route.processLines) {
        const trace = line.calculatorId ? rcTraces.get(line.calculatorId) : undefined;
        if (trace?.length && !line.calculationTrace?.length) line.calculationTrace = trace;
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

  async getCandidateRoutes(
    id: string,
    userId: string,
    accessToken: string,
    // Passed straight through to getRouteComparison, which resolves the
    // canonical costing inputs. No default is applied here — that would be a
    // second home for a value costing-inputs.ts already owns.
    requestedBatchSize: number | undefined,
    requestedLocation: string,
    requestedProductionLifeYears?: number,
  ): Promise<CandidateRouteComparisonDto> {
    // Phase 1: primary routes from existing comparison + item geometry (parallel)
    const [comparison, item] = await Promise.all([
      this.getRouteComparison(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears),
      this.items.findOne(id, userId, accessToken),
    ]);

    // Same canonical resolution getRouteComparison just performed internally —
    // recomputed here from the same inputs (pure, no I/O) so this method's own
    // body reads the resolved values rather than the raw request.
    const costingInputs = resolveCostingInputs({
      requested: {
        batchSize: requestedBatchSize,
        location: requestedLocation,
        productionLifeYears: requestedProductionLifeYears,
      },
      scenarioOverrides: item.scenarioOverrides,
      item,
    });
    const { batchSize } = costingInputs;
    const location = costingInputs.location ?? requestedLocation;

    const fg      = item.featureGraph as any;
    const summary = fg?.summary ?? {};
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];

    const sheetThicknessMm   = resolveEffectiveSheetThicknessMm(item.scenarioOverrides, summary.sheetThicknessMm, item.sheetThicknessMm ?? 0);
    const flatPatternAreaMm2 = (summary.flatPatternAreaMm2 ?? item.flatPatternAreaMm2 ?? 0) as number;
    const volume             = (item.volume ?? 0) as number;
    const maxLength          = ((item as any).maxLength ?? 0) as number;
    const maxWidth           = ((item as any).maxWidth  ?? 0) as number;
    const maxHeight          = ((item as any).maxHeight ?? 0) as number;
    const finishedWeightKg   = ((item as any).weight ?? 0) as number;
    const surfaceArea        = (item.surfaceArea ?? 0) as number;

    // Grade precedence: same rule as getCostSummary, by construction.
    const grade = item.materialGrade ?? (item as any).material ?? null;
    const { family } = this.resolveEffectiveFamily({ item, fg, grade, sheetThicknessMm });

    const isCNC = isMachiningFamily(family);

    // Phase 2: material density + MHR rates (parallel)
    // One FX snapshot for this whole request — see getCostSummary's identical comment.
    const rates = await this.exchangeRateService.getSnapshot(accessToken, await this.items.organizationOfItem(id, accessToken));

    const [{ materialDensityKgM3 }, mhrRates] = await Promise.all([
      this.resolveMaterialForFamily({
        accessToken, grade, family,
        materialCol: locInfo.materialCol,
        rates,
        locCurrencyCode: locInfo.code,
        location,
        stockForm: resolveScenarioStockForm(item.scenarioOverrides),
        warnings: [],
      }),
      this.rates.resolveMHRRates(accessToken, location, undefined, rates),
    ]);

    // Phase 3: the stock of a machined part's primary routes, the stock model's sawn piece (none for a multi-spindle's part: its bar is
    // on its own quote).
    const stockChoice = isCNC && usesStockModel(item, family) ? (await this.stockMachiningChoice(item, fg, family as MachiningFamily, location)).choice : null;
    const blankResult = stockChoice ? stockBlankResult(stockChoice, 'saw') : null;

    // Blank spec shared by all primary routes (same stock across machine class variants)
    const primaryBlankSpec = this.buildCandidateBlankSpec({
      family, sheetThicknessMm, flatPatternAreaMm2,
      grossWeightKg: comparison.grossWeightKg,
      finishedWeightKg, maxLength, maxWidth,
      blankResult, materialDensityKgM3,
      materialCostPerKg: comparison.materialCostPerKg,
    });

    // Convert primary routes from route comparison
    const candidates: CandidateRouteDto[] = comparison.routes.map((route) => ({
      candidateId:      route.routeId,
      blankSpec:        primaryBlankSpec,
      routeLabel:       route.routeLabel,
      routeId:          route.routeId,
      processLines:     route.processLines,
      totalCost:        route.totalCost ?? 0,
      materialCost:     route.materialCost,
      totalProcessCost: route.totalProcessCost,
      cycleTimes:       { totalMin: route.cycleTimes.totalMin },
      isFeasible:       route.isFeasible,
      feasibilityNotes: route.capability.warnings,
      isPrimary:        true,
      badges:           { lowestCost: route.badges.lowestCost, fastest: route.badges.fastest, lowestWaste: false },
    }));

    const materialCostPerKg = comparison.materialCostPerKg;
    const materialSource    = comparison.materialSource;

    // Cross-family: SM primary → Milled alternative (always feasible, typically higher cost)
    if (family === 'sheet_metal') {
      const milledAllowance = await this.blankOptimizer.stockAllowanceFor({ length: maxLength, width: maxWidth, height: maxHeight });
      const milledAlt = this.buildMilledAlternativeCandidate({
        volume, surfaceArea, maxLength, maxWidth, maxHeight, finishedWeightKg,
        holeCount: (summary.holeCount ?? item.holeCount ?? 0) as number,
        materialCostPerKg, materialDensityKgM3, materialSource, batchSize, mhrRates, location,
        stockAllowancePerSideMm: milledAllowance.allowancePerSideMm,
        machiningCalculators: await this.resolveMachiningCalculators(accessToken, id),
        // The alternative is costed with no grade: the engine's default material class.
        millingRemovalRateMm3PerMin: await this.machiningLookup.getMillingRemovalRate(detectMaterialClass(null)),
      });
      if (milledAlt) candidates.push(milledAlt);
    }

    // Cross-family: Milled primary → SM alternative (only if flat pattern detected)
    if (family === 'milled' && sheetThicknessMm > 0 && flatPatternAreaMm2 > 0) {
      const smAlt = this.buildSMAlternativeCandidate({
        flatPatternAreaMm2, sheetThicknessMm, finishedWeightKg,
        cutLengthMm: (summary.cutLengthMm ?? item.cutLengthMm ?? 0) as number,
        pierceCount:  (summary.pierceCount ?? item.pierceCount ?? 0) as number,
        bendCount:    (summary.bendCount   ?? item.bendCount   ?? 0) as number,
        holeCount:    (summary.holeCount   ?? item.holeCount   ?? 0) as number,
        threads: this.resolveThreads(drawingThreadsOf(item.drawingIntelligence), item.featureGraph ?? null),
        grade, materialCostPerKg, materialDensityKgM3, materialSource, batchSize, location, mhrRates,
      });
      if (smAlt) candidates.push(smAlt);
    }

    // lowestWaste badge — highest material utilization among feasible candidates
    const feasible = candidates.filter((c) => c.isFeasible);
    if (feasible.length > 0) {
      feasible.reduce((m, c) =>
        c.blankSpec.utilizationPct > m.blankSpec.utilizationPct ? c : m,
      ).badges.lowestWaste = true;
    }

    return {
      bomItemId: id, batchSize, location,
      currency: locInfo.code, currencySymbol: locInfo.symbol,
      candidates,
    };
  }

  private buildCandidateBlankSpec(args: {
    family: string;
    sheetThicknessMm: number;
    flatPatternAreaMm2: number;
    grossWeightKg: number;
    finishedWeightKg: number;
    maxLength: number;
    maxWidth: number;
    blankResult: BlankResult | null;
    materialDensityKgM3: number;
    materialCostPerKg: number;
  }): BlankSpecDto {
    const { family, sheetThicknessMm, flatPatternAreaMm2, grossWeightKg, finishedWeightKg,
            maxLength, maxWidth, blankResult, materialDensityKgM3, materialCostPerKg } = args;

    if (family === 'sheet_metal' && flatPatternAreaMm2 > 0 && sheetThicknessMm > 0) {
      const blankL  = maxLength > 0 ? maxLength : Math.sqrt(flatPatternAreaMm2);
      const blankW  = blankL > 0 ? flatPatternAreaMm2 / blankL : Math.sqrt(flatPatternAreaMm2);
      const wasteKg = Math.max(0, grossWeightKg - finishedWeightKg);
      return {
        form:           'sheet',
        sizeLabel:      `${Math.round(blankL)}×${Math.round(blankW)}×${sheetThicknessMm}mm`,
        grossWeightKg,
        netWeightKg:    finishedWeightKg,
        utilizationPct: grossWeightKg > 0 ? Math.min(100, (finishedWeightKg / grossWeightKg) * 100) : 0,
        wasteKg,
        wasteCost:      r2(wasteKg * materialCostPerKg),
      };
    }

    if (blankResult && materialDensityKgM3 > 0 && blankResult.billetVolMm3 > 0) {
      // The stock bought per part: the piece itself, or its share of a whole bar or plate when the stock model states one.
      const blankGrossKg = (blankResult.purchasedVolMm3 ?? blankResult.billetVolMm3) / 1e9 * materialDensityKgM3;
      const wasteKg      = Math.max(0, blankGrossKg - finishedWeightKg);
      return {
        form:           blankResult.form as BlankSpecDto['form'],
        sizeLabel:      blankResult.sizeLabel,
        grossWeightKg:  Math.round(blankGrossKg * 1000) / 1000,
        netWeightKg:    finishedWeightKg,
        utilizationPct: blankResult.utilizationPct ??
          (blankGrossKg > 0 ? Math.min(100, (finishedWeightKg / blankGrossKg) * 100) : 0),
        wasteKg:        Math.round(wasteKg * 1000) / 1000,
        wasteCost:      r2(wasteKg * materialCostPerKg),
        ...(blankResult.requestedFormUnavailable
          ? { stockFormOverrideNote: blankResult.requestedFormUnavailable.reason }
          : {}),
      };
    }

    const wasteKg = Math.max(0, grossWeightKg - finishedWeightKg);
    return {
      form:           'billet',
      sizeLabel:      'Stock blank',
      grossWeightKg,
      netWeightKg:    finishedWeightKg,
      utilizationPct: grossWeightKg > 0 ? Math.min(100, (finishedWeightKg / grossWeightKg) * 100) : 0,
      wasteKg,
      wasteCost:      r2(wasteKg * materialCostPerKg),
    };
  }

  private buildMilledAlternativeCandidate(args: {
    volume: number; surfaceArea: number;
    maxLength: number; maxWidth: number; maxHeight: number;
    finishedWeightKg: number; holeCount: number;
    materialCostPerKg: number; materialDensityKgM3: number;
    materialSource: 'db' | 'default'; batchSize: number;
    mhrRates: Awaited<ReturnType<typeof this.rates.resolveMHRRates>>;
    location: string;
    machiningCalculators: MachiningCalculators;
    millingRemovalRateMm3PerMin: number | null;
    /** Reference per-side stock allowance of the bounding-box billet (BlankOptimizerService.stockAllowanceFor); null = rule not staged. */
    stockAllowancePerSideMm: number | null;
  }): CandidateRouteDto | null {
    const { volume, surfaceArea, maxLength, maxWidth, maxHeight, finishedWeightKg,
            holeCount, materialCostPerKg, materialDensityKgM3, materialSource,
            batchSize, mhrRates, location, stockAllowancePerSideMm } = args;

    // The ONE bounding-box billet definition (blank-stock-candidates.ts),
    // with the reference stock-allowance rule — not a copy of its formula.
    const blankResult = billetFallback({ length: maxLength, width: maxWidth, height: maxHeight }, volume, stockAllowancePerSideMm);
    const billetVol = blankResult.billetVolMm3;
    const blankGrossKg = materialDensityKgM3 > 0 ? billetVol / 1e9 * materialDensityKgM3 : 0;
    const wasteKg      = Math.max(0, blankGrossKg - finishedWeightKg);

    const cncInput: MachiningCostInput = {
      volume, surfaceArea, maxLength, maxWidth, maxHeight,
      holeCount, holeGroups: [], pocketCount: 0,
      materialGrade: null, materialCostPerKg, materialDensityKgM3, materialSource,
      threads: [], tightestToleranceMm: null, gdtFeatureCount: 0,
      batchSize, family: 'milled', finishedWeightKg,
      deburrRate: preferRealRate(mhrRates.manualDeburr, mhrRates.deburring), inspectionRate: preferRealRate(mhrRates.machiningInspection, mhrRates.inspection), xrfRate: mhrRates.xrf,
      surfaceTreatment: null, surfaceTreatmentDbRate: null,
      inspectedFeatures: [],
      location, blankResult,
      machinabilityRating: undefined, featureOps: undefined,
      // No feature graph on this path: the stock-to-part volume is one Bulk Milling operation, timed by its calculator.
      machiningCalculators: args.machiningCalculators, millingRemovalRateMm3PerMin: args.millingRemovalRateMm3PerMin,
      mhrRate: mhrRates.cnc3ax, tappingRate: mhrRates.tapping,
    };

    const cost = computeMillingCostSummary(cncInput, '3_axis_mill' as MachineClassId);
    const blankSpec: BlankSpecDto = {
      form:           'billet',
      sizeLabel:      blankResult.sizeLabel,
      grossWeightKg:  Math.round(blankGrossKg * 1000) / 1000,
      netWeightKg:    finishedWeightKg,
      utilizationPct: blankResult.utilizationPct ?? 0,
      wasteKg:        Math.round(wasteKg * 1000) / 1000,
      wasteCost:      r2(wasteKg * materialCostPerKg),
    };

    return {
      candidateId:      'alt-3_axis_mill',
      blankSpec,
      routeLabel:       '3-Axis Milling (from billet)',
      routeId:          '3_axis_mill',
      processLines:     cost.processLines,
      totalCost:        cost.totalCost,
      materialCost:     cost.materialCost,
      totalProcessCost: cost.totalProcessCost,
      cycleTimes:       { totalMin: cost.cycleTimes.totalMin },
      isFeasible:       true,
      feasibilityNotes: ['Alternative: machine from solid billet — higher material waste, typically 1.5–3× more expensive'],
      isPrimary:        false,
      badges:           { lowestCost: false, fastest: false, lowestWaste: false },
    };
  }

  private buildSMAlternativeCandidate(args: {
    flatPatternAreaMm2: number; sheetThicknessMm: number; finishedWeightKg: number;
    cutLengthMm: number; pierceCount: number; bendCount: number; holeCount: number;
    threads: Array<{ size: string; count: number }>;
    grade: string | null; materialCostPerKg: number; materialDensityKgM3: number;
    materialSource: 'db' | 'default'; batchSize: number; location: string;
    mhrRates: Awaited<ReturnType<typeof this.rates.resolveMHRRates>>;
  }): CandidateRouteDto | null {
    const { flatPatternAreaMm2, sheetThicknessMm, finishedWeightKg, cutLengthMm, pierceCount,
            bendCount, holeCount, threads, grade, materialCostPerKg, materialDensityKgM3,
            materialSource, batchSize, location, mhrRates } = args;

    if (flatPatternAreaMm2 <= 0 || sheetThicknessMm <= 0) return null;

    // NOTE: this synchronous helper builds a secondary/alternative route candidate
    // ("machine from solid billet") and has no DB access, so it can't call
    // resolveProcessIdentities() the way the primary cost-summary path does (see
    // getCostSummary()). Its processLines are left without processGroup/processRoute/
    // operation — consumers must fall back to deriving group from machineClass for
    // this path rather than getting a fabricated value here.
    const cost = computeCostSummary({
      sheetThicknessMm, cutLengthMm, pierceCount, bendCount,
      flatPatternAreaMm2, holeCount, threads,
      materialGrade: grade,
      materialCostPerKg, materialDensityKgM3, materialSource,
      batchSize, family: 'sheet_metal', location,
      mhrRates,
      directLaborRatePerHr:  mhrRates.directLaborRate  ?? undefined,
      qaInspectorRatePerHr:  mhrRates.qaInspectorRate  ?? undefined,
    });

    const grossKg = flatPatternAreaMm2 * sheetThicknessMm / 1e9 * materialDensityKgM3;
    const wasteKg = Math.max(0, grossKg - finishedWeightKg);
    const blankSpec: BlankSpecDto = {
      form:           'sheet',
      sizeLabel:      `${sheetThicknessMm}mm sheet blank`,
      grossWeightKg:  Math.round(grossKg * 1000) / 1000,
      netWeightKg:    finishedWeightKg,
      utilizationPct: grossKg > 0 ? Math.min(100, (finishedWeightKg / grossKg) * 100) : 0,
      wasteKg:        Math.round(wasteKg * 1000) / 1000,
      wasteCost:      r2(wasteKg * materialCostPerKg),
    };

    return {
      candidateId:      'alt-sm-laser',
      blankSpec,
      routeLabel:       'Laser Cut + Press Brake (from sheet)',
      routeId:          'sm-laser',
      processLines:     cost.processLines,
      totalCost:        cost.totalCost,
      materialCost:     cost.materialCost,
      totalProcessCost: cost.totalProcessCost,
      cycleTimes:       { totalMin: cost.cycleTimes.totalMin },
      isFeasible:       true,
      feasibilityNotes: ['Alternative: form from constant-thickness sheet stock — requires flat pattern geometry'],
      isPrimary:        false,
      badges:           { lowestCost: false, fastest: false, lowestWaste: false },
    };
  }

  /**
   * Drilled-hole groups for machining costing, taken from the part's CAD
   * machining features (cad-engine machining_feature_recognizer): the real
   * diameter, occurrence count and real hole depth of every drilled
   * SimpleHole, grouped by diameter (0.1 mm), keeping the deepest occurrence's
   * depth for the group. Parts whose stored feature graph predates machining
   * features keep summary.holeGroups, which carries no depth — drilling then
   * reports that missing CAD depth as a gap rather than assuming one.
   */
  /**
   * Turned part geometry from CAD, for the lathe cycle-time physics:
   *   diameter — the largest turned outer diameter the cad-engine recognised
   *              (machining_features Ring:outer_diameter);
   *   length   — the bounding-box extent along the turning axis: the box
   *              dimension furthest from that diameter (the other two span
   *              the diameter), e.g. 3.0 mm for a 17.6 × 17.6 × 3.0 mm disc;
   *   rings    — every turned outer diameter recognised, each with its own
   *              diameter, length and faces: the turning engine turns each
   *              from the bar (turned-diameters.ts). The diameter and length
   *              above size the bar and the lathe.
   *   throughBore — the hole through the whole part on that axis, when it
   *              has one: the end faced second is faced as far as it.
   * Without a recognised turned diameter both fall back to the CAD bounding
   * box (largest cross-section / longest side), the source says so, and
   * there are no rings.
   */
  private resolveTurnedGeometry(
    fg: any,
    bbox: { length: number; width: number; height: number },
  ): { diameterMm: number; lengthMm: number; diameterSource: string; lengthSource: string; rings: TurnedRing[]; throughBoreMm: number | null } | null {
    const dims = [bbox.length, bbox.width, bbox.height].filter((d) => d > 0);
    if (dims.length < 3) return null;
    const rings = turnedRings(fg?.machining_features?.features);
    // The hole through the whole part on its turning axis (the CAD stock model's bore, read about the axis the turned diameters share).
    const stock = (fg as { machining_features?: { stock?: { bore?: { diameter_mm?: unknown } | null; axis_source?: unknown } | null } | null } | null)?.machining_features?.stock;
    const bore = Number(stock?.bore?.diameter_mm);
    const throughBoreMm = stock?.axis_source === 'turned' && bore > 0 ? bore : null;
    if (rings.length === 0) {
      return {
        diameterMm: Math.max(bbox.width, bbox.height),
        lengthMm: bbox.length,
        diameterSource: 'CAD: bounding-box cross-section (no turned-diameter feature recognised)',
        lengthSource: 'CAD: bounding-box length (no turned-diameter feature recognised)',
        rings,
        throughBoreMm,
      };
    }
    const diameter = Math.max(...rings.map((ring) => ring.diameterMm));
    const length = dims.reduce((best, d) => (Math.abs(d - diameter) > Math.abs(best - diameter) ? d : best), dims[0]!);
    return {
      diameterMm: diameter,
      lengthMm: length,
      diameterSource: 'CAD: largest turned outer diameter (Ring feature)',
      lengthSource: 'CAD: bounding-box extent along the turning axis',
      rings,
      throughBoreMm,
    };
  }

  /**
   * The machining calculators, per catalog operation, from the one shared
   * calculator catalog fetch: every Machining process_calculator_mappings row
   * that carries a calculator, with that calculator's fields (the stored
   * formulas the machining engine evaluates — migration 804).
   */
  /**
   * How a milled part's work is divided where a mill's axes cannot take every setup (user decision 2026-12-03): for each of `classes` that leaves
   * setups, the operations that stay on it and those of the setups it leaves, each planned by the one definition of the part's operations so it is
   * timed on the machine that makes it. A flat face or a wall goes with the setup that reaches it by direction: one the mill takes where one does,
   * one it leaves only when no other reaches it (setup-axis-rule.ts placeFaces). `unreachedFaces`: the faces none of the part's setups reaches.
   * Nothing is split when no other machine could take the work (`canTransfer`).
   */
  private async milledSetupSplits(args: {
    item: any; fg: any; grade: string | null; accessToken: string; asSuppliedFaceIds: readonly number[] | undefined;
    featureOps: OperationLine[] | undefined; classes: readonly MachineClassId[]; canTransfer: boolean;
  }): Promise<{ splits: Map<MachineClassId, MilledSetupSplit>; unreachedFaces: number }> {
    const { item, fg, featureOps } = args;
    const splits = new Map<MachineClassId, MilledSetupSplit>();
    const rule = (await this.machiningLookup.getSetupAxisRule()).rule;
    if (!rule) return { splits, unreachedFaces: 0 };
    const graphFeatures = (fg?.feature_graph_v2?.features ?? []) as Array<{
      id?: string; feature_type?: string;
      occurrences?: Array<{ tool_axis?: readonly number[] | null; tool_axis_bidirectional?: boolean | null; face_ids?: readonly number[] | null }>;
    }>;
    const setups = partSetups(graphFeatures, rule);
    const faces = (Array.isArray(fg?.face_graph?.face_attributes) ? fg.face_graph.face_attributes : []) as FaceDirection[];
    const unreachedFaces = placeFaces(setups, graphFeatures, faces, rule).unreached.length;
    if (!featureOps || !args.canTransfer) return { splits, unreachedFaces };
    const featureWork = (ops: OperationLine[] | undefined) => (ops ?? []).filter((o) => o.source === 'feature');
    for (const cls of args.classes) {
      const left = setupsBeyondClass(setups, cls, rule);
      if (left.length === 0) continue;
      const placed = placeFaces(setups, graphFeatures, faces, rule, (setup) => !left.includes(setup)).setups;
      const beyond = placed.filter((_, index) => left.includes(setups[index]!));
      const planOf = (keep: 'only' | 'rest', of: any) => this.machiningFeaturePlan(
        of, { ...fg, feature_graph_v2: { ...fg.feature_graph_v2, features: featuresBySetups(graphFeatures, beyond, keep) } }, args.grade, args.accessToken, args.asSuppliedFaceIds,
      );
      // The work on the stock and on the part as a whole stays with the route's own machine; what the drawing adds is on the whole plan, once.
      const [rest, only] = await Promise.all([planOf('rest', item), planOf('only', { ...item, drawingIntelligence: null })]);
      const away = featureWork(only.featureOps);
      const sides = (of: readonly PartSetup[]): SetupApproach[] => of.map(({ axis, principal }) => ({ axis, principal }));
      if (away.length > 0) {
        splits.set(cls, {
          stay: [...featureOps.filter((o) => o.source !== 'feature'), ...featureWork(rest.featureOps)], away, awaySetups: left.length,
          stayApproaches: sides(setups.filter((setup) => !left.includes(setup))), awayApproaches: sides(left),
        });
      }
    }
    return { splits, unreachedFaces };
  }

  /**
   * The work a route's machine leaves, on the capable machine that does it for the least: that machine's own lines (its cutting and its part
   * setup, which lead its quote) and the workholding it chose for those setups. Null when none of `classes` prices it.
   */
  private transferOffer(
    args: { base: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'>; classes: readonly MachineClassId[]; rateOf: (cls: MachineClassId) => MHRRateInput; tapping: MHRRateInput },
    away: { ops: OperationLine[]; threads: MachiningCostInput['threads']; setups: number | null; approaches?: readonly SetupApproach[] | null }, from: MachineClassId,
  ) {
    const offers = args.classes.filter((cls) => cls !== from).map((cls) => {
      const rate = args.rateOf(cls);
      // The piece it loads is the route's own (its stock, for the weight a setup handles): only these operations are cut on it here.
      const quote = computeMillingCostSummary({
        ...args.base, featureOps: away.ops, threads: away.threads,
        // The sides it is given: those the route's own machine leaves, or with none named every side of the part.
        ...(args.base.partSetup ? { partSetup: { ...args.base.partSetup, setups: away.setups, ...(away.approaches ? { approaches: away.approaches } : {}) } } : {}),
        mhrRate: rate, tappingRate: this.rates.inheritCncTappingRate(args.tapping, rate),
      }, cls);
      const lines = ownMachineLines(quote.processLines, cls);
      return {
        cls, lines, cost: lines.reduce((t, l) => t + l.totalCost, 0), gaps: lines.filter((l) => l.physicsGap).length,
        // The clampings this machine needs for the sides it is given, by its own axes.
        setupCount: quote.setupCount ?? 1,
        workholding: quote.machiningWorkholding ?? null, tooling: quote.machiningTooling ?? [],
      };
    }).filter((offer) => offer.lines.length > 0);
    return offers.sort((a, b) => a.gaps - b.gaps || a.cost - b.cost)[0] ?? null;
  }

  /** Said of a lathe + mill route: what the lathe has no live tool for, and the mill that makes it. */
  private offAxisOnAMill(lathe: MachineClassId, mill: MachineClassId, work: LiveToolWork): string {
    return `The ${this.humanizeMachineClass(lathe)} has no live-tool spindle, so the ${this.humanizeMachineClass(mill)} is used after turning to ${describeLiveToolWork(work)}, as its own operation with its own setup.`;
  }

  /**
   * The mills a turned part's off-axis work can go to after a lathe with no live-tool spindle (turnedWithMill): the location's mills that
   * hold the part and have a rate, discovered from the database as every route's machines are.
   */
  private async millsAfterALathe(
    location: string, accessToken: string, rates: ReadonlyMap<string, MHRRateInput>,
    part: { maxLength: number; maxWidth: number; maxHeight: number; finishedWeightKg: number },
  ): Promise<{ cls: MachineClassId; rate: MHRRateInput }[]> {
    const discovered = await this.machineDiscoveryService.getEligibleClasses('primary_milling', location, accessToken);
    return discovered.flatMap((cls) => {
      const rate = rates.get(cls);
      if (!rate || !hasMachineRate(rate)) return [];
      const candidate = rate.selection?.balanced?.candidate;
      const holds = checkMachiningCapability(cls as MachineClassId, part.maxLength, part.maxWidth, part.maxHeight, part.finishedWeightKg, candidate?.capability, candidate?.capabilitySource).overallCapable;
      return holds ? [{ cls: cls as MachineClassId, rate }] : [];
    });
  }

  /**
   * A lathe with no live-tool spindle and a mill after it, as one route (user decision 2026-12-11, the lathe + mill route): the lathe
   * turns the part by its own programs, and the work off the turning axis (cross and off-axis holes, their threads, slots, flats) is
   * cut on the capable mill that does it for the least, by the programs planned for it from the turned piece (cam-time.ts
   * latheAndMillCam), with that mill's own part setup and its clampings for the sides those programs cut from. One quote, checked as
   * every route of two machines is (composedRoute): it may be recommended only when nothing is left to review. Null when the part's
   * programs hold no such work or no mill prices it: the lathe's own route stands as it is, not capable.
   */
  private turnedWithMill(args: {
    cls: MachineClassId; rate: MHRRateInput;
    /** The lathe's whole input, its stock on it: the mill is given the same piece (the route's stock, for the weight a setup handles). */
    input: MachiningCostInput;
    mills: readonly { cls: MachineClassId; rate: MHRRateInput }[];
    camOf: (lathe: MHRRateInput, mill: MHRRateInput) => { lathe: LatheCamTime; mill: CamTime } | null;
    tapping: MHRRateInput; partSetup: NonNullable<MachiningCostInput['partSetup']>; liveTool: LiveToolWork;
    withStock: (cost: CostSummaryDto) => CostSummaryDto; latheHolds: boolean;
    finer: Awaited<ReturnType<BomItemCostingService['finerOperations']>>;
  }): { cost: CostSummaryDto; findings: ComposedRouteFinding[]; mill: MachineClassId } | null {
    // The holes off the turning axis are the mill's to drill, the rest the lathe's: each machine's drills wear for its own holes.
    const holes = splitHoleGroups(args.input.holeGroups, args.liveTool.holes);
    const offers = args.mills.flatMap(({ cls, rate }) => {
      const cam = args.camOf(args.rate, rate);
      if (!cam) return [];
      const sides = cam.mill.approaches;
      // What a live tool would make is this mill's: the milling the sequencer plans on the keyways, slots and flats, and the drilling of
      // the holes off the axis. Its programs time them; these give the tools that wear, for the programs' minutes, as on a live-tool lathe.
      const drilled = drillingOperationOf(args.input, holes.offAxis, rate);
      const work = [...(args.input.latheMilling ?? []), ...(drilled ? [drilled] : [])];
      const quote = computeMillingCostSummary({
        ...args.input, family: 'milled', mhrRate: rate, tappingRate: this.rates.inheritCncTappingRate(args.tapping, rate),
        // Its programs time all it cuts; the turning, the holes on the axis and what the drawing calls for on the diameters are the lathe's.
        cam: cam.mill, camOnly: true, latheCam: null, featureOps: work, holeGroups: [], holeCount: 0,
        externalThreads: [], knurls: [], turnedGrooves: [], latheMilling: [],
        // The sides its programs cut from: its clampings are counted from them by its own axes.
        partSetup: { ...args.partSetup, setups: sides.length > 0 ? sides.length : null, approaches: sides },
      }, cls);
      // Its own lines, then what its programs leave to a sinker EDM: an estimate line at that machine's rate, which the engine writes among
      // the mill's lines and which is stated here after them, with the work it is of.
      const leftToEdm = (l: ProcessLineCost) => isCamEdmLine(l.process);
      // Its milling line lists the keyways, slots and flats it mills for the lathe, as a live-tool lathe's milling line does (each with
      // its calculator's time on this mill's spindle, as the engine times them).
      const milled = milledFeatureRows(timeOperations(args.input.latheMilling ?? [], args.input.machiningCalculators, spindleLimitSeed(rate, args.input.location)) as typeof args.input.latheMilling);
      const withMilled = (l: ProcessLineCost): ProcessLineCost => (milled.length > 0 && l.camTime && l.process === realProcessName(cls)
        ? { ...l, featureBreakdown: [...(l.featureBreakdown ?? []), ...milled] } : l);
      const lines = [...ownMachineLines(quote.processLines.filter((l) => !leftToEdm(l)), cls).map(withMilled), ...quote.processLines.filter(leftToEdm)];
      return lines.length === 0 ? [] : [{
        cls, lines, cam, cost: lines.reduce((t, l) => t + l.totalCost, 0), gaps: lines.filter((l) => l.physicsGap).length,
        setupCount: quote.setupCount ?? 1, workholding: quote.machiningWorkholding ?? null, tooling: quote.machiningTooling ?? [],
      }];
    });
    const offer = offers.sort((a, b) => a.gaps - b.gaps || a.cost - b.cost)[0];
    if (!offer) return null;
    // The lathe's own work: its programs' turning, with the tapping and the milling left to the mill.
    const turned = args.withStock(computeTurningCostSummary({
      ...args.input, latheCam: offer.cam.lathe, threads: [], latheMilling: [], holeGroups: holes.onAxis, holeCount: holes.onAxis.reduce((sum, g) => sum + g.count, 0),
    }, args.cls));
    const latheSetups = turned.setupCount ?? 1;
    const made = this.composedRoute({
      cls: args.cls, rate: args.rate, ownCost: turned, offer,
      // Every program is one machine's: the lathe's chuckings and the mill's clampings are the route's setups.
      awaySetups: offer.setupCount, ownSides: latheSetups, allSetups: latheSetups + offer.setupCount, unreachedFaces: 0,
      ownHolds: args.latheHolds, awayHolds: true, finer: args.finer,
    });
    return { ...made, mill: offer.cls };
  }

  /**
   * A route whose machine leaves work to another, as one quote: its own work, the other machine's lines after it, the finer operations its
   * tolerances need and both machines' workholding; with what of the pair is not verified (route-transfer.ts composedRouteReview). The route may be
   * recommended only when nothing is left to review (project owner's decision of 2026-12-03).
   */
  private composedRoute(args: {
    cls: MachineClassId; rate: MHRRateInput; ownCost: CostSummaryDto; offer: NonNullable<ReturnType<BomItemCostingService['transferOffer']>>;
    /** The part's sides in all (null: not read), and how many of them each machine is given. */
    awaySetups: number; ownSides: number | null; allSetups: number | null; unreachedFaces: number; ownHolds: boolean; awayHolds: boolean;
    finer: Awaited<ReturnType<BomItemCostingService['finerOperations']>>;
  }): { cost: CostSummaryDto; findings: ComposedRouteFinding[] } {
    const { cls, ownCost, offer } = args;
    const own = this.humanizeMachineClass(cls), away = this.humanizeMachineClass(offer.cls);
    const priced = args.finer.price?.(args.rate);
    const lines = withFinerOperations(appendLines(ownCost, offer.lines, afterOwnMachine(ownCost.processLines, cls)), priced, cls);
    const ownHeld = ownCost.machiningWorkholding?.setups ?? [];
    // The other machine's setups follow the route's own, and an item made for one of them keeps a key of its own.
    const awayHeld = (offer.workholding?.setups ?? []).map((held, index) => ({ ...held, setup: ownHeld.length + index + 1 }));
    const tooling = [...(ownCost.machiningTooling ?? []), ...offer.tooling.map((item) => ({
      ...item, key: `${item.key}@${offer.cls}`, setup: ownHeld.length + item.setup,
      // The description names the setup too: it is renumbered with the item, or the two machines' "setup 1" read as one tool written twice.
      description: item.description.replace(/\(setup \d+\)/, `(setup ${ownHeld.length + item.setup})`),
    }))];
    const kind = ownCost.machiningWorkholding?.machineKind ?? offer.workholding?.machineKind;
    const cost: CostSummaryDto = {
      ...lines,
      // The route's setups: each machine's own clampings for the sides it is given.
      setupCount: (ownCost.setupCount ?? 1) + offer.setupCount,
      setupsByMachine: [
        { machineClass: cls, label: own, setups: ownCost.setupCount ?? 1 },
        { machineClass: offer.cls, label: away, setups: offer.setupCount },
      ],
      ...(kind ? { machiningWorkholding: { machineKind: kind, setups: [...ownHeld, ...awayHeld] } } : {}),
      ...(tooling.length > 0 ? { machiningTooling: tooling } : {}),
    };
    const findings = composedRouteReview({
      own, away, facesUnreached: args.unreachedFaces, ownHoldsThePart: args.ownHolds, awayHoldsThePart: args.awayHolds,
      unpricedLines: cost.processLines.filter((l) => l.physicsGap).map((l) => l.process),
      setups: { all: args.allSetups, own: args.ownSides ?? 0, away: args.awaySetups },
      awaySetupCosted: offer.lines.some((l) => l.process === 'Part Setup' && !l.physicsGap && l.totalCost > 0),
      tolerancesUnsettled: [...args.finer.unsettled, ...(priced?.warnings ?? [])],
      toolingUnsettled: [
        ...(ownCost.machiningWorkholding ? [] : [`the workholding on the ${own} was not chosen`]),
        ...(offer.workholding ? [] : [`the workholding on the ${away} was not chosen`]),
        ...[...ownHeld.map((held) => ({ held, on: own })), ...awayHeld.map((held) => ({ held, on: away }))]
          .filter(({ held }) => held.workholder === null).map(({ held, on }) => `setup ${held.setup} on the ${on} has no workholder chosen`),
        ...tooling.filter((item) => item.costUsd === null).map((item) => `${item.description} is not costed${item.notCosted ? ` (${item.notCosted})` : ''}`),
      ],
      inspectionCosted: cost.processLines.some((l) => /inspection/i.test(l.process) && !l.physicsGap && l.totalCost > 0),
    });
    return { cost, findings };
  }

  /**
   * What times and prices a feature's machining operation (secondary-machining-cost.ts): the machining calculators with their lookup tables for the part's
   * material, and the HR Rates machine each calculator runs on as the machining engine assigns it (drilling and reaming on the mill the part is on).
   */
  private async featureMachiningPricing(
    id: string, accessToken: string, grade: Parameters<typeof detectMaterialClass>[0], mhrRates: Awaited<ReturnType<RateResolutionService['resolveMHRRates']>>,
    /** The part's feature graph: its material machinability scales the cutter's speed, as every milling calculator takes it. */
    fg?: any,
  ) {
    const matClass = detectMaterialClass(grade);
    const finishing = await this.machiningLookup.getMillingFinishing(matClass);
    const machinabilityRating = (fg?.machining_features?.material_machinability ?? null) as number | null;
    const [finishBoringTable, gunDrillTable, deepBoreMaterials, surfaceGrindingParams, internalGrindingParams, grindingParams, capabilityRuleSet, calculators, deburrParams, workbook] = await Promise.all([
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
        matClass, workbook, finishBoringTable, gunDrillTable, deepBoreMaterials, surfaceGrindingParams, internalGrindingParams, grindingParams,
        capabilityRules: capabilityRuleSet.rules, deburrParams, finishing, machinabilityFactor: machinabilityRating != null ? machinabilityRating / 75 : 1.0,
      },
      machineFor: (mill: MHRRateInput) => (calculator: string): MHRRateInput | undefined => ({
        Drilling: mill,
        Reaming: mill,
        // A stepped hole is drilled step by step on the same mill as a plain hole.
        'Step Drilling': mill,
        // A cavity or pocket the primary process does not form is roughed out on the same mill.
        'Rough Milling': mill,
        // The faces and walls the primary process leaves are milled on the part's own mill.
        'Fine Finish Milling': mill,
        Contouring: mill,
        'Jig Boring': mhrRates.jigBore,
        'Gun Drilling': mhrRates.gunDrill,
        'Deep Bore Machine': mhrRates.deepBoreMachine,
        'Surface Grinding': mhrRates.surfaceGrinder,
        'Internal Grinding': mhrRates.internalGrinder,
        'Cylindrical Grinding': mhrRates.cylindricalGrinder,
        'Jig Grind': mhrRates.jigGrind,
      } as Record<string, MHRRateInput | undefined>)[calculator],
    };
  }

  /**
   * A machined part's finer operations (user decision 2026-12-03): every feature whose required tolerance is finer than the operation that makes it holds
   * (feature-tolerance.service.ts) gets the cheapest capable finer operation, priced as the machining after a casting is (secondary-machining-cost.ts), with the
   * requirement and the reason on its line. Returns what prices them for a route's own machine: an operation that machine runs (reaming) is costed in the setup
   * the part already has there, one on another machine (a grinder) with that machine's own setup. `price` is null when no feature needs one, or the part's
   * tolerances were not assessed (the Tolerances tab says why). `unsettled`: why a tolerance of the part is not settled whatever the route (not assessed,
   * or a toleranced feature that could not be judged), which a route is not recommended over.
   */
  private async finerOperations(args: {
    id: string; accessToken: string; family: string; grade: Parameters<typeof detectMaterialClass>[0];
    mhrRates: Awaited<ReturnType<RateResolutionService['resolveMHRRates']>>; batchSize: number; routeClasses: readonly string[];
    /** What the tolerance engine decided of the part's features (getMachiningNeed for `family`): read once by the caller, which also gives it to engineFinishTrigger. */
    need: MachiningNeedView;
  }): Promise<{ price: ((route: MHRRateInput) => { lines: ProcessLineCost[]; warnings: string[] }) | null; unsettled: string[] }> {
    const { id, accessToken, mhrRates, need } = args;
    if (!need.assessed) return { price: null, unsettled: [`the part's tolerances were not assessed (${need.reason ?? 'no reason given'})`] };
    const undecided = (need.result?.features ?? []).filter((f) => f.verdict === 'undecided' && f.requirements.length > 0).length;
    const unsettled = undecided > 0 ? [`${undecided} toleranced feature${undecided === 1 ? '' : 's'} could not be judged`] : [];
    if (!need.result?.machiningRequired) return { price: null, unsettled };
    const others = [mhrRates.jigBore, mhrRates.gunDrill, mhrRates.deepBoreMachine, mhrRates.surfaceGrinder, mhrRates.internalGrinder, mhrRates.cylindricalGrinder, mhrRates.jigGrind];
    const [pricing, identities] = await Promise.all([
      this.featureMachiningPricing(id, accessToken, args.grade, mhrRates),
      this.rates.resolveProcessIdentities(accessToken, [...args.routeClasses, ...others.map((r) => r?.machineClass).filter((c): c is string => !!c)], args.family),
    ]);
    const price = (route: MHRRateInput) => {
      const { lines, warnings } = priceSecondaryMachining({
        need: need.result!,
        instances: need.instances,
        calculators: pricing.calculators,
        lookupContext: pricing.lookupContext,
        identityFor: (machineClass) => (identities as Record<string, { processGroup: string; processRoute: string; operation: string }>)[machineClass],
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
    /** The part being costed: its own field values (calculator_field_overrides) are laid over the calculators, which then say which of their steps the part can set. */
    bomItemId?: string,
  ): Promise<MachiningCalculators> {
    const catalog = await this.loadCalculatorCatalog(accessToken);
    const out: MachiningCalculators = {};
    // Only rows on a machining station class (the calculators migration 804
    // maps). Older Machining rows on another class — e.g. the Tapping rows on
    // class 'tapping' bound to the Sheet Metal tapping calculator (migration
    // 702) — are not machining calculators and must not take an operation.
    const spec = loadMachiningCalculatorSpec();
    const stations = spec.stations;
    const machiningCalculatorNames = new Set(spec.calculators.map((c) => c.name));
    for (const m of catalog.mappings as any[]) {
      if (m.process_group !== 'Machining' || !m.calculator_id || out[m.operation] || !(m.machine_class in stations)) continue;
      const calc = (catalog.calculators as any[]).find((c) => c.id === m.calculator_id);
      // Only a calculator of the machining spec: a station class also carries older rows bound to another domain's
      // calculator (the drill press's Sheet Metal - Counterboring / Countersinking), which must not take an operation.
      if (calc && !machiningCalculatorNames.has(calc.name)) continue;
      const fields = (catalog.fields as any[]).filter((f) => f.calculator_id === m.calculator_id);
      if (!calc || fields.length === 0) continue;
      // Each field with where its default comes from (the spec's note; the database has no column for it).
      out[m.operation] = { calculatorId: calc.id, name: calc.name, version: calc.version ?? 1, fields: withSpecNotes(calc.name, fields) };
    }
    if (!bomItemId) return out;
    return forPart(out, overridesByCalculator(await CalculatorFieldOverridesService.rows(this.databaseService.getClient(accessToken), bomItemId)));
  }

  /**
   * The inputs of one machining calculator for this part, from the database:
   * the part's own CAD measurements for the calculator's key inputs (unless
   * the caller passes its own keys — the engineer editing Hole Diameter in
   * the dialog), and every lookup-table input resolved from
   * machining_reference_data by the SAME resolver the cost engine uses
   * (machining-lookup-seeds.ts). Anything that cannot be resolved is named in
   * `missing` with the reason — never filled with a stand-in.
   */
  async resolveCalculatorInputs(
    id: string,
    calculatorId: string,
    keys: Record<string, number>,
    userId: string,
    accessToken: string,
    location?: string,
    batchSize?: number,
    runKey?: string,
    machine?: { id: string; liveTool: boolean },
  ): Promise<CalculatorInputsDto> {
    const machining = await this.resolveMachiningCalculators(accessToken);
    if (Object.values(machining).some((c) => c.calculatorId === calculatorId)) {
      return { ...(await this.resolveMachiningCalculatorInputs(id, calculatorId, keys, userId, accessToken, location, batchSize, machine)), processGroup: 'Machining' };
    }
    const heat = await this.calculatorCatalogService.loadHeatTreatmentCalculators(accessToken);
    if (Object.values(heat).some((c) => c.calculatorId === calculatorId)) {
      return this.resolveHeatTreatmentCalculatorInputs(id, calculatorId, heat, keys, userId, accessToken, location, batchSize, runKey);
    }
    const casting = await this.calculatorCatalogService.loadDieCastingCalculators(accessToken);
    const operation = Object.keys(casting).find((k) => casting[k]!.calculatorId === calculatorId);
    if (!operation) throw new BadRequestException(`Calculator ${calculatorId} is not a reference calculator of a costed process (Machining, Die Casting, Heat Treatment)`);
    if (!location) throw new BadRequestException('location is required: die-casting inputs come from costing the part at a location');
    const def = casting[operation]!;
    const inputFields = new Set(def.fields.filter((f) => f.field_type !== 'calculated').map((f) => f.field_name));
    const summary = await this.getCostSummary(id, userId, accessToken, batchSize, location);
    const runs = engineRunsOf(calculatorId, ((summary as any).processLines ?? []) as ProcessLineCost[], (summary as any).calculatorRuns);
    const run = runKey ? runs.find((r) => r.key === runKey) : runs[0];
    const base = { calculatorId, operation, processGroup: 'Die Casting' };
    if (!run) {
      return {
        ...base, inputs: {}, provenance: {}, lookupMatches: {},
        missing: [runKey
          ? `${def.name}: no run "${runKey}" in this part costing (runs: ${runs.map((r) => r.key).join(', ') || 'none'})`
          : `${def.name} was not run for this part at ${location} (the process is not on its costed route)`],
      };
    }
    const fromEngine = inputsOfRun(run, inputFields);
    for (const [field, value] of Object.entries(keys)) {
      if (!inputFields.has(field)) continue;
      fromEngine.inputs[field] = value;
      fromEngine.provenance[field] = 'Entered in the calculator';
      delete fromEngine.lookupMatches[field];
    }
    return { ...base, ...fromEngine, run: run.key };
  }

  /**
   * The inputs a heat-treatment line ran its calculator on. One calculator can
   * serve several operations (Priced by Weight), so `runKey` names the process;
   * without it the first costed process of this calculator answers.
   */
  private async resolveHeatTreatmentCalculatorInputs(
    id: string,
    calculatorId: string,
    heat: ReferenceCalculators,
    keys: Record<string, number>,
    userId: string,
    accessToken: string,
    location?: string,
    batchSize?: number,
    runKey?: string,
  ): Promise<CalculatorInputsDto> {
    if (!location) throw new BadRequestException('location is required: heat-treatment inputs come from costing the part at a location');
    const operations = Object.keys(heat).filter((k) => heat[k]!.calculatorId === calculatorId);
    const operation = runKey && operations.includes(runKey) ? runKey : operations[0]!;
    const def = heat[operation]!;
    const inputFields = new Set(def.fields.filter((f) => f.field_type !== 'calculated').map((f) => f.field_name));
    const item = await this.items.findOne(id, userId, accessToken);
    const machineOverrides = await this.overrides.fetchMachineOverrides(item.id, accessToken, location);
    const all = await this.secondaryProcessService.compute({ item: item as any, location, batchSize: batchSize ?? null, accessToken, organizationId: await this.items.organizationOfItem(id, accessToken), machineOverrides });
    const lines = all.heatTreatmentLines.filter((l) => operations.includes(l.process));
    const line = (runKey ? lines.find((l) => l.process === runKey) : undefined) ?? lines.find((l) => l.calculator) ?? lines[0];
    const base = { calculatorId, operation: line?.process ?? operation, processGroup: 'Heat Treatment' };
    if (!line?.calculator) {
      return {
        ...base, inputs: {}, provenance: {}, lookupMatches: {},
        missing: [line ? `${line.process}: ${line.reason}` : `${def.name} has no heat-treatment line for this part at ${location}`],
      };
    }
    const inputs: Record<string, number> = {};
    const provenance: Record<string, string> = {};
    for (const [field, value] of Object.entries(line.calculator.inputs)) {
      if (!inputFields.has(field)) continue;
      inputs[field] = value;
      provenance[field] = line.calculator.provenance[field] ?? '';
    }
    for (const [field, value] of Object.entries(keys)) {
      if (!inputFields.has(field)) continue;
      inputs[field] = value;
      provenance[field] = 'Entered in the calculator';
    }
    return { ...base, inputs, provenance, lookupMatches: {}, missing: [], run: line.process };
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
    const operation = Object.keys(calculators).find((op) => calculators[op]!.calculatorId === calculatorId);
    if (!operation) {
      throw new BadRequestException(`Calculator ${calculatorId} is not a machining calculator mapped in process_calculator_mappings`);
    }
    const def = calculators[operation]!;
    const inputFields = new Set(def.fields.filter((f) => f.field_type !== 'calculated').map((f) => f.field_name));
    const matClass = detectMaterialClass((item as any).materialGrade ?? null);
    const fg = (item as any).featureGraph ?? {};
    const inputs: Record<string, number> = {};
    const provenance: Record<string, string> = {};
    // Where each value was read (the engine's own trace refs, the lookup resolvers' refs); a value set without one has none.
    const refs: Record<string, SourceRef> = {};
    const set = (field: string, value: number | null | undefined, source: string, ref?: SourceRef) => {
      if (!inputFields.has(field) || value == null || !Number.isFinite(value) || value <= 0) return;
      inputs[field] = value;
      provenance[field] = source;
      if (ref) refs[field] = ref;
      else delete refs[field];
    };

    // CAD key inputs of this part (the engineer's own keys take precedence).
    const HOLE_OPS = new Set(['Drilling', 'Drill Press', 'Reaming', 'Jig Boring', 'Gun Drilling', 'Deep Bore Machine']);
    const BORE_GRIND_OPS = new Set(['Internal Grinding', 'Jig Grind']);
    const holeGroups = this.resolveMachiningHoleGroups(fg, fg?.summary ?? {});
    if ((HOLE_OPS.has(operation) || BORE_GRIND_OPS.has(operation)) && holeGroups.length > 0) {
      const g = holeGroups.reduce((a, b) => (b.diameter_mm < a.diameter_mm ? b : a));
      const note = 'CAD: smallest drilled-hole group';
      // Exactly those holes on the model (their feature_graph_v2 occurrences), for the eye beside each input.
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
    if (['Rough Turning', 'Stock Prep Lathe', 'Finish Turning', 'Cylindrical Grinding'].includes(operation)) {
      const turned = this.resolveTurnedGeometry(fg, {
        length: Number((item as any).maxLength) || 0, width: Number((item as any).maxWidth) || 0, height: Number((item as any).maxHeight) || 0,
      });
      if (turned) {
        set('Turned Diameter', turned.diameterMm, turned.diameterSource);
        set('Turned Length', turned.lengthMm, turned.lengthSource);
        set('Grind Diameter', turned.diameterMm, turned.diameterSource);
        set('Grind Length', turned.lengthMm, turned.lengthSource);
        if (operation === 'Cylindrical Grinding') set('Surfaces', 1, 'CAD: turned outer diameter');
      }
    }
    if (['Hobbing', 'Shaving', 'Shaper', 'Straight BG Face Milling', 'Spiral BG Face Milling', 'Profile Gear Grinder', 'Threaded Wheel Gear Grinder'].includes(operation)) {
      const t = this.resolveToothForms(fg)[0];
      const note = 'CAD: first recognised tooth form (AxiGroove)';
      set('Teeth', t?.tooth_count, `${note} — teeth`);
      set('Face Width', t?.face_width_mm, `${note} — face width`);
      set('Module', t ? t.tip_diameter_mm / (t.tooth_count + 2) : null, `${note} — tip diameter / (teeth + 2)`);
      set('Tooth Depth', t?.root_diameter_mm != null ? (t.tip_diameter_mm - t.root_diameter_mm) / 2 : null, `${note} — (tip - root) / 2`);
    }
    if (operation === 'Surface Grinding') {
      const face = this.resolvePlanarFaces(fg).sort((a, b) => b.lengthMm * b.widthMm - a.lengthMm * a.widthMm)[0];
      const note = 'CAD: largest planar-face group';
      set('Grind Length', face?.lengthMm, `${note} — longest extent`);
      set('Grind Width', face?.widthMm, `${note} — area / longest extent`);
      set('Faces', face?.count, `${note} — faces of this size`);
    }
    if (operation === 'Etch Cell' || operation === 'DeMask') {
      set('Part Surface Area', Number((item as any).surfaceArea), 'CAD: part surface area');
    }
    if (operation === 'Rotary Surface Grinder') {
      const face = this.resolvePlanarFaces(fg).sort((a, b) => b.lengthMm * b.widthMm - a.lengthMm * a.widthMm)[0];
      const note = 'CAD: largest planar-face group';
      set('Path Diameter', face?.lengthMm, `${note} — longest extent, the diameter it sweeps on the table`);
      set('Faces', face?.count, `${note} — faces of this size`);
    }
    if (operation === 'Tapping') {
      const drawingThreads = drawingThreadsOf((item as any).drawingIntelligence);
      // A turned part taps only the threads it does not turn on a diameter (resolveTurnedThreading), as its cost summary does.
      const { family } = this.resolveEffectiveFamily({
        item, fg, grade: (item as any).materialGrade ?? (item as any).material ?? null,
        sheetThicknessMm: resolveEffectiveSheetThicknessMm(item.scenarioOverrides, fg?.summary?.sheetThicknessMm, item.sheetThicknessMm ?? 0),
      });
      const t = (isTurnedFamily(family) ? this.resolveTurnedThreading(item, fg).threads : this.resolveThreads(drawingThreads, fg))[0];
      // The size's own diameter and, for a unified inch size, its own pitch (thread-size.ts), as the cost summary reads them.
      const size = t ? t.size.trim() : '';
      const unified = unifiedThreadSize(size);
      const d = unified?.diameterMm ?? (/^M/i.test(size) ? nominalThreadDiameterMm(size) : null) ?? NaN;
      const note = `${drawingThreads.length > 0 ? 'Drawing' : 'CAD'}: first thread group${t ? ` (${t.size})` : ''}`;
      // The tapped holes, when the threads came from the CAD (a drawing's threads name no holes).
      const tappedRef = t ? featuresRef(`${t.size} tapped holes`, t.occurrences) : undefined;
      set('Thread Diameter', d, `${note} — nominal diameter`, tappedRef);
      set('Thread Pitch', t?.pitchMm ?? unified?.pitchMm ?? (Number.isFinite(d) ? isoCoarsePitchMm(d) : null),
        t?.pitchMm != null ? `${note} — pitch` : unified ? `${note} — ${unified.threadsPerInch} threads per inch (25.4 / ${unified.threadsPerInch} mm)` : `${note} — ISO 261 coarse pitch`);
      set('Thread Depth', t?.depthMm, `${note} — depth`, tappedRef);
      set('Threads', t?.count, `${note} — threads of this size`, tappedRef);
    }
    if (operation === 'Deburring' || operation === 'Automated Deburring') {
      const edgeFaces = fg?.machining_features?.edges?.sharp_edge_face_ids as number[] | undefined;
      set('Sharp Edge Length', Number(fg?.machining_features?.edges?.sharp_edge_length_mm),
        'CAD: total length of sharp B-Rep edges (seams and tangent edges excluded)',
        edgeFaces?.length ? { kind: 'faces', label: 'sharp edges', faceIds: [...edgeFaces] } : undefined);
    }
    // What the cost engine itself used for this part (same costing as the
    // page): this calculator's own line, verbatim; and the engine-derived
    // inputs every line shares (the bar of the part's stock, the resolved batch).
    const engineMatches: Record<string, { table: string; row: Record<string, string | number> }> = {};
    const unresolved: string[] = [];
    if (location && Object.keys(keys).length === 0) {
      try {
        const summary = await this.getCostSummary(id, userId, accessToken, batchSize, location);
        const lines = (summary as any).processLines as ProcessLineCost[] ?? [];
        // The line being edited: a mill's Drilling line runs the mill's calculator too, and its inputs are its own, not the mill line's.
        const ranIt = (l: ProcessLineCost) => l.calculatorId === calculatorId && !!l.calculationTrace?.length;
        const own = (process ? lines.find((l) => ranIt(l) && l.process === process) : undefined) ?? lines.find(ranIt);
        const SHARED = new Set(['Bar Diameter', 'Batch Size']);
        // Under the calculator's own field names: a line run once per group (thread sizes, hole diameters) gives its first group.
        const stepsOf = (l: ProcessLineCost) => calculatorInputSteps(l.calculationTrace ?? []).filter((st) => typeof st.value === 'number');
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
            if (SHARED.has(st.fieldName) && !(st.fieldName in inputs)) set(st.fieldName, st.value as number, st.source ?? 'Cost engine', st.ref);
          }
        }
        const resolvedBatch = (summary as any).resolvedInputs?.batchSize;
        if (!('Batch Size' in inputs)) set('Batch Size', Number(resolvedBatch), 'Costing inputs: resolved batch size');
      } catch (err: any) {
        unresolved.push(`Cost engine run for ${location} failed: ${err?.message ?? String(err)}`);
      }
    }
    for (const [field, value] of Object.entries(keys)) {
      if (inputFields.has(field) && Number.isFinite(value)) { inputs[field] = value; provenance[field] = 'Entered in the calculator'; delete refs[field]; }
    }

    // Lookup-table inputs, keyed by the inputs above.
    const [finishBoringTable, gunDrillTable, deepBoreMaterials, partoffTable, groovingTable, workholderTable,
      grindingParams, internalGrindingParams, surfaceGrindingParams, hobbing, gearReference, keywayBroach, wireEdmParams, deburrParams] = await Promise.all([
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
    const own = spec?.complete ? null : machiningLookupSeeds(operation, {
      matClass, finishBoringTable, gunDrillTable, deepBoreMaterials, partoffTable, groovingTable, workholderTable,
      grindingParams, internalGrindingParams, surfaceGrindingParams, hobbing, shaving: gearReference.shaving, keywayBroach, wireEdmParams, deburrParams,
      capabilityRules: (await this.machiningLookup.getCapabilityRules()).rules,
    }, inputs);
    // The spec-resolved inputs (a workbook tool price beside Parting's own insert data) win for their own fields.
    const lookup: LookupSeeds | null = spec || own
      ? { seeds: { ...(own?.seeds ?? {}), ...(spec?.seeds.seeds ?? {}) }, missing: [...(own?.missing ?? []), ...(spec?.seeds.missing ?? [])] }
      : null;
    const lookupMatches: Record<string, { table: string; row: Record<string, string | number> }> = { ...engineMatches };
    for (const [field, seed] of Object.entries(lookup?.seeds ?? {})) {
      if (!inputFields.has(field) || (field in engineMatches && Object.keys(keys).length === 0)) continue;
      inputs[field] = seed.value;
      provenance[field] = seed.source;
      if (seed.match) lookupMatches[field] = seed.match;
      if (seed.ref) refs[field] = seed.ref;
      else delete refs[field];
    }

    // The inputs read from the machine (its top spindle speed): from the machine chosen in the dialog, its own record every time, so a
    // changed machine or an edited key never leaves another machine's value, or none. The column is the one the engine's run read (a
    // lathe's live tool for milling on the lathe), else the one the dialog names.
    const machineFields = machineSourcedFields(def.name).filter((f) => inputFields.has(f));
    if (machine && machineFields.length > 0) {
      const ran = refs['Max Spindle Speed'];
      const liveTool = ran?.kind === 'machine' ? ran.column === spindleColumn(true) : machine.liveTool;
      const record = await this.spindleMachine(machine.id, accessToken);
      const seeds = record ? machineSpindleSeed(record, location ?? record.location, liveTool) : {};
      for (const field of machineFields) {
        // A speed the engineer typed is theirs (a key), never replaced by the machine's.
        if (field in keys) continue;
        delete inputs[field];
        delete provenance[field];
        delete refs[field];
        const seed = seeds[field];
        if (seed) set(field, seed.value, seed.source, seed.ref);
        else {
          unresolved.push(record
            ? `${field}: ${record.name ?? 'the chosen machine'} has no ${spindleColumn(liveTool)} on file (mhr_records) — choose a cutting machine`
            : `${field}: the chosen machine (${machine.id}) is not on file (mhr_records)`);
        }
      }
    }

    const missing = [...unresolved, ...(lookup?.missing ?? []).filter((m) => !Object.keys(inputs).some((f) => m.startsWith(`${f}`)))];
    for (const f of def.fields) {
      if (f.field_type === 'calculated' || f.field_name in inputs) continue;
      if (f.default_value != null && f.default_value !== '') {
        // The dialog shows the calculator's own value: where it comes from, and the calculator's table of defaults for the eye.
        provenance[f.field_name] = calculatorDefaultSource(def.name, f.note);
        refs[f.field_name] = calculatorFieldRef(def, f.field_name);
        continue;
      }
      if (!missing.some((m) => m.includes(f.field_name))) missing.push(`${f.field_name}: not on this part (${f.data_source ?? 'input'}) — enter it`);
    }
    return { calculatorId, operation, materialClass: matClass, inputs, provenance, lookupMatches, refs, missing, machineFields };
  }

  /** A machine's top speeds from its mhr_records row (specs, migration 1136), or null when no such machine is on file. */
  private async spindleMachine(machineId: string, accessToken: string): Promise<(SpindleMachine & { location: string | null }) | null> {
    const { data, error } = await this.databaseService.getClient(accessToken)
      .from('mhr_records')
      .select('id, machine_name, machine_class, location, specs')
      .eq('id', machineId)
      .maybeSingle();
    if (error) throw new Error(`mhr_records ${machineId}: ${error.message}`);
    if (!data) return null;
    const specs = (data.specs ?? {}) as Record<string, unknown>;
    const rpm = (v: unknown) => (Number(v) > 0 ? Number(v) : null);
    return {
      id: String(data.id), name: data.machine_name ?? null, machineClass: String(data.machine_class ?? ''), location: data.location ?? null,
      maxSpindleRpm: rpm(specs.spindle_speed_rpm), liveToolingMaxRpm: rpm(specs.live_tooling_speed_rpm),
    };
  }

  /**
   * The lookup inputs of a calculator whose spec fields name their table (or variable) and row rule, read by the one generic resolver
   * (specLookupSeeds), and whether those are all its lookups. A calculator with lookups of its own (Parting's part-off insert) has the
   * rest resolved by its operation's function, and the two are merged. Null when no field is spec-resolved.
   */
  private async specLookups(
    calculatorName: string, matClass: ReturnType<typeof detectMaterialClass>, inputs: Record<string, number>,
  ): Promise<{ seeds: LookupSeeds; complete: boolean } | null> {
    const calc = loadMachiningCalculatorSpec().calculators.find((c) => c.name === calculatorName);
    const fields = (calc?.fields ?? []).filter((f) => f.source === 'lookup' && (f.where || f.nearest || f.materialType || f.band || isWorkbookField(f) || f.table === 'variables' || SPEC_RESOLVED_TABLES.has(f.table ?? '')));
    if (!calc || fields.length === 0) return null;
    const complete = fields.length === calc.fields.filter((f) => f.source === 'lookup').length;
    const tableNames = [...new Set([
      ...fields.map((f) => f.table!).filter((t) => t !== 'variables'),
      // A workbook table's row is the material's group: the class-to-group map is read with it.
      ...(fields.some((f) => f.group) ? ['tblCuttingMaterialGroup'] : []),
    ])];
    const [tables, variables, cutCode] = await Promise.all([
      Promise.all(tableNames.map(async (t) => [t, await this.machiningLookup.getTable(t)] as const)),
      this.machiningLookup.getVariables(fields.filter((f) => f.table === 'variables').map((f) => f.column!)),
      this.machiningLookup.getMaterialCutCode(matClass),
    ]);
    return { seeds: specLookupSeeds(fields, { matClass, tables: Object.fromEntries(tables), variables, cutCode }, inputs), complete };
  }

  /** Gear/spline teeth the cad-engine recognised (machining_features AxiGroove), with their measured geometry. */
  /**
   * Every CAD planar face region (machining_features PlanarFace: area_mm2 and
   * bounding box), as surface-grinding faces: length = the longest bounding-box
   * extent, width = area / length (exact for a rectangle, area-preserving
   * otherwise), grouped by size. A region with no area or extent is skipped.
   */
  private resolvePlanarFaces(fg: any): Array<{ lengthMm: number; widthMm: number; count: number }> {
    const features = Array.isArray(fg?.machining_features?.features) ? fg.machining_features.features : [];
    const groups = new Map<string, { lengthMm: number; widthMm: number; count: number }>();
    for (const f of features) {
      if (f?.type !== 'PlanarFace') continue;
      const area = Number(f.params?.area_mm2);
      const b = f.params?.bbox;
      if (!(area > 0) || !b) continue;
      const lengthMm = Math.max(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin);
      if (!(lengthMm > 0)) continue;
      const face = { lengthMm: Math.round(lengthMm * 10) / 10, widthMm: Math.round((area / lengthMm) * 10) / 10 };
      const key = `${face.lengthMm}x${face.widthMm}`;
      const g = groups.get(key) ?? { ...face, count: 0 };
      g.count += 1;
      groups.set(key, g);
    }
    return [...groups.values()];
  }

  /** Polygon sockets / bosses (CAD candidates kept by a drawing polygon callout) and the rotary-broach reference. */
  private async polygonInputs(item: any, fg: any) {
    const polygons = resolvePolygons(fg?.machining_features?.polygon_candidates, polygonCallout(item?.drawingIntelligence));
    return { polygons, rotaryBroach: polygons.length > 0 ? await this.machiningLookup.getRotaryBroachReference() : null };
  }

  /** Gear route (tblGearQuality + drawing gear callouts), shaving reference and Shaver rate. */
  private async gearInputs(item: any, mhrRates: { shaver: MHRRateInput }) {
    const gear = await this.machiningLookup.getGearReference();
    return {
      gearRoute: resolveGearRoute(item?.drawingIntelligence, gear.qualityRows, gear.defaultQuality),
      shaving: gear.shaving,
      shaverRate: mhrRates.shaver,
    };
  }

  private resolveToothForms(fg: any): Array<{ tooth_count: number; tip_diameter_mm: number; root_diameter_mm?: number; face_width_mm: number }> {
    const features = Array.isArray(fg?.machining_features?.features) ? fg.machining_features.features : [];
    return features
      .filter((f: any) => f?.type === 'AxiGroove' && Number(f.params?.tooth_count) > 0)
      .map((f: any) => ({
        tooth_count: Number(f.params.tooth_count),
        tip_diameter_mm: Number(f.params.tip_diameter_mm),
        ...(f.params.root_diameter_mm != null ? { root_diameter_mm: Number(f.params.root_diameter_mm) } : {}),
        face_width_mm: Number(f.params.face_width_mm),
      }));
  }

  private resolveMachiningHoleGroups(
    fg: any,
    summary: any,
  ): Array<{ diameter_mm: number; count: number; depth_mm?: number; occurrences?: FeatureOccurrenceRef[] }> {
    const features = fg?.machining_features?.features;
    if (!Array.isArray(features)) {
      // A cast or forged part has no machining recognizer output: its holes are the hole features of its own analysis (feature_graph_v2),
      // each occurrence one hole with its diameter and depth. Only when it has none either, the summary's hole groups.
      const fromGraph = holeGroupsOfGraph(fg?.feature_graph_v2?.features);
      return fromGraph.length > 0 ? fromGraph : (summary?.holeGroups ?? []) as Array<{ diameter_mm: number; count: number }>;
    }
    // Each hole as the feature_graph_v2 occurrence it shares its faces with (feature-occurrences.ts): what its calculator inputs light.
    const byFace = occurrenceByFace(fg?.feature_graph_v2?.features);
    return holeGroupsOfFeatures(features, (faceIds) => occurrencesOfFaces(faceIds, byFace));
  }

  /**
   * Does this part's 2D drawing describe the same object as its 3D CAD model?
   * One call, shared by getCostSummary and getRouteComparison (same inputs
   * invariant those two endpoints already keep elsewhere in this file) — see
   * detectDrawingCadMismatches' own doc comment for what this is and, just as
   * importantly, what it deliberately is NOT (a manufacturing tolerance check).
   *
   * Each fact is gated to the family it's actually meaningful for: bend count
   * and sheet thickness are a sheet-metal concept; thread count's CAD side
   * only exists for machining (sheet-metal "threaded" features are
   * synthesized FROM the drawing itself — comparing them would be circular,
   * see cadTappedHoles). Overall dimensions apply to every family.
   */
  private buildDrawingCadConsistency(args: {
    item: BOMItemResponseDto;
    fg: any;
    family: string;
    geoBendCount: number;
    drawingBendCount: number | null; // null when not sheet metal (resolveSheetGeometryInputs not run)
  }): FactMismatch[] {
    const di = (args.item.drawingIntelligence ?? null) as Record<string, any> | null;
    const isSheetMetal = args.family === 'sheet_metal';
    const isMachining = isMachiningFamily(args.family);

    // Only a count the drawing states ("4 × M3"); a bare "M3" callout states none (drawingStatedThreadCount).
    const drawingThreadCount = drawingStatedThreadCount(di?.threads as unknown[] | undefined);
    const cadTapped = isMachining ? this.cadTappedHoles(args.fg) : null;

    const bendFeatureIds = isSheetMetal
      ? ((args.fg?.feature_graph_v2?.features ?? []) as Array<{ id: string; feature_type: string }>)
          .filter((f) => f.feature_type === 'StraightBend').map((f) => f.id)
      : undefined;

    const dm = di?.dimensions_mm;
    const drawingDims: [number, number, number] | null =
      Number(dm?.L) > 0 && Number(dm?.W) > 0 && Number(dm?.H) > 0
        ? [Number(dm.L), Number(dm.W), Number(dm.H)] : null;
    const cadDims: [number, number, number] | null =
      Number(args.item.maxLength) > 0 && Number(args.item.maxWidth) > 0 && Number(args.item.maxHeight) > 0
        ? [Number(args.item.maxLength), Number(args.item.maxWidth), Number(args.item.maxHeight)] : null;

    return detectDrawingCadMismatches(
      {
        bendCount: isSheetMetal ? args.drawingBendCount : null,
        sheetThicknessMm: isSheetMetal && Number(di?.sheet_thickness_mm) > 0 ? Number(di?.sheet_thickness_mm) : null,
        threadCount: drawingThreadCount,
        dimensionsMm: drawingDims,
      },
      {
        bendCount: isSheetMetal ? args.geoBendCount : null,
        sheetThicknessMm: isSheetMetal ? resolveEffectiveSheetThicknessMm(args.item.scenarioOverrides, args.fg?.summary?.sheetThicknessMm, args.item.sheetThicknessMm ?? 0) || null : null,
        threadCount: cadTapped ? cadTapped.count : null,
        dimensionsMm: cadDims,
        bendFeatureIds,
        threadFeatureIds: cadTapped?.featureIds,
      },
    );
  }

  // CAD-detected tapped holes, for the drawing-vs-CAD thread-count comparison
  // ONLY (detectDrawingCadMismatches) — never for costing/tapping itself,
  // which stays resolveThreads' own drawing-wins-outright rule unchanged.
  // Machining only: a sheet-metal part's "SimpleHole/tapped" entries are
  // themselves synthesized FROM the drawing's thread callouts
  // (catalog-operations.service.ts) — comparing those to themselves would be
  // circular, so sheet metal always passes { count: null } here.
  private cadTappedHoles(fg: any): { count: number; featureIds: string[] } {
    const byFace = occurrenceByFace(fg?.feature_graph_v2?.features);
    return threadedHolesToCompare(fg?.machining_features?.features ?? [], (faceIds) => occurrencesOfFaces(faceIds, byFace));
  }

  private resolveThreads(
    drawingThreads: Array<{ size: string; count: number; pitchMm?: number }>,
    fg: any,
  ): ThreadEntry[] {
    // Merged by size with the drawing's threads (feature-holes.ts mergeThreads): the CAD's holes for a size it tapped, the drawing's pitch
    // and its sizes the CAD did not find.
    return mergeThreads(drawingThreads, this.cadTappedThreads(fg));
  }

  /**
   * The tapped holes of the part's model (tappedHolesOfModel, the rule its CAM programs are planned with too): threaded holes, tapped cross
   * holes and tapped bolt circles with their real depth and through flag, the holes to light, and how many are off the turning centreline
   * (tapped with a live tool); a part with no machining features (a casting, a forging, a sheet-metal part) has its own analysis' tapped holes.
   */
  private cadTappedThreads(fg: any): ThreadEntry[] {
    const byFace = occurrenceByFace(fg?.feature_graph_v2?.features);
    return tappedHolesOfModel(fg, (faceIds) => occurrencesOfFaces(faceIds, byFace));
  }

  /**
   * A turned part's threads and knurls as a lathe makes them (external-threads.ts): the drawing's external threads, each turned on its Ring
   * (Thread Turning), its knurls, each rolled on its Ring (Knurling), and the rest of its threads tapped as every machined part's are
   * (resolveThreads, merged with the CAD's tapped holes). The cost summary, the route comparison and the multi-spindle all read this one, so
   * each prices the same lines.
   */
  private resolveTurnedThreading(item: any, fg: any): { threads: ThreadEntry[]; externalThreads: ExternalThread[]; knurls: KnurlOp[] } {
    const rings = turnedRings(fg?.machining_features?.features);
    const { external, internal } = splitExternalThreads(drawingThreadsOf(item?.drawingIntelligence), rings, this.cadTappedThreads(fg));
    const knurls = (item?.drawingIntelligence as { knurls?: unknown } | null | undefined)?.knurls;
    return {
      threads: this.resolveThreads(internal, fg),
      externalThreads: external,
      knurls: knurlsOnRings(Array.isArray(knurls) ? knurls : [], rings),
    };
  }


  // Same real drawing-extracted Ra field operation-sequencer.ts's
  // injectDrawingIntelligence already reads for the milled path
  // (di.surfaceFinishRa.value / di.surface_finish_ra) — resolved here too
  // so the turned path's Cylindrical Grinding trigger sees the same real
  // value, not a second, independent reading of the same field.
  /** Finishing-process capability rules for MachiningCostInput (capability-rules.ts). */
  /** The machining workbook's tables (migration 1137) and the rupee rates its tool prices are converted with, for the turning engine. */
  private async machiningWorkbookInput(
    rates: { convertStrict(from: string, to: string): number }, localCode: string,
    /** The part whose tool wear is costed by the minutes its tools cut: its material and where it is made. Absent: no such costing. */
    wear?: { accessToken: string; grade: string | null | undefined; family: string; location: string },
  ): Promise<MachiningWorkbookInput> {
    const { tables } = await this.machiningWorkbookTables();
    // A rate not on file is null: the line then names the tool cost it could not convert (withToolCost), it is never taken as 1.
    const to = (from: string, code: string): number | null => {
      if (code === from) return 1;
      try { return rates.convertStrict(from, code); } catch { return null; }
    };
    const inrToUsd = to('INR', 'USD');
    const tooling = wear ? await this.machiningToolingInput(wear, inrToUsd, to('USD', localCode), localCode) : null;
    return { tables, inrToLocal: to('INR', localCode), inrToUsd, ...(tooling ? { tooling } : {}) };
  }

  /**
   * What a machined part's workholding is chosen from (costing/machining/workholding): the rules and the reference they rest on, and
   * what the choice needs of the part: whether its smallest measured wall is below the material's recommended minimum wall
   * (tblMachiningMinWall), and its material's cut-code family. Null while the rules are not staged (migration 1188): nothing is chosen.
   */
  private async machiningWorkholdingInput(
    grade: string | null | undefined, features: readonly unknown[] | null | undefined,
    /** What the items made for the one part are costed with (machiningWorkholdingTooling). Absent: they are named, and not costed. */
    made?: MadeWorkholdingContext,
  ): Promise<MachiningWorkholdingInput | null> {
    const matClass = detectMaterialClass(grade ?? null);
    const [reference, minWall, cutCode] = await Promise.all([
      this.machiningLookup.getWorkholdingReference(), this.machiningLookup.getMachiningMinWall(matClass), this.machiningLookup.getMaterialCutCode(matClass),
    ]);
    if (reference.rules.length === 0) return null;
    const walls = measuredWalls(features).map((w) => w.value);
    const tooling = made ? await this.machiningWorkholdingTooling(made) : null;
    return {
      reference,
      thinWall: walls.length > 0 && minWall ? Math.min(...walls) < minWall.recommendedMm : null,
      cutCodeFamily: cutCode != null ? Math.trunc(cutCode) : null,
      ...(tooling ? { tooling } : {}),
    };
  }

  /**
   * What the workholding made for one machined part is costed with (costing/machining/workholding/workholding-tooling.ts): the
   * published prices of the bought items, the rate an hour of building is costed at, the steel bar a mandrel is turned from, the
   * stock model's own rules, and the parts the investment is spread over. Null while the prices are not staged (migration 1188).
   *
   * The build rate is the reference's own fixture build rate (its machine records); for India, which the reference gives none, the
   * India 3-axis mill's own machine and labour rate on file (the project owner's decision of 2026-12-02).
   */
  private async machiningWorkholdingTooling(made: MadeWorkholdingContext): Promise<NonNullable<MachiningWorkholdingInput['tooling']> | null> {
    const prices = await this.machiningLookup.getWorkholdingItemPrices();
    if (prices.length === 0) return null;
    // A rate not on file is null: the item then says what it could not convert, it is never taken as 1.
    const to = (from: string, code: string): number | null => {
      if (code === from) return 1;
      try { return made.rates.convertStrict(from, code); } catch { return null; }
    };
    const usdToLocal = to('USD', made.localCode);
    const mill = made.mill;
    const indiaRate = (): NonNullable<MachiningWorkholdingInput['tooling']>['shop']['buildRate'] => {
      if (mill?.source !== 'mhr_database' || !(mill.rate > 0) || usdToLocal == null) return null;
      const local = mill.rate + (mill.labourRate ?? 0);
      const labour = mill.labourRate != null ? 'machine and labour' : 'machine';
      return {
        usdPerHr: local / usdToLocal,
        source: `${made.location}: the 3-axis mill's own ${labour} rate on file (${mill.machineName ?? '3-axis mill'}), ${Math.round(local * 100) / 100} ${made.localCode}/h; the reference gives the location no fixture build rate`,
      };
    };
    const [buildRate, mandrelBar, stock] = await Promise.all([
      toolPriceRegion(made.location) === 'India' ? indiaRate() : this.machiningLookup.getFixtureBuildRate(),
      this.materialResolutionService.cheapestStockOfType(made.accessToken, made.location, 'round_bar', 'Steel'),
      usesStockModel(made.item, made.family) ? this.stockMachiningChoice(made.item, made.fg, made.family as MachiningFamily, made.location) : null,
    ]);
    const choice = stock?.choice;
    return {
      location: made.location, prices,
      shop: { buildRate, mandrelBar, stock: choice ? { reference: choice.stock, unitSystem: choice.unitSystem, remnantMm: choice.remnant.mm } : null },
      inrToUsd: to('INR', 'USD'),
      amortizationParts: made.annualVolume && made.productionLifeYears ? made.annualVolume * made.productionLifeYears : null,
    };
  }

  /**
   * What a machined part's tool wear is costed from, by the minutes each tool cuts (costing/machining/tooling): the reference tool
   * rows and researched prices, the Tool Wear calculators, and the part's material as the tool rows are keyed (its own cut code and
   * hardness when its record has them, else its class). Null while the Tool Wear calculators are not in the database (migration 1185):
   * each calculator's own workbook figure is then charged, as before, never nothing.
   */
  private async machiningToolingInput(
    wear: { accessToken: string; grade: string | null | undefined; family: string; location: string }, inrToUsd: number | null, usdToLocal: number | null,
    localCurrency: string,
  ): Promise<MachiningToolingInput | null> {
    const matClass = detectMaterialClass(wear.grade ?? null);
    const [reference, calculators, record, classCutCode, endMill] = await Promise.all([
      this.machiningLookup.getToolWearReference(),
      this.calculatorCatalogService.loadMachiningToolWearCalculators(wear.accessToken),
      wear.grade ? this.materialResolutionService.resolveCutCode(wear.accessToken, wear.grade, wear.family) : null,
      this.machiningLookup.getMaterialCutCode(matClass),
      this.machiningLookup.getMillingFinishing(matClass),
    ]);
    if (Object.keys(calculators).length === 0) return null;
    return { reference, calculators, material: machiningMaterialKey(matClass, record, classCutCode), location: wear.location, inrToUsd, usdToLocal, localCurrency, standardEndMillMm: endMill?.toolDiameterMm ?? null };
  }

  /**
   * The machining variables' rapidTransferDistanceFactor (memory/machining/variables.csv, migration 639): x the part's box length, a mill's
   * rapid move between two features. Null when it is not on file: the milling line's rapids are then a named gap.
   */
  private async machiningRapidTransferFactor(): Promise<number | null> {
    return (await this.machiningLookup.getVariables(['rapidTransferDistanceFactor'])).rapidTransferDistanceFactor ?? null;
  }

  /** The machining workbook's tables alone (a plan of the part's operations is made before any currency matters). */
  private async machiningWorkbookTables(): Promise<MachiningWorkbookInput> {
    const tables = Object.fromEntries(await Promise.all(WORKBOOK_TABLES.map(async (t) => [t, await this.machiningLookup.getWorkbookTable<any>(t)] as const)));
    return { tables, inrToLocal: null, inrToUsd: null };
  }

  private async machiningCapabilityInput() {
    const r = await this.machiningLookup.getCapabilityRules();
    return { capabilityRules: r.rules, capabilityRulesMissing: r.missing };
  }

  /**
   * The finish the machining engine's own whole-part trigger works from: with a drawing Ra finer than milling and turning hold, it grinds every
   * flat face, every bore and the turned diameter (cost-machining-engine.ts). Null once the tolerance engine has judged the part: each feature's
   * finish is then a requirement of that feature under the part's tolerance policy, and the operation that holds it is priced on its own line
   * (finerOperations). Both at once charged one finish twice, and ground features a person had set otherwise. Where the tolerances could not be
   * assessed (the tolerance reference is not staged) the trigger stands, as before.
   */
  private engineFinishTrigger(item: any, need: MachiningNeedView): number | null {
    return need.assessed ? null : this.resolveTightestRaMicron(item);
  }

  private resolveTightestRaMicron(item: any): number | null {
    const di = item?.drawingIntelligence as any;
    const raValue = di?.surfaceFinishRa?.value ?? di?.surface_finish_ra ?? null;
    const raMicron = typeof raValue === 'number' ? raValue : parseFloat(raValue ?? '');
    return Number.isFinite(raMicron) && raMicron > 0 ? raMicron : null;
  }

  // Same convention as MHRService's private humanizeMachineClass — turns a
  // real, DB-discovered snake_case class ('3_axis_mill') into a display
  // label ('3 Axis Mill') without a per-class cosmetic lookup table.
  private humanizeMachineClass(machineClass: string): string {
    return machineClass
      .split('_')
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }

  /** A machining comparison's lowest-cost badge: on the route it recommends (selectRecommendedRoute over the recommendable routes), on none when it recommends none. */
  private static badgeLowestCost(routes: RouteResultDto[]): void {
    const recommended = selectRecommendedRoute(routes.filter(isRecommendable));
    routes.forEach((r) => { r.badges.lowestCost = r === recommended; });
  }

  /**
   * A machining comparison's Fastest and Best quality badges: the least realized cycle time and the fewest setups (the least
   * repositioning error), among the routes a recommendation is chosen from. A route whose cutting is not costed states a time that is
   * not its whole time, so it is never the fastest: it was, at the time of the lines it does state.
   */
  private static badgeFastestAndBestQuality(routes: RouteResultDto[]): void {
    const ranked = new Set(recommendableRoutes(routes.filter(isRecommendable)));
    const fastest = Math.min(...[...ranked].map((r) => r.cycleTimes.totalMin));
    const fewestSetups = Math.min(...[...ranked].map((r) => r.setupCount ?? 99));
    routes.forEach((r) => {
      r.badges.fastest = ranked.has(r) && r.cycleTimes.totalMin === fastest;
      r.badges.bestQuality = ranked.has(r) && (r.setupCount ?? 99) === fewestSetups;
    });
  }

  /** The part's features as the operation catalog is checked against them. */
  private static catalogFeatures(fg: any): unknown[] | undefined {
    return (fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2)?.features as unknown[] | undefined;
  }

  /** A machine that cannot make the part: listed in the route comparison with each operation it lacks, never costed. */
  private listedMachiningRoute(cls: string, compatibility: NonNullable<ReturnType<typeof machiningCatalogCompatibility>>, ratesSource: string, features: readonly unknown[] | undefined): RouteResultDto {
    // One sentence; the operation-by-operation detail stays on `compatibility`.
    const reasons = [catalogGapSummary(this.humanizeMachineClass(cls), features, compatibility.incompatibilities)];
    return {
      routeId: cls as unknown as RouteId, routeLabel: this.humanizeMachineClass(cls), processFamily: 'cutting', toolingVolumeNote: null,
      autoRoutable: false, processLines: [], materialCost: 0, abrasiveCost: 0, totalProcessCost: 0, totalCost: null,
      isFeasible: false, dataComplete: false, dataGaps: [],
      cycleTimes: { cuttingMin: 0, pressBrakeMin: 0, tappingMin: 0, deburrMin: 0, totalMin: 0 },
      badges: { lowestCost: false, fastest: false, bestQuality: false },
      capability: { cuttingCapable: false, pressBrakeCapable: true, overallCapable: false, confidence: 'high', estimatedTonnage: null, reasonCodes: [], warnings: reasons },
      warnings: reasons, ratesSource, machineCapabilityWarnings: reasons, compatibility,
    };
  }

  /** Why a router is listed but not priced: the reference has no feed data to time routering with. */
  private static readonly ROUTER_NOT_PRICED = 'The reference holds no router feed table, so routering cannot be timed: enter the feed rate and depth per pass on the line to price it.';

  /** A machine the catalog says can make the part but that cannot be priced from the reference: listed with the reason, not costed. */
  private unpricedMachiningRoute(cls: string, compatibility: NonNullable<ReturnType<typeof machiningCatalogCompatibility>>, ratesSource: string, reason: string): RouteResultDto {
    return {
      ...this.listedMachiningRoute(cls, compatibility, ratesSource, undefined),
      isFeasible: true, warnings: [reason], machineCapabilityWarnings: [reason],
      dataGaps: [{ process: this.humanizeMachineClass(cls), machineClass: cls, reason }],
      capability: { cuttingCapable: true, pressBrakeCapable: true, overallCapable: true, confidence: 'high', estimatedTonnage: null, reasonCodes: [], warnings: [reason] },
    };
  }

  /**
   * What the reference operation catalog says of each machine of a route role for this part (catalog-compatibility.ts):
   * 'compatible', 'incompatible' with the operations it lacks, or null when nothing is known (no catalog, no feature operation).
   */
  private async machiningVerdicts(role: MachiningRouteRole, fg: any, location: string, accessToken: string) {
    const stations = loadMachiningCalculatorSpec().stations;
    const catalog = await this.machiningLookup.getOperationCatalog();
    const features = BomItemCostingService.catalogFeatures(fg);
    const classes = await this.machineDiscoveryService.getEligibleClasses(role, location, accessToken);
    return classes.map((cls) => ({ cls, verdict: machiningCatalogCompatibility(features, catalog, stations[cls] ?? this.humanizeMachineClass(cls)) }));
  }

  /**
   * The rate resolved for each machine class a machined part's route can be made on: the mills, the lathes, the mill-turn and the
   * simultaneous turning centres. One map for the cost summary and both route comparisons, so a class one of them prices is a class
   * the others can price: which of these a part's routes are is discovered (the location's machines, machine-discovery.service; the
   * operation catalog, milledRouteMachines), never decided by which classes a caller happened to list. The cost summary kept a list
   * of its own without simultaneous_turning: a route the comparison priced, and could recommend, was one the Cost tab could not quote.
   */
  private primaryMachiningRates(mhrRates: Awaited<ReturnType<typeof this.rates.resolveMHRRates>>): Map<string, MHRRateInput> {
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

  /**
   * The machines a milled part's routes are priced on at a location, each with what the operation catalog says of it for this part
   * (machiningVerdicts): every mill, and the turning machines the catalog gives every operation the part's features need (they mill
   * it with live tools). `cannotMake` are the turning machines it rules out: the comparison prices each on what it can make and says
   * what it leaves out (buildMilledRoutes), for manual routing; the cost summary does not price them, so none is ever quoted. The
   * cost summary and the route comparison price this one set, so the Cost tab can quote any route the comparison can recommend.
   */
  private async milledRouteMachines(fg: any, location: string, accessToken: string, rates: ReadonlyMap<string, MHRRateInput>) {
    const [mills, lathes] = await Promise.all([
      this.machiningVerdicts('primary_milling', fg, location, accessToken),
      this.machiningVerdicts('primary_turning', fg, location, accessToken),
    ]);
    const rated = lathes.filter((m) => rates.has(m.cls));
    return {
      discoveredMills: mills.map((m) => m.cls),
      priced: [...mills.filter((m) => rates.has(m.cls)), ...rated.filter((m) => m.verdict?.status === 'compatible')]
        .map((m) => ({ cls: m.cls as MachineClassId, compatibility: m.verdict })),
      cannotMake: rated.flatMap((m) => (m.verdict?.status === 'incompatible' ? [{ cls: m.cls, compatibility: m.verdict }] : [])),
    };
  }

  /** The machines of a role the catalog rules out for this part, each as a listed route. */
  private async machinesThatCannotMake(role: MachiningRouteRole, fg: any, location: string, accessToken: string, ratesSource: string): Promise<RouteResultDto[]> {
    return (await this.machiningVerdicts(role, fg, location, accessToken))
      .flatMap(({ cls, verdict }) => (verdict?.status === 'incompatible' ? [this.listedMachiningRoute(cls, verdict, ratesSource, BomItemCostingService.catalogFeatures(fg))] : []));
  }

  /** The routers of the location for this part: listed with the operations they lack, or as able to make it but not priced. */
  private async routerRoutes(fg: any, location: string, accessToken: string, ratesSource: string): Promise<RouteResultDto[]> {
    return (await this.machiningVerdicts('primary_routing', fg, location, accessToken)).flatMap(({ cls, verdict }) => {
      if (!verdict) return [];
      return [verdict.status === 'incompatible'
        ? this.listedMachiningRoute(cls, verdict, ratesSource, BomItemCostingService.catalogFeatures(fg))
        : this.unpricedMachiningRoute(cls, verdict, ratesSource, BomItemCostingService.ROUTER_NOT_PRICED)];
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
    /** The material the part's stock is priced from (stockMachiningRoutes). */
    stockMaterial: StockRouteMaterial,
    surfaceTreatmentDbRate?: SurfaceTreatmentDbRate | null,
    deburrLinearSpeedMmPerSec?: number | null,
    jigBoreTable?: any[] | null,
    cylindricalGrindingParams?: {
      workSpeedMMin: number; roughInfeedMm: number; finishInfeedMm: number;
      roughAxialFeedRevMm: number; finishAxialFeedRevMm: number; dataFound: boolean;
    } | null,
    internalGrindingParams?: {
      workSpeedMMin: number; roughInfeedMm: number; finishInfeedMm: number;
      roughAxialFeedRevMm: number; finishAxialFeedRevMm: number; dataFound: boolean;
    } | null,
    keywayBroach?: KeywayBroachReference | null,
    wireEdmParams?: { roughFeedRateMmPerMin: number; finishFeedRateMmPerMin: number; dataFound: boolean } | null,
    accessToken: string = '',
    /** The machining workbook's cutting data and tool prices, with the rupee rates (machiningWorkbookInput). */
    workbook: MachiningWorkbookInput | null = null,
    /** What the part's workholding is chosen from and its made items costed with, as the Cost tab's quote has it (machiningWorkholdingInput). */
    workholding: MachiningWorkholdingInput | null = null,
  ): Promise<Omit<RouteComparisonDto, 'recommendedRouteId'>> {
    // Fix 1: milled parts always use feature recognizer hole count (not raw cylinder count)
    const milledCncSummary = machiningFeatureCounts(fg?.machining_features);
    const holeCount = milledCncSummary !== null
      ? milledCncSummary.drilledHoles
      : (summary.holeCount ?? item.holeCount ?? 0) as number;
    const threads = ((item.drawingIntelligence as any)?.threads ?? []).map((t: any) => ({
      size: String(t.size ?? t.spec ?? '').trim(),
      count: Number(t.count) || 1,
      ...(Number(t.pitch) > 0 ? { pitchMm: Number(t.pitch) } : {}),
    })) as Array<{ size: string; count: number; pitchMm?: number }>;
    const maxLength = ((item as any).maxLength ?? 0) as number;
    const maxWidth  = ((item as any).maxWidth  ?? 0) as number;
    const maxHeight = ((item as any).maxHeight ?? 0) as number;
    const finishedWeightKg = ((item as any).weight ?? 0) as number;

    // The same feature plan and stock the cost summary prices (machiningFeaturePlan, stockMachiningRoutes), so a route is applied at
    // the operations and stock the Cost tab shows.
    // A mill cuts this part from milled stock, whatever the part's own family. The milling engine prices no parting, so the piece is sawn
    // whatever machine mills it (a bar-fed lathe milling with live tools included).
    const stock = await this.stockMachiningRoutes(item, fg, 'milled', { location, accessToken, batchSize, ...stockMaterial });
    // Every route here mills that piece: the plan mills away the stock around the part, after the stock's own operation on the mill (the
    // cut round a plate part's outline of Perimeter Milling with Drop-off).
    const featurePlan = await this.machiningFeaturePlan(item, fg, grade, accessToken, stock.asSuppliedFaceIds, stock.input('saw').blankResult, stock.millOps);
    comparisonWarnings.push(...featurePlan.warnings);

    // What the tolerance engine decided of the part's features, read once: it prices their finer operations and, having judged the finish, stands in for the engine's own trigger.
    const toleranceNeed = await this.featureToleranceService.getMachiningNeed(item.id, accessToken, undefined, 'milled');
    const baseInput: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'> = {
      // Each mill's own CAM time is set per route below (camTimeFor).
      cam: null,
      camOnly: millingTimedByCam(item),
      fromDrawing: costedFromDrawing(item),
      machinabilityRating:  featurePlan.machinabilityRating ?? undefined,
        millingRemovalRateMm3PerMin: await this.machiningLookup.getMillingRemovalRate(detectMaterialClass(grade)),
        millingFinishing: await this.machiningLookup.getMillingFinishing(detectMaterialClass(grade)),
        rapidTransferDistanceFactor: await this.machiningRapidTransferFactor(),
        partSetup: await this.partSetupInput(await this.partSetupSides(fg, item, accessToken)),
      featureOps:           featurePlan.featureOps,
      gunDrillCandidates:   featurePlan.deepHoleSplit.gunDrillCandidates,
      deepBoreCandidates:   featurePlan.deepHoleSplit.deepBoreCandidates,
      gunDrillTable:        await this.machiningLookup.getGunDrillingTable(),
      deepBoreMaterials:    await this.machiningLookup.getDeepBoreMaterials(),
      gunDrillRate:         mhrRates.gunDrill,
      deepBoreRate:         mhrRates.deepBoreMachine,
      keywayCandidates:     featurePlan.keywaySplit.keywayCandidates,
      wireEdmCandidates:    featurePlan.wireEdmSplit.wireEdmCandidates,
      volume:               (item.volume ?? 0) as number,
      surfaceArea:          (item.surfaceArea ?? 0) as number,
      maxLength, maxWidth, maxHeight,
      holeCount,
      holeGroups:           this.resolveMachiningHoleGroups(fg, summary),
      sharpEdgeLengthMm:    (fg?.machining_features?.edges?.sharp_edge_length_mm ?? null) as number | null,
      sharpEdgeFaceIds:     (fg?.machining_features?.edges?.sharp_edge_face_ids ?? null) as number[] | null,
      pocketCount:          machiningFeatureCounts(fg?.machining_features)?.pockets ?? 0,
      materialGrade:        grade,
      materialCostPerKg,
      materialDensityKgM3,
      materialSource,
      // Same thread resolution as getCostSummary — geometry-synthesized threads
      // when the drawing is not analysed; totals must match line for line.
      threads: this.resolveThreads(threads, fg),
      tightestToleranceMm:  ((item as any).tightestToleranceMm ?? null) as number | null,
      gdtFeatureCount:      resolveGdtCallouts(fg, item.drawingIntelligence).length,
      batchSize,
      family:               'milled',
      finishedWeightKg,
      // Same preference as getCostSummary — must match line for line.
      deburrRate:           preferRealRate(mhrRates.manualDeburr, mhrRates.deburring),
      inspectionRate:       preferRealRate(mhrRates.machiningInspection, mhrRates.inspection), xrfRate: mhrRates.xrf,
      surfaceTreatment:     null,
      surfaceTreatmentDbRate: surfaceTreatmentDbRate ?? null,
      inspectedFeatures:    inspectedOccurrences(fg?.feature_graph_v2?.features as any),
      location,
      deburrLinearSpeedMmPerSec: deburrLinearSpeedMmPerSec ?? null,
      deburrMatch: (await this.machiningLookup.getDeburrParams(detectMaterialClass(grade))).match ?? null,
      workbook,
      machiningCalculators: await this.resolveMachiningCalculators(accessToken, id),
      workholderTable: await this.machiningLookup.getWorkholderTable(),
      workholding,
      jigBoreTable: jigBoreTable ?? null,
      jigBoreRate: mhrRates.jigBore,
      ...(await this.machiningCapabilityInput()),
      heatTreatment: ((item as any).heatTreatment ?? null) as string | null,
      jigGrindRate: mhrRates.jigGrind,
      // Same real Ra signal + real grinding physics getCostSummary resolves
      // — must match line for line.
      tightestRaMicron: this.engineFinishTrigger(item, toleranceNeed),
      cylindricalGrindingParams: cylindricalGrindingParams ?? null,
      internalGrindingParams: internalGrindingParams ?? null,
      internalGrindingRate: mhrRates.internalGrinder,
      planarFaces: this.resolvePlanarFaces(fg),
      surfaceGrindingParams: await this.machiningLookup.getSurfaceGrindingParams(detectMaterialClass(grade)),
      surfaceGrindingRate: mhrRates.surfaceGrinder,
      ...(await this.polygonInputs(item, fg)),
      keywayBroach: keywayBroach ?? null,
      broachRate: mhrRates.broach,
      wireEdmParams: wireEdmParams ?? null,
      wireEdmRate: mhrRates.wireEdm,
    };

    // Discovered from the database, not a fixed 3-member array — see machine-discovery.service.ts. Every mill of the location is a
    // candidate, and the turning machines the operation catalog gives every one of the part's operations (they mill it with live tools);
    // the turning machines it rules out are listed with the operations they lack. The cost summary prices this same set
    // (milledRouteMachines), so the route recommended here is one the Cost tab quotes.
    const primaryRateByClass = this.primaryMachiningRates(mhrRates);
    // The catalog's operation names by machine class: what each route's feature breakdown is named by, as the Cost tab's quote is.
    const realOperationCategories = await this.resolveMachiningOperationCategories(accessToken, [...primaryRateByClass.values()].map((r) => r.machineClass));
    const machines = await this.milledRouteMachines(fg, location, accessToken, primaryRateByClass);
    if (machines.discoveredMills.length === 0) {
      throw new Error(
        `No primary milling machine classes discovered for location "${location}" — ` +
        'process_taxonomy.machining_route_role (migration 780) and mhr_records.canonical_process_id ' +
        '(migration 781) must be run against the live database before Route Comparison can offer milling routes.',
      );
    }

    const pocketCount = machiningFeatureCounts(fg?.machining_features)?.pockets ?? 0;
    // Same feature gate the cost summary uses — a route below the class the
    // part's features demand must not win the lowest-cost badge.
    const axisRequirement = await this.millClassNeed(item, fg, accessToken);
    const requiredClass = axisRequirement.required as MachineClassId | null;

    const threadCount = baseInput.threads.reduce((s, t) => s + t.count, 0);

    // A turning machine the catalog rules out is priced too, on what it can make (workTheMachineCanMake): manual routing may choose it
    // (user decision 2026-12-02), so its row shows a cost instead of a dash. It is never capable, never recommended and never the
    // automatic choice: the operations it lacks are stated as gaps of the route, and Apply writes each as a No Cost Feature.
    const priceable = [
      ...machines.priced.map((m) => ({ ...m, ruledOut: null as RouteCompatibility | null })),
      ...machines.cannotMake.map((m): { cls: MachineClassId; compatibility: RouteCompatibility | null; ruledOut: RouteCompatibility | null } => ({ cls: m.cls as MachineClassId, compatibility: m.compatibility, ruledOut: m.compatibility })),
    ];
    // The catalog a ruled-out machine's operations are read from, under the name the catalog gives the machine (machiningVerdicts).
    const operationCatalog = machines.cannotMake.length > 0 ? (await this.machiningLookup.getOperationCatalog()) ?? [] : [];
    const catalogProcess = (cls: string) => loadMachiningCalculatorSpec().stations[cls] ?? this.humanizeMachineClass(cls);
    // What a route's machine cannot make is made on the capable machine that makes it for the least, as that machine's own operation with
    // its own setup (user decision 2026-12-03): the route is then makeable and its cost whole. A mill that leaves setups to another is
    // recommended, and quoted on the Cost tab, once the pair is verified (composedRoute); any other such route is the engineer's choice.
    const envelopeOf = (cls: MachineClassId) => {
      const candidate = primaryRateByClass.get(cls)!.selection?.balanced?.candidate;
      return checkMachiningCapability(cls, maxLength, maxWidth, maxHeight, finishedWeightKg, candidate?.capability, candidate?.capabilitySource);
    };
    const makesThePart = (cls: MachineClassId) => envelopeOf(cls).overallCapable && meetsRequiredMilledClass(cls, requiredClass) && hasMachineRate(primaryRateByClass.get(cls)!);
    const transferClasses = machines.priced.map((m) => m.cls).filter(makesThePart);
    // The setups a mill's axes cannot take (setup-axis-rule.ts): the features reached in them are planned apart from the rest, each
    // plan by the one definition of the part's operations, so each is timed on the machine that makes it.
    const { splits: setupSplits, unreachedFaces } = await this.milledSetupSplits({
      item, fg, grade, accessToken, asSuppliedFaceIds: stock.asSuppliedFaceIds, featureOps: featurePlan.featureOps,
      classes: machines.priced.map((m) => m.cls), canTransfer: transferClasses.length > 0,
    });
    const transferFrom = { base: { ...baseInput, ...stock.input('saw'), cam: null }, classes: transferClasses, rateOf: (cls: MachineClassId) => primaryRateByClass.get(cls)!, tapping: mhrRates.tapping };
    const finer = await this.finerOperations({ id: item.id, accessToken, family: 'milled', grade, mhrRates, batchSize, routeClasses: priceable.map((r) => r.cls), need: toleranceNeed });
    // What says of each route's lines how many of their machine's setups their features are reached in (attachLineSetups).
    const lineSetupsCtx = await this.lineSetupsContext(fg);
    const cams = millingTimedByCam(item) ? await this.camTimeFor(item.id, accessToken, priceable.filter((r) => !r.ruledOut).flatMap((r) => primaryRateByClass.get(r.cls) ?? [])) : null;
    const routes: RouteResultDto[] = priceable.map(({ cls: mc, compatibility: verdict, ruledOut }) => {
      const routeRate = primaryRateByClass.get(mc)!;
      const makeable = ruledOut ? workTheMachineCanMake(ruledOut, operationCatalog, catalogProcess(mc), baseInput.featureOps, baseInput.threads) : null;
      // Programs generated from the model are setups any mill runs (cam/generate.py): the mill makes the whole part by them, never split.
      const split = cams?.base?.source === 'generated' ? null : setupSplits.get(mc) ?? null;
      const allSetups = baseInput.partSetup?.setups ?? null;
      const engineCost = computeMillingCostSummary(
        {
          ...baseInput,
          ...(makeable ? { threads: makeable.threads, ...(makeable.operations ? { featureOps: makeable.operations } : {}) } : {}),
          ...(split ? { featureOps: split.stay, ...(baseInput.partSetup && allSetups !== null ? { partSetup: { ...baseInput.partSetup, setups: Math.max(1, allSetups - split.awaySetups), approaches: split.stayApproaches } } : {}) } : {}),
          // The programs time the whole part on one machine: a mill that makes only part of it (split, or ruled out) keeps its calculators.
          cam: split || makeable ? null : cams?.on(routeRate) ?? null,
          ...stock.input('saw'), mhrRate: routeRate, tappingRate: this.rates.inheritCncTappingRate(mhrRates.tapping, routeRate),
        },
        mc,
      );
      const ownCost = stock.apply(engineCost, 'saw');
      // What this machine does not make itself: the setups its axes cannot take, or the operations the catalog gives it none of (with
      // the threads, when it has no Tapping). Made on another machine where one that makes the whole part is priced.
      const awayOps = split ? split.away : makeable?.operations ? (baseInput.featureOps ?? []).filter((o) => !makeable.operations!.includes(o)) : [];
      const transfer = awayOps.length > 0
        ? this.transferOffer(transferFrom, { ops: awayOps, threads: split || !makeable || makeable.threads.length > 0 ? [] : baseInput.threads, setups: split ? split.awaySetups : allSetups, ...(split ? { approaches: split.awayApproaches } : {}) }, mc)
        : null;
      const envelope = envelopeOf(mc);
      const composed = transfer ? this.composedRoute({
        cls: mc, rate: routeRate, ownCost, offer: transfer, awaySetups: split ? split.awaySetups : allSetups ?? 1,
        // A mill that leaves setups is given the rest; one whose missing operations are made elsewhere is still given every side.
        ownSides: allSetups === null ? null : split ? allSetups - split.awaySetups : allSetups, allSetups, unreachedFaces,
        ownHolds: envelope.overallCapable && hasMachineRate(routeRate), awayHolds: makesThePart(transfer.cls), finer,
      }) : null;
      const cost = composed ? composed.cost : withFinerOperations(ownCost, finer.price?.(routeRate), mc);
      // Each operation under the line that times it, on this route's own machine: the operations this mill makes, and on the machine
      // that makes the rest, the operations left to it. The names not in the catalog are said on the Cost tab's quote, not once a route.
      const breakdownCtx = { location, calculators: baseInput.machiningCalculators, realOperationCategories, warnings: [] as string[] };
      this.attachMilledFeatureBreakdown(cost.processLines, mc, split ? split.stay : makeable?.operations ?? baseInput.featureOps ?? [], { ...breakdownCtx, rate: routeRate });
      if (transfer) this.attachMilledFeatureBreakdown(cost.processLines, transfer.cls, awayOps, { ...breakdownCtx, rate: primaryRateByClass.get(transfer.cls) });
      // A mill that leaves setups to another may be recommended once every check of the pair passes; until then it is the engineer's choice.
      const verified = composed !== null && split !== null && !ruledOut && composed.findings.length === 0;
      // With its work made elsewhere the route makes the whole part: the catalog's verdict on the machine alone no longer rules it out.
      const compatibility = transfer && ruledOut ? null : verdict;
      const meetsClass = meetsRequiredMilledClass(mc, requiredClass);
      // The first warning is the reason shown on the route's row: for a machine the catalog rules out, each operation it lacks.
      const alsoLeftOut = makeable?.leftOut.length ? ` Also not costed, as the catalog gives it no such operation: ${makeable.leftOut.join(', ')}.` : '';
      const elsewhere = transfer ? this.humanizeMachineClass(transfer.cls) : null;
      const capabilityWarnings = [
        ...(ruledOut ? [elsewhere
          ? `${catalogGapSummary(this.humanizeMachineClass(mc), BomItemCostingService.catalogFeatures(fg), ruledOut.incompatibilities)} That work is made on the ${elsewhere}, as its own operation with its own setup.`
          : `${catalogGapSummary(this.humanizeMachineClass(mc), BomItemCostingService.catalogFeatures(fg), ruledOut.incompatibilities)}${alsoLeftOut}`] : []),
        ...envelope.machineCapabilityWarnings,
      ];
      if (!meetsClass && requiredClass) {
        capabilityWarnings.push(split && elsewhere
          ? `${split.awaySetups} setup${split.awaySetups === 1 ? '' : 's'} the ${this.humanizeMachineClass(mc)} cannot take ${split.awaySetups === 1 ? 'is' : 'are'} made on the ${elsewhere}, as its own operation with its own setup: ${axisRequirement.reason}`
          : `Features need a ${requiredClass.replace(/_/g, ' ')} or higher: ${axisRequirement.reason}`);
      }
      if (!requiredClass) capabilityWarnings.push(axisRequirement.reason);
      // A class with no machine rate on file is priced at 0 per hour: never a route the part can be quoted on (hasMachineRate).
      if (!hasMachineRate(routeRate)) capabilityWarnings.push(`HR Rates has no ${this.humanizeMachineClass(mc)} machine with a rate for ${location}.`);
      // What is left to review of a pair of machines leads the route's reasons: it is what keeps the route from being recommended.
      // For a machine the catalog rules out, what it lacks is said first.
      if (composed && !verified && composed.findings.length > 0) capabilityWarnings.splice(ruledOut ? 1 : 0, 0, reviewSentence(composed.findings));
      // A route whose machine leaves work to another is capable as that pair: the work its machine cannot make is in its lines, costed.
      const overallCapable = envelope.overallCapable && hasMachineRate(routeRate) && (transfer !== null || (meetsClass && !ruledOut));
      // Judged on the same facts as the Cost tab's candidate on this machine (machiningRouteStanding).
      const standing = machiningRouteStanding(mc, cost, overallCapable, compatibility);
      // What a ruled-out machine leaves unmade is a gap of its route, one per operation it lacks: the route is never read as fully
      // costed, and with no capable route Apply still takes one that prices the whole part before it (selectAppliableRoute).
      const unmadeGaps = transfer ? [] : [
        ...(ruledOut?.incompatibilities ?? []).map((i) => `${i.count} x ${i.featureType} not costed: ${i.reason}`),
        ...(makeable?.leftOut ?? []).map((what) => `${what} not costed: ${this.humanizeMachineClass(mc)} has no such operation in the machining catalog`),
      ].map((reason) => ({ process: this.humanizeMachineClass(mc), machineClass: mc, reason }));
      // Each machine's own clampings for the sides it is given: the pair's when work is made on another machine.
      const routeSetups = composed?.cost.setupCount ?? ownCost.setupCount ?? 1;
      const setupsByMachine = composed?.cost.setupsByMachine ?? [{ machineClass: mc, label: this.humanizeMachineClass(mc), setups: routeSetups }];
      this.attachLineSetups(cost.processLines, lineSetupsCtx, setupsByMachine, split && transfer
        ? new Map([[mc as string, split.stayApproaches], [transfer.cls as string, split.awayApproaches]])
        : undefined);
      return {
        routeId: mc as unknown as RouteId,
        routeLabel: this.humanizeMachineClass(mc),
        processFamily: 'cutting',
        toolingVolumeNote: null,
        autoRoutable: !ruledOut && (!transfer || verified), // a machine the catalog rules out, or a pair of machines not yet verified, is the engineer's choice only
        processLines: cost.processLines,
        materialCost: cost.materialCost,
        abrasiveCost: 0,
        totalProcessCost: cost.totalProcessCost,
        isFeasible: standing.isFeasible,
        dataComplete: standing.dataComplete && unmadeGaps.length === 0,
        dataGaps: [...standing.dataGaps, ...unmadeGaps],
        totalCost: cost.totalCost,
        cycleTimes: {
          cuttingMin:    cost.cycleTimes.laserMin,
          pressBrakeMin: cost.cycleTimes.pressBrakeMin,
          tappingMin:    cost.cycleTimes.tappingMin,
          deburrMin:     cost.cycleTimes.deburrMin,
          totalMin:      cost.cycleTimes.totalMin,
        },
        badges: { lowestCost: false, fastest: false, bestQuality: false },
        capability: {
          cuttingCapable:    envelope.overallCapable && !ruledOut,
          pressBrakeCapable: true,
          overallCapable,
          confidence:        overallCapable || ruledOut ? 'high' : 'low',
          estimatedTonnage:  null,
          reasonCodes:       [],
          warnings:          capabilityWarnings,
        },
        warnings: cost.warnings,
        ratesSource: cost.ratesSource,
        sustainability: cost.sustainability
          ? {
              totalCo2Kg:            cost.sustainability.totalCo2Kg,
              totalProcessEnergyKwh: cost.sustainability.totalProcessEnergyKwh,
              wasteCostInr:          cost.sustainability.wasteCostInr,
              sustainabilityScore:   cost.sustainability.sustainabilityScore,
            }
          : undefined,
        setupCount:                routeSetups,
        setupsByMachine,
        machineCapabilityWarnings: capabilityWarnings,
        routeComplexityScore:      computeRouteComplexityScore(
          holeCount, pocketCount, threadCount, routeSetups, baseInput.gdtFeatureCount,
        ),
        compatibility,
      };
    });
    routes.push(...await this.routerRoutes(fg, location, accessToken, routes[0]?.ratesSource ?? RATES_SOURCE_LABEL));

    // Badges. Lowest cost names the route the comparison recommends (badgeLowestCost), which is the route the Cost tab quotes.
    BomItemCostingService.badgeLowestCost(routes);
    BomItemCostingService.badgeFastestAndBestQuality(routes);

    const billetWeightKg = (routes[0]?.materialCost ?? 0) / Math.max(materialCostPerKg, 1);
    const drawingCadConsistency = this.buildDrawingCadConsistency({
      item, fg, family: 'milled', geoBendCount: 0, drawingBendCount: null,
    });
    return {
      bomItemId: id, batchSize,
      materialCost: routes[0]?.materialCost ?? 0,
      materialGrade: grade ?? 'Unknown',
      grossWeightKg: Math.round(billetWeightKg * 1000) / 1000,
      materialCostPerKg, materialSource,
      routes, comparisonWarnings, drawingCadConsistency,
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
    };
  }

  /**
   * The stock the stock model chooses for a machined part (StockMachiningCostService.choose): from the cad-engine's stock measurement (the
   * analysis summary's machiningStock) or, for an analysis made before it, the bounding box. It needs no material, so the material is
   * priced on the form it chose. `choice` is null, with what is missing named, when the model cannot choose (its reference is not staged,
   * the part has no size): the quote names that gap, and nothing is estimated in the stock's place.
   */
  private async stockMachiningChoice(item: any, fg: any, family: MachiningFamily, location: string): Promise<{ choice: StockMachiningChoice | null; missing: string[] }> {
    if (!this.stockMachiningCostService) return { choice: null, missing: ['the Stock Machining cost service is not available'] };
    const box = {
      length: ((item as any).maxLength ?? 0) as number,
      width:  ((item as any).maxWidth  ?? 0) as number,
      height: ((item as any).maxHeight ?? 0) as number,
    };
    return this.stockMachiningCostService.choose({
      location, overrides: item.scenarioOverrides,
      part: { machiningStock: fg?.summary?.machiningStock, family, box, volumeMm3: (item.volume ?? 0) as number, turned: this.resolveTurnedGeometry(fg, box) },
    });
  }

  /**
   * The piece a machined part's material is bought as, for its CAM programs to be cut from (the same choice its quote prices: the stock
   * model's sawn piece): its form and its three sizes in mm, the bar's section then its length, or a plate's length, width and thickness.
   * A mill's programs plan from a box: null for a round or hex bar or a tube. A lathe's turn from a bar: the circle round its section
   * (twice) then its length, with a tube's bore; null for plate. Null too for a part the stock model does not choose for. The location
   * is the part's saved one, else the costing's default.
   */
  async camStockOf(id: string, userId: string, token: string, kind: NcKind = 'mill'): Promise<{ form: string; sizesMm: [number, number, number]; boreMm?: number } | null> {
    const item = await this.items.findOne(id, userId, token);
    const family = isMachiningFamily(item.familyClassification) ? item.familyClassification! : 'milled';
    if (!usesStockModel(item, family)) return null;
    const saved = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.['location'];
    const location = typeof saved === 'string' && saved ? saved : DEFAULT_COSTING_LOCATION;
    const chosen = (await this.stockMachiningChoice(item, item.featureGraph, family as MachiningFamily, location)).choice?.selection.saw.chosen;
    if (!chosen) return null;
    if (kind === 'lathe') {
      const round = chosen.circumscribedMm;
      if (round == null || !(round > 0 && chosen.blank.lengthMm > 0)) return null;
      const bore = chosen.form === 'round_tube' ? chosen.bMm : null;
      return { form: chosen.form, sizesMm: [round, round, chosen.blank.lengthMm], ...(bore != null && bore > 0 ? { boreMm: bore } : {}) };
    }
    if (chosen.form === 'round_bar' || chosen.form === 'hex_bar' || chosen.form === 'round_tube') return null;
    const sizes = blankSizesMm(chosen);
    return sizes.every((v) => v > 0) ? { form: chosen.form, sizesMm: sizes } : null;
  }

  /**
   * What a machined part's route tells its CAM programs beyond its model (cam-threads.ts CamRouteWork), from the feature plan its cost
   * is worked from, so both say the same: the slots its route cuts by wire EDM and the keyways it broaches, as the model faces they are
   * (the programs neither mill nor estimate them: the Wire EDM and Keyway Broaching lines cost them), and for a lathe the external threads it turns and the knurls it rolls, which
   * only the drawing states.
   */
  async camRouteWorkOf(id: string, userId: string, token: string, kind: NcKind = 'mill'): Promise<CamRouteWork> {
    const item = await this.items.findOne(id, userId, token);
    const fg = item.featureGraph as any;
    const grade = (item.materialGrade ?? (item as any).material ?? null) as string | null;
    const plan = await this.machiningFeaturePlan(item, fg, grade, token);
    const features = ((fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2 ?? null)?.features ?? null) as unknown[] | null;
    const wired = plan.wireEdmSplit.wireEdmCandidates.flatMap((c) => c.occurrences ?? []);
    const broached = plan.keywaySplit.keywayCandidates.flatMap((c) => c.occurrences ?? []);
    const turned = kind === 'lathe' ? this.resolveTurnedThreading(item, fg) : null;
    return {
      madeElsewhere: camFaceGroupsOf(features, [...wired, ...broached]),
      turned: turned ? camTurnedFeaturesOf(turned.externalThreads, turned.knurls) : [],
    };
  }

  /**
   * The piece a machined part's machine is given: the one cut for it from its bought stock (the stock model's choice, which its quote
   * prices). A machine is chosen to take that piece, not the smaller part it leaves: its sizes largest first (it lies on its largest
   * face), its weight, and for a bar the circle a lathe turns it down from with its length. Null for a part the stock model does not
   * choose for (one machined after a forging or a casting): the part's own box and weight stand.
   */
  private async machinedPieceOf(item: any, fg: any, family: string, location: string, densityKgM3: number): Promise<MachinedPiece | null> {
    if (!usesStockModel(item, family)) return null;
    const chosen = (await this.stockMachiningChoice(item, fg, family as MachiningFamily, location)).choice?.selection.saw.chosen;
    if (!chosen) return null;
    const sizesMm = blankSizesMm(chosen).sort((a, b) => b - a) as [number, number, number];
    if (!sizesMm.every((v) => v > 0)) return null;
    return {
      sizesMm,
      weightKg: densityKgM3 > 0 ? (chosen.blank.volumeMm3 / 1e9) * densityKgM3 : null,
      bar: chosen.circumscribedMm != null ? { diameterMm: chosen.circumscribedMm, lengthMm: chosen.blank.lengthMm } : null,
    };
  }

  /**
   * The NC machine of the route an Apply would write for the part where it is made (RouteApplicationService: the recommended route, else
   * the best there is). A part's CAM programs are planned for it while no cost of the part is saved: the first cost of a part is then
   * worked out with its cutting time, not without. Null with no place the part is made in, or no machine of the kind on that route.
   */
  async camMachineOf(id: string, userId: string, token: string, wanted?: NcKind): Promise<string | null> {
    const item = await this.items.findOne(id, userId, token);
    const location = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.['location'];
    if (typeof location !== 'string' || !location) return null;
    const comparison = await this.getRouteComparison(id, userId, token, undefined, location);
    const routeId = comparison.recommendedRouteId ?? selectAppliableRoute(comparison.routes)?.routeId;
    const lines = comparison.routes.find((r) => r.routeId === routeId)?.processLines ?? [];
    return lines.filter((l) => ncKindOf(l.machineClass, wanted) != null)
      .map((l) => l.machineSelection?.balanced?.candidate?.machineId ?? l.mhrId).find((machineId) => !!machineId) ?? null;
  }

  /** The stock form a machined part's material is priced on: the form its stock model chose (a billet as plate); none for a part the model does not choose for. */
  private async stockMachiningPriceForm(item: any, fg: any, family: string, location: string): Promise<{ stockPriceForm?: StockPriceForm }> {
    if (!usesStockModel(item, family)) return {};
    const form = (await this.stockMachiningChoice(item, fg, family as MachiningFamily, location)).choice?.selection.saw.chosen?.form;
    const priced = form ? stockPriceFormOf(form) : null;
    return priced ? { stockPriceForm: priced } : {};
  }

  /**
   * What a machined part's machining routes share (costing/stock-machining): its stock chosen and priced, the faces that stock supplies
   * finished, what each route's engine takes from it (the piece it starts from, what cut it off, the price of its form) and the route's
   * quote with the stock on it (the stock as the material cost and, for a Stock Machining part, the Band Saw line). One definition for the
   * cost summary, both route builders and the candidate routes, so the Cost tab, the comparison and Apply agree on the stock.
   *
   * On a mill's routes (`family` milled) a part cut from plate is also roughed out by one of three techniques (costing/stock/
   * plate-roughing.ts): the quoted one is in the plan, and what it gives the routes comes from here like the rest. The piece is the
   * technique's, the lines before the machining are its plate cutting (or none), and `millOps` is what it adds to the mill's own sequence.
   */
  private async stockMachiningRoutes(item: any, fg: any, family: MachiningFamily, ctx: {
    location: string; accessToken: string; batchSize: number;
    /** USD -> the location's currency. */
    usdToLocal: number;
    /** The request's exchange rates (a plate cutting machine's rate is converted with them). */
    fx: RateSnapshot;
    /**
     * The material the quote prices: its Raw Materials name, the grade asked for, its density, each stock form's price per kg in the
     * location's currency, and the material a form's price is borrowed from.
     */
    material: StockRouteMaterial['material'];
  }): Promise<{
    plan: StockMachiningPlan;
    asSuppliedFaceIds: number[];
    input: (cutOff: StockCutOff) => ReturnType<typeof stockEngineInput>;
    apply: <T extends CostSummaryDto>(cost: T, cutOff: StockCutOff) => T;
    /** The operations the stock adds to a mill's own sequence: the perimeter cut of a plate part under Perimeter Milling with Drop-off. */
    millOps: OperationLine[];
  }> {
    const { choice, missing } = await this.stockMachiningChoice(item, fg, family, ctx.location);
    // A part that arrives as a near-net blank (a forging or casting with its own model) is machined from that blank, not from stock:
    // the piece is the blank, the faces it already made are left alone, and nothing is sawn (costing/near-net).
    const nearNet = await this.nearNetBlankOfItem((item as { id: string }).id, ctx.accessToken);
    if (nearNet.blank) {
      const blank = nearNet.blank;
      // A forging's own price per kg is not on file: its metal is priced at the stock form this part would otherwise be cut from.
      const stockForm = choice?.selection.saw.chosen?.form ?? null;
      const priceForm = stockForm ? stockPriceFormOf(stockForm) : null;
      const perKg = priceForm ? ctx.material.pricesPerKg[priceForm] : undefined;
      const priceBasis = perKg != null && priceForm
        ? `The blank's metal is priced by its weight at the ${priceForm.replace(/_/g, ' ')} price of the material: a forging's own price is not on file, and its forging cost is not in this quote.`
        : "The blank's metal is not priced: the material has no stock price on file. Its forging cost is not in this quote either.";
      // The piece every machine starts from; a lathe is told the stock over each of the part's turned diameters.
      // The part's bores on its turning axis, each with its faces: the blank says which of them it already carries (a forged bore is
      // bored, not drilled). A hole across the axis or off it is not asked: a forging is pierced about its axis, and a lathe bores about it.
      const holes = BomItemCostingService.boresOnTheTurningAxis(fg);
      const blankResult = nearNetBlankResult(blank, turnedRings((fg as { machining_features?: { features?: unknown } } | null)?.machining_features?.features), holes);
      return {
        plan: { sawCosted: false, choice: null, priced: null, scrapCostPercent: null, missing: [], warnings: [] },
        asSuppliedFaceIds: blank.asSuppliedFaceIds,
        input: () => ({ blankResult, stockCutOff: 'saw', ...(perKg != null ? { materialCostPerKg: perKg } : {}) }),
        apply: (cost) => withNearNetBlank(cost, blank, priceBasis),
        millOps: [],
      };
    }
    const zeroCtx = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
    const name = ctx.material.name ?? ctx.material.grade ?? 'the material';
    // Sawing the stock to pieces is costed for a Stock Machining part: every machined part but one of another machining Process.
    const sawCosted = isStockMachining(item);
    // A mill's route: what a plate part's drop-off techniques are priced from. A lathe's plate is sawn to a blank, its one technique.
    const roughing = family === 'milled' ? {
      cutter: await this.perimeterCutter(fg, ctx.material.grade, ctx.accessToken),
      priceCuts: (cuts: readonly PlateCutRequest[]) => this.plateCutPrices({
        accessToken: ctx.accessToken, location: ctx.location, fx: ctx.fx, grade: ctx.material.grade, batchSize: ctx.batchSize, costContext: zeroCtx, cuts,
      }),
    } : undefined;
    const priced = choice && this.stockMachiningCostService
      ? await this.stockMachiningCostService.price({
        client: this.databaseService.getClient(ctx.accessToken), accessToken: ctx.accessToken, location: ctx.location, choice, sawCosted,
        material: {
          name, grade: ctx.material.grade, densityKgM3: ctx.material.densityKgM3 > 0 ? ctx.material.densityKgM3 : null,
          pricePerKgUsd: Object.fromEntries(Object.entries(ctx.material.pricesPerKg).filter(([, v]) => v > 0).map(([form, v]) => [form, v / ctx.usdToLocal])),
          priceBorrowedFrom: ctx.material.priceBorrowedFrom, record: ctx.material.record ?? null,
        },
        batchSize: ctx.batchSize, usdToLocal: ctx.usdToLocal, costContext: zeroCtx,
        ...(roughing ? { roughing } : {}),
      })
      : null;
    const plan: StockMachiningPlan = {
      sawCosted, choice, priced: priced?.stock ?? null, scrapCostPercent: priced?.material?.scrapCostPercent ?? null,
      missing: [...missing, ...(priced?.missing ?? [])], warnings: [...(priced?.warnings ?? []), ...(nearNet.warning ? [nearNet.warning] : [])],
    };
    // The faces left as supplied follow the stock as the model chose it (its own allowance), whatever cuts the part out of it.
    const sawn = choice?.selection.saw.chosen;
    const supplied = sawn ? asSuppliedFaces(sawn, choice.part, choice.faces) : { curvedWall: [], planarFace: [] };
    return {
      plan,
      asSuppliedFaceIds: [...supplied.curvedWall, ...supplied.planarFace],
      input: (cutOff) => stockEngineInput(choice, cutOff, ctx.material.pricesPerKg, plan.priced),
      // The stock's own lines are written for a model too: on a part with only its drawing they name the drawing (measured-from-drawing.ts).
      apply: (cost, cutOff) => (costedFromDrawing(item as Parameters<typeof costedFromDrawing>[0]) ? measuredFromDrawing(withStockMachining(cost, plan, cutOff)) : withStockMachining(cost, plan, cutOff)),
      millOps: plan.priced?.saw.roughing?.millOps ?? [],
    };
  }

  /**
   * The part's bores on its turning axis, each as the feature instance its faces light, with its diameter: what a near-net blank is asked
   * about (blankBoreStock). Read from the machining analysis, which says of each hole how far it lies from the turning axis: a hole along
   * the axis at no distance from it, never one drilled across it or one of a pattern. Its instance is the feature_graph_v2 occurrence it
   * shares its faces with (the one the engine's hole groups name), so the lathe plan finds it under the same name.
   */
  static boresOnTheTurningAxis(fg: unknown): { key: string; diameterMm: number; faceIds: number[] }[] {
    interface Recognised { type?: string; variant?: string | null; face_ids?: number[]; params?: { diameter_mm?: number | null; distance_from_axis_mm?: number | null } | null }
    const graph = fg as { machining_features?: { features?: unknown }; feature_graph_v2?: { features?: Parameters<typeof occurrenceByFace>[0] } } | null;
    const recognised = graph?.machining_features?.features;
    if (!Array.isArray(recognised)) return [];
    const byFace = occurrenceByFace(graph?.feature_graph_v2?.features);
    const seen = new Set<string>();
    const out: { key: string; diameterMm: number; faceIds: number[] }[] = [];
    for (const f of recognised as Recognised[]) {
      if ((f.type !== 'SimpleHole' && f.type !== 'MultiStepHole') || f.variant === 'cross' || f.variant === 'pcd_pattern') continue;
      const diameterMm = Number(f.params?.diameter_mm);
      const distance = f.params?.distance_from_axis_mm;
      if (!(diameterMm > 0) || typeof distance !== 'number' || Math.abs(distance) > 0.05) continue;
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

  /** Set for the length of one quote that is to ignore the part's blank: the "from stock" side of blankCostComparison. */
  private readonly quotedFromStock = new AsyncLocalStorage<boolean>();

  /**
   * The same part machined from its near-net blank and machined from stock, side by side: what each starts from, the metal bought and
   * removed, the machining time, the setups and the cost. Both are the part's own cost summary, made by the one costing; the only
   * difference between them is the piece the machine starts from. `fromBlank` is null when the part has no usable blank.
   */
  async blankCostComparison(
    id: string, userId: string, accessToken: string, requestedBatchSize: number | undefined, requestedLocation: string, requestedProductionLifeYears?: number,
  ): Promise<BlankCostComparison> {
    const quote = () => this.getCostSummary(id, userId, accessToken, requestedBatchSize, requestedLocation, requestedProductionLifeYears);
    // A part with no usable blank is quoted once: its quote is the from-stock side.
    if (!(await this.nearNetBlankOfItem(id, accessToken)).blank) {
      const only = await quote();
      return blankCostComparisonOf(only, only);
    }
    const [withBlank, fromStock] = await Promise.all([quote(), this.quotedFromStock.run(true, quote)]);
    return blankCostComparisonOf(withBlank, fromStock);
  }

  /**
   * The near-net blank a part is machined from (services/blank-model.service.ts keeps it with the part), when its comparison with the
   * part is usable. The comparison is read apart from the part's own record: it lists every face, and is not sent with every part.
   * A blank that cannot be read is said on the quote, which is then made from stock: it is never taken for "no blank" in silence.
   */
  private async nearNetBlankOfItem(id: string, accessToken: string): Promise<{ blank: NearNetBlank | null; warning: string | null }> {
    // The same part quoted as if it had no blank, for the comparison with machining from stock (blankCostComparison).
    if (this.quotedFromStock.getStore()) return { blank: null, warning: null };
    const { data, error } = await this.databaseService.getClient(accessToken).from('bom_items')
      .select('blank_model_name, blank_comparison').eq('id', id).maybeSingle();
    if (error) return { blank: null, warning: `The part's blank model could not be read (${error.message}): this quote is made from stock.` };
    const row: { blank_model_name: string | null; blank_comparison: NearNetBlank['comparison'] | null } | null = data;
    if (!row?.blank_comparison) return { blank: null, warning: null };
    const blank = nearNetBlankOf({ blankComparison: row.blank_comparison, blankModelName: row.blank_model_name });
    return blank
      ? { blank, warning: null }
      : { blank: null, warning: `The part's blank model (${row.blank_model_name ?? 'no name'}) is not in one coordinate frame with the part's own model, or could not be compared: this quote is made from stock.` };
  }

  /**
   * The cutter a mill cuts round a plate part's outline with (Perimeter Milling with Drop-off): the material's standard end mill and how
   * it runs (tblMillingFinishing, with the part's machinability as every milling calculator takes it), and the slotting rule of the
   * keyway's stored calculator. One reading of each, as machiningFeaturePlan reads them for the part's own operations.
   */
  private async perimeterCutter(fg: any, grade: string | null, accessToken: string): Promise<PerimeterCutter> {
    const matClass = detectMaterialClass(grade);
    const machinabilityRating = (fg?.machining_features?.material_machinability ?? null) as number | null;
    return {
      matClass,
      finishing: await this.machiningLookup.getMillingFinishing(matClass),
      machinabilityFactor: machinabilityRating != null ? machinabilityRating / 75 : 1.0,
      slotting: slottingRuleOf(await this.resolveMachiningCalculators(accessToken)),
      sequenced: (((fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2)?.features ?? []) as unknown[]).length > 0,
    };
  }

  /**
   * Prices the cut of Plate Cutting with Drop-off (costing/stock-machining/plate-cutting.ts) by each plate cutting process, with the Sheet
   * Metal cutting model: the same machines (HR Rates classes fiber_laser, co2_laser, plasma_cut, oxyfuel_cut, waterjet, selected for the
   * plate's thickness and the blank's size as a sheet part's are), the same feed and pierce lookups, the same stored calculators (laser,
   * waterjet) and the same registered engines the Sheet Metal route comparison runs. No second cutting model: this seeds that one with a
   * plate part's cut (the grown outline plus the process's lead-in, one pierce).
   *
   * A process is priced only where that model holds the data: a machine at the location that can take the plate, and feed rows for the
   * material at the plate's thickness. The feed getters read the row nearest a thickness and price every grade that is not stainless as
   * steel, so the table's own coverage is asked first (getCutFeedCoverage); what it does not hold is listed with the reason, never
   * priced. Laser Cut is the cheaper of the fiber and the CO2 laser. Lines come back in the location's currency, as the engines give them.
   */
  private async plateCutPrices(args: {
    accessToken: string; location: string; fx: RateSnapshot; grade: string | null; batchSize: number;
    /** The cost context of the stock's own lines (no sampling, no yield loss): a cut blank is costed as the sawn one is. */
    costContext: { qairPerHr: number; inspTimeMin: number; samplingRate: number; yieldPct: number; netMatCost: number; netWeightKg: number; scrapPricePerKg: number };
    cuts: readonly PlateCutRequest[];
  }): Promise<PlateCutPrice[]> {
    const { accessToken, location, fx, grade, batchSize, cuts } = args;
    const first = cuts[0];
    if (!first) return [];
    // Every request is a cut of the one blank out of the one plate: only its length (the process's lead-in) differs.
    const thk = first.thicknessMm;
    const { lengthMm, widthMm } = first.blank;
    const locInfo = LOCATION_INFO[location] ?? LOCATION_INFO['Other'];

    const requirements = await this.buildPartRequirements({
      family: 'sheet_metal', grade, sheetThicknessMm: thk, bendCount: 0, flatPatternAreaMm2: lengthMm * widthMm, flatLenMm: lengthMm, flatWidMm: widthMm,
      bboxXMm: lengthMm, bboxYMm: widthMm, bboxZMm: thk, weightKg: 0, utsMpa: null,
      materialClamp: { injectionPressureMaxMpa: null, flowLengthRatio: null, referenceMaterial: null }, location, accessToken,
    });
    const mhrRates = await this.rates.resolveMHRRates(accessToken, location, { requirements, overrides: new Map<string, string>() }, fx);
    const classesOf: Readonly<Record<PlateCutProcess, readonly PlateCutClass[]>> = {
      'Laser Cut': ['fiber_laser', 'co2_laser'], 'Plasma Cut': ['plasma_cut'], 'Oxyfuel Cut': ['oxyfuel_cut'], 'Waterjet Cut': ['waterjet'],
    };
    const rateOf: Readonly<Record<PlateCutClass, MHRRateInput>> = {
      fiber_laser: mhrRates.fiberLaser, co2_laser: mhrRates.co2Laser, plasma_cut: mhrRates.plasmaCut, oxyfuel_cut: mhrRates.oxyfuelCut, waterjet: mhrRates.waterjet,
    };
    const [identities, opSetupTimes] = await Promise.all([
      this.rates.resolveProcessIdentities(accessToken, Object.keys(rateOf), 'sheet_metal'),
      this.smLookup.getOpSetupTimes(),
    ]);
    const engines = new Map(getEnginesForFamily('sheet_metal_cutting').map((e) => [e.machineClass as string, e]));
    const geometry: PartGeometryForCapability = { sheetThicknessMm: thk, flatPatternLengthMm: lengthMm, flatPatternWidthMm: widthMm, materialGrade: grade };
    const cutSource = 'Plate Cutting with Drop-off: the outline grown by the stock allowance plus the process\'s lead-in and lead-out';
    const pierceSource = 'Plate Cutting with Drop-off: one pierce to a part (its openings are left for the mill)';

    /** One machine class's price for a cut: its lines, or why the Sheet Metal model does not price it. */
    const priceOn = async (cls: PlateCutClass, cut: PlateCutRequest): Promise<{ lines: ProcessLineCost[]; machineClass: string; machineName: string | null; warnings: string[] } | { why: string }> => {
      const rate = rateOf[cls];
      const engine = engines.get(cls);
      const identity = identities[cls];
      if (rate.source === 'no_db_rate') return { why: `HR Rates has no ${cls.replace(/_/g, ' ')} machine for ${location}` };
      if (!engine || !identity) return { why: `the process catalog has no active ${cls.replace(/_/g, ' ')} row for a cut part` };
      const coverage = await this.smLookup.getCutFeedCoverage(cls, grade);
      if (!coverage.material) return { why: `${coverage.table} holds no feed data for ${grade ?? 'a part with no material grade'}` };
      if (thk > coverage.maxThicknessMm! + 1e-9 || thk < coverage.minThicknessMm! - 1e-9) {
        return { why: `${coverage.table} lists ${coverage.material} from ${coverage.minThicknessMm} to ${coverage.maxThicknessMm} mm; the plate is ${thk} mm` };
      }
      const candidate = rate.selection?.balanced?.candidate as { capability?: any; capabilitySource?: 'imported' | 'seed' | 'default_class'; machineName?: string } | undefined;
      const capability: MachineCapabilityCheck = engine.checkCapability(geometry, rate.commodityCode, candidate?.capability, candidate?.capabilitySource);
      if (!capability.capable) return { why: `${rate.machineName ?? cls}: ${capability.reasons.join('; ')}` };

      const context: CuttingProcessContext = {
        sheetThicknessMm: thk, cutLengthMm: cut.cutLengthMm, pierceCount: cut.pierceCount, holeCount: 0, batchSize, grade, rate, processIdentity: identity,
        flatPatternLengthMm: lengthMm, flatPatternWidthMm: widthMm, opSetupMin: this.smLookup.resolveOpSetupMin(opSetupTimes, cls).minutes ?? undefined,
        dlrPerHr: mhrRates.directLaborRate ?? 0, ...args.costContext,
      };
      let trace: CalculationTraceStep[] = [];
      const notes: string[] = [];
      if (cls === 'fiber_laser' || cls === 'co2_laser') {
        const technology = cls === 'fiber_laser' ? 'fiber' as const : 'co2' as const;
        const powerKw = candidate?.capability?.powerKw as number | undefined;
        if (!powerKw) return { why: `${rate.machineName ?? cls} has no verified power_kw on file, so its cut speed cannot be read` };
        // A power read off the model's documented specs, not this unit's nameplate, is said on the quote as on a sheet part's.
        if (candidate?.capabilitySource === 'seed') {
          notes.push(`ESTIMATED (not verified): ${rate.machineName ?? 'the selected laser'}'s power (${powerKw * 1000}W) is a disclosed engineering estimate from documented model specs, `
            + 'not a nameplate/PO reading of this specific unit — verify before finalizing this quote.');
        }
        const params = await this.smLookup.getLaserParams(grade, thk, powerKw * 1000, technology);
        if (!params.dataFound) return { why: `sm_lookup_laser_cut (${technology}) has no cutting speed for ${coverage.material} at ${thk} mm` };
        const calc = await this.resolvePhysicsQuantity(accessToken, {
          machineClass: cls, process: 'Laser Cutting', targetFieldNames: ['Total Time'],
          seedScope: { 'Cutting Length': cut.cutLengthMm, 'No Of Starts': cut.pierceCount, 'Cutting Speed': params.cuttingSpeedMPerMin, 'Piercing Time Per Start': params.pierceTimeMin },
          seedProvenance: {
            'Cutting Length': cutSource, 'No Of Starts': pierceSource,
            'Cutting Speed': `sm_lookup_laser_cut (${technology}) — ${grade || 'material'}, ${thk}mm plate at ${rate.machineName ?? 'the selected laser'}'s ${powerKw} kW`,
            'Piercing Time Per Start': `sm_lookup_laser_cut (${technology}) — same row as Cutting Speed`,
          },
          seedRefs: laserCutSeedRefs(params),
          lookupTableByField: { 'Cutting Speed': 'sm_lookup_laser_cut', 'Piercing Time Per Start': 'sm_lookup_laser_cut' },
        });
        Object.assign(context, {
          cuttingSecFromCalculator: calc.outputs['Total Time'], calculatorId: calc.calculatorId, calculatorVersion: calc.calculatorVersion, physicsGap: calc.gap, confidence: calc.confidence,
        });
        trace = calc.trace;
      } else if (cls === 'waterjet') {
        const [params, delaySec, tubeMm, refTubeMm, vars, abrasiveRate, machineAbrasiveRate, nozzleRate, abrasivePricePerKg] = await Promise.all([
          this.smLookup.getWaterjetParams(grade, thk),
          this.smLookup.getWaterjetNozzleDelaySec(rate.machineName),
          this.smLookup.getWaterjetMixingTubeMm(rate.machineName),
          this.smLookup.getWaterjetMixingTubeMm(WATERJET_REFERENCE_MACHINE),
          this.smLookup.getNumericVariables(['standardWaterjetCutLeadInAmount', 'waterjetCutTimeAdjustmentFactor']),
          this.smLookup.getWaterjetAbrasiveRate(),
          this.smLookup.getWaterjetAbrasiveRateForMachine(rate.machineName),
          this.waterjetNozzleRate(locInfo.code, fx),
          this.resolveConsumablePrice(accessToken, 'garnet_abrasive', location, locInfo.code, fx),
        ]);
        const leadIn = vars.get('standardWaterjetCutLeadInAmount') ?? null;
        const adjustment = vars.get('waterjetCutTimeAdjustmentFactor') ?? null;
        const speedFactor = waterjetSpeedFactor(tubeMm, refTubeMm);
        const missing = waterjetMissingInputs({
          machineName: rate.machineName, speedFactor, hasCuttingSpeed: params.dataFound, nozzleDelaySec: delaySec, leadInMm: leadIn, adjustmentFactor: adjustment,
        });
        if (missing) return { why: missing };
        const calc = await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'waterjet', process: 'Waterjet Cutting', targetFieldNames: ['Total Time', 'Cutting Time'],
          seedScope: {
            'Cutting Length': cut.cutLengthMm, 'No Of Starts': cut.pierceCount, 'Lead In Per Start': leadIn!, 'Cutting Speed': params.cuttingSpeedMmPerMin * speedFactor!,
            'Cut Time Adjustment Factor': adjustment!, 'Pierce Delay Per Start': delaySec!, 'Lot Size': batchSize,
          },
          seedProvenance: {
            'Cutting Length': cutSource, 'No Of Starts': pierceSource,
            'Lead In Per Start': 'Sheet metal variable standardWaterjetCutLeadInAmount (lead-in and lead-out of each start)',
            'Cutting Speed': `ESTIMATE: sm_lookup_waterjet_cut — ${grade || 'material'}, ${thk}mm plate (reference tier, curve fitted to two published anchor points) x ${speedFactor!.toFixed(3)} for ${rate.machineName} mixing tube ${tubeMm} mm vs ${WATERJET_REFERENCE_MACHINE} ${refTubeMm} mm; the machine reference data has no cut-speed model`,
            'Cut Time Adjustment Factor': 'Sheet metal variable waterjetCutTimeAdjustmentFactor (acceleration and deceleration)',
            'Pierce Delay Per Start': `${rate.machineName} — nozzle_delay_s (machine library)`,
            'Lot Size': 'Batch Size entered on this process cost form',
          },
          lookupTableByField: { 'Cutting Speed': 'sm_lookup_waterjet_cut' },
          seedRefs: waterjetSeedRefs({
            machineName: rate.machineName!, referenceMachineName: WATERJET_REFERENCE_MACHINE, cutRow: params.row, tableSpeedMmPerMin: params.cuttingSpeedMmPerMin,
            machineTubeMm: tubeMm!, referenceTubeMm: refTubeMm!, speedFactor: speedFactor!, material: grade || 'material', thicknessMm: thk,
          }),
        });
        const cuttingMin = calc.outputs['Cutting Time'];
        Object.assign(context, {
          abrasivePricePerKg, abrasiveKgPerMin: (machineAbrasiveRate.dataFound ? machineAbrasiveRate : abrasiveRate).kgPerMin, nozzleRate,
          cuttingSecFromCalculator: calc.outputs['Total Time'], ...(cuttingMin != null ? { activeCuttingSecFromCalculator: cuttingMin * 60 } : {}),
          calculatorId: calc.calculatorId, calculatorVersion: calc.calculatorVersion, physicsGap: calc.gap, confidence: calc.confidence,
        });
        trace = calc.trace;
      } else {
        const params = cls === 'plasma_cut' ? await this.smLookup.getPlasmaCutParams(rate.machineName, grade, thk) : await this.smLookup.getOxyfuelParams(grade, thk);
        if (!params.dataFound) return { why: `${coverage.table} has no feed rate and pierce time for ${rate.machineName ?? cls} cutting ${coverage.material} at ${thk} mm` };
        Object.assign(context, cls === 'plasma_cut' ? { plasmaCutParams: params } : { oxyfuelParams: params });
      }

      const result: CuttingProcessResult = engine.computeCost(context);
      const gap = result.processLines.find((l) => l.physicsGap)?.physicsGap;
      if (gap) return { why: 'reason' in gap ? gap.reason : gap.requiredAction };
      const lines = result.processLines.map((l) => (trace.length && l.calculatorId && !l.calculationTrace?.length ? { ...l, calculationTrace: trace } : l));
      // The machine the cut was priced on, selected for this plate: the line carries that selection, as a sheet part's cutting line does.
      this.attachMachineSelections(lines, { [cls]: rate });
      return { lines, machineClass: cls, machineName: rate.machineName ?? null, warnings: [...result.warnings, ...notes] };
    };

    return Promise.all(cuts.map(async (cut): Promise<PlateCutPrice> => {
      const tried = await Promise.all(classesOf[cut.process].map((cls) => priceOn(cls, cut)));
      const cost = (t: { lines: ProcessLineCost[] }) => t.lines.reduce((sum, l) => sum + l.totalCost, 0);
      const priced = tried.flatMap((t) => ('lines' in t ? [t] : []));
      const best = priced.reduce<(typeof priced)[number] | null>((cheapest, t) => (cheapest == null || cost(t) < cost(cheapest) ? t : cheapest), null);
      if (best) return { process: cut.process, lines: best.lines, cost: cost(best), machineClass: best.machineClass, machineName: best.machineName, unavailable: null, warnings: best.warnings };
      const reasons = [...new Set(tried.flatMap((t) => ('why' in t ? [t.why] : [])))];
      return { process: cut.process, lines: [], cost: null, machineClass: null, machineName: null, unavailable: reasons.join('; '), warnings: [] };
    }));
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
    /** The material the part's stock is priced from (stockMachiningRoutes). */
    stockMaterial: StockRouteMaterial,
    surfaceTreatmentDbRate?: SurfaceTreatmentDbRate | null,
    deburrLinearSpeedMmPerSec?: number | null,
    cylindricalGrindingParams?: {
      workSpeedMMin: number; roughInfeedMm: number; finishInfeedMm: number;
      roughAxialFeedRevMm: number; finishAxialFeedRevMm: number; dataFound: boolean;
    } | null,
    internalGrindingParams?: {
      workSpeedMMin: number; roughInfeedMm: number; finishInfeedMm: number;
      roughAxialFeedRevMm: number; finishAxialFeedRevMm: number; dataFound: boolean;
    } | null,
    jigBoreTable?: any[] | null,
    keywayBroach?: KeywayBroachReference | null,
    wireEdmParams?: { roughFeedRateMmPerMin: number; finishFeedRateMmPerMin: number; dataFound: boolean } | null,
    workbook?: MachiningWorkbookInput | null,
    accessToken: string = '',
    /** turned or mill_turn: the stock is chosen for the part's own family, as on the Cost tab. */
    family: MachiningFamily = 'turned',
    /** What the part's workholding is chosen from and its made items costed with, as the Cost tab's quote has it (machiningWorkholdingInput). */
    workholding: MachiningWorkholdingInput | null = null,
  ): Promise<Omit<RouteComparisonDto, 'recommendedRouteId'>> {
    // The part's stock on every route, as the cost summary prices it: a bar-fed lathe parts the piece off the bar, any other lathe is
    // loaded with a piece cut to length (stockCutOffOf).
    const stock = await this.stockMachiningRoutes(item, fg, family, { location, accessToken, batchSize, ...stockMaterial });
    // The feature plan the cost summary prices (machiningFeaturePlan): the keyways broached, the slots wire cut, the keyways and slots a
    // lathe mills, and what the part needs a live tool for.
    const featurePlan = await this.machiningFeaturePlan(item, fg, grade, accessToken, stock.asSuppliedFaceIds);
    // Fix 1: turned parts also use feature recognizer hole count
    const turnedCncSummary = machiningFeatureCounts(fg?.machining_features);
    const holeCount = turnedCncSummary !== null
      ? turnedCncSummary.drilledHoles
      : (summary.holeCount ?? item.holeCount ?? 0) as number;
    const maxLength = ((item as any).maxLength ?? 0) as number;
    const maxWidth  = ((item as any).maxWidth  ?? 0) as number;
    const maxHeight = ((item as any).maxHeight ?? 0) as number;
    const finishedWeightKg = ((item as any).weight ?? 0) as number;

    // What the tolerance engine decided of the part's features, read once: it prices their finer operations and, having judged the finish, stands in for the engine's own trigger.
    const toleranceNeed = await this.featureToleranceService.getMachiningNeed(item.id, accessToken, undefined, family);
    const baseInput: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'> = {
      // The lathe programs time the cutting, on each route's own lathe (latheCamTimeFor below).
      camOnly: millingTimedByCam(item),
      volume:               (item.volume ?? 0) as number,
      surfaceArea:          (item.surfaceArea ?? 0) as number,
      maxLength, maxWidth, maxHeight,
      holeCount,
      holeGroups:           this.resolveMachiningHoleGroups(fg, summary),
      sharpEdgeLengthMm:    (fg?.machining_features?.edges?.sharp_edge_length_mm ?? null) as number | null,
      sharpEdgeFaceIds:     (fg?.machining_features?.edges?.sharp_edge_face_ids ?? null) as number[] | null,
      pocketCount:          0,
      materialGrade:        grade,
      materialCostPerKg,
      materialDensityKgM3,
      materialSource,
      // The cost summary's threads and knurls (resolveTurnedThreading): must match line for line.
      ...this.resolveTurnedThreading(item, fg),
      tightestToleranceMm:  ((item as any).tightestToleranceMm ?? null) as number | null,
      gdtFeatureCount:      resolveGdtCallouts(fg, item.drawingIntelligence).length,
      batchSize,
      family:               'turned',
      toothForms:           this.resolveToothForms(fg),
      hobRate:              mhrRates.hobMachine,
      hobbing:              await this.machiningLookup.getHobbingReference(),
      ...(await this.gearInputs(item, mhrRates)),
      turnedGeometry:       this.resolveTurnedGeometry(fg, { length: maxLength, width: maxWidth, height: maxHeight }),
      partoffTable:         await this.machiningLookup.getPartoffTable(),
      finishedWeightKg,
      // Same preference as getCostSummary — must match line for line.
      deburrRate:           preferRealRate(mhrRates.manualDeburr, mhrRates.deburring),
      inspectionRate:       preferRealRate(mhrRates.machiningInspection, mhrRates.inspection), xrfRate: mhrRates.xrf,
      surfaceTreatment:     null,
      surfaceTreatmentDbRate: surfaceTreatmentDbRate ?? null,
      inspectedFeatures:    inspectedOccurrences(fg?.feature_graph_v2?.features as any),
      location,
      deburrLinearSpeedMmPerSec: deburrLinearSpeedMmPerSec ?? null,
      deburrMatch: (await this.machiningLookup.getDeburrParams(detectMaterialClass(grade))).match ?? null,
      machiningCalculators: await this.resolveMachiningCalculators(accessToken, id),
      workholderTable: await this.machiningLookup.getWorkholderTable(),
      workholding,
      // Same real Ra signal + real grinding physics getCostSummary resolves
      // — must match line for line.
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
      surfaceGrindingParams: await this.machiningLookup.getSurfaceGrindingParams(detectMaterialClass(grade)),
      surfaceGrindingRate: mhrRates.surfaceGrinder,
      ...(await this.polygonInputs(item, fg)),
      latheMilling: featurePlan.latheMilling,
      // Read by a mill only: the mill that follows a lathe with no live tool is priced on them as the Cost tab prices it (turnedWithMill).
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
      workbook: workbook ?? null,
    };

    // Discovered from the database, not a fixed 3-member array — see machine-discovery.service.ts: the location's turning machines,
    // each at the rate the cost summary prices it at (primaryMachiningRates).
    const primaryRateByClass = this.primaryMachiningRates(mhrRates);
    const discoveredTurnedClasses = await this.machineDiscoveryService.getEligibleClasses(
      'primary_turning', location, accessToken,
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

    const finer = await this.finerOperations({ id: item.id, accessToken, family, grade, mhrRates, batchSize, routeClasses: machineClasses, need: toleranceNeed });
    // What says of each route's lines how many of their machine's setups their features are reached in (attachLineSetups).
    const lineSetupsCtx = await this.lineSetupsContext(fg);
    // The part's lathe programs time its lathe lines on each route's own lathe (latheCamTimeFor), as in the cost summary.
    // The mills the work off the turning axis can go to, after a lathe with no live tool (turnedWithMill): timed with the lathes.
    const needsLiveTool = featurePlan.liveTool.holes.length > 0 || featurePlan.liveTool.milled.length > 0;
    const millsAfter = needsLiveTool ? await this.millsAfterALathe(location, accessToken, primaryRateByClass, { maxLength, maxWidth, maxHeight, finishedWeightKg }) : [];
    const millPartSetup = millsAfter.length > 0 ? await this.partSetupInput(null) : null;
    const latheCams = await this.latheCamTimeFor(item.id, accessToken, [...machineClasses.map((mc) => primaryRateByClass.get(mc)!), ...millsAfter.map((m) => m.rate)]);
    const routes: RouteResultDto[] = machineClasses.map((mc) => {
      const routeRate = primaryRateByClass.get(mc)!;
      const cutOff = stockCutOffOf(mc);
      const routeInput: MachiningCostInput = {
        ...baseInput, ...stock.input(cutOff), mhrRate: routeRate, tappingRate: this.rates.inheritCncTappingRate(mhrRates.tapping, routeRate), latheCam: latheCams.on(routeRate),
      };
      const routeCandidate = routeRate.selection?.balanced?.candidate;
      // The lathe's envelope, and the live tool the part's cross and off-axis holes, keyways and slots need: the check the cost summary makes.
      const capability = checkLatheCapability(
        mc,
        { maxLength, maxWidth, maxHeight, weightKg: finishedWeightKg, liveTool: featurePlan.liveTool },
        { name: routeRate.machineName ?? this.humanizeMachineClass(mc), capability: routeCandidate?.capability, capabilitySource: routeCandidate?.capabilitySource },
      );
      // A lathe with no live tool leaves the work off its axis to a mill: one route of the two machines, recommended once it is verified.
      const withMill = !capability.hasTheLiveTool && millPartSetup ? this.turnedWithMill({
        cls: mc, rate: routeRate, input: routeInput, mills: millsAfter, camOf: latheCams.onTwo, tapping: mhrRates.tapping, partSetup: millPartSetup, liveTool: featurePlan.liveTool,
        withStock: (quote) => stock.apply(quote, cutOff), latheHolds: capability.holdsThePart && hasMachineRate(routeRate), finer,
      }) : null;
      const verified = withMill !== null && withMill.findings.length === 0;
      const cost = withMill?.cost ?? withFinerOperations(stock.apply(computeTurningCostSummary(routeInput, mc), cutOff), finer.price?.(routeRate), mc);
      // With that mill the route makes the whole part: what the lathe cannot make is said as where it is made, and what is left to
      // review of the pair leads the route's reasons.
      const madeBy = withMill
        ? [
          ...(verified ? [] : [reviewSentence(withMill.findings)]),
          this.offAxisOnAMill(mc, withMill.mill, featurePlan.liveTool),
          ...capability.machineCapabilityWarnings.filter((w) => !capability.liveToolWarnings.includes(w)),
        ]
        : capability.machineCapabilityWarnings;
      // A class with no machine rate on file is priced at 0 per hour: never a route the part can be quoted on (hasMachineRate).
      const capabilityWarnings = hasMachineRate(routeRate) ? madeBy
        : [...madeBy, `HR Rates has no ${this.humanizeMachineClass(mc)} machine with a rate for ${location}.`];
      // Judged on the same facts as the Cost tab's candidate on this machine (machiningRouteStanding).
      const standing = machiningRouteStanding(mc, cost, (withMill ? capability.holdsThePart : capability.overallCapable) && hasMachineRate(routeRate));
      const routeSetups = cost.setupCount ?? 1;
      // Each machine's setups for the part (a lathe's chuckings, a mill's clampings), and of each line how many of them its own features are reached in.
      const setupsByMachine = cost.setupsByMachine ?? [{ machineClass: mc as string, label: this.humanizeMachineClass(mc), setups: routeSetups }];
      this.attachLineSetups(cost.processLines, lineSetupsCtx, setupsByMachine);
      return {
        routeId: mc as unknown as RouteId,
        // A route of two machines is named by both: the lathe that turns the part and the mill that follows it.
        routeLabel: withMill ? `${this.humanizeMachineClass(mc)} + ${this.humanizeMachineClass(withMill.mill)}` : this.humanizeMachineClass(mc),
        processFamily: 'cutting',
        toolingVolumeNote: null,
        autoRoutable: !withMill || verified, // a pair of machines not yet verified is the engineer's choice only
        processLines: cost.processLines,
        materialCost: cost.materialCost,
        abrasiveCost: 0,
        totalProcessCost: cost.totalProcessCost,
        isFeasible: standing.isFeasible,
        dataComplete: standing.dataComplete,
        dataGaps: standing.dataGaps,
        totalCost: cost.totalCost,
        cycleTimes: {
          cuttingMin:    cost.cycleTimes.laserMin,
          pressBrakeMin: cost.cycleTimes.pressBrakeMin,
          tappingMin:    cost.cycleTimes.tappingMin,
          deburrMin:     cost.cycleTimes.deburrMin,
          totalMin:      cost.cycleTimes.totalMin,
        },
        badges: { lowestCost: false, fastest: false, bestQuality: false },
        capability: {
          cuttingCapable:    withMill ? capability.holdsThePart : capability.overallCapable,
          pressBrakeCapable: true,
          overallCapable:    standing.capability.overallCapable,
          confidence:        standing.capability.overallCapable ? 'high' : 'low',
          estimatedTonnage:  null,
          reasonCodes:       [],
          warnings:          capabilityWarnings,
        },
        warnings: cost.warnings,
        ratesSource: cost.ratesSource,
        sustainability: cost.sustainability
          ? {
              totalCo2Kg:            cost.sustainability.totalCo2Kg,
              totalProcessEnergyKwh: cost.sustainability.totalProcessEnergyKwh,
              wasteCostInr:          cost.sustainability.wasteCostInr,
              sustainabilityScore:   cost.sustainability.sustainabilityScore,
            }
          : undefined,
        setupCount:                routeSetups,
        setupsByMachine,
        machineCapabilityWarnings: capabilityWarnings,
        routeComplexityScore:      computeRouteComplexityScore(
          holeCount, 0, threadCount, routeSetups, baseInput.gdtFeatureCount,
        ),
      };
    });
    // The mills of the location, when the catalog says they cannot make this turned part: listed with the operations they lack.
    routes.push(...await this.machinesThatCannotMake('primary_milling', fg, location, accessToken, routes[0]?.ratesSource ?? RATES_SOURCE_LABEL));
    routes.push(...await this.routerRoutes(fg, location, accessToken, routes[0]?.ratesSource ?? RATES_SOURCE_LABEL));

    // Badges. Lowest cost is COMPUTED from route totals — a 2-axis lathe with a
    // per-part rechuck penalty is often costlier than live tooling, so the old
    // hardcoded "lathe = cheapest" badge could contradict the numbers next to it.
    // It names the route the comparison recommends (badgeLowestCost), which is the route getCostSummary quotes.
    BomItemCostingService.badgeLowestCost(routes);
    BomItemCostingService.badgeFastestAndBestQuality(routes);

    const barWeightKg = (routes[0]?.materialCost ?? 0) / Math.max(materialCostPerKg, 1);
    const drawingCadConsistency = this.buildDrawingCadConsistency({
      item, fg, family: 'turned', geoBendCount: 0, drawingBendCount: null,
    });
    return {
      bomItemId: id, batchSize,
      materialCost: routes[0]?.materialCost ?? 0,
      materialGrade: grade ?? 'Unknown',
      grossWeightKg: Math.round(barWeightKg * 1000) / 1000,
      materialCostPerKg, materialSource,
      routes, comparisonWarnings, drawingCadConsistency,
      currency: locInfo.code,
      currencySymbol: locInfo.symbol,
    };
  }

  // Resolves a consumable price from the consumable_prices DB table (migration 362):
  // the location's own row, else the table's '__default__' row. The table stores
  // USD; the result is converted into `currencyCode` (the caller's costing
  // currency) via the caller's RateSnapshot — never a hardcoded pivot, never a
  // guessed location. Returns null when no row exists, so the caller can say the
  // price is unknown instead of pricing the consumable at 0. A failed query or a
  // missing FX rate throws: those are errors, not "no price on file".
  /**
   * A sheet-metal part's scrap recovery price per kg in the quote's currency: 30% of the grade's cost_india, which is not on the
   * resolved material (resolveMaterialForFamily). The column holds USD per kg (material-location-price.ts): read as the quote's
   * currency it made an India part's scrap credit about 94 times too small. 0 (no credit) when the grade has no such price or the read
   * fails: the credit only lowers the material cost.
   */
  private async sheetScrapPricePerKg(grade: string | null, currencyCode: string, rates: RateSnapshot): Promise<number> {
    try {
      const adminDb = this.databaseService.getUserClient();
      const g = (grade ?? '').trim();
      if (!g) return 0;
      let { data: rmRow } = await adminDb.from('raw_materials').select('cost_india').ilike('grade', g).limit(1);
      if (!rmRow?.length) ({ data: rmRow } = await adminDb.from('raw_materials').select('cost_india').ilike('name', g).limit(1));
      return (rawMaterialPricePerKg(rmRow?.[0]?.cost_india, currencyCode, rates) ?? 0) * 0.30;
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
        throw new InternalServerErrorException(`consumable_prices lookup failed for ${consumableType} at ${loc}: ${error.message}`);
      }
      if (data?.price_per_unit != null) return Number(data.price_per_unit) * rates.convertStrict('USD', currencyCode);
    }
    return null;
  }

  /** A waterjet nozzle's wear an hour in the quote's currency: the reference data states a nozzle's cost in USD, as it does a consumable's price. */
  private async waterjetNozzleRate(currencyCode: string, rates: RateSnapshot): Promise<{ costPerHr: number; dataFound: boolean }> {
    const usd = await this.smLookup.getWaterjetNozzleCostPerHr();
    return usd.dataFound ? { ...usd, costPerHr: usd.costPerHr * rates.convertStrict('USD', currencyCode) } : usd;
  }

  // Evaluates one or more `calculated`-type fields on a real DB calculator
  // (e.g. "Sheet Metal - Laser Cutting Manufacturing") using the SAME shared
  // mathjs evaluator the interactive "Edit Process Cost" calculator dialog
  // runs (calculators/calculator-formula-evaluator.ts), seeded with already-
  // resolved real CAD/DB-lookup values — never re-implemented as a second,
  // hardcoded formula in cost-engine.ts. Returns undefined (not a fallback
  // number) for any target field that failed to evaluate to a finite number,
  // so the caller's own last-resort inline formula can take over exactly as
  // it did before this calculator-driven path existed.
  private async evaluateCalculatorFields(
    accessToken: string,
    calculatorId: string,
    seedScope: Record<string, number | string>,
    targetFieldNames: string[],
    // Per-field provenance labels ("CAD feature extraction — total cut path
    // length", "sm_lookup_laser_cut — ...") for the fields present in
    // seedScope — real audit-trail text, the same "Why:" reasoning already
    // shown in the interactive calculator dialog, not fabricated for display.
    seedProvenance: Record<string, string> = {},
    // Only consumed by the sheet-metal net/gross-usage physics_keys below
    // (they need the bound BOM item's stored CAD outline/cache, which isn't
    // a value a calculator form can hold as a scalar input) -- every other
    // physics_key/formula calculator ignores this.
    ctx?: { itemId?: string; userId?: string },
    // Per seeded field, where its value was read, structured (SourceRef): the calculator dialog's eye opens it. A field measured on CAD
    // needs none here: its ref comes from its evidence key (sourceRefOfSeed).
    seedRefs: Record<string, SourceRef> = {},
  ): Promise<{ values: Record<string, number | undefined>; trace: CalculationTraceStep[]; gapReasonOverride?: string }> {
    const emptyValues = Object.fromEntries(targetFieldNames.map((n) => [n, undefined])) as Record<string, number | undefined>;
    try {
      // Both come from the one shared catalog fetch. calculatorId always comes
      // from that same catalog (resolvePhysicsQuantity is the only caller), so
      // the field rows for it are guaranteed present.
      const catalog = await this.loadCalculatorCatalog(accessToken);
      const calcFields = catalog.fields.filter((f: any) => f.calculator_id === calculatorId);
      const calcRow = catalog.calculators.find((c: any) => c.id === calculatorId);
      if (catalog.mappingsError || !calcFields.length) return { values: emptyValues, trace: [] };

      // Physics-backed calculator (migration 056): a real TypeScript function
      // (physics-registry.ts) — the exact same one calculators.service.ts's
      // execute() dispatches to for the interactive popup — computes the
      // results directly. This is NOT optional/equivalent to evaluating the
      // calculator's own stored default_value formula strings below: those
      // strings are left in the DB purely as "Why: {formula}" caption text
      // (migration 056's own comment) and can genuinely omit real physics
      // terms the TS function includes (e.g. Tapping's approach/retract/
      // tool-change/unload overhead) — using them here instead of the real
      // function would silently regress accuracy relative to cost-engine.ts's
      // own pre-migration numbers, not just duplicate them.
      const physicsKey = (calcRow as any)?.physics_key as string | null | undefined;
      // Sheet-metal net/gross material usage: dispatched here, BEFORE the
      // generic PHYSICS_REGISTRY lookup, because their implementation needs
      // async DB access (the bound BOM item's stored CAD outline/cache) --
      // PHYSICS_REGISTRY's contract (tapping/deburring) is plain sync math
      // with no I/O, so these two can't live there. Both calculators'
      // physics_key values route through this same branch as
      // CalculatorsServiceV2.execute() (the interactive dialog), so the two
      // paths can never drift from each other.
      let gapReasonOverride: string | undefined;
      let scope: Record<string, any>;
      // true for every path that returns a flat object keyed by the exact
      // calculator_fields.field_name strings (all three physics paths);
      // false only for the string-formula evaluator, whose scope is keyed
      // by normalizeFieldName() instead.
      let usesExactFieldNames = true;
      if (physicsKey === 'sheet_metal_net_usage') {
        scope = resolveNetUsagePhysics(seedScope);
      } else if (physicsKey === 'sheet_metal_gross_usage_nesting') {
        const raw = await this.nesting.resolveGrossUsageForCalculator(seedScope, {
          itemId: ctx?.itemId, userId: ctx?.userId ?? '', accessToken,
        });
        const { _gapReason, _internalReason, ...rest } = raw;
        gapReasonOverride = _gapReason as string | undefined;
        scope = rest;
      } else {
        const physicsFn = physicsKey ? PHYSICS_REGISTRY[physicsKey] : undefined;
        if (physicsFn) {
          const { _warnings, ...rawResults } = physicsFn(seedScope) as Record<string, any>;
          scope = rawResults;
        } else {
          usesExactFieldNames = false;
          scope = evaluateCalculatorFormulas(calcFields as CalculatorFieldRow[], [], seedScope).scope;
        }
      }

      const values: Record<string, number | undefined> = { ...emptyValues };
      for (const name of targetFieldNames) {
        const val = usesExactFieldNames ? scope[name] : scope[normalizeFieldName(name)];
        values[name] = typeof val === 'number' && Number.isFinite(val) ? val : undefined;
      }

      // Full audit trail: every real input actually used, then every
      // calculated field in evaluation order with its real DB formula string
      // (still shown as documentation even when physics-backed — see comment
      // above).
      const trace: CalculationTraceStep[] = [];
      // The calculator with where each default comes from, for an input that takes its default.
      const defaultDef = { name: String((calcRow as any)?.name ?? 'The calculator'), fields: (calcFields as any[]).map((cf) => ({ ...cf, note: fieldSourceNote(cf) })) };
      for (const f of calcFields as any[]) {
        const val = usesExactFieldNames ? scope[f.field_name] : scope[normalizeFieldName(f.field_name)];
        if (f.field_type !== 'calculated') {
          const hasSeed = seedScope[f.field_name] !== undefined;
          const hasDefault = f.default_value !== undefined && f.default_value !== null && f.default_value !== '';
          if (!hasSeed && !hasDefault) continue; // genuinely unset — omit, don't fabricate
          const evidence = cadEvidenceKey(f.field_name, seedProvenance[f.field_name]);
          // A seeded value opens where it was read; a calculator default opens the calculator's table of defaults, with where each comes from
          // (calculator_fields.input_config's source note, when the row states one).
          const ref = hasSeed ? sourceRefOfSeed(seedRefs[f.field_name], evidence) : calculatorFieldRef(defaultDef, f.field_name);
          trace.push({
            fieldName: f.field_name,
            displayLabel: f.display_label ?? f.field_name,
            kind: 'input',
            value: hasSeed ? (seedScope[f.field_name] as any) : (typeof val === 'number' || typeof val === 'string' ? val : (val ?? f.default_value)),
            unit: f.unit ?? null,
            source: seedProvenance[f.field_name] ?? (hasSeed ? 'Provided value' : calculatorDefaultSource(defaultDef.name, fieldSourceNote(f))),
            ...(evidence ? { evidence } : {}),
            ...(ref ? { ref } : {}),
          });
        } else {
          if (val === undefined || (val && typeof val === 'object' && 'error' in val)) continue; // unresolved — omit, don't fabricate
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

  /**
   * Manufacturing Physics Calculator — the single, generalized entry point
   * every physics quantity (cycle time, tonnage, force, ...) for every
   * process must resolve through. Wraps the existing, already-generic
   * evaluateCalculatorFields() (reused as-is — this method does not
   * reimplement formula evaluation) with three things that method didn't
   * have: (1) dynamic calculator resolution via process_calculator_mappings
   * instead of a hardcoded literal UUID at each call site, (2) calculator
   * versioning (migration 428), (3) real, structured gap reporting
   * (LookupGap/UnsupportedOperationGap) instead of a silently-undefined
   * value the caller then papers over with its own hardcoded fallback.
   *
   * Every caller — cost-engine.ts's per-process blocks (via this service),
   * getRouteComparison's route assembly, apply-route's persistence, the AI
   * planner's resolver.service.ts — must call this instead of computing a
   * physics quantity itself. No process is allowed to write cycle_time (or
   * any other physics quantity) directly.
   */
  // One-line, ready-to-display message for a PhysicsGap — used to populate
  // ManufacturingPhysicsResult.warnings so callers aren't each re-deriving
  // the same missing_lookup/unsupported_operation formatting. Callers that
  // want more specific wording (e.g. "for this material/thickness/power")
  // may still build their own string from `gap` directly — this is a
  // reasonable default, not the only allowed message.
  private physicsGapToWarning(process: string, gap: PhysicsGap): string {
    return gap.gapType === 'missing_lookup'
      ? `${process} cycle time unavailable — ${gap.requiredAction}`
      : `${process} cycle time unavailable — ${gap.reason}`;
  }

  // ConfidenceLevel inference (see its own doc comment, cost-breakdown.dto.ts):
  // a gap means nothing real resolved at all -> 'unsupported'. Otherwise,
  // scans each input step's disclosed source text for the same wording this
  // codebase already uses everywhere it discloses a standard/assumption
  // rather than a real measurement or exact lookup hit (e.g. "Assumed depth",
  // "Standard HSS drilling feed", "no real angle extracted") — if any input
  // reads that way, the result is real but not exact for this specific part
  // ('derived'); otherwise every input was a real CAD/BOM value or an exact
  // lookup hit ('verified'). Inferred from the trace itself, not a separate
  // flag a caller sets by hand, so it can't drift out of sync with what the
  // trace actually shows.
  private deriveConfidence(inputs: CalculationTraceStep[], gap: PhysicsGap | null): ConfidenceLevel {
    if (gap) return 'unsupported';
    const derivedMarkers = ['assum', 'standard', 'fallback', 'disclosed', 'approxim', 'not yet extracted', 'not extracted', 'no real', 'interpolat', 'extrapolat', 'rounded from', 'estimat'];
    const isDerived = inputs.some((step) => {
      const src = (step.source ?? '').toLowerCase();
      return derivedMarkers.some((m) => src.includes(m));
    });
    return isDerived ? 'derived' : 'verified';
  }

  // Folds a per-group ConfidenceLevel into a running aggregate for
  // multi-group resolutions (Tapping/Counterboring/Countersinking/PEM/
  // Reaming, one calculator call per real diameter/size group) — the
  // aggregate is only as trustworthy as its LEAST-trustworthy group
  // ('unsupported' beats 'derived' beats 'verified').
  private combineConfidence(a: ConfidenceLevel, b: ConfidenceLevel): ConfidenceLevel {
    const rank: Record<ConfidenceLevel, number> = { verified: 0, derived: 1, unsupported: 2 };
    return rank[b] > rank[a] ? b : a;
  }

  // ResolutionStatus inference (see its own doc comment, cost-breakdown.dto.ts)
  // — a gap maps 1:1 onto its own gapType (LookupGap/UnsupportedOperationGap
  // already use the same two literal strings this type does). Otherwise,
  // scans the same disclosed input-source text deriveConfidence reads for a
  // caller-disclosed "nearest match" substitution — dormant until a caller's
  // seedProvenance actually discloses one (none do yet; every current
  // lookup-sourced seed field is either an exact hit or reports its own real
  // gap), same convention as deriveConfidence's own marker scan.
  private deriveResolutionStatus(inputs: CalculationTraceStep[], gap: PhysicsGap | null): ResolutionStatus {
    if (gap) return gap.gapType;
    const nearestMarkers = ['nearest match', 'nearest-match', 'nearest neighbor', 'interpolat', 'extrapolat'];
    const isNearest = inputs.some((step) => {
      const src = (step.source ?? '').toLowerCase();
      return nearestMarkers.some((m) => src.includes(m));
    });
    return isNearest ? 'nearest_match' : 'resolved';
  }

  // Folds a per-group ResolutionStatus into a running aggregate, same
  // worst-wins pattern as combineConfidence — 'invalid_input' outranks both
  // gap types, which outrank 'nearest_match', which outranks 'resolved'.
  private combineResolutionStatus(a: ResolutionStatus, b: ResolutionStatus): ResolutionStatus {
    const rank: Record<ResolutionStatus, number> = {
      resolved: 0, nearest_match: 1, missing_lookup: 2, unsupported_operation: 3, invalid_input: 4,
    };
    return rank[b] > rank[a] ? b : a;
  }

  // The "not attempted" ManufacturingPhysicsResult — for call sites that
  // skip resolvePhysicsQuantity entirely because the feature isn't present
  // on this part at all (e.g. zero cut length, zero bend count). Never a
  // gap (a gap means the calculator was asked and couldn't resolve; here it
  // was never asked), so downstream cost-engine.ts blocks correctly stay
  // silent rather than warning about a process that doesn't apply.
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
      // Field name -> real sm_lookup_* table name, for input fields whose
      // value could be missing because a specific lookup had no matching
      // row. Used to build a real, specific LookupGap (not a generic
      // "something failed") when a target field can't resolve. Caller
      // supplies this because it already knows which of its seed values are
      // lookup-sourced vs. plain CAD/BOM data — this method has no other way
      // to distinguish the two.
      lookupTableByField?: Record<string, string>;
      // Field name -> the REAL, structured LookupResolution the caller's own
      // lookup service call already produced (table/policy/queryParams/
      // matchedRow/nearestRows — see its own doc comment). Supplied by
      // callers whose underlying SheetMetalLookupService method has been
      // upgraded to return one (getManualStrokeTime today). When a field in
      // lookupTableByField has no entry here, the gap falls back to a
      // minimal resolution (table name only, no query detail) rather than
      // failing — a caller not yet upgraded still gets a real gap, just a
      // less detailed one.
      lookupResolutions?: Record<string, LookupResolution>;
      // Field name -> where its value was read, structured (SourceRef): the lookup-table row, the variable, the material record, ... The
      // calculator dialog's eye opens it. A CAD-measured field gets its ref from its evidence key without being listed here.
      seedRefs?: Record<string, SourceRef>;
      // Disambiguates machine classes that host MULTIPLE distinct
      // operations with their own calculators — e.g. 'drill_press' covers
      // Counterboring, Countersinking, and Reaming, each a different real
      // calculator. Without this, the machine-class-only lookup below would
      // pick whichever of those rows happens to have the lowest
      // display_order, silently running the wrong process's calculator.
      // Omitted for machine classes with only one calculator-bearing
      // operation (fiber_laser, press_brake, tapping, deburring today).
      operation?: string;
      // Only consumed by the sheet-metal net/gross-usage machine classes
      // (their physics_key implementation needs the bound BOM item's stored
      // CAD outline/cache) -- every other machine class ignores it.
      itemId?: string;
      userId?: string;
    },
  ): Promise<ManufacturingPhysicsResult> {
    const emptyOutputs = Object.fromEntries(params.targetFieldNames.map((n) => [n, undefined])) as Record<string, number | undefined>;
    const lookupTableByField = params.lookupTableByField ?? {};
    const empty = (gap: PhysicsGap | null, calculatorId: string | null = null, calculatorVersion: number | null = null): ManufacturingPhysicsResult => ({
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

    // A provided numeric input that isn't a finite number (NaN/Infinity) is
    // never a real physical value — checked before even resolving the
    // calculator, since garbage in would otherwise silently propagate through
    // the formula evaluator as a "resolved" NaN/Infinity result (see the
    // matching output-side check below).
    const invalidSeedFields = Object.entries(params.seedScope)
      .filter(([, v]) => typeof v === 'number' && !Number.isFinite(v))
      .map(([k]) => k);
    if (invalidSeedFields.length > 0) {
      return {
        calculatorId: null, calculatorVersion: null, formulaVersion: null,
        inputs: [], lookupTrace: [], formulas: [], intermediateResults: {},
        outputs: emptyOutputs,
        warnings: [`${params.process} result unavailable — invalid input value(s): ${invalidSeedFields.join(', ')} (not a finite number).`],
        provenance: {}, trace: [], gap: null,
        confidence: 'unsupported',
        resolutionStatus: 'invalid_input',
      };
    }

    // ── Resolve the calculator via the registry (rule 2) — never a hardcoded
    // literal UUID at the call site. One representative active row per
    // machine class (+ operation, when given — see doc comment), lowest
    // display_order, same convention as resolveProcessIdentities.
    // Resolved from the one shared catalog fetch. Same selection as the
    // previous per-class query: active rows for this machine class that carry
    // a calculator, narrowed by operation when one was given, lowest
    // display_order first (the catalog is fetched pre-sorted).
    const catalog = await this.loadCalculatorCatalog(accessToken);
    const calculatorId = catalog.mappings.find((row: any) =>
      row.machine_class === params.machineClass
      && row.calculator_id != null
      && (!params.operation || row.operation === params.operation),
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

    const { values, trace: rawTrace, gapReasonOverride } = await this.evaluateCalculatorFields(
      accessToken, calculatorId, params.seedScope, params.targetFieldNames, params.seedProvenance,
      { itemId: params.itemId, userId: params.userId },
      params.seedRefs,
    );

    // Tag each step physics/lookup (rule 3): a 'calculated' step is a
    // physics formula by construction in this architecture (lookup-sourced
    // values are always fed in as inputs, never as formula fields
    // themselves). An 'input' step is 'lookup' when the caller told us it
    // came from a named sm_lookup_* table; otherwise it's plain CAD/BOM data
    // (left untagged — neither a physics formula nor a DB lookup).
    const trace: CalculationTraceStep[] = rawTrace.map((step) => ({
      ...step,
      stepType: step.kind === 'calculated' ? 'physics' : (lookupTableByField[step.fieldName] ? 'lookup' : undefined),
    }));

    // Standardized views over the same trace (ManufacturingPhysicsResult) —
    // sliced once here so every caller gets them for free instead of
    // filtering `trace` itself.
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
    // A resolved-looking value that's actually NaN/Infinity (e.g. a
    // divide-by-zero inside the calculator's own formula, such as a zero
    // 'Shoulder Width') is not a real result — it's an invalid computation,
    // not a missing lookup row, so it gets its own status rather than being
    // reported as 'resolved' just because it isn't `undefined`.
    const invalidOutputFields = unresolved.length === 0
      ? params.targetFieldNames.filter((n) => typeof values[n] === 'number' && !Number.isFinite(values[n] as number))
      : [];
    if (unresolved.length === 0 && invalidOutputFields.length === 0) {
      return {
        calculatorId, calculatorVersion, formulaVersion: calculatorVersion,
        inputs, lookupTrace, formulas, intermediateResults,
        outputs: values, warnings: [], provenance, trace, gap: null,
        confidence: this.deriveConfidence(inputs, null),
        resolutionStatus: this.deriveResolutionStatus(inputs, null),
      };
    }
    if (invalidOutputFields.length > 0) {
      return {
        calculatorId, calculatorVersion, formulaVersion: calculatorVersion,
        inputs, lookupTrace, formulas, intermediateResults,
        outputs: values,
        warnings: [`${params.process} result unavailable — ${invalidOutputFields.join(', ')} computed to a non-finite value (NaN/Infinity), likely a divide-by-zero in the calculator's formula — check its inputs, not a missing lookup row.`],
        provenance, trace, gap: null,
        confidence: 'unsupported',
        resolutionStatus: 'invalid_input',
      };
    }

    // Something didn't resolve — find which lookup-sourced input the caller
    // omitted (it omits rather than passes undefined specifically so this
    // detection works, see the two call sites' own comments) and build a
    // real, specific LookupGap. If nothing lookup-sourced is missing, this is
    // a genuine formula/configuration problem, not a data gap — report it as
    // unsupported rather than silently returning undefined with no reason.
    const missingLookupField = Object.keys(lookupTableByField).find(
      (fieldName) => params.seedScope[fieldName] === undefined,
    );
    let gap: PhysicsGap;
    if (missingLookupField) {
      const table = lookupTableByField[missingLookupField]!;
      // Real, structured resolution when the caller's own lookup service
      // call already produced one (see lookupResolutions's own doc
      // comment); a minimal, honest fallback (table name only, no query
      // detail) when it hasn't been upgraded yet — never a fabricated query.
      const lookupResolution: LookupResolution = params.lookupResolutions?.[missingLookupField] ?? {
        table,
        // Real, table-specific classification (lookup_table_policy,
        // migration 427) rather than an unconditional literal — this is the
        // generic fallback shared by every process's resolvePhysicsQuantity
        // call, so it's the one place a wrong hardcoded policy label would
        // have been wrong for every table, not just one.
        policy: await this.smLookup.resolveLookupPolicy(table, 'EXACT_MATCH'),
        queryParams: [],
        matchedRow: null,
        nearestRows: [],
      };
      // Every OTHER real input the calculator used — confirmed present, so
      // a reader can see at a glance these are NOT the problem (the actual
      // bug this replaced: dumping every resolved seedScope value as if it
      // were part of the gap).
      const inputValidation: ValidatedInput[] = Object.entries(params.seedScope)
        .filter(([fieldName]) => fieldName !== missingLookupField)
        .map(([fieldName, value]) => ({
          fieldName,
          value,
          source: params.seedProvenance?.[fieldName] ?? 'Provided value',
        }));
      const queryDescription = lookupResolution.queryParams.length > 0
        ? lookupResolution.queryParams.map((p) => `${p.column}=${p.value}${p.unit ?? ''}`).join(', ')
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
        // gapReasonOverride: the sheet-metal net/gross-usage physics_keys
        // supply their own exact, user-facing reason (e.g. "Unable to
        // calculate true-shape gross usage — verified flat pattern
        // required") instead of this generic template -- every other
        // machine class is unaffected (evaluateCalculatorFields only sets
        // this for those two physics_keys).
        reason: gapReasonOverride ?? `Calculator '${calculatorId}' (v${calculatorVersion}) did not resolve ${unresolved.join(', ')} from the given inputs — check the calculator's formula/fields, not a missing lookup row.`,
      };
    }
    this.recordLookupCoverageGap(gap);
    return {
      calculatorId, calculatorVersion, formulaVersion: calculatorVersion,
      inputs, lookupTrace, formulas, intermediateResults,
      outputs: values, warnings: [this.physicsGapToWarning(params.process, gap)], provenance, trace, gap,
      confidence: this.deriveConfidence(inputs, gap),
      resolutionStatus: this.deriveResolutionStatus(inputs, gap),
    };
  }

  // Reports a lookup / capability gap on the console, once a minute per
  // identical gap (one route comparison resolves the same unresolved lookup many
  // times). Not stored: logs are kept only as errors in the error log file, never
  // in the database (2026-10-27) -- the gap itself is already on the quote as a
  // warning. lookup_coverage_gaps (migration 429) had no reader and is no longer
  // written.
  private readonly recentCoverageGaps = new RecentKeys(60_000, 500);

  private recordLookupCoverageGap(gap: PhysicsGap): void {
    const gapKey = JSON.stringify([
      gap.gapType, gap.process, gap.machineClass,
      gap.gapType === 'missing_lookup' ? [gap.lookupResolution.table, gap.lookupResolution.queryParams] : gap.reason,
    ]);
    if (!this.recentCoverageGaps.firstSeen(gapKey)) return;
    const what = gap.gapType === 'missing_lookup' ? `missing lookup ${gap.lookupResolution.table}` : gap.reason;
    this.logger.warn(`coverage gap [${gap.process} / ${gap.machineClass ?? '-'}]: ${what}`);
  }

  /**
   * Tapping cycle time — the real "Machining - Tapping" DB calculator
   * (physics_key='tapping', migration 056 — dispatches to the exact same
   * computeTapPhysics() rigid-tapping physics the interactive popup uses),
   * resolved via resolvePhysicsQuantity so this is the ONE place tapping time
   * gets computed — shared by getCostSummary and getRouteComparison, which
   * previously each called computeTapCycleSec() independently.
   *
   * One calculator call per distinct thread-size group (a tool change is
   * real per group; the calculator's own 'Tool Change Time'/'Time per Use'
   * fields are requested separately, not 'Total Time', specifically so this
   * method can compose toolChangeTime + count*timePerUse per group and add
   * exactly ONE unload allowance for the whole operation — matching the
   * pre-migration aggregation exactly, not double-counting unload per group).
   */
  private async resolveTappingCycleTimeSec(
    accessToken: string,
    threads: Array<{ size: string; count: number; pitchMm?: number; depthMm?: number; occurrences?: readonly FeatureOccurrenceRef[] }>,
    sheetThicknessMm: number,
    materialGrade: string | null,
  ): Promise<{ cycleTimeSec: number | undefined; gap: PhysicsGap | null; calculatorId: string | null; calculatorVersion: number | null; confidence: ConfidenceLevel; resolutionStatus: ResolutionStatus; trace: CalculationTraceStep[] }> {
    if (threads.length === 0) return { cycleTimeSec: undefined, gap: null, calculatorId: null, calculatorVersion: null, confidence: 'unsupported', resolutionStatus: 'unsupported_operation', trace: [] };

    // A sheet is tapped through its thickness; a hole in solid stock, for its thread engagement (tapEngagementDepthMm).
    const fallbackDepthMm = sheetThicknessMm > 0 ? sheetThicknessMm : null;
    let totalSec = 0;
    let anyResolved = false;
    let gap: PhysicsGap | null = null;
    let calculatorId: string | null = null;
    let calculatorVersion: number | null = null;
    let confidence: ConfidenceLevel = 'verified';
    // Two separate accumulators, mirroring `confidence`'s own split: groups
    // that DID resolve fold into `resolutionStatus` (worst-of-the-resolved,
    // same as confidence); groups that didn't fold into `failureStatus`
    // instead, so a run where every group fails still reports WHY (e.g.
    // 'invalid_input') instead of falling through to a generic
    // 'unsupported_operation' just because `gap` stayed null.
    let resolutionStatus: ResolutionStatus = 'resolved';
    let failureStatus: ResolutionStatus | null = null;
    // Each resolved group's calculator run: the line's calculation (groupedRunsTrace).
    const groupTraces: { label: string; trace: CalculationTraceStep[] }[] = [];

    for (const t of threads) {
      const tapInputs = resolveTapPhysicsInputs(t.size, t.pitchMm, t.depthMm, fallbackDepthMm, materialGrade);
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
          'Feed per Rev': t.pitchMm != null
            ? 'CAD/drawing feature extraction — real thread pitch'
            : tapInputs.pitchIsAssumed
              ? `Assumed pitch — M${tapInputs.diameterMm} is not in the ISO 261 coarse series (${tapInputs.pitchMm}mm assumed)`
              : 'Standard ISO 261 coarse pitch for this nominal diameter (no real pitch extracted)',
          'No of Uses': 'CAD/drawing feature extraction — thread count for this size group',
        },
        seedRefs: tappingSeedRefs(t, tapInputs, sheetThicknessMm, fallbackDepthMm),
      });
      calculatorId = tapCalc.calculatorId ?? calculatorId;
      calculatorVersion = tapCalc.calculatorVersion ?? calculatorVersion;
      const timePerUse = tapCalc.outputs['Time per Use'];
      const toolChangeTime = tapCalc.outputs['Tool Change Time'];
      const groupOk = typeof timePerUse === 'number' && Number.isFinite(timePerUse)
        && typeof toolChangeTime === 'number' && Number.isFinite(toolChangeTime);
      if (groupOk) {
        totalSec += toolChangeTime + t.count * timePerUse;
        anyResolved = true;
        groupTraces.push({ label: t.size, trace: tapCalc.trace });
        confidence = this.combineConfidence(confidence, tapCalc.confidence);
        resolutionStatus = this.combineResolutionStatus(resolutionStatus, tapCalc.resolutionStatus);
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
      resolutionStatus: anyResolved ? resolutionStatus : (failureStatus ?? 'unsupported_operation'),
      // The calculation behind the line's cycle: each thread size's run, and the unload once per operation.
      trace: anyResolved ? groupedRunsTrace('Tapping', groupTraces, {
        label: 'Unload Time', sec: TAP_UNLOAD_SEC, source: `Final spindle stop and clear, once per operation. ${TAP_MOTION_SOURCES.unload}`,
        ref: allowanceRef('Unload Time', TAP_UNLOAD_SEC, `TAP_UNLOAD_SEC: the final spindle stop and clear of the tapping cycle, once per operation (default-rates.constants.ts). ${TAP_MOTION_SOURCES.unload}`),
      }, totalSec + TAP_UNLOAD_SEC) : [],
    };
  }

  /**
   * Counterboring/Countersinking cycle time — real rigid-drilling-style
   * physics (Spindle RPM from cutting speed/diameter, machining time from
   * feed rate) via the registered "Sheet Metal - Counterboring"/"Sheet Metal
   * - Countersinking" calculators (migrations 050/051), replacing the flat
   * per-diameter sm_lookup_counterbore/sm_lookup_countersink cycle_time_sec
   * this used to consume directly. `operation` disambiguates 'drill_press',
   * which also hosts Reaming/Drilling/Boring/Gun Drilling with their own
   * calculators — see resolvePhysicsQuantity's own doc comment.
   *
   * One calculator call per distinct diameter group — mirrors
   * resolveTappingCycleTimeSec's aggregation exactly: each group's own tool-
   * change time + per-hole time × count, summed across groups, plus ONE
   * unload allowance for the whole operation.
   */
  /**
   * Resolves the real physics inputs every feature-driven secondary hole
   * operation needs: Counterboring, Countersinking, PEM Insertion and Hole
   * Extrusion (Burring).
   *
   * Moved verbatim out of getCostSummary — not copied. It was the reason the
   * two costing paths could not share a composer: getRouteComparison had no
   * access to these inputs, so its routes silently omitted every operation that
   * depends on them (PEM Insertion most visibly, on a part that genuinely has
   * PEM hardware). Both entry points now call this one method, so neither can
   * resolve a different answer than the other.
   *
   * Resolves nothing on its own: every value comes from the same real CAD
   * feature groups, the same sm_lookup_pem_hardware / sm_lookup_manual_stroke
   * lookups, and the same registered DB calculators as before. Gates, formulas,
   * thresholds and setup constants are untouched. An operation whose feature
   * count is zero produces an empty physics result exactly as it did inline.
   *
   * Warnings are returned rather than pushed into a caller-owned array, so the
   * method has no hidden side effect on the caller's state.
   *
   * The return type is inferred deliberately: every field is the exact result
   * type of the helper that produced it, so it cannot drift from those helpers'
   * signatures the way a hand-written interface would.
   */
  /**
   * Strips every monetary figure from a summary whose scenario has not been
   * applied, leaving the real geometry-derived content intact.
   *
   * Cycle times, machine selection and process identity stay: they come from
   * the drawing and the machine data and are true whether or not anyone has
   * applied a scenario. Costs do not — they describe a quote nobody has
   * committed to — so they are zeroed and `scenarioReady` says why.
   *
   * The costing warnings go with them. Every one of those sentences is a
   * statement ABOUT a cost that was computed: which rate a resource fell back
   * to, which sampling plan was assumed, what a utilisation figure is "already
   * reflected in". Withholding the numbers while keeping the commentary left the
   * screen asserting things about a quote it was simultaneously refusing to
   * show — including "already reflected in the material cost" next to a material
   * cost of zero. Every one of them reappears, against real figures, the moment
   * the scenario is applied.
   */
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
        ...l, setupCost: 0, runCost: 0, totalCost: 0,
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
      /** Real per-hole diameters, for the reaming physics below. */
      holeDiametersMm: number[];
      holeCount: number;
      /** bom_items.tightestToleranceMm — null when the drawing carries no callout. */
      tightestToleranceMm: number | null;
      /** Where the sheet thickness came from (sheetThicknessRef), for the inputs taken from it. */
      thicknessRef?: SourceRef;
      /** Where the UTS came from (utsRef), when one is seeded. */
      utsRef?: SourceRef;
    },
  ) {
    const { summary, sheetThicknessMm, materialGrade: grade, threads, utsMpa: smUtsMpa,
      strokeComplexity, holeFormingRate, holeDiametersMm: smHoleDiameters,
      holeCount, tightestToleranceMm: smTightTolerance, thicknessRef } = args;
    const warnings: string[] = [];

    // ── Feature-driven secondary hole operations (counterbore/countersink/PEM) ──
    // Groups come from the CAD engine's counterbore/countersink detection
    // (SheetMetalFeatureExtractor._detect_counterbore_countersink) and the plain
    // through-hole groups (already excludes counterbore/countersink diameters —
    // see sheet-metal-feature-extractor.service.ts::buildHoleFeatures).
    const smCounterboreGroups = (summary.counterboreGroups ?? []) as Array<{ diameter_mm: number; count: number }>;
    const smCountersinkGroups = (summary.countersinkGroups ?? []) as Array<{ diameter_mm: number; count: number }>;
    const smThroughHoleGroups = (summary.holeGroups ?? []) as Array<{ diameter_mm: number; count: number }>;

    const smPemResolved = await this.smLookup.getPemMatches(smThroughHoleGroups.map((g) => g.diameter_mm), sheetThicknessMm);

    // Manufacturing Physics Calculator architecture: Counterboring/
    // Countersinking cycle time comes from the real, registered calculators
    // (migrations 050/051) ONLY — real rigid-drilling physics, not the flat
    // per-diameter sm_lookup_counterbore/sm_lookup_countersink cycle_time_sec
    // this used to read directly. See resolveHoleOperationCycleTimeSec's own
    // doc comment for the real, sourced speed/feed data and each operation's
    // depth-resolution strategy.
    const smCounterboreCount = smCounterboreGroups.reduce((s, g) => s + g.count, 0);
    const smCounterboreCalc = await this.resolveHoleOperationCycleTimeSec(accessToken, smCounterboreGroups, {
      operation: 'Counterboring',
      process: 'Counterboring',
      materialGrade: grade,
      resolveDepthMm: () => {
        const depthMm = sheetThicknessMm > 0 ? sheetThicknessMm : 3;
        return {
          depthMm,
          provenance: 'Assumed — real counterbore depth not yet CAD-extracted; capped at sheet thickness as a conservative upper bound',
          ref: counterboreDepthRef(sheetThicknessMm, depthMm, thicknessRef),
        };
      },
    });

    const smCountersinkCount = smCountersinkGroups.reduce((s, g) => s + g.count, 0);
    const smCountersinkCalc = await this.resolveHoleOperationCycleTimeSec(accessToken, smCountersinkGroups, {
      operation: 'Countersinking',
      process: 'Countersinking',
      materialGrade: grade,
      speedFactor: COUNTERSINK_SPEED_FACTOR,
      resolveDepthMm: (diameterMm) => {
        // Real cone geometry for a standard 90° included-angle countersink
        // (common ISO/ASME flat-head-screw convention) — no real included
        // angle is CAD-extracted today, so this is the one disclosed
        // assumption; the depth itself is exact geometry, not a guess, once
        // the angle is known.
        const includedAngleDeg = 90;
        const depthMm = (diameterMm / 2) / Math.tan((includedAngleDeg / 2) * (Math.PI / 180));
        return {
          depthMm,
          provenance: `Real cone geometry — Depth = (Diameter/2) / tan(90°/2), standard included angle (no real angle extracted)`,
          ref: countersinkDepthRef(diameterMm, depthMm),
        };
      },
    });

    // Manufacturing Physics Calculator architecture: PEM insertion time comes
    // from the real "Sheet Metal - PEM Insertion" DB calculator ONLY — the
    // real sm_lookup_pem_hardware match still happens above (recognition:
    // does this hole diameter correspond to a real PEM hardware spec at
    // all?), but the TIME calculation itself (No Of Insertions * Insertion
    // Cycle Time) now goes through the registry/trace pipeline instead of
    // being summed directly in TS. A diameter with no hardware match is
    // simply not a PEM hole — never a reported gap; a gap only means the
    // calculator itself isn't registered for 'pem_press'.
    let smPemCount = 0;
    const smPemPartSpecs: string[] = [];
    let smPemTotalSecSum = 0;
    let smPemCalculatorId: string | null = null;
    let smPemCalculatorVersion: number | null = null;
    let smPemGap: PhysicsGap | null = null;
    let smPemConfidence: ConfidenceLevel = 'verified';
    let smPemAnyResolved = false;

    // ── Does this part actually receive pressed-in hardware? ───────────────
    //
    // A diameter match against sm_lookup_pem_hardware is NECESSARY but never
    // SUFFICIENT, and treating it as sufficient is why every ordinary sheet
    // part grew a phantom "PEM Insertion" operation with a real cost line.
    //
    // PEM hardware is manufactured to fit standard clearance holes -- that is
    // the entire point of it -- so a plain Ø4.20 clearance hole in 1.5mm sheet
    // matches a real PEM spec by construction. The lookup answers "does a PEM
    // part exist at this diameter", which is a different question from "does a
    // PEM part go INTO this hole". Only the drawing or the CAD model can answer
    // the second one.
    //
    // The evidence used is a real thread callout extracted from the drawing.
    // Pressed-in hardware -- a nut, standoff, stud or rivet nut -- is threaded,
    // and that thread is what the drawing calls out; a part with zero thread
    // callouts has no such hardware to press in. This is a property of the
    // drawing, so it generalises: nothing here is specific to any part number.
    //
    // When the diameters match but no fastener is called out, the finding is
    // DISCLOSED rather than dropped silently -- the engineer can still add a
    // PEM operation by hand if the drawing states it in a form the extractor
    // cannot read.
    const pemHardwareCalledOut = (threads ?? []).some((t) => (t?.count ?? 0) > 0);
    const pemCompatibleDiameters = smThroughHoleGroups.filter(
      (g: any) => smPemResolved.get(g.diameter_mm) != null,
    );
    if (!pemHardwareCalledOut && pemCompatibleDiameters.length > 0) {
      const diaList = pemCompatibleDiameters.map((g: any) => `Ø${g.diameter_mm}`).join(', ');
      warnings.push(
        `PEM Insertion not costed: ${diaList} would fit standard PEM hardware, but the drawing calls out no `
        + `thread or fastener, so nothing establishes that hardware is pressed into these holes. `
        + `Add a PEM Insertion operation manually if the drawing does require it.`,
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
          'No Of Insertions': 'CAD feature extraction — hole count for this diameter group',
        },
        seedRefs: pemSeedRefs(match.row),
      });
      smPemCalculatorId = smPemGroupCalc.calculatorId ?? smPemCalculatorId;
      smPemCalculatorVersion = smPemGroupCalc.calculatorVersion ?? smPemCalculatorVersion;
      const groupTotal = smPemGroupCalc.outputs['Total Time'];
      if (typeof groupTotal === 'number' && Number.isFinite(groupTotal)) {
        smPemTotalSecSum += groupTotal;
        smPemAnyResolved = true;
        smPemConfidence = this.combineConfidence(smPemConfidence, smPemGroupCalc.confidence);
      } else if (smPemGroupCalc.gap && !smPemGap) {
        smPemGap = smPemGroupCalc.gap;
      }
    }
    const smPemTotalSec = smPemCalculatorId ? smPemTotalSecSum : undefined;
    if (!smPemAnyResolved) smPemConfidence = 'unsupported';

    // ── Feature-driven hole extrusion (burring) ────────────────────────────────
    // Manufacturing Physics Calculator architecture: wraps the same real
    // physics in the "Sheet Metal - Hole Extrusion (Burring)" DB calculator
    // (migration 052) — estimateBurlTonnage's real forming-force formula
    // stays in TS as real input resolution (same precedent as Press Brake's
    // tonnage calc feeding its own calculator), then sm_lookup_manual_stroke's
    // real per-stroke time is fed in as a seed input (that table has no
    // formula-string-accessible API — a calculator can't query it itself).
    // Burl diameter comes from estimateBurlDiameterMm — single source of
    // truth, also feeds the hole_forming capability requirement in
    // buildPartRequirements.
    const smExtrudedFlangeCount = summary.extrudedFlangeCount ?? 0;
    let smBurlStrokeResult: { secondsPerBend: number; dataFound: boolean; resolution: LookupResolution; roundedFromTonnage: number | null } = {
      secondsPerBend: 0,
      dataFound: true,
      resolution: { table: 'sm_lookup_manual_stroke', policy: 'EXACT_MATCH', queryParams: [], matchedRow: null, nearestRows: [] },
      roundedFromTonnage: null,
    };
    let smBurlDiameterMmForCalc = 0;
    let smBurlStrokeTonnage = 0;
    if (smExtrudedFlangeCount > 0) {
      // estimateBurlDiameterMm can't yet link a specific hole to a specific
      // extruded-flange feature (no per-hole face linkage exists) — with no
      // tapped threads to average from, it falls back to the SMALLEST hole
      // diameter across the WHOLE part, not necessarily the one(s) actually
      // being extruded/burred. Confirmed live: a part with Ø2.5-5mm holes but
      // no detected thread features used Ø2.5mm as the burl diameter purely
      // because it was the smallest hole present, understating tonnage if
      // the real burred holes are actually larger (e.g. M3-sized).
      const smThreadTotalCount = threads.reduce((s, t) => s + t.count, 0);
      if (smThreadTotalCount === 0) {
        warnings.push(
          'Hole-extrusion (burring) diameter approximated from the smallest detected hole ' +
          '(no tapped-thread features to average from) — verify against the actual burred hole size on the drawing.',
        );
      }
      const smBurlDiameterMm = estimateBurlDiameterMm(threads, summary.holeDiameters ?? []);
      // 0 (not a fabricated 1t), same reasoning as smRequiredTonnage above.
      const smBurlTonnage = Math.ceil(estimateBurlTonnage(smUtsMpa, sheetThicknessMm, smBurlDiameterMm) ?? 0);
      // See resolveStrokeLookupTonnage's own doc comment (Press Brake above) —
      // same fix applies here: stroke time belongs to the selected hole-
      // forming machine, not to this hole's own minimum required force.
      smBurlStrokeTonnage = this.rates.resolveStrokeLookupTonnage(smBurlTonnage, holeFormingRate);
      smBurlStrokeResult = await this.smLookup.getManualStrokeTime(sheetThicknessMm, smBurlStrokeTonnage, strokeComplexity);
      smBurlDiameterMmForCalc = smBurlDiameterMm;
    }
    if (smExtrudedFlangeCount > 0 && !smBurlStrokeResult.dataFound) {
      warnings.push('Hole-extrusion (burring) stroke time from fallback — seed sm_lookup_manual_stroke for accurate cycle times.');
    }
    const smBurringCalc = smExtrudedFlangeCount > 0
      ? await this.resolvePhysicsQuantity(accessToken, {
          machineClass: 'hole_forming',
          process: 'Hole Extrusion (Burring)',
          targetFieldNames: ['Total Time'],
          seedScope: {
            Diameter: smBurlDiameterMmForCalc,
            Thickness: sheetThicknessMm,
            ...(smUtsMpa != null ? { UTS: smUtsMpa } : {}),
            'No Of Extrusions': smExtrudedFlangeCount,
            ...(smBurlStrokeResult.dataFound ? { 'Stroke Time': smBurlStrokeResult.secondsPerBend } : {}),
          },
          seedProvenance: {
            Diameter: 'estimateBurlDiameterMm — representative burl diameter (tapped-thread average, or smallest hole)',
            Thickness: 'BOM sheet thickness',
            UTS: 'raw_materials — material grade Ultimate Tensile Strength',
            'No Of Extrusions': 'CAD feature extraction — extruded flange count',
            'Stroke Time': this.rates.describeStrokeTimeProvenance(sheetThicknessMm, strokeComplexity, smBurlStrokeResult.resolution, smBurlStrokeResult.roundedFromTonnage),
          },
          lookupTableByField: {
            'Stroke Time': 'sm_lookup_manual_stroke',
          },
          lookupResolutions: {
            'Stroke Time': smBurlStrokeResult.resolution,
          },
          seedRefs: burringSeedRefs({
            diameterMm: smBurlDiameterMmForCalc, threads, holeCount: (summary.holeDiameters ?? []).length,
            thickness: { mm: sheetThicknessMm, ref: thicknessRef ?? sheetThicknessRef({ scenarioOverrides: null, detectedMm: sheetThicknessMm, bomMm: null }) },
            stroke: smBurlStrokeResult, uts: smUtsMpa != null ? args.utsRef : undefined, flangeCount: smExtrudedFlangeCount,
          }),
        })
      : this.emptyPhysicsResult(['Total Time']);
    const smBurringTotalSec = smBurringCalc.outputs['Total Time'];

    // ── Drill + Ream (tight-tolerance holes) ──────────────────────────────────
    // Same part-level trigger and approximation as before — only its location
    // moved, so route comparison resolves reaming exactly as the primary quote
    // path does instead of omitting it.
    const smReamTriggered = smTightTolerance != null && smTightTolerance > 0
      && smTightTolerance < TIGHT_TOLERANCE_REAM_THRESHOLD_MM && holeCount > 0;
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
        // No real per-hole diameter signal at all (holeCount is known but
        // no CAD diameter list extracted) — a genuine data gap, not a bug;
        // report it as such rather than guessing a diameter to feed the
        // calculator.
        smReamGap = {
          gapType: 'unsupported_operation',
          process: 'Reaming',
          machineClass: 'drill_press',
          reason: 'No real hole-diameter data extracted for this part — cannot resolve real reaming physics without a diameter.',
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
              'Feed per Rev': 'Standard HSS reaming feed — diameter-scaled (engineering-standard assumption, disclosed)',
              'No of Uses': 'CAD feature extraction — hole count for this diameter group',
            },
            seedRefs: reamingSeedRefs({
              sheetThicknessMm, depthMm: reamDepthMm, thicknessRef, materialFamily: reamInputs.materialFamily,
              speedMMin: reamInputs.surfaceSpeedMMin, diameterMm: g.diameter_mm, feedMmPerRev: reamInputs.feedMmPerRev,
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
      // Op-specific depth strategy: Counterbore has no real depth signal
      // today (disclosed fallback); Countersink's depth is real cone
      // geometry derived from diameter + included angle. Kept out of this
      // shared method so neither operation's convention leaks into the other.
      resolveDepthMm: (diameterMm: number) => { depthMm: number; provenance: string; ref: SourceRef };
    },
  ): Promise<{ cycleTimeSec: number | undefined; gap: PhysicsGap | null; calculatorId: string | null; calculatorVersion: number | null; confidence: ConfidenceLevel; resolutionStatus: ResolutionStatus; trace: CalculationTraceStep[] }> {
    if (groups.length === 0) return { cycleTimeSec: undefined, gap: null, calculatorId: null, calculatorVersion: null, confidence: 'unsupported', resolutionStatus: 'unsupported_operation', trace: [] };

    const speedFeed = resolveDrillingSpeedFeed(config.materialGrade, config.speedFactor ?? 1);
    let totalSec = 0;
    let anyResolved = false;
    let gap: PhysicsGap | null = null;
    let calculatorId: string | null = null;
    let calculatorVersion: number | null = null;
    let confidence: ConfidenceLevel = 'verified';
    // See resolveTappingCycleTimeSec's own comment — same two-accumulator split.
    let resolutionStatus: ResolutionStatus = 'resolved';
    let failureStatus: ResolutionStatus | null = null;
    // Each resolved group's calculator run: the line's calculation (groupedRunsTrace).
    const groupTraces: { label: string; trace: CalculationTraceStep[] }[] = [];

    for (const g of groups) {
      const { depthMm, provenance: depthProvenance, ref: depthRef } = config.resolveDepthMm(g.diameter_mm);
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
          'Cutting Speed': `Standard HSS drilling surface speed — ${speedFeed.materialFamily} family` + (config.speedFactor && config.speedFactor !== 1 ? ` × ${config.speedFactor} (countersink design rule)` : ''),
          'Feed per Rev': 'Standard HSS drilling/counterbore feed (engineering-standard assumption, disclosed)',
          'No of Uses': 'CAD feature extraction — hole count for this diameter group',
        },
        seedRefs: holeOperationSeedRefs({
          depthRef,
          speedRef: drillingSpeedRef({
            operation: config.operation, materialFamily: speedFeed.materialFamily, speedFactor: config.speedFactor, speedMMin: speedFeed.surfaceSpeedMMin,
            baseSpeedMMin: DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL[speedFeed.materialFamily] ?? DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL['__default__']!,
          }),
          feedRef: drillingFeedRef(speedFeed.feedMmPerRev),
        }),
      });
      calculatorId = calc.calculatorId ?? calculatorId;
      calculatorVersion = calc.calculatorVersion ?? calculatorVersion;
      const timePerUse = calc.outputs['Time per Use'];
      const toolChangeTime = calc.outputs['Tool Change Time'];
      const groupOk = typeof timePerUse === 'number' && Number.isFinite(timePerUse)
        && typeof toolChangeTime === 'number' && Number.isFinite(toolChangeTime);
      if (groupOk) {
        totalSec += toolChangeTime + g.count * timePerUse;
        anyResolved = true;
        groupTraces.push({ label: `Ø${g.diameter_mm} mm`, trace: calc.trace });
        confidence = this.combineConfidence(confidence, calc.confidence);
        resolutionStatus = this.combineResolutionStatus(resolutionStatus, calc.resolutionStatus);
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
      resolutionStatus: anyResolved ? resolutionStatus : (failureStatus ?? 'unsupported_operation'),
      // The calculation behind the line's cycle: each hole diameter's run, and the unload once per operation.
      trace: anyResolved ? groupedRunsTrace(config.operation, groupTraces, {
        label: 'Unload Time', sec: HOLE_OP_UNLOAD_SEC, source: `Final spindle stop and clear, once per operation (the tapping cycle's). ${TAP_MOTION_SOURCES.unload}`,
        ref: allowanceRef('Unload Time', HOLE_OP_UNLOAD_SEC, `HOLE_OP_UNLOAD_SEC: the final spindle stop and clear of the hole operation, once per operation, as the tapping cycle's (default-rates.constants.ts). ${TAP_MOTION_SOURCES.unload}`),
      }, totalSec + HOLE_OP_UNLOAD_SEC) : [],
    };
  }
}