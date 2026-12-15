import { BadRequestException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import { isMachiningFamily } from '../../../domain/part-family';
import { machiningRouteFamilyOf, resolveCanonicalOperation } from '../costing/machining/process/canonical-operation';
import { drawingGdtCallouts, resolveGdtCallouts } from '../costing/shared/physics/gdt-callouts';
import { detectTolerances, type ReadTolerance } from '../costing/shared/tolerance/auto-detect';
import { pmiReviewRowOf, resolvePmiRecords, type PmiReviewRow } from '../costing/shared/tolerance/pmi-records';
import { CastingReferenceService, type CastabilityProcess } from '../costing/casting/casting-reference.service';
import { holeCastability, holeProximityCastability, type HoleCastability } from '../costing/casting/casting-reference';
import { castingProcessLabel, castingProcessOfFamily } from '../costing/casting/casting-cost-summary';
import { resolveScenarioDieCastingProcess } from '../costing/casting/die-casting-process-choice';
import { HPDC_PROCESS } from '../costing/casting/hpdc-engine';
import { GDC_PROCESS } from '../costing/casting/gdc-engine';
import { directionalHoleFormability, FORGED_HOLES, nearNetFinishFormability, PRESSED_HOLES, type DirectionalHoleRule } from '../costing/forging/forging-hole-formability';
import { evaluateMachiningNeed, type MachiningNeedResult } from '../costing/shared/tolerance/machining-need';
import { evaluateToleranceDecisions, toleranceProfileOf, type ToleranceDecision, type ToleranceProcessProfile } from '../costing/shared/tolerance/process-profile';
import { ToleranceReferenceService } from '../costing/shared/tolerance/tolerance-reference.service';
import { GTOL_CATEGORIES, itBandMm, type GtolCategory } from '../costing/shared/tolerance/process-capability';
import { DRAWING_MACHINING_VERSION, DRAWING_READER_VERSION, DrawingReadingError, featuresFrom, holesFrom, questionsFrom, readingFromAi, shapeFrom, tolerancesFrom, words, type DrawingFeature, type DrawingHole, type DrawingQuestion, type DrawingShape } from '../../drawing-readings/drawing-reading';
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
  /** Set when the stored policy is not a valid shape; the default is used instead. */
  policyErrors: string[];
}

const isCategory = (c: string): c is GtolCategory => (GTOL_CATEGORIES as readonly string[]).includes(c);

/**
 * Per-feature required tolerances (feature_tolerances, migration 881) and the
 * item Tolerance Policy (scenario_overrides.tolerancePolicy), resolved by
 * feature-tolerances.ts against the item current feature graph.
 */
/** Where the part is made: its scenario's location, which a capability validated for one location only is judged by. */
const locationOf = (item: { scenario_overrides: Record<string, unknown> | null }): string | null => {
  const location = item.scenario_overrides?.['location'];
  return typeof location === 'string' ? location : null;
};

/** What is kept in bom_items.drawing_reading. A reading kept before holes, unsure, material and shape were has none of them. */
/** A weight a drawing can state: more than nothing, at most five tonnes (the reader's own bound). Anything else is no weight. */
const statedWeightG = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 5_000_000 ? v : null);

interface KeptDrawingReading {
  reader: string; tolerances: ReadTolerance[]; generalTolerance: string | null; holes: DrawingHole[]; unsure: string[]; material: string | null;
  /** The part's overall form as the drawing dimensions it: what a part with no 3D model is measured from (drawing-measure.ts). */
  shape: DrawingShape | null;
  /** The machined features beyond the form, and what the drawing leaves open put to the person: the machining reading's (absent before it). */
  features: DrawingFeature[];
  questions: DrawingQuestion[];
  /** The machining reading's version (DRAWING_MACHINING_VERSION), null when the part has none. */
  machining?: string | null;
  /** The part's weight as the drawing states it, in grams (never worked out); absent or null when it states none. */
  weightG?: number | null;
  keptAt: string;
}

/**
 * What the reading of a part's drawing states, as the part's Drawing tab shows it. `source`: kept with the part ('part'), or with a pack's
 * drawing paired with it ('drawing'). `unsure` is every value the reader could not read clearly or had to interpret.
 */
