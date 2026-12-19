import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import { isMachiningFamily } from '../../../domain/part-family';
import {
  keptSheetFrom,
  type KeptSheetReading,
} from '../../drawing-readings/drawing-sheet-metal';
import { MachiningLookupService } from '../costing/machining/lookup/machining-lookup.service';
import {
  machiningRouteFamilyOf,
  resolveCanonicalOperation,
} from '../costing/machining/process/canonical-operation';
import {
  detectMaterialClass,
  largestDrillMm,
} from '../costing/machining/process/cost-machining-engine';
import {
  drawingGdtCallouts,
  resolveGdtCallouts,
} from '../costing/shared/physics/gdt-callouts';
import {
  detectTolerances,
  type ConfirmedReading,
  type ReadTolerance,
} from '../costing/shared/tolerance/auto-detect';
import {
  pmiReviewRowOf,
  resolvePmiRecords,
  type PmiReviewRow,
} from '../costing/shared/tolerance/pmi-records';
import {
  CastingReferenceService,
  type CastabilityProcess,
} from '../costing/casting/casting-reference.service';
import {
  holeCastability,
  holeProximityCastability,
  type HoleCastability,
} from '../costing/casting/casting-reference';
import {
  castingProcessLabel,
  castingProcessOfFamily,
} from '../costing/casting/casting-cost-summary';
import { resolveScenarioDieCastingProcess } from '../costing/casting/die-casting-process-choice';
import { HPDC_PROCESS } from '../costing/casting/hpdc-engine';
import { GDC_PROCESS } from '../costing/casting/gdc-engine';
import {
  directionalHoleFormability,
  FORGED_HOLES,
  nearNetFinishFormability,
  PRESSED_HOLES,
  type DirectionalHoleRule,
} from '../costing/forging/forging-hole-formability';
import {
  evaluateMachiningNeed,
  type MachiningNeedResult,
} from '../costing/shared/tolerance/machining-need';
import {
  evaluateToleranceDecisions,
  toleranceProfileOf,
  type ToleranceDecision,
  type ToleranceProcessProfile,
} from '../costing/shared/tolerance/process-profile';
import { ToleranceReferenceService } from '../costing/shared/tolerance/tolerance-reference.service';
import {
  GTOL_CATEGORIES,
  itBandMm,
  type GtolCategory,
} from '../costing/shared/tolerance/process-capability';
import {
  DRAWING_MACHINING_VERSION,
  DRAWING_READER_VERSION,
  DrawingReadingError,
  featuresFrom,
  holesFrom,
  questionsFrom,
  readingFromAi,
  shapeFrom,
  tolerancesFrom,
  words,
  type DrawingFeature,
  type DrawingHole,
  type DrawingQuestion,
  type DrawingShape,
  countOfDimensions,
} from '../../drawing-readings/drawing-reading';
import {
  featureInstances,
  parseTolerancePolicy,
  resolveFeatureRequirements,
  type FeatureInstance,
  type ManualTolerance,
  type TolerancePolicy,
  type ToleranceResolution,
} from '../costing/shared/tolerance/feature-tolerances';

export interface FeatureTolerancesView extends ToleranceResolution {
  policy: TolerancePolicy;
  policyErrors: string[];
}

const isCategory = (c: string): c is GtolCategory =>
  (GTOL_CATEGORIES as readonly string[]).includes(c);

const locationOf = (item: {
  scenario_overrides: Record<string, unknown> | null;
}): string | null => {
  const location = item.scenario_overrides?.['location'];
  return typeof location === 'string' ? location : null;
};

const statedWeightG = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 5_000_000 ? v : null;

interface KeptDrawingReading {
  reader: string;
  tolerances: ReadTolerance[];
  generalTolerance: string | null;
  holes: DrawingHole[];
  unsure: string[];
  material: string | null;
  shape: DrawingShape | null;
  features: DrawingFeature[];
  questions: DrawingQuestion[];
  machining?: string | null;
  weightG?: number | null;
  dimensionCount?: number | null;
  sheet?: KeptSheetReading | null;
  keptAt: string;
}

export interface DrawingReadingView {
  source: 'part' | 'drawing';
  tolerances: ReadTolerance[];
  generalTolerance: string | null;
  holes: DrawingHole[];
  shape: DrawingShape | null;
  features: DrawingFeature[];
  questions: DrawingQuestion[];
  reader: string | null;
  machining: string | null;
  unsure: string[];
  notes: string[];
  material: string | null;
  finish: string | null;
  readAt: string | null;
  weightG: number | null;
  dimensionCount: number | null;
  sheet: KeptSheetReading | null;
}

