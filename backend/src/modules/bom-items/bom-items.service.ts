import type { DbClient } from '../../common/db/postgrest-client';
import { assertFeatureGraphBounds } from './feature-graph-bounds';
import { BadRequestException, Injectable, Logger, Optional, NotFoundException, InternalServerErrorException, ForbiddenException, ConflictException } from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { modelPreviewsChanged } from '../../common/model-preview-signal';
import { expandSearchTermSpellingVariants } from '../raw-materials/material-search-spelling';
import { materialFromName, materialStatedInName } from '../raw-materials/material-in-name';
import { rankableFromDbRow } from '../raw-materials/material-search-ranking';
import { BOMItemType, CreateBOMItemDto, UpdateBOMItemDto } from './dto/bom-items.dto';
import { BOM_ITEM_DTO_COLUMNS, BOMItemResponseDto, BOMItemListResponseDto } from './dto/bom-item-response.dto';

import { ExchangeRateService, organizationIdOf } from '../../common/exchange-rate/exchange-rate.service';
import { costDisplayOf } from './costing/shared/core/display-currency';
import { MaterialResolutionService } from './services/material-resolution.service';
import { orIlikeContains, quoteFilterValue } from '../../common/db/postgrest-filter';

/** Refusal when a BOM item is still used by a production lot the caller does not own (BOMItemsService.remove). */
/** What a search of the BOM items reads: a part is found by its name, its part number or its description. */
const BOM_ITEM_SEARCH_COLUMNS = ['name', 'part_number', 'description'];

export const IN_ANOTHER_MEMBERS_LOT =
  'This part is used in a production lot owned by another member; remove it from that lot first, or ask an organization admin to force the delete';

/** The machine-readable code of that refusal; `details` carries the blocking lots (LotBlockers). */
export const BOM_ITEM_IN_PRODUCTION_LOTS = 'BOM_ITEM_IN_PRODUCTION_LOTS';

/** Production lots that use a BOM item: the ids of those the caller can see, and how many more they cannot. */
export interface LotBlockers {
  visibleLotIds: string[];
  hiddenLotCount: number;
}

/**
 * Whether an update must work the part's weight out again, and from what it gives: when it sets a material grade (the density changes)
 * or a volume (the size changes) without a weight of its own. What it does not give is read from the part. Null: the weight stays.
 */
export function weightRecalcNeeds(dto: Pick<UpdateBOMItemDto, 'weight' | 'materialGrade' | 'volume' | 'familyClassification'>): { grade: string; volumeMm3: number | undefined; family: string | null } | null {
  if (dto.weight !== undefined) return null;
  const grade = (dto.materialGrade ?? '').trim();
  const volumeSet = typeof dto.volume === 'number' && dto.volume > 0;
  if (!grade && !volumeSet) return null;
  return { grade, volumeMm3: volumeSet ? dto.volume : undefined, family: dto.familyClassification ?? null };
}

/** The material group a part name's material is looked up in: the general metals, linked to machining and stock machining. */
const NAMED_MATERIAL_GROUP = 'Ferrous & Non-Ferrous';
const NAMED_MATERIAL_COLUMNS = 'id, name, grade, material_group, material_description, astm_standard, din_standard, en_standard, jis_standard, shape, density, density_kg_m3, cost, cost_india, cost_usa, material_type';


/** One item of a BOM in outline (outlineOfBom): enough to name it, say what files it holds and what it is costed with. */
export interface BomItemOutline {
  id: string; name: string; partNumber: string; itemType: string; materialGrade: string | null; annualVolume: number | null;
  scenarioOverrides: Record<string, unknown> | null; has3d: boolean; has2d: boolean;
}
@Injectable()
export class BOMItemsService {
  private readonly logger = new Logger(BOMItemsService.name);

  // Cached field mapping for performance (avoids runtime object creation)
  private static readonly FIELD_MAPPING: Record<string, string> = Object.freeze({
    bomId: 'bom_id',
    partNumber: 'part_number',
    itemType: 'item_type',
    parentItemId: 'parent_item_id',
    annualVolume: 'annual_volume',
    materialGrade: 'material_grade',
    makeBuy: 'make_buy',
    unitCost: 'unit_cost',
    sortOrder: 'sort_order',
    file3dPath: 'file_3d_path',
    fileStepPath: 'file_step_path',
    instancePlacements: 'instance_placements',
    file2dPath: 'file_2d_path',
    fileDxfPath: 'file_dxf_path',
    fileBoardPath: 'file_board_path',
    materialId: 'material_id',
    weight: 'weight',
    maxLength: 'max_length',
    maxWidth: 'max_width',
    maxHeight: 'max_height',
    surfaceArea: 'surface_area',
    volume: 'volume',
    manufacturingFamilyOverride: 'manufacturing_family_override',
    materialSource:     'material_source',
    materialConfidence: 'material_confidence',
    sheetThicknessMm:     'sheet_thickness_mm',
    cutLengthMm:          'cut_length_mm',
    bendCount:            'bend_count',
    holeCount:            'hole_count',
    pierceCount:          'pierce_count',
    flatPatternAreaMm2:   'flat_pattern_area_mm2',
    featureGraph:           'feature_graph',
    familyClassification:   'family_classification',
    familyConfidence:       'family_confidence',
    surfaceFinishRa:        'surface_finish_ra',
    surfaceFinishConfidence:'surface_finish_confidence',
    heatTreatment:          'heat_treatment',
    coating:                'coating',
    coatingConfidence:      'coating_confidence',
    complexity:             'complexity',
    tightestToleranceMm:    'tightest_tolerance_mm',
    toleranceConfidence:    'tolerance_confidence',
    drawingIntelligence:    'drawing_intelligence',
    validationConfig:       'validation_config',
  });

