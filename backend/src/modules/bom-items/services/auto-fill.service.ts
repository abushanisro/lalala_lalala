import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import axios from 'axios';
import {
  cadEngineHttp,
  engineMayAnswerLater,
} from '../../../common/resilience/engine-http';
import * as path from 'path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AutoFillResponseDto,
  AutoFillGeometryDto,
  AutoFillSuggestionsDto,
} from '../dto/auto-fill.dto';
import { DrawingIntelligenceDto } from '../dto/drawing-intelligence.dto';

const DRAWING_PARSER_VERSION = 'v2';
import {
  machiningRouteFamilyOf,
  resolveCanonicalOperation,
} from '../costing/machining/process/canonical-operation';
import { REFERENCE_FEATURE_OPERATIONS } from '../costing/shared/reference-features.generated';
import { MachiningLookupService } from '../costing/machining/lookup/machining-lookup.service';
import { requiredMilledClassFromToolAxes } from '../costing/machining/setup-axis-rule';
import { machiningFeatureCounts } from '../costing/machining/operation/machining-feature-counts';
import {
  CAD_FAMILY_TO_PROCESS_GROUP,
  familyHintOfProcessGroup,
  processOfFamily,
} from '../costing/shared/core/part-family-process-group';
import { currentTenant, HeavyWorkSlots } from '../../../common/heavy-work/heavy-work';
import { RESOURCE_LIMITS } from '../../../common/resource-limits';
import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';
import { isMachiningFamily } from '../../../domain/part-family';
import {
  currentFeatureGraphVersion,
  MACHINING_FEATURES_VERSION,
} from '../analysis-status';
import { plasticCostDrivers } from '../costing/plastic-molding/plastic-cost-drivers';
import {
  parseFlatPatternBlanks,
  type FlatPatternBlank,
} from '../costing/sheet-metal/machine/flat-pattern-blanks';
import type { MachiningStockSummary } from '../costing/stock/stock-envelope';

const CAD_PROGRESS_TIMEOUT_MS = 1_500;

export interface CadAnalysisProgress {
  step: string;
  percent: number | null;
  remainingSeconds: number | null;
}

export interface RawGeometry {
  volume: number;
  surfaceArea: number;
  boundingBox: { length: number; width: number; height: number };
  holeCount: number;
  pocketCount: number;
  thinWallCount: number;
  bendCount: number;
  cutLengthMm: number;
  cutLengthBreakdown?: {
    outerProfileMm: number;
    circularHolesMm: number;
    internalProfilesMm: number;
  };
  longestContinuousCutMm?: number;
  sharpCornerCount?: number;
  acuteCornerCount?: number;
  smallHoleCount?: number;
  extrudedFlangeCount?: number;
  rolledFormCount?: number;
  formedFeatureCount?: number;
  lanceCount?: number;
  bendFlangeRelationships?: Array<{
    bendAFaceIds: number[];
    bendBFaceIds: number[];
    sharedFlangeFaceId: number;
    flangeWidthMm: number | null;
    foldRelativeOrientation: number | null;
    recognitionStatus: 'recognized' | 'ambiguous';
  }>;
  thinWebCount?: number;
  internalProfileCount?: number;
  boundingRectMm2?: number;
  flatPatternBoundingLengthMm?: number;
  flatPatternBoundingWidthMm?: number;
  flatPatternOutlinePointsMm?: number[][];
  flatPatternHolesMm?: Array<{ cx_mm: number; cy_mm: number; diameter_mm: number }>;
  flatPatternHolesUnplaced?: number;
  flatPatternOutlineSource?: 'wire_walk' | 'unavailable';
  flatPatternBlanks?: FlatPatternBlank[];
  materialUtilizationPct?: number;
  scrapAreaMm2?: number;
  sheetThicknessMm: number;
  pierceCount: number;
  rapidTraverseSec?: number;
  flatPatternAreaMm2: number;
  holeDiameters: number[];
  holeGroups: Array<{ diameter_mm: number; count: number }>;
  counterboreGroups: Array<{ diameter_mm: number; count: number }>;
  countersinkGroups: Array<{ diameter_mm: number; count: number }>;
  bendRadii: number[];
  bendLengths: number[];
  bendAngles: number[];
  featureSource: 'step_topology' | 'mesh_inference';
}

export function hydroformGeometry(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const hf = raw as HydroformMeasurement;
  if (typeof hf.version !== 'string') return null;
  return {
    extractionVersion: hf.version,
    normal: hf.normal ?? null,
    formingDepthMm: hf.forming_depth_mm ?? null,
    plan: hf.plan ?? null,
    projectedAreaMm2: hf.projected_area_mm2 ?? null,
    developedAreaMm2: hf.developed_area_mm2 ?? null,
    mainSurface: hf.main_surface ?? null,
    drawn: hf.drawn ?? null,
    blank: hf.blank ?? null,
    flanges: hf.flanges ?? null,
    holes: hf.holes ?? null,
  };
}

interface HydroformMeasurement {
  version?: unknown;
  normal?: unknown;
  forming_depth_mm?: unknown;
  plan?: unknown;
  projected_area_mm2?: unknown;
  developed_area_mm2?: unknown;
  main_surface?: unknown;
  drawn?: unknown;
  blank?: unknown;
  flanges?: unknown;
  holes?: unknown;
}

export function rollFormGeometry(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const rf = raw as RollFormMeasurement;
  if (typeof rf.version !== 'string') return null;
  return {
    extractionVersion: rf.version,
    axis: rf.axis ?? null,
    axisSource: rf.axis_source ?? null,
    lengthMm: rf.length_mm ?? null,
    constantSection: rf.constant_section ?? null,
    stockFraction: rf.stock_fraction ?? null,
    section: rf.section ?? null,
    stripWidthMm: rf.strip_width_mm ?? null,
    stripWidthNeutralMm: rf.strip_width_neutral_mm ?? null,
    stripWidthCheck: rf.strip_width_check ?? null,
    thicknessMm: rf.thickness_mm ?? null,
    bends: rf.bends ?? null,
    lastFlangeMm: rf.last_flange_mm ?? null,
    tube: rf.tube ?? null,
    curve: rf.curve ?? null,
    features: rf.features ?? null,
    ends: rf.ends ?? null,
  };
}

interface RollFormMeasurement {
  version?: unknown;
  axis?: unknown;
  axis_source?: unknown;
  length_mm?: unknown;
  constant_section?: unknown;
  stock_fraction?: unknown;
  section?: unknown;
  strip_width_mm?: unknown;
  strip_width_neutral_mm?: unknown;
  strip_width_check?: unknown;
  thickness_mm?: unknown;
  bends?: unknown;
  last_flange_mm?: unknown;
  tube?: unknown;
  curve?: unknown;
  features?: unknown;
  ends?: unknown;
}

export function machiningStock(raw: unknown): MachiningStockSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const stock = raw as MachiningStockMeasurement;
  if (typeof stock.version !== 'string') return null;
  return {
    extractionVersion: stock.version,
    axis: stock.axis ?? null,
    axisSource: stock.axis_source ?? null,
    lengthMm: stock.length_mm ?? null,
    round: stock.round ?? null,
    rect: stock.rect ?? null,
    hex: stock.hex ?? null,
    bore: stock.bore ?? null,
    endFaces: stock.end_faces ?? null,
    stockSurface: stock.stock_surface ?? null,
    plate: machiningPlate(stock.plate),
  };
}

function machiningPlate(raw: unknown): Readonly<Record<string, unknown>> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const plate = raw as Record<string, unknown>;
  return typeof plate.version === 'string' ? plate : null;
}

interface MachiningStockMeasurement {
  version?: unknown;
  axis?: unknown;
  axis_source?: unknown;
  length_mm?: unknown;
  round?: unknown;
  rect?: unknown;
  hex?: unknown;
  bore?: unknown;
  end_faces?: unknown;
  stock_surface?: unknown;
  plate?: unknown;
}

export const cadEngineNotAnswering = (
  fileName: string,
  done: 'analysed' | 'processed',
): ServiceUnavailableException =>
  new ServiceUnavailableException({
    code: 'CAD_ENGINE_NOT_ANSWERING',
    message: `The CAD engine is not answering, so ${fileName} was not ${done}. Nothing is wrong with the file: try again in a minute.`,
  });

@Injectable()
export class AutoFillService {
  private readonly logger = new Logger(AutoFillService.name);
  private readonly cadEngineUrl: string;
  private readonly cadEngineApiKey: string;

  constructor(
    private readonly databaseService: DatabaseService,
    private readonly machiningLookup: MachiningLookupService,
  ) {
    this.cadEngineUrl = process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL;
    this.cadEngineApiKey = process.env.CAD_ENGINE_API_KEY || '';
  }