export const CONFIRMED_READINGS_KEY = 'confirmedReadings';
const MAX_CONFIRMED_READINGS = 200;
const MAX_CONFIRMED_FEATURES = 200;

interface StoredConfirmation extends ConfirmedReading {
  drawing: string | null;
  model: string | null;
  confirmedBy: string;
  confirmedAt: string;
}

const modelOf = (item: {
  file_step_path: string | null;
  file_3d_path: string | null;
}): string | null => item.file_step_path ?? item.file_3d_path;

function storedConfirmations(
  overrides: Record<string, unknown> | null | undefined,
): StoredConfirmation[] {
  const kept = overrides?.[CONFIRMED_READINGS_KEY];
  if (!Array.isArray(kept)) return [];
  return (kept as Partial<StoredConfirmation>[]).filter(
    (c): c is StoredConfirmation =>
      typeof c?.stated === 'string' &&
      typeof c.category === 'string' &&
      isCategory(c.category) &&
      typeof c.value === 'number' &&
      c.value > 0 &&
      Array.isArray(c.featureKeys) &&
      c.featureKeys.every((key) => typeof key === 'string'),
  );
}

export function confirmedReadingsOf(item: {
  scenario_overrides: Record<string, unknown> | null;
  file_2d_path: string | null;
  file_step_path: string | null;
  file_3d_path: string | null;
}): ConfirmedReading[] {
  return storedConfirmations(item.scenario_overrides)
    .filter((c) => c.drawing === item.file_2d_path && c.model === modelOf(item))
    .map(({ stated, category, value, featureKeys }) => ({
      stated,
      category,
      value,
      featureKeys,
    }));
}

export function operationThatMakes(
  canonical: string | null | undefined,
  feature: { sizeMm?: number | null; sizeSource?: string | null },
  largestDrillMm: number | null,
): string | null {
  if (!canonical) return null;
  const bored =
    canonical === 'Drilling' &&
    largestDrillMm != null &&
    feature.sizeSource === 'diameter_mm' &&
    (feature.sizeMm ?? 0) > largestDrillMm;
  return bored ? 'Boring' : canonical;
}

@Injectable()
export class FeatureToleranceService {
  constructor(
    private readonly database: DatabaseService,
    private readonly toleranceReference: ToleranceReferenceService,
    private readonly castingReference: CastingReferenceService,
    @Optional() private readonly machiningLookup?: MachiningLookupService,
  ) {}

  private async loadItem(id: string, accessToken: string) {
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('bom_items')
      .select(
        'id, organization_id, feature_graph, drawing_intelligence, drawing_reading, scenario_overrides, family_classification, material_grade, material, file_2d_path, file_3d_path, file_step_path',
      )
      .eq('id', id)
      .maybeSingle();
    if (error)
      throw new InternalServerErrorException(`Failed to read BOM item: ${error.message}`);
    if (!data) throw new NotFoundException(`BOM item with ID ${id} not found`);
    return data as {
      id: string;
      organization_id: string | null;
      feature_graph: any;
      drawing_intelligence: unknown;
      drawing_reading: unknown;
      scenario_overrides: Record<string, unknown> | null;
      family_classification: string | null;
      material_grade: string | null;
      material: string | null;
      file_2d_path: string | null;
      file_3d_path: string | null;
      file_step_path: string | null;
    };
  }

  private instancesOf(item: { feature_graph: any }) {
    const fg = item.feature_graph;
    return featureInstances(
      fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2 ?? null,
    );
  }

  private async pmiReviews(
    id: string,
    featureGraph: any,
    accessToken: string,
  ): Promise<PmiReviewRow[]> {
    if (
      !Array.isArray(featureGraph?.pmi?.records) ||
      featureGraph.pmi.records.length === 0
    )
      return [];
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('pmi_record_reviews')
      .select('*')
      .eq('bom_item_id', id)
      .is('superseded_at', null);
    if (error)
      throw new InternalServerErrorException(
        `Failed to read PMI reviews: ${error.message}`,
      );
    return (data ?? []).map(pmiReviewRowOf);
  }