  constructor(
    private readonly databaseService: DatabaseService,
    private readonly materialResolutionService: MaterialResolutionService,
    /** Writes each part's stored cost in the currency it is shown in; absent (a bare test), costs stay as stored. */
    @Optional() private readonly exchangeRates?: ExchangeRateService,
  ) { }

  /**
   * Transform camelCase DTO properties to snake_case database columns
   * Optimized with cached mapping and type safety
   */
  private transformDtoToDb(dto: Record<string, any>): Record<string, any> {
    const transformed: Record<string, any> = {};

    // Optimized transformation using cached mapping
    for (const [key, value] of Object.entries(dto)) {
      if (value !== undefined) {
        const dbKey = BOMItemsService.FIELD_MAPPING[key] ?? key;
        transformed[dbKey] = value;
      }
    }

    // A new 3D model makes a stored thumbnail a picture of the old part; clear
    // it so the BOM list renders and stores a fresh one.
    if (
      (transformed.file_3d_path !== undefined || transformed.file_step_path !== undefined) &&
      transformed.thumbnail_url === undefined
    ) {
      transformed.thumbnail_url = null;
    }

    assertFeatureGraphBounds(transformed.feature_graph);

    // Denormalise family classification from featureGraph so it is queryable
    // without jsonb extraction. Only writes if not already explicitly provided.
    if (transformed.feature_graph && transformed.family_classification === undefined) {
      const cls = (transformed.feature_graph as any)?.classification;
      if (cls?.family) transformed.family_classification = cls.family;
      if (cls?.confidence != null) transformed.family_confidence = Number(cls.confidence);
    }

    return transformed;
  }

  async findAll(
    bomId?: string,
    search?: string,
    itemType?: string,
    page = 1,
    limit = 50,
    userId?: string,
    accessToken?: string,
  ): Promise<BOMItemListResponseDto> {
    this.logger.log('Fetching BOM items');

    const client = this.databaseService.getUserClient(accessToken);

    // One request for the page and for the count of everything that matches: PostgREST counts on the select it answers.
    let query = client.from('bom_items').select(BOM_ITEM_DTO_COLUMNS, { count: 'exact' });
    if (bomId) query = query.eq('bom_id', bomId);
    if (search) query = query.or(orIlikeContains(BOM_ITEM_SEARCH_COLUMNS, search));
    if (itemType) query = query.eq('item_type', itemType);
    const offset = (page - 1) * limit;
    const paged = await query
      // Newest first; the id breaks a tie, so items made in the same instant keep one order from page to page.
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    let { data, count } = paged;
    if (paged.error) {
      // A page past the last one is an empty page, not a failure (PostgREST refuses the range when it counts: PGRST103).
      if (paged.error.code !== 'PGRST103') {
        this.logger.error(`Error fetching BOM items: ${paged.error.message}`);
        throw new InternalServerErrorException(`Failed to fetch BOM items: ${paged.error.message}`);
      }
      let countQuery = client.from('bom_items').select('id', { count: 'exact', head: true });
      if (bomId) countQuery = countQuery.eq('bom_id', bomId);
      if (search) countQuery = countQuery.or(orIlikeContains(BOM_ITEM_SEARCH_COLUMNS, search));
      if (itemType) countQuery = countQuery.eq('item_type', itemType);
      const counted = await countQuery;
      if (counted.error) throw new InternalServerErrorException(`Failed to fetch BOM items: ${counted.error.message}`);
      data = [];
      count = counted.count;
    }

    // Transform database rows to DTOs
    const rows = (data || []) as unknown as Array<{ id: string; scenario_overrides?: Record<string, unknown> | null }>;
    const computed = await this.inShownCurrency(client, accessToken ?? null, rows, await this.computedCosts(client, rows.map(row => row.id)));
    const transformedItems = rows.map(row => {
      const dto = BOMItemResponseDto.fromDatabase(row);
      const cost = computed.get(row.id);
      if (cost) {
        dto.computedCost = cost.amount;
        if (cost.currency) dto.computedCostCurrency = cost.currency;
      }
      return dto;
    });

    return {
      items: transformedItems,
      total: count || 0,
      page,
      limit,
    } as BOMItemListResponseDto;
  }

