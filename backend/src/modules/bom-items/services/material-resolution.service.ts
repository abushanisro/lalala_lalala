import {
  closestStockPrice,
  machiningStockPriceForm,
  REFERENCE_STOCK_PRICE_LOCATION,
  STOCK_PRICE_FORMS,
  stockPriceOfForm,
  type StockPrice,
  type StockPriceForm,
  type StockPriceRow,
} from '../costing/machining/stock-price';
import {
  isFamilyOffered,
  isProcessGroupOffered,
  offeredCostedProcessGroups,
  parseOfferedProcessGroups,
  processGroupOfFamily,
  type OfferedProcessGroups,
} from '../costing/shared/core/offered-process-groups';
import type { MaterialClampProperties } from '../costing/plastic-molding/clamp-force';
import { CallerTtlCache } from '../../../common/cache/caller-ttl-cache';
import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import type { RateSnapshot } from '../../../common/exchange-rate/exchange-rate.service';
import {
  resolveUtsMpa,
  isSheetFormableMaterial,
} from '../costing/shared/core/default-rates.constants';
import { rawMaterialPricePerKg } from '../costing/shared/core/material-location-price';
import {
  ASSEMBLY_FAMILY,
  CAD_FAMILY_TO_PROCESS_GROUP,
  familiesOfProcessGroup,
  processOfFamily,
} from '../costing/shared/core/part-family-process-group';
import {
  isMaterialNamed,
  ownMaterialGroup,
  pricedGradeFor,
  type OwnMaterial,
  type PricedGrade,
  type ProcessMaterial,
} from '../costing/shared/core/process-materials';
import { isPlasticGrade } from '../costing/plastic-molding/process/process-tree';
import { isDiscouragedShapeForFamily } from '../../raw-materials/constants/material-shape-ranking';
import type { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import { BOMItemType } from '../dto/bom-items.dto';
import {
  rankMaterialMatches,
  pickUnambiguousBest,
  type RankedMaterial,
} from '../../raw-materials/material-search-ranking';
import { expandSearchTermSpellingVariants } from '../../raw-materials/material-search-spelling';
import { polymerNamesIn } from '../../raw-materials/material-polymer-symbols';
import { escapeLikePattern, ilikeContains } from '../../../common/db/postgrest-filter';

export interface MaterialSourceColumns {
  densityKgM3: 'density_kg_m3' | 'density' | null;
  utsMpa: 'uts_mpa' | 'ultimate_tensile_strength' | null;
  shearStrengthMpa: 'shear_strength_mpa' | 'shearing_strength' | null;
}

interface MatchedMaterialRow {
  id: string;
  material: string | null;
  materialGrade: string | null;
  materialGroup: string | null;
  materialType: string | null;
  materialClass: string | null;
  cutCode: number | null;
  stockForm: string | null;
  matlState: string | null;
  astmStandard: string | null;
  dinStandard: string | null;
  enStandard: string | null;
  jisStandard: string | null;
  hasCost: boolean;
  shape: string | null;
  locCost: number | null;
  indiaCost: number | null;
  densityKgM3: number | null;
  shearStrengthMpa: number | null;
  utsMpa: number | null;
  yieldStrengthMpa: number | null;
  sourceColumns: MaterialSourceColumns;
  meltingTempC: number | null;
  moldTempC: number | null;
  ejectDeflectionTempC: number | null;
  specificHeatMeltJgC: number | null;
  thermalConductivityMeltWMK: number | null;
  cureTimeMinFromMaterial: number | null;
  imInjectionPressureMaxMpa: number | null;
  imFlowLengthRatio: number | null;
  imReferenceMaterial: string | null;
  imDensityOfMeltKgM3: number | null;
}

export interface MaterialStrengths {
  utsMpa: number | null;
  utsSource: 'db' | 'family_default' | 'unavailable';
  shearStrengthMpa: number | null;
  yieldStrengthMpa: number | null;
  materialName: string | null;
}

function materialStrengthsFromRow(
  row:
    | Pick<
        MatchedMaterialRow,
        'utsMpa' | 'shearStrengthMpa' | 'yieldStrengthMpa' | 'materialGrade' | 'material'
      >
    | undefined,
  grade: string | null,
): MaterialStrengths {
  const positive = (v: number | null | undefined) => (v != null && v > 0 ? v : null);
  const dbUts = positive(row?.utsMpa);
  const familyUts = dbUts == null ? resolveUtsMpa(grade) : null;
  return {
    utsMpa: dbUts ?? familyUts,
    utsSource:
      dbUts != null ? 'db' : familyUts != null ? 'family_default' : 'unavailable',
    shearStrengthMpa: positive(row?.shearStrengthMpa),
    yieldStrengthMpa: positive(row?.yieldStrengthMpa),
    materialName: row ? (row.materialGrade ?? row.material) : null,
  };
}

export interface MoldingReference {
  materialName: string | null;
  meltingTempC: number | null;
  moldTempC: number | null;
  injectionPressureMaxMpa: number | null;
  flowLengthRatio: number | null;
}

interface MaterialMatch {
  row: MatchedMaterialRow | undefined;
  note: string | null;
  ambiguityNote: string | null;
  ambiguous?: MatchedMaterialRow[];
}

interface MaterialGroupRow {
  name: string | null;
  grade: string | null;
  material_type: string | null;
  density_kg_m3: number | string | null;
  density: number | string | null;
  stock_form: string | null;
  matl_state: string | null;
  melting_temp_c: number | string | null;
  mold_temp_c: number | string | null;
  cure_time_min?: number | string | null;
  im_injection_pressure_max_mpa?: number | string | null;
  im_flow_length_ratio?: number | string | null;
  im_density_of_melt_kg_m3?: number | string | null;
}

export const UNCOSTED_PROCESS_FAMILY = 'unknown';

const designationKey = (text: string): string => text.toUpperCase().replace(/[\s-]/g, '');

export function isDesignationOf(
  grade: string,
  materialName: string | null | undefined,
): boolean {
  const key = designationKey(grade);
  if (!key || !materialName) return false;
  return (
    designationKey(materialName) === key ||
    materialName.split(',').some((part) => designationKey(part) === key)
  );
}

@Injectable()
export class MaterialResolutionService {
  private materialCureTimeColumnAvailable: boolean | null = null;

  private readonly offered: OfferedProcessGroups = parseOfferedProcessGroups(
    process.env.PROCESS_GROUPS,
  );

  constructor(private readonly databaseService: DatabaseService) {
    if (this.offered !== null && offeredCostedProcessGroups(this.offered).length === 0) {
      throw new Error(
        `PROCESS_GROUPS names no process group that has a cost model (${[...this.offered].join(', ')}). Use names such as Machining or Forging.`,
      );
    }
  }

  private materialImColumnsAvailable: boolean | null = null;
  private async checkMaterialImColumnsAvailable(
    client: ReturnType<DatabaseService['getClient']>,
  ): Promise<boolean> {
    if (this.materialImColumnsAvailable != null) return this.materialImColumnsAvailable;
    const { error } = await client
      .from('raw_materials')
      .select('im_flow_length_ratio')
      .limit(1);
    this.materialImColumnsAvailable = !(
      error && /column|schema cache/i.test(error.message)
    );
    return this.materialImColumnsAvailable;
  }

  private readonly stockPrices = new CallerTtlCache(10 * 60_000, 200);
  private async loadStockPrices(
    accessToken: string,
    client: ReturnType<DatabaseService['getClient']>,
    location: string,
  ): Promise<StockPriceRow[]> {
    try {
      return await this.stockPrices.get(accessToken, location, async () => {
        const { data, error } = await client
          .from('material_stock_prices')
          .select(
            'raw_material_name, stock_form, location, price_per_kg, currency_code, source',
          )
          .eq('location', location)
          .not('raw_material_name', 'is', null);
        if (error) throw new Error(error.message);
        return (data ?? []) as StockPriceRow[];
      });
    } catch {
      return [];
    }
  }

  async cheapestStockOfType(
    accessToken: string,
    location: string,
    form: StockPriceForm,
    materialType: string,
  ): Promise<{
    material: string;
    densityKgM3: number;
    pricePerKgUsd: number;
    source: string;
  } | null> {
    const client = this.databaseService.getClient(accessToken);
    const rows = (await this.loadStockPrices(accessToken, client, location)).filter(
      (r) =>
        r.stock_form === form && r.currency_code === 'USD' && Number(r.price_per_kg) > 0,
    );
    const names = [
      ...new Set(rows.map((r) => r.raw_material_name).filter((n): n is string => !!n)),
    ];
    if (names.length === 0) return null;
    const { data, error } = await client
      .from('raw_materials')
      .select('grade, material_type, density_kg_m3, density')
      .in('grade', names)
      .order('material_group')
      .order('id');
    if (error) return null;
    interface Row {
      grade: string | null;
      material_type: string | null;
      density_kg_m3: unknown;
      density: unknown;
    }
    const density = new Map<string, number>();
    for (const r of (data as Row[] | null) ?? []) {
      const key = r.grade?.toLowerCase();
      const d =
        Number(r.density_kg_m3) > 0
          ? Number(r.density_kg_m3)
          : Number(r.density) > 0
            ? Number(r.density) * 1000
            : null;
      if (
        key &&
        d != null &&
        !density.has(key) &&
        r.material_type?.toLowerCase() === materialType.toLowerCase()
      )
        density.set(key, d);
    }
    let best: {
      material: string;
      densityKgM3: number;
      pricePerKgUsd: number;
      source: string;
    } | null = null;
    for (const r of [...rows].sort((x, y) =>
      String(x.raw_material_name).localeCompare(String(y.raw_material_name)),
    )) {
      const d = density.get(String(r.raw_material_name).toLowerCase());
      if (d == null) continue;
      const price = Number(r.price_per_kg);
      if (!best || price * d < best.pricePerKgUsd * best.densityKgM3) {
        best = {
          material: String(r.raw_material_name),
          densityKgM3: d,
          pricePerKgUsd: price,
          source: `Stock price of ${form.replace('_', ' ')} for ${location}: ${r.source}`,
        };
      }
    }
    return best;
  }

  private readonly stockPriceMaterials = new CallerTtlCache(10 * 60_000, 200);
  private async loadStockPriceMaterials(
    accessToken: string,
    client: ReturnType<DatabaseService['getClient']>,
    location: string,
    rows: readonly StockPriceRow[],
  ): Promise<Map<string, { materialType: string | null; densityKgM3: number | null }>> {
    const names = [
      ...new Set(rows.map((r) => r.raw_material_name).filter((n): n is string => !!n)),
    ];
    if (location === REFERENCE_STOCK_PRICE_LOCATION || names.length === 0)
      return new Map();
    try {
      return await this.stockPriceMaterials.get(accessToken, location, async () => {
        const out = new Map<
          string,
          { materialType: string | null; densityKgM3: number | null }
        >();
        const { data, error } = await client
          .from('raw_materials')
          .select(
            'grade, material_type, density_kg_m3, density, cost_india, material_group',
          )
          .in('grade', names)
          .order('material_group')
          .order('id');
        if (error) throw new Error(error.message);
        type Row = {
          grade: string | null;
          material_type: string | null;
          density_kg_m3: unknown;
          density: unknown;
          cost_india: unknown;
        };
        const general = (r: Row) => Number(r.cost_india) > 0;
        for (const r of ((data ?? []) as Row[]).sort(
          (a, b) => Number(general(b)) - Number(general(a)),
        )) {
          const key = r.grade?.toLowerCase();
          const density =
            Number(r.density_kg_m3) > 0
              ? Number(r.density_kg_m3)
              : Number(r.density) > 0
                ? Number(r.density) * 1000
                : null;
          if (!key || out.has(key) || density == null) continue;
          out.set(key, { materialType: r.material_type ?? null, densityKgM3: density });
        }
        return out;
      });
    } catch {
      return new Map();
    }
  }

  private async checkMaterialCureTimeColumnAvailable(
    client: ReturnType<DatabaseService['getClient']>,
  ): Promise<boolean> {
    if (this.materialCureTimeColumnAvailable != null)
      return this.materialCureTimeColumnAvailable;
    const { error } = await client.from('raw_materials').select('cure_time_min').limit(1);
    this.materialCureTimeColumnAvailable = !(
      error && /column|schema cache/i.test(error.message)
    );
    return this.materialCureTimeColumnAvailable;
  }

  resolveEffectiveFamily(input: {
    item: BOMItemResponseDto;
    fg: any;
    grade: string | null;
    sheetThicknessMm: number;
  }): {
    family: string;
    familySource: 'override' | 'process' | 'material' | 'geometry';
    warning: string | null;
  } {
    const resolved = this.familyOf(input);
    if (this.offered === null || resolved.family === UNCOSTED_PROCESS_FAMILY)
      return resolved;

    const { processGroup: chosenGroup } =
      resolved.familySource === 'process' ? (input.item.scenarioOverrides ?? {}) : {};
    const chosen =
      typeof chosenGroup === 'string' && chosenGroup.trim() !== ''
        ? chosenGroup.trim()
        : null;
    if (
      isFamilyOffered(resolved.family, this.offered) &&
      (chosen === null || isProcessGroupOffered(chosen, this.offered))
    )
      return resolved;

    const group = chosen ?? processGroupOfFamily(resolved.family) ?? resolved.family;
    const why = {
      override: 'its family override',
      process: 'its Process',
      material: 'its material',
      geometry: 'its shape',
    }[resolved.familySource];
    return {
      family: UNCOSTED_PROCESS_FAMILY,
      familySource: resolved.familySource,
      warning:
        `This part is a ${group} part by ${why}, and this installation does not cost ${group}, so it is not costed. ` +
        `If it is made another way, set its Process to one of: ${offeredCostedProcessGroups(this.offered).join(', ')}.`,
    };
  }

  costsProcessGroup(processGroup: string): boolean {
    return isProcessGroupOffered(processGroup, this.offered);
  }

  familyToPrice<Own extends { family: string; warning: string | null }>(
    forcedFamily: string | undefined,
    own: Own,
  ): Own {
    if (!forcedFamily) return own;
    if (isFamilyOffered(forcedFamily, this.offered))
      return { ...own, family: forcedFamily };
    const group = processGroupOfFamily(forcedFamily) ?? forcedFamily;
    return {
      ...own,
      family: UNCOSTED_PROCESS_FAMILY,
      warning:
        own.family === UNCOSTED_PROCESS_FAMILY && own.warning
          ? own.warning
          : `This installation does not cost ${group}, so this part is not costed as it. It costs: ${offeredCostedProcessGroups(this.offered).join(', ')}.`,
    };
  }

  private familyOf(
    input: Parameters<MaterialResolutionService['resolveEffectiveFamily']>[0],
  ): ReturnType<MaterialResolutionService['resolveEffectiveFamily']> {
    const override = (input.item.manufacturingFamilyOverride ?? '').trim();
    if (override) return { family: override, familySource: 'override', warning: null };

    const geoFamily: string =
      input.fg?.classification?.family ??
      input.item.familyClassification ??
      (!input.item.file3dPath && input.sheetThicknessMm > 0 ? 'sheet_metal' : 'unknown');

    const chosenGroup = input.item.scenarioOverrides?.['processGroup'];
    if (typeof chosenGroup === 'string' && chosenGroup.trim() !== '') {
      const chosenFamilies = familiesOfProcessGroup(chosenGroup);
      if (chosenFamilies.length === 0) {
        return {
          family: UNCOSTED_PROCESS_FAMILY,
          familySource: 'process',
          warning: `The Process "${chosenGroup}" has no cost model yet, so this part is not costed. Set its Process to one that has: ${offeredCostedProcessGroups(this.offered).join(', ')}.`,
        };
      }
      const family = chosenFamilies.includes(geoFamily) ? geoFamily : chosenFamilies[0];
      return { family, familySource: 'process', warning: null };
    }

    if (
      input.item.itemType === BOMItemType.ASSEMBLY ||
      input.item.itemType === BOMItemType.SUB_ASSEMBLY
    ) {
      return { family: ASSEMBLY_FAMILY, familySource: 'process', warning: null };
    }

    if (isPlasticGrade(input.grade) && geoFamily !== 'plastic_molded') {
      return {
        family: 'plastic_molded',
        familySource: 'material',
        warning:
          `Material "${input.grade}" is a thermoplastic — routed to injection molding ` +
          `(geometry classifier suggested ${geoFamily.replace(/_/g, ' ')}). ` +
          'Set a manufacturing-family override on the item to force a machining route instead.',
      };
    }

    if (geoFamily === 'sheet_metal' && !isSheetFormableMaterial(input.grade)) {
      return {
        family: 'milled',
        familySource: 'material',
        warning:
          `${input.grade} is not sheet-formable (cast alloy) — geometry looks like flat sheet ` +
          'but the part is costed as a machined plate; verify the intended process',
      };
    }

    return { family: geoFamily, familySource: 'geometry', warning: null };
  }

  private async materialGroupsForFamily(
    client: ReturnType<DatabaseService['getClient']>,
    family: string,
  ): Promise<Set<string>> {
    const processGroup = CAD_FAMILY_TO_PROCESS_GROUP[family];
    if (!processGroup) return new Set();
    const { data, error } = await client
      .from('process_material_groups')
      .select('material_group')
      .eq('process_group', processGroup);
    if (error)
      throw new Error(
        `Failed to read process material groups for ${processGroup}: ${error.message}`,
      );
    return new Set((data ?? []).map((r: { material_group: string }) => r.material_group));
  }

  private async matchBestRawMaterialRow(
    client: ReturnType<DatabaseService['getClient']>,
    grade: string,
    family: string,
    materialCol: string,
  ): Promise<MaterialMatch> {
    const cureTimeColumnAvailable =
      await this.checkMaterialCureTimeColumnAvailable(client);
    const imColumnsAvailable = await this.checkMaterialImColumnsAvailable(client);
    const g = grade.trim();
    const selectCols =
      `${materialCol}, id, grade, material_group, material_type, astm_standard, din_standard, en_standard, jis_standard, cost_india, cost, density, density_kg_m3, shape, name, shearing_strength, ultimate_tensile_strength, shear_strength_mpa, uts_mpa, yield_strength_mpa, yield_tensile_strength, melting_temp_c, mold_temp_c, specific_heat_melt, thermal_conductivity_melt, eject_deflection_temp_c, stock_form, matl_state, material_class, cut_code` +
      (cureTimeColumnAvailable ? `, cure_time_min` : '') +
      (imColumnsAvailable
        ? `, im_injection_pressure_max_mpa, im_flow_length_ratio, im_density_of_melt_kg_m3, im_reference_material`
        : '');

    let data: unknown[] | null = null;
    let stage: 'alias' | 'exact' | 'ranked' = 'ranked';
    const aliasNormalized = g.toUpperCase().replace(/[\s-]/g, '');
    if (aliasNormalized) {
      const { data: aliasRow } = await client
        .from('material_aliases')
        .select('raw_material_id')
        .eq('alias_normalized', aliasNormalized)
        .maybeSingle();
      if (aliasRow?.raw_material_id) {
        ({ data } = await client
          .from('raw_materials')
          .select(selectCols)
          .eq('id', aliasRow.raw_material_id)
          .limit(1));
        if (data?.length) stage = 'alias';
      }
    }

    const exactPattern = escapeLikePattern(g);
    if (!data?.length) {
      const [byGrade, byName] = await Promise.all([
        client
          .from('raw_materials')
          .select(selectCols)
          .ilike('grade', exactPattern)
          .order('id')
          .limit(100),
        client
          .from('raw_materials')
          .select(selectCols)
          .ilike('name', exactPattern)
          .order('id')
          .limit(100),
      ]);
      const seen = new Set<string>();
      data = [...(byGrade.data ?? []), ...(byName.data ?? [])].filter((r) => {
        const id = (r as unknown as { id: string }).id;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      if (data.length) stage = 'exact';
    }
    if (!data?.length) {
      const words = g.split(/[\s-]+/).filter(Boolean);
      if (words.length > 1 && /\d/.test(g)) {
        const inOrder = `%${words.map(escapeLikePattern).join('%')}%`;
        const [byGrade, byName] = await Promise.all([
          client
            .from('raw_materials')
            .select(selectCols)
            .ilike('grade', inOrder)
            .order('id')
            .limit(200),
          client
            .from('raw_materials')
            .select(selectCols)
            .ilike('name', inOrder)
            .order('id')
            .limit(200),
        ]);
        const seen = new Set<string>();
        data = [...(byGrade.data ?? []), ...(byName.data ?? [])].filter((r) => {
          const row = r as unknown as {
            id: string;
            grade?: string | null;
            name?: string | null;
          };
          if (
            seen.has(row.id) ||
            !(isDesignationOf(g, row.grade) || isDesignationOf(g, row.name))
          )
            return false;
          seen.add(row.id);
          return true;
        });
        if (data.length) stage = 'exact';
      }
    }
    if (stage === 'exact' && data && data.length > 1) {
      const familyGroups = await this.materialGroupsForFamily(client, family);
      const rows = data as Array<{
        material_group?: string | null;
        grade?: string | null;
      }>;
      const inFamily = rows.filter(
        (r) => r.material_group != null && familyGroups.has(r.material_group),
      );
      const byGradeOnly = rows.filter(
        (r) => (r.grade ?? '').toLowerCase() === g.toLowerCase(),
      );
      if (inFamily.length > 0) data = inFamily;
      else if (byGradeOnly.length > 0) data = byGradeOnly;
    }

    if (!data?.length) {
      const tokens = g
        .split(/[\s\-\/]+/)
        .map((t) => t.replace(/[(),]/g, ''))
        .filter((t) => t.length >= 3 || polymerNamesIn(t).length > 0);
      const terms = tokens.length > 1 ? tokens : [g.replace(/[(),]/g, '')];
      const orClause = [
        ...terms.filter((t) => t.length >= 3 || terms.length === 1),
        ...polymerNamesIn(g),
      ]
        .flatMap((t) => expandSearchTermSpellingVariants(t))
        .flatMap((v) => {
          const pattern = ilikeContains(v);
          return [
            'name',
            'grade',
            'astm_standard',
            'din_standard',
            'en_standard',
            'jis_standard',
          ].map((col) => `${col}.ilike.${pattern}`);
        })
        .join(',');
      ({ data } = await client
        .from('raw_materials')
        .select(selectCols)
        .or(orClause)
        .order('grade', { ascending: true })
        .limit(300));
    }

    const rows: MatchedMaterialRow[] = (
      (data ?? []) as unknown as Array<Record<string, unknown>>
    ).map((row) => {
      const locCost = row[materialCol] as number | null;
      const indiaCost = (row.cost_india ?? row.cost) as number | null;
      const densityGCm3 = row.density as number | null;
      const densityKgM3 =
        (row.density_kg_m3 as number | null) ??
        (densityGCm3 != null ? densityGCm3 * 1000 : null);
      const shearStrengthMpa =
        (row.shear_strength_mpa as number | null) ??
        (row.shearing_strength as number | null);
      const utsMpa =
        (row.uts_mpa as number | null) ??
        (row.ultimate_tensile_strength as number | null);
      const yieldStrengthMpa =
        (row.yield_strength_mpa as number | null) ??
        (row.yield_tensile_strength as number | null);
      const meltingTempC = (row.melting_temp_c as number | null) ?? null;
      const moldTempC = (row.mold_temp_c as number | null) ?? null;
      const ejectDeflectionTempC = (row.eject_deflection_temp_c as number | null) ?? null;
      const specificHeatMeltJgC = (row.specific_heat_melt as number | null) ?? null;
      const thermalConductivityMeltWMK =
        (row.thermal_conductivity_melt as number | null) ?? null;
      const cureTimeMinFromMaterial = (row.cure_time_min as number | null) ?? null;
      const numOrNull = (v: unknown) => (v == null ? null : Number(v));
      const sourceColumns: MaterialSourceColumns = {
        densityKgM3:
          row.density_kg_m3 != null
            ? 'density_kg_m3'
            : densityGCm3 != null
              ? 'density'
              : null,
        utsMpa:
          row.uts_mpa != null
            ? 'uts_mpa'
            : row.ultimate_tensile_strength != null
              ? 'ultimate_tensile_strength'
              : null,
        shearStrengthMpa:
          row.shear_strength_mpa != null
            ? 'shear_strength_mpa'
            : row.shearing_strength != null
              ? 'shearing_strength'
              : null,
      };
      return {
        id: row.id as string,
        sourceColumns,
        material: (row.grade as string | null) ?? null,
        materialGrade: (row.name as string | null) ?? null,
        materialGroup: (row.material_group as string | null) ?? null,
        materialType: (row.material_type as string | null) ?? null,
        materialClass:
          typeof row.material_class === 'string' && row.material_class.trim()
            ? row.material_class.trim()
            : null,
        cutCode:
          row.cut_code != null && Number.isFinite(Number(row.cut_code))
            ? Number(row.cut_code)
            : null,
        stockForm: (row.stock_form as string | null) ?? null,
        matlState: (row.matl_state as string | null) ?? null,
        astmStandard: (row.astm_standard as string | null) ?? null,
        dinStandard: (row.din_standard as string | null) ?? null,
        enStandard: (row.en_standard as string | null) ?? null,
        jisStandard: (row.jis_standard as string | null) ?? null,
        hasCost: (locCost != null && locCost > 0) || (indiaCost != null && indiaCost > 0),
        shape: (row.shape as string | null) ?? null,
        locCost,
        indiaCost,
        densityKgM3,
        shearStrengthMpa,
        utsMpa,
        yieldStrengthMpa,
        meltingTempC,
        moldTempC,
        ejectDeflectionTempC,
        specificHeatMeltJgC,
        thermalConductivityMeltWMK,
        cureTimeMinFromMaterial,
        imInjectionPressureMaxMpa: numOrNull(row.im_injection_pressure_max_mpa),
        imFlowLengthRatio: numOrNull(row.im_flow_length_ratio),
        imReferenceMaterial: (row.im_reference_material as string | null) ?? null,
        imDensityOfMeltKgM3: numOrNull(row.im_density_of_melt_kg_m3),
      };
    });

    const withDensity = rows.filter((r) => r.densityKgM3 != null && r.densityKgM3 > 0);
    const ranked = rankMaterialMatches(g, withDensity, {
      family,
      aliasRowIds: stage === 'alias' ? new Set(withDensity.map((r) => r.id)) : undefined,
    });
    const pick = pickUnambiguousBest(ranked);
    const fmt = (r: RankedMaterial<MatchedMaterialRow>) =>
      `"${r.row.material ?? r.row.materialGrade}" (${Math.round(r.row.densityKgM3 as number)} kg/m³)`;

    if (!pick.best && stage === 'ranked' && pick.ambiguous.length > 1) {
      return {
        row: undefined,
        note: null,
        ambiguityNote:
          `Material "${g}" is ambiguous — it matches ${pick.ambiguous.length} equally specific grades with different densities ` +
          `(${pick.ambiguous.slice(0, 4).map(fmt).join(', ')}${pick.ambiguous.length > 4 ? ', …' : ''}). ` +
          `Select a specific grade; no weight or cost is assumed.`,
        ambiguous: pick.ambiguous.map((r) => r.row),
      };
    }
    const best = pick.best ?? ranked[0];
    if (!best) return { row: undefined, note: null, ambiguityNote: null };

    let note: string | null = null;
    if (stage === 'ranked') {
      note =
        `Material "${g}" is not an exact grade name — matched ${fmt(best)} by ${best.reason}.` +
        (pick.divergentAlternatives.length > 0
          ? ` Other candidates differ: ${pick.divergentAlternatives.map(fmt).join(', ')}. Enter the full grade name to choose explicitly.`
          : '');
    } else if (pick.divergentAlternatives.length > 0) {
      note =
        `Material "${g}" matches more than one raw_materials row with different densities — using ${fmt(best)}; ` +
        `others: ${pick.divergentAlternatives.map(fmt).join(', ')}.`;
    }
    return { row: best.row, note, ambiguityNote: null };
  }

  async gradeForProcess(
    accessToken: string,
    grade: string,
    family: string,
    processGroup?: string | null,
  ): Promise<PricedGrade> {
    const group = ownMaterialGroup(family, processGroup);
    if (!group) return { grade, note: null };
    const client = this.databaseService.getClient(accessToken);
    const cureTime = (await this.checkMaterialCureTimeColumnAvailable(client))
      ? ', cure_time_min'
      : '';
    const injection = (await this.checkMaterialImColumnsAvailable(client))
      ? ', im_injection_pressure_max_mpa, im_flow_length_ratio, im_density_of_melt_kg_m3'
      : '';
    const selectCols = `name, grade, material_type, density_kg_m3, density, stock_form, matl_state, melting_temp_c, mold_temp_c${cureTime}${injection}`;
    const { data, error } = await client
      .from('raw_materials')
      .select(selectCols)
      .eq('material_group', group)
      .order('name');
    if (error) throw new Error(`Failed to read the ${group} materials: ${error.message}`);
    const rows = data as unknown as MaterialGroupRow[];
    const num = (v: number | string | null | undefined) => (v == null ? null : Number(v));
    const materials: ProcessMaterial[] = rows.map((r) => ({
      name: r.name ?? r.grade ?? '',
      grade: r.grade,
      materialType: r.material_type,
      densityKgM3:
        r.density_kg_m3 != null
          ? Number(r.density_kg_m3)
          : r.density != null
            ? Number(r.density) * 1000
            : null,
      molding: {
        stockForm: r.stock_form,
        matlState: r.matl_state,
        injectionPressureMaxMpa: num(r.im_injection_pressure_max_mpa),
        flowLengthRatio: num(r.im_flow_length_ratio),
        meltingTempC: num(r.melting_temp_c),
        moldTempC: num(r.mold_temp_c),
        densityOfMeltKgM3: num(r.im_density_of_melt_kg_m3),
        cureTimeMin: num(r.cure_time_min),
      },
    }));
    if (materials.some((m) => isMaterialNamed(m, grade))) return { grade, note: null };
    const match = await this.matchBestRawMaterialRow(
      client,
      grade.trim(),
      family,
      'cost',
    );
    const own: OwnMaterial[] = (match.row ? [match.row] : (match.ambiguous ?? [])).map(
      (row) => ({
        name: row.materialGrade,
        grade: row.material,
        materialGroup: row.materialGroup,
        materialType: row.materialType,
        densityKgM3: row.densityKgM3,
      }),
    );
    const processLabel =
      processGroup && group !== ownMaterialGroup(family, null)
        ? processGroup
        : (processOfFamily(family) ?? group);
    return pricedGradeFor({ family, processGroup, processLabel, grade, own, materials });
  }

  async resolveCutCode(
    accessToken: string,
    grade: string,
    family: string = 'unknown',
  ): Promise<{
    cutCode: number | null;
    materialName: string | null;
    materialGroup: string | null;
    materialType: string | null;
    materialClass: string | null;
    hardness: number | null;
    hardnessSystem: string | null;
  }> {
    const none = {
      cutCode: null,
      materialName: null,
      materialGroup: null,
      materialType: null,
      materialClass: null,
      hardness: null,
      hardnessSystem: null,
    };
    const g = grade?.trim();
    if (!g) return none;
    const client = this.databaseService.getClient(accessToken);
    const { row } = await this.matchBestRawMaterialRow(client, g, family, 'cost');
    if (!row) return none;
    const { data } = await client
      .from('raw_materials')
      .select('cut_code, material_class, hardness, hardness_system')
      .eq('id', row.id)
      .maybeSingle();
    const code = data?.cut_code != null ? Number(data.cut_code) : NaN;
    const materialClass =
      typeof data?.material_class === 'string' && data.material_class.trim()
        ? data.material_class.trim()
        : null;
    const hardness = data?.hardness != null ? Number(data.hardness) : NaN;
    const hardnessSystem =
      typeof data?.hardness_system === 'string' && data.hardness_system.trim()
        ? data.hardness_system.trim()
        : null;
    return {
      cutCode: Number.isFinite(code) ? code : null,
      materialName: row.materialGrade ?? row.material,
      materialGroup: row.materialGroup,
      materialType: row.materialType,
      materialClass,
      hardness: Number.isFinite(hardness) ? hardness : null,
      hardnessSystem,
    };
  }

  async resolveMaterialStrengths(
    accessToken: string,
    grade: string | null,
    family: string,
  ): Promise<MaterialStrengths> {
    const g = grade?.trim();
    if (!g) return materialStrengthsFromRow(undefined, null);
    const client = this.databaseService.getClient(accessToken);
    const { row } = await this.matchBestRawMaterialRow(client, g, family, 'cost');
    return materialStrengthsFromRow(row, g);
  }

  async resolveMoldingReference(
    accessToken: string,
    grade: string | null | undefined,
    family: string,
  ): Promise<MoldingReference> {
    const none: MoldingReference = {
      materialName: null,
      meltingTempC: null,
      moldTempC: null,
      injectionPressureMaxMpa: null,
      flowLengthRatio: null,
    };
    const g = grade?.trim();
    if (!g) return none;
    const client = this.databaseService.getClient(accessToken);
    const { row } = await this.matchBestRawMaterialRow(client, g, family, 'cost');
    if (!row) return none;
    return {
      materialName: row.materialGrade ?? row.material ?? null,
      meltingTempC: row.meltingTempC,
      moldTempC: row.moldTempC,
      injectionPressureMaxMpa: row.imInjectionPressureMaxMpa,
      flowLengthRatio: row.imFlowLengthRatio,
    };
  }

  async resolveDensityKgM3(
    accessToken: string,
    grade: string,
    family: string = 'unknown',
  ): Promise<number | null> {
    const g = grade?.trim();
    if (!g) return null;
    try {
      const client = this.databaseService.getClient(accessToken);
      const { row } = await this.matchBestRawMaterialRow(client, g, family, 'cost');
      return row?.densityKgM3 ?? null;
    } catch {
      return null;
    }
  }

  async resolveMaterialForFamily(input: {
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
  }): Promise<{
    materialCostPerKg: number;
    materialDensityKgM3: number;
    materialSource: 'db' | 'default';
    stockFormPricesPerKg: Partial<Record<StockPriceForm, number>>;
    stockFormPriceBorrowedFrom: Partial<Record<StockPriceForm, string>>;
    utsMpa: number | null;
    shearStrengthMpa: number | null;
    utsSource: 'db' | 'family_default' | 'unavailable';
    meltingTempC: number | null;
    moldTempC: number | null;
    ejectionTempC: number | null;
    specificHeatMeltJgC: number | null;
    thermalConductivityMeltWMK: number | null;
    densityOfMeltKgM3: number | null;
    thermalSource: 'db' | 'unavailable';
    cureTimeMinFromMaterial: number | null;
    cureTimeSource: 'db' | 'unavailable' | 'column_not_migrated';
    materialType: string | null;
    materialClass: string | null;
    cutCode: number | null;
    stockForm: string | null;
    matlState: string | null;
    clampProperties: MaterialClampProperties;
    materialRecord: { id: string; name: string; columns: MaterialSourceColumns } | null;
  }> {
    const {
      accessToken,
      grade,
      family,
      materialCol,
      rates,
      locCurrencyCode,
      location,
      warnings,
      stockForm,
    } = input;
    const priceForm = input.stockPriceForm ?? machiningStockPriceForm(family, stockForm);

    let ambiguityNote: string | null = null;
    if (grade) {
      try {
        const client = this.databaseService.getClient(accessToken);
        const match = await this.matchBestRawMaterialRow(
          client,
          grade,
          family,
          materialCol,
        );
        const best = match.row;
        ambiguityNote = match.ambiguityNote;
        if (best && match.note) warnings.push(match.note);
        const cureTimeColumnAvailable =
          await this.checkMaterialCureTimeColumnAvailable(client);

        if (best) {
          if (isDiscouragedShapeForFamily(best.shape, family)) {
            warnings.push(
              `Material priced from "${best.shape}" stock — no ${family.replace(/_/g, ' ')}-appropriate product form found for "${grade}" in raw materials. Verify the cost/kg before quoting.`,
            );
          }
          const hasCost =
            (best.locCost != null && best.locCost > 0) ||
            (best.indiaCost != null && best.indiaCost > 0);
          if (!hasCost) {
            warnings.push(
              `Material "${grade}" found in raw_materials with verified density, but no verified cost ` +
                `(pending review) — weight/tonnage use its real density; material cost shows as $0 until a cost is added.`,
            );
          }
          const strengths = materialStrengthsFromRow(best, grade);
          const hasUts = strengths.utsSource === 'db';
          const hasShear = strengths.shearStrengthMpa != null;
          const familyUts =
            strengths.utsSource === 'family_default' ? strengths.utsMpa : null;
          if (family === 'sheet_metal') {
            if (!hasUts) {
              warnings.push(
                familyUts != null
                  ? `Material "${grade}" found in raw_materials, but no verified UTS — using the approved ${grade} family UTS (${familyUts} MPa) for press-brake tonnage.`
                  : `Material "${grade}" found in raw_materials, but no verified UTS, and the grade matches no approved material family either — press-brake tonnage and UTS-dependent DFM checks are skipped until a verified value is added.`,
              );
            }
            if (!hasShear) {
              warnings.push(
                `Material "${grade}" has no verified shear strength in raw_materials, and shear strength has no approved-family table — turret-punch tonnage checks are skipped until a verified value is added.`,
              );
            }
          }
          const hasThermal = best.meltingTempC != null && best.moldTempC != null;
          const locationStockPrices = await this.loadStockPrices(
            accessToken,
            client,
            location,
          );
          const own = {
            name: best.materialGrade,
            grade: best.material,
            materialGroup: best.materialGroup,
            materialType: best.materialType,
            densityKgM3: best.densityKgM3,
          };
          const properties = await this.loadStockPriceMaterials(
            accessToken,
            client,
            location,
            locationStockPrices,
          );
          const hasOwnLocationPrice =
            rawMaterialPricePerKg(best.locCost, locCurrencyCode, rates) != null ||
            rawMaterialPricePerKg(best.indiaCost, locCurrencyCode, rates) != null;
          const stockPriceIn = (form: StockPriceForm | null): StockPrice | null =>
            stockPriceOfForm(locationStockPrices, best.material, form, location) ??
            (hasOwnLocationPrice
              ? null
              : closestStockPrice(locationStockPrices, own, form, location, properties));
          const stock = stockPriceIn(priceForm);
          if (stock?.borrowed) {
            warnings.push(
              `No ${stock.form.replace('_', ' ')} stock price on file for "${best.material ?? grade}" in ${location}: priced as "${stock.borrowed.from}", ` +
                `its closest material priced there (${stock.borrowed.by}): ${stock.pricePerKg} ${stock.currencyCode}/kg (${stock.source}).`,
            );
          } else if (stock) {
            warnings.push(
              `Material priced on ${stock.form.replace('_', ' ')} stock for ${location}: ${stock.pricePerKg} ${stock.currencyCode}/kg (${stock.source}).`,
            );
          } else if (priceForm && locationStockPrices.length > 0) {
            warnings.push(
              `No ${priceForm.replace('_', ' ')} stock price on file for "${best.material ?? grade}" in ${location}; priced from raw_materials.`,
            );
          }
          const priceOf = (s: StockPrice | null) =>
            s
              ? s.pricePerKg * rates.convertStrict(s.currencyCode, locCurrencyCode)
              : (rawMaterialPricePerKg(best.locCost, locCurrencyCode, rates) ??
                rawMaterialPricePerKg(best.indiaCost, locCurrencyCode, rates) ??
                0);
          return {
            materialCostPerKg: priceOf(stock),
            stockFormPricesPerKg: Object.fromEntries(
              STOCK_PRICE_FORMS.map((f) => [f, priceOf(stockPriceIn(f))]),
            ),
            stockFormPriceBorrowedFrom: Object.fromEntries(
              STOCK_PRICE_FORMS.flatMap((f) => {
                const from = stockPriceIn(f)?.borrowed?.from;
                return from ? [[f, from]] : [];
              }),
            ),
            materialDensityKgM3: best.densityKgM3 as number,
            materialSource: 'db',
            utsMpa: strengths.utsMpa,
            shearStrengthMpa: strengths.shearStrengthMpa,
            utsSource: strengths.utsSource,
            meltingTempC: best.meltingTempC,
            moldTempC: best.moldTempC,
            ejectionTempC: best.ejectDeflectionTempC,
            specificHeatMeltJgC: best.specificHeatMeltJgC,
            thermalConductivityMeltWMK: best.thermalConductivityMeltWMK,
            densityOfMeltKgM3: best.imDensityOfMeltKgM3,
            thermalSource: hasThermal ? 'db' : 'unavailable',
            cureTimeMinFromMaterial: best.cureTimeMinFromMaterial,
            cureTimeSource:
              best.cureTimeMinFromMaterial != null
                ? 'db'
                : cureTimeColumnAvailable
                  ? 'unavailable'
                  : 'column_not_migrated',
            materialType: best.materialType,
            materialClass: best.materialClass,
            cutCode: best.cutCode,
            stockForm: best.stockForm,
            matlState: best.matlState,
            clampProperties: {
              injectionPressureMaxMpa: best.imInjectionPressureMaxMpa,
              flowLengthRatio: best.imFlowLengthRatio,
              referenceMaterial: best.imReferenceMaterial,
            },
            materialRecord: {
              id: best.id,
              name: best.materialGrade ?? best.material ?? grade,
              columns: best.sourceColumns,
            },
          };
        }
      } catch {
        // fall through to named defaults below
      }
    }

    const notFoundFamilyUts = resolveUtsMpa(grade);
    warnings.push(
      (ambiguityNote
        ? `${ambiguityNote} Material cost and weight are $0/0kg. `
        : `Material "${grade ?? 'unknown'}" not found in raw_materials database — material cost and weight are $0/0kg. `) +
        (notFoundFamilyUts != null
          ? `Press-brake tonnage uses the approved ${grade} family UTS (${notFoundFamilyUts} MPa); shear strength has no approved-family table, so it is unavailable and turret-punch tonnage checks are skipped. `
          : `The grade also matches no approved material family, so press-brake tonnage, turret-punch tonnage, and UTS-dependent DFM checks are all skipped. `) +
        `Add the material to the raw materials table to quote accurately.`,
    );
    return {
      materialCostPerKg: 0,
      stockFormPricesPerKg: {},
      stockFormPriceBorrowedFrom: {},
      materialDensityKgM3: 0,
      materialSource: 'default',
      utsMpa: notFoundFamilyUts,
      shearStrengthMpa: null,
      utsSource: notFoundFamilyUts != null ? 'family_default' : 'unavailable',
      meltingTempC: null,
      moldTempC: null,
      ejectionTempC: null,
      specificHeatMeltJgC: null,
      thermalConductivityMeltWMK: null,
      densityOfMeltKgM3: null,
      thermalSource: 'unavailable',
      cureTimeMinFromMaterial: null,
      cureTimeSource: 'unavailable',
      materialType: null,
      materialClass: null,
      cutCode: null,
      stockForm: null,
      matlState: null,
      clampProperties: {
        injectionPressureMaxMpa: null,
        flowLengthRatio: null,
        referenceMaterial: null,
      },
      materialRecord: null,
    };
  }
}