  async entered(id: string, accessToken: string): Promise<ManualTolerance[]> {
    const { data: rows, error } = await this.database
      .getUserClient(accessToken)
      .from('feature_tolerances')
      .select('feature_key, category, value')
      .eq('bom_item_id', id);
    if (error)
      throw new InternalServerErrorException(
        `Failed to read feature tolerances: ${error.message}`,
      );
    return (rows ?? [])
      .filter((r: any) => isCategory(r.category))
      .map((r: any) => ({
        featureKey: r.feature_key,
        category: r.category,
        value: Number(r.value),
      }));
  }

  async get(id: string, accessToken: string): Promise<FeatureTolerancesView> {
    const item = await this.loadItem(id, accessToken);
    const manual = await this.entered(id, accessToken);
    const parsed = parseTolerancePolicy(item.scenario_overrides?.['tolerancePolicy']);
    const policy = parsed.policy ?? parseTolerancePolicy(null).policy!;
    const instances = this.instancesOf(item);
    const callouts = resolveGdtCallouts(item.feature_graph, item.drawing_intelligence);
    const reading = await this.drawingReadingOf(item, accessToken);
    const iso = reading?.tolerances.some((t) => t.fit)
      ? ((await this.toleranceReference.get(locationOf(item))).reference?.iso ?? null)
      : null;
    const detection = detectTolerances({
      instances,
      records: resolvePmiRecords(
        item.feature_graph,
        await this.pmiReviews(id, item.feature_graph, accessToken),
      ),
      callouts,
      drawingCallouts: drawingGdtCallouts(item.drawing_intelligence),
      generalTolerances:
        (item.drawing_intelligence as { general_tolerances?: string | null } | null)
          ?.general_tolerances ?? null,
      drawingSurfaceFinish: this.surfaceFinishOf(item, instances),
      drawingReading: reading
        ? {
            ...reading,
            confirmed: confirmedReadingsOf(item),
            ...(iso
              ? {
                  bandOfGrade: (grade: number, sizeMm: number) =>
                    itBandMm(grade, sizeMm, iso),
                }
              : {}),
          }
        : null,
    });
    return {
      ...resolveFeatureRequirements({ instances, manual, policy, callouts, detection }),
      policy,
      policyErrors: parsed.errors,
    };
  }

  async keepDrawingReading(
    id: string,
    raw: unknown,
    accessToken: string,
  ): Promise<{ kept: number; leftOut: number }> {
    const item = await this.loadItem(id, accessToken);
    const given = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<
      string,
      unknown
    >;
    const { tolerances, dropped } = tolerancesFrom(given.tolerances);
    const { holes, dropped: holesDropped } = holesFrom(given.holes);
    const { features, dropped: featuresDropped } = featuresFrom(given.features);
    const text = (v: unknown, max: number) =>
      typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null;
    const stated = shapeFrom(given.shape);
    const had = stated
      ? null
      : shapeFrom((item.drawing_reading as { shape?: unknown } | null)?.shape);
    const kept: KeptDrawingReading = {
      reader: DRAWING_READER_VERSION,
      tolerances,
      generalTolerance: text(given.generalTolerance, 120),
      holes,
      unsure: [
        ...words(given.unsure),
        ...(had
          ? [
              'The overall size is the one the part already had: this reading of the drawing states none.',
            ]
          : []),
      ],
      material: text(given.material, 200),
      shape: stated ?? had,
      features,
      questions: questionsFrom(given.questions),
      weightG: statedWeightG(given.weightG),
      dimensionCount:
        countOfDimensions(given.dimensionCount) ??
        countOfDimensions(
          (item.drawing_reading as { dimensionCount?: unknown } | null)?.dimensionCount,
        ),
      keptAt: new Date().toISOString(),
    };
    const { error } = await this.database
      .getUserClient(accessToken)
      .from('bom_items')
      .update({ drawing_reading: kept })
      .eq('id', id);
    if (error)
      throw new InternalServerErrorException(
        `Failed to keep the drawing's reading: ${error.message}`,
      );
    return {
      kept: tolerances.length + holes.length + features.length,
      leftOut: dropped + holesDropped + featuresDropped,
    };
  }