  /**
   * The latest snapshot cost of each item (an assembly's is rolled up). A snapshot that cannot be read leaves the item without one; it never hides the item.
   *
   * Only a snapshot whose roll-up was trusted is a cost. When a roll-up is refused (an input in a currency nobody declared), the row
   * keeps whatever it held before: an older or partial total, under a currency code that is only the column's default. Handed out,
   * that showed as a part's cost with the wrong figure and the wrong currency sign. Such an item is left without a cost, as the BOM's
   * own total already leaves it out (bom-totals.ts).
   */
  /**
   * Each part's stored cost in the currency its cost is shown in (display-currency.ts: the one chosen for its factory, else that
   * factory's own, so a part made in India reads in rupees, never the dollar first), at its organization's budget rates. A cost whose
   * rate is not on file, or every cost when the rates cannot be read, stays in the currency it is stored in.
   */
  private async inShownCurrency(
    client: DbClient, accessToken: string | null, rows: ReadonlyArray<{ id: string; scenario_overrides?: Record<string, unknown> | null }>,
    costs: Map<string, { amount: number; currency: string | null }>,
  ): Promise<Map<string, { amount: number; currency: string | null }>> {
    if (!this.exchangeRates || costs.size === 0) return costs;
    try {
      const ids = rows.filter((row) => costs.has(row.id)).map((row) => row.id);
      const organizations = new Map<string, string | null>();
      for (let start = 0; start < ids.length; start += 200) {
        const { data, error } = await client.from('bom_items').select('id, organization_id').in('id', ids.slice(start, start + 200));
        if (error) throw new Error(error.message);
        for (const row of data ?? []) organizations.set(row.id, organizationIdOf(row));
      }
      const snapshots = new Map<string | null, Promise<Awaited<ReturnType<ExchangeRateService['getSnapshot']>>>>();
      const ratesOf = (organizationId: string | null) => {
        let pending = snapshots.get(organizationId);
        if (!pending) { pending = this.exchangeRates!.getSnapshot(accessToken, organizationId); snapshots.set(organizationId, pending); }
        return pending;
      };
      const shown = new Map(costs);
      for (const row of rows) {
        const cost = costs.get(row.id);
        if (!cost?.currency) continue;
        const rates = await ratesOf(organizations.get(row.id) ?? null);
        const target = costDisplayOf(row.scenario_overrides, rates).currency;
        if (target === cost.currency) continue;
        const rate = rates.convertOptional(cost.currency, target);
        if (rate != null && Number.isFinite(rate) && rate > 0) shown.set(row.id, { amount: cost.amount * rate, currency: target });
      }
      return shown;
    } catch (error) {
      this.logger.warn(`BOM item costs shown as stored: ${error instanceof Error ? error.message : String(error)}`);
      return costs;
    }
  }

  private async computedCosts(client: DbClient, itemIds: string[]): Promise<Map<string, { amount: number; currency: string | null }>> {
    const costs = new Map<string, { amount: number; currency: string | null }>();
    for (let start = 0; start < itemIds.length; start += 200) {
      const { data, error } = await client.from('bom_item_costs').select('bom_item_id, total_cost, currency_code, currency_integrity').in('bom_item_id', itemIds.slice(start, start + 200));
      if (error) {
        this.logger.warn(`BOM item costs not read: ${error.message}`);
        break;
      }
      for (const row of data ?? []) {
        if (row.currency_integrity !== 'consistent') continue;
        costs.set(row.bom_item_id, { amount: Number(row.total_cost), currency: row.currency_code ?? null });
      }
    }
    return costs;
  }

  /**
   * The items of a BOM in outline: what each is called, what it holds and what it is costed with, and nothing of its analysis (a
   * feature graph is megabytes a part, so a list of parts never reads it). The oldest first, at most `limit`. Read as the caller:
   * another organization's BOM gives none.
   */
  async outlineOfBom(bomId: string, accessToken: string, limit: number): Promise<BomItemOutline[]> {
    const { data, error } = await this.databaseService.getUserClient(accessToken)
      .from('bom_items')
      .select('id, name, part_number, item_type, material_grade, annual_volume, scenario_overrides, file_3d_path, file_2d_path')
      .eq('bom_id', bomId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(limit);
    if (error) throw new InternalServerErrorException(`Failed to fetch the BOM's items: ${error.message}`);
    const rows = data as unknown as {
      id: string; name: string | null; part_number: string | null; item_type: string | null; material_grade: string | null; annual_volume: number | string | null;
      scenario_overrides: Record<string, unknown> | null; file_3d_path: string | null; file_2d_path: string | null;
    }[];
    return rows.map(row => ({
      id: row.id, name: row.name ?? '', partNumber: row.part_number ?? '', itemType: row.item_type ?? '', materialGrade: row.material_grade?.trim() ? row.material_grade : null,
      annualVolume: row.annual_volume != null && Number.isFinite(Number(row.annual_volume)) ? Number(row.annual_volume) : null,
      scenarioOverrides: row.scenario_overrides, has3d: Boolean(row.file_3d_path), has2d: Boolean(row.file_2d_path),
    }));
  }

  async findOne(
    id: string,
    userId?: string,
    accessToken?: string,
  ): Promise<BOMItemResponseDto> {
    this.logger.log(`Fetching BOM item with ID: ${id}`);

    const client = this.databaseService.getUserClient(accessToken);

    const { data, error } = await client
      .from('bom_items')
      .select(BOM_ITEM_DTO_COLUMNS)
      .eq('id', id)
      .limit(1);

    if (error) {
      this.logger.error(`Error fetching BOM item: ${error.message}`);
      throw new InternalServerErrorException(`Failed to fetch BOM item: ${error.message}`);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      throw new NotFoundException(`BOM item with ID ${id} not found`);
    }

    return BOMItemResponseDto.fromDatabase(row);
  }

  /**
   * The direct children of a BOM item that are made (an assembly's parts and sub-assemblies), read as the caller, in BOM order. A
   * specification line listed under it (an anodizing spec, a coating requirement: no 3D body) is not one of its parts: it is not
   * loaded, joined or costed as a component.
   */
  async findChildren(parentId: string, accessToken?: string): Promise<BOMItemResponseDto[]> {
    const { data, error } = await this.databaseService.getUserClient(accessToken)
      .from('bom_items')
      .select(BOM_ITEM_DTO_COLUMNS)
      .eq('parent_item_id', parentId)
      .neq('item_type', BOMItemType.SPECIFICATION)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) throw new InternalServerErrorException(`Failed to fetch the children of BOM item ${parentId}: ${error.message}`);
    return (data ?? []).map((row) => BOMItemResponseDto.fromDatabase(row));
  }