  private readonly jobs = new Map<
    string,
    {
      status: 'processing' | 'ready' | 'error';
      result?: AutoFillResponseDto;
      error?: string;
      createdAt: number;
    }
  >();
  private static readonly JOB_TTL_MS = 30 * 60 * 1000;
  private readonly jobSlots = new HeavyWorkSlots(RESOURCE_LIMITS.analysisJobs, {
    tenant: 'Several analyses of yours are still running. Try again shortly.',
    server: 'The server is analysing other files. Try again shortly.',
  });

  startAnalysis(
    fileBuffer: Buffer,
    fileName: string,
    userId: string,
    accessToken: string,
    location?: string,
    familyHint?: string,
    asStep?: (file: {
      originalname: string;
      buffer: Buffer;
    }) => Promise<{ name: string; buffer: Buffer }>,
  ): string {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      if (now - job.createdAt > AutoFillService.JOB_TTL_MS) this.jobs.delete(id);
    }

    const releaseSlot = this.jobSlots.acquire(currentTenant());
    const jobId = crypto.randomUUID();
    this.jobs.set(jobId, { status: 'processing', createdAt: now });

    (asStep
      ? asStep({ originalname: fileName, buffer: fileBuffer })
      : Promise.resolve({ name: fileName, buffer: fileBuffer })
    )
      .then((model) =>
        this.analyzeAndSuggest(
          model.buffer,
          model.name,
          userId,
          accessToken,
          location,
          false,
          familyHint,
        ),
      )
      .then((result) => this.jobs.set(jobId, { status: 'ready', result, createdAt: now }))
      .catch((e: any) => {
        this.logger.error(
          `[auto-fill] analysis of ${fileName} failed (job ${jobId}): ${e?.message ?? e}`,
          e?.stack,
        );
        this.jobs.set(jobId, {
          status: 'error',
          error: e?.message ?? 'Analysis failed',
          createdAt: now,
        });
      })
      .finally(releaseSlot);