  async keepMachiningReading(
    id: string,
    raw: { features: unknown; questions: unknown },
    accessToken: string,
  ): Promise<{ features: number; questions: number; leftOut: number }> {
    const view = await this.latestReading(
      await this.loadItem(id, accessToken),
      accessToken,
    );
    if (!view)
      throw new BadRequestException({
        code: 'drawing_not_read',
        message:
          "The part's drawing has not been read: read it before its machined features.",
      });
    const { features, dropped } = featuresFrom(raw.features);
    const questions = questionsFrom(raw.questions);
    const kept: KeptDrawingReading = {
      reader: view.reader ?? DRAWING_READER_VERSION,
      tolerances: view.tolerances,
      generalTolerance: view.generalTolerance,
      holes: view.holes,
      unsure: view.unsure,
      material: view.material,
      shape: view.shape,
      features,
      questions,
      machining: DRAWING_MACHINING_VERSION,
      weightG: view.weightG,
      dimensionCount: view.dimensionCount,
      ...(view.sheet ? { sheet: view.sheet } : {}),
      keptAt: new Date().toISOString(),
    };
    const { error } = await this.database
      .getUserClient(accessToken)
      .from('bom_items')
      .update({ drawing_reading: kept })
      .eq('id', id);
    if (error)
      throw new InternalServerErrorException(
        `Failed to keep the drawing's machining reading: ${error.message}`,
      );
    return { features: features.length, questions: questions.length, leftOut: dropped };
  }

  async keepSheetReading(
    id: string,
    sheet: KeptSheetReading,
    accessToken: string,
  ): Promise<void> {
    const item = await this.loadItem(id, accessToken);
    const own = item.drawing_reading as Record<string, unknown> | null;
    if (!own || typeof own !== 'object')
      throw new BadRequestException({
        code: 'drawing_not_read',
        message:
          "The part's drawing has not been read: read it before its sheet metal reading.",
      });
    const { error } = await this.database
      .getUserClient(accessToken)
      .from('bom_items')
      .update({ drawing_reading: { ...own, sheet } })
      .eq('id', id);
    if (error)
      throw new InternalServerErrorException(
        `Failed to keep the drawing's sheet metal reading: ${error.message}`,
      );
  }

  async drawingReadingView(
    id: string,
    accessToken: string,
  ): Promise<DrawingReadingView | null> {
    return this.latestReading(await this.loadItem(id, accessToken), accessToken);
  }

  async drawingInspection(
    id: string,
    accessToken: string,
  ): Promise<{ dimensionCount: number | null; tolerances: ReadTolerance[] } | null> {
    const view = await this.latestReading(
      await this.loadItem(id, accessToken),
      accessToken,
    );
    return view
      ? { dimensionCount: view.dimensionCount, tolerances: view.tolerances }
      : null;
  }

  private async drawingReadingOf(
    item: { id: string; drawing_reading: unknown },
    accessToken: string,
  ): Promise<{ tolerances: ReadTolerance[]; generalTolerance: string | null } | null> {
    const reading = await this.latestReading(item, accessToken);
    return reading
      ? { tolerances: reading.tolerances, generalTolerance: reading.generalTolerance }
      : null;
  }

  private async latestReading(
    item: { id: string; drawing_reading: unknown },
    accessToken: string,
  ): Promise<DrawingReadingView | null> {
    const own = item.drawing_reading as Record<string, unknown> | null;
    if (own && typeof own === 'object') {
      return {
        source: 'part',
        tolerances: tolerancesFrom(own.tolerances).tolerances,
        generalTolerance:
          typeof own.generalTolerance === 'string' ? own.generalTolerance : null,
        holes: holesFrom(own.holes).holes,
        shape: shapeFrom(own.shape),
        features: featuresFrom(own.features).features,
        questions: questionsFrom(own.questions),
        reader: typeof own.reader === 'string' ? own.reader : null,
        machining: typeof own.machining === 'string' ? own.machining : null,
        unsure: words(own.unsure),
        notes: [],
        material: typeof own.material === 'string' ? own.material : null,
        finish: null,
        readAt: typeof own.keptAt === 'string' ? own.keptAt : null,
        weightG: statedWeightG(own.weightG),
        dimensionCount: countOfDimensions(own.dimensionCount),
        sheet: keptSheetFrom(own.sheet),
      };
    }
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('cad_upload_drawings')
      .select('reading, read_at, reader')
      .eq('bom_item_id', item.id)
      .not('reading', 'is', null)
      .order('read_at', { ascending: false })
      .limit(1);
    if (error)
      throw new InternalServerErrorException(
        `Failed to read the drawing's reading: ${error.message}`,
      );
    const row = (
      data as Array<{
        reading: unknown;
        read_at: string | null;
        reader?: string | null;
      }> | null
    )?.[0];
    if (row?.reading == null) return null;
    try {
      const reading = readingFromAi(row.reading);
      return {
        source: 'drawing',
        tolerances: reading.tolerances,
        generalTolerance: reading.generalTolerance,
        holes: reading.holes,
        shape: reading.shape,
        features: reading.features,
        questions: reading.questions,
        reader: row.reader?.split(':').pop() ?? null,
        machining: null,
        unsure: reading.unsure,
        notes: reading.notes,
        material: reading.material,
        finish: reading.finish ?? null,
        readAt: row.read_at,
        weightG: statedWeightG(reading.weightG),
        dimensionCount: countOfDimensions(reading.dimensionCount),
        sheet: null,
      };
    } catch (failure) {
      if (failure instanceof DrawingReadingError) return null;
      throw failure;
    }
  }