export interface DrawingReadingView {
  source: 'part' | 'drawing';
  tolerances: ReadTolerance[];
  generalTolerance: string | null;
  holes: DrawingHole[];
  /** The part's overall form as the drawing dimensions it; null when it does not, or the reading was kept before forms were. */
  shape: DrawingShape | null;
  /** The machined features beyond the form (reader 4); empty for an earlier reading. */
  features: DrawingFeature[];
  /** What the drawing leaves open that changes the machining, with the reader's options (reader 4); empty for an earlier reading. */
  questions: DrawingQuestion[];
  /** The reader version the reading was made by. */
  reader: string | null;
  /** The machining reading's version, null when the part has had none (its features and questions are then empty). */
  machining: string | null;
  unsure: string[];
  notes: string[];
  material: string | null;
  finish: string | null;
  readAt: string | null;
  /** The part's weight as the drawing states it, in grams; null when it states none, or the reading was kept before weights were. */
  weightG: number | null;
}

@Injectable()
export class FeatureToleranceService {
  constructor(
    private readonly database: DatabaseService,
    private readonly toleranceReference: ToleranceReferenceService,
    private readonly castingReference: CastingReferenceService,
  ) {}

  private async loadItem(id: string, accessToken: string) {
    const { data, error } = await this.database.getUserClient(accessToken)
      .from('bom_items')
      .select('id, organization_id, feature_graph, drawing_intelligence, drawing_reading, scenario_overrides, family_classification, material_grade, material')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new InternalServerErrorException(`Failed to read BOM item: ${error.message}`);
    if (!data) throw new NotFoundException(`BOM item with ID ${id} not found`);
    return data as {
      id: string; organization_id: string | null; feature_graph: any;
      drawing_intelligence: unknown; drawing_reading: unknown; scenario_overrides: Record<string, unknown> | null;
      family_classification: string | null; material_grade: string | null; material: string | null;
    };
  }

  private instancesOf(item: { feature_graph: any }) {
    const fg = item.feature_graph;
    return featureInstances(fg?.feature_graph_v2 ?? fg?.machining_features?.feature_graph_v2 ?? null);
  }

  /** The current engineer decisions on the part's PMI records (pmi_record_reviews); none is read when the analysis carries no records. */
  private async pmiReviews(id: string, featureGraph: any, accessToken: string): Promise<PmiReviewRow[]> {
    if (!Array.isArray(featureGraph?.pmi?.records) || featureGraph.pmi.records.length === 0) return [];
    const { data, error } = await this.database.getUserClient(accessToken)
      .from('pmi_record_reviews').select('*').eq('bom_item_id', id).is('superseded_at', null);
    if (error) throw new InternalServerErrorException(`Failed to read PMI reviews: ${error.message}`);
    return (data ?? []).map(pmiReviewRowOf);
  }

  /** The tolerances entered on the part's features (feature_tolerances), by a person in the Tolerance Editor or through the chat. */
  async entered(id: string, accessToken: string): Promise<ManualTolerance[]> {
    const { data: rows, error } = await this.database.getUserClient(accessToken)
      .from('feature_tolerances')
      .select('feature_key, category, value')
      .eq('bom_item_id', id);
    if (error) throw new InternalServerErrorException(`Failed to read feature tolerances: ${error.message}`);
    return (rows ?? [])
      .filter((r: any) => isCategory(r.category))
      .map((r: any) => ({ featureKey: r.feature_key, category: r.category, value: Number(r.value) }));
  }

  async get(id: string, accessToken: string): Promise<FeatureTolerancesView> {
    const item = await this.loadItem(id, accessToken);
    const manual = await this.entered(id, accessToken);
    const parsed = parseTolerancePolicy(item.scenario_overrides?.['tolerancePolicy']);
    const policy = parsed.policy ?? parseTolerancePolicy(null).policy!;
    const instances = this.instancesOf(item);
    const callouts = resolveGdtCallouts(item.feature_graph, item.drawing_intelligence);
    const reading = await this.drawingReadingOf(item, accessToken);
    // A fit class is the band of its ISO 286 grade at the dimension: the table is read only when the reading holds one.
    const iso = reading?.tolerances.some((t) => t.fit) ? (await this.toleranceReference.get(locationOf(item))).reference?.iso ?? null : null;
    const detection = detectTolerances({
      instances,
      records: resolvePmiRecords(item.feature_graph, await this.pmiReviews(id, item.feature_graph, accessToken)),
      callouts,
      drawingCallouts: drawingGdtCallouts(item.drawing_intelligence),
      generalTolerances: (item.drawing_intelligence as { general_tolerances?: string | null } | null)?.general_tolerances ?? null,
      drawingSurfaceFinish: this.surfaceFinishOf(item, instances),
      drawingReading: reading ? { ...reading, ...(iso ? { bandOfGrade: (grade: number, sizeMm: number) => itBandMm(grade, sizeMm, iso) } : {}) } : null,
    });
    return {
      ...resolveFeatureRequirements({ instances, manual, policy, callouts, detection }),
      policy,
      policyErrors: parsed.errors,
    };
  }

