import {
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type { CamSetupPlan } from '@/lib/cam/nc-programs';
import type { SandGatingLayout } from '@/lib/casting/gating-layout';
import type { CalculatorRun } from '@/lib/costing/sand-calculations';
import { apiClient, ApiError } from '../client';
import { inAnalysisSlot, startWhenFree } from '../analysis-queue';
import { analysisStatusKey } from './useAnalysisStatus';
import type { ConvertedFile } from '../cad-uploads';
import { useAuthEnabledWith } from './useAuthEnabled';
import { toast } from 'sonner';
import { runProtectedJob } from '@/lib/auth/session-idle/protected-jobs';
import { DEFAULT_FACTORY } from '@/lib/scenario/default-factory';
import type {
  FeatureGraph,
  DFMScoresResponse,
  OccurrenceScore,
} from '@/lib/types/manufacturing';
import type { SourceRef } from '@/lib/calculators/input-source';
import type { MachiningAllowanceSummary } from './useMachiningAllowance';

export type { OccurrenceScore };

export interface BOMItem {
  id: string;
  bomId: string;
  name: string;
  partNumber?: string;
  description?: string;
  itemType: 'assembly' | 'sub_assembly' | 'child_part' | 'specification';
  quantity: number;
  annualVolume: number | null;
  unit?: string;
  material?: string;
  materialGrade?: string;
  bomLevel?: string;
  materialId?: string;
  makeBuy?: 'make' | 'buy';
  unitCost?: number;
  computedCost?: number;
  computedCostCurrency?: string;
  parentItemId?: string;
  sortOrder: number;
  file3dPath?: string;
  file2dPath?: string;
  fileDxfPath?: string;
  fileBoardPath?: string;
  fileStepPath?: string;
  instancePlacements?: number[][];
  createdAt: string;
  updatedAt: string;
  weight?: number;
  unitWeight?: number;
  maxLength?: number;
  length?: number;
  maxWidth?: number;
  width?: number;
  maxHeight?: number;
  height?: number;
  surfaceArea?: number;
  toleranceGrade?: string;
  surfaceFinish?: string;
  heatTreatment?: string;
  hardness?: string;
  leadTime?: string;
  revision?: string;
  qualityStandard?: string;
  inspectionLevel?: string;
  volume?: number;
  thumbnailUrl?: string;
  partName?: string;
  featureGraph?: FeatureGraph;
  familyClassification?: string;
  familyConfidence?: number;
  // costing calculation; absent/cleared falls through to the real CAD value.
  scenarioOverrides?: Record<string, unknown>;
  resolvedCostingInputs?: ResolvedCostingInputs;
  sheetThicknessMm?: number;
  cutLengthMm?: number;
  bendCount?: number;
  holeCount?: number;
  pierceCount?: number;
  flatPatternAreaMm2?: number;
  materialSource?: string;
  materialConfidence?: number;
  surfaceFinishRa?: number;
  surfaceFinishConfidence?: number;
  coating?: string;
  coatingConfidence?: number;
  complexity?: string;
  tightestToleranceMm?: number;
  toleranceConfidence?: number;
  drawingIntelligence?: import('@/lib/api/vave').DrawingAnalysisResult;
  validationConfig?: {
    solverType: 'fea_plastic_elastic' | 'fea_elastic_only' | 'geometric_unfolding';
    surfaceForFlattening: 'mid_surface' | 'larger_area' | 'smaller_area';
    fillHolesInBlanks: boolean;
  } | null;
}

export interface MaterialDensityResult {
  densityGCm3: number | null;
  materialName: string | null;
  materialGrade: string | null;
}

export function useMaterialDensity(grade: string | null | undefined) {
  return useQuery({
    queryKey: ['material-density', grade ?? null],
    queryFn: () =>
      apiClient.get<MaterialDensityResult>(
        `/bom-items/material-density?grade=${encodeURIComponent(grade as string)}`,
      ),
    enabled: useAuthEnabledWith(!!grade?.trim()),
    staleTime: 10 * 60 * 1000,
    retry: 1,
  });
}

export interface CreateBOMItemDto {
  bomId: string;
  name: string;
  partNumber: string;
  description?: string | undefined;
  itemType: 'assembly' | 'sub_assembly' | 'child_part' | 'specification';
  quantity: number;
  annualVolume?: number | undefined;
  unit?: string | undefined;
  material?: string | undefined;
  materialGrade?: string | undefined;
  makeBuy?: 'make' | 'buy' | undefined;
  unitCost?: number | undefined;
  parentItemId?: string | undefined;
  sortOrder?: number | undefined;
  weight?: number | undefined;
  maxLength?: number | undefined;
  maxWidth?: number | undefined;
  maxHeight?: number | undefined;
  surfaceArea?: number | undefined;
  volume?: number | undefined;
}

export interface UpdateBOMItemDto {
  name?: string | undefined;
  partNumber?: string | undefined;
  description?: string | undefined;
  itemType?: 'assembly' | 'sub_assembly' | 'child_part' | 'specification' | undefined;
  quantity?: number | undefined;
  annualVolume?: number | undefined;
  unit?: string | undefined;
  material?: string | undefined;
  materialGrade?: string | undefined;
  materialSource?: string | undefined;
  bomLevel?: string | undefined;
  makeBuy?: 'make' | 'buy' | undefined;
  unitCost?: number | undefined;
  parentItemId?: string | undefined;
  sortOrder?: number | undefined;
  weight?: number | undefined;
  maxLength?: number | undefined;
  maxWidth?: number | undefined;
  maxHeight?: number | undefined;
  surfaceArea?: number | undefined;
  volume?: number | undefined;
  validationConfig?: {
    solverType: 'fea_plastic_elastic' | 'fea_elastic_only' | 'geometric_unfolding';
    surfaceForFlattening: 'mid_surface' | 'larger_area' | 'smaller_area';
    fillHolesInBlanks: boolean;
  } | null;
}

const bomItemKeys = {
  all: ['bom-items'] as const,
  lists: () => [...bomItemKeys.all, 'list'] as const,
  list: (bomId?: string) => [...bomItemKeys.lists(), bomId] as const,
  details: () => [...bomItemKeys.all, 'detail'] as const,
  detail: (id: string) => [...bomItemKeys.details(), id] as const,
};

export const BOM_ITEMS_PAGE_MAX = 1000;

export function useBOMItems(bomId?: string) {
  return useQuery({
    queryKey: bomItemKeys.list(bomId),
    queryFn: async () => {
      if (!bomId) return { items: [] };
      return apiClient.get<{ items: BOMItem[] }>(
        `/bom-items?bomId=${encodeURIComponent(bomId)}&limit=${BOM_ITEMS_PAGE_MAX}`,
      );
    },
    enabled: useAuthEnabledWith(!!bomId),
    staleTime: 2 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
  });
}

export function useBOMItem(itemId?: string) {
  return useQuery({
    queryKey: bomItemKeys.detail(itemId!),
    queryFn: async () => {
      return apiClient.get<BOMItem>(`/bom-items/${itemId}`);
    },
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 1000 * 60 * 2,
  });
}

export function invalidateBOMItemUpdateQueries(
  queryClient: QueryClient,
  data: BOMItem,
): void {
  queryClient.setQueryData(bomItemKeys.detail(data.id), data);
  queryClient.invalidateQueries({ queryKey: bomItemKeys.list(data.bomId) });
  queryClient.invalidateQueries({ queryKey: bomItemKeys.detail(data.id) });
  queryClient.invalidateQueries({ queryKey: ['bom-items', data.id, 'cost-summary'] });
  queryClient.invalidateQueries({ queryKey: ['bom-items', data.id, 'route-comparison'] });
  queryClient.invalidateQueries({ queryKey: ['bom-items', data.id, 'dfm-scores'] });
  queryClient.invalidateQueries({ queryKey: ['bom-items', data.id, 'plastic-dfm'] });
  queryClient.invalidateQueries({ queryKey: ['bom-items', data.id, 'part-summary'] });
  void queryClient.invalidateQueries({ queryKey: analysisStatusKey(data.id) });
}

export function invalidateBOMItemReanalysisQueries(
  queryClient: QueryClient,
  data: BOMItem,
): void {
  invalidateBOMItemUpdateQueries(queryClient, data);
  queryClient.invalidateQueries({ queryKey: ['bom-items', data.id, 'true-nest'] });
  queryClient.invalidateQueries({ queryKey: ['bom-items', data.id, 'machining-need'] });
}

export function useReanalyzeBOMItem(itemId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      try {
        return await apiClient.post<BOMItem>(
          `/bom-items/${itemId}/reanalyze`,
          undefined,
          { timeout: 180_000 },
        );
      } catch (error: unknown) {
        if (error instanceof ApiError && error.code === 'drawing_not_read') {
          return apiClient.post<BOMItem>(
            `/drawing-readings/parts/${itemId}/readings`,
            undefined,
            { timeout: 240_000 },
          );
        }
        throw error;
      }
    },
    onSuccess: (data) => {
      invalidateBOMItemReanalysisQueries(queryClient, data);
      toast.success('CAD analysis re-run');
    },
    onError: (error: unknown) => {
      toast.error(
        error instanceof ApiError
          ? error.getUserMessage()
          : 'Could not re-run the CAD analysis',
      );
    },
  });
}