  private surfaceFinishOf(
    item: {
      drawing_intelligence: unknown;
      feature_graph: { classification?: { family?: string } } | null;
      family_classification: string | null;
    },
    instances: readonly FeatureInstance[],
  ): { raUm: number; machinedPart: boolean; threaded: Set<string> } | null {
    const raUm = Number(
      (item.drawing_intelligence as { surface_finish_ra?: unknown } | null)
        ?.surface_finish_ra,
    );
    if (!(raUm > 0)) return null;
    const family =
      item.feature_graph?.classification?.family ?? item.family_classification ?? '';
    const machinedPart = isMachiningFamily(family);
    const routeFamily = machinedPart ? machiningRouteFamilyOf(family) : null;
    const threaded = new Set(
      instances.flatMap((i) =>
        i.key &&
        routeFamily &&
        resolveCanonicalOperation(i.featureType, i.variant, routeFamily)?.split(
          ' // ',
        )[0] === 'Tapping'
          ? [i.key]
          : [],
      ),
    );
    return { raUm, machinedPart, threaded };
  }

  async confirmReading(
    id: string,
    input: {
      stated: string;
      category: string;
      value: number | null;
      featureKeys: readonly string[];
    },
    userId: string,
    accessToken: string,
  ): Promise<FeatureTolerancesView> {
    const item = await this.loadItem(id, accessToken);
    const reading = await this.drawingReadingOf(item, accessToken);
    if (!reading?.tolerances.some((t) => t.stated === input.stated))
      throw new BadRequestException(
        "That is not a tolerance of this part's drawing reading.",
      );
    const others = storedConfirmations(item.scenario_overrides).filter(
      (c) =>
        !(
          c.stated === input.stated &&
          c.drawing === item.file_2d_path &&
          c.model === modelOf(item)
        ),
    );
    let next = others;
    if (input.value !== null) {
      if (!isCategory(input.category))
        throw new BadRequestException(`"${input.category}" is not a tolerance category.`);
      if (!(Number.isFinite(input.value) && input.value > 0))
        throw new BadRequestException('A confirmed tolerance is a number above zero.');
      const keys = new Set(this.instancesOf(item).flatMap((i) => (i.key ? [i.key] : [])));
      const featureKeys = [...new Set(input.featureKeys)];
      if (featureKeys.length === 0 || featureKeys.length > MAX_CONFIRMED_FEATURES)
        throw new BadRequestException(
          `Name 1 to ${MAX_CONFIRMED_FEATURES} features the tolerance is on.`,
        );
      const unknown = featureKeys.filter((key) => !keys.has(key));
      if (unknown.length > 0)
        throw new BadRequestException(
          `Not a feature of this part: ${unknown.slice(0, 5).join(', ')}.`,
        );
      if (others.length >= MAX_CONFIRMED_READINGS)
        throw new BadRequestException(
          `At most ${MAX_CONFIRMED_READINGS} confirmed tolerances are kept with a part.`,
        );
      next = [
        ...others,
        {
          stated: input.stated,
          category: input.category,
          value: input.value,
          featureKeys,
          drawing: item.file_2d_path,
          model: modelOf(item),
          confirmedBy: userId,
          confirmedAt: new Date().toISOString(),
        },
      ];
    }
    const { error } = await this.database
      .getUserClient(accessToken)
      .rpc('merge_scenario_overrides', {
        p_id: id,
        p_patch: { [CONFIRMED_READINGS_KEY]: next.length > 0 ? next : null },
      });
    if (error)
      throw new InternalServerErrorException(
        `Failed to keep the confirmed tolerance: ${error.message}`,
      );
    return this.get(id, accessToken);
  }