    return jobId;
  }

  getJobStatus(jobId: string) {
    return this.jobs.get(jobId);
  }

  async analyzeAndSuggest(
    fileBuffer: Buffer,
    fileName: string,
    userId: string,
    accessToken: string,
    location?: string,
    forceReanalysis = false,
    familyHint?: string,
    pullDirection?: string,
    runId?: string,
  ): Promise<AutoFillResponseDto> {
    let cadResult: any;
    try {
      cadResult = await this.callCADEngineStateless(
        fileBuffer,
        fileName,
        forceReanalysis,
        familyHint,
        pullDirection,
        runId,
      );
    } catch (e) {
      const reason = (e.response?.data?.detail as string | undefined) || e.message;
      this.logger.warn(`CAD engine could not analyse ${fileName} (${reason})`);
      if (engineMayAnswerLater(e)) throw cadEngineNotAnswering(fileName, 'analysed');
      throw new UnprocessableEntityException(
        `CAD engine could not analyse ${fileName}: ${reason}`,
      );
    }
    const rawGeometry: RawGeometry = this.sanitizeGeometry(
      this.extractGeometryFromCADResult(cadResult),
    );
    const cadFamilyClassification = this.extractFamilyClassification(cadResult);

    const family = {
      family: cadFamilyClassification.family,
      confidence: cadFamilyClassification.confidence,
    };

    const geometry: AutoFillGeometryDto = {
      ...rawGeometry,
      weight: 0,
    };

    const suggestions: AutoFillSuggestionsDto = {
      name: this.inferName(fileName),
      partNumber: this.generatePartNumber(fileName),
      materialGrade: '',
      materialId: null,
      density: null,
      processType: family.family
        ? await this.resolveDbDrivenProcessLabel(family.family, accessToken)
        : null,
      suggestedMachine: null,
      familyClassification: family.family,
      familyConfidence: family.confidence,
    };

    const featureGraph = this.buildFeatureGraph(rawGeometry, family, cadResult);
    suggestions.suggestedMachine = await this.resolveSuggestedMachine(
      family.family,
      featureGraph,
      accessToken,
    );

    return { fileName, geometry, suggestions, featureGraph };
  }

  private buildFeatureGraph(
    geo: RawGeometry,
    family: { family: string | null; confidence: number | null },
    cadResult?: any,
  ): object {
    const signals: string[] = [];
    if (geo.sheetThicknessMm > 0)
      signals.push(`Uniform thickness ${geo.sheetThicknessMm} mm`);
    if (geo.bendCount > 0) signals.push(`${geo.bendCount} bends detected`);
    if (geo.flatPatternAreaMm2 > 0) signals.push('Flat pattern detected');
    if (geo.holeCount > 0) signals.push(`${geo.holeCount} holes detected`);

    const processRecommendations: Array<{
      sequence: number;
      process: string;
      status: string;
    }> = [];

    type CostDriverType =
      | 'laser_time'
      | 'press_brake_hits'
      | 'pierce_count'
      | 'material_usage'
      | 'drill_time'
      | 'setup_time';
    interface CostDriver {
      name: string;
      unit: string;
      value: number;
      driverType: CostDriverType;
      quantity: number;
    }
    const costDrivers: CostDriver[] = [];
    if (geo.flatPatternAreaMm2 > 0) {
      costDrivers.push({
        name: 'Material Usage',
        driverType: 'material_usage',
        quantity: geo.flatPatternAreaMm2,
        unit: 'mm²',
        value: geo.flatPatternAreaMm2,
      });
    }
    if (geo.cutLengthMm > 0) {
      costDrivers.push({
        name: 'Laser Cut Length',
        driverType: 'laser_time',
        quantity: geo.cutLengthMm,
        unit: 'mm',
        value: geo.cutLengthMm,
      });
    }
    if (geo.pierceCount > 0) {
      costDrivers.push({
        name: 'Pierce Points',
        driverType: 'pierce_count',
        quantity: geo.pierceCount,
        unit: 'pcs',
        value: geo.pierceCount,
      });
    }
    if (geo.bendCount > 0) {
      costDrivers.push({
        name: 'Press Brake Hits',
        driverType: 'press_brake_hits',
        quantity: geo.bendCount,
        unit: 'hits',
        value: geo.bendCount,
      });
    }
    if (geo.holeCount > 0) {
      costDrivers.push({
        name: 'Drill Points',
        driverType: 'drill_time',
        quantity: geo.holeCount,
        unit: 'pcs',
        value: geo.holeCount,
      });
    }

    const isSheetMetal = family.family === 'sheet_metal';
    const isInjectionMolded = family.family === 'plastic_molded';
    const castingDomain: string | null =
      cadResult?.geometry_features?.manufacturing_features?.manufacturing_intelligence
        ?.features?.casting_domain ?? null;
    const isCasting = castingDomain != null;

    const cadV2: any =
      cadResult?.geometry_features?.manufacturing_features?.manufacturing_intelligence
        ?.features?.feature_graph_v2 ??
      (cadResult as any)?.machining_features?.feature_graph_v2 ??
      null;
    const machiningFeatures: any = (cadResult as any)?.machining_features ?? null;

    if (cadV2?.metadata?.face_map?.length) {
      const faceMapTriTotal = (cadV2.metadata.face_map as any[]).reduce(
        (sum: number, e: any) => sum + (e.tri_count ?? 0),
        0,
      );
      this.logger.log(
        `feature_graph_v2 face_map: ${cadV2.metadata.face_map.length} faces, ` +
          `${faceMapTriTotal} triangles [verify == X-STL-Triangle-Count from /convert-step]`,
      );
    }

    const cadMI =
      cadResult?.geometry_features?.manufacturing_features?.manufacturing_intelligence;
    const imSummary = isInjectionMolded
      ? {
          wallThicknessNominalMm: cadMI?.features?.wall_thickness_nominal_mm ?? 0,
          wallThicknessMinMm: cadMI?.features?.wall_thickness_min_mm ?? 0,
          wallThicknessMaxMm: cadMI?.features?.wall_thickness_max_mm ?? 0,
          holeOrBossCount: cadMI?.features?.hole_or_boss_count ?? 0,
          filletCount: cadMI?.features?.fillet_count ?? 0,
          ribCountProxy: cadMI?.features?.rib_count_proxy ?? 0,
          ribCount: cadMI?.features?.rib_count ?? cadMI?.features?.rib_count_proxy ?? 0,
          wallThicknessStdDevMm: cadMI?.features?.wall_thickness_std_dev_mm ?? null,
          thinWallViolationCount: cadMI?.features?.thin_wall_violation_count ?? 0,
          thickWallViolationCount: cadMI?.features?.thick_wall_violation_count ?? 0,
          wallUniformityRatio: cadMI?.features?.wall_uniformity_ratio ?? null,
          throughHoleCount: cadMI?.features?.through_hole_count ?? 0,
          blindFeatureCount: cadMI?.features?.blind_feature_count ?? 0,
          insertCandidateCount: cadMI?.features?.insert_candidate_count ?? 0,
          undraftedFaceCount: cadMI?.features?.undrafted_face_count ?? 0,
          draftedFaceCount: cadMI?.features?.drafted_face_count ?? 0,
          undercutFaceCount: cadMI?.features?.undercut_face_count ?? 0,
          partingComplexity: cadMI?.features?.parting_complexity ?? null,
          avgDraftAngleDeg: cadMI?.features?.avg_draft_angle_deg ?? null,
          plasticFeatureGraph: cadMI?.features?.recognition_core?.feature_graph ?? null,
          plasticWallResolutionMm:
            typeof cadMI?.features?.recognition_core?.wall?.resolution_mm === 'number'
              ? cadMI.features.recognition_core.wall.resolution_mm
              : null,
          plasticWallFaces: Array.isArray(cadMI?.features?.recognition_core?.wall?.faces)
            ? (
                cadMI.features.recognition_core.wall.faces as Array<
                  Record<string, unknown>
                >
              )
                .filter((f) => typeof f['thickness_mm'] === 'number')
                .map((f) => ({
                  face: f['face_id'] as number,
                  mm: f['thickness_mm'] as number,
                }))
            : null,
          plasticDraftFaces: Array.isArray(
            cadMI?.features?.recognition_core?.draft?.faces,
          )
            ? (
                cadMI.features.recognition_core.draft.faces as Array<
                  Record<string, unknown>
                >
              )
                .filter((f) => typeof f['judged_draft_deg'] === 'number')
                .map((f) => ({
                  face: f['face_id'] as number,
                  deg: f['judged_draft_deg'] as number,
                  basis: f['draft_basis'] as string,
                  cls: f['class'] as string,
                }))
            : null,
        }
      : {};
    const featureGraph = {
      extractedAt: new Date().toISOString(),
      classification: {
        family: family.family,
        geometricFamily: cadMI?.geometric_family ?? undefined,
        confidence: family.confidence,
        signals,
        classificationSignals: cadMI?.classification_signals ?? undefined,
        classificationReasons: cadMI?.classification_reason ?? undefined,
      },
      processRecommendations,
      summary: {
        bendCount: geo.bendCount,
        cutLengthMm: geo.cutLengthMm,
        holeCount: geo.holeCount,
        sheetThicknessMm: geo.sheetThicknessMm,
        slotCount:
          cadResult?.geometry_features?.manufacturing_features?.manufacturing_intelligence
            ?.features?.slot_count ??
          (cadResult as any)?.machining_features?.slots?.length ??
          0,
        pierceCount: geo.pierceCount,
        flatPatternAreaMm2: geo.flatPatternAreaMm2,
        flatPatternBoundingLengthMm: geo.flatPatternBoundingLengthMm,
        flatPatternBoundingWidthMm: geo.flatPatternBoundingWidthMm,
        flatPatternOutlinePointsMm: geo.flatPatternOutlinePointsMm,
        flatPatternHolesMm: geo.flatPatternHolesMm,
        flatPatternHolesUnplaced: geo.flatPatternHolesUnplaced,
        flatPatternOutlineSource: geo.flatPatternOutlineSource,
        flatPatternBlanks: geo.flatPatternBlanks,
        costDrivers: isInjectionMolded
          ? plasticCostDrivers({
              volumeMm3: geo.volume,
              surfaceAreaMm2: geo.surfaceArea,
              boundingBox: geo.boundingBox,
              summary: {
                ...imSummary,
                holeCount: geo.holeCount,
                holeDiameters: geo.holeDiameters,
              },
            })
          : costDrivers,
        holeDiameters: geo.holeDiameters ?? [],
        holeGroups: (geo.holeGroups ?? []).map((g) => ({
          ...g,
          id: `hole_d${g.diameter_mm.toFixed(1)}_c${g.count}`,
          geometry_refs: { faces: [], edges: [] },
        })),
        counterboreGroups: geo.counterboreGroups ?? [],
        countersinkGroups: geo.countersinkGroups ?? [],
        bendRadii: geo.bendRadii ?? [],
        bendLengths: geo.bendLengths ?? [],
        bendAngles: geo.bendAngles ?? [],
        sharpCornerCount: geo.sharpCornerCount,
        acuteCornerCount: geo.acuteCornerCount,
        cutLengthBreakdownMm: geo.cutLengthBreakdown
          ? {
              outerProfile: geo.cutLengthBreakdown.outerProfileMm,
              circularHoles: geo.cutLengthBreakdown.circularHolesMm,
              internalProfiles: geo.cutLengthBreakdown.internalProfilesMm,
            }
          : undefined,
        longestContinuousCutMm: geo.longestContinuousCutMm ?? undefined,
        rapidTraverseSec: geo.rapidTraverseSec ?? undefined,
        flatPatternBoundingRectMm2: geo.boundingRectMm2 ?? undefined,
        materialUtilizationPct: geo.boundingRectMm2
          ? geo.materialUtilizationPct
          : undefined,
        scrapAreaMm2: geo.boundingRectMm2 ? geo.scrapAreaMm2 : undefined,
        smallHoleCount: geo.smallHoleCount,
        extrudedFlangeCount: geo.extrudedFlangeCount,
        rolledFormCount: geo.rolledFormCount,
        formedFeatureCount: geo.formedFeatureCount,
        lanceCount: geo.lanceCount,
        bendFlangeRelationships: geo.bendFlangeRelationships,
        thinWebCount: geo.thinWebCount,
        internalProfileCount: geo.internalProfileCount,
        ...imSummary,
        ...(family.family === 'forged' || family.family === 'powder_metal'
          ? {
              forgingExtractionVersion: cadMI?.features?.extraction_version ?? null,
              forgingDieDirection: cadMI?.features?.die_direction?.vector ?? null,
              forgingUndercutAreaMm2:
                cadMI?.features?.die_direction?.undercut_area_mm2 ?? null,
              forgingProjectedAreaMm2: cadMI?.features?.projected_area_mm2 ?? null,
              forgingPartingPerimeterMm: cadMI?.features?.parting_perimeter_mm ?? null,
              forgingPartingFootprintMm: cadMI?.features?.parting_footprint_mm ?? null,
              forgingDieDepthMm: cadMI?.features?.die_depth_mm ?? null,
              forgingPlanLengthMm: cadMI?.features?.plan?.length_mm ?? null,
              forgingPlanWidthMm: cadMI?.features?.plan?.width_mm ?? null,
              forgingSectionMinMm: cadMI?.features?.section_thickness?.min_mm ?? null,
              forgingSectionMaxMm: cadMI?.features?.section_thickness?.max_mm ?? null,
              forgingDraftFaces:
                (
                  (cadMI?.features?.draft?.faces ?? null) as Array<
                    Record<string, unknown>
                  > | null
                )?.map((f) => ({
                  faceId: Number(f.face_id),
                  draftDeg: f.draft_deg == null ? null : Number(f.draft_deg),
                  undercutFraction: Number(f.undercut_fraction ?? 0),
                })) ?? null,
              forgingThicknessFaces:
                (
                  (cadMI?.features?.section_thickness?.faces ?? null) as Array<
                    Record<string, unknown>
                  > | null
                )?.map((f) => ({
                  faceId: Number(f.face_id),
                  thicknessMm: Number(f.thickness_mm),
                })) ?? null,
              forgingRadii:
                (
                  (cadMI?.features?.radii ?? null) as Array<
                    Record<string, unknown>
                  > | null
                )?.map((r) => ({
                  kind: r.kind === 'corner' ? 'corner' : 'fillet',
                  radiusMm: Number(r.radius_mm),
                  faceIds: (r.face_ids ?? []) as number[],
                })) ?? null,
              forgingSharpEdges: cadMI?.features?.sharp_edges
                ? {
                    internal: (
                      (cadMI.features.sharp_edges.internal_edges ?? []) as Array<
                        Record<string, unknown>
                      >
                    ).map((e) => ({
                      faceIds: (e.face_ids ?? []) as number[],
                      lengthMm: Number(e.length_mm),
                    })),
                    externalCount: Number(cadMI.features.sharp_edges.external_count ?? 0),
                  }
                : null,
              forgingTrappedVolumeCount: cadMI?.features?.trapped_volumes?.count ?? null,
              forgingHoles: (
                (cadMI?.features?.holes ?? []) as Array<Record<string, unknown>>
              )
                .map((h) => ({
                  diameterMm: Number(h.diameter_mm),
                  depthMm: h.depth_mm == null ? null : Number(h.depth_mm),
                  angleToDieDeg:
                    h.angle_to_die_deg == null ? null : Number(h.angle_to_die_deg),
                  variant: String(h.variant ?? ''),
                }))
                .filter((h) => Number.isFinite(h.diameterMm) && h.diameterMm > 0),
            }
          : {}),
        ...(family.family === 'composite'
          ? {
              compositeLaminate: cadMI?.features?.extraction_version
                ? {
                    extractionVersion: cadMI.features.extraction_version,
                    layupDirection: cadMI.features.layup_direction?.vector ?? null,
                    toolAreaMm2: cadMI.features.surfaces?.tool_area_mm2 ?? null,
                    bagAreaMm2: cadMI.features.surfaces?.bag_area_mm2 ?? null,
                    outerAreaMm2: cadMI.features.outline?.outer_area_mm2 ?? null,
                    trimLengthMm: cadMI.features.outline?.trim_length_mm ?? null,
                    openingsAreaMm2: (
                      (cadMI.features.outline?.openings ?? []) as Array<{
                        area_mm2?: number;
                      }>
                    ).reduce((s, o) => s + Number(o.area_mm2 ?? 0), 0),
                    footprintMm: cadMI.features.outline?.footprint_mm ?? null,
                    heightMm: cadMI.features.outline?.height_mm ?? null,
                    curvaturePerM: cadMI.features.curvature?.average_per_m ?? null,
                    holeCount: Array.isArray(cadMI.features.holes)
                      ? cadMI.features.holes.length
                      : 0,
                    levels: (
                      (cadMI.features.thickness?.levels ?? []) as Array<
                        Record<string, unknown>
                      >
                    ).map((l) => ({
                      thicknessMm: Number(l.thickness_mm),
                      regionAreaMm2: Number(l.region_area_mm2),
                      regionPerimeterMm: Number(l.region_perimeter_mm),
                      faceIds: (l.face_ids ?? []) as number[],
                    })),
                  }
                : null,
            }
          : {}),
        ...(family.family === 'additive'
          ? {
              additiveBuild: cadMI?.features?.extraction_version
                ? {
                    extractionVersion: cadMI.features.extraction_version,
                    holes: cadMI.features.holes ?? null,
                    voids: cadMI.features.voids ?? null,
                    axis: cadMI.features.build_direction?.axis ?? null,
                    partVolumeMm3: cadMI.features.part_volume_mm3 ?? null,
                    surfaceAreaMm2: cadMI.features.surface_area_mm2 ?? null,
                    candidates: Object.fromEntries(
                      Object.entries(
                        (cadMI.features.candidates ?? {}) as Record<
                          string,
                          Record<string, any>
                        >,
                      ).map(([axis, c]) => [
                        axis,
                        {
                          buildHeightMm: Number(c.build_height_mm),
                          footprintMm: (c.footprint_mm ?? []) as number[],
                          byAngle: Object.fromEntries(
                            Object.entries(
                              (c.by_angle ?? {}) as Record<string, Record<string, any>>,
                            ).map(([deg, a]) => [
                              deg,
                              {
                                overhangAreaMm2: Number(a.overhang_area_mm2 ?? 0),
                                overhangProjectedAreaMm2: Number(
                                  a.overhang_projected_area_mm2 ?? 0,
                                ),
                                supportVolumeMm3: Number(a.support_volume_mm3 ?? 0),
                                plateContactAreaMm2: Number(
                                  a.plate_contact_area_mm2 ?? 0,
                                ),
                                overhangRegions: Number(a.overhang_regions ?? 0),
                              },
                            ]),
                          ),
                        },
                      ]),
                    ),
                  }
                : null,
            }
          : {}),
        ...(family.family === 'pcb'
          ? {
              pcbModelGeometry: cadMI?.features?.extraction_version
                ? {
                    extractionVersion: cadMI.features.extraction_version,
                    board: cadMI.features.board ?? null,
                    holes: cadMI.features.holes ?? [],
                    cutouts: cadMI.features.cutouts ?? [],
                    components: cadMI.features.components ?? null,
                    unresolved: cadMI.features.unresolved ?? [],
                  }
                : null,
            }
          : {}),
        ...(family.family === 'roto_blow'
          ? {
              rotoBlowGeometry: cadMI?.features?.extraction_version
                ? {
                    extractionVersion: cadMI.features.extraction_version,
                    envelopeMm: cadMI.features.envelope_mm ?? null,
                    partVolumeMm3: cadMI.features.part_volume_mm3 ?? null,
                    surfaceAreaMm2: cadMI.features.surface_area_mm2 ?? null,
                    wall: cadMI.features.wall ?? null,
                    hollow: cadMI.features.hollow ?? null,
                    inside: cadMI.features.inside ?? null,
                    partingLineMm: cadMI.features.parting_line_mm ?? null,
                    perimeterMm: cadMI.features.perimeter_mm ?? null,
                    spouts: cadMI.features.spouts ?? null,
                    holes: cadMI.features.holes ?? null,
                    voids: cadMI.features.voids ?? null,
                  }
                : null,
            }
          : {}),
        ...(isSheetMetal
          ? {
              hydroformGeometry: hydroformGeometry(
                (cadMI as { features?: { hydroform?: unknown } } | undefined)?.features
                  ?.hydroform,
              ),
              rollFormGeometry: rollFormGeometry(
                (cadMI as { features?: { roll_form?: unknown } } | undefined)?.features
                  ?.roll_form,
              ),
            }
          : {}),
        ...(machiningFeatures && 'stock' in machiningFeatures
          ? { machiningStock: machiningStock(machiningFeatures.stock) }
          : {}),
        ...(family.family === 'bar_tube'
          ? {
              barTubeGeometry: cadMI?.features?.extraction_version
                ? {
                    extractionVersion: cadMI.features.extraction_version,
                    stockForm: cadMI.features.stock_form ?? null,
                    reason: cadMI.features.reason ?? null,
                    section: cadMI.features.section ?? null,
                    developedLengthMm: cadMI.features.developed_length_mm ?? null,
                    bends: cadMI.features.bends ?? [],
                    holes: cadMI.features.holes ?? [],
                    complexHoles: cadMI.features.complex_holes ?? [],
                    cutouts: cadMI.features.cutouts ?? [],
                    ends: cadMI.features.ends ?? [],
                    forms: cadMI.features.forms ?? [],
                    plate: cadMI.features.plate ?? null,
                  }
                : null,
            }
          : {}),
        ...(isCasting
          ? {
              castingDomain,
              castingSetupAxis: cadMI?.features?.primary_setup_axis ?? null,
              castingPartingPlaneOffsetMm:
                cadMI?.features?.parting_plane_offset_mm ?? null,
              castingProjectedAreaMm2: cadMI?.features?.projected_area_mm2 ?? null,
              castingPartingFootprintMm: cadMI?.features?.parting_footprint_mm ?? null,
              castingPullExtentMm: cadMI?.features?.pull_extent_mm ?? null,
              castingPartingPerimeterMm: cadMI?.features?.parting_perimeter_mm ?? null,
              castingCores:
                cadMI?.features?.core_count == null
                  ? null
                  : (cadMI?.features?.cores ?? []),
              castingWallNominalMm: cadMI?.features?.wall_thickness_nominal_mm ?? null,
              castingWallMinMm: cadMI?.features?.wall_thickness_min_mm ?? null,
              castingWallMaxMm: cadMI?.features?.wall_thickness_max_mm ?? null,
              castingSimpleHoleCount: cadMI?.features?.simple_hole_count ?? 0,
              castingMultiStepHoleCount: cadMI?.features?.multi_step_hole_count ?? 0,
              castingComboVoidCount: cadMI?.features?.combo_void_count ?? 0,
              castingVoidCount: cadMI?.features?.void_count ?? 0,
              castingSlideBundleCount: cadMI?.features?.slide_bundle_count ?? 0,
              castingPlanarFaceCount: cadMI?.features?.planar_face_count ?? 0,
              castingCurvedWallCount: cadMI?.features?.curved_wall_count ?? 0,
              castingCurvedSurfaceCount: cadMI?.features?.curved_surface_count ?? 0,
              castingSharpEdgeCount: cadMI?.features?.sharp_edge_count ?? 0,
              castingNotSupportedFaceCount: (
                cadMI?.features?.not_supported_face_ids ?? []
              ).length,
              castingSetupAxes: (
                (cadMI?.features?.setup_axis_candidates ?? []) as Array<{
                  recognition_status?: string;
                  axis?: number[];
                }>
              )
                .filter(
                  (c) =>
                    c.recognition_status === 'recognized' &&
                    Array.isArray(c.axis) &&
                    c.axis.length === 3,
                )
                .map((c) => c.axis as number[]),
            }
          : {}),
      },
      dfmWarnings: this.buildDFMWarnings(geo, cadResult),
      validationResults: this.buildValidationChecks(geo, family.family, cadResult),
      manufacturabilityScore: this.extractManufacturabilityScore(cadResult),
      feature_graph_version: currentFeatureGraphVersion(),
      ...(isMachiningFamily(family.family)
        ? { machining_features_version: MACHINING_FEATURES_VERSION }
        : {}),
      cad_engine_version: process.env.CAD_ENGINE_VERSION ?? 'geo_v5',
      analyzed_at: new Date().toISOString(),
      ...(cadV2
        ? {
            feature_graph_v2: this.attachCanonicalOperations(
              cadV2,
              family.family,
              castingDomain,
            ),
          }
        : {}),
      ...(machiningFeatures ? { machining_features: machiningFeatures } : {}),
      ...(cadResult?.pmi ? { pmi: cadResult.pmi } : {}),
      ...(cadResult?.face_graph ? { face_graph: cadResult.face_graph } : {}),
      ...(cadResult?.geometry_features?.manufacturing_features?.component_features
        ? {
            component_features:
              cadResult.geometry_features.manufacturing_features.component_features,
          }
        : {}),
    };
    const _cf = (featureGraph as any).component_features;
    this.logger.log(
      `[component_features] ${_cf ? `stored in featureGraph (axes=${_cf.setup_axes_candidates?.length ?? 0})` : 'NOT stored — cadResult path returned nothing'}`,
    );
    return featureGraph;
  }

  private attachCanonicalOperations(
    cadV2: any,
    cadFamily: string | null | undefined,
    castingDomain?: string | null,
  ): any {
    if (!cadV2?.features?.length) return cadV2;
    if (castingDomain && castingDomain in REFERENCE_FEATURE_OPERATIONS) {
      const ops = REFERENCE_FEATURE_OPERATIONS[
        castingDomain as keyof typeof REFERENCE_FEATURE_OPERATIONS
      ] as Readonly<Record<string, readonly string[]>>;
      return {
        ...cadV2,
        features: cadV2.features.map((f: any) => {
          const allowed = ops[f.feature_type];
          return allowed ? { ...f, catalog_operations: [...allowed] } : f;
        }),
      };
    }
    const family = machiningRouteFamilyOf(cadFamily);
    return {
      ...cadV2,
      features: cadV2.features.map((f: any) => {
        const canonicalOperation = resolveCanonicalOperation(
          f.feature_type,
          f.variant,
          family,
        );
        return canonicalOperation ? { ...f, canonical_operation: canonicalOperation } : f;
      }),
    };
  }

  private extractManufacturabilityScore(cadResult?: any): number | undefined {
    if (!cadResult) return undefined;
    const normalize = (raw: any): number | undefined => {
      const n = parseFloat(raw);
      if (!isFinite(n)) return undefined;
      return n <= 1 ? Math.round(n * 100) : Math.round(n);
    };
    const mi =
      cadResult?.geometry_features?.manufacturing_features?.manufacturing_intelligence;
    const miScore = normalize(mi?.manufacturability_score);
    if (miScore != null) return miScore;
    const dfmScore = normalize(
      cadResult?.dfm_analysis?.manufacturability_score ??
        cadResult?.geometry_features?.dfm_analysis?.manufacturability_score,
    );
    return dfmScore;
  }

  private buildDFMWarnings(geo: RawGeometry, cadResult?: any): object[] {
    const warnings: object[] = [];
    let id = 0;

    const cadMI =
      cadResult?.geometry_features?.manufacturing_features?.manufacturing_intelligence;
    const isIM = cadMI?.detected_family === 'plastic_molded';

    if (isIM && cadMI?.features) {
      const f = cadMI.features;
      const undercut: number = f.undercut_face_count ?? 0;
      const wallNominal: number = f.wall_thickness_nominal_mm ?? 0;
      const uniformityRatio: number = f.wall_uniformity_ratio ?? 0;
      const partingComplexity: number = f.parting_complexity ?? 0;
      const ribCount: number = f.rib_count ?? f.rib_count_proxy ?? 0;
      const filletCount: number = f.fillet_count ?? 0;
      const insertCount: number = f.insert_candidate_count ?? 0;

      if (undercut > 0) {
        warnings.push({
          id: `dfm_im_undercut_${id++}`,
          severity: 'critical',
          category: 'undercut',
          message: `${undercut} undercut face(s) detected — side-action or lifter required.`,
          recommendation:
            'Redesign feature to eliminate undercut or budget for side-action tooling ' +
            '($2,000–$8,000 per direction). Side actions increase cycle time by ~10–15%.',
        });
      }

      if (wallNominal > 0 && uniformityRatio > 0.4) {
        warnings.push({
          id: `dfm_im_wall_variation_${id++}`,
          severity: 'warning',
          category: 'thin_wall',
          message: `Wall thickness variation ${(uniformityRatio * 100).toFixed(0)}% of nominal — warpage and differential shrinkage risk.`,
          recommendation:
            'Uniform wall thickness within ±20% of nominal minimises differential cooling, ' +
            'reduces weld lines, and balances cavity fill pressure.',
        });
      }

      if (partingComplexity >= 0.5) {
        warnings.push({
          id: `dfm_im_parting_${id++}`,
          severity: partingComplexity >= 0.75 ? 'critical' : 'warning',
          category: 'general',
          message: `Complex parting geometry (score: ${(partingComplexity * 100).toFixed(0)}%) — stepped shutoff likely.`,
          recommendation:
            'Simplify parting to a single plane where possible. ' +
            'Stepped shutoffs require tight land tolerances (±0.02 mm) to prevent flash and increase mold cost by 20–40%.',
        });
      }

      if (ribCount > 0 && filletCount === 0) {
        warnings.push({
          id: `dfm_im_rib_fillet_${id++}`,
          severity: 'warning',
          category: 'fillet',
          message: `${ribCount} rib(s) detected — base fillets not confirmed.`,
          recommendation:
            'Add R ≥ 0.3× wall thickness fillet at all rib roots. ' +
            'Sharp rib bases concentrate stress and cause sink marks on the opposite face.',
        });
      }

      if (insertCount > 0) {
        warnings.push({
          id: `dfm_im_inserts_${id++}`,
          severity: 'info',
          category: 'general',
          message: `${insertCount} threaded insert location(s) detected.`,
          recommendation:
            'Confirm insert type (Helicoil / Spiralform / ultrasonic press-in) and specify ' +
            'pull-out torque on drawing. Boss OD should be 2× insert OD.',
        });
      }

      return warnings;
    }

    if (geo.sheetThicknessMm > 0 && geo.sheetThicknessMm < 1.0) {
      warnings.push({
        id: `dfm_thin_wall_${id++}`,
        severity: 'warning',
        category: 'thin_wall',
        message: `Sheet thickness ${geo.sheetThicknessMm.toFixed(1)} mm may cause distortion during forming.`,
        recommendation: 'Increase to ≥ 1.0 mm for structural frames.',
      });
    }

    if (geo.sheetThicknessMm > 0 && geo.bendRadii.length > 0) {
      const minBendRadius = geo.sheetThicknessMm * 0.8;
      const smallestRadius = Math.min(...geo.bendRadii);
      if (smallestRadius < minBendRadius) {
        warnings.push({
          id: `dfm_bend_radius_${id++}`,
          severity: 'warning',
          category: 'sharp_corner',
          message: `Minimum bend radius ${smallestRadius.toFixed(1)} mm is below 0.8× thickness (${minBendRadius.toFixed(1)} mm).`,
          recommendation: `Increase bend radius to ≥ ${minBendRadius.toFixed(1)} mm to prevent cracking.`,
        });
      }
    }

    if (geo.sheetThicknessMm > 0 && warnings.length === 0) {
      warnings.push({
        id: `dfm_general_${id++}`,
        severity: 'info',
        category: 'general',
        message: 'Consider adding edge breaks (0.3 mm × 45°) to all laser-cut edges.',
        recommendation: 'Reduces injury risk during assembly and handling.',
      });
    }

    return warnings;
  }

  private buildValidationChecks(
    geo: RawGeometry,
    family: string | null,
    cadResult?: any,
  ): object[] {
    const checks: object[] = [];

    const cadMI =
      cadResult?.geometry_features?.manufacturing_features?.manufacturing_intelligence;
    const isIM = family === 'plastic_molded';

    if (isIM && cadMI?.features) {
      const f = cadMI.features;
      const undercut: number = f.undercut_face_count ?? 0;
      const uniformityRatio: number = f.wall_uniformity_ratio ?? 0;
      const partingComplexity: number = f.parting_complexity ?? 0;

      checks.push({
        id: 'check_im_undercut',
        check: 'No undercuts (single-action pull)',
        passed: undercut === 0,
        severity: undercut === 0 ? 'info' : 'critical',
        actualValue: undercut === 0 ? 'Clear' : `${undercut} undercut face(s)`,
        threshold: '0 undercut faces',
        ...(undercut > 0
          ? { recommendation: 'Eliminate undercuts or design in side-action tooling.' }
          : {}),
      });

      const uniformityOk = uniformityRatio <= 0.4;
      checks.push({
        id: 'check_im_wall_uniformity',
        check: 'Wall uniformity (variation ≤ 40% of nominal)',
        passed: uniformityOk,
        severity: uniformityOk ? 'info' : 'warning',
        actualValue: `${(uniformityRatio * 100).toFixed(0)}% variation`,
        threshold: '≤ 40% of nominal',
        ...(uniformityOk
          ? {}
          : {
              recommendation:
                'Uniform walls minimise warpage and differential shrinkage.',
            }),
      });

      const partingOk = partingComplexity < 0.5;
      checks.push({
        id: 'check_im_parting',
        check: 'Parting line complexity acceptable (< 50%)',
        passed: partingOk,
        severity: partingOk ? 'info' : partingComplexity >= 0.75 ? 'critical' : 'warning',
        actualValue: `${(partingComplexity * 100).toFixed(0)}%`,
        threshold: '< 50%',
        ...(partingOk
          ? {}
          : {
              recommendation:
                'Simplify parting plane to reduce flash risk and tooling cost.',
            }),
      });

      const score = this.extractManufacturabilityScore(cadResult);
      if (score != null) {
        const passed = score >= 60;
        checks.push({
          id: 'check_mfr_score',
          check: 'Manufacturability score',
          passed,
          severity: passed ? (score >= 80 ? 'info' : 'warning') : 'critical',
          actualValue: `${score}/100`,
          threshold: '≥ 60',
          ...(passed
            ? {}
            : { recommendation: 'Review DFM warnings and redesign flagged features.' }),
        });
      }

      return checks;
    }

    const isSheetMetal = family === 'sheet_metal';

    if (geo.sheetThicknessMm > 0) {
      const minThickness = isSheetMetal ? 0.8 : 1.0;
      const passed = geo.sheetThicknessMm >= minThickness;
      checks.push({
        id: 'check_wall_thickness',
        check: 'Wall thickness adequate',
        passed,
        severity: passed ? 'info' : 'warning',
        actualValue: `${geo.sheetThicknessMm.toFixed(1)} mm`,
        threshold: `≥ ${minThickness} mm`,
        ...(passed
          ? {}
          : { recommendation: 'Increase wall thickness to prevent distortion.' }),
      });
    }

    if (geo.bendCount > 0 && geo.sheetThicknessMm > 0 && geo.bendRadii.length > 0) {
      const minBendRadius = geo.sheetThicknessMm * 0.8;
      const smallestRadius = Math.min(...geo.bendRadii);
      const passed = smallestRadius >= minBendRadius;
      checks.push({
        id: 'check_bend_radius',
        check: 'Bend radius adequate',
        passed,
        severity: passed ? 'info' : 'warning',
        actualValue: `${smallestRadius.toFixed(1)} mm`,
        threshold: `≥ ${minBendRadius.toFixed(1)} mm`,
        ...(passed
          ? {}
          : {
              recommendation: `Increase minimum bend radius to ${minBendRadius.toFixed(1)} mm.`,
            }),
      });
    }

    if (geo.holeCount > 0 && geo.featureSource === 'step_topology') {
      const passed = geo.holeCount < 200;
      checks.push({
        id: 'check_hole_count',
        check: 'Hole count in range',
        passed,
        severity: passed ? 'info' : 'warning',
        actualValue: String(geo.holeCount),
        threshold: '≤ 200',
        ...(passed ? {} : { recommendation: 'Consider splitting into sub-assemblies.' }),
      });
    }

    const score = this.extractManufacturabilityScore(cadResult);
    if (score != null) {
      const passed = score >= 60;
      checks.push({
        id: 'check_mfr_score',
        check: 'Manufacturability score',
        passed,
        severity: passed ? (score >= 80 ? 'info' : 'warning') : 'critical',
        actualValue: `${score}/100`,
        threshold: '≥ 60',
        ...(passed
          ? {}
          : { recommendation: 'Review DFM warnings and improve feature design.' }),
      });
    }

    return checks;
  }

  async measureForAutoFill(
    fileBuffer: Buffer,
    fileName: string,
  ): Promise<{
    suggestions: { name: string; partNumber: string };
    geometry: {
      volume: number;
      surfaceArea: number;
      boundingBox: { length: number; width: number; height: number };
    };
  }> {
    const ext = path.extname(fileName).toLowerCase().replace('.', '') || 'step';
    const FormData = require('form-data');
    const form = new FormData();
    form.append('file', fileBuffer, {
      filename: `model.${ext}`,
      contentType: 'application/octet-stream',
    });
    const response = await cadEngineHttp.post(
      `${this.cadEngineUrl}/measure/geometry`,
      form,
      {
        headers: {
          ...form.getHeaders(),
          ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
        },
        timeout: 600_000,
        maxContentLength: 150 * 1024 * 1024,
      },
    );
    const d = response.data ?? {};
    const bb = d.bounding_box ?? {};
    return {
      suggestions: {
        name: this.inferName(fileName),
        partNumber: this.generatePartNumber(fileName),
      },
      geometry: {
        volume: Number(d.volume_mm3) || 0,
        surfaceArea: Number(d.surface_area_mm2) || 0,
        boundingBox: {
          length: Number(bb.length) || 0,
          width: Number(bb.width) || 0,
          height: Number(bb.height) || 0,
        },
      },
    };
  }

  async cadAnalysisProgress(runId: string): Promise<CadAnalysisProgress | null> {
    try {
      const { data } = await axios.get<{
        step?: unknown;
        percent?: unknown;
        elapsed_seconds?: unknown;
        remaining_seconds?: unknown;
      }>(`${this.cadEngineUrl}/analyze/progress/${encodeURIComponent(runId)}`, {
        headers: { ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: CAD_PROGRESS_TIMEOUT_MS,
      });
      if (typeof data?.step !== 'string') return null;
      return {
        step: data.step,
        percent: typeof data.percent === 'number' ? data.percent : null,
        remainingSeconds:
          typeof data.remaining_seconds === 'number' ? data.remaining_seconds : null,
      };
    } catch {
      return null;
    }
  }

  private async callCADEngineStateless(
    fileBuffer: Buffer,
    fileName: string,
    forceReanalysis = false,
    familyHint?: string,
    pullDirection?: string,
    runId?: string,
  ): Promise<any> {
    const ext = path.extname(fileName).toLowerCase().replace('.', '') || 'step';
    const contentTypeMap: Record<string, string> = {
      step: 'application/step',
      stp: 'application/step',
      iges: 'application/iges',
      igs: 'application/iges',
      stl: 'model/stl',
      obj: 'application/octet-stream',
    };

    const FormData = require('form-data');
    const form = new FormData();
    form.append('file', fileBuffer, {
      filename: `model.${ext}`,
      contentType: contentTypeMap[ext] ?? 'application/octet-stream',
    });
    form.append('strategy', 'balanced');
    form.append('bypass_format_check', 'true');
    form.append('force_reanalysis', String(forceReanalysis));
    if (familyHint) {
      form.append('family_hint', familyHint);
    }
    if (pullDirection) {
      form.append('pull_direction', pullDirection);
    }
    if (runId) {
      form.append('run_id', runId);
    }

    const response = await cadEngineHttp.post(
      `${this.cadEngineUrl}/analyze/geometry`,
      form,
      {
        headers: {
          ...form.getHeaders(),
          ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
        },
        timeout: 600_000,
        maxContentLength: 150 * 1024 * 1024,
      },
    );

    if (!response.data?.success) {
      throw new Error('CAD engine returned unsuccessful result');
    }
    return response.data;
  }

  private extractGeometryFromCADResult(cadResult: any): RawGeometry {
    const gf = cadResult?.geometry_features ?? {};
    const bbox = gf?.bounding_box ?? {};
    const mf = gf?.manufacturing_features ?? {};
    const smf = mf?.manufacturing_intelligence?.features ?? {};

    this.logger.debug(
      `[smf] family=${mf?.manufacturing_intelligence?.detected_family ?? 'n/a'} ` +
        `holes=${smf?.hole_count ?? 'null'} groups=${Array.isArray(smf?.hole_groups) ? smf.hole_groups.length : 0} ` +
        `bends=${smf?.bend_count ?? 'null'} thickness=${smf?.sheet_thickness_mm ?? 'null'} ` +
        `cut_length=${smf?.cut_length_mm ?? 'null'}`,
    );

    const safe = (v: any, fallback = 0): number => {
      const n = parseFloat(v);
      return isFinite(n) ? n : fallback;
    };

    const cncSummary = machiningFeatureCounts(cadResult?.machining_features);
    const resolvedHoleCount = cncSummary
      ? cncSummary.drilledHoles
      : safe(
          smf?.hole_count ?? mf?.holes?.count ?? gf?.feature_detection?.holes_detected,
          0,
        );

    return {
      volume: safe(gf.volume_mm3 ?? gf.estimated_volume_mm3, 0),
      surfaceArea: safe(gf.surface_area_mm2 ?? gf.surface_area_estimation, 0),
      boundingBox: {
        length: safe(bbox.length ?? bbox.x, 0),
        width: safe(bbox.width ?? bbox.y, 0),
        height: safe(bbox.height ?? bbox.z, 0),
      },
      holeCount: resolvedHoleCount,
      pocketCount: safe(cncSummary?.pockets ?? mf?.pockets?.count, 0),
      thinWallCount:
        (mf?.thin_walls ?? 0) > 0 || gf?.feature_detection?.thin_walls ? 1 : 0,
      bendCount: safe(smf?.bend_count, 0),
      cutLengthMm: safe(smf?.cut_length_mm, 0),
      cutLengthBreakdown: smf?.cut_length_breakdown
        ? {
            outerProfileMm: safe(smf.cut_length_breakdown.outer_profile_mm, 0),
            circularHolesMm: safe(smf.cut_length_breakdown.circular_holes_mm, 0),
            internalProfilesMm: safe(smf.cut_length_breakdown.internal_profiles_mm, 0),
          }
        : undefined,
      longestContinuousCutMm:
        smf?.longest_continuous_cut_mm != null
          ? safe(smf.longest_continuous_cut_mm, 0)
          : undefined,
      sharpCornerCount:
        smf?.sharp_corner_count != null ? safe(smf.sharp_corner_count, 0) : undefined,
      acuteCornerCount:
        smf?.acute_corner_count != null ? safe(smf.acute_corner_count, 0) : undefined,
      smallHoleCount:
        smf?.small_hole_count != null ? safe(smf.small_hole_count, 0) : undefined,
      extrudedFlangeCount:
        smf?.extruded_flange_count != null
          ? safe(smf.extruded_flange_count, 0)
          : undefined,
      rolledFormCount:
        smf?.rolled_form_count != null ? safe(smf.rolled_form_count, 0) : undefined,
      formedFeatureCount:
        smf?.formed_feature_count != null ? safe(smf.formed_feature_count, 0) : undefined,
      lanceCount: smf?.lance_count != null ? safe(smf.lance_count, 0) : undefined,
      bendFlangeRelationships: Array.isArray(smf?.bend_flange_relationships)
        ? smf.bend_flange_relationships.map((r: any) => ({
            bendAFaceIds: r.bend_a_face_ids ?? [],
            bendBFaceIds: r.bend_b_face_ids ?? [],
            sharedFlangeFaceId: r.shared_flange_face_id,
            flangeWidthMm: r.flange_width_mm ?? null,
            foldRelativeOrientation: r.fold_relative_orientation ?? null,
            recognitionStatus: r.recognition_status,
          }))
        : undefined,
      thinWebCount: smf?.thin_web_count != null ? safe(smf.thin_web_count, 0) : undefined,
      internalProfileCount:
        smf?.internal_profile_count != null
          ? safe(smf.internal_profile_count, 0)
          : undefined,
      boundingRectMm2: smf?.flat_pattern_bounding_rect_mm2
        ? safe(smf.flat_pattern_bounding_rect_mm2, 0)
        : undefined,
      flatPatternBoundingLengthMm:
        smf?.flat_pattern_bounding_length_mm != null
          ? safe(smf.flat_pattern_bounding_length_mm, 0)
          : undefined,
      flatPatternBoundingWidthMm:
        smf?.flat_pattern_bounding_width_mm != null
          ? safe(smf.flat_pattern_bounding_width_mm, 0)
          : undefined,
      flatPatternOutlinePointsMm:
        Array.isArray(smf?.flat_pattern_outline_points_mm) &&
        smf.flat_pattern_outline_points_mm.length > 0
          ? smf.flat_pattern_outline_points_mm
          : undefined,
      flatPatternHolesMm: Array.isArray(smf?.flat_pattern_holes_mm)
        ? smf.flat_pattern_holes_mm
        : undefined,
      flatPatternHolesUnplaced:
        typeof smf?.flat_pattern_holes_unplaced === 'number'
          ? smf.flat_pattern_holes_unplaced
          : undefined,
      flatPatternOutlineSource:
        smf?.flat_pattern_outline_source === 'wire_walk' ? 'wire_walk' : 'unavailable',
      flatPatternBlanks: parseFlatPatternBlanks(smf?.flat_pattern_blanks),
      materialUtilizationPct:
        smf?.material_utilization_pct != null
          ? safe(smf.material_utilization_pct, 0)
          : undefined,
      scrapAreaMm2: smf?.scrap_area_mm2 != null ? safe(smf.scrap_area_mm2, 0) : undefined,
      sheetThicknessMm: safe(smf?.sheet_thickness_mm, 0),
      pierceCount: safe(smf?.pierce_count, 0),
      rapidTraverseSec:
        smf?.rapid_traverse_sec != null ? safe(smf.rapid_traverse_sec, 0) : undefined,
      flatPatternAreaMm2: safe(smf?.flat_pattern_area_mm2, 0),
      holeDiameters:
        Array.isArray(smf?.hole_diameters_mm) && smf.hole_diameters_mm.length > 0
          ? smf.hole_diameters_mm
          : Array.isArray(mf?.holes?.all_diameters) && mf.holes.all_diameters.length > 0
            ? mf.holes.all_diameters
            : [],
      holeGroups: (() => {
        if (Array.isArray(smf?.hole_groups) && smf.hole_groups.length > 0) {
          return (
            smf.hole_groups as Array<{ diameter_mm: number; count: number }>
          ).filter(
            (g) => typeof g.diameter_mm === 'number' && g.diameter_mm > 0 && g.count > 0,
          );
        }
        const fgv2Features = cadResult?.machining_features?.feature_graph_v2?.features;
        if (Array.isArray(fgv2Features) && fgv2Features.length > 0) {
          const map = new Map<number, number>();
          for (const f of fgv2Features as any[]) {
            const isHole =
              (f.feature_type === 'SimpleHole' &&
                ['through', 'blind', 'threaded'].includes(f.variant)) ||
              (f.feature_type === 'MultiStepHole' && f.variant === 'counterbore');
            if (!isHole) continue;
            const diam = f.diameter_mm as number | undefined;
            if (!diam || diam <= 0) continue;
            const rounded = Math.round(diam * 10) / 10;
            map.set(
              rounded,
              (map.get(rounded) ?? 0) + ((f.occurrences as any[])?.length ?? 1),
            );
          }
          return Array.from(map.entries()).map(([diameter_mm, count]) => ({
            diameter_mm,
            count,
          }));
        }
        return [];
      })(),
      counterboreGroups: Array.isArray(smf?.counterbore_groups)
        ? smf.counterbore_groups.filter(
            (g: any) =>
              typeof g.diameter_mm === 'number' && g.diameter_mm > 0 && g.count > 0,
          )
        : [],
      countersinkGroups: Array.isArray(smf?.countersink_groups)
        ? smf.countersink_groups.filter(
            (g: any) =>
              typeof g.diameter_mm === 'number' && g.diameter_mm > 0 && g.count > 0,
          )
        : [],
      bendRadii: Array.isArray(smf?.bend_radii_mm) ? smf.bend_radii_mm : [],
      bendLengths: Array.isArray(smf?.bend_lengths_mm) ? smf.bend_lengths_mm : [],
      bendAngles: Array.isArray(smf?.bend_angles_deg) ? smf.bend_angles_deg : [],
      featureSource:
        cncSummary != null || smf?.hole_count != null
          ? 'step_topology'
          : 'mesh_inference',
    };
  }

  private extractFamilyClassification(cadResult: any): {
    family: string | null;
    confidence: number | null;
    sheetMetalVetoed: boolean;
  } {
    try {
      const mi =
        cadResult?.geometry_features?.manufacturing_features?.manufacturing_intelligence;
      if (!mi || mi.error)
        return { family: null, confidence: null, sheetMetalVetoed: false };
      const family: string | null =
        typeof mi.detected_family === 'string' ? mi.detected_family : null;
      const rawConfidence = mi.family_confidence;
      const confidence = rawConfidence != null ? parseFloat(rawConfidence) : null;
      const reasons: unknown[] = Array.isArray(mi.classification_reason)
        ? mi.classification_reason
        : [];
      const sheetMetalVetoed = reasons.some(
        (r) => typeof r === 'string' && r.includes('Sheet-metal veto'),
      );
      return {
        family,
        confidence: confidence !== null && isFinite(confidence) ? confidence : null,
        sheetMetalVetoed,
      };
    } catch {
      return { family: null, confidence: null, sheetMetalVetoed: false };
    }
  }

  private static readonly CAD_FAMILY_TO_PROCESS_GROUP = CAD_FAMILY_TO_PROCESS_GROUP;

  familyHintForProcessGroup(processGroup: string | null | undefined): string | undefined {
    return familyHintOfProcessGroup(processGroup);
  }

  private async resolveDbDrivenProcessLabel(
    cadFamily: string,
    accessToken: string,
  ): Promise<string | null> {
    const processGroup = AutoFillService.CAD_FAMILY_TO_PROCESS_GROUP[cadFamily];
    if (!processGroup) return null;

    const client = this.databaseService.getClient(accessToken);
    const { data, error } = await client
      .from('process_taxonomy')
      .select('process_group')
      .eq('process_group', processGroup)
      .eq('roadmap_status', 'production')
      .limit(1);
    if (error || !data || data.length === 0) return null;
    return processOfFamily(cadFamily) ?? null;
  }

  private async resolveSuggestedMachine(
    family: string | null,
    featureGraph: any,
    accessToken: string,
  ): Promise<string | null> {
    let processName: string | null = null;
    if (family === 'milled') {
      const { rule } = await this.machiningLookup.getSetupAxisRule();
      const { required } = requiredMilledClassFromToolAxes(
        featureGraph?.feature_graph_v2?.features,
        rule,
      );
      if (!required) return null;
      processName = required
        .split('_')
        .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    } else if (family === 'turned') {
      processName = '2 Axis Lathe';
    } else if (family === 'mill_turn') {
      processName = 'MillTurn';
    }
    if (!processName) return null;

    const client = this.databaseService.getClient(accessToken);
    const { data, error } = await client
      .from('process_taxonomy')
      .select('process_name')
      .eq('process_group', AutoFillService.CAD_FAMILY_TO_PROCESS_GROUP[family!])
      .eq('process_name', processName)
      .eq('roadmap_status', 'production')
      .limit(1);
    if (error || !data || data.length === 0) {
      this.logger.warn(
        `[classify] catalog machine "${processName}" has no production process_taxonomy row -- no badge machine`,
      );
      return null;
    }
    return (data[0] as { process_name: string }).process_name;
  }

  private sanitizeGeometry(geo: RawGeometry): RawGeometry {
    const clamp = (v: number, max: number): number =>
      Number.isFinite(v) && v >= 0 && v <= max ? v : 0;
    return {
      volume: clamp(geo.volume, 1e10),
      surfaceArea: clamp(geo.surfaceArea, 1e8),
      boundingBox: {
        length: clamp(geo.boundingBox.length, 10_000),
        width: clamp(geo.boundingBox.width, 10_000),
        height: clamp(geo.boundingBox.height, 10_000),
      },
      holeCount: Math.min(Math.max(0, geo.holeCount ?? 0), 1000),
      pocketCount: Math.min(Math.max(0, geo.pocketCount ?? 0), 500),
      thinWallCount: Math.min(Math.max(0, geo.thinWallCount ?? 0), 100),
      bendCount: Math.min(Math.max(0, geo.bendCount ?? 0), 100),
      cutLengthMm: clamp(geo.cutLengthMm, 100_000),
      cutLengthBreakdown: geo.cutLengthBreakdown,
      longestContinuousCutMm: geo.longestContinuousCutMm,
      sharpCornerCount: geo.sharpCornerCount,
      acuteCornerCount: geo.acuteCornerCount,
      smallHoleCount: geo.smallHoleCount,
      extrudedFlangeCount: geo.extrudedFlangeCount,
      rolledFormCount: geo.rolledFormCount,
      formedFeatureCount: geo.formedFeatureCount,
      lanceCount: geo.lanceCount,
      bendFlangeRelationships: geo.bendFlangeRelationships,
      thinWebCount: geo.thinWebCount,
      internalProfileCount: geo.internalProfileCount,
      rapidTraverseSec: geo.rapidTraverseSec,
      boundingRectMm2: geo.boundingRectMm2,
      flatPatternBoundingLengthMm: geo.flatPatternBoundingLengthMm,
      flatPatternBoundingWidthMm: geo.flatPatternBoundingWidthMm,
      flatPatternOutlinePointsMm: Array.isArray(geo.flatPatternOutlinePointsMm)
        ? geo.flatPatternOutlinePointsMm
        : undefined,
      flatPatternHolesMm: Array.isArray(geo.flatPatternHolesMm)
        ? geo.flatPatternHolesMm
        : undefined,
      flatPatternHolesUnplaced:
        typeof geo.flatPatternHolesUnplaced === 'number'
          ? geo.flatPatternHolesUnplaced
          : undefined,
      flatPatternOutlineSource: geo.flatPatternOutlineSource,
      flatPatternBlanks: Array.isArray(geo.flatPatternBlanks)
        ? geo.flatPatternBlanks
        : undefined,
      materialUtilizationPct: geo.materialUtilizationPct,
      scrapAreaMm2: geo.scrapAreaMm2,
      sheetThicknessMm: clamp(geo.sheetThicknessMm, 50),
      pierceCount: Math.min(Math.max(0, geo.pierceCount ?? 0), 500),
      flatPatternAreaMm2: clamp(geo.flatPatternAreaMm2, 1e7),
      holeDiameters: Array.isArray(geo.holeDiameters) ? geo.holeDiameters : [],
      holeGroups: Array.isArray(geo.holeGroups) ? geo.holeGroups : [],
      counterboreGroups: Array.isArray(geo.counterboreGroups)
        ? geo.counterboreGroups
        : [],
      countersinkGroups: Array.isArray(geo.countersinkGroups)
        ? geo.countersinkGroups
        : [],
      bendRadii: Array.isArray(geo.bendRadii) ? geo.bendRadii : [],
      bendLengths: Array.isArray(geo.bendLengths) ? geo.bendLengths : [],
      bendAngles: Array.isArray(geo.bendAngles) ? geo.bendAngles : [],
      featureSource: geo.featureSource ?? 'mesh_inference',
    };
  }

  private inferName(fileName: string): string {
    const base = path.basename(fileName, path.extname(fileName));
    return base
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();
  }

  private generatePartNumber(fileName: string): string {
    const base = path
      .basename(fileName, path.extname(fileName))
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '-')
      .replace(/-+/g, '-')
      .substring(0, 12);
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const rand = Math.floor(Math.random() * 900 + 100);
    return `${base}-${date}-${rand}`;
  }

  async analyzeDrawing(
    pdfBuffer: Buffer,
    partNumber?: string,
  ): Promise<DrawingIntelligenceDto> {
    const imageBase64 = pdfBuffer.toString('base64');
    const response = await cadEngineHttp.post(
      `${this.cadEngineUrl}/drawing/analyze`,
      {
        imageBase64,
        mediaType: 'application/pdf',
        ...(partNumber ? { partNumber } : {}),
      },
      {
        headers: {
          'Content-Type': 'application/json',
          ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
        },
        timeout: 60_000,
        maxContentLength: 150 * 1024 * 1024,
      },
    );

    const withVersion = { ...response.data, parserVersion: DRAWING_PARSER_VERSION };
    const instance = plainToInstance(DrawingIntelligenceDto, withVersion);
    const errors = await validate(instance, {
      whitelist: true,
      forbidNonWhitelisted: false,
    });
    if (errors.length > 0) {
      throw new Error(
        `/drawing/analyze returned a response that doesn't match the expected shape: ${errors.map((e) => e.toString()).join('; ')}`,
      );
    }
    return instance;
  }
}