export function useUpdateBOMItem() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateBOMItemDto }) => {
      return apiClient.put<BOMItem>(`/bom-items/${id}`, data);
    },
    onSuccess: async (data) => {
      if (data) invalidateBOMItemUpdateQueries(queryClient, data);
    },
    onError: (error: any) => {
      const status = error?.status || error?.response?.status;
      if (status === 400) {
        toast.error('Please check that all BOM item information is valid.');
      } else if (status === 404) {
        toast.error('This BOM item no longer exists. It may have been deleted.');
      } else if (status === 409) {
        toast.error('Another user is editing this item. Please refresh and try again.');
      } else if (status === 403) {
        toast.error('You do not have permission to edit this BOM item.');
      } else if (status === 422) {
        toast.error('Please ensure quantity and volume are valid numbers.');
      } else {
        toast.error('Unable to update BOM item. Please try again or contact support.');
      }
    },
  });
}

export function usePatchScenarioOverrides() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) => {
      return apiClient.patch<BOMItem>(`/bom-items/${id}/scenario-overrides`, patch);
    },
    onSuccess: (data) => {
      if (data) {
        queryClient.invalidateQueries({ queryKey: bomItemKeys.detail(data.id) });
        queryClient.invalidateQueries({
          queryKey: ['bom-items', data.id, 'cost-summary'],
        });
        queryClient.invalidateQueries({
          queryKey: ['bom-items', data.id, 'route-comparison'],
        });
        void queryClient.invalidateQueries({ queryKey: analysisStatusKey(data.id) });
      }
    },
    onError: () => {
      toast.error('Failed to save override. Please try again.');
    },
  });
}

export interface AutoFillGeometry {
  volume: number;
  surfaceArea: number;
  boundingBox: { length: number; width: number; height: number };
  holeCount: number;
  pocketCount: number;
  thinWallCount: number;
  weight: number;
  bendCount: number;
  cutLengthMm: number;
  sheetThicknessMm: number;
  pierceCount: number;
  flatPatternAreaMm2: number;
  holeDiameters: number[];
  bendRadii: number[];
}

export interface AutoFillSuggestions {
  name: string;
  partNumber: string;
  materialGrade: string;
  materialId: string | null;
  density: number | null;
  processType: string | null;
  suggestedMachine: string | null;
  familyClassification: string | null;
  familyConfidence: number | null;
}

export interface AutoFillResponse {
  fileName: string;
  geometry: AutoFillGeometry;
  suggestions: AutoFillSuggestions;
  featureGraph?: FeatureGraph;
}

const _analyzeInFlight = new Map<string, Promise<AutoFillResponse>>();

const ANALYZE_POLL_INTERVAL_MS = 3000;
const ANALYZE_MAX_WAIT_MS = 10 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface MeasureResponse {
  suggestions: { name: string; partNumber: string };
  geometry: {
    volume: number;
    surfaceArea: number;
    boundingBox: { length: number; width: number; height: number };
  };
  converted?: ConvertedFile;
}

export async function measureForAutoFill(file: File): Promise<MeasureResponse> {
  const form = new FormData();
  form.append('file', file);
  return apiClient.uploadFiles<MeasureResponse>('/bom-items/measure-for-autofill', form);
}