  /**
   * The organization a BOM item belongs to (null when it has none), read as the caller: the costing of a part converts with
   * that organization's budget exchange rates (ExchangeRateService.getSnapshot).
   */
  async organizationOfItem(id: string, accessToken?: string | null): Promise<string | null> {
    const { data, error } = await this.databaseService
      .getUserClient(accessToken ?? undefined)
      .from('bom_items')
      .select('organization_id')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new InternalServerErrorException(`Failed to read the BOM item's organization: ${error.message}`);
    if (!data) throw new NotFoundException(`BOM item with ID ${id} not found`);
    return organizationIdOf(data);
  }

  async create(
    createBOMItemDto: CreateBOMItemDto,
    userId?: string,
    accessToken?: string,
    organizationId?: string,
  ): Promise<BOMItemResponseDto> {
    this.logger.log(
      `Creating BOM item: ${createBOMItemDto.partNumber}`,
      'BOMItemsService',
    );
    const client = this.databaseService.getUserClient(accessToken);
    await this.bomOfNewItem(client, createBOMItemDto.bomId);
    return this.insertItem(client, createBOMItemDto, userId, organizationId);
  }

  /**
   * The BOM a new item goes in, read as the caller: one that does not exist (a deleted project's), or that row-level security hides
   * from them, is not found. The insert alone does not decide this: a missing BOM fails it on the foreign key, which reads as a
   * server error, and a foreign key is checked past row-level security, so it would accept a BOM the caller cannot see.
   */
  private async bomOfNewItem(client: DbClient, bomId: string): Promise<void> {
    const { data, error } = await client.from('boms').select('id').eq('id', bomId).maybeSingle();
    if (error) throw new InternalServerErrorException(`Failed to read the BOM of the new item: ${error.message}`);
    if (!data) throw new NotFoundException(`BOM with ID ${bomId} not found`);
  }