  async setFeature(
    id: string,
    featureKey: string,
    values: Record<string, unknown>,
    accessToken: string,
  ): Promise<FeatureTolerancesView> {
    await this.setEntered(
      id,
      Object.entries(values ?? {}).map(([category, value]) => ({
        featureKey,
        category,
        value,
      })),
      accessToken,
      [featureKey],
    );
    return this.get(id, accessToken);
  }

  async setEntered(
    id: string,
    entries: ReadonlyArray<{ featureKey: string; category: string; value: unknown }>,
    accessToken: string,
    features: readonly string[] = [],
  ): Promise<void> {
    const item = await this.loadItem(id, accessToken);
    const typeOf = new Map(
      this.instancesOf(item).flatMap((i) =>
        i.key ? [[i.key, i.featureType] as const] : [],
      ),
    );
    const unknown = [...features, ...entries.map((e) => e.featureKey)].find(
      (key) => !typeOf.has(key),
    );
    if (unknown !== undefined)
      throw new BadRequestException(
        `No feature ${unknown} on this item (re-analysed since?)`,
      );
    const upserts: Array<{ featureKey: string; category: GtolCategory; value: number }> =
      [];
    const clears = new Map<string, GtolCategory[]>();
    const errors: string[] = [];
    for (const { featureKey, category, value: v } of entries) {
      if (!isCategory(category)) errors.push(`unknown tolerance category "${category}"`);
      else if (v === null)
        clears.set(featureKey, [...(clears.get(featureKey) ?? []), category]);
      else if (typeof v === 'number' && Number.isFinite(v) && v > 0)
        upserts.push({ featureKey, category, value: v });
      else errors.push(`${category} must be a positive number or null (Auto)`);
    }
    if (errors.length) throw new BadRequestException(errors.join('; '));

    const client = this.database.getUserClient(accessToken);
    if (upserts.length) {
      const { error } = await client.from('feature_tolerances').upsert(
        upserts.map((u) => ({
          bom_item_id: id,
          organization_id: item.organization_id,
          feature_key: u.featureKey,
          feature_type: typeOf.get(u.featureKey),
          category: u.category,
          value: u.value,
          updated_at: new Date().toISOString(),
        })),
        { onConflict: 'bom_item_id,feature_key,category' },
      );
      if (error)
        throw new InternalServerErrorException(
          `Failed to save feature tolerances: ${error.message}`,
        );
    }
    for (const [featureKey, categories] of clears) {
      const { error } = await client
        .from('feature_tolerances')
        .delete()
        .eq('bom_item_id', id)
        .eq('feature_key', featureKey)
        .in('category', categories);
      if (error)
        throw new InternalServerErrorException(
          `Failed to clear feature tolerances: ${error.message}`,
        );
    }
  }

  async setPolicy(
    id: string,
    raw: unknown,
    accessToken: string,
  ): Promise<FeatureTolerancesView> {
    const { policy, errors } = parseTolerancePolicy(raw);
    if (!policy)
      throw new BadRequestException(`Invalid tolerance policy: ${errors.join('; ')}`);
    const { error } = await this.database
      .getUserClient(accessToken)
      .rpc('merge_scenario_overrides', { p_id: id, p_patch: { tolerancePolicy: policy } })
      .single();
    if (error) {
      if (error.message?.includes('not found'))
        throw new NotFoundException(`BOM item with ID ${id} not found`);
      throw new InternalServerErrorException(
        `Failed to save tolerance policy: ${error.message}`,
      );
    }
    return this.get(id, accessToken);
  }

  async getMachiningNeed(
    id: string,
    accessToken: string,
    primaryProcessOverride?: string,
    familyOverride?: string,
  ): Promise<MachiningNeedView> {
    const item = await this.loadItem(id, accessToken);
    const tolerances = await this.get(id, accessToken);
    const family =
      familyOverride ??
      item.feature_graph?.classification?.family ??
      item.family_classification ??
      'unknown';
    const assessed = await this.assessNeed(
      item,
      tolerances,
      family,
      accessToken,
      primaryProcessOverride,
    );
    const profile = toleranceProfileOf(family);
    return {
      ...assessed,
      profile,
      decisions: evaluateToleranceDecisions({
        profile,
        features: tolerances.instances,
        need: assessed.result,
        notAssessedReason:
          profile.capability === 'not_validated' ? null : assessed.reason,
      }),
    };
  }