export async function analyzeForAutoFill(
  file: File,
  familyHint?: string,
): Promise<AutoFillResponse> {
  const key = `${file.name}:${file.size}:${familyHint ?? ''}`;
  const existing = _analyzeInFlight.get(key);
  if (existing) return existing;

  const form = new FormData();
  form.append('file', file);
  if (familyHint) form.append('familyHint', familyHint);
  const promise = runProtectedJob('cad-autofill', () =>
    inAnalysisSlot(async () => {
      const { jobId } = await startWhenFree(
        () =>
          apiClient.uploadFiles<{ jobId: string }>(
            '/bom-items/autofill-analysis-jobs',
            form,
          ),
        sleep,
      );
      if (!jobId) throw new Error('No job started for auto-fill analysis');

      const deadline = Date.now() + ANALYZE_MAX_WAIT_MS;
      while (Date.now() < deadline) {
        const status = await apiClient.get<{
          status: 'processing' | 'ready' | 'error';
          result?: AutoFillResponse;
          error?: string;
        }>(`/bom-items/autofill-analysis-jobs/${jobId}`);
        if (!status) throw new Error('No response from auto-fill analysis');
        if (status.status === 'ready') {
          if (!status.result) throw new Error('No response from auto-fill analysis');
          return status.result;
        }
        if (status.status === 'error') {
          throw new Error(status.error ?? 'Analysis failed');
        }
        await sleep(ANALYZE_POLL_INTERVAL_MS);
      }
      throw new Error('Analysis timed out');
    }),
  ).finally(() => _analyzeInFlight.delete(key));

  _analyzeInFlight.set(key, promise);
  return promise;
}

export function useDFMScores(bomItemId?: string) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'dfm-scores'],
    queryFn: async () =>
      apiClient.get<DFMScoresResponse>(`/bom-items/${bomItemId}/dfm-scores`),
    enabled: useAuthEnabledWith(!!bomItemId),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export type PartSummaryCostCategoryKey =
  'material' | 'labor' | 'overhead' | 'setup' | 'investment' | 'other';
export interface PartSummary {
  currency: 'USD';
  basis: 'applied' | 'none';
  component: {
    roughMassKg: number | null;
    finishMassKg: number | null;
    lengthMm: number | null;
    widthMm: number | null;
    heightMm: number | null;
    surfaceAreaMm2: number | null;
    volumeMm3: number | null;
  };
  production: {
    digitalFactory: {
      primary: string | null;
      secondary: string | null;
      toolshop: string | null;
    };
    annualVolume: number | null;
    batchSize: number | null;
    productionLifeYears: number | null;
    lifetimeVolume: number | null;
  };
  material: {
    catalog: string | null;
    name: string | null;
    stock: string | null;
    composition: string | null;
    utilizationPct: number | null;
    unitCostUsdPerKg: number | null;
  };
  costByCategory: Array<{
    key: PartSummaryCostCategoryKey;
    label: string;
    usd: number;
    pct: number | null;
  }>;
  costByProcess: Array<{ process: string; usd: number; pct: number | null }>;
  costs: {
    piecePartCostUsd: number | null;
    fullyBurdenedCostUsd: number | null;
    totalCapitalInvestmentsUsd: number | null;
    targetCostUsd: number | null;
    varianceToTargetCostPct: number | null;
    targetMassKg: number | null;
    varianceToTargetMassPct: number | null;
  };
  notModelled: Partial<
    Record<
      | 'secondaryFactory'
      | 'toolshop'
      | 'stock'
      | 'fullyBurdenedCost'
      | 'targetCost'
      | 'targetMass',
      string
    >
  >;
  uncosted: string[];
}

export type DesignGuidanceSeverity = 'critical' | 'major' | 'minor';
export interface DesignGuidanceItem {
  label: string;
  detail: string | null;
  severity: DesignGuidanceSeverity | null;
  occurrences: { featureId: string; occurrenceIndex: number }[];
  faces: number[];
}
export interface DesignGuidanceRange {
  value: number | null;
  min: number | null;
  max: number | null;
}
export interface DesignGuidance {
  family: string;
  processGroup: string | null;
  costDrivers: { count: number | null; items: DesignGuidanceItem[] };
  material: {
    name: string | null;
    currency: string;
    costPerCm3: DesignGuidanceRange;
    massKg: DesignGuidanceRange;
    comparedWith: number;
    comparedGroups: string[];
  };
  thickness: {
    recommendedMinMm: number | null;
    recommendedMaxMm: number | null;
    partMinMm: number | null;
    partMaxMm: number | null;
    maxMinRatio: number | null;
    source: string | null;
    items: DesignGuidanceItem[];
  };
  moldTooling: {
    slides: number | null;
    lifters: number | null;
    cores: number | null;
    items: DesignGuidanceItem[];
  } | null;
  machining: {
    routing: string | null;
    scrapPct: number | null;
    machinedFeatures: number | null;
    items: DesignGuidanceItem[];
  } | null;
  tolerances: {
    withTolerances: number | null;
    drivingMachining: number | null;
    drivingFinishing: number | null;
    items: DesignGuidanceItem[];
    machiningItems: DesignGuidanceItem[];
    finishingItems: DesignGuidanceItem[];
    heldByOperations: number | null;
    heldItems: DesignGuidanceItem[];
    needsReview: number | null;
    reviewItems: DesignGuidanceItem[];
  };
  setups: {
    count: number | null;
    perpendicular: number | null;
    oblique: number | null;
    fewFeatureSetups: number | null;
    fewFeatureLimit: number;
    items: DesignGuidanceItem[];
  } | null;
  holesAndFillets: {
    holeDiametersMm: number[];
    filletRadiiMm: number[];
    nonStandardTools: number | null;
    holeItems: DesignGuidanceItem[];
    filletItems: DesignGuidanceItem[];
    nonStandardItems: DesignGuidanceItem[];
  } | null;
  notModelled: Partial<Record<string, string>>;
}

export function useDesignGuidance(bomItemId: string | undefined) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'design-guidance'],
    queryFn: async () =>
      apiClient.get<DesignGuidance>(`/bom-items/${bomItemId}/design-guidance`),
    enabled: useAuthEnabledWith(!!bomItemId),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function usePartSummary(bomItemId: string | undefined) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'part-summary'],
    queryFn: async () =>
      apiClient.get<PartSummary>(`/bom-items/${bomItemId}/part-summary`),
    enabled: useAuthEnabledWith(!!bomItemId),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export type PlasticDfmSeverity = 'Critical' | 'Major' | 'Minor';