  private async insertItem(
    client: DbClient,
    createBOMItemDto: CreateBOMItemDto,
    userId?: string,
    organizationId?: string | null,
  ): Promise<BOMItemResponseDto> {
    // Transform camelCase DTO to snake_case database columns
    const dbData = this.transformDtoToDb(createBOMItemDto);

    const { data, error } = await client
      .from('bom_items')
      .insert({
        ...dbData,
        user_id: userId,
        organization_id: organizationId ?? null,
      })
      .select('*')
      .limit(1);

    if (error) {
      this.logger.error(`Error creating BOM item: ${error.message}`);
      throw new InternalServerErrorException(`Failed to create BOM item: ${error.message}`);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new InternalServerErrorException('Failed to create BOM item: no row returned');
    if (dbData.file_3d_path) modelPreviewsChanged();
    return BOMItemResponseDto.fromDatabase(row);
  }

  /**
   * The three methods below serve the CAD upload runner, a background job with no user session. The upload
   * endpoint has already checked, through RLS, that the user can see the BOM, and the items carry that user and
   * organization exactly as if they had created them.
   */
  async createForUpload(dto: CreateBOMItemDto, userId: string, organizationId: string | null): Promise<BOMItemResponseDto> {
    const client = this.databaseService.getPrivilegedClient('cad-upload runner: create BOM items for a checked upload');
    return this.insertItem(client, await this.withNamedMaterial(client, dto, organizationId), userId, organizationId);
  }

  /**
   * An imported part with no material is given the one its own name states ("AL ALY_6061-T6"; material-in-name.ts), from the general
   * metals of the material database, so it has a weight and a cost; a name that states none, or that the database does not settle,
   * leaves it without one, as before. A failed read never fails the import: the part is then made without a material.
   */
  private async withNamedMaterial(client: DbClient, dto: CreateBOMItemDto, organizationId: string | null): Promise<CreateBOMItemDto> {
    if (dto.materialGrade || dto.itemType !== BOMItemType.CHILD_PART || !materialStatedInName(dto.name)) return dto;
    // This client bypasses row-level security: read only the catalog rows every organization shares and the uploader's own.
    const byGroup = client.from('raw_materials').select(NAMED_MATERIAL_COLUMNS).eq('material_group', NAMED_MATERIAL_GROUP);
    const { data, error } = await (organizationId ? byGroup.or(`organization_id.is.null,organization_id.eq.${quoteFilterValue(organizationId)}`) : byGroup.is('organization_id', null));
    if (error) {
      this.logger.warn(`The material stated in the name of "${dto.name}" was not looked up: ${error.message}`);
      return dto;
    }
    const metals = (data as Record<string, unknown>[]).map((row) => ({ ...rankableFromDbRow(row), materialType: (row.material_type as string | null) ?? null }));
    const found = materialFromName(dto.name, metals);
    return found?.material.materialGrade ? Object.assign(new CreateBOMItemDto(), dto, { materialGrade: found.material.materialGrade, materialSource: 'cad' }) : dto;
  }

  async setFile3dPathForUpload(itemId: string, file3dPath: string): Promise<void> {
    // a new model invalidates any stored thumbnail, as update() does
    await this.patchForUpload(itemId, { file_3d_path: file3dPath, thumbnail_url: null }, 'the 3D file');
    modelPreviewsChanged(); // its mesh and picture are made now, not at the runner's next poll
  }

  /**
   * The drawing a pack held beside a part's model, attached as the part's 2D file, with what the drawing parser read of it when
   * it was run (the same two things the file upload route sets for a drawing sent by hand).
   */
  async setFile2dPathForUpload(itemId: string, file2dPath: string, drawingIntelligence?: Record<string, unknown>): Promise<void> {
    await this.patchForUpload(itemId, { file_2d_path: file2dPath, ...(drawingIntelligence ? { drawing_intelligence: drawingIntelligence } : {}) }, 'the drawing');
  }

  /** The one write the upload runner makes to an item it created: a file of the upload attached to it. */
  private async patchForUpload(itemId: string, patch: Record<string, unknown>, what: string): Promise<void> {
    const { error } = await this.databaseService
      .getPrivilegedClient('cad-upload runner: attach an uploaded file (its model, its drawing) to its item')
      .from('bom_items')
      .update(patch)
      .eq('id', itemId);
    if (error) throw new InternalServerErrorException(`Failed to attach ${what}: ${error.message}`);
  }

  /**
   * Removes the items of a failed or retried upload and returns their stored file paths (the model, and the drawing a pack held
   * beside it), so the caller can remove those files too. Children go before parents (reverse creation order), so no item is
   * removed while another still points at it.
   */
  async deleteItemsForUpload(itemIds: string[]): Promise<string[]> {
    const client = this.databaseService.getPrivilegedClient('cad-upload runner: remove the items of a failed or retried upload');
    // Every file of an item: once its model is prepared for viewing, the item shows the mesh and keeps the STEP it was made from;
    // and the drawing its pack held beside the model.
    const { data } = await client.from('bom_items').select('file_3d_path, file_step_path, file_2d_path').in('id', itemIds);
    const paths = (data ?? [])
      .flatMap((row: { file_3d_path: string | null; file_step_path: string | null; file_2d_path: string | null }) => [row.file_3d_path, row.file_step_path, row.file_2d_path])
      .filter((p): p is string => !!p);
    for (const id of [...itemIds].reverse()) {
      const { error } = await client.from('bom_items').delete().eq('id', id);
      if (error) this.logger.warn(`Could not remove BOM item ${id} of an upload: ${error.message}`);
    }
    return paths;
  }

  /** A part cannot sit below itself: the new parent must not be the part or one of its descendants (its ancestors never reach the part). */
  private async assertNoParentLoop(client: ReturnType<DatabaseService['getUserClient']>, id: string, parentItemId: string): Promise<void> {
    let current: string | null = parentItemId;
    for (let depth = 0; current && depth < 200; depth++) {
      if (current === id) throw new BadRequestException('A BOM item cannot be placed below itself or below one of its own sub-items.');
      const result: { data: { parent_item_id?: string | null } | null } = await client.from('bom_items').select('parent_item_id').eq('id', current).maybeSingle();
      current = result.data?.parent_item_id ?? null;
    }
  }

  async update(
    id: string,
    updateBOMItemDto: UpdateBOMItemDto,
    userId?: string,
    accessToken?: string,
  ): Promise<BOMItemResponseDto> {
    this.logger.log(`Updating BOM item with ID: ${id}`);

    const client = this.databaseService.getUserClient(accessToken);

    // Transform camelCase DTO to snake_case database columns
    const dbData = this.transformDtoToDb(updateBOMItemDto);

    if (updateBOMItemDto.parentItemId) await this.assertNoParentLoop(client, id, updateBOMItemDto.parentItemId);

    // Root cause (2026-09-19, confirmed live): a part's real net weight was
    // never computed anywhere once a material grade was chosen.
    // auto-fill.service.ts deliberately writes weight: 0 at CAD-import time
    // ("Weight is NOT computed either, because it cannot be... weight
    // follows once a real material is chosen and its real density
    // applies") but no code path ever performed that follow-up — confirmed
    // by grep: bom_items.weight is written 0 at import and never written
    // again anywhere in this codebase. Every consumer reading (item as
    // any).weight (Blank Stock "Net weight", the CNC capability weight
    // gate, sustainability calcs) saw a permanent 0 regardless of real
    // geometry — e.g. Blank Stock showing "Net weight: 0.000 kg" next to a
    // real, nonzero Utilization % computed independently from real volume.
    // materialGrade is committed through this single generic update
    // endpoint (manufacturing-intelligence/page.tsx's own "Single commit
    // point for Material Grade" — every picker only stages a value until
    // Apply calls updateBOMItem), so this is the one real place to close
    // the gap for good: resolve the real density for the grade being
    // committed and persist the real weight in the SAME write, rather than
    // leaving the column permanently stale and recomputing a display-only
    // number wherever it's read.
    // ...and the weight follows the volume too: a part measured again (a drawing-only part re-measured, a model analysed again without a
    // weight of its own) kept the weight of its old volume, and the material cost went on pricing the old mass (2026-12-08: a hollow
    // housing re-measured from 137 to 59 thousand cm3 still costed 370 kg).
    const needs = weightRecalcNeeds(updateBOMItemDto);
    if (needs) {
      let { volumeMm3, grade, family } = needs;
      if (volumeMm3 == null || !grade) {
        const { data: existing } = await client
          .from('bom_items')
          .select('volume, family_classification, material_grade')
          .eq('id', id)
          .maybeSingle();
        volumeMm3 ??= (existing?.volume as number | null) ?? undefined;
        family ??= (existing?.family_classification as string | null) ?? null;
        grade ||= ((existing?.material_grade as string | null) ?? '').trim();
      }
      if (grade && volumeMm3 != null && volumeMm3 > 0) {
        const densityKgM3 = await this.materialResolutionService.resolveDensityKgM3(
          accessToken ?? '', grade, family ?? undefined,
        );
        if (densityKgM3 != null && densityKgM3 > 0) {
          dbData.weight = Math.round((volumeMm3 / 1e9) * densityKgM3 * 1000) / 1000;
        }
      }
    }

    const { data, error } = await client
      .from('bom_items')
      .update({
        ...dbData,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select('*')
      .limit(1);

    if (error) {
      this.logger.error(`Error updating BOM item: ${error.message}`);
      throw new InternalServerErrorException(`Failed to update BOM item: ${error.message}`);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      throw new NotFoundException(`BOM item with ID ${id} not found`);
    }
    if (dbData.file_3d_path) modelPreviewsChanged();

    return BOMItemResponseDto.fromDatabase(row);
  }

  /**
   * The picture of a part captured from its 3D model, kept on the item. The caller must be able to write the item (row level security
   * decides): an item that is not theirs to write, or does not exist, is not found, and a write that fails is an error, never "ok".
   */
  async updateThumbnailUrl(
    id: string,
    thumbnailUrl: string,
    accessToken?: string,
  ): Promise<{ ok: true }> {
    const { data, error } = await this.databaseService
      .getUserClient(accessToken)
      .from('bom_items')
      .update({ thumbnail_url: thumbnailUrl, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id');
    if (error) {
      this.logger.error(`BOM item ${id}: could not save its thumbnail: ${error.message}`);
      throw new InternalServerErrorException(`Failed to save the thumbnail: ${error.message}`);
    }
    if (!(data as unknown[] | null)?.length) throw new NotFoundException(`BOM item with ID ${id} not found`);
    return { ok: true };
  }

  /**
   * Merges a partial patch into bom_items.scenario_overrides (see migration
   * 420/421 and costing/scenario-overrides.ts). A null value for a key
   * CLEARS that override — the key is removed, not stored as null —
   * reverting costing to the real CAD-extracted/auto-detected value for
   * that input.
   *
   * Delegates the merge to the merge_scenario_overrides() Postgres function
   * (migration 421) instead of a client-side read-modify-write. The
   * read-then-write version had a real race: two PATCH requests for the
   * same item close together in time (e.g. a Blank Thickness override saved
   * on blur, followed shortly by Apply Scenario saving location/batchSize)
   * could each read scenario_overrides BEFORE the other's write landed,
   * merge against that stale snapshot, and silently overwrite each other's
   * key. The DB function runs as one implicit transaction with a row lock
   * held for its full duration, so concurrent calls for the same row
   * serialize correctly instead of racing on a client-side read.
   */
  async patchScenarioOverrides(
    id: string,
    patch: Record<string, unknown>,
    accessToken?: string,
  ): Promise<BOMItemResponseDto> {
    const client = this.databaseService.getUserClient(accessToken);

    const { data: row, error } = await client
      .rpc('merge_scenario_overrides', { p_id: id, p_patch: patch })
      .single();

    if (error) {
      // Postgres RAISE EXCEPTION inside the function surfaces here as a
      // generic error, not a distinct "not found" code — match on the
      // message merge_scenario_overrides raises (migration 421) rather than
      // collapsing every RPC error into a misleading 404.
      if (error.message?.includes('not found')) {
        throw new NotFoundException(`BOM item with ID ${id} not found`);
      }
      this.logger.error(`Error merging scenario overrides for ${id}: ${error.message}`);
      throw new InternalServerErrorException(`Failed to update scenario overrides: ${error.message}`);
    }
    if (!row) {
      throw new NotFoundException(`BOM item with ID ${id} not found`);
    }

    return BOMItemResponseDto.fromDatabase(row);
  }

  /**
   * The order of items in their BOM, saved in one statement: reorder_bom_items() (migration 1251) takes the list as data, never as
   * SQL text, runs as the caller (row level security decides which items they may write) and changes all of them or none. An item
   * that is not there, or not the caller's to write, refuses the whole list.
   */
  async updateSortOrder(
    items: readonly { id: string; sortOrder: number }[],
    _userId?: string,
    accessToken?: string,
  ): Promise<{ updated: number }> {
    const reply = await this.databaseService
      .getUserClient(accessToken)
      .rpc('reorder_bom_items', { p_items: items.map((item) => ({ id: item.id, sort_order: item.sortOrder })) });
    const error = reply.error;
    if (error) {
      if (error.code === 'P0002') throw new NotFoundException('One or more of the BOM items were not found: no order was changed.');
      if (error.code === '22023') throw new BadRequestException(error.message);
      if (error.code === '42501') throw new ForbiddenException('Insufficient permissions to reorder these BOM items');
      this.logger.error(`Could not reorder ${items.length} BOM items: ${error.message}`);
      throw new InternalServerErrorException(`Failed to reorder the BOM items: ${error.message}`);
    }
    return { updated: Number(reply.data as unknown) };
  }

  /**
   * The stored path of an item's 2D or 3D file, read as the caller (so RLS
   * decides whether they may see the item), or null if it has none.
   * Only the two path columns: the full row (feature graph, analyses, embedded
   * thumbnail) is many KB per call, and this runs for every thumbnail.
   */
  async findFilePath(id: string, fileType: '2d' | '3d', accessToken?: string): Promise<string | null> {
    const { data, error } = await this.databaseService
      .getUserClient(accessToken)
      .from('bom_items')
      .select('file_2d_path, file_3d_path')
      .eq('id', id)
      .limit(1);
    if (error) {
      this.logger.error(`Error fetching BOM item file paths: ${error.message}`);
      throw new InternalServerErrorException(`Failed to fetch BOM item: ${error.message}`);
    }
    const row = (data as { file_2d_path: string | null; file_3d_path: string | null }[] | null)?.[0];
    if (!row) {
      throw new NotFoundException(`BOM item with ID ${id} not found`);
    }
    return (fileType === '2d' ? row.file_2d_path : row.file_3d_path) ?? null;
  }

  /**
   * The file an item shows as its 3D model and the organization it belongs to, read as the caller (RLS decides whether they may
   * see the item). Two columns, for the same reason as findFilePath: a viewer asks this while it waits for a model.
   */
  async findShownModel(id: string, accessToken?: string): Promise<{ file3dPath: string | null; organizationId: string | null }> {
    const { data, error } = await this.databaseService.getUserClient(accessToken).from('bom_items').select('file_3d_path, organization_id').eq('id', id).limit(1);
    if (error) {
      this.logger.error(`Error fetching BOM item model: ${error.message}`);
      throw new InternalServerErrorException(`Failed to fetch BOM item: ${error.message}`);
    }
    const row = (data as { file_3d_path: string | null; organization_id: string | null }[] | null)?.[0];
    if (!row) throw new NotFoundException(`BOM item with ID ${id} not found`);
    return { file3dPath: row.file_3d_path, organizationId: row.organization_id };
  }

  /**
   * What a list shows of each item's 3D model (the file shown, the file analysed, the picture), for the items the caller may see
   * of those asked for (RLS). A list reads this for the few rows whose model is being prepared, instead of reading itself again.
   */
  async findModelViews(ids: string[], accessToken?: string): Promise<{ id: string; file3dPath: string | null; fileStepPath: string | null; thumbnailUrl: string | null }[]> {
    if (ids.length === 0) return [];
    const { data, error } = await this.databaseService.getUserClient(accessToken).from('bom_items').select('id, file_3d_path, file_step_path, thumbnail_url').in('id', ids);
    if (error) {
      this.logger.error(`Error fetching BOM item model views: ${error.message}`);
      throw new InternalServerErrorException(`Failed to fetch BOM items: ${error.message}`);
    }
    return ((data ?? []) as { id: string; file_3d_path: string | null; file_step_path: string | null; thumbnail_url: string | null }[])
      .map((row) => ({ id: row.id, file3dPath: row.file_3d_path, fileStepPath: row.file_step_path, thumbnailUrl: row.thumbnail_url }));
  }


  /**
   * Deletes a BOM item and the references the caller may remove: their production lot materials and the parent link of its
   * children. Everything else that hangs off the item (its process routes and their steps among them) goes with it by the
   * foreign keys' ON DELETE CASCADE: the database does that, so no table beyond the item's own is read here. Everything is written as the caller (RLS). Production lot materials are
   * readable and writable only by the owner of the lot's BOM (migration 067) and reference the item ON DELETE RESTRICT, so when
   * another member's lot uses the part the delete is refused before anything is changed, with 409 BOM_ITEM_IN_PRODUCTION_LOTS
   * naming the blocking lots (LotBlockers); never forced through with the privileged client. An organization admin can force it
   * with forceRemove().
   */
  async remove(
    id: string,
    _userId?: string,
    accessToken?: string,
  ): Promise<void> {
    this.logger.log(`Removing BOM item with ID: ${id}`);
    const client = this.databaseService.getUserClient(accessToken);
    const fail = (what: string, error: { message: string }): never => {
      this.logger.error(`BOM item ${id}: ${what}: ${error.message}`);
      throw new InternalServerErrorException(`Failed to delete BOM item: ${what}: ${error.message}`);
    };

    const { data: items, error: fetchError } = await client.from('bom_items').select('id, part_number').eq('id', id).limit(1);
    if (fetchError) fail('could not read the item', fetchError);
    const item = (items as Array<{ id: string; part_number: string | null }> | null)?.[0];
    if (!item) throw new NotFoundException(`BOM item with ID ${id} not found`);

    // Production lot materials: the caller's own (visible under RLS) are removed below; any the caller cannot see belong to a
    // lot owned by another member, and the item must not be deleted from under them.
    const blockers = await this.lotBlockers(client, id, fail);
    if (blockers.hiddenLotCount > 0) throw this.inProductionLots(blockers);

    if (blockers.visibleLotIds.length > 0) {
      const { error } = await client.from('production_lot_materials').delete().eq('bom_item_id', id);
      if (error) fail('could not remove production lot materials', error);
    }

    const { error: childError } = await client.from('bom_items').update({ parent_item_id: null }).eq('parent_item_id', id);
    if (childError) fail('could not detach child items', childError);

    const { error: deleteError } = await client.from('bom_items').delete().eq('id', id);
    if (deleteError) {
      if (deleteError.code === '23503') {
        // a lot material added by another member since the check above
        if (deleteError.message.includes('production_lot_materials')) throw this.inProductionLots(await this.lotBlockers(client, id, fail));
        throw new ConflictException(
          `Cannot delete BOM item "${item.part_number || id}": it is referenced by other data. Remove those references first.`,
        );
      }
      if (deleteError.code === '42501') throw new ForbiddenException('Insufficient permissions to delete this BOM item');
      fail('could not delete the item', deleteError);
    }
    this.logger.log(`Deleted BOM item "${item.part_number || id}"`);
  }

  /**
   * An organization admin's delete of an item other members' production lots still use: delete_bom_item_cascade() (migration 945)
   * checks the caller is an admin of the item's organization, removes every lot's reference to it, its routes and the item, and
   * writes the audit event, in one transaction, as one reviewed SECURITY DEFINER function.
   */
  async forceRemove(id: string, accessToken: string): Promise<{ lotMaterials: number; lots: number }> {
    const { data, error } = await this.databaseService.getUserClient(accessToken).rpc('delete_bom_item_cascade', { p_item_id: id });
    if (error) {
      if (error.code === 'P0002') throw new NotFoundException(`BOM item with ID ${id} not found`);
      if (error.code === '42501') throw new ForbiddenException('Only an admin of the item\'s organization can force its delete.');
      this.logger.error(`BOM item ${id}: forced delete failed: ${error.message}`);
      throw new InternalServerErrorException(`Failed to delete BOM item: ${error.message}`);
    }
    return data as { lotMaterials: number; lots: number };
  }

  /**
   * The production lots using an item: the lot materials the caller can see (their own lots) give the visible lot ids; reading
   * every lot material of the item is the one privileged step, read only, and only its count of other lots leaves this method.
   */
  private async lotBlockers(
    client: ReturnType<DatabaseService['getUserClient']>,
    id: string,
    fail: (what: string, error: { message: string }) => never,
  ): Promise<LotBlockers> {
    const { data: visible, error: visibleError } = await client.from('production_lot_materials').select('production_lot_id').eq('bom_item_id', id);
    if (visibleError) fail('could not check production lot materials', visibleError);
    const { data: all, error: allError } = await this.databaseService
      .getPrivilegedClient('bom-item delete: which production lots use a BOM item the caller can see, to refuse when another member\'s lot uses it (read only)')
      .from('production_lot_materials')
      .select('production_lot_id')
      .eq('bom_item_id', id);
    if (allError || !all) fail('could not check production lot materials', allError ?? { message: 'no rows returned' });
    const lotsOf = (rows: unknown) => new Set(((rows ?? []) as Array<{ production_lot_id: string }>).map((r) => r.production_lot_id));
    const visibleLots = lotsOf(visible);
    const hiddenLotCount = [...lotsOf(all)].filter((lot) => !visibleLots.has(lot)).length;
    return { visibleLotIds: [...visibleLots].sort(), hiddenLotCount };
  }

  private inProductionLots(blockers: LotBlockers): ConflictException {
    return new ConflictException({ code: BOM_ITEM_IN_PRODUCTION_LOTS, message: IN_ANOTHER_MEMBERS_LOT, details: blockers });
  }

  /**
   * Density of a material grade (g/cm³): the curated material_density_lookup reference table first (exact, then partial match, any
   * real spelling variant), then the caller's own raw materials. Nulls when nothing plausible is found.
   */
  async materialDensity(
    grade: string,
    accessToken: string,
  ): Promise<{ density_g_cm3: number | null; material_name: string | null; material_grade: string | null }> {
    const none = { density_g_cm3: null, material_name: null, material_grade: null };
    const g = grade.trim();
    if (!g) return none;
    const client = this.databaseService.getPrivilegedClient('reference-data: material_density_lookup, global shared');
    // Same real AmE/BrE spelling variants the Material search already reconciles (material-search-spelling.ts): a drawing
    // extracting "ALUMINIUM" must resolve to the same "Aluminum"-spelled rows the search box finds.
    const variants = expandSearchTermSpellingVariants(g);
    const orClause = (columns: string[], wildcard: boolean) =>
      variants.flatMap((v) => {
        const pattern = wildcard ? `%${v}%` : v;
        return columns.map((col) => `${col}.ilike.${quoteFilterValue(pattern)}`);
      }).join(',');

    // 1. Exact match in the curated lookup table, 2. partial match there
    let { data } = await client
      .from('material_density_lookup')
      .select('material_name, material_grade, density_g_cm3')
      .or(orClause(['material_grade'], false))
      .limit(1)
      .maybeSingle();
    if (!data) {
      ({ data } = await client
        .from('material_density_lookup')
        .select('material_name, material_grade, density_g_cm3')
        .or(orClause(['material_grade', 'material_name'], true))
        .limit(1)
        .maybeSingle());
    }

    // 3. The caller's own raw materials (density in g/cm³), org-scoped: read as the caller, never with the service role.
    if (!data) {
      const rm = await this.databaseService.getUserClient(accessToken)
        .from('raw_materials')
        .select('grade, name, density')
        .or(orClause(['name', 'grade'], true))
        .not('density', 'is', null)
        .limit(1)
        .maybeSingle();
      if (rm.data) {
        const d = parseFloat(rm.data.density);
        // Real engineering materials are 0.5–22 g/cm³
        if (isFinite(d) && d >= 0.5 && d <= 22) {
          return { density_g_cm3: d, material_name: rm.data.grade, material_grade: rm.data.name };
        }
      }
    }

    if (!data) return none;
    return {
      density_g_cm3: parseFloat(data.density_g_cm3),
      material_name: data.material_name,
      material_grade: data.material_grade,
    };
  }

  async getBOMIdForItem(
    itemId: string,
    userId?: string,
    accessToken?: string,
  ): Promise<string> {
    this.logger.log(`Getting BOM ID for item: ${itemId}`);

    const client = this.databaseService.getUserClient(accessToken);

    const { data, error } = await client
      .from('bom_items')
      .select('bom_id')
      .eq('id', itemId)
      .single();

    if (error) {
      this.logger.error(`Error fetching BOM ID for item: ${error.message}`);
      throw new InternalServerErrorException(`Failed to fetch BOM ID: ${error.message}`);
    }

    if (!data) {
      throw new NotFoundException(`BOM item with ID ${itemId} not found`);
    }

    return data.bom_id;
  }

  async getProjectIdForBOM(
    bomId: string,
    userId?: string,
    accessToken?: string,
  ): Promise<string> {
    const client = this.databaseService.getUserClient(accessToken);

    const { data, error } = await client
      .from('boms')
      .select('project_id')
      .eq('id', bomId)
      .single();

    if (error) {
      this.logger.error(`Error fetching project ID for BOM: ${error.message}`);
      throw new InternalServerErrorException(`Failed to fetch project ID: ${error.message}`);
    }

    if (!data) {
      throw new NotFoundException(`BOM with ID ${bomId} not found`);
    }

    return data.project_id;
  }
}