  private async assessDieDirection(
    item: Awaited<ReturnType<FeatureToleranceService['loadItem']>>,
    tolerances: FeatureTolerancesView,
    accessToken: string,
    process: {
      primaryProcess: string;
      sourceVersion: string;
      rule: DirectionalHoleRule;
      nearNet?: boolean;
    },
  ): Promise<Omit<MachiningNeedView, 'profile' | 'decisions'>> {
    const { reference, missing } = await this.toleranceReference.get(locationOf(item));
    if (!reference)
      return {
        assessed: false,
        reason: 'Tolerance reference data not staged.',
        missing,
        result: null,
        instances: [],
      };
    const { data } = await this.database
      .getUserClient(accessToken)
      .from('machining_reference_data')
      .select('value')
      .eq('category', 'variable')
      .eq('source_version', process.sourceVersion)
      .eq('key', process.rule.minHoleVariable)
      .maybeSingle();
    const minHole = Number((data as { value?: string } | null)?.value);
    const finishNearNet =
      process.nearNet === true &&
      item.scenario_overrides?.['requiresSecondaryMachining'] !== false;
    const die = (
      item.feature_graph as { summary?: { forgingDieDirection?: unknown } } | null
    )?.summary?.forgingDieDirection;
    const dieDir =
      Array.isArray(die) && die.length === 3 ? (die as number[]).map(Number) : null;
    const result = evaluateMachiningNeed({
      primaryProcess: process.primaryProcess,
      features: tolerances.instances,
      ...reference,
      formability: ({ instance }) =>
        directionalHoleFormability(
          process.rule,
          instance,
          Number.isFinite(minHole) ? minHole : null,
          dieDir,
        ) ??
        (finishNearNet
          ? nearNetFinishFormability(process.primaryProcess, instance.featureType)
          : null),
    });
    return {
      assessed: true,
      reason: null,
      missing: [],
      result,
      instances: tolerances.instances.map((i) => i.instance),
    };
  }

  private async largestDrillOf(item: {
    material_grade: string | null;
    material: string | null;
  }): Promise<number | null> {
    if (!this.machiningLookup) return null;
    const [tblCuttingMaterialGroup, tblDrillReamData] = await Promise.all([
      this.machiningLookup.getWorkbookTable('tblCuttingMaterialGroup'),
      this.machiningLookup.getWorkbookTable('tblDrillReamData'),
    ]);
    if (!tblCuttingMaterialGroup || !tblDrillReamData) return null;
    return largestDrillMm(
      { tables: { tblCuttingMaterialGroup, tblDrillReamData } } as never,
      detectMaterialClass(item.material_grade ?? item.material ?? null),
    );
  }