  /**
   * Keeps what the reading of the part's drawing states with the part (migration 1197): what the New page read off a drawing sent beside the
   * part's 3D model, or alone. Its tolerances, hole callouts, overall form and what the reader could not read clearly are kept, and the material
   * as written: a part with no 3D model is measured from the form and holes (BomItemReanalysisService). Each
   * tolerance and hole is checked as a reading's own are (tolerancesFrom, holesFrom): one that cannot be one is left out and counted. Nothing
   * is costed here: the tolerances are judged when the part's are read.
   */
  async keepDrawingReading(id: string, raw: unknown, accessToken: string): Promise<{ kept: number; leftOut: number }> {
    const item = await this.loadItem(id, accessToken);
    const given = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const { tolerances, dropped } = tolerancesFrom(given.tolerances);
    const { holes, dropped: holesDropped } = holesFrom(given.holes);
    const { features, dropped: featuresDropped } = featuresFrom(given.features);
    const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null);
    // A reading that states no overall form does not erase the form the part already has: a drawing that dimensions none is given one
    // by a person, and reading the drawing again (a newer reader, a retry) left the part with no size to be measured from.
    const stated = shapeFrom(given.shape);
    const had = stated ? null : shapeFrom((item.drawing_reading as { shape?: unknown } | null)?.shape);
    const kept: KeptDrawingReading = {
      reader: DRAWING_READER_VERSION, tolerances, generalTolerance: text(given.generalTolerance, 120), holes,
      unsure: [...words(given.unsure), ...(had ? ['The overall size is the one the part already had: this reading of the drawing states none.'] : [])],
      material: text(given.material, 200), shape: stated ?? had, features, questions: questionsFrom(given.questions),
      weightG: statedWeightG(given.weightG), keptAt: new Date().toISOString(),
    };
    const { error } = await this.database.getUserClient(accessToken).from('bom_items').update({ drawing_reading: kept }).eq('id', id);
    if (error) throw new InternalServerErrorException(`Failed to keep the drawing's reading: ${error.message}`);
    return { kept: tolerances.length + holes.length + features.length, leftOut: dropped + holesDropped + featuresDropped };
  }

  /**
   * Keeps the machining reading of a part's drawing (DrawingReadingsService.readMachining) with what is kept of its first reading: its
   * machined features and open questions, each checked again. A part whose reading was kept with a pack's drawing has it copied onto the
   * part first. Refused when the part has no read drawing.
   */
  async keepMachiningReading(id: string, raw: { features: unknown; questions: unknown }, accessToken: string): Promise<{ features: number; questions: number; leftOut: number }> {
    const view = await this.latestReading(await this.loadItem(id, accessToken), accessToken);
    if (!view) throw new BadRequestException({ code: 'drawing_not_read', message: "The part's drawing has not been read: read it before its machined features." });
    const { features, dropped } = featuresFrom(raw.features);
    const questions = questionsFrom(raw.questions);
    const kept: KeptDrawingReading = {
      reader: view.reader ?? DRAWING_READER_VERSION, tolerances: view.tolerances, generalTolerance: view.generalTolerance, holes: view.holes, unsure: view.unsure,
      material: view.material, shape: view.shape, features, questions, machining: DRAWING_MACHINING_VERSION, weightG: view.weightG,
      keptAt: new Date().toISOString(),
    };
    const { error } = await this.database.getUserClient(accessToken).from('bom_items').update({ drawing_reading: kept }).eq('id', id);
    if (error) throw new InternalServerErrorException(`Failed to keep the drawing's machining reading: ${error.message}`);
    return { features: features.length, questions: questions.length, leftOut: dropped };
  }

  /**
   * What the reading of the part's drawing states, for the part's Drawing tab: what was kept with the part itself (a part made from loose
   * files), else the latest reading kept with a drawing of the part (a pack's drawing paired with it). Null when the part has no read drawing.
   */
  async drawingReadingView(id: string, accessToken: string): Promise<DrawingReadingView | null> {
    return this.latestReading(await this.loadItem(id, accessToken), accessToken);
  }

  /** What the reading of the part's drawing states of its tolerances (drawingReadingView). A reading made before tolerances were read states none. */
  private async drawingReadingOf(item: { id: string; drawing_reading: unknown }, accessToken: string): Promise<{ tolerances: ReadTolerance[]; generalTolerance: string | null } | null> {
    const reading = await this.latestReading(item, accessToken);
    return reading ? { tolerances: reading.tolerances, generalTolerance: reading.generalTolerance } : null;
  }

  private async latestReading(item: { id: string; drawing_reading: unknown }, accessToken: string): Promise<DrawingReadingView | null> {
    const own = item.drawing_reading as Record<string, unknown> | null;
    if (own && typeof own === 'object') {
      return {
        source: 'part',
        tolerances: tolerancesFrom(own.tolerances).tolerances,
        generalTolerance: typeof own.generalTolerance === 'string' ? own.generalTolerance : null,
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
      };
    }
    const { data, error } = await this.database.getUserClient(accessToken).from('cad_upload_drawings')
      .select('reading, read_at, reader').eq('bom_item_id', item.id).not('reading', 'is', null).order('read_at', { ascending: false }).limit(1);
    if (error) throw new InternalServerErrorException(`Failed to read the drawing's reading: ${error.message}`);
    const row = (data as Array<{ reading: unknown; read_at: string | null; reader?: string | null }> | null)?.[0];
    if (row?.reading == null) return null;
    try {
      const reading = readingFromAi(row.reading);
      return {
        source: 'drawing', tolerances: reading.tolerances, generalTolerance: reading.generalTolerance, holes: reading.holes, shape: reading.shape,
        features: reading.features, questions: reading.questions, reader: row.reader?.split(':').pop() ?? null, machining: null, unsure: reading.unsure,
        notes: reading.notes, material: reading.material, finish: reading.finish ?? null, readAt: row.read_at, weightG: statedWeightG(reading.weightG),
      };
    } catch (failure) {
      if (failure instanceof DrawingReadingError) return null;                    // what was kept is not a reading: it states nothing
      throw failure;
    }
  }

  /** The drawing's surface finish note, when it states one: whether the part is machined all over, and which of its holes are threaded (made by Tapping). */
  private surfaceFinishOf(
    item: { drawing_intelligence: unknown; feature_graph: { classification?: { family?: string } } | null; family_classification: string | null },
    instances: readonly FeatureInstance[],
  ): { raUm: number; machinedPart: boolean; threaded: Set<string> } | null {
    const raUm = Number((item.drawing_intelligence as { surface_finish_ra?: unknown } | null)?.surface_finish_ra);
    if (!(raUm > 0)) return null;
    const family = item.feature_graph?.classification?.family ?? item.family_classification ?? '';
    const machinedPart = isMachiningFamily(family);
    const routeFamily = machinedPart ? machiningRouteFamilyOf(family) : null;
    const threaded = new Set(instances.flatMap((i) => (
      i.key && routeFamily && resolveCanonicalOperation(i.featureType, i.variant, routeFamily)?.split(' // ')[0] === 'Tapping' ? [i.key] : []
    )));
    return { raUm, machinedPart, threaded };
  }

  /** Set (number) or clear back to Auto (null) categories of one feature instance. */
  async setFeature(
    id: string,
    featureKey: string,
    values: Record<string, unknown>,
    accessToken: string,
  ): Promise<FeatureTolerancesView> {
    await this.setEntered(id, Object.entries(values ?? {}).map(([category, value]) => ({ featureKey, category, value })), accessToken, [featureKey]);
    return this.get(id, accessToken);
  }

  /**
   * Set (number) or clear back to Auto (null) tolerances of several feature instances in one write. All of them are checked first: when
   * one names no feature of the part, or is no tolerance, nothing is written. `features`: the instances that must be the part's even
   * when nothing is set on them.
   */
  async setEntered(
    id: string,
    entries: ReadonlyArray<{ featureKey: string; category: string; value: unknown }>,
    accessToken: string,
    features: readonly string[] = [],
  ): Promise<void> {
    const item = await this.loadItem(id, accessToken);
    const typeOf = new Map(this.instancesOf(item).flatMap((i) => (i.key ? [[i.key, i.featureType] as const] : [])));
    const unknown = [...features, ...entries.map((e) => e.featureKey)].find((key) => !typeOf.has(key));
    if (unknown !== undefined) throw new BadRequestException(`No feature ${unknown} on this item (re-analysed since?)`);
    const upserts: Array<{ featureKey: string; category: GtolCategory; value: number }> = [];
    const clears = new Map<string, GtolCategory[]>();
    const errors: string[] = [];
    for (const { featureKey, category, value: v } of entries) {
      if (!isCategory(category)) errors.push(`unknown tolerance category "${category}"`);
      else if (v === null) clears.set(featureKey, [...(clears.get(featureKey) ?? []), category]);
      else if (typeof v === 'number' && Number.isFinite(v) && v > 0) upserts.push({ featureKey, category, value: v });
      else errors.push(`${category} must be a positive number or null (Auto)`);
    }
    if (errors.length) throw new BadRequestException(errors.join('; '));

    const client = this.database.getUserClient(accessToken);
    if (upserts.length) {
      const { error } = await client.from('feature_tolerances').upsert(
        upserts.map((u) => ({
          bom_item_id: id, organization_id: item.organization_id, feature_key: u.featureKey,
          feature_type: typeOf.get(u.featureKey), category: u.category, value: u.value, updated_at: new Date().toISOString(),
        })),
        { onConflict: 'bom_item_id,feature_key,category' },
      );
      if (error) throw new InternalServerErrorException(`Failed to save feature tolerances: ${error.message}`);
    }
    for (const [featureKey, categories] of clears) {
      const { error } = await client.from('feature_tolerances').delete()
        .eq('bom_item_id', id).eq('feature_key', featureKey).in('category', categories);
      if (error) throw new InternalServerErrorException(`Failed to clear feature tolerances: ${error.message}`);
    }
  }

  /** Validate and store the item Tolerance Policy. */
  async setPolicy(id: string, raw: unknown, accessToken: string): Promise<FeatureTolerancesView> {
    const { policy, errors } = parseTolerancePolicy(raw);
    if (!policy) throw new BadRequestException(`Invalid tolerance policy: ${errors.join('; ')}`);
    const { error } = await this.database.getUserClient(accessToken)
      .rpc('merge_scenario_overrides', { p_id: id, p_patch: { tolerancePolicy: policy } })
      .single();
    if (error) {
      if (error.message?.includes('not found')) throw new NotFoundException(`BOM item with ID ${id} not found`);
      throw new InternalServerErrorException(`Failed to save tolerance policy: ${error.message}`);
    }
    return this.get(id, accessToken);
  }

  /**
   * Which features the part's primary process leaves short of their required
   * tolerances (or cannot form), and the machining operations that can finish
   * each (machining-need.ts). Primary process today: the casting processes,
   * whose names tblGtolProcessCapabilities carries; any other family is
   * reported as not yet assessed rather than guessed.
   */
  /** `familyOverride`: the family the cost summary prices the part as, when it is not the one it was analysed as (a Casting part priced as each casting family). */
  async getMachiningNeed(id: string, accessToken: string, primaryProcessOverride?: string, familyOverride?: string): Promise<MachiningNeedView> {
    const item = await this.loadItem(id, accessToken);
    const tolerances = await this.get(id, accessToken);
    const family = familyOverride ?? item.feature_graph?.classification?.family ?? item.family_classification ?? 'unknown';
    const assessed = await this.assessNeed(item, tolerances, family, accessToken, primaryProcessOverride);
    // The process's own reading of each feature (process-profile.ts): held, an operation added, or left for review. Never a cost by itself.
    const profile = toleranceProfileOf(family);
    return {
      ...assessed, profile,
      decisions: evaluateToleranceDecisions({ profile, features: tolerances.instances, need: assessed.result, notAssessedReason: profile.capability === 'not_validated' ? null : assessed.reason }),
    };
  }

  /**
   * A forged or powder metal part: each feature judged by what its process holds (its row of the capability table, as a casting is by its
   * process's), and a hole by whether the tooling can make it at all: only along the direction it closes in (the die or press direction) and at
   * least the process's least hole diameter across (minForgeableHoleDiameter, memory/Forging; minPressableHoleDiameter, memory/Powder metal). Any
   * other hole is drilled after.
   */
  private async assessDieDirection(
    item: Awaited<ReturnType<FeatureToleranceService['loadItem']>>, tolerances: FeatureTolerancesView, accessToken: string,
    process: { primaryProcess: string; sourceVersion: string; rule: DirectionalHoleRule; nearNet?: boolean },
  ): Promise<Omit<MachiningNeedView, 'profile' | 'decisions'>> {
    const { reference, missing } = await this.toleranceReference.get(locationOf(item));
    if (!reference) return { assessed: false, reason: 'Tolerance reference data not staged.', missing, result: null, instances: [] };
    // The reference table is public-read (its row-level policy lets every user read it): the user's own client reads it.
    const { data } = await this.database.getUserClient(accessToken)
      .from('machining_reference_data').select('value')
      .eq('category', 'variable').eq('source_version', process.sourceVersion).eq('key', process.rule.minHoleVariable).maybeSingle();
    const minHole = Number((data as { value?: string } | null)?.value);
    // A near-net process (a forging) leaves every feature that is not a hole to be machined to size, unless the part is set to "Machining required: No".
    const finishNearNet = process.nearNet === true && item.scenario_overrides?.['requiresSecondaryMachining'] !== false;
    const die = (item.feature_graph as { summary?: { forgingDieDirection?: unknown } } | null)?.summary?.forgingDieDirection;
    const dieDir = Array.isArray(die) && die.length === 3 ? (die as number[]).map(Number) : null;
    const result = evaluateMachiningNeed({
      primaryProcess: process.primaryProcess,
      features: tolerances.instances,
      ...reference,
      formability: ({ instance }) => directionalHoleFormability(process.rule, instance, Number.isFinite(minHole) ? minHole : null, dieDir)
        ?? (finishNearNet ? nearNetFinishFormability(process.primaryProcess, instance.featureType) : null),
    });
    return { assessed: true, reason: null, missing: [], result, instances: tolerances.instances.map((i) => i.instance) };
  }

  private async assessNeed(
    item: Awaited<ReturnType<FeatureToleranceService['loadItem']>>, tolerances: FeatureTolerancesView, family: string, accessToken: string, primaryProcessOverride?: string,
  ): Promise<Omit<MachiningNeedView, 'profile' | 'decisions'>> {
    const id = item.id;
    const casting = castingProcessOfFamily(family);
    if (isMachiningFamily(family)) {
      // A machined part has no forming process to fall short: each feature is made by its own operation, and a tolerance finer than that operation holds calls for
      // a finer one (reaming, boring, fine milling) or an abrasive one (grinding, honing).
      const { reference, missing } = await this.toleranceReference.get(locationOf(item));
      if (!reference) return { assessed: false, reason: 'Tolerance reference data not staged.', missing, result: null, instances: [] };
      const capabilityOf = new Map(reference.links.map((l) => [l.operation, l.capabilityProcess]));
      const routeFamily = machiningRouteFamilyOf(family);
      const result = evaluateMachiningNeed({
        primaryProcess: 'Machining',
        features: tolerances.instances,
        ...reference,
        primaryProcessOf: ({ instance }) => {
          const operation = resolveCanonicalOperation(instance.featureType, instance.variant, routeFamily)?.split(' // ')[0];
          return (operation && capabilityOf.get(operation)) || null;
        },
      });
      return { assessed: true, reason: null, missing: [], result, instances: tolerances.instances.map((i) => i.instance) };
    }
    if (family === 'forged') return this.assessDieDirection(item, tolerances, accessToken, { primaryProcess: 'Forging', sourceVersion: '2026-Forging', rule: FORGED_HOLES, nearNet: true });
    if (family === 'powder_metal') return this.assessDieDirection(item, tolerances, accessToken, { primaryProcess: 'Powder Metal', sourceVersion: '2026-PowderMetal', rule: PRESSED_HOLES });
    if (!casting) {
      return { assessed: false, reason: `No primary-process capability assessment for family ${family} yet.`, missing: [], result: null, instances: [] };
    }
    const { reference, missing } = await this.toleranceReference.get(locationOf(item));
    if (!reference) return { assessed: false, reason: 'Tolerance reference data not staged.', missing, result: null, instances: [] };
    // The casting process the part is cast by: the caller's (the cost summary
    // prices HPDC and GDC each), else the Cost Guide die-casting process
    // choice, else the family's process.
    const familyProcess = castingProcessLabel(casting);
    const chosen = casting === 'die_casting'
      ? resolveScenarioDieCastingProcess(item.scenario_overrides, [HPDC_PROCESS, GDC_PROCESS])
      : null;
    const primaryProcess = primaryProcessOverride ?? chosen ?? familyProcess;

    // The grade the part is costed on: the same precedence as getCostSummary
    // (Material Grade, else the material picked at Create BOM).
    const grade = item.material_grade ?? item.material ?? null;
    // Each casting process is judged by its own wall and hole limits and its own materials: die casting by memory/Die Casting,
    // sand casting by memory/Sand casting. A process with no staged limits (investment casting) is not assessed, never judged
    // by another process's numbers.
    const limitsOf: CastabilityProcess | null = casting === 'die_casting' || casting === 'sand_casting' ? casting : null;
    const [{ reference: castRef, missing: castMissing }, alloy] = limitsOf
      ? await Promise.all([
          this.castingReference.getCastabilityReference(limitsOf),
          this.castingReference.getMaterial(this.database.getUserClient(accessToken), grade, limitsOf),
        ])
      : [{ reference: null, missing: [`no staged hole and wall limits for ${familyProcess}`] }, null];
    const formabilityNote = !castRef
      ? `hole castability not assessed: ${castMissing.join(', ')}`
      : !alloy
        ? `hole castability not assessed: "${grade ?? '(no material)'}" is not a ${familyProcess} material`
        : null;
    // The hole-to-hole wall limit is a die-casting table; a process whose data has none has no such limit to check.
    const hasProximityLimits = !!castRef && castRef.holeProximity.length > 0;

    // Other parallel holes, for the hole-to-hole wall check.
    const holes = tolerances.instances
      .map((i) => i.instance)
      .filter((i) => i.featureType === 'SimpleHole' && i.sizeMm != null && i.centroidMm && i.axis)
      .map((i) => ({ label: i.label, diameterMm: i.sizeMm!, centroidMm: i.centroidMm!, axis: i.axis! }));
    // Every check must pass: one failing = not castable; otherwise one
    // undecided = undecided, each with its reason.
    const all = (checks: HoleCastability[]) => ({
      formable: checks.some((c) => c.castable === false) ? false : checks.some((c) => c.castable === null) ? null : true,
      detail: checks.map((c) => c.detail).join('; '),
    } as const);

    const result = evaluateMachiningNeed({
      primaryProcess,
      features: tolerances.instances,
      ...reference,
      formability: ({ instance }) => {
        if (instance.featureType === 'SimpleHole' && instance.sizeMm != null) {
          if (formabilityNote) return { formable: null, detail: formabilityNote };
          const checks = [holeCastability(castRef!, primaryProcess, alloy!.materialType, instance.sizeMm, instance.depthMm)];
          if (hasProximityLimits) {
            checks.push(instance.centroidMm && instance.axis
              ? holeProximityCastability(castRef!, primaryProcess,
                  { diameterMm: instance.sizeMm, centroidMm: instance.centroidMm, axis: instance.axis },
                  holes.filter((h) => h.label !== instance.label))
              : { castable: null, detail: 'hole axis not measured (re-run analysis): hole-to-hole wall not checked' });
          }
          return all(checks);
        }
        if (instance.featureType === 'MultiStepHole' && instance.steps?.length) {
          if (formabilityNote) return { formable: null, detail: formabilityNote };
          // A stepped core pin: every step must be castable on its own.
          return all(instance.steps.map((st) => {
            const c = holeCastability(castRef!, primaryProcess, alloy!.materialType, st.diameterMm, st.depthMm);
            return { ...c, detail: `step Ø${st.diameterMm}: ${c.detail}` } as HoleCastability;
          }));
        }
        return null;
      },
    });
    return { assessed: true, reason: null, missing: [], result, instances: tolerances.instances.map((i) => i.instance) };
  }
}


export interface MachiningNeedView {
  assessed: boolean;
  /** Why not assessed (family has no primary-process capability, data missing). */
  reason: string | null;
  missing: string[];
  result: MachiningNeedResult | null;
  /** The feature instances assessed (sizes, depths, extents, viewer refs). */
  instances: FeatureInstance[];
  /** How the part's process treats tolerances (process-profile.ts), and its decision on every feature. */
  profile: ToleranceProcessProfile;
  decisions: ToleranceDecision[];
}