export interface PlasticDfmFinding {
  rule: string;
  title: string;
  severity: PlasticDfmSeverity;
  measured: number;
  threshold: number;
  comparison: '<' | '>';
  unit: string | null;
  note: string | null;
  count: number;
  featureIds: string[];
  faces: number[];
  label: string;
}
export interface PlasticDfmView {
  status: 'ok' | 'no_analysis' | 'unavailable';
  result: {
    rulesetVersion: string;
    process: string;
    materialType: string | null;
    findings: PlasticDfmFinding[];
    passed: string[];
    notEvaluated: Array<{ rule: string; reason: string }>;
    notes: string[];
  } | null;
  reasons: string[];
}

export function usePlasticDfm(bomItemId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'plastic-dfm'],
    queryFn: async () =>
      apiClient.get<PlasticDfmView>(`/bom-items/${bomItemId}/plastic-dfm`),
    enabled: useAuthEnabledWith(!!bomItemId && enabled),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export type MachiningDfmSeverity = 'critical' | 'major' | 'minor';
export interface MachiningDfmFinding {
  rule: string;
  severity: MachiningDfmSeverity;
  label: string;
  limit: string;
  source: string;
  recommendation: string;
  featureIds: string[];
  occurrences: { featureId: string; occurrenceIndex: number }[];
  faces: number[];
  check?: string;
}
export interface MachiningDfmCheck {
  rule: string;
  name: string;
  limit: string;
  source: string;
  status: 'passed' | 'failed' | 'not_evaluated';
  detail: string;
}
export interface MachiningDfmView {
  status: 'ok' | 'no_analysis';
  result: { findings: MachiningDfmFinding[]; checks: MachiningDfmCheck[] } | null;
  reasons: string[];
}

export function useMachiningDfm(bomItemId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'machining-dfm'],
    queryFn: async () =>
      apiClient.get<MachiningDfmView>(`/bom-items/${bomItemId ?? ''}/machining-dfm`),
    enabled: useAuthEnabledWith(!!bomItemId && enabled),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useForgingDfm(bomItemId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'forging-dfm'],
    queryFn: async () =>
      apiClient.get<MachiningDfmView>(`/bom-items/${bomItemId ?? ''}/forging-dfm`),
    enabled: useAuthEnabledWith(!!bomItemId && enabled),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export type CapabilitySource = 'imported' | 'seed' | 'default_class';
export type AvailabilityStatus =
  'available' | 'maintenance' | 'down' | 'retired' | 'commissioning';

export interface MachineCapability {
  maxXMm: number | null;
  maxYMm: number | null;
  maxZMm: number | null;
  maxDiameterMm: number | null;
  maxLengthMm: number | null;
  maxTonnage: number | null;
  maxThicknessMm: number | null;
  maxWorkpieceWeightKg: number | null;
  powerKw: number | null;
  maxThicknessMsMm: number | null;
  maxThicknessSsMm: number | null;
  maxThicknessAlMm: number | null;
  maxThicknessCuMm: number | null;
  cuttableMaterials: string[] | null;
}