  private async assessNeed(
    item: Awaited<ReturnType<FeatureToleranceService['loadItem']>>,
    tolerances: FeatureTolerancesView,
    family: string,
    accessToken: string,
    primaryProcessOverride?: string,
  ): Promise<Omit<MachiningNeedView, 'profile' | 'decisions'>> {
    const casting = castingProcessOfFamily(family);
    if (isMachiningFamily(family)) {
      const { reference, missing } = await this.toleranceReference.get(locationOf(item));
      if (!reference)
        return {
          assessed: false,
          reason: 'Tolerance reference data not staged.',
          missing,
          result: null,
          instances: [],
        };
      const capabilityOf = new Map(
        reference.links.map((l) => [l.operation, l.capabilityProcess]),
      );
      const routeFamily = machiningRouteFamilyOf(family);
      const largestDrill = await this.largestDrillOf(item);
      const result = evaluateMachiningNeed({
        primaryProcess: 'Machining',
        features: tolerances.instances,
        ...reference,
        primaryProcessOf: ({ instance }) => {
          const operation = operationThatMakes(
            resolveCanonicalOperation(
              instance.featureType,
              instance.variant,
              routeFamily,
            )?.split(' // ')[0],
            instance,
            largestDrill,
          );
          return (operation && capabilityOf.get(operation)) || null;
        },
      });
      return {
        assessed: true,
        reason: null,
        missing: [],
        result,
        instances: tolerances.instances.map((i) => i.instance),
      };
    }
    if (family === 'forged')
      return this.assessDieDirection(item, tolerances, accessToken, {
        primaryProcess: 'Forging',
        sourceVersion: '2026-Forging',
        rule: FORGED_HOLES,
        nearNet: true,
      });
    if (family === 'powder_metal')
      return this.assessDieDirection(item, tolerances, accessToken, {
        primaryProcess: 'Powder Metal',
        sourceVersion: '2026-PowderMetal',
        rule: PRESSED_HOLES,
      });
    if (!casting) {
      return {
        assessed: false,
        reason: `No primary-process capability assessment for family ${family} yet.`,
        missing: [],
        result: null,
        instances: [],
      };
    }
    const { reference, missing } = await this.toleranceReference.get(locationOf(item));
    if (!reference)
      return {
        assessed: false,
        reason: 'Tolerance reference data not staged.',
        missing,
        result: null,
        instances: [],
      };
    const familyProcess = castingProcessLabel(casting);
    const chosen =
      casting === 'die_casting'
        ? resolveScenarioDieCastingProcess(item.scenario_overrides, [
            HPDC_PROCESS,
            GDC_PROCESS,
          ])
        : null;
    const primaryProcess = primaryProcessOverride ?? chosen ?? familyProcess;

    const grade = item.material_grade ?? item.material ?? null;
    const limitsOf: CastabilityProcess | null =
      casting === 'die_casting' || casting === 'sand_casting' ? casting : null;
    const [{ reference: castRef, missing: castMissing }, alloy] = limitsOf
      ? await Promise.all([
          this.castingReference.getCastabilityReference(limitsOf),
          this.castingReference.getMaterial(
            this.database.getUserClient(accessToken),
            grade,
            limitsOf,
          ),
        ])
      : [
          {
            reference: null,
            missing: [`no staged hole and wall limits for ${familyProcess}`],
          },
          null,
        ];
    const formabilityNote = !castRef
      ? `hole castability not assessed: ${castMissing.join(', ')}`
      : !alloy
        ? `hole castability not assessed: "${grade ?? '(no material)'}" is not a ${familyProcess} material`
        : null;
    const hasProximityLimits = !!castRef && castRef.holeProximity.length > 0;

    const holes = tolerances.instances
      .map((i) => i.instance)
      .filter(
        (i) =>
          i.featureType === 'SimpleHole' && i.sizeMm != null && i.centroidMm && i.axis,
      )
      .map((i) => ({
        label: i.label,
        diameterMm: i.sizeMm!,
        centroidMm: i.centroidMm!,
        axis: i.axis!,
      }));
    const all = (checks: HoleCastability[]) =>
      ({
        formable: checks.some((c) => c.castable === false)
          ? false
          : checks.some((c) => c.castable === null)
            ? null
            : true,
        detail: checks.map((c) => c.detail).join('; '),
      }) as const;

    const result = evaluateMachiningNeed({
      primaryProcess,
      features: tolerances.instances,
      ...reference,
      formability: ({ instance }) => {
        if (instance.featureType === 'SimpleHole' && instance.sizeMm != null) {
          if (formabilityNote) return { formable: null, detail: formabilityNote };
          const checks = [
            holeCastability(
              castRef!,
              primaryProcess,
              alloy!.materialType,
              instance.sizeMm,
              instance.depthMm,
            ),
          ];
          if (hasProximityLimits) {
            checks.push(
              instance.centroidMm && instance.axis
                ? holeProximityCastability(
                    castRef!,
                    primaryProcess,
                    {
                      diameterMm: instance.sizeMm,
                      centroidMm: instance.centroidMm,
                      axis: instance.axis,
                    },
                    holes.filter((h) => h.label !== instance.label),
                  )
                : {
                    castable: null,
                    detail:
                      'hole axis not measured (re-run analysis): hole-to-hole wall not checked',
                  },
            );
          }
          return all(checks);
        }
        if (instance.featureType === 'MultiStepHole' && instance.steps?.length) {
          if (formabilityNote) return { formable: null, detail: formabilityNote };
          return all(
            instance.steps.map((st) => {
              const c = holeCastability(
                castRef!,
                primaryProcess,
                alloy!.materialType,
                st.diameterMm,
                st.depthMm,
              );
              return {
                ...c,
                detail: `step Ø${st.diameterMm}: ${c.detail}`,
              } as HoleCastability;
            }),
          );
        }
        return null;
      },
    });
    return {
      assessed: true,
      reason: null,
      missing: [],
      result,
      instances: tolerances.instances.map((i) => i.instance),
    };
  }
}

export interface MachiningNeedView {
  assessed: boolean;
  reason: string | null;
  missing: string[];
  result: MachiningNeedResult | null;
  instances: FeatureInstance[];
  profile: ToleranceProcessProfile;
  decisions: ToleranceDecision[];
}
