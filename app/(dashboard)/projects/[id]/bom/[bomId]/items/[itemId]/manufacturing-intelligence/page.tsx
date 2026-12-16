'use client';

import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { useState, useEffect, useMemo, useCallback, useRef, Fragment, type ReactNode } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { toast } from 'sonner';

import { AdditiveSection } from '@/components/costing/AdditiveSection';
import { AssemblySection } from '@/components/costing/AssemblySection';
import { BarTubeSection } from '@/components/costing/BarTubeSection';
import { CompositesSection } from '@/components/costing/CompositesSection';
import { CycleCalculator } from '@/components/costing/CycleCalculator';
import { ForgingSection } from '@/components/costing/ForgingSection';
import { HydroformingSection } from '@/components/costing/HydroformingSection';
import { InsertMoldingCycle, InsertMoldingSection } from '@/components/costing/InsertMoldingSection';
import { MachiningToolList } from '@/components/costing/MachiningToolList';
import { MultiShotCycle, MultiShotSection } from '@/components/costing/MultiShotSection';
import { MultiSpindleSection } from '@/components/costing/MultiSpindleSection';
import { PartAssemblySection } from '@/components/costing/PartAssemblySection';
import { PowderMetalSection, powderMetalUncostedReason } from '@/components/costing/PowderMetalSection';
import { RollFormingSection } from '@/components/costing/RollFormingSection';
import { RotoBlowSection } from '@/components/costing/RotoBlowSection';
import { PcbSection } from '@/components/costing/PcbSection';
import { SandCalculatorRuns, SandLineTrace } from '@/components/costing/SandCalculatorRuns';
import { SandCastingSection } from '@/components/costing/SandCastingSection';
import { SandMetalBalance } from '@/components/costing/SandMetalBalance';
import { SandMouldingDetail } from '@/components/costing/SandMouldingDetail';
import { SandSnapshotsPanel } from '@/components/costing/SandSnapshotsPanel';
import { StockMachiningSection } from '@/components/costing/StockMachiningSection';
import { TwoModelSection } from '@/components/costing/TwoModelSection';
import { DrawingPartPanel } from '@/components/features/manufacturing-intelligence/DrawingPartPanel';
import { DrawingReadingSection } from '@/components/features/manufacturing-intelligence/DrawingReadingSection';
import { GcdToleranceTab } from '@/components/features/manufacturing-intelligence/GcdToleranceTab';
import { MachineChoicePanel } from '@/components/features/manufacturing-intelligence/MachineChoicePanel';
import { MachineSelector } from '@/components/features/manufacturing-intelligence/MachineSelector';
import { MachineSpecPanel } from '@/components/features/manufacturing-intelligence/MachineSpecPanel';
import { MachiningDfmCheckRows, MachiningDfmFindings, type DfmProcess } from '@/components/features/manufacturing-intelligence/MachiningDfmFindings';
import { ScenarioRegionField } from '@/components/features/manufacturing-intelligence/ScenarioRegionField';
import { SecondaryOperationsPicker } from '@/components/features/manufacturing-intelligence/SecondaryOperationsPicker';
import { SelectedFeatureCard, SelectionNotice } from '@/components/features/manufacturing-intelligence/SelectedFeatureCard';
import { VendorNetworkPanel } from '@/components/features/manufacturing-intelligence/VendorNetworkPanel';
import { CalculationTracePanel } from '@/components/features/process-planning/CalculationTracePanel';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useSidebar } from '@/components/ui/sidebar';
import { DEFAULT_FACTORY } from '@/lib/scenario/default-factory';
import { applyGate } from '@/lib/analysis/analysis-status';
import { cueAnalysisStatus } from '@/lib/analysis/analysis-cue';
import { AnalysisStatusChip } from '@/components/features/analysis/AnalysisStatusChip';
import { GeometryStateChip } from '@/components/features/analysis/GeometryStateChip';
import { SpecificationView } from '@/components/features/bom/SpecificationView';
import { MachiningAllowancePanel } from '@/components/features/casting-viewer/MachiningAllowancePanel';
import { SandCastingFeaturesPanel } from '@/components/features/casting-viewer/SandCastingFeaturesPanel';
import { CostTablePanel } from '@/components/features/manufacturing-intelligence/CostTablePanel';
import { cycleFields, formatFieldValue } from '@/lib/costing/cycle-fields';
import { operationDisplayName } from '@/lib/costing/operation-display-name';
import { formatCycleMin, storableCycleSec } from '@/lib/costing/format-cycle';
import { featureInstances, machiningCostDrivers, operationCosts, type FeatureInstance, type PricedLine } from '@/lib/features/machining-feature-detail';
import { buildFaceCard, buildPicksCard, buildSelectedFeatureCard, looseFaceRows, shownPickedInstance } from '@/lib/features/selected-feature-card';
import { buildApplyScenarioRequest } from '@/lib/scenario/build-apply-request';
import { costRegionPatch, regionInScenario, savedCostRegion, type FactoryRegion } from '@/lib/scenario/cost-region';
import { useAnalysisStatus } from '@/lib/api/hooks/useAnalysisStatus';
import { beginProtectedJob } from '@/lib/auth/session-idle/protected-jobs';
import {
  resolveStoredProcessLines,
  selectProcessTotal,
  isMaterialSettled,
  type StoredProcessRow,
} from '@/lib/costing/stored-process-lines';
import { costedFillTimeS } from '@/lib/flow-simulation/display';
import { cn } from '@/lib/utils';
import { RouteCompareList } from '@/components/features/workflow/RouteCompareList';
import { RouteStepEditor } from '@/components/features/workflow/RouteStepEditor';
import { featuresOfHighlight, treePathForFeature, treePathForOccurrence } from '@/lib/features/tree-feature-path';
import { AddProcessOperationBar } from '@/components/features/workflow/AddProcessOperationBar';
import type { AddOperationOption } from '@/components/features/workflow/AddOperationPicker';
import { useAuth } from '@/lib/providers/auth-context';
import { adaptRoutesToTree, RouteTreeValidationError, type RouteNode } from '@/lib/routing/route-tree';
import { selectTopRoutes, type RouteSortMode } from '@/lib/routing/route-sort';
import type { WorkflowRouteStep } from '@/lib/routing/route-step';
import { sequenceProcessRows } from '@/lib/routing/process-sequence';
import { ModelViewer } from '@/components/ui/model-viewer';
import { effectiveSheetThicknessMm } from '@/lib/costing/effective-sheet-thickness';
import { splitSandRuns } from '@/lib/costing/sand-calculations';
import { restoredManualRouteId } from '@/lib/routing/restore-manual-route';
import { routePickKeyOf, routePicksOf } from '@/lib/routing/route-pick';
import { buildEngineCalculatorSeeds } from '@/lib/calculators/engine-calculator-seeds';
import { createSingleFlight } from '@/lib/utils/single-flight';
import { PlasticRecognisedFeatures } from '@/components/features/manufacturing-intelligence/PlasticRecognisedFeatures';
import { moldingRouteSelectability } from '@/lib/routing/molding-route-selectability';
import { PartSummaryTab } from '@/components/features/manufacturing-intelligence/PartSummaryTab';
import { PictureViewer } from '@/components/features/manufacturing-intelligence/PictureViewer';
import { DesignGuidanceTab as PartDesignGuidance } from '@/components/features/manufacturing-intelligence/DesignGuidanceTab';
import { DfmReportPanel } from '@/components/features/manufacturing-intelligence/DfmReportPanel';
import { ExWorksQuoteHeadline, ExWorksQuoteSection } from '@/components/features/manufacturing-intelligence/ExWorksQuoteSection';
import { FacesInNoFeatureHint, FacesInNoFeatureToggle } from '@/components/features/manufacturing-intelligence/FacesInNoFeatureToggle';
import { InspectionPlanSection } from '@/components/features/manufacturing-intelligence/InspectionPlanSection';
import { CamTimePanel } from '@/components/features/manufacturing-intelligence/CamTimePanel';
import { MachineGroupHeader } from '@/components/features/manufacturing-intelligence/MachineGroupHeader';
import { NcProgramsSection, type ToolpathOverlay } from '@/components/features/manufacturing-intelligence/NcProgramsSection';
import { NearNetBlankSection } from '@/components/features/manufacturing-intelligence/NearNetBlankSection';
import { PlasticDfmFindings } from '@/components/features/manufacturing-intelligence/PlasticDfmFindings';
import { isSupersededPlasticCheck, isSupersededPlasticWarning } from '@/lib/dfm/plastic-superseded';
import { isPlasticGraph } from '@/lib/plastic/recognised-features';
import { PullDirectionControl } from '@/components/features/manufacturing-intelligence/PullDirectionControl';
import { QuoteValidationNote } from '@/components/features/manufacturing-intelligence/QuoteValidationNote';
import { RightTabs } from '@/components/features/manufacturing-intelligence/RightTabs';
import { SCENARIO_FIELD_CLASS } from '@/components/features/manufacturing-intelligence/scenario-field';
import { ScenarioFactoryField } from '@/components/features/manufacturing-intelligence/ScenarioFactoryField';
import { SelectedFacesList } from '@/components/features/manufacturing-intelligence/SelectedFacesList';
import { SelectionPmiList } from '@/components/features/manufacturing-intelligence/SelectionPmiList';
import { TimeActualsSection } from '@/components/features/manufacturing-intelligence/TimeActualsSection';
import { useBOMItem, useDFMScores, useMaterialDensity, useUpdateBOMItem, usePatchScenarioOverrides, useCostSummary, useRouteComparison, useCostOverride, useApplyRoute, useMachineOverride, type BlankSpecDto, type DieToolingDto, type InjectionMoldingBreakdown, type ProcessLineCost, type CostSummaryDto, type RouteResultDto, type ResolvedCostingInputs , type BOMItem, type DriverImpact, usePlasticDfm, useMachiningDfm, useForgingDfm } from '@/lib/api/hooks/useBOMItems';
import { usePmiRecords, useReviewPmiRecord, type ReviewablePmiRecord } from '@/lib/api/hooks/usePmiReview';
import { usePrefetchProcessDialogData } from '@/lib/api/hooks/usePrefetchProcessDialog';
import { mhrCategoryOf } from '@/lib/utils/mhrCategoryOf';
import { groupFeaturesByType, featureSelectionKey, resolveFeatureSelection, findFeatureByFaceId } from '@/lib/features/machining-feature-tree';
import { groupDieCastFeatures, occurrenceProperties } from '@/lib/features/die-casting-feature-tree';
import { drawingCadConsistencyNodes } from '@/lib/features/drawing-cad-consistency-nodes';
import { isPicture } from '@/lib/intake/plan';
import { effectiveProcessGroupOf , optionsKeepingSelection } from '@/lib/processCatalog/hr-rates-process-selection';
import { useFactoryCurrency, useFactories, useCurrencies, useFxRate, useRefreshFxRate, useFxRateOnDemand, type FxRateType } from '@/lib/api/hooks/useFx';
import { useProcessCalculatorMappings } from '@/lib/api/hooks/useProcessCalculatorMappings';
import { useSmLookupTables, type ReferenceTable } from '@/lib/api/hooks/useProcesses';
import { useRawMaterials, useRawMaterialFilterOptions } from '@/lib/api/hooks/useRawMaterials';
import { useDebounce } from '@/lib/hooks/useDebounce';
import type { RawMaterial } from '@/lib/api/hooks/useRawMaterials';
import { useRawMaterialCosts } from '@/lib/api/hooks/useRawMaterialCosts';
import { getThreadIntelligence } from '@/lib/manufacturing-kb/thread-standards';
// useSecondaryProcesses is still used below to feed the main process tree
// (treeProps -> buildProcessTree's secondaryLines) -- only the dedicated
// "Secondary" tab/panel has been removed, not the underlying data or the
// real costing engine it reads (secondary-process.service.ts's compute(),
// also used by NRE and by the drawing-callout surface-treatment auto-cost).
import { useSecondaryProcesses, useNre } from '@/lib/api/hooks/useSecondaryProcesses';
import {
  isCostedProcessGroup, processGroupOptionLabel, processGroupOptionsFrom, isCastingProcessGroup, isCastingFamily, processChoiceConflict, routingFamilyOf,
} from '@/lib/features/process-group';
import { isCompleteRouteFamily as isCompleteRouteFamilyOf } from '@/lib/routing/complete-route-family';
import { PROCESS_MATERIALS, catalogPricePerKg, currentMaterialIn, initialMaterialGroup, materialPickerQuery, type CatalogPriceDisplay } from '@/lib/features/material-picker-query';
import { suggestMaterialCandidates, type MaterialSuggestion } from '@/lib/manufacturing-kb/material-candidates';
import { featureCountSummary, featureTypeLabel, geometryFeatureGroups } from '@/lib/features/geometry-feature-rows';
import { isMachiningTreeFamily } from '@/lib/features/process-tree-family';
import { appliedRouteForTree } from '@/lib/features/applied-route-for-tree';
import type { ClearanceHole } from '@/lib/api/vave';
import { apiClient, ApiError } from '@/lib/api/client';
import { useDrawingReading } from '@/lib/api/hooks/useDrawingReading';
import { PartDimensionViewer } from '@/components/ui/part-dimension-viewer';
import { RawMaterialsSection } from '@/components/features/process-planning/RawMaterialsSection';
import { ProcessCostDialog } from '@/components/features/process-planning/ProcessCostDialog';
import { PackagingLogisticsSection } from '@/components/features/process-planning/PackagingLogisticsSection';
import { ProcuredPartsSection } from '@/components/features/process-planning/ProcuredPartsSection';
import { ToolingSection } from '@/components/features/process-planning/ToolingSection';
import { useCreateProcessCost, useUpdateProcessCost, useDeleteProcessCost, useProcessCosts } from '@/lib/api/hooks/useProcessCosts';
import { usePackagingLogisticsCosts } from '@/lib/api/hooks/usePackagingLogisticsCosts';
import { useProcuredPartsCosts } from '@/lib/api/hooks/useProcuredPartsCosts';
import { useToolingCosts } from '@/lib/api/hooks/useToolingCosts';
import { isBend, isExtrudedHole, isPlainHole, type FeatureGraphEntryLike } from '@/lib/features/feature-graph';
import { cutLengthHighlight } from '@/lib/features/cut-length-highlight';
import { CadEvidencePanel, type CadEvidence } from '@/components/features/process-planning/CadEvidencePanel';
import { ConciseNote } from '@/components/ui/concise-note';
import { ArrowLeft, Maximize2, Minimize2, ChevronDown, ChevronRight, AlertCircle, GripVertical, GripHorizontal, Calculator, Loader2, Activity, Edit, X, Search, Database, Zap, XCircle, AlertTriangle, Info, CheckCircle2 } from '@/components/ui/icons';
import { ListSkeleton } from '@/components/ui/loading-skeleton';
import { modelViewerMessage } from '@/lib/cad-uploads/model-viewer-message';
import { DrawingModelPanel } from '@/components/features/workspace/DrawingModelPanel';
import { calculationOfLine, calculationOfRecord, calculatorChangedSince, NO_CALCULATION, seedOfCalculation, tracedLineOf, type LineCalculation } from '@/lib/calculators/calculator-run';
import { additiveSectionTitle } from '@/lib/costing/additive-view';
import { isHydroformingItem } from '@/lib/costing/hydroforming-view';
import type { PanelId, ManualRouteOption, AddProcessRequest } from '@/lib/features/mi-page-types';
import { fmt, materialLabel, splitMaterialDisplay, fmtInt, formatCell, machineDisplayLabel, familyLabel, confidenceCls, formatEstCycleTime, money, partProcessBadge } from '@/lib/features/display-format';
import { type ProcessTreeNode, resolveDisplayFamily, resolveProcessGroupLabel, collectLeaves, componentIdsUnder, findComponentNode, findNode, buildProcessTree } from '@/lib/features/process-tree';
import { mergeFeaturesToHL, type OperationVisual, computeOperationVisual, computeFeatureNodeVisual, getVizLabel } from '@/lib/features/operation-highlight';
import { normalizeFeatureGraph, buildSummary } from '@/lib/features/feature-graph-normalize';
import { costedGrade, partProcessGroup, appliedRouteIsStale, lastApplyError, deriveReadiness, buildRiskFlags } from '@/lib/features/part-status';
import { IM_MACHINE_CLASSES, cuttingMachineClassesFromRoutes, cuttingMachineClassToRouteId, orderingWarnings } from '@/lib/features/route-machine-classes';
import { type FeatureMetadata, severityClass, buildFeatureMetadata } from '@/lib/features/feature-metadata';
import { Mark } from '@/components/ui/status-mark';
import { costGeometryText } from '@/lib/api/drawing-models';
import { useApplyScenario, type AppliedScenarioState, type ScenarioApplicationResult } from '@/lib/api/hooks/useApplyScenario';
import { useMachiningNeed } from '@/lib/api/hooks/useFeatureTolerances';
import { useMHRPickerRows, useMHRRecord, useMHRRegions } from '@/lib/api/hooks/useMHR';
import { camPlanOf, partSetupSeconds } from '@/lib/cam/nc-programs';
import { routeMachineDrift } from '@/lib/costing/applied-route';
import { isMachineOwnLine, machineRuns, ownLineOfRuns } from '@/lib/costing/machine-runs';
import { isMultiSpindleItem } from '@/lib/costing/multi-spindle-view';
import { isRollFormingItem } from '@/lib/costing/roll-forming-view';
import { isStockMachiningItem } from '@/lib/costing/stock-machining-view';
import { isTwoModelPart } from '@/lib/costing/two-model-view';
import { hasDfmRiskFactor } from '@/lib/dfm/hasRiskFactor';
import { FACES_IN_NO_FEATURE_COLOR, facesInNoFeature, facesInNoFeatureHighlight } from '@/lib/features/faces-in-no-feature';
import { featureOperations, operationsLabel } from '@/lib/features/feature-operations';
import { isRightTabShown, rightTabLabel, rightTabOfPart, rightTabsFor, rightTabsOfPart, type RightTabKey } from '@/lib/features/mi-right-tabs';
import {
  completedPicks, instancePicks, isFacePick, isPicksHighlight, looseFacesLike, loosePickedFaces, picksHighlight, picksKey as keyOfPicks, picksOfHighlight,
  toggleGroup, togglePick, unpickedInstances, type ModelPick,
} from '@/lib/features/multi-pick';
import { pmiOfFaces } from '@/lib/features/selection-pmi';
import { stepSetups } from '@/lib/features/step-setups';
import { completeRouteSelectability } from '@/lib/routing/complete-route-selectability';
import { fmtSetups } from '@/lib/routing/route-format';
import { askPriceConversion, askPricePatch, customRate, IDENTITY_RATE, scenarioFxSnapshot } from '@/lib/scenario/factory-currency';
import { splitNote } from '@/lib/text/concise-note';
import type { FeatureGraph, FeatureGraphSummary, CostDriver, DFMWarning, HoleGroup, FeatureNodeV2, DFMScoresResponse } from '@/lib/types/manufacturing';
// ── Types ──────────────────────────────────────────────────────────────────────

// ── Constants ──────────────────────────────────────────────────────────────────

// SUB_OP ("As Cut"/"As Processed"/"As Inspected"...), MACHINING_PROCESS_TO_
// FEATURE_KEYS, SURFACE_TREATMENT_KB and INSPECTION_KB were here: hand-written
// step names, coating sequences, inspection methods and machines ("Inspection
// Bench", "Powder Coat Booth", "Calipers / height gauge") shown in the process
// tree as if they were this part's data. Deleted 2026-09-27 - every node under
// an operation now comes from that operation's own cost line (featureBreakdown
// + its featureIds) or from real CAD/drawing extraction, and a step with
// neither says so instead of showing a stand-in.

// ── Validation tab types & constants ──────────────────────────────────────────
type SolverType = 'fea_plastic_elastic' | 'fea_elastic_only' | 'geometric_unfolding';
type SurfaceForFlattening = 'mid_surface' | 'larger_area' | 'smaller_area';

interface ValidationConfig {
  solverType: SolverType;
  surfaceForFlattening: SurfaceForFlattening;
  fillHolesInBlanks: boolean;
}

// ANSI Y14.5 standard K-factor for mid-surface blank development
const K_FACTOR_MID_SURFACE = 0.44;

const DEFAULT_VALIDATION_CONFIG: ValidationConfig = {
  solverType: 'fea_plastic_elastic',
  surfaceForFlattening: 'mid_surface',
  fillHolesInBlanks: false,
};

// KB_ROUTE_ALTERNATIVES was here: a hardcoded per-family route table (three
// sheet-metal routes, with Fiber Laser flagged isRecommended for every part)
// that seeded both the Auto route selection and the process tree's step list.
// Deleted 2026-09-07 — the backend route comparison is the only thing that
// ranks routes, and it does so from real rates and real capability across all
// registered engines. Its process names are also the canonical ones the cost
// lines carry, which this table's were not. See activeOverrideProcesses.


// The right-hand tabs this deployment shows (lib/features/mi-right-tabs.ts): no Vendors tab where the vendors module is switched off.
const SHOWN_RIGHT_TABS = rightTabsFor();
const VENDORS_TAB_SHOWN = isRightTabShown('vendor_network');

// ── Helpers ────────────────────────────────────────────────────────────────────

// Process › Category › Operation for a saved process row, read only from the
// database: the HR Rates machine the line is linked to (the machine that
// actually does the work) first, then the row's own saved catalog values
// (process_group, category, and process_route — which for Machining is the
// machine category). A level with no real value is omitted, never guessed.
//
// `part`: under a machine's header (MachineGroupHeader) the chain is split in two so the machine is named once: the header states
// 'machine' (Process › Category), each of its rows 'operation' (the operation, or the last level a line has). 'all' is the whole chain.
function ProcessHierarchyLabel({ proc, part = 'all' }: {
  proc: { processGroup?: string | null; category?: string | null; processRoute?: string | null; operation?: string | null; mhrId?: string | null; machineId?: string | null };
  part?: 'all' | 'machine' | 'operation';
}) {
  const mhrId = proc.mhrId || proc.machineId || '';
  const { data: machine } = useMHRRecord(mhrId, { enabled: !!mhrId });
  const derivedGroup = machine ? effectiveProcessGroupOf(machine) : '-';
  const derivedCategory = machine ? mhrCategoryOf(machine) : '-';
  const group = (derivedGroup !== '-' ? derivedGroup : '') || proc.processGroup || '';
  const category = (derivedCategory !== '-' ? derivedCategory : '') || proc.category || proc.processRoute || '';
  const operation = proc.operation || '';
  // A level identical to the one before it says nothing new (a casting line's
  // saved operation is its own process name, equal to its category): shown once.
  const chain = [group, category, operation].filter(Boolean)
    .filter((lvl, i, all) => i === 0 || lvl.toLowerCase() !== all[i - 1]!.toLowerCase());
  const machineLevels = [group, category].filter(Boolean);
  const levels = part === 'machine' ? (machineLevels.length > 0 ? machineLevels : chain)
    : part === 'operation' ? chain.slice(-1)
      : chain;
  if (levels.length === 0) return <>Process</>;
  return (
    <>
      {levels.map((lvl, i) => {
        const isLast = i === levels.length - 1;
        return (
          <Fragment key={i}>
            {i > 0 && <span className="text-muted-foreground/50 mx-1">›</span>}
            <span className={isLast ? 'text-foreground' : 'text-muted-foreground'}>{operationDisplayName(lvl)}</span>
          </Fragment>
        );
      })}
    </>
  );
}

// tappingCandidateCount was here — a Ø<=6mm-holes-in-thin-sheet heuristic that
// claimed to be the "single source of truth for does this part need X", shared
// by autoCompleteRoute and the Workflow Builder's step visibility. It was
// neither single nor a source of truth: the backend gates Tapping on real
// thread features (threads.length, off drawingIntelligence.threads), and a
// small hole is not a tapped hole. Both of its consumers are gone. The
// authoritative gate lives in the canonical composer, backend-side.

// ── buildProcessTree ───────────────────────────────────────────────────────────

// ── Operation → 3D highlight helpers ──────────────────────────────────────────

/**
 * "Cut Length" and its per-category breakdown. Each row highlights exactly the
 * faces of the edges the CAD engine summed (one walk, see cut-length-highlight.ts).
 * Without the cut path (part analysed before geo_v51) it renders the plain total.
 */
function CutLengthRows({ cutLengthMm, fg, onSelectHighlight, label = 'Cut Length', rowClassName, labelClassName, valueClassName }: {
  cutLengthMm: number;
  fg: FeatureGraph | null | undefined;
  onSelectHighlight?: ((node: FeatureNodeV2 | null) => void) | undefined;
  label?: string;
  rowClassName: string;
  labelClassName: string;
  valueClassName: string;
}) {
  const cut = onSelectHighlight ? cutLengthHighlight(fg?.feature_graph_v2?.features ?? []) : null;
  const row = (key: string, text: string, mm: number, highlight: FeatureNodeV2 | null, indent = false) => (
    <button
      key={key}
      type="button"
      disabled={!highlight}
      onClick={() => highlight && onSelectHighlight?.(highlight)}
      title={highlight ? 'Click to highlight in the 3D view' : 'Re-analyse the part to highlight its cut path'}
      className={cn(rowClassName, 'w-full text-left', highlight ? 'hover:bg-primary/5 cursor-pointer' : 'cursor-default')}
      style={indent ? { paddingLeft: '28px' } : undefined}
    >
      <span className={labelClassName}>{text}</span>
      {highlight && <span className="text-[9px] text-primary/70 shrink-0">show in 3D</span>}
      <span className={valueClassName}>{fmt(mm, 0)} mm</span>
    </button>
  );
  return (
    <>
      {row('all', label, cutLengthMm, cut?.all ?? null)}
      {cut && cut.parts.length > 1 && cut.parts.map((p) => row(p.category, p.label, p.lengthMm, p.highlight, true))}
    </>
  );
}

// ── Operation-specific visualization ─────────────────────────────────────────
// Each operation gets a semantically correct face set AND a distinct color.
// Only hole/bend FEATURE nodes use the existing selectedV2Feature chain (unchanged).

// ── PanelHeader ────────────────────────────────────────────────────────────────

function PanelHeader({
  title, panelId, maximized, onMaximize, children,
}: {
  title: string;
  panelId: PanelId;
  maximized: PanelId | null;
  onMaximize: (id: PanelId | null) => void;
  children?: React.ReactNode;
}) {
  const isMax = maximized === panelId;
  return (
    <div className="flex items-center gap-3 px-3 py-2 border-b bg-muted/40 shrink-0 min-w-0">
      <span className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground shrink-0">{title}</span>
      <div className="flex-1 min-w-0 overflow-hidden">{children}</div>
      <button
        onClick={() => { onMaximize(isMax ? null : panelId); }}
        className="p-1 rounded hover:bg-muted transition-colors text-muted-foreground hover:text-foreground shrink-0"
        title={isMax ? 'Restore' : 'Maximize'}
      >
        {isMax ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

// ── Section ────────────────────────────────────────────────────────────────────

// ── Inline-editable value cell (eMithran-style) ────────────────────────────────


// ── CostSummaryTab — eMithran-style with inline editing ─────────────────────

function CostSummaryTab({
  item, batchSize, appliedRouteId, factory = DEFAULT_FACTORY, fg, onShowEvidence, activeEvidenceLabel, addProcessRequest,
}: {
  addProcessRequest?: AddProcessRequest | null | undefined;
  item: BOMItem; batchSize: number | undefined; appliedRouteId?: string | null; factory?: string;
  fg?: FeatureGraph | null | undefined;
  onShowEvidence?: ((evidence: CadEvidence | null) => void) | undefined;
  activeEvidenceLabel?: string | null | undefined;
}) {
  const { data: cost, isLoading, dataUpdatedAt: costUpdatedAt } = useCostSummary(item.id, batchSize, factory);
  const { data: comparison } = useRouteComparison(item.id, batchSize, factory);
  const { data: existingProcRecords, isLoading: isLoadingProcRecords } = useProcessCosts({ bomItemId: item.id, isActive: true, enabled: !!item.id });
  // The caller never actually passes appliedRouteId (see <CostSummaryTab .../>
  // call site) -- it's a leftover prop from when route selection lived only in
  // RouteComparisonCard's own local useState, which resets to null on every
  // reload/navigation and was never wired to this tab at all. That meant
  // `eff.lines` below always fell back to cost.processLines (the cost engine's
  // OWN default-recommended route), so any process class that only exists in
  // a route the engineer manually applied (e.g. Waterjet Cutting, when the
  // engine's own default pick is Laser Cutting) permanently lost the live
  // MachineSelector "Why"/alternatives UI and showed the flat "$X/hr · Edit to
  // change" fallback instead -- even though machine_class/location were both
  // correctly persisted. Recover the REAL applied route from persisted data
  // instead: applyRoute() stamps every inserted row's `notes` with
  // `auto_fill_from_route:${routeId}` specifically for this purpose.
  const persistedAppliedRouteId = useMemo(() => {
    const records = existingProcRecords?.records ?? [];
    for (const rec of records) {
      const m = /^auto_fill_from_route:(.+)$/.exec((rec as any).notes ?? '');
      if (m) return m[1];
    }
    // A Workflow Builder (dynamic/custom) apply stamps `auto_fill_from_
    // custom_route:<itemId>` instead — it never embeds a real routeId the
    // way the simple apply-route path does (see bom-items.controller.ts's
    // applyCustomRoute), so the regex above always missed it and this fell
    // through to `comparison.processLines`' own auto-recommended default
    // (e.g. Laser Cut) — even when the real applied route was, say, Turret
    // Punching. Derive the real routeId from the persisted rows' own
    // machine_class instead, same lookup the restore-effect below uses.
    const isCustomApply = records.some((r: any) => (r.notes ?? '').startsWith("auto_fill_from_custom_route:"));
    if (isCustomApply && comparison?.routes) {
      const sorted = [...records].sort((a: any, b: any) => (a.opNbr || 0) - (b.opNbr || 0));
      const classToRouteId = cuttingMachineClassToRouteId(comparison.routes);
      const cuttingClass = sorted[0]?.machineClass;
      if (cuttingClass && classToRouteId[cuttingClass]) return classToRouteId[cuttingClass];
    }
    return null;
  }, [existingProcRecords, comparison]);
  const effectiveAppliedRouteId = appliedRouteId ?? persistedAppliedRouteId;
  const appliedRoute: RouteResultDto | null = effectiveAppliedRouteId
    ? (comparison?.routes.find((r) => r.routeId === effectiveAppliedRouteId) ?? null)
    : null;

  // eMithran-style persistent overrides — sourced from the server response
  // (bom_item_cost_overrides, scoped by BOM item + Digital Factory location),
  // not local useState. Survives refresh and is visible to anyone else who
  // opens this BOM item; previously these were pure client state that vanished
  // on navigation.

  const persistedOverrides = cost?.costOverrides ?? {};
  const matRateOverride = persistedOverrides.mat_rate ?? null;
  const procOverrides = useMemo(() => {
    const map: Record<string, { rate?: number; cycleMin?: number }> = {};
    for (const [key, val] of Object.entries(persistedOverrides)) {
      if (key === 'mat_rate') continue;
      const [proc, field] = key.split('::');
      if (!proc || !field) continue;
      map[proc] = { ...map[proc], [field === 'rate' ? 'rate' : 'cycleMin']: val };
    }
    return map;
  }, [cost?.costOverrides]);

  // Still used by "Reset all overrides" below, which clears any override already
  // stored for this item.
  const costOverride = useCostOverride(item.id, factory);

  // The inline rate/cycle-time override editors lived on the engine-derived
  // "not saved" process rows, which no longer exist — the Cost Guide lists the
  // applied route only. Their write path (useCostOverride) is removed with them.
  // Reading persisted overrides is unaffected: procOverrides/matRateOverride
  // below still apply any override already stored for this item.

  const hasAnyOverride = Object.keys(persistedOverrides).length > 0;

  // Compute effective figures (uses applied route's process lines when a route is selected)
  const eff = useMemo(() => {
    if (!cost) return null;
    const matRate = matRateOverride ?? cost.materialCostPerKg;
    const matCost = matRate * cost.grossWeightKg;
    const scrapLoss = cost.materialRemoval
      ? matRate * (cost.materialRemoval.billetWeightKg - cost.materialRemoval.finishedWeightKg)
      : 0;

    const baseLines = appliedRoute?.processLines ?? cost.processLines;
    const lines = baseLines.map((line) => {
      const ov = procOverrides[line.process] ?? {};
      const rate = ov.rate ?? line.hourlyRate;
      const cycleMin = ov.cycleMin ?? line.cycleTimeMin;
      const runCost = (rate / 60) * cycleMin;
      const setupCost = line.setupCost;
      return { ...line, rate, cycleMin, runCost, setupCost, totalCost: runCost + setupCost };
    });

    const totalProcess = lines.reduce((s, l) => s + l.totalCost, 0);
    const totalCost = matCost + scrapLoss + totalProcess;
    const pct = (v: number) => totalCost > 0 ? (v / totalCost) * 100 : 0;
    return { matRate, matCost, scrapLoss, lines, totalProcess, totalCost, pct };
  }, [cost, appliedRoute, matRateOverride, procOverrides]);

  // Per machining calculator, the inputs the engine gave it on this part (its
  // line's trace): values, sources and lookup rows. Opening that calculator in
  // the process dialog shows exactly these instead of blank fields.
  // An applied route's lines (route comparison) carry the calculator id but no
  // trace, so the cost summary's own lines — same part, same engine run — are
  // read too; without them the press-brake calculator opened with no UTS,
  // thickness or stroke time.
  const engineCalculators = useMemo(
    () => buildEngineCalculatorSeeds([
      ...(eff?.lines ?? []),
      ...(cost?.processLines ?? []),
      // The applied route is not always identifiable (a saved route can carry another
      // name), and the cost summary's own lines are saved snapshots without a trace.
      // The route comparison's lines are current and traced; a calculator's inputs
      // are the same on every route that contains it.
      ...(comparison?.routes.flatMap((r) => r.processLines) ?? []),
      // Last, the calculations saved with the part's lines (migration 1097): a calculator no live line ran on this part (another process
      // chosen, the part not costed) still opens with the inputs its saved line was costed from.
      ...(existingProcRecords?.records ?? []).flatMap((r) => tracedLineOf(calculationOfRecord(r)) ?? []),
    ]),
    [eff, cost, comparison, existingProcRecords],
  );

  const [expandedProcs, setExpandedProcs] = useState<Set<string>>(new Set());
  const toggleProc = (key: string) => { setExpandedProcs((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; }); };

  // Build classPeers once — shared by the combined process+machine section
  const classPeers = new Map<string, string[]>();
  for (const l of eff?.lines ?? []) {
    if (l.machineSelection) {
      classPeers.set(l.machineClass, [...(classPeers.get(l.machineClass) ?? []), l.process]);
    }
  }

  // ── Stored cost records (for grand total + currency conversion) ─────────
  const { data: storedRawMat } = useRawMaterialCosts({ bomItemId: item.id, isActive: true });
  const { data: storedPackaging } = usePackagingLogisticsCosts({ bomItemId: item.id, isActive: true });
  const { data: storedProcured } = useProcuredPartsCosts({ bomItemId: item.id });
  const { data: storedTooling } = useToolingCosts({ bomItemId: item.id });

  // ── Process dialog (Edit / Add Process) ──────────────────────────────────
  const [procDialogOpen, setProcDialogOpen] = useState(false);
  const [procDialogPrefill, setProcDialogPrefill] = useState<any>(null);
  // True only when the dialog was opened via the Cycle Time calculator icon
  // specifically — makes it land straight on the computed-cycle-time view
  // instead of the plain edit form.
  const [procDialogAutoOpenCalculator, setProcDialogAutoOpenCalculator] = useState(false);
  const createProcCost = useCreateProcessCost();
  const updateProcCost = useUpdateProcessCost();
  // A machine picked on a saved line is also made the engine's machine for
  // that process, so the line's live cycle time is recomputed for it.
  const savedLineMachineOverride = useMachineOverride(item.id, factory);
  const deleteProcCost = useDeleteProcessCost();
  const sortedStoredProcs = [...(existingProcRecords?.records ?? [])].sort((a: any, b: any) => (a.opNbr || 0) - (b.opNbr || 0));

  // There is no effect here that re-links saved process rows to the live rates: Apply Scenario rewrites every process row from the engine in one
  // backend request (scenario-applications), so a second writer in the same click would only fight it.

  // `opNbrIfNew` is used ONLY when this line has no saved record yet and the
  // dialog is about to create one. It used to be a render index turned into
  // (index + 1) * 10, which meant the op number a new record was created with
  // depended on where the row happened to be drawn — see the same defect on
  // the display side in lib/routing/process-sequence.ts. Callers now pass the
  // real next free op number, the same "last saved op_nbr + 10" convention the
  // Add Process button already uses.

  // An operation added from the Workflow Builder: the same new-line dialog as "Add Process", opened on that
  // process and operation, so its machine, calculator and cycle time are set there. Each request opens once.
  const handledAddRequestRef = useRef<number | null>(null);
  useEffect(() => {
    if (!addProcessRequest || handledAddRequestRef.current === addProcessRequest.key) return;
    handledAddRequestRef.current = addProcessRequest.key;
    const lastOpNbr = sortedStoredProcs[sortedStoredProcs.length - 1]?.opNbr || 0;
    setProcDialogPrefill({
      opNbr: lastOpNbr + 10, processGroup: 'Machining', category: addProcessRequest.category ?? '',
      processRoute: addProcessRequest.processRoute, operation: addProcessRequest.operation, machineClass: addProcessRequest.machineClass ?? '',
    });
    setProcDialogAutoOpenCalculator(false);
    setProcDialogOpen(true);
  }, [addProcessRequest, sortedStoredProcs]);

  const handleProcDialogSubmit = async (data: any) => {
    const existing = existingProcRecords?.records?.find(
      (r: any) => r.id === procDialogPrefill?.id,
    );
    // ProcessCostDialog's own rates (data.machineRate/laborRate/directRate/
    // machineValue) are USD internally — effectiveMachineRate/effectiveLaborRate
    // there are built entirely from USD sources (resolveMhrUsdRate,
    // lhrUsdEffective). The backend's create()/update() do the OPPOSITE
    // conversion: they always treat an incoming rate as being in `location`'s
    // own NATIVE currency and convert native->USD via toUsdCreate/
    // toUsdIfProvided (using the live BUDGET exchange rate, not the
    // scenario's reference rate). Sending a true-USD number straight through
    // got it divided a second time — confirmed live: a real $13.41/hr Quality
    // Inspector rate was silently re-priced to ~$1.85/hr (÷7.25, the exact
    // CNY budget rate) after editing and saving this exact row.
    //
    // usdToDisplayRate = budgetUSDtoLocal * referenceLocalToDisplay,
    // toUsdRate = referenceLocalToDisplay (native->display) -- dividing
    // cancels the reference rate cleanly regardless of its value, leaving
    // exactly budgetUSDtoLocal, the one factor the backend's own conversion
    // needs to invert back to the original USD figure.
    const usdToNativeLocal = (cost?.usdToDisplayRate ?? 1) / (cost?.toUsdRate ?? 1);
    const toNativeLocal = (usdValue: number) => usdValue * usdToNativeLocal;
    try {
      if (existing?.id) {
        await updateProcCost.mutateAsync({
          id: existing.id,
          data: {
            opNbr: data.opNbr,
            processGroup: data.group,
            category: data.category,
            processRoute: data.processRoute,
            operation: data.operation,
            location: data.location || undefined,
            mhrId: data.mhrId || undefined,
            benchmarkMhrId: data.benchmarkMhrId || undefined,
            // `?? null`, not `|| undefined`: undefined is dropped from the JSON
            // and the backend only touches a field whose key is present, so a
            // stale labour FK would survive a save that no longer uses one.
            lhrId: data.lhrId ?? null,
            benchmarkLhrId: data.benchmarkLhrId ?? null,
            directRate: toNativeLocal(data.directRate || data.laborRate || 0),
            indirectRate: data.indirectRate || 0,
            fringeRate: data.fringeRate || 0,
            machineRate: toNativeLocal(data.machineRate || 0),
            machineValue: toNativeLocal(data.machineValue || 0),
            laborRate: toNativeLocal(data.laborRate || 0),
            // No `|| 8`. Edit Process Cost sends the selected machine's real
            // shifts_per_day x hours_per_shift, or nothing when that machine has
            // no shift pattern on file. Defaulting wrote a fabricated 8 on every
            // line — and nothing reads this column anyway (the engine declares
            // the field but no calculation uses it).
            shiftPatternHoursPerDay: data.shiftPatternHoursPerDay,
            setupManning: data.setupManning,
            setupTime: data.setupTime,
            batchSize: data.batchSize,
            heads: data.heads,
            cycleTime: data.cycleTime,
            // The calculator and run the cycle was computed with, or none for a typed cycle (migration 1097).
            ...(data as { calculation: LineCalculation }).calculation,
            partsPerCycle: data.partsPerCycle,
            scrap: data.scrap,
          },
        });
      } else {
        await createProcCost.mutateAsync({
          bomItemId: item.id,
          opNbr: data.opNbr,
          processGroup: data.group,
          category: data.category,
          processRoute: data.processRoute,
          operation: data.operation,
          location: data.location || undefined,
          mhrId: data.mhrId || undefined,
          benchmarkMhrId: data.benchmarkMhrId || undefined,
          lhrId: data.lhrId || undefined,
          benchmarkLhrId: data.benchmarkLhrId || undefined,
          directRate: toNativeLocal(data.directRate || data.laborRate || 0),
          indirectRate: data.indirectRate || 0,
          fringeRate: data.fringeRate || 0,
          machineRate: toNativeLocal(data.machineRate || 0),
          machineValue: toNativeLocal(data.machineValue || 0),
          laborRate: toNativeLocal(data.laborRate || 0),
          // Same as the update path above — no fabricated default.
          shiftPatternHoursPerDay: data.shiftPatternHoursPerDay,
          setupManning: data.setupManning,
          setupTime: data.setupTime,
          batchSize: data.batchSize,
          heads: data.heads,
          cycleTime: data.cycleTime,
          // The calculator and run the cycle was computed with, or none for a typed cycle (migration 1097).
          ...(data as { calculation: LineCalculation }).calculation,
          partsPerCycle: data.partsPerCycle,
          scrap: data.scrap,
          isActive: true,
        });
      }
      setProcDialogOpen(false);
      setProcDialogPrefill(null);
    } catch { /* errors surfaced by mutation hooks */ }
  };

  if (isLoading) return (
    <div className="py-10 text-center text-sm text-muted-foreground">Calculating cost…</div>
  );
  if (!cost || !eff) return (
    <div className="py-10 px-4 text-center text-sm text-muted-foreground">
      Run Auto-Fill to generate cost estimate.
    </div>
  );

  // Whether this part's scenario has actually been applied — stated by the
  // backend (scenarioReady false carries 'materialRecord' in missingInputs), not
  // re-derived here. Nothing costed and no operation sequence is shown until it
  // is true; a route preview used to be drawn from the comparison engine in the
  // meantime, which put an operation list and a total cycle time on screen for a
  // scenario that had never been applied.
  const isScenarioReady = cost.scenarioReady !== false;
  const costedFrom = costGeometryText((item.scenarioOverrides?.['appliedScenario'] as AppliedScenarioState | undefined)?.geometry);

  const sym = cost.currencySymbol ?? '$';
  const showUsd = (cost.currency ?? 'INR') !== 'USD';
  // amount_usd × fromUsd = amount in `sym`'s currency — for converting fields
  // that are ALWAYS stored in USD regardless of factory (raw material/
  // packaging/procured/tooling/process-cost records). Deliberately NOT
  // derived from cost.toUsdRate (that rate converts the factory's own
  // native-currency figures already embedded in `cost`, a different
  // conversion — conflating the two is exactly how a real $1.175/kg got
  // relabeled ₹1.175/kg instead of converted). See cost-breakdown.dto.ts's
  // usdToDisplayRate doc comment.
  const fromUsd = cost.usdToDisplayRate ?? 1;
  // A real, non-zero cost this small (e.g. Hole Extrusion (Burring) at
  // $0.28/hr machine + $1.73/hr labour, 2.1s cycle, batch 250 — a genuine
  // ~$0.0019/part) rounds to "$0.00" at the default 2dp, reading as broken/
  // missing rather than a real, correctly-computed tiny figure. Bump
  // precision automatically whenever 2dp would otherwise hide it — every
  // caller across this page benefits without needing its own fix.
  const fmtL = (v: number, d = 2) => {
    const effectiveD = v > 0 && v < 0.01 && d <= 2 ? 4 : d;
    return `${sym}${v.toLocaleString(undefined, { minimumFractionDigits: effectiveD, maximumFractionDigits: effectiveD })}`;
  };
  const fmtUsd = (v: number) =>
    `$${(v / fromUsd).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  // Grand total: engine estimate (process + material) + stored records converted to factory currency
  const hasStoredMat = (storedRawMat?.records?.length ?? 0) > 0;
  // The material side is settled: a material record, or an assembly's or a weldment's material being its parts' (the cost summary says so;
  // each part's is in the BOM roll-up), so its own joining or welding counts without a record of its own.
  const materialSettled = isMaterialSettled(storedRawMat?.records.length ?? 0, cost);
  const storedMatTotal = (storedRawMat?.records ?? []).reduce((s, r: { totalCost?: number | null }) => s + (r.totalCost ?? 0), 0) * fromUsd;
  const packagingTotal = (storedPackaging?.items ?? []).reduce((s, i: { totalCost?: number | null }) => s + (i.totalCost ?? 0), 0) * fromUsd;
  const procuredTotal = (storedProcured?.items ?? []).reduce((s, p: any) => {
    const base = Number(p.unitCost ?? 0) * Number(p.quantity ?? 1);
    return s + base * (1 + Number(p.scrapPercentage ?? 0) / 100 + Number(p.overheadPercentage ?? 0) / 100);
  }, 0) * fromUsd;
  const toolingTotal = (storedTooling?.records ?? []).reduce((s, r: { totalCost?: number | null }) => s + (r.totalCost ?? 0), 0) * fromUsd;
  // ── Stored process records ────────────────────────────────────────────────
  // The costing inputs THIS view is being priced at. `cost.batchSize` is the
  // backend's resolved effective batch (request -> scenario override ->
  // canonical default), which is also the number printed in the header and in
  // each row's "Setup (... ÷ N)" label — so the arithmetic below and the label
  // above it can no longer describe different batches. Falls back to the
  // requested prop only before the first cost-summary response lands.
  const effBatchSize = cost.batchSize;
  const effectiveCostingInputs = { batchSize: effBatchSize, location: factory };

  // One resolution for BOTH the grand total and the per-row display. These used
  // to be two hand-synchronised copies of the same arithmetic, kept in step only
  // by a comment warning that letting them drift would stop the row percentages
  // summing to 100%. See lib/costing/stored-process-lines.ts.
  const storedProcessLines = resolveStoredProcessLines(
    sortedStoredProcs as StoredProcessRow[],
    eff.lines,
    effectiveCostingInputs,
  );
  const storedLineById = new Map<string, (typeof storedProcessLines)[number]>(
    storedProcessLines.map((l) => [String(l.row.id), l]),
  );
  const hasStoredProcs = sortedStoredProcs.length > 0;
  // Process costs are only valid when a material is present — every process parameter
  // (laser speed, press brake tonnage, cycle time derating) was computed from that
  // material. If the material record is deleted, stored process costs are stale and
  // must not contribute to the total until material is re-applied.
  // Process costs are only valid when a committed material record exists — machine
  // selection, laser speed, press-brake tonnage, and LHR derating all depend on
  // material family and thickness. Without a raw-material record there is no basis
  // for any dollar figure, so the total process contribution is $0.
  //
  // The one addition to that rule: a saved row is a SNAPSHOT of what an operation
  // cost under the inputs in force when the route was applied. When those inputs
  // no longer match the scenario being viewed, the snapshot answers a different
  // question, so the freshly computed engine result wins instead of being
  // silently overridden by it.
  const processTotal = selectProcessTotal({
    hasStoredMaterial: materialSettled,
    storedLines: storedProcessLines,
    engineTotalProcess: eff.totalProcess,
  });
  // Units differ by source and must be converted accordingly: stored records are
  // persisted in USD, while the engine result is already in factory currency.
  const totalProcessCombined = processTotal.source === 'stored'
    ? processTotal.total * fromUsd
    : processTotal.total;
  // When no material record exists, use $0 for the material component — do not silently
  // include the engine's estimate while "No raw materials added yet" is displayed.
  const matComponent = hasStoredMat ? storedMatTotal : 0;
  const grandTotal = matComponent + totalProcessCombined + packagingTotal + procuredTotal + toolingTotal;
  // What the ex-works quote is worked out from: the same figures this tab prints (its material, its process total and the total above), so the
  // quote's part cost is always the Total Manufacturing Cost on screen. Nothing to quote until a scenario is applied and it has a cost.
  const quoteBases = isScenarioReady && grandTotal > 0 ? { material: matComponent, process: totalProcessCombined, partCost: grandTotal } : null;
  const quoteDisplay = { format: (v: number) => fmtL(v), ...(showUsd ? { formatUsd: fmtUsd } : {}) };


  const SectionHeader = ({ label }: { label: string }) => (
    <div className="px-0 pt-4 pb-1">
      <span className="text-xs font-bold uppercase tracking-widest text-muted-foreground">{label}</span>
    </div>
  );

  const TotalRow = ({ label, value, pct }: { label: string; value: number; pct: number }) => (
    <div className="flex items-baseline justify-between py-2.5 border-t border-border mt-1">
      <span className="text-sm font-bold text-foreground">{label}</span>
      <div className="shrink-0 text-right">
        <span className="text-sm font-bold tabular-nums text-foreground">{fmtL(value)}</span>
        <span className="text-xs text-muted-foreground tabular-nums ml-2">{pct.toFixed(1)}%</span>
      </div>
    </div>
  );

  return (
    <div className="px-4 pb-4">

      {/* ── Applied route label ── The route is named by its id; the comparison recomputes the machine it picks, the saved rows keep the
          one that was costed. When they differ, say so: the lines below are costed on the saved machine until Apply runs again. */}
      {appliedRoute && (
        <div className="pt-3 pb-1 text-xs text-muted-foreground">
          Route: <span className="font-semibold text-foreground">{appliedRoute.routeLabel}</span>
          {/* How many times the part is held on the route's machines, as the route list writes it. */}
          {fmtSetups(appliedRoute.setupCount, appliedRoute.setupsByMachine) && (
            <span data-testid="route-setups"> · {fmtSetups(appliedRoute.setupCount, appliedRoute.setupsByMachine)}</span>
          )}
          {routeMachineDrift(appliedRoute.processLines, (existingProcRecords?.records ?? []).filter((r) => r.isActive)).map((d) => (
            <div key={`${d.process}-${d.applied}-${d.now}`} className="mt-0.5 text-amber-600 dark:text-amber-500">
              {d.process} is costed on {d.applied}, as applied. This route now picks {d.now} (its inputs changed since); Apply again to cost it there.
            </div>
          ))}
        </div>
      )}


      {/* ── Grand total header ──
          costStatus === 'incomplete' means at least one required process has
          an unresolved physicsGap (see backend CostStatus's doc comment) —
          grandTotal below still sums whatever DID resolve, for engineering
          inspection, but it is a partial figure, not a real quote. Surfacing
          this next to the number itself (not just as a warning further down)
          so it can never be read as "the part costs $X" when it doesn't yet. */}
      <div className="flex items-start justify-between pt-3 pb-2 border-b-2 border-border">
        <div>
          <div className="flex items-center gap-1.5">
            <p className="text-sm font-bold text-foreground">Total Manufacturing Cost</p>
            {isScenarioReady && cost.costStatus === 'incomplete' && (
              <span
                className="text-[10px] font-semibold uppercase tracking-wide text-destructive border border-destructive/40 rounded px-1 py-0.5"
                title={cost.incompleteProcesses?.length ? `Unresolved: ${cost.incompleteProcesses.join(', ')}` : undefined}
              >
                Incomplete
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">1 pc · batch {cost.batchSize}</p>
          {/* Where the geometry behind this saved cost came from, as recorded when it was applied */}
          {isScenarioReady && costedFrom && (
            <p data-testid="cost-geometry" title={costedFrom.detail} className={cn('text-xs mt-0.5', costedFrom.attention ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
              {costedFrom.text}
            </p>
          )}
          {isScenarioReady && <QuoteValidationNote validation={cost.validation} />}
          {isScenarioReady && cost.costStatus === 'incomplete' && !!cost.incompleteProcesses?.length && (
            <p className="text-[10px] text-destructive mt-0.5 max-w-[220px]">
              Partial total — {cost.incompleteProcesses.join(', ')} unresolved
            </p>
          )}
        </div>
        <div className="text-right shrink-0 ml-4">
          {isScenarioReady ? (
            <>
              <p className={cn(
                'text-2xl font-bold tabular-nums leading-tight',
                cost.costStatus === 'incomplete' ? 'text-destructive' : hasAnyOverride ? 'text-amber-500' : 'text-foreground',
              )}>
                {fmtL(grandTotal)}
              </p>
              {showUsd && <p className="text-sm text-muted-foreground tabular-nums mt-0.5">{fmtUsd(grandTotal)}</p>}
              <ExWorksQuoteHeadline factory={factory} bases={quoteBases} display={quoteDisplay} />
            </>
          ) : (
            <>
              <p className="text-2xl font-bold tabular-nums leading-tight text-muted-foreground/30">—</p>
              <p className="text-[10px] text-amber-500 mt-0.5">Set material to quote</p>
            </>
          )}
        </div>
      </div>

      {/* ── Ex-works quote ── right under the total it is built on: that total as the part cost, plus what this factory adds to it at its
          quote rates, every line. It stood at the foot of the panel, below every cost section, where it was not found. ── */}
      <ExWorksQuoteSection factory={factory} bases={quoteBases} display={quoteDisplay} partial={cost.costStatus === 'incomplete'} />

      {/* ── The cost sections below are the working view; the applied cost as a full table opens from here. ── */}
      <CostTablePanel itemId={item.id} refreshKey={costUpdatedAt} display={{ symbol: sym, fromUsd }} />

      {/* ── DIRECT MATERIAL ── editable via RawMaterialsSection ── */}
      <SectionHeader label="Direct Material Costs" />

      {/* Estimated row (shown when no DB records exist yet — gives the user context) */}
      {cost.materialOfParts ? (
        <div className="pl-2 pb-2 text-xs text-muted-foreground">
          Its material is its parts&apos;: each part&apos;s is costed on the part and added once by the BOM roll-up, so this has none of its own.
        </div>
      ) : !isScenarioReady ? (
        <div className="pl-2 pb-2">
          <div className="rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
            Apply a material grade — engine will price this part from your DB rates
          </div>
        </div>
      ) : cost.materialSource === 'default' && !matRateOverride && !materialSettled ? (
        <div className="pl-5 pb-2">
          <div className="flex items-center gap-2 text-xs text-amber-600 dark:text-amber-400">
            <span className="text-amber-500">(est.)</span>
            <span>{fmt(cost.grossWeightKg, 3)} kg × {sym}{eff.matRate.toFixed(2)}/kg — add material records below to replace this estimate</span>
          </div>
        </div>
      ) : null}

      {/* Editable raw material records — principal-engineer-grade calculator */}
      <div className="-mx-4">
        <RawMaterialsSection
          bomItemId={item.id}
          bomItem={item}
          location={factory}
          {...(cost.sandCasting ? {
            // A sand casting's metal: the balance and the calculators behind the material line (metal, risers, gating, core sand).
            breakdownDetail: (
              <div className="space-y-2 pt-2">
                <SandMetalBalance runs={cost.calculatorRuns} />
                <SandCalculatorRuns bomItemId={item.id} runs={splitSandRuns(cost.calculatorRuns).material} />
              </div>
            ),
          } : {})}
          batchSize={effBatchSize}
          {...(batchSize !== undefined ? { costBatchSize: batchSize } : {})}
          compact
          currencySymbol={sym}
          conversionRate={fromUsd}
          onAllMaterialsDeleted={() => {
            // Cascade-delete auto-generated process records — they were computed from
            // the material that was just removed and are now stale. isOverride records
            // (manually entered by the engineer) are intentionally preserved.
            const autoRecords = sortedStoredProcs.filter((p: any) => !p.isOverride);
            for (const rec of autoRecords) {
              deleteProcCost.mutate(rec.id);
            }
          }}
        />
      </div>

      {/* An insert-molded part: the press the engine chose and the shot it times (the inserts are entered in the Cost Guide). */}
      {cost.insertMolding && (
        <>
          <SectionHeader label="Insert Molding Cycle" />
          <div className="pb-2"><InsertMoldingCycle insertMolding={cost.insertMolding} /></div>
        </>
      )}
      {/* A multi-shot part: the press the engine chose, each shot's cycle and the cycle they make (the shots are entered in the Cost Guide). */}
      {cost.multiShot && (
        <>
          <SectionHeader label="Multi-Shot Cycle" />
          <div className="pb-2"><MultiShotCycle multiShot={cost.multiShot} /></div>
        </>
      )}

      {/* ── DIRECT PROCESS COSTS ── engine rows shown only when no stored records exist ── */}
      <SectionHeader label="Direct Process Costs" />

      {/* Stale process costs warning — stored records exist but no material is applied: removed, or never chosen (no material grade) */}
      {!materialSettled && hasStoredProcs && (
        <div className="rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 mb-2 text-xs text-amber-600 dark:text-amber-400">
          {costedGrade(item).trim()
            ? 'Process costs below were computed from a material that was removed — they are excluded from the total. Remove them or add a material to recalculate.'
            : 'The part has no material grade, so the process costs below are excluded from the total. Choose a material grade and Apply to price the part.'}
        </div>
      )}

      {/* The saved operations come from a route that is not one of this part's routes any more (its
          process changed, e.g. Sheet Metal to Machining) and no later Apply replaced them. */}
      {hasStoredProcs && appliedRouteIsStale(persistedAppliedRouteId, comparison?.routes) && (
        <div className="rounded border border-destructive/40 bg-destructive/5 px-3 py-2 mb-2 text-xs text-destructive space-y-0.5">
          <p>These operations are from an earlier route (<strong>{persistedAppliedRouteId}</strong>), not this process. Apply a route to replace them.</p>
          {lastApplyError(item) && <ConciseNote className="opacity-90" text={`Last Apply refused: ${lastApplyError(item) ?? ''}`} />}
        </div>
      )}

      {/* Scenario not applied — no operation list, no cycle times, no totals.
          The backend states this on the response (scenarioReady false, with
          'materialRecord' in missingInputs) and this is the one place that
          decides what to show for it.

          Two blocks used to render here instead: a route preview and a
          cycle-times-only list, both drawn from live engine output with a dash
          in the cost column. They were real calculations, but they presented an
          operation sequence and a total cycle time for a scenario nobody had
          applied — indistinguishable, on screen, from a costed routing whose
          numbers had merely failed to load. The second of the two is now
          unreachable in any case: scenarioReady is false exactly when no
          material record is committed, which is the same condition it tested. */}
      {!isScenarioReady && !hasStoredProcs && (
        <div className="pl-2 pb-2">
          <div className="rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
            Set a material grade, Digital Factory and batch size and press
            <strong> Apply</strong>. The part is analysed first; operations and
            costs are computed from the applied scenario against that
            analysis — never before it.
          </div>
        </div>
      )}

      {/* Material applied, route not. The engine can price this part, but no
          route has been applied, so nothing here is costed — see
          selectProcessTotal, which returns no process total for this state. */}
      {materialSettled && !hasStoredProcs && !isLoadingProcRecords && (
        <div className="pl-2 pb-2">
          <div className="rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
            No process route applied yet. Press <strong>Apply</strong> to
            analyse the part, then compute and save the route for this scenario.
            Process cost is taken from the applied route, never from an
            unapplied estimate.
          </div>
        </div>
      )}

      {/* ── All processes, merged and ordered by real manufacturing sequence —
          NOT by save status. Saved rows (Deburr, Inspect, ...) and not-yet-
          saved/gapped rows (Laser Cutting, Press Brake, ...) used to render as
          two separate, sequential blocks — every saved row before every
          unsaved one, regardless of which actually happens earlier in the
          real process (cut → form → machine → finish → inspect). Confirmed
          live: Deburr/Inspect (finishing/inspection — properly LAST) showed
          at the top with low numbers just because they were saved, while
          Laser Cutting/Press Brake (cutting/forming — properly FIRST) were
          pushed to the bottom just because they weren't. Both row "kinds"
          are merged into one array by sequenceProcessRows (lib/routing/
          process-sequence.ts), which orders them from the real persisted
          op_nbr and the real engine processLines order — so the sequence is
          right regardless of which lines happen to be saved, AND regardless
          of which machine class produced them. */}
      {(() => {
        // Gated on !isLoadingProcRecords — otherwise, on first paint (before
        // the stored-records query resolves), sortedStoredProcs is
        // momentarily empty and every real engine line would flash as
        // "missing"/"Result Unavailable" for an instant before correcting
        // itself once the real stored rows arrive — reads as "it worked,
        // then reverted to the old data" even though nothing was ever wrong.
        // The Cost Guide lists the APPLIED route and nothing else.
        //
        // Engine lines with no saved counterpart used to be listed here too, as
        // amber "not saved" rows, each carrying a cost. That put operations
        // nobody had applied into the quote — confirmed live: $0.14 of them
        // inside a $0.19 total, on a part whose route had never been applied.
        // Operations come from the applied scenario or they do not appear;
        // when none is applied the prompt above says so. `sequenceProcessRows`
        // still takes the engine lines, which it uses only to ORDER the saved
        // rows into real manufacturing sequence.
        const missingLines: never[] = [];

        // Real sequence, from the two orderings that are already real: each
        // saved row keeps the op_nbr writeProcessLinesAsRecords gave it, and
        // each unsaved line is anchored by the engine's own processLines
        // order. See lib/routing/process-sequence.ts for why the hardcoded
        // machine-class rank table this replaces put a Laser Punch / Plasma /
        // Shear / press-family cutting operation last, behind inspection.
        interface Row { key: string; kind: 'stored'; proc: any; opNbr: number | null }
        const rows: Row[] = sequenceProcessRows(
          sortedStoredProcs as any[],
          missingLines as any[],
          eff?.lines ?? [],
        ).filter((r) => r.kind === 'stored')
          .map((r): Row => ({ key: `stored:${String(r.item.id)}`, kind: 'stored', proc: r.item, opNbr: r.opNbr }));


        // The rows next to each other that one machine makes sit under one header that names the machine once, with what they take
        // together (lib/costing/machine-runs.ts). A row of a machine with one row, or with no machine, is listed as it always was.
        // Where the machine has a line of its own among them (the row named "5 Axis Mill" on the 5 axis mill), that row is the top of
        // its group, with its own Edit and Remove: a header above it would only say its name a second time.
        // What this list reads of a saved row to find its machine and to name it.
        type SavedRow = Parameters<typeof ProcessHierarchyLabel>[0]['proc'] & Parameters<typeof machineDisplayLabel>[0]
          & { id: string | number; machineClass?: string | null; machineRate?: number | null };
        type MachinePick = Parameters<NonNullable<Parameters<typeof MachineSelector>[0]['onApply']>>[0];
        const savedOf = (r: Row): SavedRow => r.proc as SavedRow;
        const runs = machineRuns(rows.map((r) => savedOf(r).mhrId ?? null));
        const ownLines = ownLineOfRuns(runs, (rowAt) => { const r = rows[rowAt]; return !!r && isMachineOwnLine(savedOf(r)); });
        // How many times the part is held for each line, as its engine line states it (step-setups.ts): the applied route's machines.
        const routeMachines = appliedRoute?.setupsByMachine ?? cost?.setupsByMachine;
        const heldOf = rows.map((r) => stepSetups(storedLineById.get(String(savedOf(r).id))?.matchedEngineLine ?? undefined, routeMachines));
        // A machine's setups for the whole part, as the route states them (setupsByMachine): said on its header. Each row keeps its own.
        const machineSetupsOf = (start: number, size: number): string | null => {
          for (const r of rows.slice(start, start + size)) {
            const line = storedLineById.get(String(savedOf(r).id))?.matchedEngineLine;
            const machineClass = line?.machineClass ?? savedOf(r).machineClass;
            const machine = (routeMachines ?? []).find((m) => m.machineClass === machineClass);
            if (machine) return fmtSetups(machine.setups);
          }
          return null;
        };

        const listed = rows.map((row, rowAt) => {
          const run = runs[rowAt];
          const inGroup = (run?.size ?? 1) > 1;
          // The machine's own line stands on top of its group: named in full, with the machine, as a row on its own is.
          const isTop = !!run && inGroup && ownLines.get(run.start) === rowAt;
          const underHeader = inGroup && !isTop;
          // The saved row's REAL op number, never a render-position relabel —
          // the previous (rowIdx + 1) * 10 printed 40 next to an operation
          // stored as op 10, so the Cost tab and the Process tree disagreed
          // about the same route. An unsaved line genuinely has no op number
          // yet; it is already labelled "not saved"/"Result Unavailable".
          const opNbr = row.opNbr === null ? '' : String(row.opNbr);


        const proc = row.proc;
        // Live engine data for this row's machine class — feature breakdown
        // (cut path, pierces, bends...) and the ⭐/alternatives/"Why" picker are
        // computed from current geometry + MHR data regardless of whether this
        // operation has a saved row, so a saved row can show the exact same
        // rich view as a not-yet-saved one, just persisting picks to ITS OWN
        // record instead of the class-wide machine-override preference.
        //
        // Resolved ONCE, up with the grand total, by
        // lib/costing/stored-process-lines.ts — this row and that total are now
        // literally the same numbers rather than two copies of one formula.
        const resolved = storedLineById.get(String(proc.id));
        const matchedEngineLine = resolved?.matchedEngineLine ?? undefined;
        const ms = matchedEngineLine?.machineSelection;
        // The calculation behind each cycle this row can show: the live engine line's (the part as costed now) and the one saved with the row
        // (migration 1097). The calculator opens on the one behind the cycle it opens with, else the other: a saved line has its own
        // calculator and inputs even when no live line matches it (another process chosen, the part not costed), never a catalog guess.
        const liveCalculation = calculationOfLine(matchedEngineLine);
        const savedCalculation = calculationOfRecord(proc as Partial<LineCalculation>);
        const liveSeed = seedOfCalculation(liveCalculation) ?? (matchedEngineLine?.calculatorId ? engineCalculators[matchedEngineLine.calculatorId] : undefined);
        const savedSeed = seedOfCalculation(savedCalculation);
        const calculatorSeedFor = (liveCycle: boolean) => (liveCycle ? liveSeed ?? savedSeed : savedSeed ?? liveSeed);
        // The line was saved with an earlier version of its calculator (its formulas have changed since): said on the row, so its saved figure
        // and the Edit dialog's saved calculation are not taken for the current ones. Apply saves the line again with the calculator as it is.
        const calculatorChanged = calculatorChangedSince(savedCalculation, liveCalculation);

        // Still needed on its own: the Cycle Time calculator popup below opens
        // seeded with the live geometry-derived value (see its use), not the
        // stored one. Why live wins is documented in stored-process-lines.ts.
        const liveCycleSec = matchedEngineLine ? matchedEngineLine.cycleTimeMin * 60 : null;
        const liveCandidate = resolved?.liveCandidate ?? null;
        const machineRate  = resolved?.machineRate ?? 0;
        const liveMachineName = resolved?.liveMachineName ?? null;
        const laborRate    = resolved?.laborRate ?? 0;
        const setupMin     = resolved?.setupMin ?? 0;
        const setupManning = resolved?.setupManning ?? 1;
        // The CURRENT effective batch, not the one frozen into the saved row.
        // This is the denominator printed in the Setup line below, and it is now
        // the same one the arithmetic actually divides by — the two used to
        // disagree whenever Batch Size had changed since the route was applied.
        const batch        = resolved?.batchSize ?? effBatchSize;
        const cycleSec     = resolved?.cycleSec ?? 0;
        const heads        = resolved?.heads ?? 1;
        const ppc          = resolved?.partsPerCycle ?? 1;
        const scrap        = resolved?.scrap ?? 0;
        const setupPerPart = resolved?.setupPerPart ?? 0;
        const cyclePerPart = resolved?.cyclePerPart ?? 0;
        // Charged beyond machine and crew time (a furnace's electricity, a coating): with the line, not from its rates.
        const otherPerPart = resolved?.otherPerPart ?? 0;
        // Always derive from setupPerPart/cyclePerPart — the SAME values the
        // Setup/Run rows below display — rather than ever substituting the
        // stored proc.totalCostPerPart. That stored field previously won
        // whenever neither cycle time nor machine rate had been live-
        // substituted, on the theory that it was "the same number the shared
        // ProcessCostCalculationEngine computed at save time" — but a row
        // auto-created for a newly-applied route (confirmed: e.g. this
        // part's waterjet_cutting/press_brake/deburring/tapping rows after
        // switching routes) can have totalCostPerPart still 0/null despite
        // real, non-zero setupPerPart+cyclePerPart — showing "$0.00 · 0.0%"
        // in the header while Setup/Run just below it showed real numbers,
        // an internally-inconsistent, obviously-wrong result. Recomputing
        // unconditionally can only ever match what's already displayed.
        const procCost     = (setupPerPart + cyclePerPart + otherPerPart) * (1 + scrap / 100) * fromUsd;
        const cycleMin     = cycleSec ? formatCycleMin(cycleSec / 60) : null;
        const held         = heldOf[rowAt] ?? null;
        const isExpanded   = expandedProcs.has(`stored:${proc.id}`);
        // What the row says under its name: the machine (its header says it where it has one), the cycle, the setups.
        const rowFacts: { key: string; node: ReactNode }[] = [
          ...(underHeader ? [] : [{ key: 'machine', node: <span className="truncate">{liveMachineName ?? machineDisplayLabel(proc)}</span> }]),
          ...(cycleMin ? [{ key: 'cycle', node: <span>{cycleMin}</span> }] : []),
          ...(held ? [{ key: 'setups', node: <span data-testid="line-setups" title={held.why}>{held.text}</span> }] : []),
        ];
        // What a machine pick writes to this saved row: used by the row's own picker and by its machine's header, which sets the pick
        // on every operation of the machine.
        // candidate.hourlyRate is already converted to the scenario's DISPLAY currency (convertMachineSelectionCost).
        // process_cost_records.machineRate is always USD, and the PUT endpoint re-derives USD itself via toUsdIfProvided, assuming
        // whatever number it's sent is in THIS row's location's own native currency. Dividing by cost.toUsdRate recovers that
        // native-currency figure, but the backend also needs `location` in the payload to know WHICH currency that is; without it
        // (and with the existing row's own location column also often null) it falls back to getCurrencyForLocation('') -> 'USD',
        // making the conversion a no-op and storing the native value verbatim mislabeled USD.
        const machinePickOf = (candidate: MachinePick) => ({
          id: String(savedOf(row).id),
          data: {
            mhrId: candidate?.machineId ?? null,
            benchmarkMhrId: null,
            machineRate: (candidate?.hourlyRate ?? 0) / (cost.toUsdRate ?? 1),
            location: factory,
          } as any,
        });
        const node = (
          <div key={proc.id} className="group/storedrow">
            {/* Row header — click to expand */}
            <div className={`flex items-stretch border-b border-border/20 transition-colors ${isTop ? 'bg-muted/30 hover:bg-muted/40' : 'hover:bg-muted/10'}`}>
              <button
                type="button"
                onClick={() => { toggleProc(`stored:${proc.id}`); }}
                className="flex-1 flex items-baseline justify-between py-2 text-left pl-2 min-w-0"
              >
                <div className="flex-1 min-w-0 pr-2">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-[10px] tabular-nums text-muted-foreground/50 font-mono w-5 shrink-0 text-right">{opNbr}</span>
                    <span className={`text-sm text-foreground min-w-0 ${isTop ? 'font-medium' : ''}`}>
                      {/* Full Process › Category › Operation chain, matching the
                          edit dialog's three pickers — never collapsed to one
                          level (a manually-added line leaves operation blank, an
                          engine line may leave category blank; showing only one
                          level hid which of the three it was). */}
                      {isExpanded ? '▾' : '▸'} <ProcessHierarchyLabel proc={proc} part={underHeader ? 'operation' : 'all'} />
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5 flex-wrap pl-[26px]">
                    {rowFacts.map((fact, factAt) => (
                      <Fragment key={fact.key}>{factAt > 0 && <span aria-hidden>·</span>}{fact.node}</Fragment>
                    ))}
                    {calculatorChanged && (
                      <span
                        className="rounded bg-amber-500/10 px-1.5 py-px text-[10px] font-medium text-amber-700 dark:text-amber-300"
                        title={`Saved with an earlier version of ${matchedEngineLine?.calculatorName ?? 'its calculator'}: its formulas have changed since. Apply to save this line with the calculator as it is now.`}
                      >
                        Earlier calculator · Apply to update
                      </span>
                    )}
                  </div>
                </div>
                <div className="shrink-0 text-right pr-2">
                  <span className="text-sm tabular-nums text-foreground">{fmtL(procCost)}</span>
                  <span className="text-xs text-muted-foreground tabular-nums ml-2">{grandTotal > 0 ? ((procCost / grandTotal) * 100).toFixed(1) : '0.0'}%</span>
                </div>
              </button>
              {/* Always-visible Edit + X delete */}
              <div className="shrink-0 flex items-center gap-0.5 pr-1">
                <button
                  type="button"
                  onClick={() => { const seed = calculatorSeedFor(false); setProcDialogPrefill({ ...proc, engineCalculators, ...(seed ? { engineCalculator: seed } : {}), ...(laborRate > 0 ? { liveLabourRate: laborRate } : {}) }); setProcDialogAutoOpenCalculator(false); setProcDialogOpen(true); }}
                  className="px-1.5 flex items-center text-muted-foreground/60 hover:text-foreground transition-colors"
                  title="Edit"
                >
                  <Edit className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => { deleteProcCost.mutate(proc.id); }}
                  className="px-1 flex items-center text-muted-foreground/30 hover:text-destructive transition-colors"
                  title="Remove"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Expanded calculation breakdown */}
            {isExpanded && (
              <div className="pl-9 pr-4 py-2 bg-muted/10 border-b border-border/20 space-y-3">
                {/* The cycle: the live calculation, each field changeable for this part where the engine applies a part's own values; else the
                    calculation saved with the line (process_cost_records.calculator_run); else, on a line applied before that was kept, the
                    phases its calculator gave (process_cost_records.cycle_phases). */}
                {matchedEngineLine?.camTime ? (
                  // A milled line its CAM program times: the program's operations, in place of the cycle-time calculator.
                  <CamTimePanel cam={matchedEngineLine.camTime} lineMin={matchedEngineLine.cycleTimeMin} />
                ) : matchedEngineLine?.calculationTrace && cycleFields(matchedEngineLine.calculationTrace) ? (
                  <CycleCalculator trace={matchedEngineLine.calculationTrace} bomItemId={item.id} calculator={matchedEngineLine.calculatorName ?? null} />
                ) : savedCalculation?.calculatorRun && cycleFields(savedCalculation.calculatorRun.trace) ? (
                  // No live line: the calculation the row was saved with, as it ran (a part's own values are set on the live calculation).
                  <CycleCalculator trace={savedCalculation.calculatorRun.trace} bomItemId={item.id} calculator={null} />
                ) : (() => {
                  const phases = (proc as StoredProcessRow).cyclePhases ?? [];
                  return phases.length > 0 && (
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">Cycle</div>
                    {phases.map((ph) => (
                      <div key={ph.name} className="flex justify-between gap-2 text-xs py-0.5 border-b border-border/10 last:border-0">
                        <span className="truncate">{ph.name}</span>
                        <span className="text-muted-foreground tabular-nums shrink-0">{formatFieldValue(ph.seconds)} s</span>
                      </div>
                    ))}
                  </div>
                  );
                })()}
                {/* The catalog operation per feature a forming line performs in
                    one go (a casting shot): its real operations, with counts. */}
                {(matchedEngineLine?.featureOperations?.length ?? 0) > 0 && (
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">Operations</div>
                    {matchedEngineLine!.featureOperations!.map((g) => (
                      <div key={`${g.operation ?? '-'}//${g.featureType}//${g.reason}`} className="flex justify-between gap-2 text-xs font-mono" title={g.reason}>
                        <span className="truncate">{g.operation ?? 'Operation not determined'} // {g.featureType}</span>
                        <span className="text-muted-foreground tabular-nums">[{g.instances.length}]</span>
                      </div>
                    ))}
                  </div>
                )}
                {matchedEngineLine?.machineChoice && (
                  <MachineChoicePanel choice={matchedEngineLine.machineChoice} currencySymbol={sym} />
                )}
                {/* Machine — the same ⭐ recommended/alternatives/"Why" picker as the live
                    engine rows, persisting picks to THIS saved row (via onApply) instead
                    of the class-wide machine-override preference. When this operation has
                    no live engine counterpart (e.g. Hand Deburring — genuinely manual, no
                    machine class to match), there's no candidate list to offer inline —
                    show the saved machine/rate read-only and point to Edit to change it,
                    rather than an inline picker with no way to filter by the right class. */}
                {ms ? (
                  <MachineSelector
                    itemId={item.id}
                    processKey={proc.machineClass ?? ''}
                    selection={ms}
                    currencySymbol={sym}
                    conversionRate={fromUsd}
                    location={factory}
                    currentMachine={{ mhrId: proc.mhrId ?? null, machineName: proc.machineName ?? null, machineRate: proc.machineRate ?? null }}
                    savedExplanation={proc.mhrId ? matchedEngineLine?.savedMachineExplanations?.[proc.mhrId] ?? null : null}
                    applyPending={updateProcCost.isPending}
                    applyError={updateProcCost.isError}
                    onApply={(candidate) => {
                      updateProcCost.mutate(machinePickOf(candidate));
                      if (proc.machineClass) {
                        savedLineMachineOverride.mutate({ processKey: proc.machineClass, mhrRecordId: candidate?.machineId ?? null });
                      }
                    }}
                  />
                ) : (
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs text-foreground min-w-0 truncate">
                      {proc.machineName ?? 'Manual rate — not linked to a machine'}
                    </span>
                    <span className="text-[10px] text-muted-foreground shrink-0">
                      {sym}{(machineRate * fromUsd).toFixed(2)}/hr · Edit to change
                    </span>
                  </div>
                )}
                {laborRate > 0 && (
                  <div className="flex items-baseline justify-between gap-2 min-w-0">
                    <span className="text-xs text-muted-foreground truncate min-w-0">Labour Rate</span>
                    <span className="text-xs tabular-nums text-foreground shrink-0">{sym}{(laborRate * fromUsd).toFixed(0)}/hr</span>
                  </div>
                )}
                {/* Cycle Time — with calculator button */}
                <div className="flex items-baseline justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-1 min-w-0">
                    <span className="text-xs text-muted-foreground truncate min-w-0">Cycle Time</span>
                    <button
                      type="button"
                      onClick={() => {
                        // proc.cycleTime is whatever was last saved — stale the
                        // moment the geometry-driven engine's cycle-time formula
                        // improves (see liveCycleSec's own comment above). The
                        // read-only value just below already prefers
                        // liveCycleSec; the calculator popup must open with the
                        // SAME real, database-driven value, not the stale one.
                        // featureBreakdown (when present, e.g. Inspection) feeds
                        // the "Sheet Metal - Inspection" calculator's fields —
                        // same real per-feature counts/times already shown in
                        // the Feature breakdown panel, not re-derived here.
                        setProcDialogPrefill({
                          // At the precision process_cost_records.cycle_time stores (NUMERIC(12,4)):
                          // two decimals turned a 0.0041 s melting share into 0.
                          // The live cycle comes with the live line's calculation (none when that line has no trace): the run behind the cycle shown.
                          ...(liveCycleSec != null ? { ...proc, cycleTime: storableCycleSec(liveCycleSec), ...(liveCalculation ?? NO_CALCULATION) } : proc),
                          ...(matchedEngineLine?.featureBreakdown ? { featureBreakdown: matchedEngineLine.featureBreakdown } : {}),
                          // The labour rate the engine costed this line with, for a line that has no machine.
                          ...(laborRate > 0 ? { liveLabourRate: laborRate } : {}),
                          // The line's cycle was computed BY a database calculator: open that calculator with the inputs it ran on,
                          // their sources, and the lookup rows they came from (the live run behind a live cycle, else the saved one).
                          ...(calculatorSeedFor(liveCycleSec != null) ? { engineCalculator: calculatorSeedFor(liveCycleSec != null) } : {}),
                          // Every other machining line's calculator too, so picking a
                          // different calculator in the dropdown opens it with the
                          // inputs the engine used for that line.
                          engineCalculators,
                        });
                        setProcDialogAutoOpenCalculator(true);
                        setProcDialogOpen(true);
                      }}
                      className="text-muted-foreground/40 hover:text-primary transition-colors shrink-0"
                      title="Open in process calculator"
                    >
                      <Calculator className="h-3 w-3" />
                    </button>
                  </div>
                  <span className="text-xs tabular-nums text-foreground shrink-0">{cycleMin ?? '—'}</span>
                </div>
                {/* Why this cycle time: every input with its source (CAD /
                    lookup table / machine record / disclosed assumption) and
                    each formula, straight from the engine line that computed it. */}
                {matchedEngineLine && (cost.sandCasting
                  // A sand line's inputs read from a plant variable can be set for this part, under the input.
                  ? <SandLineTrace bomItemId={item.id} line={matchedEngineLine} />
                  : <CalculationTracePanel line={matchedEngineLine} />)}
                {/* No live line: why the saved cycle is what it is, from the calculation saved with the row. */}
                {!matchedEngineLine && savedCalculation?.calculatorRun && (
                  <CalculationTracePanel line={{
                    calculationTrace: savedCalculation.calculatorRun.trace,
                    ...(savedCalculation.calculatorId ? { calculatorId: savedCalculation.calculatorId } : {}),
                    ...(savedCalculation.calculatorVersion != null ? { calculatorVersion: savedCalculation.calculatorVersion } : {}),
                  }} />
                )}
                {/* The moulding line: how the part was measured, cavities, cores, and the other moulding machines compared. */}
                {cost.sandCasting && matchedEngineLine?.process === cost.sandCasting.mouldingProcess && <SandMouldingDetail route={cost.sandCasting} />}
                {(heads > 1 || ppc > 1) && (
                  <div className="flex items-baseline justify-between gap-2 min-w-0">
                    <span className="text-xs text-muted-foreground truncate min-w-0">Heads × Parts/Cycle</span>
                    <span className="text-xs tabular-nums text-foreground shrink-0">{heads} × {ppc}</span>
                  </div>
                )}
                <div className="flex items-baseline justify-between gap-2 min-w-0 border-t border-border/20 pt-1">
                  <span className="text-xs text-muted-foreground truncate min-w-0">
                    Setup ({setupMin.toFixed(1)} min{setupManning > 1 ? ` × ${String(setupManning)} op` : ''} ÷ {batch})
                    {/* Where the setup time came from — a class default must never
                        read as if it were this machine's own measured setup.
                        Sourced from the live engine line, which discloses the tier
                        it resolved (see resolveSetupMinutes on the backend). */}
                    {matchedEngineLine?.setupTimeSource === 'machine' && (
                      <span className="ml-1 text-[10px] text-emerald-500/80">· machine spec</span>
                    )}
                    {matchedEngineLine?.setupTimeSource === 'operation_lookup' && (
                      <span className="ml-1 text-[10px] text-muted-foreground/70">· per-operation</span>
                    )}
                    {matchedEngineLine?.setupTimeSource === 'none' && (
                      <span className="ml-1 text-[10px] text-amber-500/90" title="No real setup_time_hr on file for this machine and no per-operation row — setup is not costed.">
                        · setup not costed
                      </span>
                    )}
                  </span>
                  <span className="text-xs tabular-nums text-foreground shrink-0">{fmtL(setupPerPart * fromUsd)}</span>
                </div>
                <div className="flex items-baseline justify-between gap-2 min-w-0">
                  <span className="text-xs text-muted-foreground truncate min-w-0">Run</span>
                  <span className="text-xs tabular-nums text-foreground shrink-0">{fmtL(cyclePerPart * fromUsd)}</span>
                </div>
                {otherPerPart > 0 && (
                  <div className="flex items-baseline justify-between gap-2 min-w-0" title={matchedEngineLine?.otherCostDetail ?? undefined}>
                    <span className="text-xs text-muted-foreground truncate min-w-0">Energy and consumables{matchedEngineLine?.otherCostDetail ? ` (${matchedEngineLine.otherCostDetail})` : ''}</span>
                    <span className="text-xs tabular-nums text-foreground shrink-0">{fmtL(otherPerPart * fromUsd)}</span>
                  </div>
                )}
                {scrap > 0 && (
                  <div className="flex items-baseline justify-between gap-2 min-w-0">
                    <span className="text-xs text-muted-foreground truncate min-w-0">Scrap ({scrap}%)</span>
                    <span className="text-xs tabular-nums text-foreground shrink-0">+{fmtL((setupPerPart + cyclePerPart) * (scrap / 100) * fromUsd)}</span>
                  </div>
                )}
                {/* The cutting tools a machining line uses: what its tool wear (in the consumables above) is made of. */}
                {/* A CAM-timed line lists them when they are its programs' own tools, each costed for its time at feed (generated programs
                    name their tools); the calculators' tools, standing in for a program that names none, are not listed. */}
                {(!matchedEngineLine?.camTime || matchedEngineLine.camTime.operations.some((o) => o.tool)) && <MachiningToolList tools={matchedEngineLine?.tools} money={(usd) => { const v = usd * fromUsd; return fmtL(v, Math.abs(v) < 1 ? 4 : 2); }} />}

                {/* Real clamp/shot tonnage math for this machine — same
                    formula and per-polymer-family clamp-factor table
                    (resolveMaterialClampFactor, machine-selector-im.ts)
                    evaluateIMCandidate uses to score/accept machines during
                    route comparison, now also shown for the actual applied
                    quote instead of only in the Process tab's route-compare
                    cards. cost.injectionMolding only exists on an
                    injection-molded quote — its own presence is the gate, no
                    separate family check needed. Scoped to the real IM
                    machine-class rows (Mold Setup/Injection/Packing/Cooling/
                    Ejection) — an Inspection or manual-rate row has no clamp
                    tonnage to show. */}
                {cost.injectionMolding && IM_MACHINE_CLASSES.has(proc.machineClass ?? '') && (
                  <div className="border-t border-border/20 pt-1.5 space-y-1">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                      Tonnage / Clamp Force
                    </p>
                    {cost.injectionMolding.clampRequiredT != null ? (
                      <div className="flex items-baseline justify-between gap-2 min-w-0">
                        <span className="text-xs text-muted-foreground truncate min-w-0">
                          Required{cost.injectionMolding.flowClass && cost.injectionMolding.cavityPressureMpa != null
                            ? ` (${fmt(cost.injectionMolding.projectedAreaCm2, 0)} cm² × ${cost.injectionMolding.cavityCount} cav × ${fmt(cost.injectionMolding.cavityPressureMpa, 1)} MPa, ${cost.injectionMolding.flowClass} flow)`
                            : ''}
                        </span>
                        <span className="text-xs tabular-nums text-foreground shrink-0">
                          {fmt(cost.injectionMolding.clampRequiredT, 0)}T
                        </span>
                      </div>
                    ) : null}
                    {cost.injectionMolding.clampTrace && (
                      <p className={cn('text-[11px] leading-snug', cost.injectionMolding.clampRequiredT != null ? 'text-muted-foreground/70' : 'italic text-muted-foreground/60')}>
                        {cost.injectionMolding.clampTrace}
                      </p>
                    )}
                    {cost.injectionMolding.clampMachineT != null && (
                      <div className="flex items-baseline justify-between gap-2 min-w-0">
                        <span className="text-xs text-muted-foreground truncate min-w-0">Machine capacity</span>
                        <span className="text-xs tabular-nums text-foreground shrink-0">
                          {fmt(cost.injectionMolding.clampMachineT, 0)}T
                        </span>
                      </div>
                    )}
                    {cost.injectionMolding.clampUtilPct != null && (
                      <div className="flex items-baseline justify-between gap-2 min-w-0">
                        <span className="text-xs text-muted-foreground truncate min-w-0">Clamp utilization</span>
                        <span className={cn(
                          'text-xs tabular-nums shrink-0',
                          cost.injectionMolding.clampUtilPct > 100 ? 'text-red-500 font-medium' : 'text-foreground',
                        )}>
                          {fmt(cost.injectionMolding.clampUtilPct, 0)}%
                          {cost.injectionMolding.clampUtilPct > 100 ? ' — over capacity' : ''}
                        </span>
                      </div>
                    )}
                    {cost.injectionMolding.shotRequiredG != null && cost.injectionMolding.shotMachineG != null && (
                      <div className="flex items-baseline justify-between gap-2 min-w-0">
                        <span className="text-xs text-muted-foreground truncate min-w-0">Shot required / machine</span>
                        <span className="text-xs tabular-nums text-foreground shrink-0">
                          {fmt(cost.injectionMolding.shotRequiredG, 0)}g / {fmt(cost.injectionMolding.shotMachineG, 0)}g
                          {cost.injectionMolding.shotUtilPct != null ? ` (${fmt(cost.injectionMolding.shotUtilPct, 0)}%)` : ''}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Full real machine specification behind this line — every
                    staged field for the machine actually costed, not a curated
                    subset. Reuses the same reference-detail endpoint and
                    labeller the MHR admin form uses, so a new field in the
                    machine library appears here with no code change. Fetches
                    only when opened. */}
                <div className="border-t border-border/20 pt-1.5">
                  <MachineSpecPanel
                    mhrId={proc.mhrId ?? liveCandidate?.machineId ?? null}
                    machineName={proc.machineName ?? liveMachineName}
                    alreadyShown={{
                      // Already displayed on this row, immediately above.
                      setupTimeHr: setupMin,
                      numberOfOperators: setupManning,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        );
        const saved = savedOf(row);
        return {
          node, isTop, cost: procCost, cycleSec, setups: held?.text ?? null, machineName: liveMachineName ?? machineDisplayLabel(saved),
          machinePickOf,
          // The machine picker of this row's line, as the row itself shows it when opened: its machine's header offers it once.
          picker: ms ? {
            processKey: saved.machineClass ?? '',
            selection: ms,
            currentMachine: { mhrId: saved.mhrId ?? null, machineName: saved.machineName ?? null, machineRate: saved.machineRate ?? null },
            savedExplanation: saved.mhrId ? matchedEngineLine.savedMachineExplanations?.[saved.mhrId] ?? null : null,
          } : null,
        };
        });

        return listed.flatMap((entry, rowAt) => {
          const run = runs[rowAt];
          if (!run || run.size < 2) return [entry.node];
          if (run.start !== rowAt) return [];                 // drawn with its run's first row
          const members = listed.slice(run.start, run.start + run.size);
          const cost = members.reduce((sum, m) => sum + m.cost, 0);
          const seconds = members.reduce((sum, m) => sum + m.cycleSec, 0);
          const first = rows[rowAt];
          if (!first) return [entry.node];
          const top = members.find((m) => m.isTop);
          // The machine's operations drop down from its row, closed until it is opened, as every row's own details are.
          const groupKey = `machine:${first.key}`;
          const open = expandedProcs.has(groupKey);
          const together = {
            operations: run.size,
            time: seconds > 0 ? formatCycleMin(seconds / 60) : null,
            setups: machineSetupsOf(run.start, run.size),
            cost: fmtL(cost),
            share: grandTotal > 0 ? ((cost / grandTotal) * 100).toFixed(1) : '0.0',
            open,
            onToggle: () => { toggleProc(groupKey); },
          };
          // Edit on the machine's row: the machine picker a row shows when opened, once for the machine. A pick is set on every one
          // of its operations (as a pick on a row is set on that row), one after another, then made the engine's machine for the
          // process, as there.
          const picker = members.find((m) => m.picker)?.picker ?? null;
          const editKey = `machine-edit:${first.key}`;
          const editing = expandedProcs.has(editKey);
          const setMachineOfAll = (candidate: MachinePick): void => {
            void (async () => {
              try {
                for (const member of members) await updateProcCost.mutateAsync(member.machinePickOf(candidate));
                if (picker?.processKey) savedLineMachineOverride.mutate({ processKey: picker.processKey, mhrRecordId: candidate?.machineId ?? null });
              } catch {
                // A row that could not be saved: the picker says so (applyError), and the rows saved before it keep the pick.
              }
            })();
          };
          return [(
            <div key={groupKey} role="group" aria-label={`${entry.machineName}: ${String(run.size)} operations`}>
              {top ? (
                // The machine's own line names the machine: it is the top row, and what all its operations take stands under it
                // (the machine's setups only where the row above does not already say the same).
                <>{top.node}<MachineGroupHeader {...together} setups={together.setups === top.setups ? null : together.setups} /></>
              ) : (
                <MachineGroupHeader
                  label={<ProcessHierarchyLabel proc={savedOf(first)} part="machine" />}
                  machineName={entry.machineName}
                  {...together}
                  {...(picker ? { editing, onEdit: () => { toggleProc(editKey); } } : {})}
                />
              )}
              {!top && editing && picker && (
                <div className="space-y-1.5 border-b border-border/20 bg-muted/10 py-2 pl-9 pr-4" data-testid="machine-group-edit">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Machine for all {String(run.size)} operations
                  </div>
                  <MachineSelector
                    itemId={item.id}
                    processKey={picker.processKey}
                    selection={picker.selection}
                    currencySymbol={sym}
                    conversionRate={fromUsd}
                    location={factory}
                    currentMachine={picker.currentMachine}
                    savedExplanation={picker.savedExplanation}
                    applyPending={updateProcCost.isPending}
                    applyError={updateProcCost.isError}
                    onApply={setMachineOfAll}
                  />
                </div>
              )}
              {open && <div className="ml-2 border-l-2 border-border/60">{members.filter((m) => !m.isTop).map((m) => m.node)}</div>}
            </div>
          )];
        });
      })()}

      {/* Processes the live engine computed for this route but could never
          persist — physicsGap set (findRouteDataGaps/engine-kernel.ts blocks
          the WHOLE apply-route request whenever any line has one, "No records
          were written"). Disclosure only: NOT the removed "missing" row kind
          from above (that one carried a real, non-zero cost for an unsaved
          line into the total — the exact bug documented on this block's
          predecessor). A physicsGap line's cost is genuinely 0 by
          construction, and this block never feeds totalProcessCombined/
          grandTotal, so it can't resurrect that bug — it only makes visible
          what the footer "Partial total — ... unresolved" line already says
          in words, as an actual row instead of only a sentence. */}
      {(() => {
        const gapLines = (eff?.lines ?? []).filter((l) => !!l.physicsGap);
        if (gapLines.length === 0) return null;
        return (
          <div className="pl-2 pb-2 space-y-1.5">
            {gapLines.map((l, i) => {
              const gap = l.physicsGap!;
              const reasonText = gap.gapType === 'missing_lookup' ? gap.requiredAction : gap.reason;
              const nearestRows = gap.gapType === 'missing_lookup' ? gap.lookupResolution?.nearestRows : undefined;
              return (
                <div
                  key={`gap:${l.process}:${i}`}
                  className="rounded border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-destructive">{l.process} — unresolved</span>
                    <span className="text-muted-foreground shrink-0">not applied · $0</span>
                  </div>
                  <div className="mt-1 text-muted-foreground">{reasonText}</div>
                  {nearestRows && nearestRows.length > 0 && (
                    <div className="mt-1 text-muted-foreground">
                      Nearest real rows on file:{' '}
                      {nearestRows.map((row, ri: number) => (
                        <span key={ri}>
                          {ri > 0 ? ' | ' : ''}
                          {Object.entries(row.columns).map(([col, val]) => `${col}=${val}`).join(', ')}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* Add Process button */}
      <div className="py-2 pl-2">
        <button
          type="button"
          onClick={() => {
            const lastOpNbr = sortedStoredProcs.length > 0
              ? (sortedStoredProcs[sortedStoredProcs.length - 1]?.opNbr || 0)
              : 0;
            setProcDialogPrefill({ opNbr: lastOpNbr + 10 });
            setProcDialogAutoOpenCalculator(false);
            setProcDialogOpen(true);
          }}
          className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
        >
          <span className="text-base leading-none">+</span> Add Process
        </button>
      </div>

      <TotalRow label="Total Direct Process" value={totalProcessCombined} pct={grandTotal > 0 ? (totalProcessCombined / grandTotal) * 100 : 0} />

      {/* Process cost dialog */}
      <ProcessCostDialog
        open={procDialogOpen}
        onOpenChange={setProcDialogOpen}
        onSubmit={(data) => { void handleProcDialogSubmit(data); }}
        editData={procDialogPrefill}
        bomItemData={item}
        existingProcesses={existingProcRecords?.records ?? []}
        defaultLocation={factory}
        currencySymbol={sym}
        conversionRate={fromUsd}
        autoOpenCalculator={procDialogAutoOpenCalculator}
        liveProcessLines={cost?.processLines}
        {...(onShowEvidence ? { onShowEvidence } : {})}
        activeEvidenceLabel={activeEvidenceLabel ?? null}
      />

      {/* ── PROCURED PARTS ── */}
      <SectionHeader label="Procured Parts" />
      <div className="-mx-4">
        <ProcuredPartsSection bomItemId={item.id} compact currencySymbol={sym} conversionRate={fromUsd} />
      </div>

      {/* ── TOOLING & FIXTURES ── */}
      <SectionHeader label="Tooling & Fixtures" />
      <RouteTooling itemId={item.id} cost={cost} currencySymbol={sym} conversionRate={fromUsd} />
      <div className="-mx-4">
        <ToolingSection bomItemId={item.id} bomItem={item} partProcessGroup={partProcessGroup(item, fg)} compact currencySymbol={sym} conversionRate={fromUsd} />
      </div>

      {/* ── PACKAGING & LOGISTICS ── last of the cost sections: what the part is packed and shipped in, after everything that makes it ── */}
      <SectionHeader label="Packaging & Logistics" />
      <div className="-mx-4">
        <PackagingLogisticsSection bomItemId={item.id} compact currencySymbol={sym} conversionRate={fromUsd} />
      </div>

      {/* Sand casting: freeze this cost for review (a different member approves or rejects it). */}
      {cost.sandCasting && (
        <>
          <SectionHeader label="Frozen Costs and Review" />
          <div className="pl-2 pb-2">
            <SandSnapshotsPanel
              bomItemId={item.id}
              location={factory}
              batchSize={batchSize}
              productionLifeYears={cost.resolvedInputs.productionLifeYears ?? undefined}
            />
          </div>
        </>
      )}

      {/* ── Grand total footer ── */}
      <div className="flex items-baseline justify-between pt-3 mt-1 border-t-2 border-border">
        <span className="text-base font-bold text-foreground">Total Manufacturing Cost</span>
        <div className="text-right shrink-0 ml-4">
          <span className={cn('text-xl font-bold tabular-nums', hasAnyOverride ? 'text-amber-500' : 'text-foreground')}>
            {fmtL(grandTotal)}
          </span>
          {showUsd && <span className="text-sm text-muted-foreground tabular-nums ml-2">{fmtUsd(grandTotal)}</span>}
        </div>
      </div>

      {/* override reset */}
      {hasAnyOverride && (
        <div className="mt-2 flex justify-end">
          <button
            onClick={() => { for (const key of Object.keys(persistedOverrides)) costOverride.mutate({ fieldKey: key, value: null }); }}
            className="text-xs text-amber-500 hover:text-amber-400 underline underline-offset-2 transition-colors">
            Reset all overrides
          </button>
        </div>
      )}

      {/* What the quote leaves uncosted, and nothing else (user decision 2026-12-09): a note on where a figure came from, or a rule the
          engine discloses, is not a warning. Those stay in the quote's warnings and in each line's calculation. */}
      {(cost.costGaps?.length ?? 0) > 0 && (
        <div className="mt-3 space-y-1" data-testid="cost-gaps">
          {cost.costGaps?.map((gap) => (
            <ConciseNote key={gap} className="text-xs text-amber-600 leading-snug" text={gap} />
          ))}
        </div>
      )}
    </div>
  );
}

function RouteComparisonCard({
  item, batchSize, appliedRouteId, onAppliedRouteChange, factory = DEFAULT_FACTORY, onSelectHighlight,
}: {
  item: BOMItem; batchSize: number | undefined;
  appliedRouteId: string | null;
  onAppliedRouteChange: (id: string | null) => void;
  factory?: string;
  onSelectHighlight?: (node: FeatureNodeV2 | null) => void;
}) {
  const { data: comparison, isLoading } = useRouteComparison(item.id, batchSize, factory);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const sym = comparison?.currencySymbol ?? '$';
  // Persists the applied route to process_cost_records — same mutation the
  // removed Candidate Routes panel used, so "Apply Route" here now actually
  // commits the change server-side instead of only updating local UI state.
  const applyRoute = useApplyRoute(item.id);
  // Apply never starts an analysis (it starts by itself): it waits while the part is analysed, and after a failed analysis points at the status (top bar).
  const analysisStatus = useAnalysisStatus(item.id);
  const gate = applyGate(analysisStatus.data);

  if (isLoading) return (
    <ListSkeleton rows={2} label="Comparing routes…" />
  );
  if (!comparison?.routes?.length) return null;

  const appliedRoute = comparison.routes.find((r) => r.routeId === appliedRouteId) ?? null;
  const feasibleCosts = comparison.routes
    .filter((r) => (r.capability?.overallCapable) && r.totalCost != null)
    .map((r) => r.totalCost);
  const minCost = feasibleCosts.length > 0 ? Math.min(...feasibleCosts) : 0;
  const maxCost = feasibleCosts.length > 0 ? Math.max(...feasibleCosts) : 0;

  // "Detected Geometry" + "Derived Manufacturing Operations" — real, CAD-
  // derived counts shown directly (never aggregated into a fabricated
  // combined metric — an earlier version summed sharp corners + small holes
  // into a "burr regions" count that came out ~10x any real notion of
  // distinct regions, since 15 raw sharp-corner flags on 2-3 physical zones
  // of a part are not 15 "regions"), plus a second section explaining WHICH
  // raw counts justify WHICH operation, so the reasoning is inspectable
  // rather than opaque. Every number traces to real data: item.featureGraph.
  // summary (cad-engine/feature_extractors.py) for bends/holes/corners/
  // extrusions, item.drawingIntelligence for taps — never fabricated, and
  // each row (and each section) only renders when its real count is > 0.
  const fg = item.featureGraph;
  const summary = fg?.summary;
  const tapCount = item.drawingIntelligence?.threads?.reduce((s, t) => s + t.count, 0) ?? 0;
  // Click-to-highlight for the "Detected Geometry" rows below (FeatureNodeV2 /
  // mergeFeaturesToHL). Only feature
  // types that carry real OCC face_ids in feature_graph_v2 are clickable:
  // plain holes, bends, extruded-collar holes (geo_v40+), and internal cut-outs
  // via the cut path's internal_profiles occurrence (geo_v51+).
  const v2Features = fg?.feature_graph_v2?.features ?? [];
  const highlightFor = (key: string, match: (f: FeatureGraphEntryLike) => boolean): FeatureNodeV2 | null =>
    onSelectHighlight ? mergeFeaturesToHL(`detected_${key}`, v2Features.filter(match)) : null;
  const bendHL = highlightFor('bend', isBend);
  const holeHL = highlightFor('hole', isPlainHole);
  const extrusionHL = highlightFor('extruded', isExtrudedHole);
  const internalProfileHL = onSelectHighlight
    ? cutLengthHighlight(v2Features)?.parts.find((p) => p.category === 'internal_profiles')?.highlight ?? null
    : null;
  const detectedRow = (label: string, highlight: FeatureNodeV2 | null) => (
    <button
      type="button"
      disabled={!highlight}
      onClick={() => highlight && onSelectHighlight?.(highlight)}
      title={highlight ? 'Click to highlight in the 3D view' : undefined}
      className={cn(
        'w-full flex items-center justify-between py-0.5 pl-3 border-l-2 text-left transition-colors',
        highlight
          ? 'border-primary/20 hover:border-primary/60 hover:bg-primary/5 cursor-pointer'
          : 'border-transparent cursor-default',
      )}
    >
      <p className="text-[10px] text-muted-foreground"><Mark kind="ok" /> {label}</p>
      {highlight && <span className="text-[9px] text-primary/70 shrink-0">show in 3D</span>}
    </button>
  );
  const hasDetected = !!summary && (
    (summary.bendCount ?? 0) > 0 || tapCount > 0 || (summary.holeCount ?? 0) > 0 ||
    (summary.internalProfileCount ?? 0) > 0 || (summary.sharpCornerCount ?? 0) > 0 ||
    (summary.smallHoleCount ?? 0) > 0 || (summary.extrudedFlangeCount ?? 0) > 0
  );
  const opReasons: { op: string; reasons: string[] }[] = summary ? [
    ...((summary.bendCount ?? 0) > 0
      ? [{ op: 'Press Brake', reasons: [`${summary.bendCount} bend line${summary.bendCount === 1 ? '' : 's'}`] }]
      : []),
    // Hole Extrusion (Burring) must physically happen before Tapping (the
    // collar is formed, then threaded) — its own operation, not a footnote
    // under Tapping, since it's now separately costed (see cost-engine.ts).
    ...((summary.extrudedFlangeCount ?? 0) > 0
      ? [{ op: 'Hole Extrusion (Burring)', reasons: [`${summary.extrudedFlangeCount ?? 0} hole extrusion${summary.extrudedFlangeCount === 1 ? '' : 's'}`] }]
      : []),
    ...(tapCount > 0
      ? [{ op: 'Tapping', reasons: [`${tapCount} tap${tapCount === 1 ? '' : 's'}`] }]
      : []),
    ...(((summary.sharpCornerCount ?? 0) > 0 || (summary.smallHoleCount ?? 0) > 0)
      ? [{
          op: 'Deburring',
          reasons: [
            ...((summary.sharpCornerCount ?? 0) > 0 ? [`${summary.sharpCornerCount ?? 0} sharp corner${summary.sharpCornerCount === 1 ? '' : 's'}`] : []),
            ...((summary.smallHoleCount ?? 0) > 0 ? [`${summary.smallHoleCount ?? 0} small hole${summary.smallHoleCount === 1 ? '' : 's'}`] : []),
          ],
        }]
      : []),
  ] : [];
  // Self-validating check: if the CAD engine detected hole extrusions but the
  // currently-displayed route has no matching operation, surface it as a rule
  // violation rather than silently under-costing (catches a stale pre-fix
  // cache, a manually-edited route that dropped the line, etc.).
  const burringExpected = (summary?.extrudedFlangeCount ?? 0) > 0;
  const routeForViolationCheck = appliedRoute ?? comparison.routes[0] ?? null;
  const burringPresent = (routeForViolationCheck?.processLines ?? []).some(
    (l) => l.process === 'Hole Extrusion (Burring)',
  );
  const burringRuleViolation = burringExpected && !burringPresent;

  return (
    <>
      {hasDetected && summary && (
        <Section title="Detected Geometry" defaultOpen>
          <div className="space-y-0.5 pt-1">
            {(summary.bendCount ?? 0) > 0 &&
              detectedRow(`${summary.bendCount} bend line${summary.bendCount === 1 ? '' : 's'}`, bendHL)}
            {tapCount > 0 && (
              <p className="text-[10px] text-muted-foreground py-0.5"><Mark kind="ok" /> {tapCount} tap{tapCount === 1 ? '' : 's'}</p>
            )}
            {(summary.holeCount ?? 0) > 0 &&
              detectedRow(`${summary.holeCount} hole${summary.holeCount === 1 ? '' : 's'}`, holeHL)}
            {(summary.internalProfileCount ?? 0) > 0 &&
              detectedRow(`${summary.internalProfileCount ?? 0} internal profile${summary.internalProfileCount === 1 ? '' : 's'}`, internalProfileHL)}
            {(summary.sharpCornerCount ?? 0) > 0 && (
              <p className="text-[10px] text-muted-foreground py-0.5"><Mark kind="ok" /> {summary.sharpCornerCount} sharp internal corner{summary.sharpCornerCount === 1 ? '' : 's'}</p>
            )}
            {(summary.smallHoleCount ?? 0) > 0 && (
              <p className="text-[10px] text-muted-foreground py-0.5"><Mark kind="ok" /> {summary.smallHoleCount} small hole{summary.smallHoleCount === 1 ? '' : 's'}</p>
            )}
            {(summary.extrudedFlangeCount ?? 0) > 0 &&
              detectedRow(`${summary.extrudedFlangeCount ?? 0} hole extrusion${summary.extrudedFlangeCount === 1 ? '' : 's'}`, extrusionHL)}
          </div>
        </Section>
      )}
      {opReasons.length > 0 && (
        <Section title="Derived Manufacturing Operations" defaultOpen>
          <div className="space-y-2 pt-1">
            {opReasons.map(({ op, reasons }) => (
              <div key={op}>
                <p className="text-[11px] font-semibold text-foreground">{op}</p>
                {reasons.map((r) => (
                  <p key={r} className="text-[10px] text-muted-foreground pl-2">• {r}</p>
                ))}
              </div>
            ))}
          </div>
        </Section>
      )}
      {burringRuleViolation && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 space-y-0.5">
          <p className="text-[11px] font-semibold text-amber-600 dark:text-amber-400"><Mark kind="warn" /> Manufacturing Rule Violation</p>
          <p className="text-[10px] text-muted-foreground">Detected: {summary?.extrudedFlangeCount} hole extrusion{summary?.extrudedFlangeCount === 1 ? '' : 's'}</p>
          <p className="text-[10px] text-muted-foreground">Expected operation: Hole Extrusion (Burring)</p>
          <p className="text-[10px] text-muted-foreground">Current route: Missing</p>
        </div>
      )}
    <Section title="Route Comparison" defaultOpen>
      <div className="space-y-2.5 pt-1">
        {comparison.routes.filter((r) => r.capability?.overallCapable).map((route) => {
          const isSelected = selectedRouteId === route.routeId;
          const isApplied = appliedRouteId === route.routeId;
          const incapable = false;
          const costBarPct = maxCost > 0 && route.totalCost != null ? (route.totalCost / maxCost) * 100 : 0;
          const savings = route.totalCost != null ? route.totalCost - minCost : 0;

          return (
            <div
              key={route.routeId}
              onClick={() => { if (!incapable) setSelectedRouteId(isSelected ? null : route.routeId); }}
              className={cn(
                'rounded-lg border transition-all cursor-pointer overflow-hidden',
                incapable ? 'border-red-200/40 opacity-60 cursor-default' :
                isApplied ? 'border-primary/60 ring-1 ring-primary/20' :
                isSelected ? 'border-primary/50' :
                'border-border/50 hover:border-border',
              )}
            >
              {/* Route header */}
              <div className={cn('px-3 py-2.5', isApplied ? 'bg-primary/8' : 'bg-muted/10')}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-foreground">{route.routeLabel}</p>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {route.badges.lowestCost && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 border border-emerald-500/20 font-medium">↓ Lowest Cost</span>
                      )}
                      {route.badges.fastest && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 font-medium inline-flex items-center gap-0.5"><Zap className="h-3 w-3" /> Fastest</span>
                      )}
                      {route.badges.bestQuality && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 font-medium"><Mark kind="star" /> Best Quality</span>
                      )}
                      {isApplied && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-primary/20 text-primary border border-primary/30 font-semibold"><Mark kind="ok" /> Applied</span>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    {incapable ? (
                      <p className="text-sm font-bold text-red-500">INFEASIBLE</p>
                    ) : (
                      <>
                        <p className="text-sm font-bold tabular-nums text-foreground">
                          {sym}{fmt(route.totalCost ?? 0, 2)}
                        </p>
                        {savings > 0.01 && (
                          <p className="text-[10px] text-muted-foreground tabular-nums">+{sym}{fmt(savings, 2)}</p>
                        )}
                        {route.badges.lowestCost && (
                          <p className="text-[10px] text-emerald-600 font-medium">Lowest</p>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Cost bar */}
                {!incapable && (
                  <div className="mt-2.5 h-1.5 w-full bg-border/30 rounded-full overflow-hidden">
                    <div
                      className={cn('h-full rounded-full transition-all', isApplied ? 'bg-brand-500' : 'bg-border')}
                      style={{ width: `${costBarPct}%` }}
                    />
                  </div>
                )}
              </div>

              {/* Metrics row */}
              {!incapable && (
                <div className="px-3 py-2 border-t border-border/30 grid grid-cols-3 gap-2 bg-background">
                  <div>
                    <p className="text-[10px] text-muted-foreground">Cycle</p>
                    <p className="text-xs font-medium tabular-nums text-foreground">{fmt(route.cycleTimes.totalMin, 1)} min</p>
                  </div>
                  {route.sustainability && (
                    <div>
                      <p className="text-[10px] text-muted-foreground">CO₂</p>
                      <p className="text-xs font-medium tabular-nums text-foreground">{route.sustainability.totalCo2Kg} kg</p>
                    </div>
                  )}
                  {route.abrasiveCost > 0 && (
                    <div>
                      <p className="text-[10px] text-muted-foreground">Abrasive</p>
                      <p className="text-xs font-medium tabular-nums text-foreground">{sym}{fmt(route.abrasiveCost, 2)}</p>
                    </div>
                  )}
                </div>
              )}

              {/* Clamp tonnage / shot capacity — real per-part sizing math for
                  injection-molding tonnage-tier routes only (evaluateIMCandidate,
                  machine-selector-im.ts). Required = projected area × cavities ×
                  material clamp factor × 1.15 safety margin, checked against this
                  tier's real (or, absent a DB machine, synthetic) machine rating —
                  never a fixed number per route, it changes with the part. */}
              {!incapable && route.injectionMolding && (
                <div className="px-3 py-2 border-t border-border/30 grid grid-cols-2 gap-2 bg-background">
                  <div>
                    <p className="text-[10px] text-muted-foreground">Clamp Tonnage</p>
                    <p className="text-xs font-medium tabular-nums text-foreground">
                      {route.injectionMolding.clampRequiredT != null
                        ? `${fmt(route.injectionMolding.clampRequiredT, 0)}T req / ${fmt(route.injectionMolding.clampMachineT ?? 0, 0)}T machine`
                        : `${fmt(route.injectionMolding.clampMachineT ?? 0, 0)}T machine`}
                    </p>
                    {route.injectionMolding.clampUtilPct != null && (
                      <p className="text-[10px] text-muted-foreground tabular-nums">
                        {fmt(route.injectionMolding.clampUtilPct, 0)}% utilization
                        {route.injectionMolding.machineDataSource === 'synthetic' ? ' · class estimate' : ''}
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="text-[10px] text-muted-foreground">Shot / Cavities</p>
                    <p className="text-xs font-medium tabular-nums text-foreground">
                      {route.injectionMolding.shotRequiredG != null && route.injectionMolding.shotMachineG != null
                        ? `${fmt(route.injectionMolding.shotRequiredG, 0)}g / ${fmt(route.injectionMolding.shotMachineG, 0)}g`
                        : '—'}
                      {' · '}{route.injectionMolding.cavityCount}-cavity
                    </p>
                    {route.injectionMolding.shotUtilPct != null && (
                      <p className="text-[10px] text-muted-foreground tabular-nums">
                        {fmt(route.injectionMolding.shotUtilPct, 0)}% shot util · {route.injectionMolding.gateType} gate
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Warnings */}
              {incapable && (
                <div className="px-3 py-2 border-t border-red-200/30 bg-red-50/10 space-y-0.5">
                  {route.capability.warnings.map((w, i) => (
                    <p key={i} className="text-[11px] text-red-500 flex items-start gap-1.5">
                      <span className="shrink-0"><Mark kind="warn" /></span>{w}
                    </p>
                  ))}
                </div>
              )}
              {!incapable && (route.machineCapabilityWarnings?.length ?? 0) > 0 && (
                <div className="px-3 py-1.5 border-t border-amber-400/20 bg-amber-500/5 flex flex-wrap gap-1">
                  {route.machineCapabilityWarnings!.map((w, i) => (
                    <span key={i} className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 border border-amber-400/20"><Mark kind="warn" /> {w}</span>
                  ))}
                </div>
              )}

              {/* Apply button — shown when selected but not yet applied */}
              {isSelected && !isApplied && !incapable && (
                <div className="px-3 py-2 border-t border-primary/20 bg-primary/5 flex justify-end">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (gate.kind === 'blocked') { cueAnalysisStatus(); toast.warning(gate.reason); return; }
                      if (route.routeId) {
                        applyRoute.mutate({ routeId: route.routeId, batchSize: comparison.resolvedInputs.batchSize, location: factory });
                        onAppliedRouteChange(route.routeId);
                        setSelectedRouteId(null);
                        return;
                      }
                      onAppliedRouteChange(route.routeId);
                      setSelectedRouteId(null);
                    }}
                    disabled={applyRoute.isPending || gate.kind === 'wait'}
                    title={gate.kind === 'ok' ? undefined : gate.reason}
                    className="text-xs px-3 py-1.5 rounded-md bg-brand-600 text-white hover:bg-brand-700 font-medium transition-colors disabled:opacity-50"
                  >
                    {applyRoute.isPending ? 'Applying…' : 'Apply Route'}
                  </button>
                </div>
              )}
              {isApplied && (
                <div className="px-3 py-2 border-t border-primary/20 bg-primary/5 flex justify-end">
                  <button
                    onClick={(e) => { e.stopPropagation(); onAppliedRouteChange(null); }}
                    className="text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {comparison.comparisonWarnings.map((w, i) => (
          <p key={i} className="text-[11px] text-amber-500/80 flex items-start gap-1.5 px-1">
            <span className="shrink-0"><Mark kind="warn" /></span>{w}
          </p>
        ))}

        {/* ── Applied route cost breakdown ── */}
        {appliedRoute && (
          <div className="rounded-lg border border-primary/30 overflow-hidden">
            <div className="flex items-center justify-between px-3 py-2.5 bg-primary/8 border-b border-primary/20">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-primary">Cost Breakdown</p>
                <p className="text-xs font-medium text-primary mt-0.5">{appliedRoute.routeLabel}</p>
              </div>
              <button onClick={() => { onAppliedRouteChange(null); }}
                className="text-xs text-muted-foreground hover:text-foreground w-6 h-6 flex items-center justify-center rounded hover:bg-muted/40 transition-colors">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="divide-y divide-border/30">
              <div className="flex items-center justify-between px-3 py-2.5">
                <div>
                  <p className="text-xs font-medium text-foreground">{item.materialGrade ?? comparison.materialGrade}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {fmt(comparison.grossWeightKg, 3)} kg × {sym}{fmt(comparison.materialCostPerKg, 0)}/kg
                  </p>
                </div>
                <span className="text-xs font-semibold tabular-nums shrink-0 ml-2">{sym}{fmt(comparison.materialCost, 2)}</span>
              </div>
              {appliedRoute.processLines.map((line, lineIndex) => (
                // A process can run on several lines (an assembly's screw sizes): the line's place in the route identifies it.
                <div key={`${lineIndex}-${line.process}`} className="px-3 py-2.5">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium text-foreground">{line.process}</p>
                    <span className="text-xs font-semibold tabular-nums shrink-0 ml-2">{sym}{fmt(line.totalCost, 2)}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground mt-1">
                    {line.machineName && <span>{line.machineName}</span>}
                    <span className="tabular-nums">{fmt(line.cycleTimeMin, 1)} min</span>
                    <span className="tabular-nums">{sym}{fmt(line.hourlyRate, 0)}/hr</span>
                    <span className={line.rateSource === 'mhr_database' ? 'text-emerald-600' : line.rateSource === 'no_db_rate' ? 'text-red-600' : 'text-muted-foreground'}>
                      {line.rateSource === 'mhr_database' ? 'HR Rates machine'
                        : line.rateSource === 'no_db_rate' ? 'no machine in HR Rates'
                        : line.rateSource === 'tooling_amortization' ? 'tooling'
                        : 'allowance'}
                    </span>
                  </div>
                </div>
              ))}
              <div className="flex items-center justify-between px-3 py-3 bg-muted/20">
                <div>
                  <p className="text-xs font-bold text-foreground">Total</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    1 pc · batch {comparison.batchSize} · {fmt(appliedRoute.cycleTimes.totalMin, 1)} min
                  </p>
                </div>
                <span className="text-sm font-bold tabular-nums shrink-0 ml-2">{sym}{fmt(appliedRoute.totalCost, 2)}</span>
              </div>
              {appliedRoute.sustainability && (
                <div className="flex items-center justify-between px-3 py-2 text-[11px] text-muted-foreground">
                  <span>CO₂ footprint</span>
                  <span className="tabular-nums">{appliedRoute.sustainability.totalCo2Kg} kg CO₂e</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Section>
    </>
  );
}

// ── Risk label helpers ─────────────────────────────────────────────────────────

type RiskLevel = 'High' | 'Medium' | 'Low';

function RiskBadge({ level }: { level: RiskLevel }) {
  const cls =
    level === 'High'   ? 'bg-red-500/15 text-red-700 dark:text-red-400' :
    level === 'Medium' ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400' :
                         'bg-green-500/15 text-green-700 dark:text-green-400';
  return (
    <span className={`text-[9px] font-semibold px-1.5 py-px rounded shrink-0 ${cls}`}>{level}</span>
  );
}

function ComplexityBadge({ level }: { level: string }) {
  const cls =
    level === 'High' || level === 'complex'   ? 'bg-red-500/15 text-red-700 dark:text-red-400' :
    level === 'Medium' || level === 'medium'  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400' :
                                                'bg-green-500/15 text-green-700 dark:text-green-400';
  const label = level.charAt(0).toUpperCase() + level.slice(1);
  return (
    <span className={`text-[9px] font-semibold px-1.5 py-px rounded shrink-0 ${cls}`}>{label}</span>
  );
}

// ── ManufacturingFeaturesTab ───────────────────────────────────────────────────

function ManufacturingFeaturesTab({
  item, summary, dfmScores, onSelectHighlight,
}: {
  item: BOMItem;
  summary: FeatureGraphSummary | null;
  onSelectHighlight?: ((node: FeatureNodeV2 | null) => void) | undefined;
  // Real per-occurrence DFM risk from dfm-scoring.service.ts (the single DFM
  // authority, see P0.3) — presentation-only here: this tab reads whether the
  // backend already flagged an UNDERSIZED_HOLE/CRACK_RISK finding anywhere in
  // the part, it never recomputes the geometry itself. Undefined while the
  // query hasn't resolved yet.
  dfmScores?: DFMScoresResponse | undefined;
}) {
  if (!summary || (summary.holeCount === 0 && summary.bendCount === 0 && summary.cutLengthMm === 0)) {
    return (
      <div className="flex flex-col items-center justify-center py-8 px-4 gap-2 text-muted-foreground">
        <AlertCircle className="h-8 w-8 opacity-30" />
        <p className="text-xs text-center">No CAD feature data.</p>
        <p className="text-[10px] text-center opacity-70">Upload a 3D model to enable manufacturing feature extraction.</p>
      </div>
    );
  }

  // ── Hole calculations ──────────────────────────────────────────────────────
  const areaMm2 = summary.flatPatternAreaMm2 ?? 0;
  const area1000mm2 = areaMm2 / 1000;
  const holeDensityPer1000 = area1000mm2 > 0 ? summary.holeCount / area1000mm2 : 0;

  const allDiameters = summary.holeDiameters ?? [];
  const uniqueDiameters = Array.from(new Set(allDiameters)).sort((a, b) => a - b);
  const smallestHole = uniqueDiameters.length > 0 ? uniqueDiameters[0]! : null;
  const largestHole = uniqueDiameters.length > 0 ? uniqueDiameters[uniqueDiameters.length - 1]! : null;
  const thickness = summary.sheetThicknessMm ?? 0;

  // Real backend finding (dfm-scoring.service.ts's UNDERSIZED_HOLE, material/
  // UTS-bracketed) — replaces a flat, independently-computed 1.5x-thickness
  // judgment that only checked the single smallest hole in the part and
  // could disagree with the authoritative DFM scorer (see P0.3).
  const hasUndersizedHoleFinding = hasDfmRiskFactor(dfmScores, 'hole', 'UNDERSIZED_HOLE');

  const holeRisk: RiskLevel =
    holeDensityPer1000 > 5 || hasUndersizedHoleFinding
      ? 'High'
      : uniqueDiameters.length > 10 || holeDensityPer1000 > 2
      ? 'Medium'
      : 'Low';

  // ── Bend calculations ──────────────────────────────────────────────────────
  const uniqueRadii = summary.bendRadii
    ? Array.from(new Set(summary.bendRadii)).sort((a, b) => a - b)
    : [];
  const minRadius = uniqueRadii.length > 0 ? uniqueRadii[0]! : null;
  const multiRadius = uniqueRadii.length > 1;

  const bendComplexity: RiskLevel =
    summary.bendCount > 20 || uniqueRadii.length > 5 ? 'High' :
    summary.bendCount > 8  || uniqueRadii.length > 2 ? 'Medium' : 'Low';

  // Real backend finding (dfm-scoring.service.ts's CRACK_RISK, material +
  // thickness-bracketed via resolveBendRadiusMinFactor) — replaces a flat,
  // material-blind 2.0x-thickness judgment that only checked the single
  // tightest bend radius and could disagree with the authoritative DFM
  // scorer (see P0.3).
  const springbackRisk = hasDfmRiskFactor(dfmScores, 'bend', 'CRACK_RISK');

  // ── Cutting calculations ───────────────────────────────────────────────────
  const contourComplexity: RiskLevel =
    summary.cutLengthMm > 5_000 || summary.pierceCount > 200 ? 'High' :
    summary.cutLengthMm > 2_000 || summary.pierceCount > 50  ? 'Medium' : 'Low';

  // ── Feature density ────────────────────────────────────────────────────────
  const areaCm2 = areaMm2 / 100;
  const featureDensityPer100cm2 = areaCm2 > 0
    ? (summary.holeCount + summary.bendCount) / areaCm2
    : 0;
  const featureDensityLevel: RiskLevel =
    featureDensityPer100cm2 > 10 ? 'High' :
    featureDensityPer100cm2 > 4  ? 'Medium' : 'Low';

  // ── Primary cost drivers (derived when costDrivers absent) ─────────────────
  const hasCostDrivers = (summary.costDrivers?.length ?? 0) > 0;
  const derivedDrivers: string[] = [];
  if (!hasCostDrivers) {
    if (summary.pierceCount > 100) derivedDrivers.push(`High pierce count (${summary.pierceCount} pierces)`);
    if (summary.bendCount > 10)    derivedDrivers.push(`High bend count (${summary.bendCount} bends)`);
    if (uniqueDiameters.length > 5) derivedDrivers.push(`Multiple hole groups (${uniqueDiameters.length} unique sizes)`);
    if (summary.cutLengthMm > 3_000) derivedDrivers.push(`Long cut profile (${Math.round(summary.cutLengthMm)} mm)`);
    if (multiRadius) derivedDrivers.push(`Multi-radius bends (${uniqueRadii.length} groups)`);
  }

  return (
    <div>
      {/* ── Hole Intelligence ──────────────────────────────────────────── */}
      {summary.holeCount > 0 && (
        <Section title="Hole Intelligence">
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Total Holes</span>
            <span className="text-xs font-semibold tabular-nums">{summary.holeCount}</span>
          </div>
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Unique Sizes</span>
            <span className="text-xs font-medium tabular-nums">{uniqueDiameters.length > 0 ? uniqueDiameters.length : '—'}</span>
          </div>
          {smallestHole !== null && (
            <div className="flex items-center justify-between py-0.5">
              <span className="text-xs text-muted-foreground flex-1">Smallest Hole</span>
              <span className="text-xs font-medium tabular-nums">{smallestHole} mm</span>
            </div>
          )}
          {largestHole !== null && (
            <div className="flex items-center justify-between py-0.5">
              <span className="text-xs text-muted-foreground flex-1">Largest Hole</span>
              <span className="text-xs font-medium tabular-nums">{largestHole} mm</span>
            </div>
          )}
          {holeDensityPer1000 > 0 && (
            <div className="flex items-center justify-between py-0.5">
              <span className="text-xs text-muted-foreground flex-1">Hole Density</span>
              <span className="text-xs font-medium tabular-nums">{holeDensityPer1000.toFixed(1)} / 1000 mm²</span>
            </div>
          )}
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Risk</span>
            <RiskBadge level={holeRisk} />
          </div>
          {uniqueDiameters.length > 0 && (
            <div className="pt-1">
              <p className="text-[9px] text-muted-foreground mb-0.5">Hole sizes (mm)</p>
              <div className="flex flex-wrap gap-1">
                {uniqueDiameters.map((d) => (
                  <span key={d} className="text-[9px] font-mono border border-border/60 rounded px-1 py-px bg-muted/30">{d}</span>
                ))}
              </div>
            </div>
          )}
        </Section>
      )}

      {/* ── Bend Intelligence ──────────────────────────────────────────── */}
      {summary.bendCount > 0 && (
        <Section title="Bend Intelligence">
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Total Bends</span>
            <span className="text-xs font-semibold tabular-nums">{summary.bendCount}</span>
          </div>
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Unique Radii</span>
            <span className="text-xs font-medium tabular-nums">{uniqueRadii.length > 0 ? uniqueRadii.length : '—'}</span>
          </div>
          {minRadius !== null && (
            <div className="flex items-center justify-between py-0.5">
              <span className="text-xs text-muted-foreground flex-1">Min Radius</span>
              <span className="text-xs font-medium tabular-nums">{minRadius} mm</span>
            </div>
          )}
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Complexity</span>
            <ComplexityBadge level={bendComplexity} />
          </div>
          {springbackRisk && (
            <p className="text-[9px] text-amber-600 dark:text-amber-400 py-0.5"><Mark kind="warn" /> Springback risk — min radius below the material/thickness-specific minimum</p>
          )}
          {multiRadius && (
            <p className="text-[9px] text-amber-600 dark:text-amber-400 py-0.5"><Mark kind="warn" /> Multi-radius — sequential press brake setups required</p>
          )}
          {uniqueRadii.length > 0 && (
            <div className="pt-1">
              <p className="text-[9px] text-muted-foreground mb-0.5">Radii (mm)</p>
              <div className="flex flex-wrap gap-1">
                {uniqueRadii.map((r) => (
                  <span key={r} className="text-[9px] font-mono border border-border/60 rounded px-1 py-px bg-muted/30">{r}</span>
                ))}
              </div>
            </div>
          )}
        </Section>
      )}

      {/* ── Cutting Intelligence ───────────────────────────────────────── */}
      {summary.cutLengthMm > 0 && (
        <Section title="Cutting Intelligence">
          <CutLengthRows
            cutLengthMm={summary.cutLengthMm}
            fg={item.featureGraph}
            onSelectHighlight={onSelectHighlight}
            rowClassName="flex items-center justify-between gap-2 py-0.5"
            labelClassName="text-xs text-muted-foreground flex-1"
            valueClassName="text-xs font-semibold tabular-nums"
          />
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Pierce Count</span>
            <span className="text-xs font-medium tabular-nums">{summary.pierceCount}</span>
          </div>
          {summary.slotCount > 0 && (
            <div className="flex items-center justify-between py-0.5">
              <span className="text-xs text-muted-foreground flex-1">Slots</span>
              <span className="text-xs font-medium tabular-nums">{summary.slotCount}</span>
            </div>
          )}
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Contour Complexity</span>
            <ComplexityBadge level={contourComplexity} />
          </div>
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Internal Contours</span>
            <span className="text-xs font-medium tabular-nums">—</span>
          </div>
        </Section>
      )}

      {/* ── Sheet Metal Manufacturability ──────────────────────────────── */}
      <Section title="Sheet Metal Manufacturability">
        {item.complexity && (
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Manufacturing Complexity</span>
            <ComplexityBadge level={item.complexity} />
          </div>
        )}
        {featureDensityPer100cm2 > 0 && (
          <div className="flex items-center justify-between py-0.5">
            <span className="text-xs text-muted-foreground flex-1">Feature Density</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[10px] font-medium tabular-nums text-muted-foreground">{featureDensityPer100cm2.toFixed(1)}/100cm²</span>
              <ComplexityBadge level={featureDensityLevel} />
            </div>
          </div>
        )}
        {thickness > 0 && (
          <Row label="Sheet Thickness" value={`${thickness} mm`} />
        )}
        {areaMm2 > 0 && (
          <Row label="Flat Pattern Area" value={`${fmtInt(areaMm2)} mm²`} />
        )}
        <Row label="Material Utilisation" value="—" />
        <Row label="Tooling Requirement" value="None (laser)" />
      </Section>

      {/* ── Reference Data (staged reconciliation export + live cost-engine
           lookup tables, same data source as the Process admin page's
           "Lookup Tables" dialog) ─────────────────────────────────────── */}
      <ReferenceDataPanels summary={summary} />

      {/* ── Primary Cost Drivers ───────────────────────────────────────── */}
      {(hasCostDrivers || derivedDrivers.length > 0) && (
        <Section title="Primary Cost Drivers">
          {hasCostDrivers
            ? summary.costDrivers!.map((cd, i) => (
                <div key={i} className="flex items-baseline justify-between py-0.5">
                  <span className="text-[10px] text-muted-foreground"><Mark kind="ok" /> {cd.name}</span>
                  <span className="text-[10px] font-medium tabular-nums shrink-0">
                    {fmt(cd.value, 1)} {cd.unit}
                  </span>
                </div>
              ))
            : derivedDrivers.map((d, i) => (
                <p key={i} className="text-[10px] text-muted-foreground py-0.5"><Mark kind="ok" /> {d}</p>
              ))
          }
        </Section>
      )}
    </div>
  );
}

// Live, read-only bridge to the SAME data source as the Process admin page's
// "Lookup Tables" dialog (backend's sm-lookup-bridge.config.ts /
// GET /processes/sm-lookup-tables) — surfaces, per this part's actual detected
// feature types, both the real sm_lookup_* cost-engine tables and the staged
// reconciliation export relevant to them. This app has no per-item resolved
// "which cutting process was selected" until a route is applied, so for
// hole-bearing parts every real candidate hole-making route (Cutting/
// Waterjet, Laser Cutting, Sheet Metal Fabrication/Turret) is shown, each
// honestly labeled by its own route name — never guessed down to one.
// Bending always resolves to machine_class='press_brake' in this app (see
// sm-lookup-bridge.config.ts's own Bending/Press Brake route comments), so
// that one is unambiguous.
function ReferenceDataPanels({ summary }: { summary: FeatureGraphSummary | null }) {
  const hasBend = !!summary && summary.bendCount > 0;
  const hasHole = !!summary && summary.holeCount > 0;

  const bend = useSmLookupTables('Sheet Metal', hasBend ? 'Bending/Floating /Forming' : undefined);
  const cutting = useSmLookupTables('Sheet Metal', hasHole ? 'Cutting' : undefined);
  const laser = useSmLookupTables('Sheet Metal', hasHole ? 'Laser Cutting' : undefined);
  const fab = useSmLookupTables('Sheet Metal', hasHole ? 'Sheet Metal Fabrication' : undefined);

  if (!hasBend && !hasHole) return null;

  const groups: { route: string; tables: ReferenceTable[] | undefined }[] = [
    { route: 'Bending/Floating /Forming', tables: bend.data },
    { route: 'Cutting (Waterjet)', tables: cutting.data },
    { route: 'Laser Cutting', tables: laser.data },
    { route: 'Sheet Metal Fabrication (Turret)', tables: fab.data },
  ].filter((g) => (g.tables?.length ?? 0) > 0);

  if (groups.length === 0) return null;

  return (
    <Section title="Reference Data" defaultOpen={false}>
      <p className="text-[9px] text-muted-foreground mb-1.5 leading-snug">
        Live cost-engine lookup tables and staged reconciliation data for this part's detected feature types.
        {hasHole && ' The hole-making route hasn’t been applied yet for this part, so every real candidate route is shown.'}
      </p>
      {groups.map((g) => (
        <div key={g.route} className="mb-2 last:mb-0">
          <p className="text-[9px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">{g.route}</p>
          {g.tables!.map((t) => (
            <ReferenceTableMini key={t.id} table={t} />
          ))}
        </div>
      ))}
    </Section>
  );
}

function ReferenceTableMini({ table }: { table: ReferenceTable }) {
  const [expanded, setExpanded] = useState(false);
  const rows = table.rows ?? [];
  return (
    <div className="border border-border/40 rounded mb-1 overflow-hidden">
      <button
        type="button"
        onClick={() => { setExpanded((e) => !e); }}
        className="w-full flex items-center justify-between px-2 py-1 text-left hover:bg-muted/20"
      >
        <span className="text-[10px] font-medium truncate pr-2">{table.tableName}</span>
        <span className="text-[9px] text-muted-foreground shrink-0">{rows.length} row{rows.length !== 1 ? 's' : ''}</span>
      </button>
      {expanded && (
        <div className="px-2 pb-1.5">
          {table.tableDescription && (
            <p className="text-[9px] text-muted-foreground mb-1 leading-snug">{table.tableDescription}</p>
          )}
          {rows.length === 0 ? (
            <p className="text-[9px] text-muted-foreground italic">Nothing collected for this route yet.</p>
          ) : (
            <div className="overflow-auto max-h-40">
              <table className="w-full text-[9px]">
                <thead>
                  <tr>
                    {table.columnDefinitions.map((c) => (
                      <th key={c.name} className="text-left font-medium text-muted-foreground pr-2 py-0.5 whitespace-nowrap">{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 50).map((r) => (
                    <tr key={r.id}>
                      {table.columnDefinitions.map((c) => (
                        <td key={c.name} className="pr-2 py-0.5 font-mono whitespace-nowrap">{formatCell((r.rowData as Record<string, unknown> | undefined)?.[c.name])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > 50 && (
                <p className="text-[9px] text-muted-foreground mt-1">Showing first 50 of {rows.length} rows.</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Section({ title, defaultOpen = true, children }: { title: React.ReactNode; defaultOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-border/60 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen((o) => !o); }}
        className="group flex w-full items-center justify-between gap-2 px-4 pb-1.5 pt-3 text-left"
      >
        <span className="flex items-center gap-1.5 font-display text-[11px] font-semibold tracking-wide text-foreground/80">{title}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:text-foreground ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && <div className="space-y-1 px-4 pb-3.5 pt-0.5">{children}</div>}
    </div>
  );
}

// ── Row / InputRow ─────────────────────────────────────────────────────────────

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2 py-0.5">
      <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">{label}</span>
      <span className="text-xs font-medium tabular-nums text-right shrink-0">{value}</span>
    </div>
  );
}

// `value` is null while a scenario input has not been resolved yet — the field
// shows an em dash rather than a number this component invented.
// Shown where a panel needs a definite quantity (an RFQ volume) that has not
// been resolved yet. Deliberately a wait rather than a stand-in number: these
// surfaces send figures outward, and a fabricated batch size would leave the
// building.
/**
 * The part's 2D file in the viewer. A picture (a photo, a scan) is shown whole and can be enlarged, reduced and moved; a PDF goes
 * to the browser's own reader, which has its own zoom.
 */
function Drawing2d({ url, path }: { url: string; path: string | undefined }) {
  const name = (path?.split('/').pop() ?? '2D drawing').replace(/^\d+_/, '');
  return isPicture(name)
    ? <PictureViewer key={url} src={url} name={name} />
    : <iframe key={url} src={url} className="w-full h-full border-0" title="2D Drawing" />;
}

function ScenarioInputsPending() {
  return (
    <div className="flex flex-col items-center justify-center h-32 gap-2 text-muted-foreground p-4">
      <AlertCircle className="h-6 w-6 opacity-30" />
      <p className="text-xs text-center">Resolving scenario inputs...</p>
    </div>
  );
}

function InputRow({ label, value, onChange, onBlur }: { label: string; value: number | null; onChange: (v: number) => void; onBlur?: () => void }) {
  // Click-to-edit, same pattern as the Cost Guide's Blank Thickness override:
  // renders as static text by default, click (or the pencil) reveals the
  // input. Escape restores whatever value was current when editing started.
  const [isEditing, setIsEditing] = useState(false);
  const [priorValue, setPriorValue] = useState(value);
  return (
    <div className="flex items-center gap-2 py-0.5">
      <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">{label}</span>
      {isEditing ? (
        <input
          autoFocus
          type="number"
          value={value ?? ''}
          onChange={(e) => { onChange(Number(e.target.value) || 0); }}
          onBlur={() => { onBlur?.(); setIsEditing(false); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') { if (priorValue !== null) onChange(priorValue); setIsEditing(false); }
          }}
          className="text-xs font-medium text-right w-20 shrink-0 border border-border rounded px-1.5 py-0.5 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40 tabular-nums"
        />
      ) : (
        <button
          // Editable even when unset: for a user-supplied input like Annual
          // Volume, "—" is exactly the state the user needs to click to fix.
          // Disabling it here would have made an unresolved volume permanent.
          onClick={() => { setPriorValue(value); setIsEditing(true); }}
          title="Click to edit"
          className="flex items-center gap-1 w-20 shrink-0 justify-end px-1.5 py-0.5 rounded border border-transparent hover:border-border group"
        >
          <Edit className="h-3 w-3 text-muted-foreground group-hover:text-foreground shrink-0" />
          <span className="text-xs font-medium tabular-nums">{value === null ? '—' : value.toLocaleString()}</span>
        </button>
      )}
    </div>
  );
}

// ── Resize handles ─────────────────────────────────────────────────────────────

function HResizeHandle() {
  return (
    <PanelResizeHandle className="w-1 bg-border hover:bg-brand-400 transition-colors relative group flex items-center justify-center">
      <GripVertical className="h-4 w-4 text-muted-foreground group-hover:text-primary absolute" />
    </PanelResizeHandle>
  );
}
function VResizeHandle() {
  return (
    <PanelResizeHandle className="h-1 bg-border hover:bg-brand-400 transition-colors relative group flex items-center justify-center">
      <GripHorizontal className="h-4 w-4 text-muted-foreground group-hover:text-primary absolute" />
    </PanelResizeHandle>
  );
}

// ── TreeRow ────────────────────────────────────────────────────────────────────

function TreeRow({
  node, depth, expanded, selectedId, pickedIds, onToggle, onSelect, factory,
}: {
  node: ProcessTreeNode; depth: number; expanded: Set<string>; selectedId: string | null;
  /** The rows of the feature instances selected together on the model: lit as the selected row is. */
  pickedIds?: ReadonlySet<string> | undefined;
  /** `pick.additive`: the click was made with Ctrl, Cmd or Shift held, to add the row's features to what is selected. */
  onToggle: (id: string) => void; onSelect: (node: ProcessTreeNode, pick?: { additive: boolean }) => void; factory: string;
}) {
  const hasChildren = (node.children?.length ?? 0) > 0;
  const isExpanded = expanded.has(node.id);
  const isSelected = selectedId === node.id || !!pickedIds?.has(node.id);
  return (
    <>
      <tr
        // A row selected from elsewhere (a Feature breakdown card) is brought into view; one clicked here already is.
        ref={selectedId === node.id ? (el) => { el?.scrollIntoView({ block: 'nearest' }); } : undefined}
        // Shift + click adds the row; without this the browser also selects the text between this row and the last one clicked.
        onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
        onClick={(e) => { onSelect(node, { additive: e.ctrlKey || e.metaKey || e.shiftKey }); }}
        // On a Mac, Ctrl + click arrives as the context menu, never as a click: it adds the row all the same. A real right click is left alone.
        onContextMenu={(e) => {
          if (!e.ctrlKey || e.button !== 0) return;
          e.preventDefault();
          onSelect(node, { additive: true });
        }}
        className={`border-b border-border/30 cursor-pointer transition-colors text-xs ${isSelected ? 'bg-primary/10' : 'hover:bg-primary/5'}`}
      >
        <td className="px-2 py-1 w-5 text-center shrink-0">
          <span className="text-emerald-500 text-[9px]">●</span>
        </td>
        <td className="py-1 pr-2 max-w-0">
          <div className="flex items-center gap-1" style={{ paddingLeft: `${depth * 14}px` }}>
            {hasChildren
              ? (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onToggle(node.id); }}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                  title={isExpanded ? 'Collapse' : 'Expand'}
                >
                  {isExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                </button>
              )
              : <span className="w-3 shrink-0" />}
            {node.kind === 'feature' && <span className="text-primary text-[9px] shrink-0">▣</span>}
            <span className={`truncate ${
              node.kind === 'part' ? 'font-semibold' :
              node.kind === 'group' ? 'font-medium' :
              node.kind === 'operation' ? 'text-foreground' : 'text-foreground/75'
            }`}>{node.label}</span>
            {/* How many times the part is held for the step, as the cost engine states it (step-setups.ts); its reason on hover. */}
            {node.setups && (
              <span data-testid="step-setups" title={node.setupsWhy} className="shrink-0 rounded bg-muted px-1 text-[10px] leading-4 text-muted-foreground">
                {node.setups}
              </span>
            )}
          </div>
        </td>
        <td className="px-2 py-1 text-muted-foreground text-[11px] truncate max-w-0 w-28">
          {node.factory ?? factory}
        </td>
        <td className="px-2 py-1 text-muted-foreground text-[11px] truncate max-w-0 w-40">
          {node.machine ?? ''}
        </td>
      </tr>
      {isExpanded && node.children?.map((child) => (
        <TreeRow key={child.id} node={child} depth={depth + 1} expanded={expanded}
          selectedId={selectedId} pickedIds={pickedIds} onToggle={onToggle} onSelect={onSelect} factory={factory} />
      ))}
    </>
  );
}

// Which molding routes can be set is moldingRouteSelectability (lib/routing/molding-route-selectability.ts): every molding process the apply endpoint accepts, when the part can be made by it and it is priced.


// ── Dynamic route step model (sheet_metal only — real, DB-driven, no
// hardcoded option lists) ────────────────────────────────────────────────────
// The shape itself now lives in lib/routing/route-step.ts alongside
// computeChainTotals, so the editor's totals arithmetic is a pure, directly
// testable function instead of JSX-embedded math. See WorkflowRouteStep's own
// doc comments for the provenance rules on each field.
type DynamicRouteStep = WorkflowRouteStep;

// ── RouteSelectionDialog (Workflow Builder) ────────────────────────────────────

function RouteSelectionDialog({
  open, onClose, onApplied, partFamily, currentRouteId, onSelectRoute, factory = DEFAULT_FACTORY,
  itemId, batchSize, existingCuttingRouteId, existingSteps, cost, onAddOperation,
}: {
  /** Machining: add a catalog process and operation to the part by hand (opens it as a new line on the Cost tab). */
  onAddOperation?: (op: Omit<AddProcessRequest, 'key'>) => void;
  open: boolean;
  // Cancel / backdrop-dismiss / Escape — genuinely closing without applying.
  // Falls back to Auto routing if no manual route had ever been applied yet.
  onClose: () => void;
  // A route was just successfully applied — just close, never fall back to
  // Auto. Calling onClose() here instead used to race: onSelectRoute's
  // setProcessRouting('manual')/setSelectedManualRoute(route) haven't
  // re-rendered yet when onClose's own "if (!selectedManualRoute) revert to
  // auto" check runs in the same tick, so it read the pre-update (null) value
  // and clobbered 'manual' back to 'auto' immediately after every apply.
  onApplied: () => void;
  partFamily: string | null;
  currentRouteId: string | null;
  onSelectRoute: (route: ManualRouteOption) => void;
  cost: CostSummaryDto | null;
  factory?: string;
  itemId?: string;
  batchSize: number | undefined;
  // Exact identity of the currently-applied dynamic route (see
  // ManualRouteOption.dynamicCuttingRouteId/dynamicSteps) — when present and
  // still a valid real route, reopening this dialog to edit restores exactly
  // what's applied instead of resetting to the CAD-optimal default (which is
  // only right the FIRST time a part gets a manual route, not on every re-edit).
  existingCuttingRouteId?: string | null;
  existingSteps?: ManualRouteOption['dynamicSteps'];
}) {
  const isSheetMetal = partFamily === 'sheet_metal';
  const patchSecondary = usePatchScenarioOverrides();
  // Plastic-molded parts: the backend's getRouteComparison() computes real, priced IM routes
  // for this exact item (3 real tonnage-tier presses using the real
  // injection_molding machine class, plus Compression/Reaction Injection/
  // Structural Foam Molding for cost comparison — see bom-items.service.ts's
  // imRoutes assembly) through the SAME endpoint useRouteComparison already
  // calls — this was a frontend wiring gap, not a missing backend capability.
  const isIM = partFamily === 'plastic_molded';
  // Machined parts: getRouteComparison() prices one complete route per real
  // catalog machine class (3 Axis Mill, 2 Axis Lathe, ... -- the registered
  // milling/turning engines), each already a full multi-line quote, exactly
  // like the plastic-molding routes. Both use the same complete-route pane.
  const isMachining = partFamily === 'milled' || partFamily === 'turned' || partFamily === 'mill_turn';
  // Die-cast parts: one complete route per die-casting process (High Pressure / Gravity); sand-cast parts: the sand route as quoted.
  const isDieCast = partFamily === 'die_cast';
  const isSandCast = partFamily === 'sand_cast';
  // Investment-cast parts: the investment casting route as quoted, like sand.
  const isInvestmentCast = partFamily === 'investment_cast';
  // Forged parts: the closed-die forging route as quoted, like sand.
  const isForged = partFamily === 'forged';
  const isPowderMetal = partFamily === 'powder_metal';
  // Hydroformed parts: Hydroform Deep Draw and Hydroform Fluid Cell, each the full quote (process-group.ts routingFamilyOf).
  const isHydroforming = partFamily === 'hydroforming';
  // Roll formed parts: the coil line ending in a Scissor or a Blade cut-off, each the full quote (process-group.ts routingFamilyOf).
  const isRollForming = partFamily === 'roll_forming';
  const isCompleteRouteFamily = isCompleteRouteFamilyOf(partFamily);

  // ── Universal real machine/rate resolution — ONE fetch each, no fixed
  // per-class array. The old array existed because React hooks can't be
  // called in a variable-length loop — but mhrApi.getAll/getBenchmarkRates
  // both treat machineClass as optional (lib/api/mhr.ts), returning every
  // class for the location when omitted. Filtering client-side per row
  // removes that ceiling structurally, which is what actually made dynamic
  // (any number of, any class) steps possible.
  // Real HR Rates machines only (memory/-backed, migration 805). A class with
  // no machine at this location resolves to null — never a benchmark row.
  // The slim picker rows (every machine at the location, with its real rate),
  // the same list ProcessCostDialog picks from.
  const allMhr = useMHRPickerRows(factory, { enabled: open });
  const resolveForClass = (cls: string): { id: string; machineName: string; rate: number } | null => {
    const own = (allMhr.data ?? []).filter((r) => r.machineClass === cls);
    if (own.length === 0) return null;
    const cheapest = own.reduce((a, b) => (b.mhrUsdPerHour < a.mhrUsdPerHour ? b : a));
    return { id: cheapest.id, machineName: cheapest.machineName, rate: cheapest.mhrUsdPerHour };
  };

  // ═══ Dynamic path (sheet_metal): real, comparison-driven steps ═══════════
  // "Add Step" can only ever offer operations from this real, already-
  // engine-computed set — never an unconstrained browse of the whole DB
  // catalog. Every route the engine returns shares identical non-cutting
  // lines (see getRouteComparison's "shared process lines" — gated purely by
  // this part's real geometry, not by cutting method), so any one route's
  // full line set (minus its own cutting line) is the real universe of
  // addable operations; cutting itself gets exactly 3 real alternatives.
  const comparison = useRouteComparison((isSheetMetal || isCompleteRouteFamily) ? itemId : undefined, batchSize, factory);
  // Real 'forming' routes (Standard/Tandem/Progressive-Die Press, Roll
  // Bending — see RouteResultDto.processFamily) have NO Press Brake/
  // Deburring/Inspection lines of their own (they're complete single-
  // process alternatives). Every computation below this point assumes a
  // shared cut+bend+deburr+inspect chain across all candidate routes —
  // leaving forming routes mixed in made cuttingMachineClassesFromRoutes'
  // "shared across every route" check fail for press_brake/deburring/
  // inspection entirely (since forming routes never have them), silently
  // emptying sharedLines and wrongly flagging real shared operations as
  // "missing" for cutting routes that DO have them. Filtered once, here, at
  // the source — every downstream use (sharedLines, cuttingLineByRouteId,
  // the route-tree adapter, the restore/seeding effect) inherits the fix.
  // Unfiltered — feeds the route TREE only (real forming routes shown as
  // real, visible, non-selectable rows, matching route5.png's reference
  // structure). Every other computation below stays on the cutting-only
  // realRoutes, since forming routes have no shared Press Brake/Deburring/
  // Inspection lines and would break that "shared across every route" logic.
  const allRoutesForTree = comparison.data?.routes ?? [];
  const realRoutes = allRoutesForTree.filter((r) => r.processFamily === 'cutting');
  const cuttingMachineClasses = cuttingMachineClassesFromRoutes(realRoutes);
  const sharedLines: ProcessLineCost[] = (realRoutes[0]?.processLines ?? []).filter(
    (l) => !cuttingMachineClasses.has(l.machineClass),
  );
  const cuttingLineByRouteId = new Map<string, ProcessLineCost>();
  for (const r of realRoutes) {
    const cuttingLine = r.processLines.find((l) => cuttingMachineClasses.has(l.machineClass));
    if (cuttingLine) cuttingLineByRouteId.set(r.routeId, cuttingLine);
  }

  const [cuttingRouteId, setCuttingRouteId] = useState<string | null>(null);
  const [additionalSteps, setAdditionalSteps] = useState<DynamicRouteStep[] | null>(null);
  // Ordering is a real user choice now (cost / cycle time / CAD-optimal-first)
  // rather than whatever order the API happened to return — see
  // lib/routing/route-sort.ts for why 'recommended' pins exactly one route
  // instead of inventing a score for the other twelve.
  const [sortMode, setSortMode] = useState<RouteSortMode>('recommended');
  const wasOpenRef = useRef(false);

  // Multi-route tree (reference USA Digital Factory style: one real row per
  // registered-engine route — cutting AND forming, matching route5.png's reference structure
  // where Prog Die/Tandem Die are real, visible rows too, not hidden).
  // adaptRoutesToTree validates allRoutesForTree's shape at this boundary
  // (RouteTreeValidationError) — a malformed route fails loudly to an empty
  // tree + console error instead of crashing the dialog.
  const routeTree = useMemo<RouteNode[]>(() => {
    try {
      // Forming routes are real, priced, and worth comparing here, so they stay
      // visible with their full chain — but this builder STAGES a route through
      // applyCustomRoute, whose contract accepts only a cutting route as its
      // base (ApplyCustomRouteDto.baseCuttingRouteId is @IsIn(
      // VALID_BASE_CUTTING_ROUTE_IDS) = getCuttingRouteIds() only). They are
      // applied from the Route Comparison card's own Set Route instead, which
      // goes through plain applyRoute — whose VALID_ROUTE_IDS does include
      // getFormingRouteIds().
      //
      // Root-caused 2026-09-04: the tree marked every route selectable, so
      // picking a forming route and pressing "Set Route" ran
      // handleSetRouteDynamic, found no cutting line for it in
      // cuttingLineByRouteId, and returned early — an enabled button that
      // silently did nothing, with no message and no state change. Marking the
      // real constraint on the node (the exact purpose of RouteNode.selectable /
      // selectionNote) states it up front instead.
      return adaptRoutesToTree(allRoutesForTree).map((node) => {
        // Only the sheet-metal builder stages cutting routes; a hydroformed part's routes are forming routes set as they are.
        if (isSheetMetal && node.processFamily === 'forming') {
          return {
            ...node,
            selectable: false,
            selectionNote: 'Compare only here — apply this route from the Route Comparison card. The Workflow Builder stages cutting routes, which it can then edit step by step.',
          };
        }
        // Real, confirmed gap (2026-09-11): getRouteComparison() pushes
        // Compression/Reaction Injection/Structural Foam Molding into the
        // same array as the 3 real injection tonnage tiers purely so cost
        // comparison (badges) considers them — apply-route.dto.ts's
        // VALID_ROUTE_IDS deliberately excludes all 3 (see that array's own
        // comment: "never meant to be auto-applied, since none of the 3 ids
        // are registered apply targets"), and no real material/process
        // compatibility check exists yet (compression/RIM molding needs a
        // thermoset resin; this part's actual material has not been verified
        // against that real 35/38-material compatibility set). Shown for
        // honest cost comparison, not offered as a switchable route here —
        // same disclosed-constraint pattern as the forming-route branch above.
        // A complete route (a machining machine, a casting or forging process) can be set whenever it is priced: manual routing is the
        // engineer's choice, and a route the engine does not recommend says so on its row (completeRouteSelectability). Molding keeps its own rule below.
        if (isCompleteRouteFamily && !isIM) {
          const dto = allRoutesForTree.find((r) => r.routeId === node.id);
          if (!dto) return node;
          const { selectable, note } = completeRouteSelectability(dto);
          return { ...node, selectable, selectionNote: note };
        }
        // Reported live (Rtp2): a staged Turret Punching route was refused at Apply
        // with 400 "cycle time is unavailable ... No records were written" because
        // its punching/nibbling has no costing data. apply-custom-route refuses any
        // route with a data gap, so the builder must not offer one: state the exact
        // gap here, before the click, instead of after Apply.
        if (isSheetMetal) {
          const dto = allRoutesForTree.find((r) => r.routeId === node.id);
          const gap = dto && !dto.dataComplete ? dto.dataGaps[0] : undefined;
          if (gap) {
            return {
              ...node,
              selectable: false,
              selectionNote: `Incomplete data — cannot be applied: ${gap.reason}`,
            };
          }
        }
        if (isIM) {
          const dto = allRoutesForTree.find((r) => r.routeId === node.id);
          if (!dto) return { ...node, selectable: false, selectionNote: 'This route was not priced for the part.' };
          const { selectable, note } = moldingRouteSelectability(dto);
          return { ...node, selectable, ...(note ? { selectionNote: note } : {}) };
        }
        return node;
      });
    } catch (err) {
      if (err instanceof RouteTreeValidationError) {
        console.error('[RouteSelectionDialog] adaptRoutesToTree rejected the real route-comparison result', err.issues);
      } else {
        console.error('[RouteSelectionDialog] adaptRoutesToTree failed', err);
      }
      return [];
    }
  }, [allRoutesForTree, isCompleteRouteFamily, isIM, isSheetMetal]);
  // The selected route as the comparison list itself models it, plus the raw
  // DTO behind it — the editor needs route-level material cost and the display
  // currency, which are real fields on RouteResultDto that the tree adapter's
  // (deliberately narrow, validated) RouteNode shape does not carry.
  const selectedRouteNode = routeTree.find((n) => n.id === cuttingRouteId) ?? null;
  const selectedRouteDto = allRoutesForTree.find((r) => r.routeId === cuttingRouteId) ?? null;
  // Route totals/rates are already in the factory's local currency — the old
  // RouteTree hardcoded '$' over them, mislabelling every non-USD factory.
  const currencySymbol = comparison.data?.currencySymbol ?? '';

  // Root-caused (2026-09-04): clicking a different route row only ever set
  // cuttingRouteId — additionalSteps stayed whatever was seeded/restored for
  // the PREVIOUS session's route (sometimes genuinely empty, e.g. a route
  // applied before this real geometry existed), so the top summary panel
  // showed "missing operations" for Press Brake/Deburring/Inspection even
  // though the SAME route's own read-only expanded chain (built straight
  // from route.processLines) already had them. sharedLines is identical
  // real content regardless of which cutting route is selected (same part
  // geometry — see the comment on its own declaration above), so a manual
  // route switch always reseeding from it is a real, honest "start this
  // route's editable chain from what it actually has", not data loss.
  function selectCuttingRoute(routeId: string) {
    // Re-clicking the row you're already on (e.g. just to collapse/expand
    // it) must NOT wipe steps you've manually added/reordered/removed —
    // only a genuine switch to a DIFFERENT cutting route reseeds.
    if (routeId !== cuttingRouteId) {
      setAdditionalSteps(sharedLines.map((l, i) => ({
        key: `${l.process}-${i}`, process: l.process, machineClass: l.machineClass,
        machineName: l.machineName ?? null,
        hourlyRate: l.hourlyRate, cycleTimeMin: l.cycleTimeMin, totalCost: l.totalCost, isReal: true,
      })));
    }
    setCuttingRouteId(routeId);
  }

  // The backend's own recommendation — selectRecommendedRoute: the cheapest
  // candidate that is both physically capable and fully costed, from real
  // rates, real machine capability and real cycle times.
  //
  // This was computeRouteScore's winner: a frontend weighted score over
  // hand-authored bases (85/70/...) and hardcoded volume breakpoints
  // (< 5,000 / > 50,000 pcs) that exist nowhere in the reference data. It
  // decided which cutting route the Workflow Builder pre-selected, and a user
  // who applied that pre-selection without changing it applied a route chosen
  // by those literals. Two recommenders for one decision, and this was the one
  // the user saw first.
  // The backend recommendation (selectRecommendedRoute over autoRoutable
  // routes) is a cutting route, or — when the annual volume meets its sourced
  // minimum and the die is fully priced — a hard-tooling route (Progressive
  // Die / Tandem Press; see isAutoRoutable). A hard-tooling route has no
  // cut → bend → finish chain for this cutting-only Workflow Builder to stage,
  // so recommendedCuttingRouteId below is null for it and nothing here is
  // pre-selected; Auto applies that route directly. topRouteIds is computed
  // over `realRoutes` (cutting-only) for the same reason.
  const recommendedCuttingId = comparison.data?.recommendedRouteId ?? null;
  // Up to the top 3 real cutting routes for this part, same ranking as
  // recommendedCuttingId's single winner (selectTopRoutes uses the identical
  // eligibility gate/tie-break as the backend's own selectRecommendedRoute), so
  // the comparison list always surfaces the real best few candidates instead of
  // pinning only one — topRouteIds[0] always equals recommendedCuttingId
  // whenever a candidate qualifies.
  const topRouteIds = selectTopRoutes(realRoutes, 3).map((r) => r.routeId);
  // Defensive real-data consistency check, not a second recommendation: the
  // backend already guarantees recommendedCuttingId is a cutting route, so
  // this only protects against a route id the backend named that this
  // cutting-only view somehow doesn't have a line for (e.g. a stale cache).
  const recommendedCuttingRouteId =
    recommendedCuttingId && cuttingLineByRouteId.has(recommendedCuttingId)
      ? recommendedCuttingId
      : null;
  // (The selected route's own label is no longer re-derived here — the editor
  // pane titles itself from the very RouteNode the comparison list selected,
  // so the two can no longer drift apart.)
  // Surfaced only as an honest "previously applied X" note when it differs
  // from the CAD-optimal pick above — the dialog's default no longer follows
  // it (see the seeding effect below), but silently discarding it would hide
  // a real change from the user.
  const previouslyAppliedRouteLabel = (currentRouteId && currentRouteId !== recommendedCuttingId)
    ? realRoutes.find((r) => r.routeId === currentRouteId)?.routeLabel ?? null
    : null;

  // ── "Add operation" — the full real catalog (process_calculator_mappings),
  // same source and derivation pattern as ProcessCostDialog's own hierarchical
  // picker, so any real, active catalog operation can be added, not just ones
  // this part's geometry already triggered. An operation added this way that
  // ISN'T also a real engine-computed line for this part gets a real machine
  // rate (resolveForClass) but an honest null cost / 0 cycle time — see
  // WorkflowRouteStep.isReal.
  //
  // Presented as ONE searchable list keeping Group › Route as visible section
  // headings (AddOperationPicker), replacing the three chained native selects
  // this used to need: the hierarchy is real and worth showing, but it was
  // being used as a mandatory drill-down rather than as orientation, so
  // adding one known operation cost four interactions and offered no search.
  const { data: allMappingsData } = useProcessCalculatorMappings({ limit: 1000 }, { enabled: open && (isSheetMetal || isMachining) });
  const addOperationOptions: AddOperationOption[] = (allMappingsData?.mappings ?? [])
    .filter((m) => m.isActive)
    // Already in the chain, under either naming system (catalog operation
    // names differ from the engine's own process labels for the same class).
    .filter((m) => !(additionalSteps ?? []).some((s) => s.process === m.operation || s.machineClass === m.machineClass))
    // The cutting operation is the route selection itself (pinned, chosen in
    // the comparison list) — offering it again as an addable extra step would
    // contradict that and let one route carry two cutting operations.
    .filter((m) => !(cuttingRouteId && m.machineClass && cuttingLineByRouteId.get(cuttingRouteId)?.machineClass === m.machineClass))
    .map((m) => ({
      operation: m.operation,
      processGroup: m.processGroup,
      processRoute: m.processRoute,
      machineClass: m.machineClass ?? null,
    }));
  // A complete-route family (casting, forging, molding, machining) opens on a route, never an empty pane: the one picked here while it is
  // still priced, else the quoted one (the backend's recommendedRouteId), else the first feasible.
  useEffect(() => {
    if (!open || !isCompleteRouteFamily || allRoutesForTree.length === 0) return;
    if (cuttingRouteId && allRoutesForTree.some((r) => r.routeId === cuttingRouteId)) return;
    const quoted = comparison.data?.recommendedRouteId;
    const pick = (quoted && allRoutesForTree.some((r) => r.routeId === quoted) ? quoted : null)
      ?? allRoutesForTree.find((r) => r.isFeasible)?.routeId ?? allRoutesForTree[0]!.routeId;
    setCuttingRouteId(pick);
  }, [open, isCompleteRouteFamily, allRoutesForTree, cuttingRouteId, comparison.data?.recommendedRouteId]);

  useEffect(() => {
    if (!isSheetMetal) return;
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened || realRoutes.length === 0) return;

    // Editing an already-applied dynamic route restores exactly what's
    // applied — CAD-optimal is only the right default the FIRST time a part
    // gets a manual route, not every time its existing custom route is
    // reopened (that would silently discard the customization on every edit).
    if (existingCuttingRouteId && cuttingLineByRouteId.has(existingCuttingRouteId)) {
      setCuttingRouteId(existingCuttingRouteId);
      setAdditionalSteps((existingSteps ?? []).map((s, i): DynamicRouteStep => {
        // Match by machineClass, not process name — process_cost_records.operation
        // is resolved from process_calculator_mappings' real catalog name (e.g.
        // "Bend Brake", "Deburr") at apply time, which differs from the cost
        // engine's own internal process label ("Press Brake", "Deburring") for
        // the exact same machine class. machineClass is the stable identifier
        // both sides agree on; process is only a cosmetic display string that
        // differs between the two naming systems. Matching by process name here
        // silently lost the real engine cycleTimeMin/hourlyRate on every restore
        // for these two classes, falling back to isReal:false + cycleTimeMin:0.
        const real = sharedLines.find((l) => l.machineClass === s.machineClass) ?? sharedLines.find((l) => l.process === s.process);
        if (real) {
          return {
            key: `${s.process}-${i}`, process: real.process, machineClass: real.machineClass,
            machineName: real.machineName ?? null,
            hourlyRate: real.hourlyRate, cycleTimeMin: real.cycleTimeMin, totalCost: real.totalCost, isReal: true,
          };
        }
        const resolved = resolveForClass(s.machineClass);
        return {
          key: `${s.process}-${i}`, process: s.process, machineClass: s.machineClass,
          machineName: resolved?.machineName ?? null,
          hourlyRate: resolved?.rate ?? 0, cycleTimeMin: 0, totalCost: null, isReal: false,
          ...(s.processGroup !== undefined ? { processGroup: s.processGroup } : {}),
          ...(s.processRoute !== undefined ? { processRoute: s.processRoute } : {}),
        };
      }));
      return;
    }

    // No existing dynamic route to restore — default to recommendedCuttingRouteId,
    // the real backend recommendation (always a cutting route, by the
    // processFamily==='cutting' gate in attachToRoutes). realRoutes[0] only
    // applies in the genuine edge case where no cutting route qualifies at all
    // (every one infeasible or data-incomplete for this part) — real backend
    // data, just an arbitrary UI focus with nothing left to rank.
    setCuttingRouteId(recommendedCuttingRouteId ?? realRoutes[0]!.routeId);
    setAdditionalSteps(sharedLines.map((l, i) => ({
      key: `${l.process}-${i}`, process: l.process, machineClass: l.machineClass,
      machineName: l.machineName ?? null,
      hourlyRate: l.hourlyRate, cycleTimeMin: l.cycleTimeMin, totalCost: l.totalCost, isReal: true,
    })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isSheetMetal, realRoutes.length]);

  const orderedRealProcesses = [
    cuttingRouteId ? cuttingLineByRouteId.get(cuttingRouteId)?.process : null,
    ...(additionalSteps ?? []).map((s) => s.process),
  ].filter((p): p is string => !!p);
  const stepOrderWarnings = orderingWarnings(orderedRealProcesses);
  // Real, geometry-triggered operations (sharedLines) this part actually
  // needs but that aren't in the current step list — happens whenever an
  // existing custom route is being re-edited (that path restores exactly
  // what was applied before, deliberately not auto-adding new steps — see
  // the seeding effect above) and the part's detected features have since
  // gained a new real operation (e.g. threads detected → Tapping) that
  // predates this particular saved route. Surfaced as an explicit prompt
  // instead of silently omitted or silently force-added.
  // Matched by machineClass, not process name — see the restore-effect
  // comment above for why a name-only match spuriously flagged Press
  // Brake/Deburring as "missing" (they were present, just stored under
  // the catalog's own operation name, "Bend Brake"/"Deburr").
  const missingRealSteps = sharedLines.filter(
    (l) => !(additionalSteps ?? []).some((s) => s.machineClass === l.machineClass || s.process === l.process),
  );
  function addMissingStep(l: ProcessLineCost) {
    setAdditionalSteps((prev) => [...(prev ?? []), {
      key: `${l.process}-${Date.now()}`, process: l.process, machineClass: l.machineClass,
      machineName: l.machineName ?? null,
      hourlyRate: l.hourlyRate, cycleTimeMin: l.cycleTimeMin, totalCost: l.totalCost, isReal: true,
    }]);
  }

  function moveStep(index: number, dir: -1 | 1) {
    setAdditionalSteps((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      const swapWith = index + dir;
      if (swapWith < 0 || swapWith >= next.length) return prev;
      [next[index], next[swapWith]] = [next[swapWith]!, next[index]!];
      return next;
    });
  }
  function removeStep(key: string) {
    setAdditionalSteps((prev) => prev?.filter((s) => s.key !== key) ?? prev);
  }
  // Adds the operation picked in AddOperationPicker. If it matches a real,
  // engine-computed line for this part (isReal: true), reuse its real
  // cycleTimeMin/hourlyRate/totalCost verbatim. Otherwise it's a real catalog
  // operation with no geometric trigger here yet — real machine class + real
  // machine rate (resolveForClass), but an honest 0 cycle time and null cost,
  // never fabricated (see applyCustomRoute server-side).
  function addStepFromCatalog(mapping: AddOperationOption) {
    // Match by machineClass, not operation name — see the identical comment on
    // the restore-effect lookup above for why (catalog operation names like
    // "Bend Brake"/"Deburr" differ from the engine's own process labels
    // "Press Brake"/"Deburring" for the same machine class).
    const real = mapping.machineClass
      ? sharedLines.find((l) => l.machineClass === mapping.machineClass)
      : sharedLines.find((l) => l.process === mapping.operation);
    const key = `${mapping.operation}-${Date.now()}`;
    if (real) {
      setAdditionalSteps((prev) => [...(prev ?? []), {
        key, process: real.process, machineClass: real.machineClass,
        machineName: real.machineName ?? null,
        hourlyRate: real.hourlyRate, cycleTimeMin: real.cycleTimeMin, totalCost: real.totalCost, isReal: true,
      }]);
    } else if (mapping.machineClass) {
      const resolved = resolveForClass(mapping.machineClass);
      setAdditionalSteps((prev) => [...(prev ?? []), {
        key, process: mapping.operation, machineClass: mapping.machineClass!,
        machineName: resolved?.machineName ?? null,
        hourlyRate: resolved?.rate ?? 0, cycleTimeMin: 0, totalCost: null, isReal: false,
        processGroup: mapping.processGroup, processRoute: mapping.processRoute,
      }]);
    }
  }

  // Stages the dynamic (sheet-metal) route — builds the same ApplyCustomRouteStep
  // shape apply-custom-route will eventually need, but does NOT call the API
  // here. "Set Route" only sets processRouting='manual'/selectedManualRoute in
  // the parent; the real apply-custom-route call happens later, inside Apply
  // Scenario (see the parent's applyScenario), bundled with whatever Digital
  // Factory/Batch Size is committed at that point.
  function handleSetRouteDynamic() {
    if (!cuttingRouteId || !additionalSteps) return;
    const cuttingLine = cuttingLineByRouteId.get(cuttingRouteId);
    if (!cuttingLine) return;
    // Pin the exact real machine shown in this dialog for every step — the
    // engine's own internal selection could otherwise independently pick a
    // different real machine of the same class than what was displayed.
    const allClasses = [cuttingLine.machineClass, ...additionalSteps.map((s) => s.machineClass)];
    const machineOverrides: { processKey: string; mhrRecordId: string }[] = [];
    for (const cls of allClasses) {
      const resolved = resolveForClass(cls);
      if (resolved) machineOverrides.push({ processKey: cls, mhrRecordId: resolved.id });
    }
    const route: ManualRouteOption = {
      id: `custom-${Date.now()}`,
      label: [cuttingLine.process, ...additionalSteps.map((s) => s.process)].filter(Boolean).join(' + ') || 'Custom Workflow',
      complexityLevel: 'standard',
      isRecommended: false,
      processes: orderedRealProcesses,
      rationale: 'Custom workflow — assembled step by step, staged for Apply Scenario',
      machineOverrides,
      dynamicCuttingRouteId: cuttingRouteId,
      dynamicCuttingStep: { process: cuttingLine.process, machineClass: cuttingLine.machineClass },
      dynamicSteps: additionalSteps.map((s) => ({
        process: s.process, machineClass: s.machineClass, isReal: s.isReal,
        ...(s.processGroup !== undefined ? { processGroup: s.processGroup } : {}),
        ...(s.processRoute !== undefined ? { processRoute: s.processRoute } : {}),
      })),
    };
    onSelectRoute(route);
    onApplied();
  }

  // ═══ Dynamic path: the route-defining first operation, as an editor step ═══
  // Shown pinned at the head of the chain rather than as a separate read-only
  // list above it, so each operation appears exactly once. It carries the same
  // real engine numbers as every other step (ProcessLineCost), including the
  // machine the engine ACTUALLY selected — the retired flow diagram labelled
  // this node with resolveForClass()'s independent "cheapest machine of this
  // class" pick while printing the engine's numbers beside it, which is the
  // same display divergence WorkflowRouteStep.machineName was introduced to
  // stop in the step table.
  const dynamicCuttingStep: DynamicRouteStep | null = (() => {
    const cl = cuttingRouteId ? cuttingLineByRouteId.get(cuttingRouteId) : undefined;
    if (!cl) return null;
    return {
      key: `cutting:${cl.machineClass}`,
      process: cl.process,
      machineClass: cl.machineClass,
      machineName: cl.machineName ?? null,
      hourlyRate: cl.hourlyRate,
      cycleTimeMin: cl.cycleTimeMin,
      totalCost: cl.totalCost,
      isReal: true,
    };
  })();

  // ═══ IM path (plastic_molded): pick one of the real, priced routes
  // getRouteComparison() already computed — no per-step composition, since
  // each real IM route (a real registered engine: Injection Molding at 3
  // tonnage tiers, or Compression/Reaction Injection/Structural Foam
  // Molding) is already a complete, self-contained multi-line quote (Mold
  // Setup/Injection/Packing/Cooling/Ejection/Inspections all included). ═══
  // A complete route can be set when apply-route accepts it: for plastic, a molding process the part can be made by
  // (moldingRouteSelectability); for every other family whose comparison lists complete routes (machining, casting, forging, powder
  // metal, composites, additive, bar and tube, an assembly, a weldment), any priced one, recommended or not (completeRouteSelectability).
  const isCompleteRouteApplicable = (routeId: string | null): boolean => {
    const dto = routeId ? allRoutesForTree.find((r) => r.routeId === routeId) : undefined;
    if (!dto) return false;
    if (isIM) return moldingRouteSelectability(dto).selectable;
    return isCompleteRouteFamily && completeRouteSelectability(dto).selectable;
  };

  function handleApplyCompleteRoute() {
    const selected = allRoutesForTree.find((r) => r.routeId === cuttingRouteId);
    if (!selected || !isCompleteRouteApplicable(selected.routeId)) return;
    const route: ManualRouteOption = {
      id: `custom-${Date.now()}`,
      label: selected.routeLabel,
      complexityLevel: 'standard',
      isRecommended: false,
      processes: selected.processLines.map((l) => l.process),
      rationale: `${selected.routeLabel} route — selected in Workflow Builder`,
      directApplyRouteId: selected.routeId,
      // Its family's route key ("partassembly-robotic" -> partAssemblyRoute "robotic"), or a die casting route's process.
      routePicks: routePicksOf(selected, partFamily),
    };
    onSelectRoute(route);
    onApplied();
  }

  const canSetDynamicRoute = !!cuttingRouteId && !!additionalSteps && !!dynamicCuttingStep;
  const canSetCompleteRoute = isCompleteRouteApplicable(cuttingRouteId);
  // Heat, surface and other secondary operations sit in a column beside the routes, so they are seen while a route is compared.
  const showSecondary = !isSheetMetal && !!cost?.secondaryOperations && !!itemId;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      {/* Wide enough to hold the comparison list and the step editor side by
          side. NN/g's data-table research is explicit that the "view or edit a
          single record" task wants the record visible ALONGSIDE the rows you
          are comparing it against, not stacked behind an accordion inside one
          of them — a 672px column could never do both at once. */}
      <DialogContent
        className="w-[96vw] max-w-[1400px] p-0 gap-0 overflow-hidden flex flex-col"
        style={{ height: 'min(94vh, 900px)' }}
      >

        <DialogHeader className="px-5 py-3 border-b shrink-0 space-y-1 text-left sm:text-left">
          <DialogTitle className="text-base leading-none">Workflow Builder</DialogTitle>
          <p className="text-xs text-muted-foreground leading-snug">
            {isSheetMetal
              ? 'Compare every route priced for this part, then adjust the chosen route’s operations.'
              : isIM
                ? 'Compare every real molding route priced for this part, then set one as the applied route.'
                : isMachining
                  ? 'Compare every machine route priced for this part, then set one as the applied route.'
                  : isCompleteRouteFamily
                    ? 'Compare every route priced for this part, then set one as the applied route. The quoted route is selected.'
                    : 'No priced routes are available for this part family yet.'}
          </p>
        </DialogHeader>

        {isIM && comparison.data?.materialNote && (
          <div role="alert" className="shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-5 py-2 text-xs leading-snug text-amber-700 dark:text-amber-400">
            <span className="font-medium">Material: </span>{comparison.data.materialNote.reason}
          </div>
        )}

        {isSheetMetal ? (
          <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[minmax(300px,380px)_minmax(0,1fr)_minmax(250px,300px)] divide-y md:divide-y-0 md:divide-x divide-border/60">
            <RouteCompareList
              nodes={routeTree}
              selectedId={cuttingRouteId}
              onSelect={(node) => { selectCuttingRoute(node.id); }}
              recommendedIds={topRouteIds}
              sortMode={sortMode}
              onSortModeChange={setSortMode}
              currencySymbol={currencySymbol}
              isLoading={comparison.isLoading}
              errorMessage={comparison.error instanceof Error ? comparison.error.message : null}
            />
            <RouteStepEditor
              route={selectedRouteNode}
              cuttingStep={dynamicCuttingStep}
              steps={additionalSteps ?? []}
              onMoveStep={moveStep}
              onRemoveStep={removeStep}
              onAddOperation={addStepFromCatalog}
              addOperationOptions={addOperationOptions}
              stepOrderWarnings={stepOrderWarnings}
              missingSteps={missingRealSteps}
              onAddMissingStep={(m) => {
                const line = missingRealSteps.find((l) => l.machineClass === m.machineClass);
                if (line) addMissingStep(line);
              }}
              materialCost={selectedRouteDto?.materialCost ?? null}
              currencySymbol={currencySymbol}
              // Compared against the exact same default the seeding effect above
              // computed, so the two can never disagree.
              provenanceLabel={cuttingRouteId
                ? (cuttingRouteId === (recommendedCuttingRouteId ?? realRoutes[0]?.routeId) ? 'CAD-optimal' : 'Custom')
                : null}
              previouslyAppliedLabel={previouslyAppliedRouteLabel}
            />
            {/* Side panel: every pane scrolls on its own, so the route list, the
                workflow and the secondary operations are all visible at once
                instead of stacking under the grid and squeezing it. */}
            <aside className="min-h-0 overflow-y-auto p-4 space-y-2 bg-muted/10">
              <div>
                <h4 className="text-xs font-semibold">Secondary operations</h4>
                <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                  Heat treatment, surface treatment and other. Added to the route you set, Auto or Manual; saved as soon as you tick.
                </p>
              </div>
              {cost?.secondaryOperations && itemId ? (
                <SecondaryOperationsPicker
                  ops={cost.secondaryOperations}
                  currencySymbol={cost.currencySymbol ?? '$'}
                  disabled={patchSecondary.isPending}
                  onChange={(sel) => { patchSecondary.mutate({ id: itemId, patch: { secondaryOperations: sel } }); }}
                />
              ) : (
                <p className="text-[11px] text-muted-foreground">Not available for this part yet.</p>
              )}
            </aside>
          </div>
        ) : isCompleteRouteFamily ? (
          /* Complete-route path (plastic_molded, milled/turned/mill_turn): a
             real, priced route list — no per-step composition pane, since
             each real route here is already a complete quote (see
             handleApplyCompleteRoute). The right pane is a read-only view of
             the selected route's real processLines, not an editor. */
          <div className={`flex-1 min-h-0 grid grid-cols-1 divide-y md:divide-y-0 md:divide-x divide-border/60 ${showSecondary ? 'md:grid-cols-[minmax(300px,380px)_minmax(0,1fr)_minmax(280px,340px)]' : 'md:grid-cols-[minmax(320px,400px)_1fr]'}`}>
            <RouteCompareList
              nodes={routeTree}
              selectedId={cuttingRouteId}
              onSelect={(node) => { setCuttingRouteId(node.id); }}
              recommendedIds={isIM && comparison.data?.recommendedRouteId ? [comparison.data.recommendedRouteId] : []}
              topRecommendedLabel="Recommended"
              noCompatibleMessage={isIM ? comparison.data?.noCompatibleProcessMessage ?? null : null}
              sortMode={sortMode}
              onSortModeChange={setSortMode}
              currencySymbol={currencySymbol}
              isLoading={comparison.isLoading}
              errorMessage={comparison.error instanceof Error ? comparison.error.message : null}
              cuttingGroupMeta={isDieCast ? {
                title: 'Casting process',
                description: 'Each casting process priced as the full quote for this part (casting, its machining after casting, finishing): the die-casting processes, and for a part whose Process is Casting the sand and investment casting routes too. The recommended one is the cheapest feasible, tooling included.',
              } : isSandCast ? {
                title: 'Sand casting',
                description: 'The sand-casting route as quoted: melting, coremaking, moulding on the cheapest capable machine, pouring, shakeout and finishing. The Cost Guide compares the moulding machines.',
              } : isPowderMetal ? {
                title: 'Powder metal',
                description: 'The press-and-sinter route as quoted: the powder compacted to its green density on the cheapest press that delivers the force, takes the fill and fits the part, then sintered on the mesh belt furnace that carries it, with the powder. The Cost Guide sets the green density.',
              } : isForged ? {
                title: 'Forging',
                description: 'Each forging route of the part: closed-die on a hydraulic press, a die hammer or a mechanical press with transfer; open-die for a flashless shape; ring rolling for a ring. Each saws the bar into mults, heats them by induction (or in a gas furnace when too thick for the coils), forms them on the cheapest capable machine and trims the flash, with the bar and the dies.',
              } : isInvestmentCast ? {
                title: 'Investment casting',
                description: 'The investment casting route as quoted: wax pattern, tree, shell dips, de-waxing, burnout, pour, knockout, cut-off and finishing, each on the cheapest capable machine. Steps a tree shares are divided by its patterns.',
              } : isIM ? {
                title: 'Molding process',
                description: 'Real, priced alternatives for this part. Any molding process can be set when the part\'s material and features can be made by it and it is priced; a process that cannot says why on its row.',
              } : {
                title: 'Machine',
                description: 'One real, priced route per catalog machine for this part. Any priced machine can be set; one the engine does not recommend says why. A machine with nothing priced stays listed with the reason.',
              }}
              {...(isHydroforming ? { formingGroupMeta: {
                title: 'Hydroforming',
                description: 'Each route blanks and pierces the blank on the offline press, then forms it: Deep Draw on a round tool, draw by draw, or Fluid Cell on a tray of form blocks. The quoted one follows memory\'s depth / width rule unless the Cost Guide sets a route; a press that cannot take the part says why.',
              } } : isRollForming ? { formingGroupMeta: {
                title: 'Roll Forming',
                description: 'Each route is the coil line: uncoiled, flattened when the stock needs it, punched in the flat strip, roll formed station by station, seam welded when the section is closed, then cut to length by a Scissor or a Blade cut-off. The quoted one follows memory\'s rule (a closed section by blade, an open one by scissor) unless the Cost Guide sets one.',
              } } : {})}
            />
            <div className="flex-1 min-h-0 overflow-y-auto p-4">
              {/* Machining: add any catalog process and operation by hand. It opens as a new line on the Cost tab,
                  where its machine and calculator set the cycle time; nothing is added without them. */}
              {isMachining && onAddOperation && (
                <AddProcessOperationBar
                  rows={allMappingsData?.mappings ?? []}
                  processGroup="Machining"
                  onAdd={(row) => { onAddOperation({ processRoute: row.processRoute, operation: row.operation, machineClass: row.machineClass ?? null, category: row.machineCategory ?? null }); }}
                />
              )}
              {!selectedRouteDto ? (
                <p className="text-xs text-muted-foreground">Select a route on the left to see its full operation chain.</p>
              ) : (
                <>
                  <h4 className="text-sm font-semibold mb-2">{selectedRouteDto.routeLabel}</h4>
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
                        <th className="px-2 py-1.5 text-left">Operation</th>
                        <th className="px-2 py-1.5 text-left">Machine</th>
                        <th className="px-2 py-1.5 text-right">Cycle</th>
                        <th className="px-2 py-1.5 text-right">Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedRouteDto.processLines.map((line, i) => (
                        <tr key={`${line.process}-${String(i)}`} className="border-b border-border/40">
                          <td className="px-2 py-1.5">{line.process}</td>
                          <td className="px-2 py-1.5 text-muted-foreground">{line.machineName ?? '—'}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{formatEstCycleTime(line.cycleTimeMin * 60)}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{currencySymbol}{line.totalCost.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!isCompleteRouteApplicable(selectedRouteDto.routeId) ? (
                    <p className="mt-3 text-[11px] leading-snug text-muted-foreground">
                      This process cannot be set from here — see the note on its row in the list.
                    </p>
                  ) : !isIM && completeRouteSelectability(selectedRouteDto).note && (
                    <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-snug text-amber-700 dark:text-amber-400">
                      <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
                      <span>
                        The engine does not recommend this route{selectedRouteDto.capability.warnings[0] ? `: ${selectedRouteDto.capability.warnings[0]}` : '.'}{' '}
                        Set Route still applies it as your manual choice; what it cannot make is listed on the quote as not costed.
                      </span>
                    </p>
                  )}
                </>
              )}
            </div>
            {showSecondary && (
              <SecondaryOperationsPicker
                ops={cost!.secondaryOperations!}
                currencySymbol={cost!.currencySymbol ?? '$'}
                disabled={patchSecondary.isPending}
                onChange={(sel) => { patchSecondary.mutate({ id: itemId!, patch: { secondaryOperations: sel } }); }}
              />
            )}
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            <p className="text-xs text-muted-foreground">
              No priced routes are available for this part family yet.
            </p>
          </div>
        )}

        {/* Footer. The staging rule used to be an easily-missed right-aligned
            grey sentence next to the button it qualifies; it is the single
            most consequential thing in this dialog (this button writes
            nothing), so it now reads as a leading statement. */}
        <DialogFooter className="px-5 py-3 border-t shrink-0 gap-3 flex-col items-stretch sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-[56ch] text-left text-[11px] leading-snug text-muted-foreground">
            <span className="font-medium text-foreground">Nothing is written yet.</span>{' '}
            Set Route stages this as the manual route — apply it with the Cost Guide’s Apply button,
            together with any Digital Factory or Batch Size change.
          </p>
          <div className="flex shrink-0 justify-end gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button
              onClick={() => { if (isSheetMetal) handleSetRouteDynamic(); else if (isCompleteRouteFamily) handleApplyCompleteRoute(); }}
              disabled={isSheetMetal ? !canSetDynamicRoute : !canSetCompleteRoute}
            >
              Set Route
            </Button>
          </div>
        </DialogFooter>

      </DialogContent>
    </Dialog>
  );
}

// ── Machining required ────────────────────────────────────────────────────────
// Auto (the default) follows the engine: GET /bom-items/:id/machining-need --
// required tolerances against the casting process's capability, and hole
// castability -- and costs the machining group for every feature it finds
// needing it. No is the engineer's override, saved as
// scenario_overrides.requiresSecondaryMachining = false (no machining group).
// Auto clears it (null). A saved true (the former Yes) costs exactly what Auto
// does, so it reads as Auto.
function MachiningRequiredChoice({ itemId, choice, onChange }: {
  itemId: string;
  choice: boolean | undefined;
  onChange: (value: boolean | null) => void;
}) {
  const { data, isLoading } = useMachiningNeed(itemId);
  const engine = isLoading ? '…' : !data?.assessed ? 'not assessed' : data.result?.machiningRequired ? 'Yes' : 'No';
  const count = data?.result?.features.filter((f) => f.verdict === 'needs_machining').length ?? 0;
  return (
    <div className="pt-1.5 mt-1.5 border-t border-border/40">
      <p className="text-xs text-muted-foreground mb-1">Machining required?</p>
      <div className="flex items-center gap-4">
        {([null, false] as const).map((v) => (
          <label key={String(v)} className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="radio" name="requires_machining"
              checked={v === null ? choice !== false : choice === false}
              onChange={() => { onChange(v); }}
              className="accent-brand-600"
            />
            <span className="text-xs">{v === null ? 'Auto' : 'No'}</span>
          </label>
        ))}
      </div>
      <p className="text-[10px] text-muted-foreground leading-tight mt-1">
        Engine: {engine}{engine === 'Yes' ? ` (${count} feature${count === 1 ? '' : 's'} need machining)` : ''}
        {choice === false ? ' — set to No here; choose Auto to follow it.' : ' — Auto follows it.'}
        {data && !data.assessed && data.reason ? ` ${data.reason}` : ''}
      </p>
    </div>
  );
}

// ── MaterialPickerDialog ───────────────────────────────────────────────────────

function MatPropRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2 py-0.5">
      <span className="text-[10px] text-muted-foreground shrink-0 w-28">{label}</span>
      <span className="text-[10px] text-right font-medium leading-tight">{value ?? '—'}</span>
    </div>
  );
}

function MaterialPickerDialog({
  open, onClose, onSelect, processGroup, current, prices,
}: {
  open: boolean;
  onClose: () => void;
  onSelect: (grade: string) => void;
  /** The item's selected process: the group dropdown starts on "<process> materials" ("All Groups" shows every material). */
  processGroup: string | null;
  /** The part's Material Grade (costed, or staged and not applied yet): its row opens selected, in view. */
  current: string;
  /** The currency the part's cost is shown in: every catalog price (kept in USD) is shown in it. Null: not costed yet, so dollars. */
  prices: CatalogPriceDisplay | null;
}) {
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState(() => initialMaterialGroup(processGroup));
  const [classFilter, setClassFilter] = useState('');
  const [selected, setSelected] = useState<RawMaterial | null>(null);

  // Search is ranked SERVER-side (GET /raw-materials?search=) by the same
  // deterministic material ranker the costing resolver uses: exact name >
  // registered alias > designation ("6061" as a whole token) > cross-standard
  // (ASTM/DIN/EN/JIS) > typed prefix, in both aluminum/aluminium spellings.
  // This dialog used to filter client-side with a hand-synced copy of the
  // spelling logic and NO ranking, so the grade the user meant could sit
  // anywhere in an alphabetical list -- and could differ from the row costing
  // actually picked. One ranker, one answer.
  const { debouncedValue: debouncedSearch } = useDebounce(search.trim(), 250);
  const isSearching = debouncedSearch.length > 0;

  // Group and class are filtered by the server (the whole catalog is more than one
  // page), and their option lists come from the catalog's own filter options so a
  // chosen filter never shrinks the list it was chosen from.
  const { data: filterOptions } = useRawMaterialFilterOptions();
  const query = { processGroup, group: groupFilter, materialClass: classFilter };
  const { data: catalog, isLoading: catalogLoading } = useRawMaterials(open ? materialPickerQuery(query) : undefined);
  const { data: searchData, isFetching: searchFetching } = useRawMaterials(
    isSearching ? materialPickerQuery({ ...query, search: debouncedSearch }) : undefined,
    { enabled: open && isSearching, keepPrevious: true },
  );
  const isLoading = isSearching ? searchFetching && !searchData : catalogLoading;
  const materials: RawMaterial[] = isSearching ? (searchData?.items ?? []) : (catalog?.items ?? []);
  const groups = filterOptions?.materialGroups ?? [];
  const classes = filterOptions?.materialClasses ?? [];
  const total = isSearching ? (searchData?.total ?? materials.length) : (catalog?.total ?? materials.length);
  // The server lists the whole catalog when no material group is linked to the process; say so instead of implying a filter.
  const processUnlinked = groupFilter === PROCESS_MATERIALS && !!processGroup && (isSearching ? searchData : catalog)?.processMaterialGroups?.length === 0;

  const filtered = materials;

  // The dialog opens on the part's own material: its row selected, its properties shown and the list scrolled to it. Looked for in the
  // list first; a material outside the dropdown's group is found by the server's ranker, as a search for it would.
  const { data: currentSearch } = useRawMaterials(
    open && current.trim() ? materialPickerQuery({ processGroup, group: '', search: current.trim() }) : undefined,
    { enabled: open && !!current.trim() && !currentMaterialIn(catalog?.items ?? [], current) },
  );
  const currentRow = currentMaterialIn(catalog?.items ?? [], current) ?? currentMaterialIn(currentSearch?.items ?? [], current);
  // The current row heads the list when the dropdown's group does not hold it, so the selection is always on screen.
  const listed = !isSearching && currentRow && !filtered.some((m) => m.id === currentRow.id) ? [currentRow, ...filtered] : filtered;
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!open) { opened.current = null; return; }
    if (!currentRow || opened.current === currentRow.id) return;
    opened.current = currentRow.id;
    setSelected(currentRow);
    requestAnimationFrame(() => document.querySelector(`[data-material-row="${currentRow.id}"]`)?.scrollIntoView({ block: 'center' }));
  }, [open, currentRow]);
  const priceLabel = prices ? `${prices.symbol}/kg` : '$/kg';

  const MATCH_TIER_LABEL: Record<string, string> = {
    exact: 'Exact',
    alias: 'Alias',
    designation: 'Grade match',
    standard: 'Standard match',
    partial: 'Partial',
    descriptive: 'Related',
    substring: 'Contains',
  };

  // The detail panel must never show a material that isn't in the current
  // filtered list -- without this, changing the search after already having
  // selected a row leaves the OLD selection's details on screen, looking like
  // it belongs to the new search results even though nothing there was clicked.
  useEffect(() => {
    if (selected && !listed.some((m) => m.id === selected.id)) {
      setSelected(null);
    }
  }, [search, groupFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  function fmt(v: number | undefined | null, unit = '', dp = 0) {
    if (v == null) return null;
    return `${v.toFixed(dp)}${unit}`;
  }

  const sel = selected;
  const selDensityKgm3 = sel?.densityKgM3;
  const selDensityGcm3 = sel?.density;
  const densityDisplay = selDensityKgm3
    ? `${selDensityKgm3.toFixed(0)} kg/m³`
    : selDensityGcm3
    ? `${selDensityGcm3.toFixed(3)} g/cm³ (${(selDensityGcm3 * 1000).toFixed(0)} kg/m³)`
    : null;

  const standards = [
    sel?.astmStandard ? `ASTM: ${sel.astmStandard}` : null,
    sel?.dinStandard  ? `DIN: ${sel.dinStandard}`   : null,
    sel?.enStandard   ? `EN: ${sel.enStandard}`      : null,
    sel?.jisStandard  ? `JIS: ${sel.jisStandard}`   : null,
  ].filter(Boolean).join(' · ') || null;

  // Each column is the price at that Digital Factory location, and every one of them is kept in US dollars (backend
  // material-location-price.ts: reading cost_india as rupees once priced a material at a hundredth of its cost). They are shown in the
  // currency the part's cost is shown in, converted at the rate its cost uses: rupees for a part made in India.
  const regionalCosts: { label: string; value: number | undefined }[] = [
    { label: 'India', value: sel?.costIndia },
    { label: 'China', value: sel?.costChina },
    { label: 'USA',   value: sel?.costUsa },
    { label: 'Germany', value: sel?.costGermany },
    { label: 'France',  value: sel?.costFrance },
    { label: 'W. Europe', value: sel?.costWEurope },
    { label: 'E. Europe', value: sel?.costEEurope },
    { label: 'Mexico', value: sel?.costMexico },
  ];
  // The unit cost is in the currency its record names; a dollar figure is converted like the regional prices, any other is shown as kept.
  const unitCost = sel ? (sel.unitCost ?? sel.cost) : undefined;
  const unitCostShown = unitCost == null ? null
    : !sel?.currency || sel.currency === 'USD' ? catalogPricePerKg(unitCost, prices) : `${sel.currency} ${unitCost.toFixed(2)}`;
  const hasAnyCost = regionalCosts.some((r) => r.value != null);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-5xl p-0 overflow-hidden flex flex-col" style={{ maxHeight: '92vh' }}>

        {/* Header */}
        <DialogHeader className="px-5 pt-4 pb-3 border-b shrink-0">
          <DialogTitle>Material Database</DialogTitle>
          <p className="text-xs text-muted-foreground">
            Click a row to view all properties, then select it. You confirm once, and the part is costed with it.
            {processUnlinked && ` No material groups are linked to ${processGroup} yet, so every material is listed.`}
          </p>
        </DialogHeader>

        {/* Search + filter */}
        <div className="px-4 py-2 border-b shrink-0 flex items-center gap-2">
          <input
            type="text"
            placeholder="Search material, grade, group, description…"
            value={search}
            onChange={(e) => { setSearch(e.target.value); }}
            autoFocus
            className={`${SCENARIO_FIELD_CLASS} flex-1`}
          />
          <select
            value={groupFilter}
            onChange={(e) => { setGroupFilter(e.target.value); }}
            className="text-xs border border-border rounded px-2 py-1.5 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40 cursor-pointer w-40 shrink-0"
          >
            {processGroup && <option value={PROCESS_MATERIALS}>{processGroup} materials</option>}
            <option value="">All Groups</option>
            {groups.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
          <select
            value={classFilter}
            onChange={(e) => { setClassFilter(e.target.value); }}
            className="text-xs border border-border rounded px-2 py-1.5 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40 cursor-pointer w-36 shrink-0"
            aria-label="Material class"
          >
            <option value="">All Classes</option>
            {classes.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <span className="text-[10px] text-muted-foreground shrink-0 w-20 text-right">
            {total > filtered.length ? `${filtered.length} of ${total}` : `${filtered.length} result${filtered.length !== 1 ? 's' : ''}`}
          </span>
        </div>

        {/* Two-pane body */}
        <div className="flex-1 flex overflow-hidden min-h-0">

          {/* Left: list */}
          <div className="flex-1 overflow-auto border-r min-w-0">
            {isLoading ? (
              <div className="p-6 text-center text-xs text-muted-foreground">Loading materials…</div>
            ) : listed.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">No materials match your search.</div>
            ) : (
              <table className="w-full text-xs border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className="border-b bg-muted text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
                    <th className="px-2.5 py-2 text-left w-28">Group</th>
                    <th className="px-2.5 py-2 text-left w-24">Class</th>
                    <th className="px-2.5 py-2 text-left">Material</th>
                    <th className="px-2.5 py-2 text-left w-36">Grade</th>
                    <th className="px-2.5 py-2 text-right w-20">Density</th>
                    <th className="px-2.5 py-2 text-right w-16">UTS</th>
                    <th className="px-2.5 py-2 text-right w-16">YS</th>
                    <th className="px-2.5 py-2 text-right w-24">India {priceLabel}</th>
                    <th className="px-2.5 py-2 text-right w-24">USA {priceLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {listed.map((m) => {
                    const isActive = selected?.id === m.id;
                    const isCurrent = currentRow?.id === m.id;
                    const dens = m.densityKgM3 ?? (m.density ? m.density * 1000 : undefined);
                    const disp = splitMaterialDisplay(m.material, m.materialGrade);
                    return (
                      <tr
                        key={m.id}
                        data-material-row={m.id}
                        onClick={() => { setSelected(m); }}
                        title={isSearching ? m.matchReason : undefined}
                        className={cn(
                          'border-b cursor-pointer transition-colors text-xs',
                          isActive
                            ? 'bg-primary/10 border-primary/20'
                            : 'hover:bg-muted/30',
                        )}
                      >
                        <td className="px-2.5 py-1.5 text-muted-foreground text-[10px]">{m.materialGroup ?? '—'}</td>
                        <td className="px-2.5 py-1.5 text-muted-foreground text-[10px]">{m.materialClass ?? '—'}</td>
                        <td className="px-2.5 py-1.5 font-medium">
                          {disp.material}
                          {isCurrent && (
                            <span className="ml-1.5 text-[9px] font-medium border border-primary/40 text-primary rounded px-1 py-0.5 align-middle">
                              Current
                            </span>
                          )}
                          {isSearching && m.matchTier && (
                            <span className="ml-1.5 text-[9px] font-normal border border-border rounded px-1 py-0.5 text-muted-foreground align-middle">
                              {MATCH_TIER_LABEL[m.matchTier] ?? m.matchTier}
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-muted-foreground">{disp.grade ?? '—'}</td>
                        <td className="px-2.5 py-1.5 text-right text-muted-foreground">
                          {dens ? dens.toFixed(0) : '—'}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-muted-foreground">
                          {m.ultimateTensileStrength != null ? m.ultimateTensileStrength : '—'}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-muted-foreground">
                          {m.yieldTensileStrength != null ? m.yieldTensileStrength : '—'}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-muted-foreground">
                          {catalogPricePerKg(m.costIndia, prices) ?? '—'}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-muted-foreground">
                          {catalogPricePerKg(m.costUsa, prices) ?? '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Right: detail panel */}
          <div className="w-72 shrink-0 min-h-0 flex flex-col">
            {!sel ? (
              <div className="flex-1 flex items-center justify-center text-center p-4">
                <p className="text-[11px] text-muted-foreground/50 leading-relaxed">
                  Click a material row to view all properties
                </p>
              </div>
            ) : (
              <>
              <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-3">
                {/* Identity */}
                <div>
                  <div className="text-sm font-semibold leading-tight">{sel.material}</div>
                  {sel.materialGrade && (
                    <div className="text-[11px] text-muted-foreground mt-0.5">{sel.materialGrade}</div>
                  )}
                  <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                    {sel.materialGroup && (
                      <span className="text-[9px] border border-border rounded px-1.5 py-0.5 text-muted-foreground">
                        {sel.materialGroup}
                      </span>
                    )}
                    {sel.materialType && (
                      <span className="text-[9px] border border-border rounded px-1.5 py-0.5 text-muted-foreground">
                        {sel.materialType}
                      </span>
                    )}
                    {sel.stockForm && (
                      <span className="text-[9px] border border-border rounded px-1.5 py-0.5 text-muted-foreground">
                        {sel.stockForm}
                      </span>
                    )}
                    {sel.matlState && (
                      <span className="text-[9px] border border-border rounded px-1.5 py-0.5 text-muted-foreground">
                        {sel.matlState}
                      </span>
                    )}
                  </div>
                  {sel.materialDescription && (
                    <p className="text-[10px] text-muted-foreground mt-1 leading-snug">{sel.materialDescription}</p>
                  )}
                </div>

                {/* Physical properties */}
                <div className="border-t pt-3">
                  <p className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Physical Properties</p>
                  <MatPropRow label="Density" value={densityDisplay} />
                  <MatPropRow label="UTS (MPa)" value={fmt(sel.ultimateTensileStrength)} />
                  <MatPropRow label="Yield Strength (MPa)" value={fmt(sel.yieldTensileStrength)} />
                  <MatPropRow label="Shear Strength (MPa)" value={fmt(sel.shearingStrength)} />
                  <MatPropRow label="Elongation (%)" value={fmt(sel.elongationPct)} />
                  <MatPropRow label="Elastic Modulus (GPa)" value={fmt(sel.elasticModulusGpa, '', 1)} />
                  <MatPropRow label="Poisson's Ratio" value={fmt(sel.poissonRatio, '', 2)} />
                  <MatPropRow label="Electrical Conductivity (%IACS)" value={fmt(sel.electricalConductivityIacsPct, '', 1)} />
                  <MatPropRow label="Thermal Conductivity (W/m-K)" value={fmt(sel.thermalConductivityWMk)} />
                </div>

                {/* Plastic-specific */}
                {(sel.meltingTempC != null || sel.moldTempC != null || sel.clampingPressureMpa != null) && (
                  <div className="border-t pt-3">
                    <p className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Process Properties</p>
                    <MatPropRow label="Melting Temp" value={fmt(sel.meltingTempC, ' °C')} />
                    <MatPropRow label="Mold Temp" value={fmt(sel.moldTempC, ' °C')} />
                    <MatPropRow label="Clamping Pressure" value={fmt(sel.clampingPressureMpa, ' MPa', 1)} />
                    <MatPropRow label="Ejection Deflect Temp" value={fmt(sel.ejectDeflectionTempC, ' °C')} />
                    <MatPropRow label="Specific Heat (melt)" value={fmt(sel.specificHeatMelt, '', 3)} />
                    <MatPropRow label="Thermal Conductivity" value={fmt(sel.thermalConductivityMelt, '', 3)} />
                    {sel.regrinding && <MatPropRow label="Regrinding" value={sel.regrinding} />}
                    {sel.regrindingPercentage != null && <MatPropRow label="Regrind %" value={`${sel.regrindingPercentage}%`} />}
                  </div>
                )}

                {/* Standards */}
                {standards && (
                  <div className="border-t pt-3">
                    <p className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Standards</p>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">{standards}</p>
                  </div>
                )}

                {/* Regional costs */}
                <div className="border-t pt-3">
                  <p className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Regional Cost ({priceLabel})</p>
                  {hasAnyCost ? (
                    regionalCosts.map((r) => r.value != null ? (
                      <div key={r.label} className="flex items-center justify-between py-0.5">
                        <span className="text-[10px] text-muted-foreground">{r.label}</span>
                        <span className="text-[10px] font-medium">{catalogPricePerKg(r.value, prices)}/kg</span>
                      </div>
                    ) : null)
                  ) : (
                    <p className="text-[10px] text-muted-foreground/50">No cost data in database</p>
                  )}
                  {unitCostShown && (
                    <div className="flex items-center justify-between py-0.5 border-t border-border/30 mt-1">
                      <span className="text-[10px] text-muted-foreground">Unit Cost</span>
                      <span className="text-[10px] font-medium">{unitCostShown}/kg</span>
                    </div>
                  )}
                  <p className="text-[9px] text-muted-foreground/70 mt-1 leading-snug">
                    {prices && prices.code !== 'USD'
                      ? `Kept in USD, shown at 1 USD = ${prices.fromUsd.toFixed(2)} ${prices.code}, the rate this part's cost uses.`
                      : 'Kept in USD.'}
                  </p>
                </div>

              </div>
                {/* The choice sits at the foot, always in view: the properties above scroll over it. */}
                <div className="shrink-0 border-t bg-muted/30 p-3">
                  <Button
                    className="w-full"
                    onClick={() => { onSelect(materialLabel(sel.material, sel.materialGrade)); onClose(); }}
                  >
                    Select this material
                  </Button>
                  <p className="mt-1.5 text-center text-[10px] text-muted-foreground">You confirm on the next step, and the part is costed with it.</p>
                </div>
              </>
            )}
          </div>
        </div>

        <DialogFooter className="px-5 py-3 border-t shrink-0">
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── CostGuidePanel (Left) ──────────────────────────────────────────────────────

function CostGuidePanel({
  item, fg, summary, batchSize, productionLife, setProductionLife,
  processRouting, setProcessRouting, factory,
  factoryDraft, setFactoryDraft, batchSizeDraft, setBatchSizeDraft, effectiveBatchSize,
  factoryRegions, shownRegion, setRegionDraft,
  batchSizeAuto, setBatchSizeAuto, resolvedInputs,
  applyScenario,
  onManualClick, selectedManualRoute, onSelectHighlight,
  dfmScores,
}: {
  item: BOMItem; fg: FeatureGraph | null; summary: FeatureGraphSummary | null;
  // Real per-occurrence DFM risk from dfm-scoring.service.ts (the single DFM
  // authority, see P0.3) — threaded through so ManufacturingFeaturesTab can
  // present the backend's own UNDERSIZED_HOLE/CRACK_RISK findings instead of
  // independently recomputing them. Undefined while the query hasn't resolved.
  dfmScores?: DFMScoresResponse | undefined;
  batchSize: number | undefined;
  productionLife: number | null; setProductionLife: (v: number) => void;
  processRouting: 'auto' | 'manual'; setProcessRouting: (v: 'auto' | 'manual') => void;
  factory: string;
  // Digital Factory + Batch Size drive live server recompute (useCostSummary/
  // useRouteComparison/useCostOverride etc. all key off the committed factory/
  // batchSize above) — staged as drafts (owned by the parent, not here, so the
  // Workflow Builder can also see scenarioDirty) so picking a new factory or
  // typing a new batch size doesn't refetch the whole scenario on every change.
  // Only committing both together via "Apply Scenario" updates factory/batchSize.
  factoryDraft: string; setFactoryDraft: (v: string) => void;
  // The regions of the staged Digital Factory (India's cities), the one the part is staged to be costed in, and its setter. A factory
  // not rated by region has none.
  factoryRegions: FactoryRegion[]; shownRegion: FactoryRegion | null; setRegionDraft: (region: string | null) => void;
  // null = no explicit override; the resolver's own value (derived from annual
  // volume, or the canonical default) is what prices the part.
  batchSizeDraft: number | null; setBatchSizeDraft: (v: number | null) => void;
  // What the engine actually priced against, already resolved server-side --
  // shown in the Batch Size field whenever there is no explicit override.
  effectiveBatchSize: number | null;
  // true once the user has cleared the Batch Size field, asking for the
  // annual-volume derivation back. See the parent state for why this is not
  // just `batchSizeDraft === null`.
  batchSizeAuto: boolean; setBatchSizeAuto: (v: boolean) => void;
  // The resolver echo the parent already picked (item-first for freshness --
  // see its definition). Used for the costing-input rows so they do not wait on
  // this panel's own ~13s cost-summary query.
  resolvedInputs: ResolvedCostingInputs | null;
  /** Resolves false when the staged route could not be applied (nothing was written for it). */
  applyScenario: (staged: { annualVolumeDraft: number | null; materialGrade: string; scenarioPatch?: Record<string, unknown> }) => Promise<ScenarioApplicationResult | null>;
  onManualClick: () => void;
  selectedManualRoute: ManualRouteOption | null;
  onSelectHighlight?: (node: FeatureNodeV2 | null) => void;
}) {
  // The project and BOM of this page: an assembly's components (its BOM children) open on their own pages.
  const cgpParams = useParams();
  type LeftTab = 'scenario' | 'geo' | 'gdt' | 'features' | 'machine';
  const [tab, setTab] = useState<LeftTab>('scenario');
  const [leftAppliedRouteId, setLeftAppliedRouteId] = useState<string | null>(null);
  // Apply needs an analysed part: it never starts an analysis (that starts by itself), waits while one runs, and after a failed analysis points
  // at the status in the top bar (the reason and Retry) instead of applying.
  const analysisStatus = useAnalysisStatus(item.id);
  const gate = applyGate(analysisStatus.data);
  const [productLine, setProductLine] = useState('');
  const [matPickerOpen, setMatPickerOpen] = useState(false);
  // Apply Scenario confirmation + progress — the apply-route/apply-custom-route
  // round trip re-runs the whole route-comparison engine server-side (observed
  // 12-60s live) with several more sequential steps after it (material grade
  // commit, cost-summary refetch, auto-add material/process, cache invalidation).
  // Previously this all fired instantly on click with no confirmation and no
  // feedback beyond a single toast at the very end, so a 30-60s wait looked
  // identical to the button doing nothing.
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [applyProgress, setApplyProgress] = useState<{ step: string; pct: number } | null>(null);
  const isApplying = applyProgress != null;
  // Draft for the Blank Thickness MANUAL OVERRIDE (bom_items.scenario_overrides.
  // sheetThicknessMm) — deliberately NOT the same field as the real CAD-
  // extracted thickness (item.featureGraph.summary.sheetThicknessMm) or the
  // bom_items.sheet_thickness_mm fallback column. Saving into either of
  // those would either be silently ignored by costing (CAD always wins over
  // the fallback column) or destroy the real CAD reference value — see
  // migration 420's own comment. Resynced whenever the item's saved
  // override changes (e.g. after this mutation succeeds, or after Discard).
  // The engineer's thickness override, typed once (scenarioOverrides is untyped JSON).
  const rawOverrideThickness = item.scenarioOverrides?.sheetThicknessMm;
  const overrideThicknessMm = typeof rawOverrideThickness === 'number' ? rawOverrideThickness : null;
  const [blankThickness, setBlankThickness] = useState(overrideThicknessMm != null ? String(overrideThicknessMm) : '');
  useEffect(() => {
    setBlankThickness(overrideThicknessMm != null ? String(overrideThicknessMm) : '');
  }, [overrideThicknessMm]);
  // cadThicknessMm itself is declared further down (shared with the rest of
  // this component, already computed from the same featureGraph.summary).
  const effectiveThicknessMm = effectiveSheetThicknessMm(item);
  // Manual Override renders as static text by default — click it (or the
  // pencil icon) to reveal the editable input, matching an inline-edit
  // pattern instead of an always-open text box.
  const [isEditingBlankThickness, setIsEditingBlankThickness] = useState(false);
  const commitBlankThicknessOverride = () => {
    const trimmed = blankThickness.trim();
    if (trimmed === '') {
      if (item.scenarioOverrides?.sheetThicknessMm != null) {
        patchScenarioOverrides.mutate({ id: item.id, patch: { sheetThicknessMm: null } });
      }
      setIsEditingBlankThickness(false);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    if (parsed !== item.scenarioOverrides?.sheetThicknessMm) {
      patchScenarioOverrides.mutate({ id: item.id, patch: { sheetThicknessMm: parsed } });
    }
    setIsEditingBlankThickness(false);
  };
  const cancelBlankThicknessEdit = () => {
    setBlankThickness(overrideThicknessMm != null ? String(overrideThicknessMm) : '');
    setIsEditingBlankThickness(false);
  };
  // `null` = no annual volume on file, which is a real state after migration
  // 705 — not 0, which would read as "this part makes nothing this year".
  const [annualVolumeDraft, setAnnualVolumeDraft] = useState<number | null>(item.annualVolume);
  // Awaitable on purpose. bom_items.annual_volume is authoritative (no scenario
  // override key, by design), and the SERVER derives batch size from it, so
  // apply-route must not be allowed to re-resolve the scenario while this write
  // is still in flight -- it would price the part against the previous volume.
  // Was a fire-and-forget `.mutate()` reachable only from the field's onBlur.
  const commitAnnualVolume = async () => {
    // Only a real, positive figure is written. Clearing the field leaves the
    // volume unresolved rather than committing a 0 nobody meant.
    if (annualVolumeDraft !== null && annualVolumeDraft > 0 && annualVolumeDraft !== item.annualVolume) {
      try {
        await updateBOMItem.mutateAsync({ id: item.id, data: { annualVolume: annualVolumeDraft } });
      } catch {
        // useUpdateBOMItem already shows the error; put the field back to the
        // saved volume so it never shows a figure that did not save.
        setAnnualVolumeDraft(item.annualVolume ?? null);
      }
    }
  };
  const [matInputValue, setMatInputValue] = useState(costedGrade(item));
  const [matDropOpen, setMatDropOpen] = useState(false);
  // A grade chosen or typed but not yet applied: the Apply button asks for the press.
  const stagedMaterial = matInputValue.trim() !== '' && matInputValue.trim() !== costedGrade(item);
  useEffect(() => { setMatInputValue(costedGrade(item)); }, [item.materialGrade, item.material]);
  // Search server-side (material / material_group / material_grade) instead of
  // a fixed 500-row client-side slice — a blind limit can miss "Aluminum"
  // entirely if it doesn't happen to sort within the first 500 rows fetched.
  // The Process the user picked in Create/Edit BOM Item, persisted as
  // scenario_overrides.processGroup; items saved before that existed fall
  // back to their stored family's process-group label.
  const selectedProcessGroup = partProcessGroup(item, fg);
  // Only the materials of that process (process_material_groups, migration 879).
  const { data: allMatsData } = useRawMaterials(
    matInputValue.trim().length >= 1
      ? { search: matInputValue.trim(), limit: 50, ...(selectedProcessGroup ? { processGroup: selectedProcessGroup } : {}) }
      : undefined,
  );
  const matDropItems = (allMatsData?.items ?? [])
    .filter((m) => {
      const q = matInputValue.toLowerCase();
      return q.length > 0 && (
        (m.materialGrade ?? '').toLowerCase().includes(q) ||
        m.material.toLowerCase().includes(q) ||
        (m.materialGroup ?? '').toLowerCase().includes(q)
      );
    })
    .slice(0, 18);

  // React Query deduplicates by key — resolves from cache when CostSummaryTab already called it
  const { data: cgpCostSummary } = useCostSummary(item.id, batchSize, factory);

  // ── Currency and Ask Price ──────────────────────────────────────────────────
  // The factory's currency is resolved by the backend from LOCATION_INFO (the table real costing uses) for the staged factory, and
  // the factories and currencies to choose from come from it too: never a list held here.
  const { data: factoryCurrencyInfo } = useFactoryCurrency(factoryDraft);
  const { data: factories } = useFactories();
  const { data: currencies } = useCurrencies();
  const scenarioCurrencySymbols = useMemo(
    () => Object.fromEntries((currencies ?? []).map((c) => [c.code, c.symbol])),
    [currencies],
  );
  const savedScenarioCurrency = typeof item.scenarioOverrides?.scenarioCurrency === 'string'
    ? item.scenarioOverrides.scenarioCurrency : null;
  const savedFxSnapshot = item.scenarioOverrides?.fxSnapshot as { rate: number; rateType: FxRateType; customReason?: string } | undefined;
  const savedAskPrice = item.scenarioOverrides?.askPrice as { amount: number; currency: string } | undefined;

  // With no currency chosen the part's cost is shown in its factory's own (rupees for India: backend displayCurrencyOf, user rule
  // 2026-12-07), so the choice starts there too, not on the dollar.
  const defaultScenarioCurrency = savedScenarioCurrency ?? factoryCurrencyInfo?.code ?? 'USD';
  const [scenarioCurrencyDraft, setScenarioCurrencyDraft] = useState(defaultScenarioCurrency);
  const [rateTypeDraft, setRateTypeDraft] = useState<FxRateType>(savedFxSnapshot?.rateType ?? 'reference');
  const [customRateDraft, setCustomRateDraft] = useState(savedFxSnapshot?.rateType === 'custom' ? String(savedFxSnapshot.rate) : '');
  const [customReasonDraft, setCustomReasonDraft] = useState(savedFxSnapshot?.customReason ?? '');
  useEffect(() => {
    setScenarioCurrencyDraft(defaultScenarioCurrency);
    setRateTypeDraft(savedFxSnapshot?.rateType ?? 'reference');
    setCustomRateDraft(savedFxSnapshot?.rateType === 'custom' ? String(savedFxSnapshot.rate) : '');
    setCustomReasonDraft(savedFxSnapshot?.customReason ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedScenarioCurrency, savedFxSnapshot?.rate, savedFxSnapshot?.rateType, savedFxSnapshot?.customReason]);
  // The factory's currency arrives after the page: a part with no currency of its own follows it (and a changed Digital Factory's).
  useEffect(() => {
    if (!savedScenarioCurrency && factoryCurrencyInfo?.code) setScenarioCurrencyDraft(factoryCurrencyInfo.code);
  }, [savedScenarioCurrency, factoryCurrencyInfo?.code]);

  const isIdentityCurrency = !!factoryCurrencyInfo && factoryCurrencyInfo.code === scenarioCurrencyDraft;
  const { data: liveFxRate, isFetching: isFxRateLoading, error: fxRateError } = useFxRate({
    base: factoryCurrencyInfo?.code,
    quote: scenarioCurrencyDraft,
    rateType: rateTypeDraft,
    enabled: rateTypeDraft !== 'custom' && !isIdentityCurrency,
  });
  // For reference only, never used to cost: what the dollar is worth in the factory's currency, at the kind of rate chosen (the
  // live rate or the budget rate; a typed rate has no dollar meaning, so the live one is shown beside it). Shown also when the cost
  // is in the factory's own currency, where the conversion itself is one and has no source or date to disclose.
  const usdReferenceRateType = rateTypeDraft === 'custom' ? 'reference' : rateTypeDraft;
  const usdReferenceEnabled = !!factoryCurrencyInfo && factoryCurrencyInfo.code !== 'USD';
  const { data: usdReferenceRate } = useFxRate({
    base: 'USD',
    quote: factoryCurrencyInfo?.code,
    rateType: usdReferenceRateType,
    enabled: usdReferenceEnabled,
  });
  const resolvedFxRate = isIdentityCurrency
    ? IDENTITY_RATE
    : rateTypeDraft === 'custom' ? customRate(customRateDraft, customReasonDraft) : (liveFxRate ?? null);
  const refreshFxRate = useRefreshFxRate();
  // Refreshing writes the shared reference snapshot every organization reads: platform administrators only (the API enforces it).
  const canRefreshFx = useAuth().user?.platformAdmin === true;

  // The Ask Price is an amount in a currency. The one typed here is in the currency shown; one saved under another currency, or left
  // from before the currency or the factory was changed, is never silently re-read as the new one: it is converted at today's rate
  // or cleared first.
  const savedAskAmount = savedAskPrice ? String(savedAskPrice.amount) : '';
  const savedAskCurrency = savedAskPrice?.currency ?? null;
  const [askPriceDraft, setAskPriceDraft] = useState(savedAskAmount);
  const [askPriceCurrency, setAskPriceCurrency] = useState<string | null>(savedAskCurrency);
  useEffect(() => {
    setAskPriceDraft(savedAskAmount);
    setAskPriceCurrency(savedAskCurrency);
  }, [savedAskAmount, savedAskCurrency]);
  const typeAskPrice = (value: string) => {
    // A price typed into an empty field is in the currency shown.
    if (!askPriceDraft.trim()) setAskPriceCurrency(scenarioCurrencyDraft);
    setAskPriceDraft(value);
  };
  const askPriceConvertBanner = askPriceConversion(askPriceDraft, askPriceCurrency, scenarioCurrencyDraft);
  const fxRateOnDemand = useFxRateOnDemand();
  const convertAskPriceNow = async () => {
    if (!askPriceConvertBanner) return;
    const { from, to } = askPriceConvertBanner;
    try {
      const result = await fxRateOnDemand.mutateAsync({ base: from, quote: to });
      const amount = parseFloat(askPriceDraft);
      if (Number.isFinite(amount)) {
        setAskPriceDraft((amount * result.rate).toFixed(2));
        setAskPriceCurrency(to);
      }
    } catch {
      toast.error('Could not fetch a conversion rate for the Ask Price. Clear it and type it again instead.');
    }
  };
  const clearAskPrice = () => { setAskPriceDraft(''); setAskPriceCurrency(null); };
  const updateBOMItem = useUpdateBOMItem();
  const patchScenarioOverrides = usePatchScenarioOverrides();
  // 2-Model Machining: the source component is picked among the items of the part's BOM.
  const isTwoModel = isTwoModelPart(item, cgpCostSummary);
  // A part a CNC machine cuts (machined, or machined after forging): its NC programs can be timed and shown on the model.
  const isSandCast = cgpCostSummary?.family === 'sand_cast';
  const isCastingProcess = isCastingProcessGroup(selectedProcessGroup);
  // limit 1000 is the key the Edit Process Cost dialog reads: one shared request, not nine pages.
  const { data: processCatalog } = useProcessCalculatorMappings({ limit: 1000 });
  // The saved / family process group is always an option, so the select shows
  // it while the catalog loads (or if the catalog lacks it) instead of a blank.
  const processGroupChoices = useMemo(
    () => optionsKeepingSelection(processGroupOptionsFrom(processCatalog?.mappings), selectedProcessGroup ?? ''),
    [processCatalog, selectedProcessGroup],
  );
  const UNSPECIFIED_MATERIALS = new Set(['Unknown', 'Not specified', 'Not Specified', 'None', '']);
  const drawingMaterial = item.drawingIntelligence?.material;
  const hasDrawingMaterial = !!drawingMaterial && !UNSPECIFIED_MATERIALS.has(drawingMaterial.trim());
  const cadThicknessMm = summary?.sheetThicknessMm ?? 0;

  // Apply Scenario is ONE backend operation (POST scenario-applications): it makes the analysis current, writes the scenario, the material cost record
  // and the route, and stores the outcome. This only gathers what the form staged, sends it, and reports the result.
  const applyScenarioNow = async () => {
    // Protected from the inactivity sign-out (up to 15 extra minutes): a sign-out midway would leave the request unanswered.
    const endProtectedJob = beginProtectedJob('apply-scenario');
    setApplyProgress({ step: 'Applying the scenario…', pct: 30 });
    try {
      // The currency and the Ask Price ride in the same scenario patch. Only written when a real rate resolved (no conversion, the
      // live or budget rate, or a typed rate with its reason): never a made-up number under the applied scenario's name. An Ask Price
      // still waiting to be converted or cleared is left as it was saved.
      let scenarioFxPatch: Record<string, unknown> | undefined;
      if (resolvedFxRate) {
        if (askPriceConvertBanner) {
          toast.warning(`Ask Price left unchanged: convert it to ${askPriceConvertBanner.to} or clear it, then Apply again.`);
        }
        const askPrice = askPricePatch(askPriceDraft, scenarioCurrencyDraft, !!askPriceConvertBanner);
        scenarioFxPatch = {
          scenarioCurrency: scenarioCurrencyDraft,
          fxSnapshot: scenarioFxSnapshot({
            factoryCurrency: factoryCurrencyInfo?.code ?? '', scenarioCurrency: scenarioCurrencyDraft, rate: resolvedFxRate,
            rateType: rateTypeDraft, customReason: customReasonDraft,
          }),
          ...(askPrice !== undefined ? { askPrice } : {}),
        };
      }
      const result = await applyScenario({
        annualVolumeDraft,
        materialGrade: matInputValue.trim() || costedGrade(item),
        ...(scenarioFxPatch ? { scenarioPatch: scenarioFxPatch } : {}),
      });
      if (!result) return;
      const appliedParts: string[] = [result.route.routeLabel || 'Auto-recommended route'];
      if (result.material) appliedParts.push(`Material: ${result.material.grade}`);
      if (batchSizeDraft !== null) appliedParts.push(`Batch: ${batchSizeDraft.toLocaleString()}`);
      appliedParts.push(`Location: ${factoryDraft}${shownRegion ? `, ${shownRegion.name}` : ''}`);
      // The ex-works quote of what was applied, as the backend states it (USD as stored), in the currency the Cost tab shows.
      if (result.quote && cgpCostSummary?.usdToDisplayRate) {
        const quoted = result.quote.total * cgpCostSummary.usdToDisplayRate;
        appliedParts.push(`Ex-works quote: ${cgpCostSummary.currencySymbol ?? ''}${quoted.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
      }
      toast.success('Scenario applied', { description: appliedParts.join(' · ') });
      for (const w of result.warnings) toast.warning(w);
    } finally {
      endProtectedJob();
      setApplyProgress(null);
    }
  };

  // Single-flight: a second trigger while an apply is running is ignored (not queued),
  // and the guard is released whether the apply succeeds or fails.
  const applyGuard = useRef(createSingleFlight());
  const runApplyScenario = () => applyGuard.current(applyScenarioNow);
  // Apply is asked for in one way, by its button and by a material chosen in the Material Database: nothing while the part is being analysed
  // or an apply is running, the reason after a failed analysis, the confirmation otherwise.
  const askToApply = () => {
    if (isApplying || gate.kind === 'wait') return;
    if (gate.kind === 'blocked') { cueAnalysisStatus(); toast.warning(gate.reason); return; }
    setConfirmApplyOpen(true);
  };

  return (
    <div className="flex flex-col h-full">
      {/* Tab bar */}
      <div className="flex flex-wrap border-b shrink-0 bg-muted/20">
        {([
          ['scenario', 'Scenario'], ['geo', 'Drawing'], ['gdt', 'GD&T'], ['features', 'Features'],
          ['machine', 'Process'],
        ] as [LeftTab, string][]).map(([key, label]) => (
          <button key={key} onClick={() => { setTab(key); }}
            className={`px-2.5 py-1.5 text-[11px] font-medium border-b-2 whitespace-nowrap transition-colors ${
              tab === key ? 'border-primary/40 text-primary dark:text-primary bg-background' : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/40'
            }`}>{label}</button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        {tab === 'scenario' && (
          <>
            <Section title="Digital Factory">
              <ScenarioFactoryField factories={factories} factory={factoryDraft} onChange={setFactoryDraft} currency={factoryCurrencyInfo}>
                {/* The region of the factory the part is costed in: its machine and labour rates are that region's. Only a factory rated
                    by region has the choice; the chosen region's inputs are shown under it. */}
                {shownRegion && <ScenarioRegionField regions={factoryRegions} shown={shownRegion} onPick={setRegionDraft} />}
              </ScenarioFactoryField>
            </Section>

            {/* The Process the user picked in Create/Edit BOM Item (persisted
                as scenario_overrides.processGroup) — not the CAD classifier's
                own guess and confidence. */}
            {(
              <Section title="Process Group">
                {/* The user's choice, saved as scenario_overrides.processGroup.
                    The part is analysed as this process by itself (the
                    backend maps it to the CAD family hint), so picking Die
                    Casting here extracts die-casting features instead of
                    machining ones. A process analysed before is answered
                    from the engine's kept result, not computed again. */}
                <select
                  value={selectedProcessGroup ?? ''}
                  onChange={(e) => { patchScenarioOverrides.mutate({ id: item.id, patch: { processGroup: e.target.value || null } }); }}
                  className={SCENARIO_FIELD_CLASS}
                >
                  {!selectedProcessGroup && <option value="">Select process…</option>}
                  {processGroupChoices.map((g) => (
                    <option key={g} value={g}>{processGroupOptionLabel(g)}</option>
                  ))}
                </select>
                {selectedProcessGroup && !isCostedProcessGroup(selectedProcessGroup) && (
                  <p className="text-[10px] text-destructive leading-tight mt-1">
                    {selectedProcessGroup} has no cost model yet, so this part is not costed. Choose a process that is not marked.
                  </p>
                )}
                {analysisStatus.data?.cad === 'stale' && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-tight mt-1">
                    The stored features are of another process (or out of date): the part is being analysed for this one. It starts by itself; the top of the page shows how far it is.
                  </p>
                )}

                {/* A casting or a forging: machining after it, from the features its process cannot hold or make. */}
                {(isCastingProcess || selectedProcessGroup === 'Forging' || selectedProcessGroup === 'Powder Metal') && (
                  <MachiningRequiredChoice
                    itemId={item.id}
                    choice={typeof item.scenarioOverrides?.requiresSecondaryMachining === 'boolean'
                      ? item.scenarioOverrides.requiresSecondaryMachining : undefined}
                    onChange={(v) => { patchScenarioOverrides.mutate({ id: item.id, patch: { requiresSecondaryMachining: v } }); }}
                  />
                )}

              </Section>
            )}

            <Section title="Currency &amp; Ask Price">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground w-20 shrink-0">Currency</span>
                  <select
                    value={scenarioCurrencyDraft}
                    onChange={(e) => { setScenarioCurrencyDraft(e.target.value); }}
                    className="flex-1 text-xs border border-border rounded px-2 py-1 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40 cursor-pointer"
                  >
                    {!currencies && <option value={scenarioCurrencyDraft}>{scenarioCurrencyDraft}</option>}
                    {(currencies ?? []).map((c) => (
                      <option key={c.code} value={c.code}>{c.code} — {c.name}</option>
                    ))}
                  </select>
                </div>

                {askPriceConvertBanner && (
                  <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 space-y-1.5">
                    <p className="text-[10px] text-amber-400 leading-tight">
                      Ask Price was entered in {askPriceConvertBanner.from} — scenario currency is now {askPriceConvertBanner.to}. Convert it, or clear and re-enter.
                    </p>
                    <div className="flex gap-2">
                      <button
                        onClick={() => void convertAskPriceNow()}
                        disabled={fxRateOnDemand.isPending}
                        className="text-[10px] font-medium text-amber-300 hover:text-amber-200 border border-amber-500/40 rounded px-1.5 py-0.5 disabled:opacity-50"
                      >{fxRateOnDemand.isPending ? 'Converting…' : `Convert to ${askPriceConvertBanner.to} now`}</button>
                      <button
                        onClick={clearAskPrice}
                        className="text-[10px] text-muted-foreground hover:text-foreground border border-border rounded px-1.5 py-0.5"
                      >Clear and re-enter</button>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground w-20 shrink-0">Rate Type</span>
                  <select
                    value={rateTypeDraft}
                    onChange={(e) => { setRateTypeDraft(e.target.value as FxRateType); }}
                    className="flex-1 text-xs border border-border rounded px-2 py-1 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40 cursor-pointer"
                  >
                    <option value="reference">Reference (latest available FX rate)</option>
                    <option value="budget">Budget (admin-set rate)</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>

                {rateTypeDraft === 'custom' ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground w-20 shrink-0">Rate</span>
                    <input
                      type="number" min="0" step="0.0001"
                      placeholder={factoryCurrencyInfo ? `${factoryCurrencyInfo.code} → ${scenarioCurrencyDraft} rate` : 'rate'}
                      value={customRateDraft}
                      onChange={(e) => { setCustomRateDraft(e.target.value); }}
                      className="flex-1 text-xs border border-border rounded px-2 py-1 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40"
                    />
                  </div>
                ) : null}
                {rateTypeDraft === 'custom' ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground w-20 shrink-0">Reason</span>
                    <input
                      type="text" placeholder="Required — e.g. contract-locked rate"
                      value={customReasonDraft}
                      onChange={(e) => { setCustomReasonDraft(e.target.value); }}
                      className="flex-1 text-xs border border-border rounded px-2 py-1 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40"
                    />
                  </div>
                ) : null}

                {!isIdentityCurrency && rateTypeDraft !== 'custom' && isFxRateLoading && (
                  <p className="text-[10px] text-muted-foreground/60 leading-tight">Resolving rate…</p>
                )}
                {!isIdentityCurrency && rateTypeDraft !== 'custom' && !isFxRateLoading && fxRateError && (
                  <p className="text-[10px] text-red-400 leading-tight">
                    {fxRateError instanceof ApiError ? fxRateError.message : 'Rate unavailable for this pair — try Reference or Custom.'}
                  </p>
                )}
                {resolvedFxRate && factoryCurrencyInfo && !isIdentityCurrency && (
                  <div className="text-[10px] text-muted-foreground/70 leading-tight space-y-0.5">
                    <p>1 {factoryCurrencyInfo.code} = {resolvedFxRate.rate.toFixed(5)} {scenarioCurrencyDraft}</p>
                    <p className="text-muted-foreground/50">
                      {resolvedFxRate.source ?? 'source unknown'}
                      {resolvedFxRate.rateDate ? ` · ${resolvedFxRate.rateDate}` : ''}
                      {resolvedFxRate.stale ? ' · stale (provider unavailable)' : ''}
                    </p>
                  </div>
                )}
                {/* Informational only — never used for costing. Always shown
                    (including when scenario currency = factory currency,
                    where the conversion rate above is trivially 1 and has no
                    source/date to disclose) so the live reference source is
                    always visible somewhere in this widget. */}
                {usdReferenceEnabled && usdReferenceRate && (
                  <p className="text-[10px] text-muted-foreground/50 leading-tight">
                    {usdReferenceRateType === 'budget' ? 'Budget' : 'Reference'}: 1 USD = {usdReferenceRate.rate.toFixed(4)} {factoryCurrencyInfo?.code}
                    {usdReferenceRate.source ? ` · ${usdReferenceRate.source}` : ''}
                    {usdReferenceRate.rateDate ? ` · ${usdReferenceRate.rateDate}` : ''}
                  </p>
                )}
                {canRefreshFx && rateTypeDraft !== 'custom' && !isIdentityCurrency && factoryCurrencyInfo && (
                  <button
                    onClick={() => { refreshFxRate.mutate({ base: factoryCurrencyInfo.code, quote: scenarioCurrencyDraft }); }}
                    disabled={refreshFxRate.isPending}
                    className="text-[10px] text-primary hover:text-primary disabled:opacity-50"
                  >{refreshFxRate.isPending ? 'Refreshing…' : 'Refresh FX'}</button>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <span className="text-xs text-muted-foreground w-20 shrink-0">Ask Price</span>
                  <div className="relative flex-1">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none select-none">
                      {scenarioCurrencySymbols[scenarioCurrencyDraft] ?? scenarioCurrencyDraft}
                    </span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Target / quoted price"
                      value={askPriceDraft}
                      onChange={(e) => { typeAskPrice(e.target.value); }}
                      className="w-full text-xs border border-border rounded pl-6 pr-2 py-1 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40"
                    />
                  </div>
                </div>
                {askPriceDraft && !isNaN(parseFloat(askPriceDraft)) && (
                  <p className="text-[10px] text-amber-400/80 leading-tight">
                    Ask {scenarioCurrencySymbols[scenarioCurrencyDraft] ?? scenarioCurrencyDraft}{parseFloat(askPriceDraft).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} — shown alongside cost for margin tracking. Saved on Apply Scenario.
                  </p>
                )}
              </div>
            </Section>

            <Section title="Process Routing">
              <div className="flex items-center gap-2 py-0.5">
                <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                  <input type="radio" name="proc_routing" checked={processRouting === 'auto'}
                    onChange={() => { setProcessRouting('auto'); }}
                    className="accent-brand-600 shrink-0" />
                  <span className="text-xs font-medium leading-tight">Auto (process-computed)</span>
                </label>
                {/* Opens the Workflow Builder on the recommended route. Closing it
                    keeps Auto; Set Route there switches to Manual. */}
                <button
                  onClick={() => { setProcessRouting('auto'); onManualClick(); }}
                  className="text-[10px] text-muted-foreground hover:text-foreground border border-border rounded px-1.5 py-0.5 shrink-0 transition-colors"
                  title="View workflow"
                >...</button>
              </div>
              <div className="flex items-center gap-2 py-0.5 mt-1">
                <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                  <input type="radio" name="proc_routing" checked={processRouting === 'manual'}
                    onChange={() => { setProcessRouting('manual'); onManualClick(); }}
                    className="accent-brand-600 shrink-0" />
                  <span className="text-xs font-medium leading-tight">Manual routing</span>
                </label>
                <button
                  onClick={() => { setProcessRouting('manual'); onManualClick(); }}
                  className="text-[10px] text-muted-foreground hover:text-foreground border border-border rounded px-1.5 py-0.5 shrink-0 transition-colors"
                  title="Open workflow builder"
                >...</button>
              </div>
              {processRouting === 'manual' && selectedManualRoute && (
                <button
                  onClick={onManualClick}
                  className="ml-4 mt-0.5 text-[11px] text-primary hover:text-primary underline text-left"
                >
                  {selectedManualRoute.label} ↗
                </button>
              )}
            </Section>

            <Section title="Material Grade">
              {/* Combobox input — deliberately styled to read as a live,
                  searchable pick-from-database control (search icon, dropdown
                  chevron, focus ring), not a static label. matDropItems is
                  always a real-time useRawMaterials() search against the DB;
                  nothing here is a hardcoded material list. */}
              <div className="relative mb-1.5">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground/60 pointer-events-none" />
                <input
                  type="text"
                  value={matInputValue}
                  onChange={(e) => { setMatInputValue(e.target.value); setMatDropOpen(true); }}
                  onFocus={() => { setMatDropOpen(true); }}
                  onBlur={() => setTimeout(() => { setMatDropOpen(false); }, 160)}
                  onKeyDown={(e) => {
                    // Enter only closes the dropdown — matInputValue is already staged
                    // live via onChange above. The one and only place this gets
                    // committed to the server is the main "Apply" scenario flow
                    // (runApplyScenario), so a typed grade never silently prices the
                    // part before the engineer has confirmed the whole scenario.
                    if (e.key === 'Enter' && matInputValue.trim()) {
                      setMatDropOpen(false);
                    }
                    if (e.key === 'Escape') setMatDropOpen(false);
                  }}
                  placeholder={selectedProcessGroup ? `Search ${selectedProcessGroup} materials…` : "Search raw materials database…"}
                  title="Select a material grade from the raw materials database"
                  className={`${SCENARIO_FIELD_CLASS} pl-8 pr-24`}
                />
                <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                  <button
                    onMouseDown={(e) => { e.preventDefault(); setMatPickerOpen(true); setMatDropOpen(false); }}
                    className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground border border-border rounded px-1.5 py-0.5 leading-none transition-colors"
                    title="Browse the raw materials database"
                  >
                    <Database className="h-3 w-3" />
                    Browse
                  </button>
                  <ChevronDown
                    className="h-3.5 w-3.5 text-muted-foreground/50 pointer-events-none cursor-pointer"
                    onMouseDown={(e) => { e.preventDefault(); setMatDropOpen((v) => !v); }}
                  />
                </div>

                {/* Dropdown suggestions — always a live DB search result, never a static/hardcoded list */}
                {matDropOpen && matDropItems.length > 0 && (
                  <div className="absolute z-50 top-full left-0 right-0 mt-0.5 bg-popover border border-border rounded shadow-lg max-h-52 overflow-y-auto">
                    {matDropItems.map((m) => {
                      const grade = materialLabel(m.material, m.materialGrade);
                      const isCurrent = grade === costedGrade(item);
                      return (
                        <button
                          key={m.id}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            // Stage only — committed by the main Apply flow, same as typing.
                            setMatInputValue(grade);
                            setMatDropOpen(false);
                          }}
                          className={`w-full text-left px-2.5 py-1.5 hover:bg-muted/60 transition-colors border-b border-border/20 last:border-0 flex items-center justify-between gap-2 ${isCurrent ? 'bg-emerald-500/5' : ''}`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium truncate">{grade}</div>
                            {m.materialGroup && (
                              <div className="text-[10px] text-muted-foreground truncate">{m.materialGroup}</div>
                            )}
                          </div>
                          {isCurrent && <span className="text-emerald-500 text-xs shrink-0"><Mark kind="ok" inherit /></span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* A grade chosen or typed here is only staged: say so until the main Apply commits it. */}
              {stagedMaterial && (
                <div className="flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 mb-1.5 px-0.5">
                  <span>!</span>
                  <span><strong>{matInputValue.trim()}</strong> is selected but not applied yet: press Apply below to cost the part with it.</span>
                </div>
              )}

              {/* Currently-costed confirmation — the grade the ENGINE actually
                  resolved and priced with, echoed on the cost-summary response.
                  Root cause fixed 2026-09-18/19: costing now ONLY ever prices
                  against the engineer's own explicit Material Grade selection
                  (item.materialGrade) — drawing/CAD-extracted text is never
                  read into the costing precedence at all (bom-items.service.ts),
                  so this value and the stored column can no longer diverge the
                  way they used to (a CAD-import-written generic grade like
                  "Generic CuZn39Pb3" silently beating a real drawing/selection). */}
              {/* A grade the engine found no raw_materials row for (materialSource 'default') is costed at no price and no weight: said, not ticked. */}
              {cgpCostSummary?.materialGrade && (cgpCostSummary.materialSource === 'default' ? (
                <div className="flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 mb-1.5 px-0.5">
                  <span>!</span>
                  <span>Costed as <strong>{cgpCostSummary.materialGrade}</strong>, which is not in Raw Materials: no material price or weight</span>
                </div>
              ) : (
                <div className="flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 mb-1.5 px-0.5">
                  <span><Mark kind="ok" /></span>
                  <span>Currently costed as <strong>{cgpCostSummary.materialGrade}</strong></span>
                </div>
              ))}

              {/* Drawing / CAD suggestion — shown only when it is NOT already the
                  grade being costed. Never applied immediately: this only stages
                  matInputValue (same as typing/picking above) — the single commit
                  point for Material Grade is the main "Apply" scenario flow. */}
              {hasDrawingMaterial && drawingMaterial !== (cgpCostSummary?.materialGrade ?? item.materialGrade) && (
                <div className="flex items-center gap-1.5 mb-1.5 pb-1.5 border-b border-border/30">
                  <div className="flex-1 min-w-0">
                    <span className="text-xs font-medium truncate block">{drawingMaterial}</span>
                    <span className="text-[9px] text-muted-foreground/60 leading-tight">From drawing title block</span>
                  </div>
                  <span className="text-[9px] font-semibold text-primary border border-primary/40 rounded px-1 py-px leading-none shrink-0">DRAWING</span>
                  <button
                    onClick={() => { setMatInputValue(drawingMaterial); }}
                    className="text-[9px] font-medium text-primary hover:text-primary shrink-0"
                    title="Stage this grade — commit it with the main Apply button below"
                  >Use</button>
                </div>
              )}
            </Section>

            {/* Sheet-metal-only: "thickness" is a sheet-metal concept (the flat
                stock is defined by its thickness). A turned/milled part's real
                stock is a bar/billet, shown by the family-aware "Blank Stock"
                section below instead — showing this block for those parts
                rendered as permanently empty noise (CAD Thickness "—",
                Effective Thickness "0 mm"), never real stock information. */}
            {(fg?.classification?.family === 'sheet_metal' || (summary?.sheetThicknessMm ?? 0) > 0) && (
              <Section title="Blank Thickness">
                <div className="flex items-center justify-between text-[11px] py-1">
                  <span className="text-muted-foreground">CAD Thickness</span>
                  <span className="font-medium">{cadThicknessMm > 0 ? `${cadThicknessMm} mm` : '—'}</span>
                </div>
                <div className="flex items-center gap-2 py-1">
                  <span className="text-[11px] text-muted-foreground w-28 shrink-0">Manual Override</span>
                  {isEditingBlankThickness ? (
                    <>
                      <input
                        autoFocus
                        type="number"
                        min="0"
                        step="0.1"
                        value={blankThickness}
                        onChange={(e) => { setBlankThickness(e.target.value); }}
                        onBlur={commitBlankThicknessOverride}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          if (e.key === 'Escape') cancelBlankThicknessEdit();
                        }}
                        placeholder={cadThicknessMm > 0 ? String(cadThicknessMm) : '—'}
                        className={`${SCENARIO_FIELD_CLASS} flex-1`}
                      />
                      <span className="text-xs text-muted-foreground shrink-0">mm</span>
                    </>
                  ) : (
                    <button
                      onClick={() => { setIsEditingBlankThickness(true); }}
                      className="flex-1 flex items-center justify-between text-xs border border-transparent hover:border-border rounded px-2.5 py-1.5 text-left group"
                      title="Click to edit"
                    >
                      <span className={overrideThicknessMm != null ? 'font-medium' : 'text-muted-foreground'}>
                        {overrideThicknessMm != null ? `${String(overrideThicknessMm)} mm` : 'Not set'}
                      </span>
                      <Edit className="h-3 w-3 text-muted-foreground group-hover:text-foreground shrink-0" />
                    </button>
                  )}
                  {item.scenarioOverrides?.sheetThicknessMm != null && (
                    <button
                      onClick={() => { setBlankThickness(''); setIsEditingBlankThickness(false); patchScenarioOverrides.mutate({ id: item.id, patch: { sheetThicknessMm: null } }); }}
                      title="Clear override — revert to CAD thickness"
                      className="text-muted-foreground hover:text-destructive shrink-0"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <div className="flex items-center justify-between text-[11px] py-1 border-t border-border/50 mt-1 pt-1.5">
                  <span className="text-foreground font-medium">Effective Thickness</span>
                  <span className="font-semibold text-primary">{effectiveThicknessMm} mm</span>
                </div>
                <p className="text-[10px] text-muted-foreground/50 mt-0.5">Used for costing — override wins when set, else the real CAD value</p>
              </Section>
            )}

            {cgpCostSummary?.blankSpec && (
              <Section title="Blank Stock">
                <BlankStockSection
                  blank={cgpCostSummary.blankSpec}
                  currencySymbol={cgpCostSummary.currencySymbol ?? '₹'}
                  stockFormOverride={(item.scenarioOverrides?.stockForm as string | undefined) ?? null}
                  onStockFormChange={(v) => { patchScenarioOverrides.mutate({ id: item.id, patch: { stockForm: v } }); }}
                />
              </Section>
            )}

            {/* Every machined part is cut from the stock model's stock, so the section follows the cost summary; a Stock Machining part's
                also costs the band saw, and shows the section before its stock is chosen. */}
            {(isStockMachiningItem(item) || cgpCostSummary?.stockMachining) && (
              <Section title={isStockMachiningItem(item) ? 'Stock Machining' : 'Stock'}>
                <StockMachiningSection
                  stockMachining={cgpCostSummary?.stockMachining}
                  sawCosted={isStockMachiningItem(item)}
                  currencySymbol={cgpCostSummary?.currencySymbol ?? '$'}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                  onSelectHighlight={onSelectHighlight}
                />
              </Section>
            )}

            {/* The forging or casting a machined part arrives as, with its own model: uploaded here, compared with the part, and the
                part costed from it beside the same part from bar. Follows the cost summary, as the stock section above does. */}
            {(isStockMachiningItem(item) || (cgpCostSummary?.stockMachining ?? cgpCostSummary?.nearNetBlank)) && (
              <Section title="Near-Net Blank (Forging or Casting)">
                <NearNetBlankSection
                  itemId={item.id}
                  hasStepModel={!!item.fileStepPath}
                  batchSize={batchSize}
                  factory={factory}
                  onSelectHighlight={onSelectHighlight}
                />
              </Section>
            )}

            {/* Times measured on the shop floor beside the estimates of the part's applied lines: recorded here, compared here, and
                summed up over every part the company has measured. Closed until asked for: it changes no cost. */}
            <Section title="Estimated vs Measured Times" defaultOpen={false}>
              <TimeActualsSection itemId={item.id} />
            </Section>

            {(cgpCostSummary?.injectionMolding?.cavityLayouts?.length ?? 0) > 0 && (
              <Section title="Mold Cavities">
                <MoldCavitiesSection
                  cav={cgpCostSummary!.injectionMolding!}
                  lineLabel="molding line"
                  override={(item.scenarioOverrides?.cavityCount as number | undefined) ?? null}
                  onChange={(v) => { patchScenarioOverrides.mutate({ id: item.id, patch: { cavityCount: v } }); }}
                  automatic
                  money={(usd) => `${cgpCostSummary?.currencySymbol ?? '$'}${(usd * (cgpCostSummary?.usdToDisplayRate ?? 1)).toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`}
                />
              </Section>
            )}

            {cgpCostSummary?.injectionMolding && (
              <Section title="Secondary Checks">
                <MoldingSecondaryChecks
                  insertMolded={cgpCostSummary.insertMolding != null || cgpCostSummary.injectionMolding.moldingSubtype === 'insert'}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {(cgpCostSummary?.dieCasting?.cavityLayouts?.length ?? 0) > 0 && (
              <Section title="Die Cavities">
                <MoldCavitiesSection
                  cav={cgpCostSummary!.dieCasting!}
                  lineLabel="die casting line"
                  override={(item.scenarioOverrides?.cavityCount as number | undefined) ?? null}
                  onChange={(v) => { patchScenarioOverrides.mutate({ id: item.id, patch: { cavityCount: v } }); }}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'powder_metal' && (
              <Section title="Powder Metal">
                <PowderMetalSection
                  powderMetal={cgpCostSummary.powderMetal}
                  uncostedReason={powderMetalUncostedReason(cgpCostSummary)}
                  greenDensity={typeof item.scenarioOverrides?.powderMetalGreenDensity === 'number' ? item.scenarioOverrides.powderMetalGreenDensity : null}
                  onChange={(v) => { patchScenarioOverrides.mutate({ id: item.id, patch: { powderMetalGreenDensity: v } }); }}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'forged' && (
              <Section title="Forging">
                <ForgingSection
                  forging={cgpCostSummary.forging}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {cgpCostSummary?.insertMolding && (
              <Section title="Insert molding">
                <InsertMoldingSection
                  insertMolding={cgpCostSummary.insertMolding}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                  hrefOf={(childId) => `/projects/${String(cgpParams.id)}/bom/${String(cgpParams.bomId)}/items/${childId}/manufacturing-intelligence`}
                />
              </Section>
            )}

            {cgpCostSummary?.multiShot && (
              <Section title="Multi-shot molding">
                <MultiShotSection
                  multiShot={cgpCostSummary.multiShot}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                  hrefOf={(childId) => `/projects/${String(cgpParams.id)}/bom/${String(cgpParams.bomId)}/items/${childId}/manufacturing-intelligence`}
                />
              </Section>
            )}

            {isHydroformingItem(item) && (
              <Section title="Sheet Metal - Hydroforming">
                <HydroformingSection
                  hydroforming={cgpCostSummary?.hydroforming}
                  tooling={cgpCostSummary?.hydroformingTooling}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {isRollFormingItem(item) && (
              <Section title="Sheet Metal Roll Forming">
                <RollFormingSection
                  rollForming={cgpCostSummary?.rollForming}
                  tooling={cgpCostSummary?.rollFormingTooling}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {isMultiSpindleItem(item) && (
              <Section title="Multi-Spindle Machining">
                <MultiSpindleSection
                  multiSpindle={cgpCostSummary?.multiSpindle}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'assembly' && (
              <Section title="Assembly">
                <AssemblySection
                  assembly={cgpCostSummary.assembly}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                  hrefOf={(childId) => `/projects/${String(cgpParams.id)}/bom/${String(cgpParams.bomId)}/items/${childId}/manufacturing-intelligence`}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'part_assembly' && (
              <Section title="Part Assembly">
                <PartAssemblySection
                  partAssembly={cgpCostSummary.partAssembly}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                  hrefOf={(childId) => `/projects/${String(cgpParams.id)}/bom/${String(cgpParams.bomId)}/items/${childId}/manufacturing-intelligence`}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'additive' && (
              <Section title={additiveSectionTitle(cgpCostSummary.additive, item.scenarioOverrides?.processGroup)}>
                <AdditiveSection
                  additive={cgpCostSummary.additive}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'bar_tube' && (
              <Section title="Bar and Tube Fabrication">
                <BarTubeSection
                  barTube={cgpCostSummary.barTube}
                  tooling={cgpCostSummary.barTubeTooling}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'roto_blow' && (
              <Section title="Roto & Blow Molding">
                <RotoBlowSection
                  rotoBlow={cgpCostSummary.rotoBlow}
                  tooling={cgpCostSummary.rotoBlowTooling}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'pcb' && (
              <Section title="PCB">
                <PcbSection
                  pcb={cgpCostSummary.pcb}
                  tooling={cgpCostSummary.pcbTooling}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {cgpCostSummary?.family === 'composite' && (
              <Section title="Composites">
                <CompositesSection
                  composites={cgpCostSummary.composites}
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            {isTwoModel && (
              <Section title="2-Model Machining">
                <TwoModelSection
                  source={cgpCostSummary?.sourceComponent}
                />
              </Section>
            )}

            {isSandCast && (
              <Section title="Sand Casting">
                <SandCastingSection
                  overrides={item.scenarioOverrides}
                  onChange={(patch) => { patchScenarioOverrides.mutate({ id: item.id, patch }); }}
                />
              </Section>
            )}

            <Section title="Volume and Batch Size">
              <InputRow label="Annual Volume" value={annualVolumeDraft} onChange={setAnnualVolumeDraft} onBlur={() => { void commitAnnualVolume(); }} />
              {/* Shows the batch size the engine actually priced against -- which
                  is ceil(annualVolume / BATCHES_PER_YEAR) when nothing overrides
                  it -- so editing Annual Volume visibly moves this field instead
                  of leaving a stale number behind. Typing here creates a real
                  override; clearing it (0 or empty) removes the override and
                  hands the field back to the derivation. */}
              <InputRow
                label="Batch Size"
                // On a pending auto request show the figure it will resolve to
                // (the server's derivedBatchSize), not a dash -- the point of the
                // click is to see annual volume take effect.
                value={batchSizeDraft ?? (batchSizeAuto
                  ? (resolvedInputs?.derivedBatchSize ?? null)
                  : effectiveBatchSize)}
                onChange={(v) => {
                  if (v >= 1) { setBatchSizeDraft(v); setBatchSizeAuto(false); }
                  else { setBatchSizeDraft(null); setBatchSizeAuto(true); }
                }}
              />
              {/* A saved batch-size override outranks the annual-volume
                  derivation (resolveCostingInputs: request > scenario_override >
                  derived > default). Without this line the field just shows a
                  number that contradicts the Annual Volume above it, with no way
                  to tell that an override is the reason -- which is exactly what
                  happened after annual volume was edited to 15,000 and Batch Size
                  stayed at a saved 125,000.
                  The implied figure comes from the server (resolvedInputs
                  .derivedBatchSize); this component must not divide by the
                  batches-per-year policy itself. */}
              {(() => {
                const ri = resolvedInputs;
                const implied = ri?.derivedBatchSize ?? null;
                const overriding =
                  batchSizeDraft === null
                  && !batchSizeAuto
                  && implied !== null
                  && (ri?.provenance?.batchSize === 'scenario_override' || ri?.provenance?.batchSize === 'request')
                  && ri?.batchSize !== implied;
                if (!overriding) return null;
                return (
                  <div className="flex items-center justify-between gap-2 pl-1 pb-0.5">
                    <span className="text-[10px] leading-tight text-amber-600 dark:text-amber-500">
                      Saved override — annual volume implies {implied.toLocaleString()}
                    </span>
                    <button
                      type="button"
                      onClick={() => { setBatchSizeDraft(null); setBatchSizeAuto(true); }}
                      className="text-[10px] shrink-0 underline text-muted-foreground hover:text-foreground"
                    >
                      Use annual volume
                    </button>
                  </div>
                );
              })()}
              <InputRow label="Production Life (yr)" value={productionLife} onChange={setProductionLife} />
            </Section>

            <Section title="Company Defined Attributes" defaultOpen={false}>
              <Row label="Description" value={item.description?.slice(0, 40) ?? '—'} />
              <div className="flex items-center gap-2 py-0.5">
                <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">Product Line</span>
                <input type="text" value={productLine} onChange={(e) => { setProductLine(e.target.value); }} placeholder="—"
                  className="text-xs text-right w-20 shrink-0 border border-border rounded px-1.5 py-0.5 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40" />
              </div>
              <Row label="Model Number" value={item.partNumber ?? '—'} />
            </Section>
          </>
        )}

        {tab === 'geo' && (
          <DrawingIntelligenceTab item={item} />
        )}

        {tab === 'gdt' && (
          <>
            <GcdToleranceTab itemId={item.id} fg={fg} {...(onSelectHighlight ? { onSelectHighlight } : {})} />
            {/* Under the tolerances, how each is measured: the instrument for every tolerance of the part's features, chosen from the
                instrument catalogue by the ten to one rule. Closed until asked for: it prices nothing. */}
            <Section title="Inspection Plan (Gauges)" defaultOpen={false}>
              <InspectionPlanSection itemId={item.id} onSelectHighlight={onSelectHighlight} />
            </Section>
          </>
        )}

        {tab === 'features' && (
          <ManufacturingFeaturesTab item={item} summary={summary} dfmScores={dfmScores} onSelectHighlight={onSelectHighlight} />
        )}


        {tab === 'machine' && (
          <RouteComparisonCard
            item={item}
            batchSize={batchSize}
            appliedRouteId={leftAppliedRouteId}
            onAppliedRouteChange={setLeftAppliedRouteId}
            factory={factory}
            {...(onSelectHighlight ? { onSelectHighlight } : {})}
          />
        )}

      </div>

      {/* Action buttons */}
      <div className="border-t px-3 py-2 shrink-0 space-y-1.5">
        {applyProgress && (
          <div className="space-y-1">
            <Progress value={applyProgress.pct} className="h-1.5" />
            <p className="text-[10px] text-muted-foreground flex items-center gap-1">
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
              {applyProgress.step}
            </p>
          </div>
        )}
        <div className="flex gap-1.5">
          <button
            onClick={askToApply}
            disabled={isApplying || gate.kind === 'wait'}
            title={gate.kind === 'ok' ? undefined : gate.reason}
            className={`flex-1 text-sm bg-brand-600 hover:bg-brand-700 disabled:opacity-60 disabled:cursor-not-allowed text-white rounded-md px-3 py-2 font-semibold shadow-sm transition-colors flex items-center justify-center gap-1.5 ${stagedMaterial ? 'ring-2 ring-amber-400 ring-offset-1 ring-offset-background' : ''}`}
          >
            {isApplying ? 'Applying…' : stagedMaterial ? 'Apply changes' : 'Apply'}
          </button>
          <button className="h-8 rounded-md px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">Copy</button>
          <button className="h-8 rounded-md px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">New</button>
        </div>
        {gate.kind !== 'ok' && <p role="status" className="text-[10px] text-amber-600 dark:text-amber-500 leading-tight">{gate.reason}</p>}
      </div>

      {/* Confirm before committing — apply-route/apply-custom-route re-runs the
          whole route-comparison engine and replaces this part's ENTIRE active
          process routing (writeProcessLinesAsRecords deletes+reinserts), so an
          accidental click had real, hard-to-notice consequences with no way
          back except re-applying again. */}
      <AlertDialog open={confirmApplyOpen} onOpenChange={(open) => { if (!isApplying) setConfirmApplyOpen(open); }}>
        <AlertDialogContent className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Apply this scenario?</AlertDialogTitle>
            {/* AlertDialogDescription renders a real <p> (Radix's Description
                primitive) — it must only ever wrap plain inline text. The
                <ul>/second <p> below are real HTML block content and were
                nested INSIDE it, which is invalid (<p> can't contain <p> or
                <ul>) and threw a hydration error. Moved them to a sibling
                <div>, outside AlertDialogDescription, instead. */}
            <AlertDialogDescription>This replaces the part's current process routing with:</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2 text-sm text-muted-foreground">
            <ul className="text-xs space-y-1 pl-1">
              <li>
                Route:{' '}
                <span className="text-foreground font-medium">
                  {processRouting === 'manual' && selectedManualRoute ? selectedManualRoute.label : 'Auto-recommended'}
                </span>
              </li>
              <li>Location: <span className="text-foreground font-medium">{factoryDraft}{shownRegion ? `, ${shownRegion.name}` : ''}</span></li>
              <li>Process group: <span className="text-foreground font-medium">{selectedProcessGroup ?? '—'}</span></li>
              {isCastingProcess && (
                <li>
                  Machining required:{' '}
                  <span className="text-foreground font-medium">
                    {item.scenarioOverrides?.requiresSecondaryMachining === false ? 'No'
                      : 'Auto (as the engine finds the features need)'}
                  </span>
                </li>
              )}
              {cgpCostSummary?.dieCastingProcess && (
                <li>
                  Casting process:{' '}
                  <span className="text-foreground font-medium">
                    {processRouting === 'manual' && selectedManualRoute?.routePicks?.dieCastingProcess
                      ? selectedManualRoute.routePicks.dieCastingProcess
                      : processRouting === 'auto'
                        ? `${cgpCostSummary.dieCastingProcess.options.filter((o) => o.feasible !== false && o.total != null).sort((a, b) => a.total! - b.total!)[0]?.process ?? 'none feasible'} (cheapest feasible)`
                        : cgpCostSummary.dieCastingProcess.chosen}
                  </span>
                </li>
              )}
              {cgpCostSummary?.dieCasting && (
                <li>
                  Die cavities:{' '}
                  <span className="text-foreground font-medium">
                    {(item.scenarioOverrides?.cavityCount as number | undefined) ?? `${cgpCostSummary.dieCasting.defaultCavityCount} (reference default)`}
                  </span>
                </li>
              )}
              {cgpCostSummary?.secondaryOperations && (() => {
                const ops = cgpCostSummary.secondaryOperations;
                const picked = [...ops.heat, ...ops.surface, ...ops.other].filter((o) => o.selected).map((o) => o.process);
                return (
                  <li>
                    Secondary operations:{' '}
                    <span className="text-foreground font-medium">{picked.length ? picked.join(', ') : 'None'}</span>
                    {ops.source === 'drawing' && picked.length > 0 && <span className="text-muted-foreground"> (from drawing)</span>}
                  </li>
                );
              })()}
              {/* Was `batchSizeDraft` alone, which read "--" whenever the user had
                  not typed an override even though the engine had a real derived
                  batch size -- the "apply is not taking annual volume" symptom. */}
              <li>
                Batch size:{' '}
                <span className="text-foreground font-medium">
                  {(batchSizeDraft ?? effectiveBatchSize)?.toLocaleString() ?? '—'}
                </span>
                {/* Label comes from the server's own provenance, never from
                    re-deriving the rule here -- BATCHES_PER_YEAR lives in
                    costing-inputs.ts and must not be duplicated in a component. */}
                {batchSizeDraft === null && resolvedInputs?.provenance?.batchSize === 'derived' && (
                  <span className="text-muted-foreground"> (derived from annual volume)</span>
                )}
                {batchSizeAuto && resolvedInputs?.provenance?.batchSize !== 'derived' && (
                  <span className="text-muted-foreground"> (will re-derive from annual volume)</span>
                )}
              </li>
              {/* Annual Volume and Production Life both reach the engine (batch-size
                  derivation and tooling amortisation), so the confirmation has to
                  name them -- otherwise an applied scenario silently depends on two
                  inputs the dialog never mentioned. */}
              <li>Annual volume: <span className="text-foreground font-medium">{annualVolumeDraft?.toLocaleString() ?? 'Not on file'}</span></li>
              <li>Production life: <span className="text-foreground font-medium">{productionLife ?? '—'} yr</span></li>
              {matInputValue.trim() && (
                <li>Material: <span className="text-foreground font-medium">{matInputValue.trim()}</span></li>
              )}
              {/* Blank Stock (round bar/hex bar/rectangular bar/billet, or the
                  Stock Form override) directly drives material cost — was
                  visible in the left "Blank Stock" panel but never confirmed
                  here, so Apply silently committed a stock decision the user
                  never saw restated. Mirrors the panel's own numbers so this
                  dialog can't drift from what's actually about to be locked in. */}
              {cgpCostSummary?.blankSpec && (
                <li>
                  Blank stock:{' '}
                  <span className="text-foreground font-medium">
                    {cgpCostSummary.blankSpec.sizeLabel} ({BLANK_STOCK_FORM_LABELS[cgpCostSummary.blankSpec.form] ?? cgpCostSummary.blankSpec.form})
                  </span>
                  <span className="text-muted-foreground">
                    {' '}· {cgpCostSummary.blankSpec.grossWeightKg.toFixed(3)} kg gross / {cgpCostSummary.blankSpec.netWeightKg.toFixed(3)} kg net · {cgpCostSummary.blankSpec.utilizationPct.toFixed(1)}% utilization
                  </span>
                  {(item.scenarioOverrides?.stockForm as string | undefined) && (
                    <span className="text-muted-foreground"> (Stock Form override)</span>
                  )}
                </li>
              )}
              <li>
                Currency: <span className="text-foreground font-medium">{scenarioCurrencyDraft}</span>
                {resolvedFxRate && factoryCurrencyInfo && !isIdentityCurrency && (
                  <span className="text-muted-foreground"> (1 {factoryCurrencyInfo.code} = {resolvedFxRate.rate.toFixed(4)} {scenarioCurrencyDraft})</span>
                )}
              </li>
              <li>
                Rate: <span className="text-foreground font-medium">{rateTypeDraft === 'reference' ? 'Live FX (latest available rate)' : rateTypeDraft === 'budget' ? 'Budget' : 'Custom'}</span>
                {isIdentityCurrency && <span className="text-muted-foreground"> (no conversion: the factory&apos;s currency)</span>}
              </li>
              {askPriceDraft.trim() && !isNaN(parseFloat(askPriceDraft)) && (
                <li>Ask Price: <span className="text-foreground font-medium">{scenarioCurrencySymbols[scenarioCurrencyDraft] ?? scenarioCurrencyDraft}{parseFloat(askPriceDraft).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></li>
              )}
            </ul>
            <p className="text-xs">Any process whose cycle time can't be resolved will be reported below rather than saved.</p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                setConfirmApplyOpen(false);
                void runApplyScenario();
              }}
            >
              Apply
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <MaterialPickerDialog
        processGroup={selectedProcessGroup}
        current={matInputValue}
        prices={cgpCostSummary?.usdToDisplayRate && cgpCostSummary.currency
          ? { code: cgpCostSummary.currency, symbol: cgpCostSummary.currencySymbol ?? cgpCostSummary.currency, fromUsd: cgpCostSummary.usdToDisplayRate }
          : null}
        open={matPickerOpen}
        onClose={() => { setMatPickerOpen(false); }}
        onSelect={(grade) => {
          // Staged like a grade typed in the box, and still committed only by Apply. A material chosen in the database is a decision, so the
          // Apply confirmation opens with it: one more press costs the part, and Cancel leaves the grade staged. The grade the part is
          // already costed as needs no apply.
          setMatInputValue(grade);
          setMatPickerOpen(false);
          if (grade !== costedGrade(item)) askToApply();
        }}
      />
    </div>
  );
}

// ── SustainabilityTab ─────────────────────────────────────────────────────────

function SustainabilityTab({ item, batchSize, factory }: { item: BOMItem; batchSize: number | undefined; factory: string }) {
  // Was omitting location entirely — useCostSummary defaults to 'USA' when
  // no location is passed, so this tab silently ran a full second cost
  // computation for USA on every load/Apply regardless of the actual
  // Digital Factory, doubling backend costing work for no reason (its own
  // numbers were never even shown — CostSummaryTab right next to it already
  // fetches the real, factory-scoped cost correctly).
  const { data: cost, isLoading } = useCostSummary(item.id, batchSize, factory);
  // The scenario's real production life, not a hardcoded horizon: the program
  // row below used to be labelled and computed as a flat 5 years regardless of
  // what the part was actually being costed over.
  const programYears = cost?.resolvedInputs.productionLifeYears ?? null;

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 px-3 py-4 text-muted-foreground text-xs">
        <Loader2 className="h-3 w-3 animate-spin" />
        Calculating sustainability…
      </div>
    );
  }

  const s = cost?.sustainability;
  if (!s) {
    return (
      <div className="flex flex-col items-center justify-center py-8 px-4 gap-2 text-muted-foreground">
        <AlertCircle className="h-8 w-8 opacity-30" />
        <p className="text-xs text-center">No sustainability data.</p>
        <p className="text-[10px] text-center opacity-70">Run a cost summary first.</p>
      </div>
    );
  }

  const scoreColor = s.sustainabilityScore >= 80 ? 'text-green-500'
    : s.sustainabilityScore >= 60 ? 'text-yellow-500'
    : 'text-red-500';
  const scoreBarColor = s.sustainabilityScore >= 80 ? 'bg-green-500'
    : s.sustainabilityScore >= 60 ? 'bg-yellow-500'
    : 'bg-red-500';
  const scoreLabel = s.sustainabilityScore >= 80 ? 'Good'
    : s.sustainabilityScore >= 60 ? 'Fair'
    : 'Needs Improvement';

  return (
    <div>
      <Section title="Sustainability Summary">
        <Row label="Part Weight"          value={`${s.netWeightKg} kg`} />
        <Row label="Scrap Generated"      value={`${s.scrapKg} kg`} />
        <Row label="Waste Cost"           value={`$${s.wasteCostInr.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`} />
        <Row label="Material Yield (Weight)" value={`${s.materialUtilizationPct.toFixed(1)}%`} />
        <Row label="Total CO₂"            value={`${s.totalCo2Kg} kg CO₂e`} />
        <Row label="Manufacturing Energy" value={`${s.totalProcessEnergyKwh} kWh`} />
        <Row label="Recyclability"        value={`${s.recyclabilityPct}%`} />
      </Section>

      <Section title="CO₂ Contributors">
        <table className="w-full text-xs border-collapse">
          <tbody>
            {s.co2Contributors.map((c) => (
              <tr key={c.label} className="border-b border-border/40">
                <td className="py-0.5 text-muted-foreground">{c.label}</td>
                <td className="py-0.5 text-right tabular-nums text-muted-foreground w-16">{c.co2Kg} kg</td>
                <td className="py-0.5 text-right tabular-nums text-[10px] text-muted-foreground/70 w-10">{c.pct}%</td>
              </tr>
            ))}
            <tr>
              <td className="pt-1 text-xs font-medium">Total</td>
              <td className="pt-1 text-right tabular-nums text-xs font-medium w-16">{s.totalCo2Kg} kg CO₂e</td>
              <td />
            </tr>
          </tbody>
        </table>
      </Section>

      <Section title="Material Impact">
        <Row label="Material Grade"    value={cost.materialGrade || '—'} />
        <Row label="Embodied Carbon"   value={`${s.materialCo2PerKg} kg CO₂e/kg`} />
        <Row label="Data Source"       value={s.materialCo2Source === 'lookup' ? 'Material database' : 'Default estimate'} />
      </Section>

      {(item.annualVolume ?? 0) > 0 && (
        <Section title="Program CO₂ Impact">
          <Row label="Per Part"       value={`${s.totalCo2Kg} kg CO₂e`} />
          <Row label={`Annual (${(item.annualVolume ?? 0).toLocaleString('en-IN')} pcs)`}
               value={`${Math.round(s.totalCo2Kg * (item.annualVolume ?? 0)).toLocaleString('en-IN')} kg CO₂e`} />
          {programYears !== null && (
            <Row
              label={`${programYears}-Year Program`}
              value={`${Math.round(s.totalCo2Kg * (item.annualVolume ?? 0) * programYears).toLocaleString('en-IN')} kg CO₂e`}
            />
          )}
        </Section>
      )}

      <Section title="Improvement Opportunities">
        {s.opportunities.map((o, i) => (
          <p key={i} className="text-[10px] text-muted-foreground py-0.5"><Mark kind="ok" /> {o}</p>
        ))}
      </Section>

      <Section title="Sustainability Score">
        <div className="flex items-center gap-3 py-1">
          <span className={`text-2xl font-bold tabular-nums ${scoreColor}`}>
            {s.sustainabilityScore}
          </span>
          <div className="flex-1">
            <div className="h-2 rounded-full bg-muted overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${scoreBarColor}`}
                style={{ width: `${s.sustainabilityScore}%` }}
              />
            </div>
            <p className={`text-[10px] mt-0.5 ${scoreColor}`}>{scoreLabel}</p>
          </div>
          <span className="text-[10px] text-muted-foreground">/100</span>
        </div>
        {s.scoreBreakdown && (
          <table className="w-full text-[10px] border-collapse mt-1">
            <tbody>
              <tr className="border-b border-border/40">
                <td className="py-0.5 text-muted-foreground">Material Efficiency</td>
                <td className="py-0.5 text-right tabular-nums text-muted-foreground">
                  {s.scoreBreakdown.materialEfficiency.toFixed(1)}<span className="text-muted-foreground/50">/30</span>
                </td>
              </tr>
              <tr className="border-b border-border/40">
                <td className="py-0.5 text-muted-foreground">Carbon Intensity</td>
                <td className="py-0.5 text-right tabular-nums text-muted-foreground">
                  {s.scoreBreakdown.carbonIntensity.toFixed(1)}<span className="text-muted-foreground/50">/30</span>
                </td>
              </tr>
              <tr className="border-b border-border/40">
                <td className="py-0.5 text-muted-foreground">Recyclability</td>
                <td className="py-0.5 text-right tabular-nums text-muted-foreground">
                  {s.scoreBreakdown.recyclability.toFixed(1)}<span className="text-muted-foreground/50">/20</span>
                </td>
              </tr>
              <tr className="border-b border-border/40">
                <td className="py-0.5 text-muted-foreground">Process Energy</td>
                <td className="py-0.5 text-right tabular-nums text-muted-foreground">
                  {s.scoreBreakdown.processEnergy.toFixed(1)}<span className="text-muted-foreground/50">/20</span>
                </td>
              </tr>
              <tr>
                <td className="pt-1 text-xs font-medium">Total</td>
                <td className={`pt-1 text-right tabular-nums text-xs font-medium ${scoreColor}`}>
                  {s.sustainabilityScore}<span className="text-muted-foreground/50 font-normal">/100</span>
                </td>
              </tr>
            </tbody>
          </table>
        )}
        <p className="text-[9px] text-muted-foreground/50 pt-2">{s.factorsSource}</p>
      </Section>
    </div>
  );
}

// ── MachiningFeatureTreePanel ────────────────────────────────────────────────────────────

// Detail for a machining catalog-type node in the process tree: exactly the
// feature_graph_v2 entries that node groups (ProcessTreeNode.v2FeatureIds).
const fmtOpTime = (sec: number) => (sec < 60 ? `${sec.toFixed(1)} s` : `${(sec / 60).toFixed(1)} min`);

// The priced operations of a part or of one feature: time, cost at the machine rate, and share of the total.
function OperationCostRows({ lines, featureIds, currencySymbol }: { lines: readonly PricedLine[]; featureIds?: readonly string[]; currencySymbol: string }) {
  const ops = operationCosts(lines, featureIds);
  if (ops.length === 0) {
    return <p className="text-[10px] text-muted-foreground">No priced operation yet. Apply a route: the cost is then calculated by itself.</p>;
  }
  const totalSec = ops.reduce((s, o) => s + o.timeSec, 0);
  const totalCost = ops.reduce((s, o) => s + o.cost, 0);
  return (
    <table className="w-full text-[11px] border-collapse">
      <thead>
        <tr className="text-[9px] uppercase tracking-wider text-muted-foreground">
          <th className="text-left font-medium pb-1">Operation</th>
          <th className="text-right font-medium pb-1">Qty</th>
          <th className="text-right font-medium pb-1">Time</th>
          <th className="text-right font-medium pb-1">Cost</th>
          <th className="text-right font-medium pb-1">Share</th>
        </tr>
      </thead>
      <tbody>
        {ops.map((o, i) => (
          <tr key={`${o.process}:${o.operation}:${i}`} className="border-t border-border/40">
            <td className="py-1 pr-2">
              <div className="font-medium text-foreground">{operationDisplayName(o.operation)}</div>
              <div className="text-[9px] text-muted-foreground">{operationDisplayName(o.process)}{o.machine ? ` · ${o.machine}` : ''}</div>
            </td>
            <td className="py-1 text-right tabular-nums text-muted-foreground">×{o.count}</td>
            <td className="py-1 text-right tabular-nums">{fmtOpTime(o.timeSec)}</td>
            <td className="py-1 text-right tabular-nums">{currencySymbol}{o.cost.toFixed(2)}</td>
            <td className="py-1 text-right tabular-nums text-muted-foreground">{totalSec > 0 ? `${((o.timeSec / totalSec) * 100).toFixed(0)}%` : '—'}</td>
          </tr>
        ))}
        <tr className="border-t border-border font-medium">
          <td className="pt-1">Total cutting</td>
          <td />
          <td className="pt-1 text-right tabular-nums">{fmtOpTime(totalSec)}</td>
          <td className="pt-1 text-right tabular-nums">{currencySymbol}{totalCost.toFixed(2)}</td>
          <td />
        </tr>
      </tbody>
    </table>
  );
}

// The columns of the instance table: only those at least one instance has a value for.
const INSTANCE_COLUMNS: { key: keyof FeatureInstance; label: string; digits: number }[] = [
  { key: 'diameterMm', label: 'Ø mm', digits: 2 },
  { key: 'lengthMm', label: 'Length mm', digits: 2 },
  { key: 'widthMm', label: 'Width mm', digits: 2 },
  { key: 'heightMm', label: 'Height mm', digits: 2 },
  { key: 'depthMm', label: 'Depth mm', digits: 2 },
  { key: 'depthToDiameter', label: 'Depth : Ø', digits: 1 },
  { key: 'radiusMm', label: 'Radius mm', digits: 2 },
  { key: 'areaMm2', label: 'Area mm²', digits: 1 },
  { key: 'removedMm3', label: 'Removed mm³', digits: 1 },
  { key: 'cornerRadiusMm', label: 'Corner R mm', digits: 2 },
  { key: 'minWallMm', label: 'Wall mm', digits: 2 },
];

function MachiningFeatureInspectorPanel({ featureIds, occurrences, fg, lines, currencySymbol, pmiRecords }: {
  featureIds: string[];
  /** The row's exact instances (a tapping or inspection row): only these are counted, not every instance of their entries. */
  occurrences?: readonly { featureId: string; occurrenceIndex: number }[] | undefined;
  /** The part's PMI records, once loaded: those on the faces shown are listed. */
  pmiRecords?: readonly ReviewablePmiRecord[] | undefined;
  fg: FeatureGraph;
  lines: readonly PricedLine[];
  currencySymbol: string;
}) {
  const ids = new Set([...featureIds, ...(occurrences ?? []).map((o) => o.featureId)]);
  const picked = new Map<string, Set<number>>();
  for (const o of occurrences ?? []) picked.set(o.featureId, new Set([...(picked.get(o.featureId) ?? []), o.occurrenceIndex]));
  const matching = (fg.feature_graph_v2?.features ?? [])
    .filter((f) => ids.has(f.id))
    .map((f) => {
      const keep = picked.get(f.id);
      return keep ? { ...f, occurrences: f.occurrences.filter((_, i) => keep.has(i)) } : f;
    })
    .filter((f) => f.occurrences.length > 0);
  if (matching.length === 0) return null;
  const groups = groupFeaturesByType(matching);
  const total = groups.reduce((s, g) => s + g.occurrenceCount, 0);

  const diamCounts = new Map<string, number>();
  for (const f of matching) {
    if (f.diameter_mm == null) continue;
    const key = `Ø${f.diameter_mm.toFixed(1)}`;
    diamCounts.set(key, (diamCounts.get(key) ?? 0) + f.occurrences.length);
  }
  const diamEntries = [...diamCounts.entries()].sort(([a], [b]) => parseFloat(a.slice(1)) - parseFloat(b.slice(1)));
  const maxDiamCount = Math.max(...diamEntries.map(([, c]) => c), 1);
  // Catalog operations the backend attached to these entries
  // (canonical-operation.ts, verified against the operations catalog).
  const catalogOperations = [...new Set(matching.map((f) => f.canonical_operation).filter((o): o is string => !!o))];

  return (
    <div className="divide-y divide-border/50">
      <div className="px-3 py-3 flex items-start gap-4">
        <div className="flex-1 min-w-0">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-1">Feature Information</div>
          <div className="text-base font-semibold text-foreground leading-tight">{groups.map((g) => g.type).join(', ')}</div>
          <div className="mt-1 flex flex-col gap-0.5">
            {groups.flatMap((g) => g.variants.map((v) => (
              <div key={`${g.type}:${v.variant}`} className="text-[10px] text-muted-foreground">
                {g.type} · {v.variant} ×{v.occurrenceCount}
              </div>
            )))}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-1">Count</div>
          <div className="text-3xl font-bold text-foreground tabular-nums leading-none">{total}</div>
        </div>
      </div>

      {diamEntries.length > 0 && (
        <div className="px-3 py-3">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-2">Diameter</div>
          <div className="flex flex-col gap-2">
            {diamEntries.map(([d, count]) => (
              <div key={d} className="flex items-center gap-2">
                <span className="text-[11px] font-mono text-primary w-10 shrink-0">{d}</span>
                <div className="flex-1 h-[3px] bg-muted rounded-full overflow-hidden">
                  <div className="h-full bg-amber-400/70 rounded-full" style={{ width: `${(count / maxDiamCount) * 100}%` }} />
                </div>
                <span className="text-[11px] text-muted-foreground tabular-nums w-6 text-right">×{count}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="px-3 py-2.5 flex items-baseline gap-2">
        <span className="text-[10px] text-muted-foreground w-28 shrink-0">Operation</span>
        <span className="text-[11px] font-medium text-foreground">
          {catalogOperations.length > 0 ? catalogOperations.join(', ') : '—'}
        </span>
      </div>

      <MachiningFeatureMeasurements features={matching} />

      {pmiRecords && <SelectionPmiList pmi={pmiOfFaces(pmiRecords, matching.flatMap((f) => f.occurrences.flatMap((o) => o.face_ids)))} />}

      <div className="px-3 py-3">
        <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-2">Operations and cost of {total > 1 ? 'these features' : 'this feature'}</div>
        <OperationCostRows lines={lines} featureIds={[...ids]} currencySymbol={currencySymbol} />
      </div>
    </div>
  );
}

// Totals and one row per physical instance, with the measurements the CAD engine reported.
function MachiningFeatureMeasurements({ features }: { features: FeatureNodeV2[] }) {
  const rows = featureInstances(features);
  const columns = INSTANCE_COLUMNS.filter((c) => rows.some((r) => r[c.key] !== undefined));
  const hasThread = rows.some((r) => r.thread);
  const hasAxis = rows.some((r) => r.toolAxis);
  const removed = rows.reduce((s, r) => s + (r.removedMm3 ?? 0), 0);
  const area = rows.reduce((s, r) => s + (r.areaMm2 ?? 0), 0);
  const depths = rows.map((r) => r.depthMm).filter((v): v is number => v !== undefined);
  const totals: [string, string][] = [
    ...(removed > 0 ? [['Volume removed', `${fmt(removed, 1)} mm³`] as [string, string]] : []),
    ...(area > 0 ? [['Surface area', `${fmt(area, 1)} mm²`] as [string, string]] : []),
    ...(depths.length > 0 ? [['Deepest', `${fmt(Math.max(...depths), 2)} mm`] as [string, string]] : []),
  ];
  if (columns.length === 0 && !hasThread) return null;
  return (
    <>
      {totals.length > 0 && (
        <div className="px-3 py-2.5 flex flex-col gap-1">
          {totals.map(([name, value]) => (
            <div key={name} className="flex items-baseline gap-2">
              <span className="text-[10px] text-muted-foreground w-28 shrink-0">{name}</span>
              <span className="text-[11px] font-medium tabular-nums">{value}</span>
            </div>
          ))}
        </div>
      )}
      <div className="px-3 py-3 overflow-x-auto">
        <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-2">Instances ({rows.length})</div>
        <table className="w-full text-[11px] border-collapse">
          <thead>
            <tr className="text-[9px] uppercase tracking-wider text-muted-foreground">
              <th className="text-left font-medium pb-1 pr-2">#</th>
              <th className="text-left font-medium pb-1 pr-2">Type</th>
              {hasThread && <th className="text-left font-medium pb-1 pr-2">Thread</th>}
              {hasAxis && <th className="text-left font-medium pb-1 pr-2 whitespace-nowrap">Tool axis</th>}
              {columns.map((c) => <th key={c.key} className="text-right font-medium pb-1 pl-2 whitespace-nowrap">{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.index} className="border-t border-border/40">
                <td className="py-0.5 pr-2 tabular-nums text-muted-foreground">{r.index}</td>
                <td className="py-0.5 pr-2 whitespace-nowrap">{r.featureType}{r.variant !== 'default' ? ` · ${r.variant}` : ''}</td>
                {hasThread && <td className="py-0.5 pr-2 whitespace-nowrap">{r.thread ?? '—'}</td>}
                {hasAxis && <td className="py-0.5 pr-2 whitespace-nowrap tabular-nums">{r.toolAxis ?? '—'}</td>}
                {columns.map((c) => (
                  <td key={c.key} className="py-0.5 pl-2 text-right tabular-nums">
                    {typeof r[c.key] === 'number' ? fmt(r[c.key] as number, c.digits) : '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// The Cost Drivers tab of a machined part: what in the geometry drives the cost, and where the time goes.
function MachiningCostDriverList({ features, lines, currencySymbol }: { features: FeatureNodeV2[]; lines: readonly PricedLine[]; currencySymbol: string }) {
  const drivers = machiningCostDrivers(features);
  const groups = [...new Set(drivers.map((d) => d.group))];
  return (
    <div className="divide-y divide-border/50">
      <div className="px-3 py-3">
        <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-2">Time and cost by operation</div>
        <OperationCostRows lines={lines} currencySymbol={currencySymbol} />
      </div>
      {groups.map((group) => (
        <div key={group} className="px-3 py-3">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-1.5">{group}</div>
          <div className="flex flex-col gap-1.5">
            {drivers.filter((d) => d.group === group).map((d) => (
              <div key={d.name}>
                <div className="flex items-baseline gap-2">
                  <span className="text-[11px] text-foreground flex-1">{d.name}</span>
                  <span className="text-xs font-medium tabular-nums text-right">{d.value}</span>
                </div>
                <div className="text-[9px] text-muted-foreground leading-snug">{d.why}</div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ThreadFeatureInspectorPanel({ selectedId, item }: { selectedId: string; item: BOMItem }) {
  const idx = parseInt(selectedId.replace('thread_di_', ''), 10);
  const threadSpecs = (item.drawingIntelligence as any)?.threads as
    { size: string; pitch: number; count: number }[] | undefined;
  const t = threadSpecs?.[idx];
  if (!t) return null;

  const isHelicoil = /helicoil/i.test(t.size);

  return (
    <div className="divide-y divide-border/50">
      <div className="px-3 py-3 flex items-start gap-4">
        <div className="flex-1 min-w-0">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-1">Thread Type</div>
          <div className="text-base font-semibold text-foreground leading-tight">
            {isHelicoil ? 'Helicoil Insert' : 'Internal Thread'}
          </div>
          <div className="text-[11px] font-mono text-primary mt-1">{t.size}</div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-1">Count</div>
          <div className="text-3xl font-bold text-foreground tabular-nums leading-none">{t.count}</div>
        </div>
      </div>

      <div className="px-3 py-2.5 flex items-baseline gap-2">
        <span className="text-[10px] text-muted-foreground w-28 shrink-0">Specification</span>
        <span className="text-[11px] font-mono text-foreground">{t.size} × {t.pitch}</span>
      </div>

      <div className="px-3 py-2.5 flex items-baseline gap-2">
        <span className="text-[10px] text-muted-foreground w-28 shrink-0">Operation</span>
        <span className="text-[11px] font-medium text-foreground">{isHelicoil ? 'Helicoil Insert' : 'Tapping'}</span>
      </div>

      <div className="px-3 py-2.5 flex items-baseline gap-2">
        <span className="text-[10px] text-muted-foreground w-28 shrink-0">Source</span>
        <span className="text-[11px] text-muted-foreground">Drawing Intelligence</span>
      </div>
    </div>
  );
}

function MachiningFeatureTreePanel({
  machiningFeatures,
  v2Features,
  selectedKey,
  onSelect,
}: {
  machiningFeatures: any;
  v2Features: FeatureNodeV2[];
  selectedKey?: string | null;
  onSelect?: (key: string | null) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggle = (k: string) => { setExpanded((p) => ({ ...p, [k]: !p[k] })); };
  // A selection made elsewhere (a face clicked in 3D) opens its type and
  // variant so the selected occurrence row is visible.
  useEffect(() => {
    if (!selectedKey?.startsWith('v2:occ:')) return;
    const id = selectedKey.slice('v2:occ:'.length, selectedKey.lastIndexOf('#'));
    const f = v2Features.find((x) => x.id === id);
    if (!f) return;
    const type = String(f.feature_type);
    setExpanded((p) => ({
      ...p,
      [featureSelectionKey.type(type)]: true,
      [featureSelectionKey.variant(type, f.variant ?? 'default')]: true,
    }));
  }, [selectedKey, v2Features]);
  const pick = (k: string) => onSelect?.(selectedKey === k ? null : k);

  const groups = groupFeaturesByType(v2Features);
  const total = groups.reduce((s, g) => s + g.occurrenceCount, 0);
  // Faces no detected feature explains (cad-engine face-coverage accounting).
  // Shown only when the engine reports it — never inferred here.
  const unclaimed: number[] | undefined = Array.isArray(machiningFeatures?.unclaimed_face_ids)
    ? machiningFeatures.unclaimed_face_ids.map((u: any) => (typeof u === 'number' ? u : u?.face_id)).filter((n: any) => typeof n === 'number')
    : undefined;

  const familyTitle =
    machiningFeatures?.family === 'mill_turn' ? 'Mill-Turn'
    : machiningFeatures?.family === 'turned' ? 'Turned'
    : machiningFeatures?.family === 'milled' ? 'Milled'
    : 'Machining';

  const rowCls = (selected: boolean) => cn(
    'flex items-center gap-1 w-full text-left rounded px-1 -mx-1 transition-colors',
    selected ? 'bg-primary/10 ring-1 ring-primary/30' : 'hover:bg-muted/40',
  );
  const Chevron = ({ open }: { open: boolean }) => open
    ? <ChevronDown className="h-2.5 w-2.5 text-muted-foreground shrink-0" />
    : <ChevronRight className="h-2.5 w-2.5 text-muted-foreground shrink-0" />;

  return (
    <Section title={`${familyTitle} Features`}>
      {groups.length === 0 ? (
        <p className="text-[10px] text-muted-foreground">No machining features detected.</p>
      ) : (
        <div className="space-y-0.5">
          <button type="button" onClick={() => pick(featureSelectionKey.all)} className={rowCls(selectedKey === featureSelectionKey.all)}>
            <span className="text-[10px] font-medium text-foreground flex-1">All features</span>
            <span className="text-[10px] tabular-nums text-muted-foreground">{total}</span>
          </button>
          {unclaimed && (
            <button
              type="button"
              disabled={unclaimed.length === 0}
              onClick={() => pick(featureSelectionKey.unclaimed)}
              className={rowCls(selectedKey === featureSelectionKey.unclaimed)}
              title="B-Rep faces no detected feature accounts for"
            >
              <span className="text-[10px] text-muted-foreground flex-1">Unexplained faces</span>
              <span className="text-[10px] tabular-nums text-muted-foreground">{unclaimed.length}</span>
            </button>
          )}
          {groups.map((g) => {
            const typeKey = featureSelectionKey.type(g.type);
            const typeOpen = !!expanded[typeKey];
            return (
              <div key={g.type} className="-mx-3 border-t first:border-t-0 px-3">
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => { toggle(typeKey); }} className="py-1" aria-label={typeOpen ? 'Collapse' : 'Expand'}>
                    <Chevron open={typeOpen} />
                  </button>
                  <button type="button" onClick={() => pick(typeKey)} className={cn(rowCls(selectedKey === typeKey), 'py-1')}>
                    <span className="text-[10px] font-medium text-foreground flex-1" title={g.type}>{featureTypeLabel(g.type)}</span>
                    <span className="text-[10px] tabular-nums text-muted-foreground">{g.occurrenceCount}</span>
                  </button>
                </div>
                {typeOpen && (
                  <div className="pl-4 pb-1 space-y-0.5">
                    {g.variants.map((v) => {
                      const variantKey = featureSelectionKey.variant(g.type, v.variant);
                      const variantOpen = !!expanded[variantKey];
                      return (
                        <div key={v.variant}>
                          <div className="flex items-center gap-1">
                            <button type="button" onClick={() => { toggle(variantKey); }} aria-label={variantOpen ? 'Collapse' : 'Expand'}>
                              <Chevron open={variantOpen} />
                            </button>
                            <button type="button" onClick={() => pick(variantKey)} className={rowCls(selectedKey === variantKey)}>
                              <span className="text-[10px] text-muted-foreground flex-1">{v.variant}</span>
                              <span className="text-[10px] tabular-nums">×{v.occurrenceCount}</span>
                            </button>
                          </div>
                          {variantOpen && (
                            <div className="pl-5 space-y-0.5">
                              {v.features.flatMap((f) => f.occurrences.map((occ, i) => {
                                const occKey = featureSelectionKey.occurrence(f.id, i);
                                const facts = [
                                  f.diameter_mm != null ? `Ø${f.diameter_mm.toFixed(1)}` : null,
                                  occ.depth_mm != null ? `depth ${occ.depth_mm.toFixed(1)}` : null,
                                  occ.spec ?? null,
                                ].filter(Boolean).join(' · ');
                                return (
                                  <button key={occKey} type="button" onClick={() => pick(occKey)} className={rowCls(selectedKey === occKey)}>
                                    <span className="text-[9px] font-mono text-muted-foreground/80 flex-1 truncate">
                                      #{i + 1}{facts ? ` ${facts}` : ''}
                                    </span>
                                    {f.canonical_operation && (() => {
                                      // This occurrence's operations in order: a tapped hole is drilled, then tapped.
                                      const operations = operationsLabel(featureOperations(f, occ.tapped === true));
                                      return (
                                        <span className="text-[9px] text-muted-foreground/60 truncate max-w-[45%]" title={operations}>
                                          {operations}
                                        </span>
                                      );
                                    })()}
                                  </button>
                                );
                              }))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}

// ── DieCastingFeatureTreePanel ────────────────────────────────────────────────
// Category -> catalog type -> one row per physical instance, plus the
// selected instance's reported properties. Uses the same selection keys as
// the machining tree, so clicking a row highlights its faces in 3D and a face
// clicked in 3D selects its row.

function DieCastingFeatureTreePanel({
  fg, selectedKey, onSelect,
}: {
  fg: FeatureGraph | null;
  selectedKey?: string | null;
  onSelect?: (key: string | null) => void;
}) {
  const features = fg?.feature_graph_v2?.features ?? [];
  const categories = groupDieCastFeatures(features);
  const [open, setOpen] = useState<Record<string, boolean>>({ volume: true, holes: true });
  const toggle = (k: string) => { setOpen((p) => ({ ...p, [k]: !p[k] })); };
  const pick = (k: string) => onSelect?.(selectedKey === k ? null : k);

  const selectedRow = categories
    .flatMap((c) => c.types.flatMap((t) => t.rows))
    .find((r) => featureSelectionKey.occurrence(r.feature.id, r.index) === selectedKey) ?? null;

  // A face picked in 3D opens the row's category and type.
  useEffect(() => {
    if (!selectedRow) return;
    const cat = categories.find((c) => c.types.some((t) => t.rows.includes(selectedRow)));
    if (cat) setOpen((p) => ({ ...p, [cat.key]: true, [`t:${selectedRow.feature.feature_type}`]: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);

  const summary: Partial<FeatureGraphSummary> = fg?.summary ?? {};
  const rowCls = (selected: boolean) => cn(
    'flex items-center gap-1 w-full text-left rounded px-1 py-0.5 transition-colors',
    selected ? 'bg-primary/10 ring-1 ring-primary/30' : 'hover:bg-muted/40',
  );
  const Chevron = ({ isOpen }: { isOpen: boolean }) => isOpen
    ? <ChevronDown className="h-2.5 w-2.5 text-muted-foreground shrink-0" />
    : <ChevronRight className="h-2.5 w-2.5 text-muted-foreground shrink-0" />;

  return (
    <>
      <Section title="Die Casting Features">
        {features.length === 0 ? (
          <p className="text-[10px] text-muted-foreground">No die-casting features — set Process Group to Die Casting and press Apply to analyse the part.</p>
        ) : (
          <div className="space-y-0.5 text-[10px]">
            {/* Component: part-level facts from the extractor, not instances. */}
            <div>
              <button type="button" onClick={() => { toggle('component'); }} className="flex items-center gap-1 py-0.5 w-full">
                <Chevron isOpen={!!open.component} />
                <span className="font-medium text-foreground flex-1 text-left">Component</span>
              </button>
              {open.component && (
                <div className="pl-4 space-y-0.5 text-muted-foreground">
                  <div className="flex justify-between"><span>Setup axis (pull)</span><span className="font-mono">{Array.isArray(summary.castingSetupAxis) ? `(${summary.castingSetupAxis.join(', ')})` : '—'}</span></div>
                  <div className="flex justify-between"><span>Parting line offset</span><span className="font-mono">{summary.castingPartingPlaneOffsetMm != null ? `${Number(summary.castingPartingPlaneOffsetMm).toFixed(2)} mm` : '—'}</span></div>
                </div>
              )}
            </div>
            {categories.map((c) => (
              <div key={c.key} className="border-t border-border/40 pt-0.5">
                <button type="button" onClick={() => { toggle(c.key); }} className="flex items-center gap-1 py-0.5 w-full">
                  <Chevron isOpen={!!open[c.key]} />
                  <span className="font-medium text-foreground flex-1 text-left">{c.label}</span>
                  <span className="tabular-nums text-muted-foreground">{c.count}</span>
                </button>
                {open[c.key] && c.types.map((t) => {
                  const tKey = `t:${t.type}`;
                  return (
                    <div key={t.type} className="pl-3">
                      <div className="flex items-center gap-1">
                        <button type="button" onClick={() => { toggle(tKey); }}><Chevron isOpen={!!open[tKey]} /></button>
                        <button type="button" onClick={() => pick(featureSelectionKey.type(t.type))} className={rowCls(selectedKey === featureSelectionKey.type(t.type))}>
                          <span className="flex-1 text-foreground">{t.type}</span>
                          <span className="tabular-nums text-muted-foreground">[{t.rows.length}]</span>
                        </button>
                      </div>
                      {open[tKey] && (
                        <div className="pl-5 space-y-0.5">
                          {t.rows.map((r) => {
                            const k = featureSelectionKey.occurrence(r.feature.id, r.index);
                            return (
                              <button key={k} type="button" onClick={() => pick(k)} className={rowCls(selectedKey === k)}>
                                <span className="font-mono text-muted-foreground/90 truncate">{r.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </Section>

      {selectedRow && (
        <Section title={`Properties — ${selectedRow.label}`}>
          <div className="divide-y divide-border/30 text-[10px]">
            {occurrenceProperties(selectedRow).map((p) => (
              <div key={p.name} className="flex items-baseline gap-2 py-0.5">
                <span className="text-muted-foreground w-32 shrink-0">{p.name}</span>
                <span className="font-mono text-foreground break-all">{p.value}</span>
              </div>
            ))}
            <div className="flex items-baseline gap-2 py-0.5">
              <span className="text-muted-foreground w-32 shrink-0">Selected operation</span>
              <span className="text-amber-500">not auto-selected — no sourced selection rule yet</span>
            </div>
            {(selectedRow.feature.catalog_operations?.length ?? 0) > 0 && (
              <div className="py-0.5">
                <span className="text-muted-foreground">Catalog operations</span>
                <div className="flex flex-wrap gap-1 mt-0.5">
                  {selectedRow.feature.catalog_operations!.map((op) => (
                    <span key={op} className="border border-border/60 rounded px-1 bg-muted/30">{op} // {selectedRow.feature.feature_type}</span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Section>
      )}
    </>
  );
}

// ── PartDetailTab ─────────────────────────────────────────────────────────────

// deriveComplexity was here: a Low/Medium/High label from the stored
// difficultyLevel (hole + 2 x bend + pocket counts against 5/15/30) or, when
// absent, bends x 2 + holes / 20 + threads x 5 against 10/30. Invented weights
// and thresholds; the real drivers are listed instead.

function PartDetailTab({
  item, batchSize, factory = DEFAULT_FACTORY, selectedMachiningFeatureKey, onMachiningFeatureSelect,
}: {
  item: BOMItem;
  batchSize: number | undefined;
  factory?: string;
  selectedMachiningFeatureKey?: string | null;
  onMachiningFeatureSelect?: (key: string | null) => void;
}) {
  const { data: cost } = useCostSummary(item.id, batchSize, factory);
  const fg = item.featureGraph;
  const di = item.drawingIntelligence;

  const { data: plasticDfm } = usePlasticDfm(item.id, (item.familyClassification ?? item.featureGraph?.classification?.family) === 'plastic_molded');
  const readiness = deriveReadiness(item, plasticDfm);
  const flags = buildRiskFlags(item, plasticDfm);

  const holeCount = item.holeCount ?? fg?.summary?.holeCount ?? 0;
  const bendCount = item.bendCount ?? fg?.summary?.bendCount ?? 0;
  const threads = di?.threads ?? [];
  const threadTotal = threads.reduce((s, t) => s + t.count, 0);
  const machiningFeatures = fg?.machining_features ?? null;

  const family = item.familyClassification ?? fg?.classification?.family ?? '';
  const isIM = family === 'plastic_molded';
  const isSM = family === 'sheet_metal';

  // IM-specific summary fields (zero-default so downstream display logic is clean)
  const imS = (fg?.summary as any) ?? {};
  const undraftedFaceCount: number = imS.undraftedFaceCount ?? 0;
  const undercutFaceCount: number = imS.undercutFaceCount ?? 0;
  const ribCount: number = imS.ribCount ?? imS.ribCountProxy ?? 0;
  const blindFeatureCount: number = imS.blindFeatureCount ?? 0;
  const insertCandidateCount: number = imS.insertCandidateCount ?? 0;
  const throughHoleCount: number = imS.throughHoleCount ?? 0;
  const wallNominalMm: number | null = imS.wallThicknessNominalMm || null;
  const wallMinMm: number | null = imS.wallThicknessMinMm || null;
  const wallMaxMm: number | null = imS.wallThicknessMaxMm || null;
  const thinWallViolations: number = imS.thinWallViolationCount ?? 0;
  const avgDraftDeg: number | null = imS.avgDraftAngleDeg ?? null;

  const complexityDrivers: string[] = [];
  if (isIM) {
    if (holeCount > 0) complexityDrivers.push(`${holeCount} holes`);
    if (undraftedFaceCount > 0) complexityDrivers.push(`${undraftedFaceCount} undrafted`);
    if (ribCount > 0) complexityDrivers.push(`${ribCount} ribs`);
  } else if (!isSM && (fg?.feature_graph_v2?.features ?? []).length > 0) {
    // A machined or cast part: every feature type the analysis found, counted by occurrence. The summary's hole count is a sheet-metal field and
    // counted hole sizes here, not holes.
    complexityDrivers.push(...featureCountSummary(fg?.feature_graph_v2?.features ?? []));
    if (threadTotal > 0) complexityDrivers.push(`${threadTotal} threads`);
  } else {
    if (holeCount > 0) complexityDrivers.push(`${holeCount} holes`);
    if (bendCount > 0) complexityDrivers.push(`${bendCount} bends`);
    if (threadTotal > 0) complexityDrivers.push(`${threadTotal} threads`);
  }

  const SHORT_NAME: Record<string, string> = {
    'Laser Cutting': 'Laser',
    'Press Brake': 'Press Brake',
    'Tapping': 'Tapping',
    'Deburring': 'Deburring',
  };
  const routeFromCost =
    cost?.processLines && cost.processLines.length > 0
      ? cost.processLines.map((l) => SHORT_NAME[l.process] ?? l.process)
      : null;
  const fgRecommended =
    fg?.processRecommendations
      ?.filter((r) => r.status === 'recommended')
      .map((r) => r.process) ?? [];
  const routeFromFg = fgRecommended.length > 0 ? fgRecommended : null;
  const routeParts = [...(routeFromCost ?? routeFromFg ?? [])];
  // A part with bends must show a bending step even when cost lines or
  // recommendations omit it (e.g. material pending → no tonnage/cost line yet).
  if (bendCount > 0 && routeParts.length > 0 && !routeParts.some((p) => /press brake|bend/i.test(p))) {
    const cutIdx = routeParts.findIndex((p) => /laser|punch|waterjet|cutting/i.test(p));
    routeParts.splice(cutIdx >= 0 ? cutIdx + 1 : 0, 0, 'Press Brake');
  }
  const route = routeParts.length > 0 ? routeParts.join(' → ') : '—';
  const routeConfidence = routeFromCost
    ? 'Based on cost analysis'
    : routeFromFg
    ? 'Based on feature analysis'
    : null;

  // The processes that cost most: a process that runs on several lines (an assembly's screw sizes) is one driver, its lines summed.
  const topDrivers = [...(cost?.processLines ?? []).reduce((m, l) => m.set(l.process, (m.get(l.process) ?? 0) + l.totalCost), new Map<string, number>())]
    .map(([process, totalCost]) => ({ process, totalCost }))
    .sort((a, b) => b.totalCost - a.totalCost).slice(0, 2);
  const sustainDriver = cost?.sustainability?.co2Contributors?.[0];

  const thicknessSuffix =
    (item.sheetThicknessMm ?? 0) > 0 ? `${item.sheetThicknessMm ?? 0} mm`
    : (wallNominalMm ?? 0) > 0 ? `${wallNominalMm ?? 0} mm wall`
    : null;
  const materialLabel =
    [item.materialGrade, thicknessSuffix]
      .filter(Boolean)
      .join(' ') || '—';
  const materialSuffix = !item.materialGrade
    ? '(Not Set)'
    : item.materialSource === 'drawing'
    ? ''
    : thicknessSuffix
    ? ''
    : '(Estimated)';
  const materialRowLabel = isIM
    ? 'Grade & Wall Thickness'
    : isSM
    ? 'Grade & Sheet Thickness'
    : 'Grade';

  return (
    <div>
      <p className="text-[9px] text-muted-foreground/50 px-3 pt-2 pb-1 uppercase tracking-wide">
        Engineering Executive Summary
      </p>

      <Section title="Manufacturing Complexity">
        <div className="flex items-center justify-between py-0.5">
          <span className="text-[11px] text-muted-foreground">
            {complexityDrivers.length > 0 ? complexityDrivers.join(', ') : '—'}
          </span>
        </div>
      </Section>

      <Section title="Material">
        <Row label={materialRowLabel} value={`${materialLabel} ${materialSuffix}`.trim()} />
        {isIM && wallMinMm != null && wallMaxMm != null && wallMinMm > 0 && (
          <Row label="Wall Range (mm)" value={`${wallMinMm} – ${wallMaxMm}`} />
        )}
        {isIM && thinWallViolations > 0 && (
          <Row label="Thin Wall Violations" value={String(thinWallViolations)} />
        )}
        {di?.surface_finish_ra != null && (
          <Row label="Surface Finish" value={`Ra ${di.surface_finish_ra} µm`} />
        )}
        {di?.coating && <Row label="Coating" value={di.coating} />}
        {item.tightestToleranceMm != null && (
          <Row label="Tightest Tolerance" value={`±${item.tightestToleranceMm} mm`} />
        )}
      </Section>

      {isCastingFamily(fg?.classification?.family) ? (
        (item.familyClassification ?? fg?.classification?.family) === 'sand_cast' ? (
          // A sand-cast part's features come from its casting analysis (the worker's exact solid); the cad-engine's stay as the labelled fallback.
          <>
          <MachiningAllowancePanel
            itemId={item.id}
            allowance={cost?.machiningAllowance}
            scenarioOverrides={item.scenarioOverrides}
            selectedKey={selectedMachiningFeatureKey ?? null}
            {...(onMachiningFeatureSelect ? { onSelect: onMachiningFeatureSelect } : {})}
          />
          <SandCastingFeaturesPanel
            itemId={item.id}
            gating={cost?.sandCasting?.gating ?? null}
            flask={cost?.sandCasting?.flask ?? null}
            routeLines={cost?.processLines ?? null}
            mouldingProcess={cost?.sandCasting?.mouldingProcess ?? null}
            fallback={(
              <DieCastingFeatureTreePanel
                fg={fg ?? null}
                selectedKey={selectedMachiningFeatureKey ?? null}
                {...(onMachiningFeatureSelect ? { onSelect: onMachiningFeatureSelect } : {})}
              />
            )}
          />
          </>
        ) : (
          <DieCastingFeatureTreePanel
            fg={fg ?? null}
            selectedKey={selectedMachiningFeatureKey ?? null}
            {...(onMachiningFeatureSelect ? { onSelect: onMachiningFeatureSelect } : {})}
          />
        )
      ) : machiningFeatures ? (
        <MachiningFeatureTreePanel
          machiningFeatures={machiningFeatures}
          v2Features={fg?.feature_graph_v2?.features ?? []}
          selectedKey={selectedMachiningFeatureKey ?? null}
          {...(onMachiningFeatureSelect ? { onSelect: onMachiningFeatureSelect } : {})}
        />
      ) : isIM ? (
        <Section title="Feature Summary">
          {/* Prefer IM-specific through/blind split; fall back to general holeCount */}
          {throughHoleCount > 0 && <Row label="Through Holes" value={String(throughHoleCount)} />}
          {blindFeatureCount > 0 && <Row label="Bosses / Blind Holes" value={String(blindFeatureCount)} />}
          {throughHoleCount === 0 && blindFeatureCount === 0 && holeCount > 0 && (
            <Row label="Holes" value={String(holeCount)} />
          )}
          {ribCount > 0 && <Row label="Ribs" value={String(ribCount)} />}
          {undraftedFaceCount > 0 && <Row label="Undrafted Faces" value={String(undraftedFaceCount)} />}
          {undercutFaceCount > 0 && <Row label="Undercuts" value={String(undercutFaceCount)} />}
          {insertCandidateCount > 0 && <Row label="Insert Candidates" value={String(insertCandidateCount)} />}
          {avgDraftDeg != null && <Row label="Avg Draft Angle" value={`${avgDraftDeg.toFixed(1)}°`} />}
          {holeCount === 0 && ribCount === 0 && undraftedFaceCount === 0 && (
            <p className="text-[10px] text-muted-foreground">Features pending re-analysis.</p>
          )}
        </Section>
      ) : isSM ? (
        <Section title="Feature Summary">
          {holeCount > 0 && <Row label="Holes" value={String(holeCount)} />}
          {bendCount > 0 && <Row label="Bends" value={String(bendCount)} />}
          {(fg?.summary?.cutLengthMm ?? 0) > 0 && (
            <Row label="Cut Length (mm)" value={Math.round(fg!.summary!.cutLengthMm).toLocaleString()} />
          )}
          {(fg?.summary?.pierceCount ?? 0) > 0 && (
            <Row label="Pierces" value={String(fg!.summary!.pierceCount)} />
          )}
          {threadTotal > 0 && (
            <Row label="Threads" value={threads.map((t) => `${t.size} ×${t.count}`).join(', ')} />
          )}
          {holeCount === 0 && bendCount === 0 && (
            <p className="text-[10px] text-muted-foreground">No features extracted yet.</p>
          )}
        </Section>
      ) : (
        <Section title="Feature Summary">
          {holeCount > 0 && <Row label="Holes" value={String(holeCount)} />}
          {bendCount > 0 && <Row label="Bends" value={String(bendCount)} />}
          {threadTotal > 0 && (
            <Row label="Threads" value={threads.map((t) => `${t.size} ×${t.count}`).join(', ')} />
          )}
          {holeCount === 0 && bendCount === 0 && threadTotal === 0 && (
            <p className="text-[10px] text-muted-foreground">No features extracted yet.</p>
          )}
        </Section>
      )}

      <Section title="Manufacturing Route">
        <p className="text-[10px] text-muted-foreground py-0.5">{route}</p>
        {routeConfidence && (
          <p className="text-[9px] text-muted-foreground/50">{routeConfidence}</p>
        )}
      </Section>

      {topDrivers.length > 0 && (
        <Section title="Major Cost Drivers">
          {topDrivers.map((d) => {
            const sym = cost?.currencySymbol ?? '$';
            const isInr = !cost?.currency || cost.currency === 'INR';
            const formatted = isInr
              ? d.totalCost.toLocaleString('en-IN', { maximumFractionDigits: 0 })
              : d.totalCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            return (
              <Row
                key={d.process}
                label={d.process}
                value={`${sym}${formatted}`}
              />
            );
          })}
        </Section>
      )}

      {sustainDriver && (
        <Section title="Major Sustainability Driver">
          <Row label={sustainDriver.label} value={`${sustainDriver.pct}% of CO₂`} />
        </Section>
      )}

      <Section title="Production Readiness">
        <div className="flex items-center gap-1.5 py-0.5">
          <span className={readiness.ready ? 'text-green-500' : 'text-yellow-500'}>
            {readiness.ready ? <Mark kind="ok" inherit /> : <Mark kind="warn" inherit />}
          </span>
          <span className={`text-xs font-medium ${readiness.ready ? 'text-green-500' : 'text-yellow-500'}`}>
            {readiness.label}
          </span>
        </div>
        {flags.length > 0 && (
          <div className="mt-1 space-y-0.5">
            {flags.map((f, i) => (
              <p key={i} className="text-[10px] text-yellow-500/80"><Mark kind="warn" /> {f}</p>
            ))}
          </div>
        )}
      </Section>

      <Section title="Classification" defaultOpen={false}>
        <Row label="Family" value={familyLabel(item.familyClassification ?? fg?.classification?.family ?? '')} />
        {(() => {
          const conf = fg?.classification?.confidence ?? item.familyConfidence;
          return conf != null
            ? <Row label="Confidence" value={`${Math.round(conf * 100)}%`} />
            : null;
        })()}
      </Section>
    </div>
  );
}

// ── ValidationTab helpers ──────────────────────────────────────────────────────

const ValidationRow = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-baseline gap-2 py-0.5">
    <span className="text-xs text-muted-foreground flex-1 truncate">{label}</span>
    <span className="text-xs font-medium truncate max-w-[140px]" title={value}>{value}</span>
  </div>
);

// ── BlankDevOptionsDialog ──────────────────────────────────────────────────────

function BlankDevOptionsDialog({
  open, initialConfig, onClose, onSave, saving,
}: {
  open: boolean;
  initialConfig: ValidationConfig;
  onClose: () => void;
  onSave: (cfg: ValidationConfig) => void;
  saving: boolean;
}) {
  const [draft, setDraft] = useState<ValidationConfig>(initialConfig);
  useEffect(() => { if (open) setDraft(initialConfig); }, [open, initialConfig]);

  const RadioSet = ({ label, field, options }: {
    label: string;
    field: keyof Pick<ValidationConfig, 'solverType' | 'surfaceForFlattening'>;
    options: { value: string; label: string }[];
  }) => (
    <fieldset className="space-y-1.5">
      <legend className="text-xs font-semibold text-foreground border-b border-border/40 pb-1 mb-1.5 w-full">
        {label}
      </legend>
      {options.map((opt) => (
        <label key={opt.value} className="flex items-center gap-2 cursor-pointer">
          <input type="radio" name={field} value={opt.value}
            checked={draft[field] === opt.value}
            onChange={() => { setDraft((d) => ({ ...d, [field]: opt.value as never })); }}
            className="accent-brand-500 h-3.5 w-3.5" />
          <span className="text-xs text-foreground">{opt.label}</span>
        </label>
      ))}
    </fieldset>
  );

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-sm bg-[#2a2a2a] border-border text-foreground">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">Blank Development Options</DialogTitle>
          <p className="text-xs text-muted-foreground">Control how blanks are developed for sheet metal parts.</p>
        </DialogHeader>
        <div className="space-y-4 py-1">
          <RadioSet label="Solver Type" field="solverType" options={[
            { value: 'fea_plastic_elastic', label: 'FEA – Plastic and elastic behaviours considered' },
            { value: 'fea_elastic_only',    label: 'FEA – Only elastic behaviour considered' },
            { value: 'geometric_unfolding', label: 'Geometric Unfolding' },
          ]} />
          <RadioSet label="Surface for Flattening" field="surfaceForFlattening" options={[
            { value: 'mid_surface',  label: 'Mid-Surface' },
            { value: 'larger_area',  label: 'Larger Area Side' },
            { value: 'smaller_area', label: 'Smaller Area Side' },
          ]} />
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-semibold text-foreground border-b border-border/40 pb-1 mb-1.5 w-full">
              Fill Holes in Blanks
            </legend>
            {([{ v: true, l: 'Yes' }, { v: false, l: 'No' }] as const).map(({ v, l }) => (
              <label key={String(v)} className="flex items-center gap-2 cursor-pointer">
                <input type="radio" name="fillHolesInBlanks" checked={draft.fillHolesInBlanks === v}
                  onChange={() => { setDraft((d) => ({ ...d, fillHolesInBlanks: v })); }}
                  className="accent-brand-500 h-3.5 w-3.5" />
                <span className="text-xs text-foreground">{l}</span>
              </label>
            ))}
          </fieldset>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving} className="text-xs">Cancel</Button>
          <Button size="sm" onClick={() => { onSave(draft); }} disabled={saving}
            className="text-xs bg-brand-600 hover:bg-brand-700 text-white">
            {saving ? 'Saving…' : 'OK'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── ValidationTab ─────────────────────────────────────────────────────────────

function ValidationTab({
  fg, item, file3dUrl, onFile3dUrlExpired, batchSize, factory = DEFAULT_FACTORY, onSelectHighlight,
}: {
  fg: FeatureGraph | null;
  item: BOMItem;
  file3dUrl?: string | null;
  onFile3dUrlExpired?: (() => void) | undefined;
  batchSize?: number | undefined;
  factory?: string | undefined;
  onSelectHighlight?: ((node: FeatureNodeV2 | null) => void) | undefined;
}) {
  const [optionsOpen, setOptionsOpen]     = useState(false);
  const [tolerancesOpen, setTolerancesOpen] = useState(false);
  const [machiningOpen, setMachiningOpen]   = useState(false);
  const updateBOMItem = useUpdateBOMItem();
  // Real part-level 2D-drawing-vs-3D-CAD fact agreement — see
  // drawing-cad-consistency-nodes.ts. Same cost-summary call every other tab
  // already makes for this item; React Query dedupes it, not a second fetch.
  const { data: dccCost } = useCostSummary(item.id, batchSize, factory);
  const dccNodes = drawingCadConsistencyNodes(dccCost?.drawingCadConsistency ?? []);
  const v2FeaturesForDcc = fg?.feature_graph_v2?.features ?? [];
  // A machined part's design-for-machining checks are listed with the DFM checks below.
  const machinedFeatures = isMachiningTreeFamily(item.familyClassification ?? fg?.classification.family ?? '') ? v2FeaturesForDcc : [];
  // The same request MachiningDfmCheckRows makes (deduped): its checks are counted in the section heading.
  // A forged part is checked against the forging rules (forging_manufacturabilitySeverity), whatever features it has.
  const dfmProcess = (item.familyClassification ?? fg?.classification.family) === 'forged' ? 'forging' as const : 'machining' as const;
  const showPartDfm = dfmProcess === 'forging' || machinedFeatures.length > 0;
  const { data: machiningDfm } = useMachiningDfm(item.id, dfmProcess === 'machining' && showPartDfm);
  const { data: forgingDfm } = useForgingDfm(item.id, dfmProcess === 'forging');
  const machiningCheckCount = (dfmProcess === 'forging' ? forgingDfm : machiningDfm)?.result?.checks.length ?? 0;
  const resolveDccHighlight = (ids: string[] | undefined): FeatureNodeV2 | null => {
    if (!ids?.length) return null;
    const idSet = new Set(ids);
    const matched = v2FeaturesForDcc.filter((f) => idSet.has(f.id));
    return matched.length ? mergeFeaturesToHL(`dcc_${ids.join('_')}`, matched) : null;
  };

  const isSheetMetal = (item.sheetThicknessMm ?? 0) > 0;

  const [liveConfig, setLiveConfig] = useState<ValidationConfig>(
    (item.validationConfig as ValidationConfig | null | undefined) ?? DEFAULT_VALIDATION_CONFIG,
  );
  useEffect(() => {
    setLiveConfig((item.validationConfig as ValidationConfig | null | undefined) ?? DEFAULT_VALIDATION_CONFIG);
  }, [item.validationConfig]);

  const kFactor = liveConfig.surfaceForFlattening === 'mid_surface' ? K_FACTOR_MID_SURFACE : null;

  const di = item.drawingIntelligence as Record<string, unknown> | undefined;
  const generalTolerance = (di?.general_tolerances as string | undefined) ?? null;
  const tightestToleranceMm: number | null =
    item.tightestToleranceMm ?? (di?.tightest_tolerance_mm as number | undefined) ?? null;
  const gdtCalloutCount = ((di?.gdt_callouts as unknown[]) ?? []).length;
  const tolerancedHoleCount: number = (fg?.summary?.holeGroups ?? []).filter(
    (g: any) => g?.tolerance_class || g?.fit_class,
  ).length;
  const toleranceCount = gdtCalloutCount + tolerancedHoleCount;

  const featureOps: string[] = (() => {
    if (!fg) return [];
    const summary: Partial<FeatureGraphSummary> = fg?.summary ?? {};
    if (isSheetMetal) {
      const ops: string[] = [];
      if ((summary.cutLengthMm ?? 0) > 0) ops.push('Laser Cutting');
      if ((summary.bendCount ?? 0) > 0)   ops.push('Press Brake');
      if ((summary.holeCount ?? 0) > 0)   ops.push('Deburring');
      return ops;
    }
    const machiningVariants: Record<string, number> = fg?.machining_features?.variant_summary ?? {};
    const ops: string[] = [];
    if ((machiningVariants['PocketV2:default'] ?? 0) > 0) ops.push('Milling');
    if ((summary.holeCount ?? 0) > 0)  ops.push('Drilling');
    if ((machiningVariants['SimpleHole:threaded'] ?? 0) > 0) ops.push('Tapping');
    return ops;
  })();
  const routeSummary = featureOps.length > 0 ? featureOps.join(' → ') : null;
  const surfaceFinishStr = item.surfaceFinishRa != null ? `Ra ${item.surfaceFinishRa} µm` : null;

  const checks = (fg?.validationResults ?? []).filter((c) => !isSupersededPlasticCheck(c));
  const score = fg?.manufacturabilityScore;

  const severityIcon = (passed: boolean, severity: string) => {
    if (passed)                  return <span className="text-emerald-400 text-sm leading-none"><Mark kind="ok" inherit /></span>;
    if (severity === 'critical') return <span className="text-red-500 text-sm leading-none"><Mark kind="fail" inherit /></span>;
    return                              <span className="text-amber-400 text-sm leading-none">!</span>;
  };

  const handleSaveOptions = (cfg: ValidationConfig) => {
    setLiveConfig(cfg);
    updateBOMItem.mutate(
      { id: item.id, data: { validationConfig: cfg } },
      {
        onSuccess: () => { toast.success('Blank development options saved'); setOptionsOpen(false); },
        onError:   () => toast.error('Failed to save options'),
      },
    );
  };

  return (
    <>
      <BlankDevOptionsDialog open={optionsOpen} initialConfig={liveConfig}
        onClose={() => { setOptionsOpen(false); }} onSave={handleSaveOptions}
        saving={updateBOMItem.isPending} />

      <div className="divide-y divide-border/40">

        {/* Part Envelope — live 3D render with projected dimension arrows */}
        {(file3dUrl || item.maxLength != null || item.maxWidth != null) && (
          <div className="px-3 pt-2 pb-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block mb-1">
              Part Envelope
            </span>
            <div className="flex justify-center" style={{ minHeight: 158 }}>
              {file3dUrl && item.file3dPath?.toLowerCase().endsWith('.stl') ? (
                <PartDimensionViewer
                  fileUrl={file3dUrl}
                  {...(onFile3dUrlExpired ? { onLoadError: onFile3dUrlExpired } : {})}
                  maxLength={item.maxLength ?? null}
                  maxWidth={item.maxWidth ?? null}
                  maxHeight={item.maxHeight ?? null}
                />
              ) : (
                /* Fallback: proportional bounding-box rectangle when no model loaded yet */
                (() => {
                  const L = item.maxLength ?? 0;
                  const W = item.maxWidth ?? 0;
                  const D = item.maxHeight ?? 0;
                  if (L === 0 && W === 0) return null;
                  const svgW = 230, svgH = 155;
                  const padT = 10, padL = 10, padB = 44, padR = 82;
                  const areaW = svgW - padL - padR;
                  const areaH = svgH - padT - padB;
                  const s = Math.min(areaW / (L || 1), areaH / (W || 1), 4);
                  const rW = (L || areaW) * s;
                  const rH = (W || areaH) * s;
                  const rx = padL + (areaW - rW) / 2;
                  const ry = padT + (areaH - rH) / 2;
                  const extGap = 5;
                  const arrowY = ry + rH + extGap + 14;
                  const arrowX = rx + rW + extGap + 14;
                  return (
                    <svg width={svgW} height={svgH} style={{ overflow: 'visible' }}>
                      <defs>
                        <marker id="vl-arr-e" markerWidth="6" markerHeight="5" refX="5" refY="2.5" orient="auto">
                          <polygon points="0,0 6,2.5 0,5" fill="#6b7280" />
                        </marker>
                        <marker id="vl-arr-s" markerWidth="6" markerHeight="5" refX="1" refY="2.5" orient="auto-start-reverse">
                          <polygon points="0,0 6,2.5 0,5" fill="#6b7280" />
                        </marker>
                        {isSheetMetal && (
                          <pattern id="vl-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                            <line x1="0" y1="0" x2="0" y2="7" stroke="#3b82f625" strokeWidth="2.5" />
                          </pattern>
                        )}
                      </defs>
                      <rect x={rx} y={ry} width={rW} height={rH} fill={isSheetMetal ? 'url(#vl-hatch)' : '#1e2a3a'} />
                      <rect x={rx} y={ry} width={rW} height={rH} fill="none" stroke="#3b82f6" strokeWidth="1.5" rx="1" />
                      <line x1={rx} y1={ry + rH + extGap} x2={rx} y2={arrowY + 4} stroke="#4b5563" strokeWidth="0.5" />
                      <line x1={rx + rW} y1={ry + rH + extGap} x2={rx + rW} y2={arrowY + 4} stroke="#4b5563" strokeWidth="0.5" />
                      {L > 0 && <>
                        <line x1={rx} y1={arrowY} x2={rx + rW} y2={arrowY} stroke="#6b7280" strokeWidth="0.9" markerStart="url(#vl-arr-s)" markerEnd="url(#vl-arr-e)" />
                        <text x={rx + rW / 2} y={arrowY + 13} textAnchor="middle" fontSize="9.5" fill="#d1d5db" fontFamily="ui-monospace,monospace">{L.toFixed(2)} mm</text>
                      </>}
                      <line x1={rx + rW + extGap} y1={ry} x2={arrowX + 4} y2={ry} stroke="#4b5563" strokeWidth="0.5" />
                      <line x1={rx + rW + extGap} y1={ry + rH} x2={arrowX + 4} y2={ry + rH} stroke="#4b5563" strokeWidth="0.5" />
                      {W > 0 && <>
                        <line x1={arrowX} y1={ry} x2={arrowX} y2={ry + rH} stroke="#6b7280" strokeWidth="0.9" markerStart="url(#vl-arr-s)" markerEnd="url(#vl-arr-e)" />
                        <text x={arrowX + 7} y={ry + rH / 2} textAnchor="start" dominantBaseline="middle" fontSize="9.5" fill="#d1d5db" fontFamily="ui-monospace,monospace">{W.toFixed(2)} mm</text>
                      </>}
                      {D > 0 && <text x={rx + rW} y={ry - 4} textAnchor="end" fontSize="8" fill="#6b7280" fontFamily="ui-monospace,monospace">D: {D.toFixed(2)} mm</text>}
                    </svg>
                  );
                })()
              )}
            </div>
          </div>
        )}

        {/* Score + Difficulty — or prompt to run Auto-Fill */}
        {!fg ? (
          <div className="px-3 py-2 flex items-center gap-2 text-muted-foreground">
            <AlertCircle className="h-4 w-4 opacity-40 shrink-0" />
            <p className="text-xs">Run Auto-Fill to generate DFM validation results.</p>
          </div>
        ) : (
          <div className="px-3 py-2 flex items-center gap-2 flex-wrap">
            {score != null && (
              <span className={`text-xs font-semibold px-2 py-0.5 rounded border ${
                score >= 80 ? 'text-emerald-400 bg-emerald-500/20 border-emerald-500/40'
                : score >= 60 ? 'text-amber-400 bg-amber-500/20 border-amber-500/40'
                : 'text-red-400 bg-red-500/20 border-red-500/40'}`}>
                Score {score}/100
              </span>
            )}
          </div>
        )}

        {/* Blank Development — sheet metal only */}
        {isSheetMetal && (
          <div className="px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Blank Development
              </span>
              <Button variant="ghost" size="sm" onClick={() => { setOptionsOpen(true); }}
                className="text-[10px] h-5 px-2 text-primary hover:text-primary hover:bg-primary/10">
                Options
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[10px]">
              <span className="text-muted-foreground">Solver</span>
              <span className="text-foreground font-medium truncate">
                {liveConfig.solverType === 'fea_plastic_elastic' ? 'FEA Plastic+Elastic'
                  : liveConfig.solverType === 'fea_elastic_only' ? 'FEA Elastic Only'
                  : 'Geometric Unfolding'}
              </span>
              <span className="text-muted-foreground">Surface</span>
              <span className="text-foreground font-medium">
                {liveConfig.surfaceForFlattening === 'mid_surface' ? 'Mid-Surface'
                  : liveConfig.surfaceForFlattening === 'larger_area' ? 'Larger Area'
                  : 'Smaller Area'}
              </span>
              <span className="text-muted-foreground">Fill Holes</span>
              <span className="text-foreground font-medium">{liveConfig.fillHolesInBlanks ? 'Yes' : 'No'}</span>
              {kFactor != null && (
                <>
                  <span className="text-muted-foreground">K-Factor</span>
                  <span className="text-foreground font-medium">{kFactor} (ANSI)</span>
                </>
              )}
            </div>
          </div>
        )}

        {/* Tolerances */}
        <div className="px-3 py-2">
          <div role="button" tabIndex={0} onClick={() => { setTolerancesOpen((v) => !v); }} onKeyDown={(e) => e.key === 'Enter' && setTolerancesOpen((v) => !v)}
            className="flex items-center gap-1.5 w-full text-left cursor-pointer">
            {tolerancesOpen
              ? <ChevronDown className="h-3 w-3 text-muted-foreground shrink-0" />
              : <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />}
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex-1">
              Tolerances
            </span>
            <span className="text-[10px] tabular-nums text-foreground font-medium mr-2">
              {toleranceCount > 0 ? toleranceCount : '—'}
            </span>
            <Button variant="ghost" size="sm"
              onClick={(e) => { e.stopPropagation(); setTolerancesOpen(true); }}
              className="text-[10px] h-5 px-1.5 text-muted-foreground hover:text-foreground">
              Review
            </Button>
          </div>
          {tolerancesOpen && (
            <div className="mt-1.5 space-y-0.5 pl-4">
              <ValidationRow label="General Tolerance" value={generalTolerance ?? '—'} />
              <ValidationRow label="Tightest" value={tightestToleranceMm != null ? `±${tightestToleranceMm} mm` : '—'} />
              {item.toleranceGrade && <ValidationRow label="Grade" value={item.toleranceGrade} />}
            </div>
          )}
        </div>

        {/* Machining / Sheet Metal Details */}
        <div className="px-3 py-2">
          <div role="button" tabIndex={0} onClick={() => { setMachiningOpen((v) => !v); }} onKeyDown={(e) => e.key === 'Enter' && setMachiningOpen((v) => !v)}
            className="flex items-center gap-1.5 w-full text-left cursor-pointer">
            {machiningOpen
              ? <ChevronDown className="h-3 w-3 text-muted-foreground shrink-0" />
              : <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />}
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex-1">
              {isSheetMetal ? 'Sheet Metal Details' : 'Machining Details'}
            </span>
            <Button variant="ghost" size="sm"
              onClick={(e) => { e.stopPropagation(); setMachiningOpen(true); }}
              className="text-[10px] h-5 px-1.5 text-muted-foreground hover:text-foreground">
              Review Setups
            </Button>
          </div>
          {machiningOpen && (
            <div className="mt-1.5 pl-4 space-y-1.5">
              <p className="text-[10px] text-muted-foreground leading-snug">
                Key {isSheetMetal ? 'sheet metal' : 'machining'} assumptions need to be validated
                to ensure outputs are accurate.
              </p>
              <div className="space-y-0.5">
                <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Process Route</span>
                {routeSummary ? (
                  <div className="flex items-center gap-1.5">
                    <p className="text-xs text-foreground flex-1">{routeSummary}</p>
                    <Button variant="ghost" size="sm"
                      className="text-[10px] h-5 px-1.5 text-primary hover:text-primary shrink-0">
                      Edit Routing
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-amber-400">No Machining — upload a 3D model or run Auto-Fill</p>
                )}
              </div>
              {surfaceFinishStr && <ValidationRow label="Surface Finish" value={surfaceFinishStr} />}
              {isSheetMetal && item.sheetThicknessMm != null && (
                <ValidationRow label="Sheet Thickness" value={`${item.sheetThicknessMm} mm`} />
              )}
            </div>
          )}
        </div>

        {/* DFM Checks */}
        <div className="px-3 py-2">
          <div className="flex items-center gap-1.5 mb-1.5">
            <ChevronDown className="h-3 w-3 text-muted-foreground shrink-0" />
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              DFM Checks ({checks.length + machiningCheckCount})
            </span>
          </div>
          {showPartDfm ? (
            <div className="divide-y divide-border/30 border border-border/40 rounded text-[11px] mb-1.5">
              <MachiningDfmCheckRows itemId={item.id} process={dfmProcess} features={fg?.feature_graph_v2?.features ?? []} onSelectHighlight={onSelectHighlight} />
            </div>
          ) : null}
          {checks.length === 0 ? (showPartDfm ? null : (
            <p className="text-xs text-muted-foreground pl-4">No DFM checks available.</p>
          )) : (
            <div className="divide-y divide-border/30 border border-border/40 rounded text-[11px]">
              {checks.map((c) => (
                <div key={c.id} className="px-2 py-1.5 flex items-start gap-2">
                  <span className="shrink-0 mt-0.5 w-3">{severityIcon(c.passed, c.severity)}</span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline gap-1.5 flex-wrap">
                      <span className="font-medium text-foreground">{c.check}</span>
                      {c.threshold && <span className="text-muted-foreground">{c.threshold}</span>}
                      {c.actualValue && <span className="font-mono text-foreground/70">{c.actualValue}</span>}
                    </div>
                    {!c.passed && c.recommendation && (
                      <p className="text-amber-400/80 mt-0.5 leading-snug">{c.recommendation}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Drawing ↔ CAD Consistency — does the 2D drawing describe the same
            part as the 3D model? Never a DFM/manufacturing tolerance — see
            drawing-cad-consistency-nodes.ts's own doc comment. */}
        {dccNodes.length > 0 && (
          <div className="px-3 py-2">
            <div className="flex items-center gap-1.5 mb-1.5">
              <ChevronDown className="h-3 w-3 text-muted-foreground shrink-0" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Drawing ↔ CAD Consistency ({dccNodes.filter((n) => n.status === 'mismatch').length})
              </span>
            </div>
            <div className="divide-y divide-border/30 border border-border/40 rounded text-[11px]">
              {dccNodes.map((n) => {
                const highlight = resolveDccHighlight(n.v2FeatureIds);
                const icon = n.status === 'match'
                  ? <span className="text-emerald-400 text-sm leading-none"><Mark kind="ok" inherit /></span>
                  : n.status === 'mismatch'
                    ? (n.severity === 'critical'
                        ? <span className="text-red-500 text-sm leading-none"><Mark kind="fail" inherit /></span>
                        : <span className="text-amber-400 text-sm leading-none">!</span>)
                    : <span className="text-muted-foreground text-sm leading-none">•</span>;
                return (
                  <button
                    key={n.id}
                    type="button"
                    disabled={!highlight}
                    onClick={() => highlight && onSelectHighlight?.(highlight)}
                    title={highlight ? 'Click to highlight in the 3D view' : undefined}
                    className="w-full px-2 py-1.5 flex items-start gap-2 text-left transition-colors disabled:cursor-default enabled:hover:bg-primary/5"
                  >
                    <span className="shrink-0 mt-0.5 w-3">{icon}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline gap-1.5 flex-wrap">
                        <span className="font-medium text-foreground">{n.label}</span>
                        <span className="text-muted-foreground font-mono">{n.drawingValue} vs {n.cadValue}</span>
                      </div>
                      {n.status === 'mismatch' && (
                        <p className={`mt-0.5 leading-snug ${n.severity === 'critical' ? 'text-red-400/80' : 'text-amber-400/80'}`}>
                          {n.message}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

      </div>
    </>
  );
}

// ── DesignGuidanceTab ─────────────────────────────────────────────────────────

function DesignGuidanceTab({ fg, plastic, machining }: {
  fg: FeatureGraph | null;
  plastic?: { itemId: string; onSelectHighlight: (node: FeatureNodeV2 | null) => void } | undefined;
  /** A machined part: its checks against the machining reference limits replace the empty placeholder. */
  machining?: { itemId: string; process: DfmProcess; onSelectHighlight: (node: FeatureNodeV2 | null) => void } | undefined;
}) {
  // On a molded part the fixed-threshold warnings the rule-based engine replaced are not shown (an analysis stored before the change still holds them).
  const warnings = (fg?.dfmWarnings ?? []).filter((w) => !plastic || !isSupersededPlasticWarning(w));

  const severityConfig = {
    critical: { icon: <XCircle className="h-4 w-4" />, cls: 'border-red-500/30 bg-red-500/10', labelCls: 'text-red-400 bg-red-500/20', textCls: 'text-red-100', mutedCls: 'text-red-300/70', label: 'CRITICAL' },
    warning:  { icon: <AlertTriangle className="h-4 w-4" />, cls: 'border-amber-500/30 bg-amber-500/10', labelCls: 'text-amber-400 bg-amber-500/20', textCls: 'text-amber-100', mutedCls: 'text-amber-300/70', label: 'WARNING' },
    info: { icon: <Info className="h-4 w-4" />, cls: 'border-primary/30 bg-primary/10', labelCls: 'text-primary bg-primary/20', textCls: 'text-primary', mutedCls: 'text-primary/70', label: 'INFO' },
  };

  if (!fg) {
    return (
      <div className="flex flex-col items-center justify-center h-32 gap-2 text-muted-foreground p-4">
        <AlertCircle className="h-6 w-6 opacity-30" />
        <p className="text-xs text-center">Run Auto-Fill to generate design guidance.</p>
      </div>
    );
  }

  return (
    <div className="p-3 space-y-2">
      {plastic && <PlasticDfmFindings itemId={plastic.itemId} onSelectHighlight={plastic.onSelectHighlight} />}
      {machining && <MachiningDfmFindings itemId={machining.itemId} process={machining.process} features={fg.feature_graph_v2?.features ?? []} onSelectHighlight={machining.onSelectHighlight} />}
      {warnings.length === 0 ? (plastic || machining ? null : (
        <div className="flex flex-col items-center gap-2 py-4 text-muted-foreground">
          <CheckCircle2 className="h-6 w-6 text-success" />
          <p className="text-xs text-center">No DFM warnings — design looks manufacturable.</p>
        </div>
      )) : (
        warnings.map((w) => {
          const cfg = severityConfig[w.severity] ?? severityConfig.info;
          return (
            <div key={w.id} className={`rounded border p-2 space-y-1 ${cfg.cls}`}>
              <div className="flex items-center gap-1.5">
                <span className="text-sm">{cfg.icon}</span>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded uppercase ${cfg.labelCls}`}>
                  {w.category.replace(/_/g, ' ')}
                </span>
              </div>
              <p className={`text-xs leading-snug ${cfg.textCls}`}>{w.message}</p>
              <p className={`text-[11px] ${cfg.mutedCls}`}>→ {w.recommendation}</p>
            </div>
          );
        })
      )}
    </div>
  );
}

// ── DrawingIntelligenceTab ─────────────────────────────────────────────────────

function ConfidenceBadge({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const cls =
    pct >= 80 ? 'bg-primary/15 text-primary border-primary/30' :
    pct >= 50 ? 'bg-primary/15 text-primary border-primary/30' :
    'bg-amber-500/15 text-amber-700 border-amber-500/30';
  return (
    <span className={`text-[9px] font-semibold px-1 py-0.5 rounded border ${cls} tabular-nums`}>
      {pct}%
    </span>
  );
}

function DrawingIntelligenceTab({ item }: { item: BOMItem }) {
  const di = item.drawingIntelligence;
  const { data: reading } = useDrawingReading(item.id);
  // What the AI reading of the drawing states (the New page chat's reading, or a pack's drawing's): shown first, as the fuller read.
  const readingSection = reading ? (
    <Section title={<>Read from the drawing <span className="text-[9px] font-medium px-1 py-0.5 rounded bg-primary/10 text-primary normal-case tracking-normal">AI</span></>}>
      <DrawingReadingSection reading={reading} />
    </Section>
  ) : null;
  const seeReading = (reading?.holes.length ?? 0) > 0 ? 'None in the parsed text: see Read from the drawing' : 'None detected';

  if (!di && readingSection) return <div className="flex flex-col">{readingSection}</div>;
  if (!di) {
    return (
      <div className="flex flex-col items-center justify-center py-8 px-4 gap-2 text-muted-foreground">
        <AlertCircle className="h-8 w-8 opacity-30" />
        <p className="text-xs text-center">Upload a 2D drawing to extract intelligence.</p>
        <p className="text-[10px] text-center opacity-70">Supports PDF, PNG, JPG</p>
      </div>
    );
  }

  const threads = di.threads ?? [];

  return (
    <div>
      <Section title="Material & Finish">
        {item.materialGrade && (
          <div className="flex items-baseline gap-2 py-0.5">
            <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">Material</span>
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-xs font-medium text-right">{item.materialGrade}</span>
              {item.materialConfidence != null && <ConfidenceBadge value={item.materialConfidence} />}
            </div>
          </div>
        )}
        {(() => {
          const diMaterial = (di as any).material as string | undefined;
          const suggestions = suggestMaterialCandidates(diMaterial, item.sheetThicknessMm, item.coating, item.partName, di.drawing_notes);
          if (!suggestions) return null;
          return (
            <div className="py-0.5 space-y-1.5">
              <div className="flex items-baseline gap-2">
                <span className="text-xs text-muted-foreground flex-1">Drawing material</span>
                <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium shrink-0">Not specified</span>
              </div>
              <div className="pl-0.5 space-y-1.5">
                <p className="text-[9px] uppercase tracking-wide text-muted-foreground/60 font-semibold">Likely candidates</p>
                {suggestions.map((s: MaterialSuggestion, i: number) => (
                  <div key={s.name} className="space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-foreground/90 leading-tight">{s.name}</span>
                      <span className={`text-[9px] font-semibold px-1 py-px rounded shrink-0 ${
                        i === 0
                          ? 'bg-primary/15 text-primary dark:text-primary'
                          : 'bg-muted/60 text-muted-foreground'
                      }`}>
                        {i === 0 ? 'Recommended' : 'Alternative'}
                      </span>
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-snug">{s.reason}</p>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}
        <Row label="Coating" value={item.coating ?? 'None specified'} />
        <Row label="Heat Treatment" value={item.heatTreatment ?? 'None specified'} />
        {(item.surfaceFinishRa ?? 0) > 0 && (
          <div className="flex items-baseline gap-2 py-0.5">
            <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">Surface Finish</span>
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-xs font-medium text-right">Ra {item.surfaceFinishRa} µm</span>
              {item.surfaceFinishConfidence != null && <ConfidenceBadge value={item.surfaceFinishConfidence} />}
            </div>
          </div>
        )}
        {item.complexity && (
          <div className="flex items-baseline gap-2 py-0.5">
            <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">Complexity</span>
            <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
              item.complexity === 'complex' ? 'bg-red-500/15 text-red-700' :
              item.complexity === 'medium'  ? 'bg-amber-500/15 text-amber-700' :
              'bg-green-500/15 text-green-700'
            }`}>
              {item.complexity.charAt(0).toUpperCase() + item.complexity.slice(1)}
            </span>
          </div>
        )}
      </Section>

      {readingSection}

      <Section title="Tolerances">
        {di.general_tolerances ? (
          <Row label="General" value={di.general_tolerances} />
        ) : (
          <Row label="General" value="—" />
        )}
        {(item.tightestToleranceMm ?? 0) > 0 && (
          <div className="flex items-baseline gap-2 py-0.5">
            <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">Tightest</span>
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-xs font-medium text-right">±{item.tightestToleranceMm} mm</span>
              {item.toleranceConfidence != null && <ConfidenceBadge value={item.toleranceConfidence} />}
            </div>
          </div>
        )}
      </Section>

      {(() => {
        const hasLowConfidenceThread = threads.some(
          (t) => t.extractionConfidence != null && t.extractionConfidence < 0.85,
        );
        return (
          <Section
            title={
              <>
                {`Threads${threads.length > 0 ? ` (${threads.length})` : ''}`}
                {hasLowConfidenceThread && (
                  <span
                    className="text-[9px] font-medium px-1 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-400 normal-case tracking-normal"
                    title="One or more thread callouts were extracted with low confidence. Verify against the drawing callout table."
                  >
                    <Mark kind="warn" /> Verify
                  </span>
                )}
              </>
            }
          >
            {threads.length === 0 ? (
              <p className="text-[10px] text-muted-foreground py-0.5">{seeReading}</p>
            ) : (
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="text-[10px] text-muted-foreground">
                    <th className="text-left font-medium pb-0.5">Size</th>
                    <th className="text-right font-medium pb-0.5">Pitch</th>
                    <th className="text-right font-medium pb-0.5">Qty</th>
                    <th className="text-right font-medium pb-0.5">Tap Drill</th>
                    <th className="text-right font-medium pb-0.5">Fit</th>
                    <th className="text-right font-medium pb-0.5">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {threads.map((t, i) => {
                    const intel = getThreadIntelligence(t.size, t.pitch);
                    return (
                      <tr key={i} className="border-t border-border/40">
                        <td className="py-0.5 font-medium">{t.size}</td>
                        <td className="py-0.5 text-right tabular-nums text-muted-foreground">{t.pitch}</td>
                        <td className="py-0.5 text-right tabular-nums font-medium">{t.count}</td>
                        <td className="py-0.5 text-right tabular-nums text-primary dark:text-primary font-medium">
                          {intel.tapDrillMm != null ? `Ø${intel.tapDrillMm}` : '—'}
                        </td>
                        <td className="py-0.5 text-right text-[10px] text-muted-foreground">{intel.classFit}</td>
                        <td className="py-0.5 text-right text-[10px] text-muted-foreground/60">
                          {t.extractionSource === 'drawing_ai' ? 'AI' : (t.extractionSource ?? '')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Section>
        );
      })()}

      {(() => {
        const clearanceHoles = (di as any).clearanceHoles as ClearanceHole[] | undefined;
        return (
          <Section title={`Clearance Holes${clearanceHoles?.length ? ` (${clearanceHoles.length})` : ''}`}>
            {!clearanceHoles || clearanceHoles.length === 0 ? (
              <p className="text-[10px] text-muted-foreground py-0.5">{seeReading}</p>
            ) : (
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="text-[10px] text-muted-foreground">
                    <th className="text-left font-medium pb-0.5">Ø (mm)</th>
                    <th className="text-right font-medium pb-0.5">Qty</th>
                    <th className="text-right font-medium pb-0.5">Tolerance</th>
                  </tr>
                </thead>
                <tbody>
                  {clearanceHoles.map((h, i) => (
                    <tr key={i} className="border-t border-border/40">
                      <td className="py-0.5 font-medium tabular-nums">Ø{h.diameterMm}</td>
                      <td className="py-0.5 text-right tabular-nums">{h.count}</td>
                      <td className="py-0.5 text-right tabular-nums text-muted-foreground text-[10px]">
                        {h.tolerancePlus != null
                          ? `+${h.tolerancePlus}/${h.toleranceMinus != null ? `-${h.toleranceMinus}` : '—'}`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        );
      })()}

      <Section title="Drawing Info" defaultOpen={false}>
        {di.drawing_revision && <Row label="Revision" value={di.drawing_revision} />}
        {di.analyzedAt && (
          <Row
            label="Analyzed"
            value={new Date(di.analyzedAt).toLocaleString(undefined, {
              year: 'numeric', month: 'short', day: 'numeric',
              hour: '2-digit', minute: '2-digit',
            })}
          />
        )}
        {(di.drawing_intelligence_confidence ?? 0) > 0 && (
          <div className="flex items-baseline gap-2 py-0.5">
            <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">Extraction confidence</span>
            <ConfidenceBadge value={di.drawing_intelligence_confidence} />
          </div>
        )}
        {di.drawing_notes && (
          <div className="py-0.5">
            <span className="text-[10px] text-muted-foreground block mb-0.5">Notes</span>
            <p className="text-[10px] leading-snug text-foreground/80 whitespace-pre-wrap">{di.drawing_notes}</p>
          </div>
        )}
      </Section>
    </div>
  );
}

// ── InvestmentTab ──────────────────────────────────────────────────────────────
// One-time investment from reference data only (GET /bom-items/:id/nre,
// services/nre.service.ts): NC programming, fixture build and CMM programming,
// each with its source, and every item the reference cannot price listed as
// such. The INR fixture/programming/tooling/gauge tables that used to live here
// ("industry benchmarks") had no source and are gone.

function InvestmentTab({
  item, batchSize, productionLife, factory,
}: {
  item: BOMItem; fg: FeatureGraph | null;
  batchSize: number | undefined; productionLife: number | null; factory: string;
}) {
  const { data: cost } = useCostSummary(item.id, batchSize, factory);
  const { data: nre, isLoading, error } = useNre(item.id, batchSize, factory, productionLife);

  if (isLoading || !cost) {
    return (
      <div className="flex flex-col items-center justify-center h-32 gap-2 text-muted-foreground p-4">
        <Loader2 className="h-5 w-5 animate-spin opacity-40" />
        <p className="text-xs text-center">Loading {factory} investment…</p>
      </div>
    );
  }
  if (error || !nre) {
    return <p className="p-4 text-xs text-red-500">Could not load investment: {String((error as any)?.message ?? 'unknown error')}</p>;
  }
  const symbol = cost.currencySymbol ?? cost.currency ?? '';
  const rate = cost.usdToDisplayRate ?? null;
  const money = (usd: number | null, dec = 0) =>
    usd == null || rate == null ? '—'
      : `${symbol}${(usd * rate).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;

  return (
    <div className="px-4 pb-6">
      <div className="flex items-start justify-between pt-3 pb-2 border-b-2 border-border">
        <div>
          <p className="text-sm font-bold text-foreground">One-time investment (NRE)</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            From reference data only{nre.gaps > 0 ? ` · ${nre.gaps} item${nre.gaps > 1 ? 's' : ''} not priced (no source)` : ''}
          </p>
        </div>
        <p className="text-2xl font-bold tabular-nums leading-tight text-foreground shrink-0 ml-4">{money(nre.totalUsd)}</p>
      </div>
      {nre.items.map((i) => (
        <div key={i.item} className="py-2 border-b border-border/20">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-foreground">{i.item}</span>
            <span className={cn('text-sm tabular-nums shrink-0', i.status === 'gap' && 'text-amber-500')}>
              {i.status === 'gap' ? 'not priced' : money(i.usd)}
            </span>
          </div>
          <div className="text-xs text-muted-foreground mt-0.5">{i.detail}</div>
          <div className="text-[10px] text-muted-foreground/70 mt-0.5">Source: {i.source}</div>
        </div>
      ))}
      <div className="pt-4 pb-1">
        <span className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Amortization</span>
      </div>
      <p className="text-xs text-muted-foreground">{nre.amortization.reason}</p>
      {nre.amortization.perUnitUsd != null && (
        <div className="flex items-baseline justify-between py-2">
          <span className="text-sm text-foreground">NRE per unit</span>
          <span className="text-sm tabular-nums">{money(nre.amortization.perUnitUsd, 2)}</span>
        </div>
      )}
    </div>
  );
}

// ── BlankStockSection ─────────────────────────────────────────────────────────

// The stock forms the reference prices for machining stock (memory/Stock Maching materials: round, hex,
// rectangular and square bar, plate, round tube) plus Billet, a block sawn to the part's own size. Square bar and
// plate sizes come from the reference preferred-size series; round tube needs a bore through the part axis and
// says so when the CAD analysis gives none.
const MACHINING_STOCK_FORM_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'round_bar', label: 'Round Bar' },
  { value: 'hex_bar', label: 'Hex Bar' },
  { value: 'rectangular_bar', label: 'Rectangular Bar' },
  { value: 'square_bar', label: 'Square Bar' },
  { value: 'plate', label: 'Plate' },
  { value: 'round_tube', label: 'Round Tube' },
  { value: 'billet', label: 'Billet' },
];

// Module-level (not BlankStockSection-local) so the Apply-scenario
// confirmation dialog can label a blank's form the same way the Blank
// Stock panel itself does, without a second, divergent label map.
const BLANK_STOCK_FORM_LABELS: Record<string, string> = {
  sheet: 'Sheet', round_bar: 'Round Bar', hex_bar: 'Hex Bar',
  rectangular_bar: 'Rect Bar', square_bar: 'Square Bar', plate: 'Plate', round_tube: 'Round Tube', billet: 'Billet',
  extrusion: 'Extrusion', casting: 'Casting', granules: 'Granules', near_net_blank: 'Near-Net Blank', forging: 'Forging',
};

// Cavities per mold or die (injection molding, die casting): the reference
// layouts (layoutNumCav) are the only choices, from the cost summary itself.
// Unset: a die takes the reference defaultNumCavities; a mold takes the layout
// with the lowest cost per part (piece cost plus the mold over annual volume x
// production life), each priced on the press that holds it, listed here. The
// engine checks the choice against the machine (clamp, shot, tie bars) and
// says so on its line when it does not fit.
const CAVITY_BASIS: Record<string, string> = {
  user: 'set here', default: 'reference default', large_part: 'one: part above largePartThreshold',
  lowest_cost: 'lowest cost per part',
};
function MoldCavitiesSection({
  cav: im, lineLabel, override, onChange, automatic = false, money,
}: {
  cav: Pick<InjectionMoldingBreakdown, 'cavityCount' | 'cavityLayouts' | 'defaultCavityCount' | 'cavityOptions' | 'cavityNote'> & { cavityConstrainedBy: string };
  lineLabel: string;
  override: number | null;
  onChange: (v: number | null) => void;
  /** Unset is the lowest-cost layout (a mold), not the reference default (a die). */
  automatic?: boolean;
  /** A USD amount in the display currency. */
  money?: (usd: number) => string;
}) {
  const layouts = im.cavityLayouts ?? [];
  const options = im.cavityOptions ?? [];
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 py-0.5">
        <span className="text-xs text-muted-foreground w-20 shrink-0">Cavities</span>
        <select
          className={`${SCENARIO_FIELD_CLASS} flex-1 cursor-pointer`}
          value={override ?? ''}
          onChange={(e) => { onChange(e.target.value === '' ? null : Number(e.target.value)); }}
        >
          <option value="">{automatic ? 'Automatic: lowest cost per part' : `Reference default${im.defaultCavityCount != null ? ` (${im.defaultCavityCount})` : ''}`}</option>
          {layouts.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      <Row label="Costed at" value={`${im.cavityCount} cavit${im.cavityCount === 1 ? 'y' : 'ies'} · ${CAVITY_BASIS[im.cavityConstrainedBy] ?? `not verified (see ${lineLabel})`}`} />
      {im.cavityNote && <p className="text-[10px] text-muted-foreground leading-snug">{im.cavityNote}</p>}
      {options.length > 0 && money && (
        <div className="pt-1">
          <p className="text-[10px] text-muted-foreground pb-0.5">Layouts compared: piece + mold, per part</p>
          <ul className="space-y-0.5">
            {options.map((o) => (
              <li key={o.cavityCount} className={`flex items-baseline justify-between gap-2 text-xs ${o.chosen ? 'font-medium text-foreground' : 'text-muted-foreground'}`}>
                <span className="truncate" title={o.machineName ?? undefined}>
                  {o.cavityCount} cav · {o.machineName ?? 'press'} ({Math.round(o.clampMachineT)} t)
                </span>
                <span className="tabular-nums shrink-0" title={`piece ${money(o.pieceCostUsd)} + mold ${o.moldCostPerPartUsd != null ? money(o.moldCostPerPartUsd) : 'not priced'}`}>
                  {money(o.costPerPartUsd)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// The checks a molded part is quoted with only when asked for (user decision 2026-11-25): the insert pull test (insert-molded parts) and the
// weight check. Each is the scenario override the engine reads (moldingInsertPullTest, moldingWeightCheck); off, the key is cleared.
function MoldingSecondaryChecks({ insertMolded, overrides, onChange }: {
  insertMolded: boolean;
  overrides: Record<string, unknown> | null | undefined;
  onChange: (patch: Record<string, true | null>) => void;
}) {
  const checks = [
    ...(insertMolded ? [{ key: 'moldingInsertPullTest', label: 'Insert pull test', hint: 'Sampled inserts pulled to failure each batch' }] : []),
    { key: 'moldingWeightCheck', label: 'Weight check', hint: 'One part weighed every sampling interval' },
  ];
  return (
    <div className="space-y-1">
      {checks.map((c) => (
        <label key={c.key} title={c.hint} className="flex items-center gap-2 py-0.5 cursor-pointer">
          <Checkbox
            checked={overrides?.[c.key] === true}
            onCheckedChange={(v) => { onChange({ [c.key]: v === true ? true : null }); }}
          />
          <span className="text-xs text-foreground whitespace-nowrap">{c.label}</span>
        </label>
      ))}
      <p className="text-[10px] text-muted-foreground">Off: not in the quote. Drying and slide movement are costed in the molding line.</p>
    </div>
  );
}

// The tools the costed route needs (the die and the GDC coreboxes), from the
// cost summary. Kept out of the piece cost like every tooling result: shown
// here with their amortised per-part share, and as investment in Invest (NRE).
function RouteTooling({ itemId, cost, currencySymbol, conversionRate }: { itemId: string; cost: CostSummaryDto; currencySymbol: string; conversionRate: number }) {
  const die = cost.dieTooling;
  const boxes = cost.coreboxTooling;
  const mold = cost.tooling;
  const pattern = cost.patternTooling;
  const forgingDies = cost.forgingDies;
  const fai = cost.firstArticleInspection;
  if (!die && !boxes && !mold && !pattern && !forgingDies && !fai) return null;
  const money = (usd: number | null | undefined, d = 2) =>
    usd == null ? 'not priced' : `${currencySymbol}${(usd * conversionRate).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d })}`;
  const perPart = (usd: number | null | undefined) => (usd == null ? 'not amortised' : `${money(usd, 4)}/part`);
  return (
    <div className="space-y-2 py-1">
      <p className="text-[10px] text-muted-foreground">Route tooling: kept out of the piece cost; the investment is listed in Invest (NRE).</p>
      {mold && (
        <details className="rounded border border-border px-3 py-2">
          <summary className="cursor-pointer flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">Injection mold ({mold.moldClass.replace('Class', 'SPI Class ')}){mold.moldsRequired != null ? ` × ${mold.moldsRequired}` : ''}</span>
            <span className="tabular-nums">{money(mold.moldCostUsd, 2)} · {perPart(mold.moldCostPerPartUsd)}</span>
          </summary>
          {mold.calculationTrace && (
            <div className="mt-2">
              <CycleCalculator
                trace={mold.calculationTrace}
                bomItemId={itemId}
                calculator={mold.calculatorName ?? null}
                result="Tooling Cost Per Part"
                first={['Mold Base Steel Cost', 'Cavity Machining Cost', 'Polish Cost', 'Ejector System Cost', 'Sprue and Locating Ring Cost', 'Tryout Cost', 'Side Action Cost', 'Side Action Steel Cost', 'Side Action Machining Cost', 'Side Action CMM Cost', 'Heat Treatment Cost', 'Cooling Cost', 'Rib Insert Cost', 'EDM Cost', 'Hot Drop Cost', 'Purchased Components Cost', 'Design Cost', 'Machining Cost', 'Assembly Cost', 'Mold Cost', 'Molds Required', 'Tooling Investment']}
              />
            </div>
          )}
        </details>
      )}
      {die && (
        <details className="rounded border border-border px-3 py-2">
          <summary className="cursor-pointer flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">Die casting die{die.ok && die.diesRequired != null ? ` × ${die.diesRequired}` : ''}</span>
            <span className="tabular-nums">{die.ok ? `${money(die.totalToolingUsd ?? die.dieCostUsd, 0)} · ${perPart(die.perPartUsd)}` : 'gap'}</span>
          </summary>
          <div className="mt-2"><DieToolingSection tooling={die} /></div>
        </details>
      )}
      {fai && (
        <div className="rounded border border-border px-3 py-2">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">First article inspection{fai.machineName ? ` (${fai.machineName})` : ''}</span>
            <span className="tabular-nums">{fai.costUsd != null ? `${money(fai.costUsd, 2)} · ${perPart(fai.perPartUsd)}` : 'not priced'}</span>
          </div>
          <p className="mt-1 text-[10px] text-muted-foreground">One-off per part number. {fai.detail}</p>
        </div>
      )}
      {forgingDies && (
        <div className="rounded border border-border px-3 py-2">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">Forging dies × {forgingDies.sets}</span>
            <span className="tabular-nums">{money(forgingDies.costUsd, 0)} · {perPart(forgingDies.perPartUsd)}</span>
          </div>
          <p className="mt-1 text-[10px] text-muted-foreground">{forgingDies.detail}</p>
        </div>
      )}
      {pattern && (
        <div className="rounded border border-border px-3 py-2">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">Wax pattern die × {pattern.tools}</span>
            <span className="tabular-nums">{money(pattern.costUsd, 0)} · {perPart(pattern.perPartUsd)}</span>
          </div>
        </div>
      )}
      {boxes && (
        <div className="rounded border border-border px-3 py-2">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">Coreboxes × {boxes.boxes}</span>
            <span className="tabular-nums">{money(boxes.costUsd, 0)} · {perPart(boxes.perPartUsd)}</span>
          </div>
          <p className="text-[10px] text-muted-foreground mt-1">{boxes.detail}</p>
          <div className="mt-1"><SandCalculatorRuns bomItemId={itemId} runs={splitSandRuns(cost.calculatorRuns).tooling} /></div>
        </div>
      )}
    </div>
  );
}

// The die-casting die (die-tooling.ts), amortised over its life. USD, kept
// separate from the piece cost like the injection-molding tooling; every
// figure and its formula come from the cost summary trace.
function DieToolingSection({ tooling: t }: { tooling: DieToolingDto }) {
  const usd = (v: number | null, d = 0) => (v == null ? 'not priced' : `$${v.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d })}`);
  if (!t.ok) return <p className="text-xs text-destructive">{t.reason}</p>;
  return (
    <div className="space-y-1">
      <Row label="Per part" value={t.perPartUsd != null ? `$${t.perPartUsd.toFixed(4)}` : 'not amortised'} />
      <Row label="Dies" value={t.diesRequired != null ? `${t.diesRequired} × ${t.shotsPerDie != null ? t.shotsPerDie.toLocaleString() : '?'} shots` : '—'} />
      <Row label="One die" value={usd(t.dieCostUsd)} />
      <Row label="Die size" value={t.dieSizeMm ? `${t.dieSizeMm.join(' × ')} mm · ${t.pressForceKn != null ? `${t.pressForceKn} kN press` : 'gravity die'}` : '—'} />
      <Row label="H13 steel" value={`${t.steelKg?.toFixed(1) ?? '—'} kg · ${usd(t.steelUsd)}`} />
      <Row label="Hours" value={`design ${t.designHr ?? '—'} · machining ${t.machiningHr ?? '—'} · assembly ${t.assemblyHr ?? '—'}`} />
      <Row label="Complexity" value={`${t.complexity} (${t.featureCount} features)`} />
      <details className="text-[10px] text-muted-foreground">
        <summary className="cursor-pointer">How it is calculated</summary>
        {t.trace.map((s) => <div key={s.label}><span className="font-medium">{s.label}:</span> {s.value}</div>)}
      </details>
    </div>
  );
}

function BlankStockSection({
  blank, currencySymbol, stockFormOverride, onStockFormChange,
}: {
  blank: BlankSpecDto;
  currencySymbol: string;
  stockFormOverride: string | null;
  onStockFormChange: (v: string | null) => void;
}) {
  const label = BLANK_STOCK_FORM_LABELS[blank.form] ?? blank.form;
  // The dropdown only applies to machining stock forms — a sheet-metal
  // ('sheet') or injection-molding ('granules') blank has no bar/billet
  // choice to make, so showing it there would be a dead control.
  const isMachiningForm = MACHINING_STOCK_FORM_OPTIONS.some((o) => o.value === blank.form);
  return (
    <div className="space-y-1">
      {isMachiningForm && (
        <div className="flex items-center gap-2 py-0.5">
          <span className="text-xs text-muted-foreground w-20 shrink-0">Stock Form</span>
          <select
            className={`${SCENARIO_FIELD_CLASS} flex-1 cursor-pointer`}
            value={stockFormOverride ?? ''}
            onChange={(e) => { onStockFormChange(e.target.value === '' ? null : e.target.value); }}
          >
            <option value="">Let EMITHRAN Decide</option>
            {MACHINING_STOCK_FORM_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
      )}
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium font-mono">{blank.sizeLabel}</span>
        <span className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted/40 text-muted-foreground">{label}</span>
      </div>
      <Row label={blank.form === 'forging' ? 'Input weight' : 'Gross weight'} value={`${blank.grossWeightKg.toFixed(3)} kg`} />
      {blank.forgedWeightKg != null && blank.grossWeightKg > 0 && (
        <Row label="Forged weight" value={`${blank.forgedWeightKg.toFixed(3)} kg · ${((100 * blank.forgedWeightKg) / blank.grossWeightKg).toFixed(1)}% yield`} />
      )}
      <Row label={blank.form === 'forging' ? 'Finished weight' : 'Net weight'} value={`${blank.netWeightKg.toFixed(3)} kg`} />
      <div className="flex items-center gap-2 py-0.5">
        <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">Utilization</span>
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="w-16 h-1.5 rounded-full bg-muted overflow-hidden">
            <div
              className={`h-full rounded-full ${blank.utilizationPct >= 75 ? 'bg-emerald-500' : blank.utilizationPct >= 50 ? 'bg-amber-500' : 'bg-red-500'}`}
              style={{ width: `${Math.min(100, blank.utilizationPct)}%` }}
            />
          </div>
          <span className="text-xs text-right tabular-nums">{blank.utilizationPct.toFixed(1)}%</span>
        </div>
      </div>
      {blank.wasteKg > 0 && (
        <Row label={blank.form === 'forging' ? 'Scrap (flash, bar ends, chips)' : 'Chipscrap'} value={`${blank.wasteKg.toFixed(3)} kg · ${currencySymbol}${blank.wasteCost.toFixed(0)}`} />
      )}
      {blank.stockFormOverrideNote && (
        <p className="text-[10px] text-amber-600 dark:text-amber-500 leading-tight pt-0.5">{blank.stockFormOverrideNote}</p>
      )}
    </div>
  );
}

// ── AnalysisTabsPanel (Right) ──────────────────────────────────────────────────

function AnalysisTabsPanel({
  projectId,
  item, fg, batchSize, productionLife, factory, selectedMachiningFeatureKey, onMachiningFeatureSelect,
  file3dUrl, onFile3dUrlExpired, activeTab, onTabChange, treeProcessNames,
  onSelectHighlight, onShowEvidence, activeEvidenceLabel, addProcessRequest, onToolpath,
}: {
  addProcessRequest?: AddProcessRequest | null;
  /** Draws a program's toolpath on the 3D model, or nothing. */
  onToolpath?: (overlay: ToolpathOverlay | null) => void;
  projectId: string;
  item: BOMItem; fg: FeatureGraph | null;
  batchSize: number | undefined; productionLife: number | null; factory: string;
  selectedMachiningFeatureKey?: string | null;
  onMachiningFeatureSelect?: (key: string | null) => void;
  file3dUrl?: string | null;
  /** The signed URL of the model stopped working (they last an hour): ask for a new one. */
  onFile3dUrlExpired?: () => void;
  activeTab: RightTabKey;
  onTabChange: (tab: RightTabKey) => void;
  treeProcessNames: string[];
  onSelectHighlight?: (node: FeatureNodeV2 | null) => void;
  onShowEvidence?: (evidence: CadEvidence | null) => void;
  activeEvidenceLabel?: string | null;
}) {
  // A part with only a drawing has no model to program from: the CAM tab is its Drawing tab, which also holds its design guidance and
  // validation, so it has no Validation tab.
  const drawingOnly = !item.file3dPath && !item.fileStepPath && !!item.file2dPath;
  const tab = rightTabOfPart(activeTab, drawingOnly);
  const setTab = onTabChange;
  // Same fix as SustainabilityTab — omitting location silently defaulted to
  // 'USA' (useCostSummary's own fallback), running a second, wasted full
  // cost computation on every load/Apply regardless of the real Digital
  // Factory. `factory` is already a real prop on this component.
  const { data: summaryForPartTab, isPending: summaryPending } = useCostSummary(item.id, batchSize, factory);
  // What this part is actually being priced at, read back from the engine.
  // Panels below that need a definite quantity (an RFQ volume) get this rather
  // than a number this component chose.
  const effBatchSize = batchSize ?? summaryForPartTab?.resolvedInputs.batchSize ?? null;
  // The design guidance panels, then the validation checks (cost, DFM, drawing against CAD) under them.
  const guidance = (
    <>
      <PartDesignGuidance
        itemId={item.id}
        features={fg?.feature_graph_v2?.features ?? []}
        operations={operationCosts(summaryForPartTab?.processLines ?? []).map((o) => ({ operation: o.operation, process: o.process, timeSec: o.timeSec, count: o.count }))}
        onSelectHighlight={onSelectHighlight}
      />
      <section aria-label="Validation" className="border-t border-border">
        <h2 className="px-3 pt-3 text-xs font-semibold tracking-wide">Validation</h2>
        <ValidationTab fg={fg} item={item} file3dUrl={file3dUrl ?? null} onFile3dUrlExpired={onFile3dUrlExpired}
          batchSize={batchSize} factory={factory} onSelectHighlight={onSelectHighlight} />
      </section>
    </>
  );

  return (
    <RightTabs value={tab} onChange={setTab}
      tabs={rightTabsOfPart(SHOWN_RIGHT_TABS, drawingOnly).map((shown) => ({ key: shown.key, label: rightTabLabel(shown, drawingOnly) }))}>
        {tab === 'part_summary' && (
          <PartSummaryTab itemId={item.id} uncostedOperations={summaryForPartTab?.uncostedOperations ?? []} />
        )}

        {tab === 'design_guidance' && guidance}

        {tab === 'cost' && (
          <CostSummaryTab item={item} batchSize={batchSize} factory={factory} fg={fg} onShowEvidence={onShowEvidence} activeEvidenceLabel={activeEvidenceLabel} addProcessRequest={addProcessRequest} />
        )}


        {tab === 'sustainability' && (
          <SustainabilityTab item={item} batchSize={batchSize} factory={factory} />
        )}

        {tab === 'detail' && (
          <PartDetailTab
            item={item}
            batchSize={batchSize}
            factory={factory}
            selectedMachiningFeatureKey={selectedMachiningFeatureKey ?? null}
            {...(onMachiningFeatureSelect ? { onMachiningFeatureSelect } : {})}
          />
        )}

        {/* CAM: the part's toolpaths generated from its own 3D model (and any uploaded NC program), each timed as the machine runs it,
            with the first setup played on the model. Changes no cost. A part with only a drawing shows what the drawing gives instead. */}
        {tab === 'cam' && (
          drawingOnly ? (
            <>
              <DrawingPartPanel itemId={item.id} lines={summaryForPartTab?.processLines ?? []} timing={summaryPending}
                measure={item.itemType === 'child_part' ? item.featureGraph?.summary?.drawingMeasure : undefined}
                densityKgM3={summaryForPartTab?.blankSpec?.densityKgM3 ?? null} materialName={item.materialGrade ?? item.material ?? null}
                enteredWeightKg={Number(item.scenarioOverrides?.['finishedWeightKg']) > 0 ? Number(item.scenarioOverrides?.['finishedWeightKg']) : null} />
              <div className="border-t border-border">{guidance}</div>
            </>
          ) : ['milled', 'turned', 'mill_turn', 'forged'].includes(summaryForPartTab?.family ?? item.familyClassification ?? '') ? (
            <div className="p-3">
              <NcProgramsSection itemId={item.id} onToolpath={onToolpath} autoGenerate
                routeSetups={fmtSetups(summaryForPartTab?.setupCount, summaryForPartTab?.setupsByMachine)}
                routeMachines={summaryForPartTab?.setupsByMachine ?? null}
                setupPlan={camPlanOf(summaryForPartTab?.setupsByMachine)}
                partSetupS={partSetupSeconds(summaryForPartTab?.processLines)} />
            </div>
          ) : (
            <p className="p-3 text-xs text-muted-foreground">CAM toolpaths are for machined parts: this part&apos;s process is not machining.</p>
          )
        )}

        {tab === 'investment' && (
          <InvestmentTab
            item={item}
            fg={fg}
            batchSize={batchSize}
            productionLife={productionLife}
            factory={factory}
          />
        )}

        {VENDORS_TAB_SHOWN && tab === 'vendor_network' && (
          effBatchSize === null ? <ScenarioInputsPending /> :
          <VendorNetworkPanel
            projectId={projectId}
            itemId={item.id}
            itemName={item.name ?? 'Part'}
            batchSize={effBatchSize}
            processNames={treeProcessNames}
            {...(item?.materialGrade ? { material: item.materialGrade } : {})}
          />
        )}

    </RightTabs>
  );
}

// ── ProcessTreePanel ───────────────────────────────────────────────────────────

function ProcessTreePanel({
  item, fg, tree, expanded, selectedId, pickedIds, onToggle, onSelect, factory, maximized, onMaximize,
}: {
  item: BOMItem; fg: FeatureGraph | null; tree: ProcessTreeNode;
  expanded: Set<string>; selectedId: string | null; pickedIds?: ReadonlySet<string> | undefined;
  onToggle: (id: string) => void; onSelect: (node: ProcessTreeNode, pick?: { additive: boolean }) => void;
  factory: string; maximized: PanelId | null; onMaximize: (id: PanelId | null) => void;
}) {
  const family = resolveDisplayFamily(item, fg);
  const groupLabel = resolveProcessGroupLabel(item, family);
  const UNSPEC_MAT = new Set(['Unknown', 'Not specified', 'Not Specified', 'None', '']);
  const diMat = item.drawingIntelligence?.material;
  const material =
    item.materialGrade ??
    item.material ??
    (diMat && !UNSPEC_MAT.has(diMat.trim()) ? `${diMat} [DRAWING]` : null) ??
    '—';

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <PanelHeader title="Manufacturing Process" panelId="process" maximized={maximized} onMaximize={onMaximize}>
        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground overflow-hidden">
          <span className="hover:text-foreground cursor-pointer shrink-0">Edit ▾</span>
          <span className="hover:text-foreground cursor-pointer shrink-0">View ▾</span>
          <span className="text-border shrink-0">│</span>
          <span className="truncate">Primary: {groupLabel} │ Material: {material} ({factory})</span>
        </div>
      </PanelHeader>

      <div className="flex-1 overflow-auto min-h-0">
        <table className="w-full text-xs border-collapse table-fixed">
          <colgroup>
            <col style={{ width: '20px' }} />
            <col />
            <col style={{ width: '112px' }} />
            <col style={{ width: '160px' }} />
          </colgroup>
          <thead className="sticky top-0 bg-muted/70 z-10">
            <tr>
              <th className="px-2 py-1.5 border-b" />
              <th className="text-left px-2 py-1.5 border-b font-semibold text-muted-foreground text-[11px]">Process Step</th>
              <th className="text-left px-2 py-1.5 border-b font-semibold text-muted-foreground text-[11px]">Digital Factory</th>
              <th className="text-left px-2 py-1.5 border-b font-semibold text-muted-foreground text-[11px]">Machine</th>
            </tr>
          </thead>
          <tbody>
            <TreeRow node={tree} depth={0} expanded={expanded} selectedId={selectedId} pickedIds={pickedIds}
              onToggle={onToggle} onSelect={onSelect} factory={factory} />
          </tbody>
        </table>
        {!fg && (
          <p className="text-xs text-muted-foreground text-center py-4 px-3">
            Run Auto-Fill to populate the manufacturing process tree.
          </p>
        )}
      </div>
    </div>
  );
}

// ── FeatureMetadata ────────────────────────────────────────────────────────────

// ── FeatureDetailPanel ─────────────────────────────────────────────────────────

function FeatureDetailPanel({ metadata }: { metadata: FeatureMetadata | null }) {
  if (!metadata) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-muted-foreground p-4 text-center">
        Click a feature in the tree to inspect it
      </div>
    );
  }

  return (
    <div className="p-4 space-y-5 overflow-y-auto h-full">
      <div>
        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">{metadata.label}</p>
        <p className="text-base font-semibold">{metadata.headline}</p>
        <p className="text-sm text-muted-foreground mt-0.5">{metadata.process}</p>
      </div>

      <section>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
          {metadata.dimensions.map(({ label, value }) => (
            <Fragment key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-xs font-medium tabular-nums">{value}</dd>
            </Fragment>
          ))}
        </dl>
      </section>

      {/* Feature Graph v2: per-instance occurrence data */}
      {metadata.v2Feature && (
        <section>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1.5">Occurrences</p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            <dt className="text-xs text-muted-foreground">Count</dt>
            <dd className="text-xs font-medium tabular-nums">
              {metadata.v2Feature.occurrences.length} instances · centroid data available
            </dd>
            {metadata.v2Feature.bbox_centered && (
              <>
                <dt className="text-xs text-muted-foreground">Spread X</dt>
                <dd className="text-xs font-medium tabular-nums">
                  {fmt(metadata.v2Feature.bbox_centered.x_min, 1)} → {fmt(metadata.v2Feature.bbox_centered.x_max, 1)} mm
                  <span className="text-muted-foreground ml-1">
                    ({fmt(metadata.v2Feature.bbox_centered.x_max - metadata.v2Feature.bbox_centered.x_min, 1)} mm range)
                  </span>
                </dd>
                <dt className="text-xs text-muted-foreground">Spread Y</dt>
                <dd className="text-xs font-medium tabular-nums">
                  {fmt(metadata.v2Feature.bbox_centered.y_min, 1)} → {fmt(metadata.v2Feature.bbox_centered.y_max, 1)} mm
                  <span className="text-muted-foreground ml-1">
                    ({fmt(metadata.v2Feature.bbox_centered.y_max - metadata.v2Feature.bbox_centered.y_min, 1)} mm range)
                  </span>
                </dd>
              </>
            )}
          </dl>
        </section>
      )}

      {/* Legacy location fallback — shown only when Feature Graph v2 is not yet available */}
      {!metadata.v2Feature && metadata.location && (
        <section>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1.5">Location</p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            <dt className="text-xs text-muted-foreground">Region</dt>
            <dd className="text-xs font-medium">{metadata.location.manufacturing_region}</dd>
            <dt className="text-xs text-muted-foreground">Face Type</dt>
            <dd className="text-xs font-medium capitalize">{metadata.location.face_type}</dd>
            <dt className="text-xs text-muted-foreground">Occurrences</dt>
            <dd className="text-xs font-medium tabular-nums">{metadata.dimensions.find(d => d.label === 'Count')?.value}</dd>
            <dt className="text-xs text-muted-foreground">Bounding Region</dt>
            <dd className="text-xs font-medium tabular-nums">
              X {metadata.location.bbox.x_min}–{metadata.location.bbox.x_max} mm
            </dd>
            <dt className="text-xs text-muted-foreground" />
            <dd className="text-xs font-medium tabular-nums">
              Y {metadata.location.bbox.y_min}–{metadata.location.bbox.y_max} mm
            </dd>
          </dl>
        </section>
      )}

      <section>
        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1.5">Why This Matters</p>
        <p className="text-sm text-foreground/80 leading-relaxed">{metadata.whyItMatters}</p>
      </section>

      {metadata.risks.length > 0 && (
        <section>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1.5">Manufacturing Risks</p>
          <ul className="space-y-0.5">
            {metadata.risks.map((r) => (
              <li key={r} className="flex items-center gap-2 text-sm text-foreground/80">
                <span className="w-1 h-1 rounded-full bg-foreground/40 shrink-0" />
                {r}
              </li>
            ))}
          </ul>
        </section>
      )}

      {metadata.dfmWarnings.length > 0 && (
        <section>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1.5">Related DFM Issues</p>
          <div className="space-y-1.5">
            {metadata.dfmWarnings.map((w, i) => (
              <div key={i} className={`text-xs px-2 py-2 rounded space-y-0.5 ${severityClass(w.severity)}`}>
                <p className="font-medium capitalize">{w.category.replace(/_/g, ' ')}</p>
                <p className="opacity-90">{w.message}</p>
                {w.recommendation && <p className="opacity-70">→ {w.recommendation}</p>}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ── GeometricCostDriversPanel ──────────────────────────────────────────────────


/** What the driver is worth: the cost engine run again with only this driver moved one step. Zero is shown as zero: the cost model does not read that driver. */
function DriverImpactLine({ impact, currencySymbol }: { impact: DriverImpact | undefined; currencySymbol: string }) {
  if (!impact) return null;
  const moved = impact.lines.length > 0;
  return (
    <div className="mt-0.5 text-[9px] leading-tight text-muted-foreground" title="The cost engine run again on this part with only this driver changed by the step shown; amounts are per part">
      <span className="font-medium text-foreground">{impact.step}</span>
      {' → '}
      {moved
        ? <>
            <span className="font-medium text-foreground tabular-nums">{money(impact.deltaPerPart, currencySymbol)}</span>/part
            {' ('}{impact.lines.map((l) => `${l.line} ${money(l.deltaPerPart, currencySymbol)}`).join(', ')}{')'}
          </>
        : 'no change in price'}
    </div>
  );
}

const COST_DRIVER_USE_LABEL = { priced: 'Priced', not_priced: 'Needed, not priced yet', dfm: 'Finding only' } as const;
const COST_DRIVER_USE_CLASS = {
  priced: 'text-emerald-600 dark:text-emerald-400',
  not_priced: 'text-amber-600 dark:text-amber-400',
  dfm: 'text-muted-foreground',
} as const;

/** A molded part's cost drivers, by section: each value as the CAD analysis measured it, and what the cost model does with it. */
function PlasticCostDriverList({ drivers, impacts, currencySymbol }: { drivers: CostDriver[]; impacts: DriverImpact[]; currencySymbol: string }) {
  const impactOf = new Map(impacts.map((d) => [d.driver, d]));
  const groups = new Map<string, CostDriver[]>();
  for (const d of drivers) groups.set(d.group!, [...(groups.get(d.group!) ?? []), d]);
  return (
    <>
      {[...groups.entries()].map(([group, rows]) => (
        <div key={group}>
          <div className="px-3 pt-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{group}</div>
          {rows.map((cd) => (
            <div key={cd.name} className="px-3 py-1" title={cd.feeds}>
              <div className="flex items-baseline gap-2">
                <span className="text-[10px] text-muted-foreground flex-1 truncate">{cd.name}</span>
                <span className="text-xs font-medium tabular-nums">{fmt(cd.value, cd.value < 10 && !Number.isInteger(cd.value) ? 2 : 0)} {cd.unit}</span>
              </div>
              <div className="flex gap-2 text-[9px] leading-tight">
                <span className={`shrink-0 font-medium ${cd.use ? COST_DRIVER_USE_CLASS[cd.use] : ''}`}>{cd.use ? COST_DRIVER_USE_LABEL[cd.use] : ''}</span>
                <span className="text-muted-foreground">{cd.feeds}</span>
              </div>
              <DriverImpactLine impact={impactOf.get(cd.name)} currencySymbol={currencySymbol} />
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

function GeometricCostDriversPanel({
  tree, summary, fg, selectedId, onSelect, maximized, onMaximize,
  selectedHoleGroup, selectedBend, dfmWarnings, item, onSelectHighlight, driverImpacts, currencySymbol, processLines, picks, pmiRecords,
}: {
  /**
   * What is selected on the model with no tree row of its own to show it (several things picked together, or a face in no feature):
   * the Selected tab shows these, feature instances and loose faces alike.
   */
  picks?: readonly ModelPick[] | undefined;
  pmiRecords?: readonly ReviewablePmiRecord[] | undefined;
  tree: ProcessTreeNode;
  summary: FeatureGraphSummary;
  fg: FeatureGraph | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  maximized: PanelId | null;
  onMaximize: (id: PanelId | null) => void;
  selectedHoleGroup: HoleGroup | null;
  selectedBend: FeatureNodeV2 | null;
  dfmWarnings: DFMWarning[];
  item: BOMItem;
  onSelectHighlight: (node: FeatureNodeV2 | null) => void;
  driverImpacts?: DriverImpact[] | undefined;
  currencySymbol?: string | undefined;
  processLines?: readonly PricedLine[] | undefined;
}) {
  type GCDTab = 'geo' | 'cost' | 'props' | 'detail' | 'design';
  const [tab, setTab] = useState<GCDTab>('geo');
  const family = item.familyClassification ?? fg?.classification?.family ?? '';
  const isIM = family === 'plastic_molded';
  // Same real field derivation already proven working elsewhere on this page
  // (the Part/Complexity summary card, ~line 7430) — reused here for the
  // Geometry tab, not reinvented. Injection-molded parts have none of the
  // Sheet Metal fields that tab otherwise renders (sheetThicknessMm/
  // holeCount/bendCount/cutLengthMm/flatPatternAreaMm2 are all real null/0
  // for this family — confirmed live, 2026-09-10), so the tab rendered
  // empty for an IM part even though the CAD engine already computes real
  // IM feature data.
  const imGeo = useMemo(() => {
    const imS = (fg?.summary as any) ?? {};
    const wallNominalMm: number | null = imS.wallThicknessNominalMm || null;
    const wallMinMm: number | null = imS.wallThicknessMinMm || null;
    const wallMaxMm: number | null = imS.wallThicknessMaxMm || null;
    const ribCount: number = imS.ribCount ?? imS.ribCountProxy ?? 0;
    const throughHoleCount: number = imS.throughHoleCount ?? 0;
    const blindFeatureCount: number = imS.blindFeatureCount ?? 0;
    const undercutFaceCount: number = imS.undercutFaceCount ?? 0;
    const undraftedFaceCount: number = imS.undraftedFaceCount ?? 0;
    const insertCandidateCount: number = imS.insertCandidateCount ?? 0;
    const partingComplexity: number | null = imS.partingComplexity ?? null;
    const avgDraftDeg: number | null = imS.avgDraftAngleDeg ?? null;
    const hasData =
      !!wallNominalMm || ribCount > 0 || throughHoleCount > 0 || blindFeatureCount > 0 ||
      undercutFaceCount > 0 || undraftedFaceCount > 0 || insertCandidateCount > 0 || partingComplexity != null;
    // The recognised features, and what the engine did not assess (their absence from the tree is not "none found").
    const plasticGraph = isPlasticGraph(imS.plasticFeatureGraph) ? imS.plasticFeatureGraph : null;
    return {
      wallNominalMm, wallMinMm, wallMaxMm, ribCount, throughHoleCount, blindFeatureCount,
      undercutFaceCount, undraftedFaceCount, insertCandidateCount, partingComplexity, avgDraftDeg, hasData, plasticGraph,
    };
  }, [fg?.summary]);
  const leaves = collectLeaves(tree);
  const selected = selectedId ? findNode(tree, selectedId) : null;
  const typedCostDrivers = fg?.summary?.costDrivers ?? [];
  // A machined part's cost drivers are read from its features, not from the summary's short list.
  const machiningFeatures = isMachiningTreeFamily(family) ? fg?.feature_graph_v2?.features ?? [] : [];
  // A machined or cast part's geometry is its analysed features (feature_graph_v2), every type of them; sheet metal and molded parts have their own rows below.
  const geometryGroups = useMemo(
    () => (isIM || family === 'sheet_metal' ? [] : geometryFeatureGroups(fg?.feature_graph_v2?.features ?? [])),
    [isIM, family, fg?.feature_graph_v2?.features],
  );
  const isFeatureSelected = !!(selectedHoleGroup || selectedBend);

  // Look up per-instance occurrence data from Feature Graph v2 for the selected feature.
  // Matched by diameter (holes) or radius (bends) — the same grouping key as the CAD engine.
  const selectedV2Feature = useMemo(() => {
    const v2Features = fg?.feature_graph_v2?.features;
    if (!v2Features) return undefined;
    if (selectedHoleGroup) {
      return v2Features.find((f) => isPlainHole(f) && f.diameter_mm === selectedHoleGroup.diameter_mm);
    }
    if (selectedBend) {
      return selectedBend;
    }
    return undefined;
  }, [fg, selectedHoleGroup, selectedBend]);

  const featureMetadata = useMemo(
    () => buildFeatureMetadata(selectedHoleGroup, selectedBend, dfmWarnings, selectedV2Feature),
    [selectedHoleGroup, selectedBend, dfmWarnings, selectedV2Feature],
  );

  const isMachiningFeatureSelected = !!selectedId?.startsWith('machining_');
  const isThreadFeatureSelected = !!selectedId?.startsWith('thread_di_');

  useEffect(() => {
    if (selectedHoleGroup || selectedBend) setTab('detail');
  }, [selectedHoleGroup, selectedBend]);

  useEffect(() => {
    if (isMachiningFeatureSelected) setTab('detail');
  }, [isMachiningFeatureSelected, selectedId]);

  useEffect(() => {
    if (isThreadFeatureSelected) setTab('detail');
  }, [isThreadFeatureSelected, selectedId]);

  // Instances picked together on the model open the Selected tab as a selected row does; a pick added or taken back opens it again.
  const hasPicks = (picks?.length ?? 0) > 0;
  const picksKey = keyOfPicks(picks ?? []);
  const pickedInstances = instancePicks(picks ?? []);
  const pickedFaceRows = looseFaceRows(loosePickedFaces(picks ?? []), fg?.face_graph);
  const pickedInstancesFound = pickedInstances.some((p) => (fg?.feature_graph_v2?.features ?? []).some((f) => f.id === p.featureId && !!f.occurrences[p.occurrenceIndex]));
  useEffect(() => {
    if (picksKey) setTab('detail');
  }, [picksKey]);

  return (
    <div className="flex flex-col h-full overflow-hidden border-l">
      <PanelHeader title="Geometric Cost Drivers" panelId="drivers" maximized={maximized} onMaximize={onMaximize} />

      {/* Tab bar */}
      <div className="flex flex-wrap border-b shrink-0 bg-muted/20">
        {([
          ['geo', 'Geometry'],
          ['cost', 'Cost Drivers'],
          ['props', 'Properties'],
          ['detail', (hasPicks || isFeatureSelected || isMachiningFeatureSelected || isThreadFeatureSelected) ? '● Selected' : 'Selected'],
          ['design', 'Design / DFM'],
        ] as [GCDTab, string][]).map(([key, label]) => (
          <button key={key} onClick={() => { setTab(key); }}
            className={`px-2.5 py-1.5 text-[11px] font-medium border-b-2 whitespace-nowrap transition-colors ${
              tab === key ? 'border-primary text-primary bg-background' : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/40'
            }`}>{label}</button>
        ))}
      </div>

      {/* Geometry tab */}
      {tab === 'geo' && (
        <div className="flex-1 overflow-y-auto divide-y divide-border/40">
          {isIM && <PullDirectionControl itemId={item.id} />}
          {isIM && imGeo.plasticGraph && <PlasticRecognisedFeatures graph={imGeo.plasticGraph} onSelectHighlight={onSelectHighlight} />}
          {isIM && imGeo.hasData && (
            <>
              {imGeo.wallNominalMm != null && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Wall Thickness (nominal)</span>
                  <span className="text-xs font-medium tabular-nums">{fmt(imGeo.wallNominalMm, 2)} mm</span>
                </div>
              )}
              {imGeo.wallMinMm != null && imGeo.wallMaxMm != null && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Wall Thickness (min – max)</span>
                  <span className="text-xs font-medium tabular-nums">{fmt(imGeo.wallMinMm, 2)} – {fmt(imGeo.wallMaxMm, 2)} mm</span>
                </div>
              )}
              {imGeo.throughHoleCount > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Through Holes</span>
                  <span className="text-xs font-medium tabular-nums">{fmtInt(imGeo.throughHoleCount)}</span>
                </div>
              )}
              {imGeo.blindFeatureCount > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Bosses / Blind Holes</span>
                  <span className="text-xs font-medium tabular-nums">{fmtInt(imGeo.blindFeatureCount)}</span>
                </div>
              )}
              {imGeo.ribCount > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Ribs</span>
                  <span className="text-xs font-medium tabular-nums">{fmtInt(imGeo.ribCount)}</span>
                </div>
              )}
              {imGeo.undercutFaceCount > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Undercuts</span>
                  <span className="text-xs font-medium tabular-nums">{fmtInt(imGeo.undercutFaceCount)}</span>
                </div>
              )}
              {imGeo.undraftedFaceCount > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Undrafted Faces</span>
                  <span className="text-xs font-medium tabular-nums">{fmtInt(imGeo.undraftedFaceCount)}</span>
                </div>
              )}
              {imGeo.avgDraftDeg != null && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Avg. Draft Angle</span>
                  <span className="text-xs font-medium tabular-nums">{fmt(imGeo.avgDraftDeg, 1)}°</span>
                </div>
              )}
              {imGeo.insertCandidateCount > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Insert Candidates</span>
                  <span className="text-xs font-medium tabular-nums">{fmtInt(imGeo.insertCandidateCount)}</span>
                </div>
              )}
              {imGeo.partingComplexity != null && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Parting Complexity</span>
                  <span className="text-xs font-medium tabular-nums">{Math.round(imGeo.partingComplexity * 100)}%</span>
                </div>
              )}
            </>
          )}
          {summary.sheetThicknessMm > 0 && (
            <div className="flex items-baseline px-3 py-1.5 gap-2">
              <span className="text-[10px] text-muted-foreground flex-1 truncate">Sheet Thickness</span>
              <span className="text-xs font-medium tabular-nums">{fmt(summary.sheetThicknessMm, 1)} mm</span>
            </div>
          )}
          {geometryGroups.length > 0 && (
            <>
              {[item.maxLength, item.maxWidth, item.maxHeight].every((v) => (v ?? 0) > 0) && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Envelope (L × W × H)</span>
                  <span className="text-xs font-medium tabular-nums">{fmt(item.maxLength ?? 0, 1)} × {fmt(item.maxWidth ?? 0, 1)} × {fmt(item.maxHeight ?? 0, 1)} mm</span>
                </div>
              )}
              {(item.volume ?? 0) > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Volume</span>
                  <span className="text-xs font-medium tabular-nums">{fmt(item.volume ?? 0, 0)} mm³</span>
                </div>
              )}
              {(item.surfaceArea ?? 0) > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Surface Area</span>
                  <span className="text-xs font-medium tabular-nums">{fmt(item.surfaceArea ?? 0, 0)} mm²</span>
                </div>
              )}
              {geometryGroups.map((g) => (
                <div key={g.type}>
                  <div className="flex items-baseline px-3 py-1.5 gap-2">
                    <span className="text-[10px] text-muted-foreground flex-1 truncate" title={g.type}>{g.label}</span>
                    <span className="text-xs font-medium tabular-nums">{fmtInt(g.count)}</span>
                  </div>
                  {g.rows.map((r) => (
                    <button
                      key={r.feature.id}
                      type="button"
                      title="Click to highlight in the 3D view"
                      onClick={() => { onSelectHighlight(r.feature); }}
                      className="w-full flex items-baseline px-3 py-1 gap-2 text-left hover:bg-muted/40"
                      style={{ paddingLeft: '28px' }}
                    >
                      <span className="text-[10px] text-muted-foreground flex-1 truncate">{r.label}</span>
                      <span className="text-xs font-medium tabular-nums">× {r.count}</span>
                    </button>
                  ))}
                </div>
              ))}
            </>
          )}
          {geometryGroups.length === 0 && summary.holeCount > 0 && (
            <>
              <div className="flex items-baseline px-3 py-1.5 gap-2">
                <span className="text-[10px] text-muted-foreground flex-1 truncate">Holes</span>
                <span className="text-xs font-medium tabular-nums">{fmtInt(summary.holeCount)}</span>
              </div>
              {(summary.holeGroups ?? []).map((g, i) => (
                <div key={i} className="flex items-baseline px-3 py-1 gap-2" style={{ paddingLeft: '28px' }}>
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Ø{g.diameter_mm.toFixed(1)} mm</span>
                  <span className="text-xs font-medium tabular-nums">× {g.count}</span>
                </div>
              ))}
            </>
          )}
          {summary.bendCount > 0 && (
            <div className="flex items-baseline px-3 py-1.5 gap-2">
              <span className="text-[10px] text-muted-foreground flex-1 truncate">Bends</span>
              <span className="text-xs font-medium tabular-nums">{fmtInt(summary.bendCount)}</span>
            </div>
          )}
          {summary.cutLengthMm > 0 && (
            <CutLengthRows
              cutLengthMm={summary.cutLengthMm}
              fg={fg}
              onSelectHighlight={onSelectHighlight}
              rowClassName="flex items-baseline px-3 py-1.5 gap-2"
              labelClassName="text-[10px] text-muted-foreground flex-1 truncate"
              valueClassName="text-xs font-medium tabular-nums"
            />
          )}
          {summary.flatPatternAreaMm2 > 0 && (
            <div className="flex items-baseline px-3 py-1.5 gap-2">
              <span className="text-[10px] text-muted-foreground flex-1 truncate">Flat Pattern Area</span>
              <span className="text-xs font-medium tabular-nums">{fmt(summary.flatPatternAreaMm2, 0)} mm²</span>
            </div>
          )}
          {!isIM && geometryGroups.length === 0 && !summary.holeCount && !summary.bendCount && !summary.cutLengthMm && !summary.flatPatternAreaMm2 && !summary.sheetThicknessMm && (
            <div className="flex flex-col items-center justify-center py-8 gap-2 text-muted-foreground">
              <AlertCircle className="h-6 w-6 opacity-30" />
              <p className="text-[11px]">Run Auto-Fill to see geometry.</p>
            </div>
          )}
          {isIM && !imGeo.hasData && (
            <div className="flex flex-col items-center justify-center py-8 gap-2 text-muted-foreground">
              <AlertCircle className="h-6 w-6 opacity-30" />
              <p className="text-[11px]">Run Auto-Fill to see geometry.</p>
            </div>
          )}
        </div>
      )}

      {/* Cost Drivers tab */}
      {tab === 'cost' && (
        <div className="flex-1 overflow-y-auto divide-y divide-border/40">
          {machiningFeatures.length > 0 ? (
            <MachiningCostDriverList features={machiningFeatures} lines={processLines ?? []} currencySymbol={currencySymbol ?? '$'} />
          ) : typedCostDrivers.length > 0 && typedCostDrivers.every((cd) => cd.group) ? (
            <PlasticCostDriverList drivers={typedCostDrivers} impacts={driverImpacts ?? []} currencySymbol={currencySymbol ?? '$'} />
          ) : typedCostDrivers.length > 0 ? (
            typedCostDrivers.map((cd, i) => (
              <div key={i} className="flex items-baseline px-3 py-1.5 gap-2">
                <span className="text-[10px] text-muted-foreground flex-1 truncate">{cd.name}</span>
                <span className="text-xs font-medium tabular-nums">{fmt(cd.value, 0)} {cd.unit}</span>
              </div>
            ))
          ) : (
            <>
              {summary.pierceCount > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Pierce Count</span>
                  <span className="text-xs font-medium tabular-nums">{fmtInt(summary.pierceCount)}</span>
                </div>
              )}
              {summary.bendCount > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Bend Hits</span>
                  <span className="text-xs font-medium tabular-nums">{fmtInt(summary.bendCount)}</span>
                </div>
              )}
              {summary.cutLengthMm > 0 && (
                <CutLengthRows
                  cutLengthMm={summary.cutLengthMm}
                  fg={fg}
                  onSelectHighlight={onSelectHighlight}
                  label="Laser Cut Length"
                  rowClassName="flex items-baseline px-3 py-1.5 gap-2"
                  labelClassName="text-[10px] text-muted-foreground flex-1 truncate"
                  valueClassName="text-xs font-medium tabular-nums"
                />
              )}
              {summary.flatPatternAreaMm2 > 0 && (
                <div className="flex items-baseline px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground flex-1 truncate">Material Area</span>
                  <span className="text-xs font-medium tabular-nums">{fmt(summary.flatPatternAreaMm2, 0)} mm²</span>
                </div>
              )}
              {!summary.pierceCount && !summary.bendCount && !summary.cutLengthMm && !summary.flatPatternAreaMm2 && (
                <div className="flex flex-col items-center justify-center py-8 gap-2 text-muted-foreground">
                  <AlertCircle className="h-6 w-6 opacity-30" />
                  <p className="text-[11px]">Run Auto-Fill to see cost drivers.</p>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Properties tab — leaf list + inspector */}
      {tab === 'props' && (
        <div className="flex-1 overflow-hidden flex min-h-0">
          <div className="w-[45%] border-r overflow-y-auto shrink-0">
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 bg-muted/70 z-10">
                <tr>
                  <th className="w-5 px-1 py-1.5 border-b" />
                  <th className="text-left px-2 py-1.5 border-b font-semibold text-muted-foreground text-[11px]">Name</th>
                </tr>
              </thead>
              <tbody>
                {leaves.length === 0 ? (
                  <tr><td colSpan={2} className="px-2 py-3 text-center text-[11px] text-muted-foreground">Run Auto-Fill</td></tr>
                ) : (
                  leaves.map((leaf) => (
                    <tr key={leaf.id} onClick={() => { onSelect(leaf.id); }}
                      className={`border-b cursor-pointer transition-colors ${selectedId === leaf.id ? 'bg-primary/10' : 'hover:bg-primary/5'}`}>
                      <td className="px-1 py-1 text-emerald-500 text-[9px] text-center">●</td>
                      <td className="px-2 py-1 truncate text-[11px]">{leaf.label}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="flex-1 overflow-y-auto">
            {selected?.attrs ? (
              <div className="divide-y divide-border/40">
                <div className="flex items-baseline px-2 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground w-20 shrink-0">Name</span>
                  <span className="text-xs font-medium truncate">{selected.label}</span>
                </div>
                {selected.attrs.map((attr, i) => (
                  <div key={i} className="flex items-baseline px-2 py-1.5 gap-2">
                    <span className="text-[10px] text-muted-foreground w-36 shrink-0 truncate">{attr.name}</span>
                    <span className="text-xs font-medium truncate tabular-nums">{attr.value}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex items-center justify-center h-full text-[11px] text-muted-foreground px-2 text-center">
                {leaves.length > 0 ? 'Select a feature to view properties' : 'No feature data'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Selected feature detail */}
      {tab === 'detail' && (
        <div className="flex-1 overflow-y-auto min-h-0">
          {hasPicks && fg ? (
            // What is picked on the model: the feature instances counted, measured, totalled and costed together, then the faces in no feature.
            <div className="divide-y divide-border/50">
              {pickedInstancesFound && (
                <MachiningFeatureInspectorPanel
                  featureIds={[]}
                  occurrences={pickedInstances}
                  fg={fg}
                  lines={processLines ?? []}
                  currencySymbol={currencySymbol ?? '$'}
                  pmiRecords={pmiRecords}
                />
              )}
              <SelectedFacesList rows={pickedFaceRows} />
              {pickedFaceRows.length > 0 && pmiRecords && <SelectionPmiList pmi={pmiOfFaces(pmiRecords, pickedFaceRows.map((r) => r.faceId))} />}
              {pickedFaceRows.length === 0 && !pickedInstancesFound && (
                <div className="p-4 text-center text-[11px] text-muted-foreground">
                  What was selected is not in the current analysis (the part was analysed again since). Click the model to select it again.
                </div>
              )}
            </div>
          ) : isThreadFeatureSelected && selectedId ? (
            <ThreadFeatureInspectorPanel selectedId={selectedId} item={item} />
          ) : isMachiningFeatureSelected && fg && selectedId ? (
            // The row's features, however it names them (a group's entries, one entry, or exact instances), then the row's own properties.
            <div className="divide-y divide-border/50">
              <MachiningFeatureInspectorPanel
                featureIds={[...(selected?.v2FeatureIds ?? []), ...(selected?.v2FeatureId ? [selected.v2FeatureId] : [])]}
                occurrences={selected?.v2Occurrences}
                fg={fg}
                lines={processLines ?? []}
                currencySymbol={currencySymbol ?? '$'}
                pmiRecords={pmiRecords}
              />
              {selected?.attrs?.length ? (
                <div className="p-2 space-y-0.5">
                  <div className="px-2 py-1 text-[9px] uppercase tracking-wider text-muted-foreground">{selected.label}</div>
                  {selected.attrs.map((attr, i) => (
                    <div key={i} className="flex items-baseline px-2 py-1.5 gap-2">
                      <span className="text-[10px] text-muted-foreground w-36 shrink-0 truncate">{attr.name}</span>
                      <span className="text-xs font-medium truncate tabular-nums">{attr.value}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {[selected?.v2FeatureIds?.length, selected?.v2FeatureId ? 1 : 0, selected?.v2Occurrences?.length, selected?.attrs?.length].every((n) => !n) && (
                <div className="p-4 text-center text-[11px] text-muted-foreground">{selected?.label}: this step records no features or properties of its own.</div>
              )}
            </div>
          ) : !featureMetadata && selected?.attrs?.length ? (
            <div className="p-2 space-y-0.5">
              <div className="px-2 py-1 text-xs font-medium text-foreground">{selected.label}</div>
              {selected.attrs.map((attr, i) => (
                <div key={i} className="flex items-baseline px-2 py-1.5 gap-2">
                  <span className="text-[10px] text-muted-foreground w-36 shrink-0 truncate">{attr.name}</span>
                  <span className="text-xs font-medium truncate tabular-nums">{attr.value}</span>
                </div>
              ))}
            </div>
          ) : (
            <FeatureDetailPanel metadata={featureMetadata} />
          )}
        </div>
      )}

      {/* Design / DFM tab */}
      {tab === 'design' && (
        <div className="flex-1 overflow-y-auto min-h-0">
          <DfmReportPanel itemId={item.id} />
          <DesignGuidanceTab fg={fg} plastic={isIM ? { itemId: item.id, onSelectHighlight } : undefined} machining={family === 'forged' ? { itemId: item.id, process: 'forging', onSelectHighlight } : machiningFeatures.length > 0 ? { itemId: item.id, process: 'machining', onSelectHighlight } : undefined} />
        </div>
      )}
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

// The fill simulation workspace is its own chunk: its 3D code loads when it is first opened.
const FlowSimulationDialog = dynamic(() => import('@/components/features/flow-simulation/FlowSimulationDialog').then((m) => m.FlowSimulationDialog), { ssr: false });
const AssemblyViewer = dynamic(() => import('@/components/features/bom/AssemblyViewer').then((m) => m.AssemblyViewer), { ssr: false });

export default function ManufacturingIntelligencePage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params.id as string;
  const bomId = params.bomId as string;
  const itemId = params.itemId as string;

  const { setOpen } = useSidebar();
  useEffect(() => {
    setOpen(false);
    return () => { setOpen(true); };
  }, [setOpen]);

  const { data: item, isLoading } = useBOMItem(itemId);
  const [file3dUrl, setFile3dUrl] = useState<string | null>(null);
  const [cadEvidence, setCadEvidence] = useState<CadEvidence | null>(null);
  const [file3dUrlError, setFile3dUrlError] = useState<string | null>(null);
  const [file3dUrlRetryToken, setFile3dUrlRetryToken] = useState(0);
  const [file2dUrl, setFile2dUrl] = useState<string | null>(null);
  const [chosenViewerTab, setViewerTab] = useState<'3d' | '2d'>('3d');
  // A part with only its 2D drawing has no 3D model of its own. A PDF drawing has the solid built from its printed sizes on the 3D tab
  // (DrawingModelPanel: its build, what an engineer must check, its approval); a picture of a drawing has none: the viewer shows it alone.
  const drawingOnly = !!item && !item.file3dPath && !!item.file2dPath && item.itemType === 'child_part';
  const drawingOnlyPdf = drawingOnly && /\.pdf$/i.test(item.file2dPath ?? '');
  const viewerTab: '3d' | '2d' = drawingOnly && !drawingOnlyPdf ? '2d' : chosenViewerTab;
  const [file2dFailed, setFile2dFailed] = useState(false);
  // The drawing is downloaded only once someone looks at it (the 2D tab, or at
  // once when there is no 3D model to show instead), then kept for this item
  // so switching tabs never downloads it again.
  const wants2d = viewerTab === '2d' || !item?.file3dPath;
  const drawingKey = item?.file2dPath ? `${itemId}:${item.file2dPath}` : null;
  const [requestedDrawing, setRequestedDrawing] = useState<string | null>(null);
  useEffect(() => {
    if (wants2d && drawingKey) setRequestedDrawing(drawingKey);
  }, [wants2d, drawingKey]);
  const loadDrawing = drawingKey !== null && requestedDrawing === drawingKey;
  const [maximized, setMaximized] = useState<PanelId | null>(null);
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(
    () => new Set(['root', 'grp_0', 'grp_1', 'op_0', 'op_1', 'op_2', 'op_threads', 'thread_features']),
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  // The batch size to REQUEST. `undefined` is the normal state and means "do not
  // state one — price against the batch size already persisted on this item's
  // scenario". It becomes a number only when the user commits a different batch
  // via Apply, and even then the same value is written to scenario_overrides, so
  // the persisted scenario stays the source of truth.
  //
  // This used to be useState(250): a second costing default, in the UI, that
  // outranked the item's own saved scenario on every first load (an explicit
  // request beats a stored override in the resolver) — so a part saved at
  // 100,000 opened priced at a batch nobody had chosen. The single canonical
  // default now lives in COSTING_INPUT_DEFAULTS on the server.
  const [batchSize, setBatchSize] = useState<number | undefined>(undefined);
  // null until resolved from the scenario or the server's echo — never a
  // literal typed into this component. See the seeding effect below.
  const [productionLife, setProductionLife] = useState<number | null>(null);
  // Persisted alongside location/batchSize in scenario_overrides, not local-only
  // state. Automatic routing re-evaluates the candidate routes on every Apply;
  // manual routing does not. If the mode were forgotten on reload it would
  // silently default back to 'auto', and the next Apply would replace a route
  // the user had deliberately chosen — so the mode has to survive with the
  // scenario it belongs to.
  const [processRouting, setProcessRouting] = useState<'auto' | 'manual'>('auto');
  const [routeDialogOpen, setRouteDialogOpen] = useState(false);
  const [flowSimulationOpen, setFlowSimulationOpen] = useState(false);
  const [selectedManualRoute, setSelectedManualRoute] = useState<ManualRouteOption | null>(null);
  const [operationVisual, setOperationVisual] = useState<OperationVisual>(null);
  const [vizLabel, setVizLabel] = useState<string | null>(null);
  // DEFAULT_FACTORY (India unless configured)/250 are only the pre-load defaults — resynced below from this
  // item's own saved scenario_overrides once it loads, and persisted there
  // on Apply, so a refresh no longer silently reverts Digital Factory/Batch
  // Size back to USA/250 (same override bag as Blank Thickness — see
  // migration 420 / costing/scenario-overrides.ts).
  const [factory, setFactory] = useState(DEFAULT_FACTORY);
  // Digital Factory / Batch Size staged drafts — see CostGuidePanel's "Apply
  // Scenario" banner. Lifted up here (not local to CostGuidePanel) so the
  // Workflow Builder can also see scenarioDirty and refuse to apply a route
  // against a scenario that isn't actually the one committed yet.
  const [factoryDraft, setFactoryDraft] = useState(factory);
  // The region of the Digital Factory the part is costed in (scenario_overrides.costRegion; none saved = the factory's default region).
  // regionDraft is the user's unapplied pick; null = not touched. Changing the factory drops it: a region belongs to its factory.
  const [regionDraft, setRegionDraft] = useState<string | null>(null);
  const { data: factoryRegions = [] } = useMHRRegions(factoryDraft);
  const savedRegion = savedCostRegion(item?.scenarioOverrides);
  const shownRegion = regionInScenario(factoryRegions, regionDraft, factoryDraft === factory ? savedRegion : null);
  const stageFactory = (location: string) => { setFactoryDraft(location); setRegionDraft(null); };
  // No regions read for the factory the part is saved at says nothing (a failed read looks the same): the saved region is kept.
  const regionPatch = factoryRegions.length === 0 && factoryDraft === factory ? null : costRegionPatch(shownRegion, savedRegion);
  const [batchSizeDraft, setBatchSizeDraft] = useState<number | null>(null);
  // The machine list and calculator list of the Edit Process Cost dialog, read before it is opened.
  usePrefetchProcessDialogData(factory);
  // Tri-state, because "no override typed this session" and "the user asked for
  // automatic" are different intents and must not be collapsed:
  //   batchSizeDraft = number -> explicit override, persist it
  //   batchSizeAuto  = true   -> user CLEARED the field, so remove any persisted
  //                              override and let annual volume drive it
  //   neither                 -> untouched; leave whatever is persisted alone
  // Without the middle state, clearing the field could not undo an override, and
  // treating "untouched" as "auto" would silently discard a deliberate override
  // set in an earlier session.
  const [batchSizeAuto, setBatchSizeAuto] = useState(false);
  // Seed factory/batchSize (and their drafts) from the server's saved
  // scenario_overrides — but ONLY ONCE per item load, via the ref guard
  // below. Without the guard, this effect re-fires on EVERY refetch of
  // `item` — including ones triggered by completely unrelated actions
  // (material-grade save, blank-thickness override) — and each time it
  // would blindly overwrite the in-progress draft with whatever the server
  // still has from before this session's edits, silently discarding a
  // Batch Size / Digital Factory change the user typed but hadn't clicked
  // Apply on yet. Confirmed live: a batchSize=10000 draft was clobbered back
  // to the server's stale batchSize=250 this way, purely from an unrelated
  // material-grade "SET" refetching the item mid-session.
  const scenarioSeededForItemRef = useRef<string | null>(null);
  useEffect(() => {
    if (!item?.id || scenarioSeededForItemRef.current === item.id) return;
    scenarioSeededForItemRef.current = item.id;
    const savedLocation = item.scenarioOverrides?.location;
    if (typeof savedLocation === 'string' && savedLocation) {
      setFactory(savedLocation);
      setFactoryDraft(savedLocation);
    }
    // batchSizeDraft is deliberately NOT seeded from the saved override.
    //
    // Under this page's contract the draft means exactly one thing: "the user
    // explicitly set a batch size in THIS session". Seeding it from storage
    // conflates that with "a batch size is saved", and everything downstream
    // reads it as an explicit choice:
    //   - apply sends it as a request param, re-persisting it every time, so an
    //     override written once could never be escaped;
    //   - the "saved override is suppressing your annual volume" disclosure is
    //     gated on `batchSizeDraft === null` and so never appeared -- observed
    //     live with annual volume 15,000 and a saved 125,000, where the server
    //     was correctly reporting derivedBatchSize 3,750 the whole time.
    //
    // Nothing is lost by not seeding: the saved override still wins server-side
    // (resolveCostingInputs: scenario_override outranks derived) and the field
    // renders it through effectiveBatchSize. The difference is that the page no
    // longer claims the user typed it.
    const savedProductionLife = item.scenarioOverrides?.productionLifeYears;
    if (typeof savedProductionLife === 'number' && savedProductionLife > 0) {
      setProductionLife(savedProductionLife);
    }
    const savedRouting = item.scenarioOverrides?.processRouting;
    if (savedRouting === 'auto' || savedRouting === 'manual') {
      setProcessRouting(savedRouting);
    }
  }, [item]);

  // The values this page is ACTUALLY being priced at, straight from the engine
  // that priced it. Shares its cache entry with the identical call inside the
  // panels below (React Query deduplicates by key), so this costs no extra
  // request. Reading the answer back rather than predicting it is what keeps a
  // second default from creeping in for inputs the user has never set.
  const { data: pageCostSummary } = useCostSummary(item?.id, batchSize, factory);
  // The item fetch already carries the same resolver's answer and returns in
  // milliseconds; cost-summary is a documented 14-40s call on a nesting cache
  // miss. Seeding from the costing response alone left a new item showing a
  // dash for Batch Size and Production Life until that call returned — the
  // inputs were resolved, just not reachable yet. The costing echo still wins
  // once present, because it reflects any request-level override applied to
  // this particular view.
  // Input echo comes from the ITEM first, deliberately -- this is a freshness
  // choice, not a correctness one. Both sides call the same resolveCostingInputs
  // over the same persisted state, so they agree once both are fresh, and the
  // same annual-volume write invalidates both. The difference is cost:
  // /bom-items/:id answers in ~0.7s while /cost-summary takes ~13s on this part
  // (measured, same server, back to back). Reading the cost summary first meant
  // that after editing Annual Volume the derived Batch Size kept showing the
  // PREVIOUS volume's figure for the entire recompute -- reported as "batch size
  // is not changing instantly", with the server having had the right answer all
  // along.
  //
  // Only the input echo moves. Money still comes from the cost summary, and the
  // explicit-request case is unaffected because local `batchSize` state (below)
  // still outranks both sources.
  const resolvedInputs = item?.resolvedCostingInputs ?? pageCostSummary?.resolvedInputs ?? null;
  const effectiveBatchSize = batchSize ?? resolvedInputs?.batchSize ?? null;
  // Production Life has no separate draft state — the field below IS the draft,
  // and what is committed is whatever the saved scenario carries (or, for a
  // scenario that has never set one, the value the engine resolved).
  const savedProductionLife = item?.scenarioOverrides?.productionLifeYears;
  const committedProductionLife =
    (typeof savedProductionLife === 'number' && savedProductionLife > 0 ? savedProductionLife : null)
    ?? resolvedInputs?.productionLifeYears
    ?? null;

  // Seed the drafts from the server's echo for any input the saved scenario did
  // not carry, so the fields show the figure the quote was actually computed at
  // instead of a blank the user has to guess at. Runs at most once per input.
  useEffect(() => {
    if (!resolvedInputs) return;
    // batchSizeDraft is deliberately NOT seeded here. It means one thing only:
    // "the user has explicitly overridden the batch size" (null = no override,
    // use whatever the resolver derives). Seeding it from resolvedInputs.batchSize
    // -- which this effect used to do via `prev ?? ...` -- reintroduced exactly
    // the committed-copy-in-React-state that costing-inputs.ts was built to
    // remove, and broke annual-volume-driven batch sizing:
    //
    //   1. page loads with annual volume X  -> draft pinned to ceil(X / 4)
    //   2. user edits annual volume to Y    -> server re-derives ceil(Y / 4),
    //                                          but `prev` is now non-null so the
    //                                          draft keeps the stale ceil(X / 4)
    //   3. Apply sends that stale number as an explicit batchSize request param,
    //      which persists into scenario_overrides
    //   4. scenario_override outranks the derived tier in resolveCostingInputs,
    //      so annual volume can never move batch size again
    //
    // The Batch Size field instead displays `batchSizeDraft ?? effectiveBatchSize`,
    // so it still shows a real number without pretending the user typed it.
    setProductionLife((prev) => prev ?? resolvedInputs.productionLifeYears);
  }, [resolvedInputs]);

  // Draft differs from what is committed. Compared against the EFFECTIVE value,
  // not the raw request state — otherwise an input the user never touched (whose
  // request value is legitimately undefined) would read as a permanent unapplied
  // change and leave the Apply banner showing forever.
  const scenarioDirty =
    factoryDraft !== factory
    || regionPatch !== null
    || (batchSizeDraft !== null && batchSizeDraft !== effectiveBatchSize)
    || batchSizeAuto
    // Production Life now reaches the costing engine (tooling amortisation), so
    // an edit to it is an unapplied scenario change like any other rather than
    // a display-only tweak.
    || (productionLife !== null && productionLife !== committedProductionLife);

  // Awaitable so the single bottom "Apply" button (CostGuidePanel) can commit
  // Digital Factory/Batch Size + the staged Workflow Builder route together
  // and only THEN run its own material-grade-driven logic — there is no
  // longer a separate top "Apply Scenario" banner/button.
  const applyScenarioRequest = useApplyScenario(item?.id);
  const applyScenario = async (
    staged: { annualVolumeDraft: number | null; materialGrade: string; scenarioPatch?: Record<string, unknown> },
  ): Promise<ScenarioApplicationResult | null> => {
    if (!item?.id) return null;
    const appliedRevision = (item.scenarioOverrides?.['appliedScenario'] as { revision?: number } | undefined)?.revision;
    const built = buildApplyScenarioRequest({
      location: factoryDraft,
      batchSizeDraft,
      batchSizeAuto,
      productionLife,
      annualVolumeDraft: staged.annualVolumeDraft,
      annualVolumeSaved: item.annualVolume ?? null,
      materialGrade: staged.materialGrade,
      processRouting,
      manualRoute: selectedManualRoute,
      routePickKey: routePickKeyOf(item, item.familyClassification ?? fg?.classification.family),
      // The region rides with the scenario's own patch: written only when it differs from the saved one.
      ...(staged.scenarioPatch || regionPatch ? { scenarioPatch: { ...(regionPatch ?? {}), ...(staged.scenarioPatch ?? {}) } } : {}),
      ...(appliedRevision !== undefined ? { expectedRevision: appliedRevision } : {}),
    });
    if (!built.ok) {
      toast.error(built.reason);
      setSelectedManualRoute(null);
      setProcessRouting('auto');
      return null;
    }
    try {
      const result = await applyScenarioRequest.mutateAsync(built.request);
      // Applied: what was staged is now the committed scenario.
      setFactory(factoryDraft);
      setRegionDraft(null);
      if (batchSizeDraft !== null) setBatchSize(batchSizeDraft);
      else if (batchSizeAuto) setBatchSize(undefined);
      setBatchSizeAuto(false);
      for (const f of result.machineOverrides.failed) toast.error(`Could not save the machine picked for ${f.processKey}: ${f.message}`);
      return result;
    } catch (e: unknown) {
      const code = e instanceof ApiError ? e.code : undefined;
      const message = e instanceof Error ? e.message : 'Unknown error';
      if (code === 'analysis_not_ready') toast.warning(message);
      else if (code === 'scenario_revision_conflict' || code === 'scenario_apply_in_progress') toast.error(message);
      else toast.error('Scenario not applied', { description: splitNote(message).lead });
      // A staged route the server refused (400) would otherwise stay staged and be re-sent and re-refused by every later Apply.
      if (e instanceof ApiError && e.status === 400 && built.request.route.mode !== 'keep') {
        setSelectedManualRoute(null);
        setProcessRouting('auto');
      }
      return null;
    }
  };
  // ── Right panel tab — lifted so the inspector bridge button can switch it ─────
  // Opens on the cost: what a part is looked up for, and where a part made on the New page lands.
  const [rightTab, setRightTab] = useState<RightTabKey>('cost');
  // An operation the engineer added by hand in the Workflow Builder: handed to the Cost tab, which opens it as a new line.
  const [addProcessRequest, setAddProcessRequest] = useState<AddProcessRequest | null>(null);

  const rightPanelScrollRef = useRef<HTMLDivElement>(null);

  const pmiRecordsQuery = usePmiRecords(item?.id);
  const reviewPmi = useReviewPmiRecord(item?.id);
  const pmiReviewProps = useMemo(
    () => pmiRecordsQuery.data
      ? { records: pmiRecordsQuery.data.records, canReview: pmiRecordsQuery.data.canReview, role: pmiRecordsQuery.data.role, bases: pmiRecordsQuery.data.bases, saving: reviewPmi.isPending, onReview: (request: Parameters<typeof reviewPmi.mutate>[0]) => reviewPmi.mutate(request) }
      : null,
    [pmiRecordsQuery.data, reviewPmi.isPending, reviewPmi.mutate],
  );

  // All hooks must appear before any conditional returns
  const fg = useMemo(
    () => normalizeFeatureGraph(item ? ((item.featureGraph) ?? null) : null),
    [item],
  );
  const summary = useMemo(
    () => fg?.summary ?? (item ? buildSummary(item, fg) : null),
    [fg, item],
  );

  // Real, backend-computed process lines (with per-feature cycle-time breakdown)
  // — reused by the Properties tree below instead of hardcoded per-feature rates.
  // React Query deduplicates this: free if the Cost tab has already loaded it.
  // Same fix as SustainabilityTab/AnalysisTabsPanel above — omitting location
  // silently defaulted to 'USA' (useCostSummary's own fallback), running a
  // third wasted full cost computation on every load/Apply regardless of the
  // real Digital Factory.
  const { data: partCost } = useCostSummary(item?.id ?? '', batchSize, factory);
  // The Workflow Builder lists the routes of the family the part is costed as: an assembly or a weldment has none from CAD (or one from an
  // analysis as another process), so its routes are the costed family's; a hydroformed part's are its Process's two complete routes.
  const routingFamily = routingFamilyOf(fg?.classification.family, partCost?.family, item?.scenarioOverrides?.processGroup);
  // partCost.processLines always reflects the cost engine's OWN default-
  // recommended route (e.g. Fiber Laser Cutting), never whatever route the
  // engineer actually applied (e.g. Waterjet Cutting) -- same root cause
  // already fixed for Direct Process Costs in CostSummaryTab (see
  // persistedAppliedRouteId there). This tree needs the identical substitution:
  // recover the real applied route from the stored process records' `notes`
  // field (applyRoute() stamps `auto_fill_from_route:${routeId}` on every row)
  // and swap in ITS processLines, so the process step tree and its feature
  // highlighting reflect what's actually applied, not the engine's unrelated
  // default pick. React Query dedupes both fetches against the Cost tab's own.
  const { data: comparisonForTree } = useRouteComparison(item?.id ?? '', batchSize, factory);
  const { data: procRecordsForTree } = useProcessCosts({ bomItemId: item?.id ?? '', isActive: true, enabled: !!item?.id });
  // processRouting/selectedManualRoute are pure client state — a page refresh
  // wipes them back to the useState defaults ('auto', null) even though the
  // real applied route is still sitting in process_cost_records, correctly
  // persisted. Restore them ONCE per item load from the real stored records'
  // `notes` tag (writeProcessLinesAsRecords stamps 'auto_fill_from_custom_
  // route:<id>' for a Workflow Builder dynamic apply — unambiguous, unlike
  // the plain 'auto_fill_from_route:<routeId>' tag also used by Auto mode's
  // own recommended pick, which this deliberately does NOT try to disambiguate
  // into Manual — guessing wrong there would misrepresent what the user chose).
  const routingRestoredForItemRef = useRef<string | null>(null);
  useEffect(() => {
    if (!item?.id || !procRecordsForTree || !comparisonForTree) return;
    if (routingRestoredForItemRef.current === item.id) return;
    routingRestoredForItemRef.current = item.id;

    const records = procRecordsForTree.records ?? [];
    const isDynamic = records.some((r: any) => (r.notes ?? '').startsWith("auto_fill_from_custom_route:"));
    if (!isDynamic) {
      // A plain route picked in Manual mode is tagged auto_fill_from_route:<id>
      // like an Auto pick — what tells them apart is the saved processRouting.
      const routeId = restoredManualRouteId(
        records, item.scenarioOverrides?.processRouting, (comparisonForTree.routes ?? []).map((r) => r.routeId),
      );
      const route = routeId ? comparisonForTree.routes?.find((r) => r.routeId === routeId) : undefined;
      if (!route) return; // not a manual pick, or that route is no longer offered — never guess one
      setSelectedManualRoute({
        id: `direct-restored-${route.routeId}`,
        label: route.routeLabel,
        complexityLevel: 'standard',
        isRecommended: route.routeId === comparisonForTree.recommendedRouteId,
        processes: route.processLines.map((l) => l.process),
        rationale: 'Manual route — restored from the applied process costs after reload',
        directApplyRouteId: route.routeId,
        // The choice it was applied with, so a re-Apply sends it again instead of clearing it.
        routePicks: routePicksOf(route, routingFamily),
      });
      setProcessRouting('manual');
      return;
    }

    const sorted = [...records].sort((a: any, b: any) => (a.opNbr || 0) - (b.opNbr || 0));
    const cuttingRow = sorted[0];
    // A dynamic/custom route (the 'auto_fill_from_custom_route:' tag gating
    // this whole effect) is only ever assembled from cutting-family routes
    // (see the Workflow Builder modal's own realRoutes filter) — filtering
    // here the same way avoids the identical bug that filter fixed: mixing
    // in forming routes (Standard/Tandem/Progressive-Die Press, Roll
    // Bending — no Press Brake/Deburring/Inspection lines of their own)
    // breaks cuttingMachineClassesFromRoutes' "shared across every route"
    // check for those real shared lines entirely.
    const cuttingRoutesForTree = (comparisonForTree.routes ?? []).filter((r) => r.processFamily === 'cutting');
    const classToRouteId = cuttingMachineClassToRouteId(cuttingRoutesForTree);
    const cuttingRouteId = classToRouteId[cuttingRow?.machineClass ?? ''];
    if (!cuttingRouteId) return; // can't identify the real cutting method — leave Auto rather than guess

    // process_cost_records.operation is the CATALOG's own operation name
    // (e.g. "Bend Brake", "Deburr") — different from the cost engine's own
    // process label ("Press Brake", "Deburring") for the exact same machine
    // class (see the identical duality handled correctly in the Workflow
    // Builder modal's own restore effect above). Blindly using r.operation
    // with isReal:true here sent applyCustomRoute a step whose `process`
    // matched nothing in its engine-keyed availableByName map AND carried no
    // machineClass (isReal:true steps only send `process`) — confirmed live:
    // "'Bend Brake' is not a real, geometry-computed operation for this
    // part... Geometry-computed operations available: ... Press Brake ...".
    // Resolve the real engine line by machineClass first, same as the modal.
    const cuttingClasses = cuttingMachineClassesFromRoutes(cuttingRoutesForTree);
    const pageSharedLines = (cuttingRoutesForTree[0]?.processLines ?? []).filter(
      (l) => !cuttingClasses.has(l.machineClass),
    );
    const dynamicSteps = sorted.slice(1)
      .filter((r: any) => r.machineClass && r.operation)
      .map((r: any) => {
        const real = pageSharedLines.find((l) => l.machineClass === r.machineClass)
          ?? pageSharedLines.find((l) => l.process === r.operation);
        return real
          ? { process: real.process, machineClass: real.machineClass, isReal: true }
          : {
              process: r.operation as string, machineClass: r.machineClass as string, isReal: false,
              ...(r.processGroup ? { processGroup: r.processGroup as string } : {}),
              ...(r.processRoute ? { processRoute: r.processRoute as string } : {}),
            };
      });

    setSelectedManualRoute({
      id: `custom-restored-${item.id}`,
      label: sorted.map((r: any) => r.operation).filter(Boolean).join(' + ') || 'Custom Workflow',
      complexityLevel: 'standard',
      isRecommended: false,
      processes: sorted.map((r: any) => r.operation).filter(Boolean),
      rationale: 'Custom workflow — restored from applied process costs after reload',
      dynamicCuttingRouteId: cuttingRouteId,
      // Same catalog-name-vs-engine-label duality as dynamicSteps above —
      // resolve the real engine process label for the cutting line too,
      // rather than sending the raw catalog operation string.
      ...(cuttingRow?.machineClass && cuttingRow?.operation
        ? {
            dynamicCuttingStep: {
              process: comparisonForTree.routes?.find((r) => r.routeId === cuttingRouteId)
                ?.processLines.find((l) => l.machineClass === cuttingRow.machineClass)?.process
                ?? cuttingRow.operation,
              machineClass: cuttingRow.machineClass,
            },
          }
        : {}),
      dynamicSteps,
    });
    setProcessRouting('manual');
  }, [item?.id, procRecordsForTree, comparisonForTree]);
  const persistedAppliedRouteIdForTree = useMemo(() => {
    const records = procRecordsForTree?.records ?? [];
    for (const rec of records) {
      const m = /^auto_fill_from_route:(.+)$/.exec((rec as any).notes ?? '');
      if (m) return m[1];
    }
    // Same gap as CostSummaryTab's persistedAppliedRouteId (see its own
    // comment) — a Workflow Builder custom apply stamps `auto_fill_from_
    // custom_route:<itemId>`, which never matches the regex above. Without
    // this, the Manufacturing Process tree fell back to showing the auto-
    // recommended route's lines (and a blank machine for any step, like
    // Turret Punching, that only exists in the real applied route).
    const isCustomApply = records.some((r: any) => (r.notes ?? '').startsWith("auto_fill_from_custom_route:"));
    if (isCustomApply && comparisonForTree?.routes) {
      const sorted = [...records].sort((a: any, b: any) => (a.opNbr || 0) - (b.opNbr || 0));
      // A custom apply is only ever cutting-family (see the identical filter
      // + comment above) — same fix, same reason.
      const classToRouteId = cuttingMachineClassToRouteId(comparisonForTree.routes.filter((r) => r.processFamily === 'cutting'));
      const cuttingClass = sorted[0]?.machineClass;
      if (cuttingClass && classToRouteId[cuttingClass]) return classToRouteId[cuttingClass];
    }
    return null;
  }, [procRecordsForTree, comparisonForTree]);
  const appliedRouteCost = useMemo(() => {
    if (!partCost || !persistedAppliedRouteIdForTree) return partCost;
    // An applied route the part can no longer take has no lines: the tree shows the current quote then (appliedRouteForTree).
    const appliedRoute = appliedRouteForTree(comparisonForTree?.routes, persistedAppliedRouteIdForTree);
    // The applied route's lines, and with them its own setups: the quote's are those of the route the engine would pick.
    return appliedRoute
      ? {
        ...partCost, processLines: appliedRoute.processLines,
        ...(appliedRoute.setupCount !== undefined ? { setupCount: appliedRoute.setupCount } : {}),
        ...(appliedRoute.setupsByMachine ? { setupsByMachine: appliedRoute.setupsByMachine } : {}),
      }
      : partCost;
  }, [partCost, comparisonForTree, persistedAppliedRouteIdForTree]);
  // The substitution above only fixes MACHINE/rate lookups. The tree's actual
  // STEP NAMES (baseRecs inside buildProcessTree) come from fg.processRecommendations
  // — a CAD-classification default with zero awareness of Route Comparison/Apply
  // Route — so swapping processLines alone left every step labeled "Fiber Laser
  // Cutting" etc. even after applying Waterjet. Recover the applied route's own
  // process names, in order, and feed them through the SAME overrideProcesses
  // slot the Manual/Auto KB route mechanism already uses — an explicitly applied
  // route is the most authoritative signal available, so it takes priority over
  // both that mechanism and the fg default.
  const appliedRouteProcessNames = useMemo(() => {
    const appliedRoute = appliedRouteForTree(comparisonForTree?.routes, persistedAppliedRouteIdForTree);
    return appliedRoute ? appliedRoute.processLines.map((l) => l.process) : null;
  }, [comparisonForTree, persistedAppliedRouteIdForTree]);
  // The route to show when NOTHING has been applied yet.
  //
  // This used to come from KB_ROUTE_ALTERNATIVES, a hardcoded three-entry table
  // in this file that declared Fiber Laser `isRecommended: true` for every sheet
  // metal part ever costed — a routing recommendation the backend's route
  // comparison exists to make, from real rates, real machine capability and real
  // cycle times, across ten registered cutting engines rather than three. Two
  // independent things were wrong with it:
  //
  //   it recommended     the same route for every part regardless of material,
  //                      thickness, features or volume.
  //   it spoke a         its process names were "Fiber Laser Cutting" and "CNC
  //   different language Press Brake"; the engines emit "Laser Cutting" and
  //                      "Press Brake". buildProcessTree matches a step to its
  //                      real machine by exact process name, so under the KB
  //                      names that lookup could never hit and every step in the
  //                      tree rendered its machine as "—".
  //
  // Now: an explicit manual choice wins (the engineer said so), else the
  // backend's own recommendedRouteId. If the backend recommends nothing —
  // genuinely no route with complete data — this returns undefined and the tree
  // falls through to the cad-engine's own recommendations. Nothing is invented
  // at either step.
  const activeOverrideProcesses = useMemo(() => {
    if (processRouting === 'manual' && selectedManualRoute) return selectedManualRoute.processes;
    if (processRouting !== 'auto') return undefined;
    const routes = comparisonForTree?.routes ?? [];
    const recommended = routes.find((r) => r.routeId === comparisonForTree?.recommendedRouteId);
    return recommended ? recommended.processLines.map((l) => l.process) : undefined;
  }, [processRouting, selectedManualRoute, comparisonForTree]);

  const effectiveOverrideProcesses = appliedRouteProcessNames ?? activeOverrideProcesses;
  // Saved operations from a route this part can no longer take (a forging route on a part since moved to plastic molding) are not its
  // process: the tree shows the current quote's steps and their recognised features instead, as the stale banner on the Cost tab says.
  const storedRecordsForTree = useMemo(
    () => (appliedRouteIsStale(persistedAppliedRouteIdForTree, comparisonForTree?.routes) ? null : procRecordsForTree?.records ?? null),
    [persistedAppliedRouteIdForTree, comparisonForTree, procRecordsForTree],
  );

  // Real density for this item's own material grade — replaces a flat PA66
  // default that was applied to every molded part's mass estimate
  // regardless of actual material (bug found 2026-09-03).
  const { data: materialDensityResult } = useMaterialDensity(item?.materialGrade || item?.material || undefined);
  const materialDensityGcm3 = materialDensityResult?.densityGCm3 ?? null;

  // Same query (and cache entry) the Secondary tab reads.
  const { data: secondaryForTree } = useSecondaryProcesses(item?.id, batchSize, factory);

  const tree = useMemo(
    () => (item && summary) ? buildProcessTree(item, fg, summary, factory, effectiveOverrideProcesses, appliedRouteCost, materialDensityGcm3, storedRecordsForTree, secondaryForTree ? [...secondaryForTree.lines, ...secondaryForTree.surfaceLines, ...secondaryForTree.heatTreatmentLines, ...secondaryForTree.chemicalMillingLines] : null) : null,
    [item, fg, summary, factory, effectiveOverrideProcesses, appliedRouteCost, materialDensityGcm3, storedRecordsForTree, secondaryForTree],
  );

  // Process groups and machine-class steps (Machining > 3 Axis Mill > Drilling)
  // open the first time they appear, so their operations and features are
  // visible; a node the user collapses afterwards stays collapsed.
  const autoExpandedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!tree) return;
    const fresh: string[] = [];
    const walk = (n: ProcessTreeNode) => {
      if ((n.kind === 'group' || n.id.startsWith('route_')) && !autoExpandedRef.current.has(n.id)) fresh.push(n.id);
      (n.children ?? []).forEach(walk);
    };
    walk(tree);
    if (fresh.length === 0) return;
    fresh.forEach((id) => autoExpandedRef.current.add(id));
    setExpandedNodes((prev) => new Set([...prev, ...fresh]));
  }, [tree]);

  const treeProcessNames = useMemo(() => {
    if (!tree) return [];
    const collect = (nodes: ProcessTreeNode[]): string[] =>
      nodes.flatMap((n) => n.kind === 'operation' ? [n.processName ?? n.label] : collect(n.children ?? []));
    const roots = Array.isArray(tree) ? tree : [tree];
    return [...new Set(collect(roots))];
  }, [tree]);

  const selectedHoleGroup = useMemo(() => {
    if (!selectedNodeId || !summary?.holeGroups?.length) return null;
    const exact = summary.holeGroups.find((g) => g.id === selectedNodeId);
    if (exact) return exact;
    // CAD engine omits id on holeGroups; node id is "hole_d{d}_c{n}" — parse diameter
    const m = /^hole_d([\d.]+)/.exec(selectedNodeId);
    if (m) return summary.holeGroups.find((g) => g.diameter_mm === parseFloat(m[1]!)) ?? null;
    return null;
  }, [selectedNodeId, summary]);

  // The selected bend group: its tree node id is the feature_graph_v2 bend id.
  const selectedBend = useMemo(() => {
    if (!selectedNodeId) return null;
    return (fg?.feature_graph_v2?.features ?? []).find((f) => isBend(f) && f.id === selectedNodeId) ?? null;
  }, [selectedNodeId, fg]);

  const [selectedMachiningFeatureKey, setSelectedMachiningFeatureKey] = useState<string | null>(null);

  // Exact faces for the selected feature-tree row (type, variant, one
  // occurrence, all, or unexplained faces) — resolved by feature_graph_v2 id.
  const selectedMachiningV2Feature = useMemo(() => {
    if (!selectedMachiningFeatureKey || !fg) return null;
    const unclaimedRaw = fg?.machining_features?.unclaimed_face_ids;
    const unclaimed: number[] | null = Array.isArray(unclaimedRaw)
      ? unclaimedRaw.map((u: any) => (typeof u === 'number' ? u : u?.face_id)).filter((n: any) => typeof n === 'number')
      : null;
    return resolveFeatureSelection(selectedMachiningFeatureKey, fg.feature_graph_v2?.features ?? [], unclaimed);
  }, [selectedMachiningFeatureKey, fg]);

  // A feature picked in the Features tab's tree or on the 3D model is selected in the Manufacturing Process tree too: its row is selected,
  // its ancestors expanded and the Selected panel shows it (the same lookup as a card's highlight, onSelectHighlight). A pick no row stands
  // for leaves the tree's selection as it is.
  useEffect(() => {
    if (!selectedMachiningV2Feature) return;
    const path = treePathForFeature(tree, featuresOfHighlight(selectedMachiningV2Feature, fg?.feature_graph_v2?.features));
    if (!path) return;
    setSelectedNodeId(path.at(-1) ?? null);
    setExpandedNodes((prev) => new Set([...prev, ...path.slice(0, -1)]));
    // Only a new pick moves the tree: the tree itself changing (a recalculation) must not take back a row the engineer selected since.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMachiningV2Feature]);

  // Set by the Analysis panel's cost-tab "Feature breakdown" rows (Bend R1mm x2,
  // Pierces x19, Cut path...) to highlight that exact feature in the 3D viewer.
  const [selectedDirectV2Feature, setSelectedDirectV2Feature] = useState<FeatureNodeV2 | null>(null);

  const selectedV2Feature = useMemo(() => {
    if (selectedDirectV2Feature) return selectedDirectV2Feature;
    if (selectedMachiningV2Feature) return selectedMachiningV2Feature;
    const v2Features = fg?.feature_graph_v2?.features;
    if (!v2Features) return null;
    if (selectedHoleGroup) {
      return v2Features.find((f) => isPlainHole(f) && f.diameter_mm === selectedHoleGroup.diameter_mm) ?? null;
    }
    if (selectedBend) return selectedBend;
    return null;
  }, [fg, selectedHoleGroup, selectedBend, selectedMachiningV2Feature, selectedDirectV2Feature]);

  const [selectedOccurrenceIndex, setSelectedOccurrenceIndex] = useState<number | null>(null);
  // An NC program's toolpath shown on the model (the Cost Guide's NC Programs section), or none.
  const [toolpathOverlay, setToolpathOverlay] = useState<ToolpathOverlay | null>(null);

  useEffect(() => {
    setSelectedOccurrenceIndex(null);
  }, [selectedV2Feature]);

  // Why a click on the model shows no feature (a face no feature owns, a model never analysed, an STL): shown beside the click instead,
  // so a click never silently does nothing. Gone after a few seconds, or at the next pick.
  const [pickNotice, setPickNotice] = useState<{ title: string; detail: string } | null>(null);
  // The feature instance last clicked on the model. The card shows it while the model still lights it, whatever the click also selected
  // (its row in the Manufacturing Process tree lights that row's whole group); a click on a tree row forgets it.
  const [pickedFeature, setPickedFeature] = useState<{ featureId: string; occurrenceIndex: number } | null>(null);
  // A face clicked outside every extracted feature (a turned part's end face, a keyway flat): its own measured facts are shown instead.
  const [pickedFace, setPickedFace] = useState<number | null>(null);
  // Several things picked on the model together: feature instances and faces in no feature (a click with Ctrl, Cmd or Shift held adds
  // one or takes it back; the card's "Select all" takes the whole feature, or every such face). The model lights them as one selection
  // (lib/features/multi-pick.ts picksHighlight), and the card and the Selected tab read them all. Empty: the ordinary one-thing-at-a-time selection.
  const [multiPicks, setMultiPicks] = useState<ModelPick[]>([]);
  // Any other selection (a tree row, the Features tab, a plain click, the empty space) replaces the picks.
  useEffect(() => {
    if (!isPicksHighlight(selectedDirectV2Feature?.id)) setMultiPicks((prev) => (prev.length > 0 ? [] : prev));
  }, [selectedDirectV2Feature]);
  const selectPicks = useCallback((next: ModelPick[]) => {
    const lit = picksHighlight(next, fg?.feature_graph_v2?.features ?? []);
    setPickNotice(null);
    setPickedFace(null);
    setPickedFeature(null);
    setSelectedNodeId(null);
    setOperationVisual(null);
    setVizLabel(null);
    setSelectedMachiningFeatureKey(null);
    setSelectedOccurrenceIndex(null);
    setMultiPicks(lit ? next : []);
    setSelectedDirectV2Feature(lit);
  }, [fg]);
  // The rows of the Manufacturing Process tree that stand for the picks: lit together, and their parents opened so they can be seen.
  const pickedRowPaths = useMemo(
    () => instancePicks(multiPicks).flatMap((p) => { const path = treePathForOccurrence(tree, p.featureId, p.occurrenceIndex); return path?.length ? [path] : []; }),
    [multiPicks, tree],
  );
  const pickedRowIds = useMemo(() => new Set(pickedRowPaths.flatMap((path) => path.slice(-1))), [pickedRowPaths]);
  useEffect(() => {
    const parents = pickedRowPaths.flatMap((path) => path.slice(0, -1));
    if (parents.length > 0) setExpandedNodes((prev) => (parents.every((id) => prev.has(id)) ? prev : new Set([...prev, ...parents])));
  }, [pickedRowPaths]);
  // A feature chosen in the Features tab replaces a clicked face: the face's own highlight would otherwise stay on top of it.
  useEffect(() => {
    setPickedFace(null);
    setSelectedDirectV2Feature((prev) => (prev?.id.startsWith('face:') ? null : prev));
  }, [selectedMachiningFeatureKey]);
  useEffect(() => {
    if (!pickNotice) return;
    const t = setTimeout(() => { setPickNotice(null); }, 6000);
    return () => { clearTimeout(t); };
  }, [pickNotice]);

  // The engine's extraction of the feature on show, beside it on the viewer: the instance clicked on the model while the model still lights
  // it, else the selected feature (none for an operation row's own highlight, which is no one feature).
  const pmiRecords = pmiRecordsQuery.data?.records;
  const selectedFeatureCard = useMemo(() => {
    const features = fg?.feature_graph_v2?.features ?? [];
    const lines = pageCostSummary?.processLines ?? [];
    const shown = operationVisual?.highlight ?? selectedV2Feature;
    // Several things picked together: one card for all of them.
    if (multiPicks.length > 0 && !operationVisual && isPicksHighlight(selectedV2Feature?.id)) {
      return buildPicksCard(multiPicks, features, fg?.face_graph, lines, pmiRecords);
    }
    if (pickedFace !== null && shown?.occurrences.some((o) => o.face_ids.includes(pickedFace))) {
      const faceCard = buildFaceCard(pickedFace, fg?.face_graph, features);
      if (faceCard) return pmiRecords ? { ...faceCard, pmi: pmiOfFaces(pmiRecords, [pickedFace]) } : faceCard;
    }
    const picked = shownPickedInstance(pickedFeature, shown, features);
    if (picked) return buildSelectedFeatureCard(picked, features, null, lines, pmiRecords);
    return operationVisual ? null : buildSelectedFeatureCard(selectedV2Feature, features, selectedOccurrenceIndex, lines, pmiRecords);
  }, [multiPicks, pickedFace, pickedFeature, operationVisual, selectedV2Feature, fg, selectedOccurrenceIndex, pageCostSummary, pmiRecords]);
  // What the Selected tab shows of the model's own selection: the things picked together; or the one instance clicked, when no row of
  // the Manufacturing Process tree stands for it (a row that does is selected, and shows it); or the one face clicked in no feature.
  const pickedStillLit = !!shownPickedInstance(pickedFeature, operationVisual?.highlight ?? selectedV2Feature, fg?.feature_graph_v2?.features ?? []);
  const pickedFaceLit = pickedFace !== null && !operationVisual && selectedV2Feature?.id === `face:${String(pickedFace)}`;
  const shownPicks = useMemo<readonly ModelPick[]>(
    () => (multiPicks.length > 0 ? multiPicks
      : pickedFeature && pickedStillLit && !selectedNodeId ? [pickedFeature]
        : pickedFace !== null && pickedFaceLit ? [{ faceId: pickedFace }] : []),
    [multiPicks, pickedFeature, pickedStillLit, selectedNodeId, pickedFace, pickedFaceLit],
  );
  // What a modifier click adds to: the picks; else the one thing an ordinary click selected on the model, while the model still lights
  // it; else every instance of what is selected elsewhere (a row of the tree, a feature of the Features tab), so a click adds to that.
  const cardPicks = useMemo<ModelPick[]>(
    () => (multiPicks.length > 0 ? multiPicks
      : pickedFeature && pickedStillLit ? [pickedFeature]
        : pickedFace !== null && pickedFaceLit ? [{ faceId: pickedFace }]
          : picksOfHighlight(operationVisual?.highlight ?? selectedV2Feature, fg?.feature_graph_v2?.features ?? [])),
    [multiPicks, pickedFeature, pickedStillLit, pickedFace, pickedFaceLit, operationVisual, selectedV2Feature, fg],
  );
  // The faces no extracted feature owns: what the viewer's toggle lights, and what "select all such faces" chooses from.
  const facesOutsideFeatures = useMemo(() => facesInNoFeature(fg), [fg]);
  // The rest, one click away: the feature's other instances while some but not all are picked; for faces in no feature, every such
  // face of the same kind of surface (all the flats of a pin).
  const restOfFeature = unpickedInstances(cardPicks, fg?.feature_graph_v2?.features ?? []);
  const alikeFaces = cardPicks.length > 0 && cardPicks.every(isFacePick)
    ? looseFacesLike(loosePickedFaces(cardPicks), fg?.face_graph, facesOutsideFeatures?.faceIds ?? [])
    : [];
  const selectAllAction = restOfFeature > 0
    ? {
        label: `Select all ${String(instancePicks(cardPicks).length + restOfFeature)}`,
        title: 'Select every instance of this feature together',
        onClick: () => { selectPicks(completedPicks(cardPicks, fg?.feature_graph_v2?.features ?? [])); },
      }
    : alikeFaces.length > cardPicks.length
      ? {
          label: `Select all ${String(alikeFaces.length)} such faces`,
          title: 'Select every face of this kind that is in no feature, together',
          onClick: () => { selectPicks(alikeFaces.map((faceId) => ({ faceId }))); },
        }
      : null;
  const selectionDetail = pickNotice
    ? <SelectionNotice title={pickNotice.title} detail={pickNotice.detail} />
    : selectedFeatureCard
      ? <SelectedFeatureCard card={selectedFeatureCard} currencySymbol={pageCostSummary?.currencySymbol ?? '$'} {...(selectAllAction ? { action: selectAllAction } : {})} />
      : undefined;

  // The faces no extracted feature owns, for the viewer's "Faces in no feature" toggle: null without an analysis, and the toggle is not shown.
  const [showFacesInNoFeature, setShowFacesInNoFeature] = useState(false);
  // Whatever is selected (a tree row, a cost row, a feature or a face clicked on the model) is what the model lights, as before the toggle.
  // The toggle goes off with it: it never says on while its faces are not coloured.
  const selectionHighlight = operationVisual?.highlight ?? selectedV2Feature;
  useEffect(() => {
    if (selectionHighlight) setShowFacesInNoFeature(false);
  }, [selectionHighlight]);
  // Given to the viewer as any other highlight (highlightOccurrences), in a colour of its own (highlightColor).
  const facesInNoFeatureShown = useMemo(
    () => (showFacesInNoFeature && !selectionHighlight ? facesInNoFeatureHighlight(facesOutsideFeatures) : null),
    [showFacesInNoFeature, selectionHighlight, facesOutsideFeatures],
  );

  const faceMap = fg?.feature_graph_v2?.metadata?.face_map
    ?? fg?.machining_features?.face_map
    ?? null;

  // Real, engine-proven pull axes only (casting); empty for every other domain.
  const setupAxes = (fg?.summary?.castingSetupAxes ?? [])
    .filter((a): a is number[] => a.length === 3)
    .map((a) => [a[0]!, a[1]!, a[2]!] as [number, number, number]);

  const { data: dfmScores } = useDFMScores(item?.id);
  const selectedFeatureScores = dfmScores?.features.find((f) => f.featureId === selectedV2Feature?.id)?.occurrences;

  const isInjectionMolded = fg?.classification?.family === 'plastic_molded';

  useEffect(() => {
    if (!item?.file3dPath) return;
    let cancelled = false;
    setFile3dUrl(null);
    setFile3dUrlError(null);
    // A signed-URL lookup is tiny, but it queues behind the cost computations the page starts at the
    // same time; the default 15 s dev timeout turned that queueing into "could not be loaded".
    apiClient.get<{ url: string }>(`/bom-items/${itemId}/file-url/3d`, { timeout: 45_000, priority: 'high' })
      .then((r) => {
        if (cancelled) return;
        if (r?.url) setFile3dUrl(r.url);
        else setFile3dUrlError('No 3D model URL returned by server');
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        // Previously this catch swallowed every failure (timeout, expired signed
        // URL, 404, auth error) leaving file3dUrl permanently null with no
        // feedback — the UI would show "Loading 3D model…" forever since that
        // placeholder has no error state of its own. Surface the failure so the
        // user gets a message + retry instead of an infinite silent hang.
        const message = e instanceof ApiError ? e.getUserMessage() : 'Failed to load 3D model URL';
        setFile3dUrlError(message);
      });
    return () => { cancelled = true; };
  }, [itemId, item?.file3dPath, file3dUrlRetryToken]);

  useEffect(() => {
    setFile2dUrl(null);
    setFile2dFailed(false);
    if (!item?.file2dPath || !loadDrawing) return;
    // A download still in flight when the item or drawing changes is
    // cancelled, so it neither lands on the new one nor keeps downloading.
    const controller = new AbortController();
    const { signal } = controller;
    let blobUrl: string | null = null;
    apiClient.get<{ url: string }>(`/bom-items/${itemId}/file-url/2d`, { timeout: 45_000, priority: 'high', signal })
      .then(async (r) => {
        if (!r?.url) return;
        // Fetch as blob to bypass the file store's X-Frame-Options header
        const resp = await fetch(r.url, { signal });
        const blob = await resp.blob();
        // Cancelled while reading: the catch below ignores it.
        signal.throwIfAborted();
        blobUrl = URL.createObjectURL(blob);
        setFile2dUrl(blobUrl);
      })
      // The drawing failed to load: the viewer says there is none to show.
      .catch(() => {
        if (signal.aborted) return;
        setFile2dUrl(null);
        setFile2dFailed(true);
      });
    return () => {
      controller.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [itemId, item?.file2dPath, loadDrawing]);

  const toggleNode = (id: string) => { setExpandedNodes((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }); };

  const handleTreeSelect = useCallback((node: ProcessTreeNode, pick?: { additive: boolean }) => {
    // A click with Ctrl, Cmd or Shift held adds every feature instance the row stands for to what is picked (or takes them back when all
    // are picked already), as the same click on the model adds one. A row that stands for no feature is selected the ordinary way.
    if (pick?.additive) {
      const all = fg?.feature_graph_v2?.features ?? [];
      const lit = node.kind === 'operation' ? computeOperationVisual(node.label, all, faceMap ?? []) : computeFeatureNodeVisual(node, all, faceMap ?? []);
      const group = picksOfHighlight(lit?.highlight, all);
      if (group.length > 0) {
        selectPicks(toggleGroup(cardPicks, group));
        return;
      }
    }
    // A prior click on a Cost-tab "Feature breakdown" row (Cut path, Pierces...)
    // sets selectedDirectV2Feature, which wins top priority in the selectedV2Feature
    // memo — without clearing it here, it permanently masks every later Process
    // Tree selection (e.g. clicking a hole group would silently keep showing the
    // old cut-path highlight instead of that group's own occurrences).
    setSelectedDirectV2Feature(null);
    setPickedFeature(null);
    setPickedFace(null);
    setSelectedNodeId(node.id);
    // Plastic molding: the recognised features (the catalog operations in the tree point at them by id) highlight like feature_graph_v2 ones.
    const plasticGraph = (fg?.summary as { plasticFeatureGraph?: unknown } | undefined)?.plasticFeatureGraph;
    const plasticFeatures = isPlasticGraph(plasticGraph)
      ? plasticGraph.items.filter((i) => i.occurrences.some((o) => o.centroid)).map((i) => ({ id: i.id, feature_type: i.feature_type, occurrences: i.occurrences })) as unknown as FeatureNodeV2[]
      : [];
    const v2Features = [...(fg?.feature_graph_v2?.features ?? []), ...plasticFeatures];
    const fm = faceMap ?? [];
    if (node.kind === 'operation') {
      const visual = computeOperationVisual(node.label, v2Features, fm);
      setOperationVisual(visual);
      setVizLabel(visual ? getVizLabel(node) : null);
    } else if (node.kind === 'feature') {
      if (node.id === 'feat_im_undercut' || node.id === 'feat_im_undrafted') {
        // IM DFM highlighting — look up matching feature from feature_graph_v2
        const targetType = node.id === 'feat_im_undercut' ? 'im_undercut' : 'im_undrafted';
        const imFeature = v2Features.find((f) => f.feature_type === targetType);
        if (imFeature) {
          setOperationVisual({
            highlight: imFeature,
            color: node.id === 'feat_im_undercut' ? '#ef4444' : '#f97316',
          });
          setVizLabel(getVizLabel(node));
        } else {
          setOperationVisual(null);
          setVizLabel(null);
        }
      } else {
        const visual = computeFeatureNodeVisual(node, v2Features, fm);
        setOperationVisual(visual);
        setVizLabel(visual ? getVizLabel(node) : null);
      }
    } else {
      setOperationVisual(null);
      setVizLabel(null);
    }
  }, [fg, faceMap, cardPicks, selectPicks]);

  // A click on the empty space around the model takes the selection back: the row in the Manufacturing Process tree, a feature picked in
  // the Features tab, on a cost row or on the model, and with them the highlight on the model and what is shown about it.
  const clearSelection = useCallback(() => {
    setSelectedNodeId(null);
    setOperationVisual(null);
    setVizLabel(null);
    setSelectedMachiningFeatureKey(null);
    setSelectedDirectV2Feature(null);
    setSelectedOccurrenceIndex(null);
    setPickedFeature(null);
    setPickedFace(null);
    setPickNotice(null);
    setMultiPicks([]);
  }, []);

  // Click on the part in 3D -> select the feature occurrence that owns the picked B-Rep face (face_map). A machined part selects it in the
  // feature tree; every other part (a casting, a forging, a powder metal or sheet metal part) selects the occurrence's own row in the
  // Manufacturing Process tree, revealed and highlighted as a click on the row does (the instance itself when no row stands for it). A face no
  // feature owns says so beside the click.
  const handleBrepFacePick = useCallback((faceId: number, pick?: { additive: boolean }) => {
    const hit = findFeatureByFaceId(faceId, fg?.feature_graph_v2?.features ?? []);
    if (!hit) {
      // The face the engineer pointed at is in no extracted feature (a turned part's end face, say): the face itself is selected and lit, and
      // the card shows what the engine measured on it. Only an analysis with no face attributes falls back to the note.
      if (fg?.face_graph?.face_attributes[faceId]) {
        // With Ctrl, Cmd or Shift held the face joins what is picked (or leaves it): several such faces, or faces and features, together.
        if (pick?.additive) {
          selectPicks(togglePick(cardPicks, { faceId }));
          return;
        }
        setPickNotice(null);
        setOperationVisual(null);
        setVizLabel(null);
        setPickedFeature(null);
        setPickedFace(faceId);
        setSelectedDirectV2Feature({
          id: `face:${faceId}`,
          feature_type: 'PlanarFace' as FeatureNodeV2['feature_type'],
          occurrences: [{ centroid: [0, 0, 0], face_ids: [faceId] }],
        });
        return;
      }
      setPickNotice({
        title: 'Not part of an extracted feature',
        detail: 'The CAD analysis assigned this face to no feature. If it is a hole, pocket, slot or thread, the extraction missed it.',
      });
      return;
    }
    setPickNotice(null);
    setPickedFace(null);
    const picked = { featureId: hit.feature.id, occurrenceIndex: hit.occurrenceIndex };
    // A click with Ctrl, Cmd or Shift held adds this instance to what is picked on the model (or takes it back), and all are lit together.
    if (pick?.additive) {
      selectPicks(togglePick(cardPicks, picked));
      return;
    }
    if (fg?.machining_features) {
      // The click is the new selection: an operation row's highlight picked earlier in the tree (Bulk Milling lights every feature)
      // would otherwise stay on top of it and hide its card, so a face with no row of its own (a top or bottom face) seemed unpickable.
      setOperationVisual(null);
      setVizLabel(null);
      setSelectedDirectV2Feature(null);
      setSelectedMachiningFeatureKey(featureSelectionKey.occurrence(hit.feature.id, hit.occurrenceIndex));
      setPickedFeature(picked);
      return;
    }
    const path = tree ? treePathForOccurrence(tree, hit.feature.id, hit.occurrenceIndex) : null;
    const node = path && tree ? findNode(tree, path.at(-1)!) : null;
    if (path && node) {
      setExpandedNodes((prev) => new Set([...prev, ...path.slice(0, -1)]));
      handleTreeSelect(node);
    } else {
      // No row stands for this feature (a plain top or bottom face, say): the picked instance lights itself, rather than nothing happening.
      setOperationVisual(null);
      setVizLabel(null);
      setSelectedDirectV2Feature(resolveFeatureSelection(featureSelectionKey.occurrence(hit.feature.id, hit.occurrenceIndex), fg?.feature_graph_v2?.features ?? [], null));
    }
    // After handleTreeSelect, which forgets the last pick.
    setPickedFeature(picked);
  }, [fg, tree, handleTreeSelect, cardPicks, selectPicks]);
  // A click on a model with no face map: nothing to resolve it to, and the note says why.
  const handleModelPickWithoutFaces = useCallback(() => {
    const meshOnly = /\.(stl|obj)$/i.test(item?.file3dPath ?? '') && !item?.fileStepPath;
    setPickNotice(meshOnly
      ? { title: 'No CAD faces in this model', detail: 'An STL is a mesh of triangles with no faces or features to pick. Upload the STEP model to inspect what is extracted.' }
      : { title: 'Features not extracted yet', detail: 'This model has no feature analysis yet. It is analysed by itself: click a feature once the top bar says Analysed.' });
  }, [item]);
  // Turning the toggle on takes back what is selected, as a click on the empty space around the model does: the model lights one thing at a time.
  const toggleFacesInNoFeature = (on: boolean) => {
    if (on) clearSelection();
    setShowFacesInNoFeature(on);
  };
  const maximize = (id: PanelId | null) => { setMaximized((prev) => (prev === id ? null : id)); };

  if (isLoading) {
    return <div className="flex items-center justify-center h-screen text-sm text-muted-foreground">Loading…</div>;
  }
  // A specification line (a document the assembly lists with no 3D body) is not a part: no model, analysis or cost, only its page.
  if (item?.itemType === 'specification') {
    const parentId = item.parentItemId;
    return (
      <SpecificationView
        item={item}
        onBack={() => { router.push(`/projects/${projectId}/bom/${bomId}`); }}
        onOpenAssembly={parentId ? () => { router.push(`/projects/${projectId}/bom/${bomId}/items/${parentId}/manufacturing-intelligence`); } : undefined}
      />
    );
  }
  if (!item || !summary || !tree) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-3">
        <AlertCircle className="h-8 w-8 text-muted-foreground/40" />
        <p className="text-sm text-muted-foreground">Part not found.</p>
        <button onClick={() => { router.push(`/projects/${projectId}/bom/${bomId}`); }} className="text-sm text-primary underline">Return to BOM</button>
      </div>
    );
  }

  const badge = partProcessBadge(fg?.classification, typeof item.scenarioOverrides?.processGroup === 'string' ? item.scenarioOverrides.processGroup : null);

  const sharedHeader = (
    <header className="flex items-center gap-2 px-3 py-1.5 border-b shrink-0 bg-muted/10">
      {/* Floating (fixed) window: the CAD faces a calculator input was measured on */}
      {cadEvidence && (
        <CadEvidencePanel
          evidence={cadEvidence}
          fileUrl={file3dUrl}
          modelError={file3dUrlError}
          fileName={(item.file3dPath?.split('/').pop() ?? 'model').replace(/^\d+_/, '')}
          fileType={item.file3dPath?.split('.').pop() ?? 'stl'}
          faceMap={faceMap}
          sheetThickness={effectiveSheetThicknessMm(item)}
          {...(setupAxes.length ? { axes: setupAxes } : {})}
          onClose={() => { setCadEvidence(null); }}
        />
      )}
      <button onClick={() => { router.push(`/projects/${projectId}/bom/${bomId}`); }} className="p-1.5 rounded hover:bg-muted transition-colors shrink-0" title="Back to BOM">
        <ArrowLeft className="h-4 w-4" />
      </button>

      {/* Part name + number */}
      <div className="flex items-baseline gap-2 min-w-0 shrink mr-2">
        <h1 className="text-sm font-semibold truncate shrink-0 max-w-[200px]">{item.name}</h1>
        {item.partNumber && (
          <span className="text-xs text-muted-foreground truncate">{item.partNumber}</span>
        )}
      </div>

      {badge && (
        <span
          title={badge.title}
          className={`text-[10px] font-semibold px-2 py-0.5 rounded border shrink-0 ${badge.confidence != null ? confidenceCls(badge.confidence) : 'text-foreground bg-muted border-border'}`}
        >
          {badge.label}
        </span>
      )}

      <div className="w-px h-4 bg-border mx-0.5 shrink-0" />

      {/* The analysis starts by itself: this says where it stands */}
      <AnalysisStatusChip itemId={item.id} />
      {/* Where the part's geometry comes from: its CAD model, a model built from its drawing, or the drawing alone */}
      <GeometryStateChip itemId={item.id} />

      {isInjectionMolded && (
        <button
          type="button"
          onClick={() => { setFlowSimulationOpen(true); }}
          title="Simulate how the melt fills the cavity from a gate you place"
          className="flex items-center gap-1.5 text-[11px] px-2 py-1 rounded border border-border hover:bg-muted transition-colors shrink-0"
        >
          <Activity className="h-3 w-3" />
          Flow simulation
        </button>
      )}

    </header>
  );

  const actionToolbar = null;

  // In the viewer's header beside its 3D / 2D tabs, in both layouts: only for an analysed part, and only over the 3D model.
  const facesInNoFeatureToggle = facesOutsideFeatures && viewerTab === '3d' ? (
    <FacesInNoFeatureToggle
      faces={facesOutsideFeatures}
      checked={showFacesInNoFeature}
      onCheckedChange={toggleFacesInNoFeature}
    />
  ) : null;
  const facesInNoFeatureHint = facesOutsideFeatures && facesInNoFeatureShown && viewerTab === '3d'
    ? <FacesInNoFeatureHint faces={facesOutsideFeatures} />
    : null;

  // Shared by both panels' "click a detected feature to highlight it in the 3D
  // viewer" rows (Cost tab's Feature breakdown, and the Cost Guide's Detected
  // Geometry section) — one selection state, so highlighting from either panel
  // behaves identically.
  const onSelectHighlight = (node: FeatureNodeV2 | null) => {
    // The feature's own row in the Manufacturing Process tree is selected and revealed with it, so the tree and the
    // Selected panel show what the 3D model shows. A feature with no row in the tree selects none.
    // Which features the highlight shows, by its faces when the card built it under an id of its own (featuresOfHighlight).
    const path = treePathForFeature(tree, featuresOfHighlight(node, fg?.feature_graph_v2?.features));
    setSelectedNodeId(path?.at(-1) ?? null);
    if (path) setExpandedNodes((prev) => new Set([...prev, ...path.slice(0, -1)]));
    setSelectedDirectV2Feature(node);
    setSelectedOccurrenceIndex(null);
  };
  const costGuideProps = {
    item, fg, summary, batchSize, setBatchSize, productionLife, setProductionLife,
    processRouting, setProcessRouting, factory, setFactory,
    factoryDraft, setFactoryDraft: stageFactory, batchSizeDraft, setBatchSizeDraft, effectiveBatchSize,
    factoryRegions, shownRegion, setRegionDraft,
    batchSizeAuto, setBatchSizeAuto, resolvedInputs,
    applyScenario,
    onManualClick: () => { setRouteDialogOpen(true); },
    selectedManualRoute, onSelectHighlight,
    dfmScores,
  };
  const analysisProps = {
    projectId, addProcessRequest, onToolpath: setToolpathOverlay,
    item, fg, batchSize, productionLife, factory,
    selectedMachiningFeatureKey, onMachiningFeatureSelect: setSelectedMachiningFeatureKey,
    file3dUrl,
    onFile3dUrlExpired: () => { setFile3dUrlError(null); setFile3dUrlRetryToken((n) => n + 1); },
    activeTab: rightTab, onTabChange: setRightTab,
    treeProcessNames,
    onSelectHighlight, onShowEvidence: setCadEvidence, activeEvidenceLabel: cadEvidence?.fieldLabel ?? null,
  };
  const treeProps = { item, fg, tree, expanded: expandedNodes, selectedId: selectedNodeId, pickedIds: pickedRowIds, onToggle: toggleNode, onSelect: handleTreeSelect, factory, maximized, onMaximize: maximize };
  const driversProps = { tree, summary, fg, selectedId: selectedNodeId, onSelect: setSelectedNodeId, maximized, onMaximize: maximize, selectedHoleGroup, selectedBend, dfmWarnings: fg?.dfmWarnings ?? [], item, onSelectHighlight, driverImpacts: pageCostSummary?.driverImpacts, currencySymbol: pageCostSummary?.currencySymbol, processLines: pageCostSummary?.processLines, picks: shownPicks, pmiRecords };

  // ── Maximized view ──────────────────────────────────────────────────────────
  if (maximized) {
    const needsOuterHeader = maximized === 'left' || maximized === 'center' || maximized === 'right';
    const outerTitle: Partial<Record<PanelId, string>> = { left: 'Cost Guide', center: '3D Viewer', right: 'Analysis' };

    return (
      <div className="flex flex-col h-screen bg-background">
        {sharedHeader}
        {actionToolbar}
      <div className="flex-1 overflow-hidden flex flex-col min-h-0">
          {needsOuterHeader && (
            <PanelHeader title={outerTitle[maximized] ?? ''} panelId={maximized} maximized={maximized} onMaximize={maximize}>
              {maximized === 'center' && facesInNoFeatureToggle && <div className="flex justify-end">{facesInNoFeatureToggle}</div>}
            </PanelHeader>
          )}
          {maximized === 'center' && facesInNoFeatureHint}
          <div className="flex-1 overflow-hidden min-h-0 [&>div]:min-h-0 flex flex-col">
            {maximized === 'left' && <CostGuidePanel {...costGuideProps} />}
            {maximized === 'center' && (
              viewerTab === '2d' && file2dUrl
                ? <Drawing2d url={file2dUrl} path={item.file2dPath} />
                : file3dUrl
                  ? <ModelViewer key={file3dUrl} fileUrl={file3dUrl} fileName={(item.file3dPath?.split('/').pop() ?? 'model').replace(/^\d+_/, '')} fileType={item.file3dPath?.split('.').pop() ?? 'stl'} bomItemId={item.id}
                      highlightOccurrences={operationVisual?.highlight ?? selectedV2Feature ?? facesInNoFeatureShown}
                      toolpath={toolpathOverlay}
                      {...(operationVisual?.color ? { highlightColor: operationVisual.color } : facesInNoFeatureShown ? { highlightColor: FACES_IN_NO_FEATURE_COLOR } : {})}
                      selectedOccurrenceIndex={selectedOccurrenceIndex}
                      onOccurrenceSelect={setSelectedOccurrenceIndex}
                      {...(selectionDetail ? { selectionDetail } : {})}
                      {...(!faceMap?.length ? { onModelPickWithoutFaces: handleModelPickWithoutFaces } : {})}
                      faceMap={faceMap}
                      {...(item.featureGraph ? { annotationSource: item.featureGraph } : {})}
                      {...(pmiReviewProps ? { pmiReview: pmiReviewProps } : {})}
                      sheetThickness={effectiveSheetThicknessMm(item)}
                      {...(setupAxes.length ? { setupAxes } : {})}
                      {...(selectedFeatureScores !== undefined && !operationVisual ? { dfmOccurrenceScores: selectedFeatureScores } : {})}
                      {...(faceMap?.length ? { onBrepFacePick: handleBrepFacePick } : {})}
                      onEmptySpaceClick={clearSelection}
                      nestQuantity={batchSize}
                      nestSheetWidthMm={partCost?.blankSpec?.sheetWidthMm}
                      nestSheetLengthMm={partCost?.blankSpec?.sheetLengthMm}
                      nestKerfMm={partCost?.blankSpec?.kerfMm}
                      nestKerfSource={partCost?.blankSpec?.kerfSource}
                      nestEdgeMarginMm={partCost?.blankSpec?.edgeMarginMm}
                      nestSheetSource={partCost?.blankSpec?.sheetSource}
                      nestCandidateSheets={partCost?.blankSpec?.candidateSheets}
                      nestMaterialLabel={item.material ?? undefined}
                      nestGradeLabel={item.materialGrade ?? undefined}
                      processConflict={processChoiceConflict(item.featureGraph?.classification)}
                      flatPatternPartName={item.partName ?? item.name}
                      flatPatternOutlinePointsMm={item.featureGraph?.summary?.flatPatternOutlinePointsMm}
                      flatPatternHolesMm={item.featureGraph?.summary?.flatPatternHolesMm}
                      flatPatternOutlineSource={item.featureGraph?.summary?.flatPatternOutlineSource}
                      flatPatternBlanks={item.featureGraph?.summary?.flatPatternBlanks}
                      flatPatternBoundingLengthMm={item.featureGraph?.summary?.flatPatternBoundingLengthMm}
                      flatPatternBoundingWidthMm={item.featureGraph?.summary?.flatPatternBoundingWidthMm}
                      flatPatternCutLengthMm={item.cutLengthMm}
                      flatPatternBendCount={item.bendCount}
                      flatPatternHoleCount={item.holeCount}
                      flatPatternPierceCount={item.pierceCount}
                      flatPatternAreaMm2={item.flatPatternAreaMm2}
                    />
                  : <div className="flex flex-col items-center justify-center h-full gap-2 text-sm text-muted-foreground">
                      <span>{!item.file3dPath ? 'No 3D model' : file3dUrlError ? file3dUrlError : 'Loading…'}</span>
                      {item.file3dPath && file3dUrlError && (
                        <button
                          type="button"
                          onClick={() => { setFile3dUrlError(null); setFile3dUrlRetryToken((n) => n + 1); }}
                          className="text-xs font-medium text-primary hover:underline"
                        >
                          Retry
                        </button>
                      )}
                    </div>
            )}
            {maximized === 'right' && <AnalysisTabsPanel {...analysisProps} />}
            {maximized === 'process' && <ProcessTreePanel {...treeProps} />}
            {maximized === 'drivers' && <GeometricCostDriversPanel {...driversProps} />}
          </div>
        </div>
        {isInjectionMolded && <FlowSimulationDialog open={flowSimulationOpen} onClose={() => { setFlowSimulationOpen(false); }} itemId={item.id} partName={item.name} costFillTimeS={costedFillTimeS(partCost?.processLines)} runner={partCost?.injectionMolding?.runnerSystemType ?? null} />}
        <RouteSelectionDialog
          open={routeDialogOpen}
          onClose={() => {
            setRouteDialogOpen(false);
            if (!selectedManualRoute) setProcessRouting('auto');
          }}
          onApplied={() => { setRouteDialogOpen(false); }}
          partFamily={routingFamily}
          currentRouteId={selectedManualRoute?.id ?? null}
          existingCuttingRouteId={selectedManualRoute?.dynamicCuttingRouteId ?? null}
          existingSteps={selectedManualRoute?.dynamicSteps}
          onAddOperation={(op) => {
          // The builder closes as on Cancel (no route staged = back to Auto) and the Cost tab opens the new line.
          setAddProcessRequest({ ...op, key: Date.now() });
          setRightTab('cost');
          setRouteDialogOpen(false);
          if (!selectedManualRoute) setProcessRouting('auto');
        }}
          onSelectRoute={(route) => {
            // Staging only — nothing is written here. Apply Scenario performs
            // the real apply-route/apply-custom-route call (plus any pending
            // machine overrides) using whatever Digital Factory/Batch Size is
            // current at that moment. See the parent's applyScenario.
            setSelectedManualRoute(route);
            setProcessRouting('manual');
          }}
          cost={partCost ?? null}
          factory={scenarioDirty ? factoryDraft : factory}
          itemId={item?.id}
          // REQUEST batch size, not the display one. displayBatchSize falls back
          // to effectiveBatchSize (the value the server already resolved), so
          // passing it here gave the modal a different query key from every
          // other consumer on the page: the parent hooks fetch
          // ?location=USA while the modal fetched
          // ?location=USA&batchSize=250 for the identical question. Both are
          // cost-summary/route-comparison calls that take 12-17s on a real
          // part, so each interaction paid for two full recomputes.
          //
          // While a draft is pending the modal SHOULD price the draft, hence
          // the scenarioDirty branch; once applied it shares the parent key
          // exactly and React Query serves one fetch to everyone.
          batchSize={scenarioDirty ? (batchSizeDraft ?? undefined) : batchSize}
        />
      </div>
    );
  }

  // ── Default workbench layout ────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-screen bg-background">
      {sharedHeader}
      {actionToolbar}

      <div className="flex-1 overflow-hidden min-h-0">
        <PanelGroup id="mi-root" direction="horizontal" className="h-full">

          {/* LEFT: Cost Guide + 3D Viewer + Process Tree */}
          <Panel defaultSize={67} minSize={40} className="flex flex-col overflow-hidden">
            <PanelGroup id="mi-left-col" direction="vertical" className="h-full">

              {/* TOP ROW — 3D viewer + Cost Guide */}
              <Panel defaultSize={65} minSize={30}>
                <PanelGroup id="mi-top-row" direction="horizontal" className="h-full">

                  {/* Cost Guide */}
                  <Panel defaultSize={30} minSize={18} className="flex flex-col border-r overflow-hidden">
                    <PanelHeader title="Cost Guide" panelId="left" maximized={maximized} onMaximize={maximize} />
                    <div className="flex-1 overflow-hidden min-h-0">
                      <CostGuidePanel {...costGuideProps} />
                    </div>
                  </Panel>

                  <HResizeHandle />

                  {/* 3D / 2D Viewer */}
                  <Panel defaultSize={70} minSize={30} className="flex flex-col overflow-hidden">
                    <PanelHeader title="Viewer" panelId="center" maximized={maximized} onMaximize={maximize}>
                      <div className="flex items-center gap-2 min-w-0 w-full">
                        {/* filename — truncates if needed */}
                        <span className="text-[11px] text-muted-foreground truncate flex-1 min-w-0">
                          {viewerTab === '3d'
                            ? (vizLabel ? `Showing: ${vizLabel}` : (item.file3dPath?.split('/').pop() ?? '').replace(/^\d+_/, '').replace(/_/g, ' '))
                            : (item.file2dPath?.split('/').pop() ?? '').replace(/^\d+_/, '').replace(/_/g, ' ')}
                        </span>
                        {facesInNoFeatureToggle}
                        {/* 3D / 2D tab pills — right-aligned, only shown when the part has both a 3D model and a 2D drawing */}
                        {item.file2dPath && (!drawingOnly || drawingOnlyPdf) && (
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => { setViewerTab('3d'); }}
                              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                                viewerTab === '3d'
                                  ? 'bg-primary text-primary-foreground'
                                  : 'text-muted-foreground hover:text-foreground hover:bg-accent'
                              }`}
                            >
                              3D
                            </button>
                            <button
                              type="button"
                              onClick={() => { setViewerTab('2d'); }}
                              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                                viewerTab === '2d'
                                  ? 'bg-primary text-primary-foreground'
                                  : 'text-muted-foreground hover:text-foreground hover:bg-accent'
                              }`}
                            >
                              2D
                            </button>
                          </div>
                        )}
                      </div>
                    </PanelHeader>
                    {facesInNoFeatureHint}
                    <div className="relative flex-1 overflow-hidden min-h-0 bg-muted/10 [&>div]:min-h-0">
                      {viewerTab === '3d' ? (
                        file3dUrl ? (
                          <ModelViewer key={file3dUrl} fileUrl={file3dUrl}
                            fileName={(item.file3dPath?.split('/').pop() ?? 'model').replace(/^\d+_/, '')}
                            fileType={item.file3dPath?.split('.').pop() ?? 'stl'}
                            bomItemId={item.id}
                            highlightOccurrences={operationVisual?.highlight ?? selectedV2Feature ?? facesInNoFeatureShown}
                      toolpath={toolpathOverlay}
                            {...(operationVisual?.color ? { highlightColor: operationVisual.color } : facesInNoFeatureShown ? { highlightColor: FACES_IN_NO_FEATURE_COLOR } : {})}
                            selectedOccurrenceIndex={selectedOccurrenceIndex}
                            onOccurrenceSelect={setSelectedOccurrenceIndex}
                            {...(selectionDetail ? { selectionDetail } : {})}
                            {...(!faceMap?.length ? { onModelPickWithoutFaces: handleModelPickWithoutFaces } : {})}
                            faceMap={faceMap}
                            {...(item.featureGraph ? { annotationSource: item.featureGraph } : {})}
                      {...(pmiReviewProps ? { pmiReview: pmiReviewProps } : {})}
                            sheetThickness={effectiveSheetThicknessMm(item)}
                            {...(setupAxes.length ? { setupAxes } : {})}
                            {...(selectedFeatureScores !== undefined && !operationVisual ? { dfmOccurrenceScores: selectedFeatureScores } : {})}
                            {...(faceMap?.length ? { onBrepFacePick: handleBrepFacePick } : {})}
                            onEmptySpaceClick={clearSelection}
                            nestQuantity={batchSize}
                            nestSheetWidthMm={partCost?.blankSpec?.sheetWidthMm}
                            nestSheetLengthMm={partCost?.blankSpec?.sheetLengthMm}
                            nestKerfMm={partCost?.blankSpec?.kerfMm}
                            nestKerfSource={partCost?.blankSpec?.kerfSource}
                            nestEdgeMarginMm={partCost?.blankSpec?.edgeMarginMm}
                            nestSheetSource={partCost?.blankSpec?.sheetSource}
                            nestCandidateSheets={partCost?.blankSpec?.candidateSheets}
                            nestMaterialLabel={item.material ?? undefined}
                            nestGradeLabel={item.materialGrade ?? undefined}
                      processConflict={processChoiceConflict(item.featureGraph?.classification)}
                            flatPatternPartName={item.partName ?? item.name}
                            flatPatternOutlinePointsMm={item.featureGraph?.summary?.flatPatternOutlinePointsMm}
                            flatPatternHolesMm={item.featureGraph?.summary?.flatPatternHolesMm}
                            flatPatternOutlineSource={item.featureGraph?.summary?.flatPatternOutlineSource}
                      flatPatternBlanks={item.featureGraph?.summary?.flatPatternBlanks}
                            flatPatternBoundingLengthMm={item.featureGraph?.summary?.flatPatternBoundingLengthMm}
                            flatPatternBoundingWidthMm={item.featureGraph?.summary?.flatPatternBoundingWidthMm}
                            flatPatternCutLengthMm={item.cutLengthMm}
                            flatPatternBendCount={item.bendCount}
                            flatPatternHoleCount={item.holeCount}
                            flatPatternPierceCount={item.pierceCount}
                            flatPatternAreaMm2={item.flatPatternAreaMm2}
                          />
                        ) : drawingOnlyPdf ? (
                          <DrawingModelPanel item={item} />
                        ) : !item.file3dPath && item.itemType !== 'child_part' ? (
                          // An assembly has no model of its own: it is shown from the models of its parts, with explode and selection.
                          <AssemblyViewer bomId={item.bomId} assemblyId={item.id} highlightedIds={componentIdsUnder(selectedNodeId ? findNode(tree, selectedNodeId) : null)} onPickPart={(itemIds) => { const row = findComponentNode(tree, itemIds); if (row) handleTreeSelect(row); }} />
                        ) : (
                          <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground">
                            <AlertCircle className="h-8 w-8 opacity-30" />
                            <span className="text-sm">
                              {modelViewerMessage(item, file3dUrlError)}
                            </span>
                            {item.file3dPath && file3dUrlError && (
                              <button
                                type="button"
                                onClick={() => { setFile3dUrlError(null); setFile3dUrlRetryToken((n) => n + 1); }}
                                className="text-xs font-medium text-primary hover:underline"
                              >
                                Retry
                              </button>
                            )}
                          </div>
                        )
                      ) : (
                        file2dUrl ? (
                          <Drawing2d url={file2dUrl} path={item.file2dPath} />
                        ) : (
                          <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground">
                            <AlertCircle className="h-8 w-8 opacity-30" />
                            <span className="text-sm">
                              {item.file2dPath && !file2dFailed ? 'Loading 2D drawing…' : 'No 2D drawing attached'}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  </Panel>

                </PanelGroup>
              </Panel>

              <VResizeHandle />

              {/* BOTTOM: Process Tree + Geometric Cost Drivers */}
              <Panel defaultSize={35} minSize={15} className="flex overflow-hidden border-t">
                <PanelGroup id="mi-bottom-row" direction="horizontal" className="h-full w-full">

                  <Panel defaultSize={55} minSize={25} className="flex flex-col overflow-hidden">
                    <ProcessTreePanel {...treeProps} />
                  </Panel>

                  <HResizeHandle />

                  <Panel defaultSize={45} minSize={18} className="flex flex-col overflow-hidden">
                    <GeometricCostDriversPanel {...driversProps} />
                  </Panel>

                </PanelGroup>
              </Panel>

            </PanelGroup>
          </Panel>

          <HResizeHandle />

          {/* RIGHT: Analysis — full height */}
          <Panel defaultSize={33} minSize={18} className="flex flex-col overflow-hidden border-l">
            <PanelHeader title="Analysis" panelId="right" maximized={maximized} onMaximize={maximize} />
            <div ref={rightPanelScrollRef} className="flex-1 overflow-y-auto overflow-x-hidden min-h-0">
              <AnalysisTabsPanel {...analysisProps} />
            </div>
          </Panel>

        </PanelGroup>
      </div>
      {isInjectionMolded && <FlowSimulationDialog open={flowSimulationOpen} onClose={() => { setFlowSimulationOpen(false); }} itemId={item.id} partName={item.name} costFillTimeS={costedFillTimeS(partCost?.processLines)} runner={partCost?.injectionMolding?.runnerSystemType ?? null} />}
      <RouteSelectionDialog
        open={routeDialogOpen}
        onClose={() => {
          setRouteDialogOpen(false);
          if (!selectedManualRoute) setProcessRouting('auto');
        }}
        onApplied={() => { setRouteDialogOpen(false); }}
        partFamily={routingFamily}
        currentRouteId={selectedManualRoute?.id ?? null}
        existingCuttingRouteId={selectedManualRoute?.dynamicCuttingRouteId ?? null}
        existingSteps={selectedManualRoute?.dynamicSteps}
        onAddOperation={(op) => {
          // The builder closes as on Cancel (no route staged = back to Auto) and the Cost tab opens the new line.
          setAddProcessRequest({ ...op, key: Date.now() });
          setRightTab('cost');
          setRouteDialogOpen(false);
          if (!selectedManualRoute) setProcessRouting('auto');
        }}
        onSelectRoute={(route) => {
          // Staging only — nothing is written here. Apply Scenario performs
          // the real apply-route/apply-custom-route call (plus any pending
          // machine overrides) using whatever Digital Factory/Batch Size is
          // current at that moment. See the parent's applyScenario.
          setSelectedManualRoute(route);
          setProcessRouting('manual');
        }}
        cost={partCost ?? null}
        factory={scenarioDirty ? factoryDraft : factory}
        itemId={item?.id}
        // Same request-vs-display distinction as the other render site above.
        batchSize={scenarioDirty ? (batchSizeDraft ?? undefined) : batchSize}
      />
    </div>
  );
}