export interface MachineCandidate {
  machineId: string | null;
  machineName: string | null;
  commodityCode: string | null;
  processGroup: string | null;
  machineClass: string;
  hourlyRate: number;
  utilizationPct: number;
  scheduledLoadPct: number | null;
  availabilityStatus: AvailabilityStatus;
  nextAvailableAt: string | null;
  maintenanceWindowStart: string | null;
  maintenanceWindowEnd: string | null;
  capability: MachineCapability;
  capabilitySource: CapabilitySource;
  capabilityVersion: number | null;
  preferred?: boolean | null;
  virtual?: boolean | null;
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

export interface MachineSelectionResult {
  balanced: MachineRecommendation;
  cheapest: MachineRecommendation;
  alternatives: MachineCandidate[];
  confidence: number;
  requirement: { kind: string } & Record<string, unknown>;
  allowOverride: true;
  overridden: boolean;
  availabilityWarning?: string;
  ranking?: MachineRankEntry[];
  rejected?: Array<{
    machineId: string | null;
    machineName: string | null;
    reasons: string[];
  }>;
  steps?: Array<{
    rule: 'capable' | 'virtual' | 'preferred' | 'spindle' | 'cheapest';
    count: number;
    text: string;
  }>;
  decision?: {
    winnerId: string | null;
    runnerUpId: string | null;
    decidingFactor:
      'cost' | 'fit' | 'name' | 'only_capable' | 'only_in_pool' | 'override';
  };
}

export interface MachineRankEntry {
  machineId: string | null;
  machineName: string | null;
  hourlyRate: number;
  preferred: boolean | null;
  virtual: boolean | null;
  inPool: boolean;
  fit: number;
  costPerPart?: number;
}

export interface GdtCallout {
  type: string;
  toleranceMm: number;
  datum: string;
  confidence: number | null;
  source: 'step_pmi' | 'drawing';
  faceIds: string[];
}

export type MismatchStatus = 'match' | 'mismatch' | 'drawing_only' | 'cad_only';
export type MismatchSeverity = 'critical' | 'warning' | 'info';

export interface FactMismatch {
  fact: string;
  label: string;
  drawingValue: string;
  cadValue: string;
  status: MismatchStatus;
  severity: MismatchSeverity;
  message: string;
  v2FeatureIds?: string[];
}

export interface CatalogOperation {
  operations: string[];
  featureType: string;
  variant: string;
  diameterMm: number | null;
  count: number;
  featureIds: string[];
  status: 'resolved' | 'undecided' | 'infeasible';
  children: { operation: string; featureType: string; featureFaceIds?: number[][] }[];
  reason?: string;
  featureFaceIds?: number[][];
}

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

export interface CalculationTraceStep {
  fieldName: string;
  displayLabel: string;
  kind: 'input' | 'calculated';
  value: number | string | null;
  unit?: string | null;
  source?: string;
  formula?: string;
  stepType?: 'physics' | 'lookup';
  override?: { original: number | null; reason: string };
  evidence?: string;
  ref?: SourceRef;
  group?: string;
  groupField?: string;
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

export interface ProcessLineCost {
  process: string;
  otherCostPerPartUsd?: number;
  otherCostDetail?: string;
  processGroup?: string;
  processRoute?: string;
  operation?: string;
  stockStep?: boolean;
  setupCost: number;
  runCost: number;
  totalCost: number;
  cycleTimeMin: number;
  setupTimeMin?: number;
  setupTimeSource?: 'calculator' | 'machine' | 'operation_lookup' | 'workholder' | 'none';
  operators?: number | null;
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
  labourRateSource?: 'mhr_machine_specific' | 'no_lhr_rate' | null;
  machineSelection?: MachineSelectionResult;
  machineChoice?: MachineChoiceDto;
  mhrId?: string | null;
  benchmarkMhrId?: string | null;
  featureBreakdown?: FeatureOp[];
  camTime?: {
    source: 'uploaded' | 'generated';
    programs: string[];
    machineName: string | null;
    operations: {
      name: string;
      program: string;
      timeSec: number;
      holes: number;
      operation?: string;
      faceIds?: number[];
      place?: number;
      setup?: { number: number; index: number };
    }[];
    calculatorMin: number | null;
    unreachedPct: number;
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
  catalogOperations?: CatalogOperation[];
  actsOnWholePart?: boolean;
  setups?: { count: number; basis: string };
  formsPartFeatures?: boolean;
  gdtCallouts?: GdtCallout[];
  calculationTrace?: CalculationTraceStep[];
  lookupMatches?: Record<string, { table: string; row: Record<string, string | number> }>;
  calculatorId?: string;
  calculatorVersion?: number;
  calculatorName?: string;
  physicsGap?: PhysicsGap;
  confidence?: ConfidenceLevel;
  capabilityConfidence?: ConfidenceLevel;
  savedMachineExplanations?: Record<
    string,
    { reasons: string[]; capabilityCheck: CapabilityCheck | null }
  >;
}

export interface ProcessCO2 {
  process: string;
  machineClass: string;
  energyKwh: number;
  co2Kg: number;
}

export interface CO2Contributor {
  label: string;
  co2Kg: number;
  pct: number;
}

export interface ScoreBreakdown {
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

export type CostStatus = 'complete' | 'incomplete';

export type ValidationState = 'VALIDATED' | 'ASSUMED' | 'UNSUPPORTED';

export interface QuoteValidation {
  state: ValidationState;
  complete: boolean;
  formulas: Array<{ id: string; version: number; name: string; state: ValidationState }>;
  assumptions: string[];
  unsupported: Array<{ id: string; name: string; stagedData: string }>;
}

export interface DriverImpact {
  driver: string;
  step: string;
  unit: string;
  baselineValue: number;
  variantValue: number;
  deltaPerPart: number;
  lines: Array<{ line: string; deltaPerPart: number }>;
}

export interface InjectionMoldToolingDto {
  moldClass: string;
  moldCostUsd: number;
  moldCostPerPartUsd: number;
  moldsRequired?: number;
  moldToolLifeShots?: number;
  annualVolume?: number;
  productionLifeYears?: number;
  calculationTrace?: CalculationTraceStep[];
  calculatorName?: string;
}

export interface PcbFactDto<T> {
  value: T;
  basis: 'board_files' | 'cad_model' | 'cost_guide' | 'reference_default' | 'derived';
  source: string;
}

export interface CostSummaryDto {
  driverImpacts?: DriverImpact[];
  scenarioReady?: boolean;
  missingInputs?: string[];
  costStatus?: CostStatus;
  incompleteProcesses?: string[];
  uncostedOperations?: string[];
  costGaps?: string[];
  drawingCadConsistency?: FactMismatch[];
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
  resolvedInputs: ResolvedCostingInputs;
  family: string;
  setupCount?: number;
  setupsByMachine?: {
    machineClass: string;
    label: string;
    setups: number;
    plan?: CamSetupPlan;
  }[];
  materialRemoval?: {
    billetWeightKg: number;
    finishedWeightKg: number;
    utilizationPct: number;
    chipScrapPct: number;
  };
  warnings: string[];
  ratesSource: string;
  currency?: string;
  currencySymbol?: string;
  toUsdRate?: number;
  usdToDisplayRate?: number;
  costOverrides?: Record<string, number>;
  sustainability?: SustainabilitySummaryDto;
  blankSpec?: BlankSpecDto;
  injectionMolding?: InjectionMoldingBreakdown;
  validation?: QuoteValidation;
  dieCasting?: DieCastingBreakdown;
  sandCasting?: {
    mouldingProcess: string;
    mouldingMachine: string;
    cavities: number;
    coresMade: number;
    coresLeftSolid: number;
    complete: boolean;
    measuredBy: 'casting analysis' | 'cad-engine';
    gating: SandGatingLayout;
    flask: { lengthMm: number; widthMm: number; heightMm: number };
  };
  investmentCasting?: {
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
  };
  patternTooling?: {
    tools: number;
    costUsd: number;
    perPartUsd: number | null;
    detail: string;
  };
  powderMetal?: {
    routeLabel: string;
    greenDensityKgM3: number;
    greenDensitySource: 'material' | 'scenario';
    compactionPressureMpa: number;
    pressForceKn: number;
    fillHeightMm: number;
    compressionRatio: number;
    belt: { speedMmPerMin: number; partsAcross: number; partsPerMetre: number } | null;
    complete: boolean;
  };
  forging?: {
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
  };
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
  multiShot?: {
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
  };
  insertMolding?: {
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
  };
  assembly?: {
    route: string | null;
    routeLabel: string | null;
    complete: boolean;
    components: Array<{
      id: string;
      name: string;
      quantity: number;
      massKg: number | null;
      massSource: 'weight' | 'volume' | null;
      massAtMostKg?: number | null;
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
  };
  materialOfParts?: boolean;
  partAssembly?: {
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
      feature: 'Edge' | 'Blank' | 'SimpleHole';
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
  };
  additive?: {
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
    cleaning: {
      id: string;
      type: string;
      label: string;
      measure: 'diameter' | 'volume';
      size: number;
      depthMm: number;
      timeSec: number;
    }[];
  };
  barTube?: {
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
  };
  multiSpindle?: {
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
  };
  nearNetBlank?: {
    fileName: string | null;
    blankVolumeMm3: number;
    partVolumeMm3: number;
    removedVolumeMm3: number;
    faces: {
      asSupplied: number;
      allowance: number;
      cutFromSolid: number;
      notRead: number;
    };
    allowanceMm: { min: number; mean: number | null; max: number } | null;
    priceBasis: string;
  };
  stockMachining?: {
    rule: { form: string; basis: string };
    stock: {
      form: string;
      sizeLabel: string;
      boughtAMm: number;
      boughtBMm: number | null;
      requiredAMm: number;
      requiredBMm: number | null;
      requiredLengthMm?: number;
      allowance?: {
        endMm: number;
        widthMm: number;
        heightMm: number;
        setInCostGuide: boolean;
      };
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
  };
  barTubeTooling?: Array<{
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    perPartUsd: number | null;
  }>;
  rotoBlow?: {
    route: string;
    routeLabel: string;
    envelopeMm: number[];
    wallMm: number;
    insideVolumeMm3: number;
    partingLineMm: number | null;
    spouts: { id: string; diameterMm: number }[];
    partsPerCycle: number | null;
    coolingTimeS: number | null;
    materialMassKg: number;
    partMassKg: number;
    features: {
      id: string;
      featureType: string;
      operation: string;
      process: string;
      reason: string;
    }[];
    complete: boolean;
    options: {
      route: string;
      label: string;
      complete: boolean;
      totalCost: number | null;
      reason: string | null;
    }[];
  };
  rotoBlowTooling?: {
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    perPartUsd: number | null;
  }[];
  pcb?: {
    route: string | null;
    routeLabel: string | null;
    board: Record<
      | 'lengthMm'
      | 'widthMm'
      | 'areaMm2'
      | 'thicknessMm'
      | 'layers'
      | 'outerCopperOz'
      | 'soldermaskSides'
      | 'silkscreenSides',
      PcbFactDto<number>
    > & {
      innerCopperOz: PcbFactDto<number> | null;
      finish: PcbFactDto<string>;
      testPoints: PcbFactDto<number> | null;
      holes: { diameterMm: number; plated: boolean; count: number }[];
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
    materials: { name: string; count: number; usdPerM2: number; detail: string }[];
    finishOptions: {
      finish: string;
      label: string;
      totalCost: number | null;
      reason: string | null;
    }[];
    complete: boolean;
    options: {
      route: string;
      label: string;
      complete: boolean;
      totalCost: number | null;
      reason: string | null;
    }[];
    assembly: {
      included: boolean;
      mode: 'auto' | 'include' | 'bare';
      basis: string;
      processes: { group: string; steps: string[]; basis: 'auto' | 'user' }[];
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
        options: {
          key: string;
          label: string;
          costPerBoard: number | null;
          reason: string | null;
        }[];
      } | null;
      test: {
        chosen: string | null;
        basis: 'auto' | 'user';
        options: {
          key: string;
          label: string;
          costPerBoard: number | null;
          reason: string | null;
        }[];
      } | null;
    } | null;
  };
  pcbTooling?: {
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    perPartUsd: number | null;
    amortizationParts: number | null;
  }[];
  hydroforming?: {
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
  };
  hydroformingTooling?: {
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    toolCostUsd: number | null;
    perPartUsd: number | null;
    amortizationParts: number | null;
  }[];
  rollForming?: {
    route: string;
    routeLabel: string;
    rule: { route: string; closed: boolean; basis: string };
    section: {
      heightMm: number;
      widthMm: number;
      closed: boolean;
      bends: number;
      curveRadiusMm: number | null;
      tube?: {
        outerDiameterMm: number | null;
        outerWidthMm: number | null;
        outerHeightMm: number | null;
        wallMm: number | null;
      } | null;
      sharpBends?: {
        count: number;
        pricedRadiusMm: number | null;
        stripChangeMm?: number;
        basis: string;
      } | null;
    };
    strip: {
      widthMm: number;
      measuredWidthMm?: number;
      thicknessMm: number;
      lengthMm: number;
      feedLengthMm: number;
      slugMm: number;
      massKg: number;
      partMassKg: number;
    };
    materialPriceSource?: string | null;
    stations: {
      forming: number;
      leadIn: number;
      finishing: number;
      rule: number;
      total: number;
      override: number | null;
      panel: boolean;
      levelSource: string;
      flangeSource?: string;
      standSpacingMm?: number | null;
      groups?: {
        firstBend: number;
        lastBend: number;
        rib: boolean;
        level: number | null;
        spanMm: number | null;
        signedTurnDeg: number | null;
      }[];
      directionsMeasured?: boolean;
      levels: {
        level: number;
        bends: number;
        maxAngleDeg: number;
        passes: number;
        flangeCarriedMm?: number | null;
        degreesPerPass?: number;
        governedBy?: 'lift angle' | 'flange length';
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
      caps: { name: string; mmPerS: number }[];
      speedsTried?: number;
    } | null;
    coil: {
      massKg: number;
      partsPerCoil: number;
      changeTimeS: number;
      perPartS: number;
      method: string;
      setupMethod?: string;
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
  };
  rollFormingTooling?: {
    key: string;
    description: string;
    detail: string;
    costUsd: number | null;
    toolCostUsd: number | null;
    perPartUsd: number | null;
    amortizationParts: number | null;
  }[];
  compositesTooling?: {
    key: string;
    description: string;
    detail: string;
    costUsd: number;
    perPartUsd: number;
    amortizationParts: number;
  }[];
  composites?: {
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
  };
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
  machiningAllowance?: MachiningAllowanceSummary;
  dieTooling?: DieToolingDto;
  tooling?: InjectionMoldToolingDto;
  secondaryOperations?: SecondaryOperationsDto;
  coreboxTooling?: {
    boxes: number;
    costUsd: number;
    perPartUsd: number | null;
    detail: string;
  };
  dieCastingProcess?: DieCastingProcessChoiceDto;
  calculatorRuns?: Record<string, CalculatorRun>;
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

export interface DieCastingProcessChoiceDto {
  chosen: string;
  chosenBy: 'user' | 'auto' | 'none_feasible';
  basis: 'piece_and_tooling' | 'piece_only';
  options: Array<{
    process: string;
    feasible: boolean | null;
    detail: string;
    pieceCost: number | null;
    toolingPerPart: number | null;
    total: number | null;
  }>;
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

export interface DieCastingBreakdown {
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
  cavityLayouts?: number[];
  cavityOptions?: CavityOption[];
  cavityNote?: string;
  defaultCavityCount?: number | null;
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

export interface BlankSpecDto {
  form:
    | 'sheet'
    | 'round_bar'
    | 'hex_bar'
    | 'rectangular_bar'
    | 'square_bar'
    | 'plate'
    | 'round_tube'
    | 'billet'
    | 'extrusion'
    | 'casting'
    | 'granules'
    | 'forging';
  sizeLabel: string;
  forgedWeightKg?: number;
  grossWeightKg: number;
  netWeightKg: number;
  utilizationPct: number;
  wasteKg: number;
  wasteCost: number;
  nestingDimensionSource?:
    | 'cad_flat_pattern_bounding_rect'
    | 'drawing_flat_pattern_bounding_rect'
    | 'folded_3d_bounding_box';
  nestingDimensionConfidence?: 'verified' | 'fallback';
  sheetWidthMm?: number;
  sheetLengthMm?: number;
  sheetSource?: string;
  kerfMm?: number;
  kerfSource?: string;
  edgeMarginMm?: number;
  candidateSheets?: Array<{ widthMm: number; lengthMm: number; source: string }>;
  partsPerSheet?: number;
  sheetWeightKg?: number;
  sheetsRequired?: number;
  plannedParts?: number;
  excessPositions?: number;
  actualBatchGrossMaterialKg?: number;
  nestingMethod?: 'true_shape' | 'rectangle_grid_fallback';
  nestingFallbackReason?: string;
  calculatorId?: string;
  calculatorVersion?: number;
  calculationTrace?: CalculationTraceStep[];
  confidence?: ConfidenceLevel;
  stockFormOverrideNote?: string;
  stockVolumeMm3?: number;
  densityKgM3?: number;
}

function costingQuery(batchSize: number | undefined, location: string): string {
  const params = new URLSearchParams({ location });
  if (batchSize !== undefined) params.set('batchSize', String(batchSize));
  return params.toString();
}

export function costSummaryQueryKey(
  itemId: string | undefined,
  batchSize: number | undefined,
  location: string,
) {
  return ['bom-items', itemId, 'cost-summary', batchSize, location] as const;
}

export function costSummaryUrl(
  itemId: string,
  batchSize: number | undefined,
  location: string,
): string {
  return `/bom-items/${itemId}/cost-summary?${costingQuery(batchSize, location)}`;
}

export function useCostSummary(
  itemId: string | undefined,
  batchSize: number | undefined,
  location = DEFAULT_FACTORY,
) {
  return useQuery({
    queryKey: costSummaryQueryKey(itemId, batchSize, location),
    queryFn: () =>
      apiClient.get<CostSummaryDto>(costSummaryUrl(itemId ?? '', batchSize, location), {
        timeout: 180000,
      }),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 1000 * 60 * 5,
    retry: false,
    refetchOnMount: false,
  });
}

export interface NestPlacementDto {
  xMm: number;
  yMm: number;
  rotationDeg: number;
}

export interface TrueNestResultDto {
  outlinePointsMm: number[][];
  holesMm: { cxMm: number; cyMm: number; diameterMm: number }[];
  outlineSource:
    | 'wire_walk'
    | 'drawing'
    | 'hydroform_blank'
    | 'blank_rectangle'
    | 'part_footprint';
  outlineNote: string | null;
  placementSource: 'cad_engine' | 'rectangle_grid';
  sheetWidthMm: number;
  sheetLengthMm: number;
  partsPerSheet: number;
  placements: NestPlacementDto[];
  utilizationPct: number;
  sheetsRequired: number | null;
  capped: boolean;
  blankIndex: number;
  blankCount: number;
}

export function useTrueNest(
  itemId: string | undefined,
  quantity: number,
  sheetWidthMm: number | undefined,
  sheetLengthMm: number | undefined,
  options?: {
    kerfMm?: number | undefined;
    edgeMarginMm?: number | undefined;
    enabled?: boolean | undefined;
    blank?: number | undefined;
  },
) {
  const hasSheet =
    typeof sheetWidthMm === 'number' &&
    sheetWidthMm > 0 &&
    typeof sheetLengthMm === 'number' &&
    sheetLengthMm > 0;
  return useQuery({
    queryKey: [
      'bom-items',
      itemId,
      'true-nest',
      quantity,
      sheetWidthMm,
      sheetLengthMm,
      options?.kerfMm,
      options?.edgeMarginMm,
      options?.blank ?? 0,
    ],
    queryFn: () => {
      const params = new URLSearchParams({
        quantity: String(quantity),
        sheetWidthMm: String(sheetWidthMm),
        sheetLengthMm: String(sheetLengthMm),
      });
      if (options?.kerfMm !== undefined) params.set('kerfMm', String(options.kerfMm));
      if (options?.edgeMarginMm !== undefined)
        params.set('edgeMarginMm', String(options.edgeMarginMm));
      if (options?.blank) params.set('blank', String(options.blank));
      return apiClient.get<TrueNestResultDto>(
        `/bom-items/${itemId ?? ''}/true-nest?${params.toString()}`,
        { timeout: 95000 },
      );
    },
    enabled: useAuthEnabledWith(!!itemId && hasSheet && (options?.enabled ?? true)),
    staleTime: 1000 * 60 * 5,
    retry: false,
  });
}

export type RouteId = string;

export type CapabilityReasonCode =
  | 'DIMENSIONS_UNAVAILABLE'
  | 'NO_MACHINE_SELECTED'
  | 'SPEC_NOT_ON_FILE'
  | 'CLASS_THICKNESS_LIMIT'
  | 'THICKNESS_EXCEEDED'
  | 'BED_LENGTH_EXCEEDED'
  | 'BED_WIDTH_EXCEEDED'
  | 'TONNAGE_EXCEEDED'
  | 'INPUT_MISSING';

export interface RouteCapability {
  cuttingCapable: boolean;
  pressBrakeCapable: boolean;
  overallCapable: boolean;
  confidence: 'high' | 'medium' | 'low';
  estimatedTonnage: number | null;
  reasonCodes: CapabilityReasonCode[];
  warnings: string[];
}

export interface RouteDataGap {
  process: string;
  machineClass: string;
  reason: string;
}

export interface RouteInjectionMoldingDetail {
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
  autoRoutable?: boolean;
  processLines: ProcessLineCost[];
  materialCost: number;
  abrasiveCost: number;
  totalProcessCost: number;
  totalCost: number;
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
  setupCount?: number;
  setupsByMachine?: {
    machineClass: string;
    label: string;
    setups: number;
    plan?: CamSetupPlan;
  }[];
  machineCapabilityWarnings?: string[];
  routeComplexityScore?: number;
  injectionMolding?: RouteInjectionMoldingDetail;
  featureRecognition?: RouteFeatureRecognition | null;
  compatibility?: RouteCompatibility | null;
}

export interface RouteCompatibility {
  status: 'compatible' | 'incompatible';
  incompatibilities: ProcessIncompatibility[];
  notAssessed: string[];
  warnings: string[];
}

export interface ProcessIncompatibility {
  featureType: string;
  variant: string;
  count: number;
  featureIds: string[];
  kind: 'not_in_process_vocabulary' | 'no_operation_can_make';
  reason: string;
}

export interface RouteFeatureRecognition {
  process: string;
  vocabulary: string[];
  recognised: { featureType: string; count: number }[];
  incompatibilities: ProcessIncompatibility[];
  notAssessed: string[];
}

export type CostingInputSource =
  'request' | 'scenario_override' | 'item_column' | 'derived' | 'default' | 'absent';

export interface ResolvedCostingInputs {
  batchSize: number;
  location: string | null;
  annualVolume: number | null;
  productionLifeYears: number;
  derivedBatchSize: number | null;
  provenance: {
    batchSize: CostingInputSource;
    location: CostingInputSource;
    annualVolume: CostingInputSource;
    productionLifeYears: CostingInputSource;
  };
}

export interface RouteComparisonDto {
  bomItemId: string;
  batchSize: number;
  resolvedInputs: ResolvedCostingInputs;
  recommendedRouteId: string | null;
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

export function routeComparisonQueryKey(
  itemId: string | undefined,
  batchSize: number | undefined,
  location: string,
) {
  return ['bom-items', itemId, 'route-comparison', batchSize, location] as const;
}

export function routeComparisonUrl(
  itemId: string,
  batchSize: number | undefined,
  location: string,
): string {
  return `/bom-items/${itemId}/route-comparison?${costingQuery(batchSize, location)}`;
}

export function comparisonRefused(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500;
}

export function useRouteComparison(
  itemId: string | undefined,
  batchSize: number | undefined,
  location = DEFAULT_FACTORY,
) {
  const query = useQuery({
    queryKey: routeComparisonQueryKey(itemId, batchSize, location),
    queryFn: () =>
      apiClient.get<RouteComparisonDto>(
        routeComparisonUrl(itemId ?? '', batchSize, location),
        { timeout: 180000 },
      ),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 1000 * 60 * 5,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
  });
  return comparisonRefused(query.error) ? { ...query, data: undefined } : query;
}

export const AUTO_ROUTE_ID = 'auto';

export function useApplyRoute(bomItemId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { routeId: string; batchSize?: number; location?: string }) =>
      apiClient.post<{
        created: number;
        operations: string[];
        routeLabel: string;
        routeId: string;
      }>(`/bom-items/${bomItemId}/route-applications`, payload, { timeout: 180000 }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['process-costs'], exact: false });
      queryClient.invalidateQueries({
        queryKey: ['bom-items', bomItemId, 'cost-summary'],
      });
      queryClient.invalidateQueries({
        queryKey: ['bom-items', bomItemId, 'route-comparison'],
        refetchType: 'none',
      });
      toast.success(`${data.created} operations filled from "${data.routeLabel}"`);
    },
    onError: (err: Error) => {
      toast.error(`Route apply failed: ${err.message}`);
    },
  });
}

export interface ApplyCustomRouteStep {
  process: string;
  processGroup?: string;
  processRoute?: string;
  machineClass?: string;
}

export function useMachineOverride(itemId: string | undefined, location: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      processKey,
      mhrRecordId,
    }: {
      processKey: string;
      mhrRecordId: string | null;
    }) =>
      apiClient.post<{
        processKey: string;
        mhrRecordId: string | null;
        location: string;
      }>(`/bom-items/${itemId}/machine-override`, { processKey, mhrRecordId, location }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['bom-items', itemId, 'cost-summary'] });
      queryClient.invalidateQueries({
        queryKey: ['bom-items', itemId, 'route-comparison'],
      });
    },
  });
}

export function useCostOverride(itemId: string | undefined, location: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ fieldKey, value }: { fieldKey: string; value: number | null }) =>
      apiClient.post<{ fieldKey: string; value: number | null; location: string }>(
        `/bom-items/${itemId}/cost-override`,
        { fieldKey, value, location },
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['bom-items', itemId, 'cost-summary'] });
      queryClient.invalidateQueries({
        queryKey: ['bom-items', itemId, 'route-comparison'],
      });
    },
  });
}

export type GdtSeverity = 'low' | 'medium' | 'high';
export type InspectionMethod = 'visual' | 'caliper' | 'height_gauge' | 'cmm';

export interface GdtFeatureDto {
  type: string;
  toleranceMm: number;
  datum: string;
  confidence: number | null;
  severity: GdtSeverity;
  inspectionMethod: InspectionMethod;
  inspectionTimeMin: number;
  costImpactPercent: number;
  costImpactRange: string;
  reasonCodes: string[];
  manufacturingActions: string[];
}

export interface GdtAnalysisDto {
  bomItemId: string;
  source: 'step_pmi' | 'drawing_intelligence' | 'no_data';
  features: GdtFeatureDto[];
  overallSeverity: GdtSeverity | null;
  maxCostImpactPercent: number;
  maxCostImpactRange: string;
  inspectionMethods: InspectionMethod[];
  recommendedInspectionMethod: InspectionMethod | null;
  totalInspectionTimeMin: number;
  analysisConfidence: number;
  generalTolerance: string | null;
}

export function useGdtAnalysis(itemId: string | undefined) {
  return useQuery({
    queryKey: ['bom-items', itemId, 'gdt-analysis'],
    queryFn: () => apiClient.get<GdtAnalysisDto>(`/bom-items/${itemId}/gdt-analysis`),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 1000 * 60 * 10,
    refetchOnWindowFocus: false,
  });
}

export async function createBOMItem(dto: CreateBOMItemDto): Promise<BOMItem> {
  const data = await apiClient.post<BOMItem>('/bom-items', dto);
  if (!data) throw new Error('Failed to create BOM item');
  return data;
}

export async function updateBOMItem(id: string, dto: UpdateBOMItemDto): Promise<BOMItem> {
  const data = await apiClient.put<BOMItem>(`/bom-items/${id}`, dto);
  if (!data) throw new Error('Failed to update BOM item');
  return data;
}

export async function deleteBOMItem(id: string): Promise<void> {
  await apiClient.delete(`/bom-items/${id}`);
}

export async function updateBOMItemsSortOrder(
  items: Array<{ id: string; sortOrder: number }>,
): Promise<void> {
  await apiClient.patch('/bom-items/reorder', { items });
}
