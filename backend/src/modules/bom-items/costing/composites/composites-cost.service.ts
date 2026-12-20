import { Injectable } from '@nestjs/common';

import { electricityUsd, loadLocationElectricity } from '../shared/location-electricity';
import { DatabaseService } from '../../../../common/database/database.service';
import type { DbClient } from '../../../../common/db/postgrest-client';
import {
  escapeLikePattern,
  quoteFilterValue,
} from '../../../../common/db/postgrest-filter';
import { CalculatorCatalogService } from '../../services/calculator-catalog.service';
import type { CamTime } from '../cam/cam-time';
import type { CostContext } from '../casting/casting-finishing';
import { lineToLocal } from '../casting/sand/sand-cost';
import { SandMachineService } from '../casting/sand/sand-machine.service';
import type { SandReference } from '../casting/sand/sand-reference';
import { readStagedReference } from '../casting/sand/sand-reference.service';
import { loadCompositesCalculatorSpec } from './calculators/composites-calculator-spec';
import {
  bagConsumablePrices,
  buildCompositesRoutes,
  layupToolMaterialOf,
  chooseCompositesRoute,
  COMPOSITES_PROCESS_GROUP,
  COMPOSITES_ROUTE_CLASSES,
  COMPOSITES_ROUTES,
  COMPOSITES_CLASS,
  TRIM_EDGE_FEATURE,
  type CompositeRouterGeometry,
  type CompositeMaterial,
  type CompositePart,
  type CompositesRoute,
  type CompositesRouteGap,
  type CompositesRouteKey,
  type LaminateLevel,
} from './composites-route';

const SOURCE_VERSION = '2026-Composites';
const NUMBER_KEYS = [
  'cured_thickness',
  'areal_weight',
  'material_utilization',
  'material_width',
  'cure_hold_temperature',
  'cure_dwell_time',
  'cure_temperature_ramp_up_rate',
  'cure_temperature_ramp_down_rate',
  'deformation_average_angle',
  'deformation_warning_angle',
  'deformation_limit_angle',
  'fibre_density',
  'viscosity_mpas',
] as const;
const TEXT_KEYS = [
  'material_form',
  'can_hlu',
  'can_atl',
  'can_afp',
  'resin_use',
] as const;

export const COMPOSITES_ROUTE_KEY = 'compositesRoute';
export const COMPOSITES_PLY_COUNT_KEY = 'compositesPlyCount';
export const COMPOSITES_CORE_KEY = 'compositesCore';
export const COMPOSITES_CORE_MATERIAL_KEY = 'compositesCoreMaterial';
export const COMPOSITES_TOOL_MATERIAL_KEY = 'compositesToolMaterial';

const num = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const positive = (v: unknown): number | null => {
  const n = num(v);
  return n != null && n > 0 ? n : null;
};

export interface CompositeLaminateSummary {
  toolAreaMm2?: number | null;
  bagAreaMm2?: number | null;
  outerAreaMm2?: number | null;
  trimLengthMm?: number | null;
  openingsAreaMm2?: number | null;
  footprintMm?: number[] | null;
  heightMm?: number | null;
  curvaturePerM?: number | null;
  holes?:
    | {
        featureId?: string;
        diameterMm: number;
        depthMm: number;
        faceIds?: number[];
      }[]
    | null;
  cutouts?:
    | {
        featureId?: string;
        areaMm2: number;
        perimeterMm: number;
        faceIds?: number[];
      }[]
    | null;
  router?: CompositeRouterGeometry | null;
  levels?: Array<{
    thicknessMm: number;
    regionAreaMm2: number;
    regionPerimeterMm: number;
    faceIds?: number[];
  }> | null;
  form?: string | null;
  stack?: {
    heightMm?: number | null;
    stockVolumeMm3?: number | null;
    removedVolumeMm3?: number | null;
  } | null;
}

type Raw = Record<string, unknown>;
const rec = (v: unknown): Raw | null =>
  v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : null;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);

interface MaterialRow {
  id: string;
  name: string | null;
  grade: string | null;
  material_type: string | null;
  cost_usa: number | string | null;
  cost_units: string | null;
  base_cost_per_unit_usd?: number | string | null;
  cost_india?: number | string | null;
  density_kg_m3?: number | string | null;
}

interface PropertyRow {
  raw_material_id: string;
  property_key: string;
  value_num: number | string | null;
  value_text: string | null;
}

export function compositeMaterialOf(
  row: MaterialRow,
  props: readonly Omit<PropertyRow, 'raw_material_id'>[],
  location = 'USA',
): CompositeMaterial {
  const numbers: Record<string, number | null> = Object.fromEntries(
    props.map((p) => [p.property_key, num(p.value_num)]),
  );
  const texts: Record<string, string | null> = Object.fromEntries(
    props.map((p) => [p.property_key, p.value_text]),
  );
  const arealKgM2 = (numbers.areal_weight ?? 0) / 1000;
  const india = location === 'India' ? positive(row.cost_india) : null;
  const perKg = india ?? num(row.cost_usa);
  const perM2 = /sq\.?\s*m/i.test(row.cost_units ?? '')
    ? india != null && arealKgM2 > 0
      ? india * arealKgM2
      : (positive(row.base_cost_per_unit_usd) ??
        (perKg != null && arealKgM2 > 0 ? perKg * arealKgM2 : null))
    : null;
  const form = texts.material_form;
  const yes = (v: string | null | undefined) => (v ?? '').trim().toLowerCase() === 'true';
  return {
    id: row.id,
    name: row.name ?? row.grade ?? '',
    materialType: row.material_type,
    form:
      form === 'Ply' || form === 'Core' || form === 'Fabric' || form === 'Resin'
        ? form
        : null,
    resinUse: texts.resin_use ?? null,
    can: { hlu: yes(texts.can_hlu), atl: yes(texts.can_atl), afp: yes(texts.can_afp) },
    columns: {
      cost_per_m2: perM2,
      cost_per_kg: perKg,
      density_kg_m3: positive(row.density_kg_m3),
      ...Object.fromEntries(NUMBER_KEYS.map((k) => [k, numbers[k] ?? null])),
    },
  };
}

export function compositeLaminateOf(features: unknown): Raw | null {
  const f = rec(features);
  if (!f?.extraction_version) return null;
  const surfaces = rec(f.surfaces);
  const outline = rec(f.outline);
  const stack = rec(f.stack);
  return {
    extractionVersion: f.extraction_version,
    form: f.form ?? null,
    stack: stack
      ? {
          heightMm: stack.height_mm ?? null,
          stockVolumeMm3: stack.stock_volume_mm3 ?? null,
          partVolumeMm3: stack.part_volume_mm3 ?? null,
          removedVolumeMm3: stack.removed_volume_mm3 ?? null,
        }
      : null,
    layupDirection: rec(f.layup_direction)?.vector ?? null,
    toolAreaMm2: surfaces?.tool_area_mm2 ?? null,
    bagAreaMm2: surfaces?.bag_area_mm2 ?? null,
    outerAreaMm2: outline?.outer_area_mm2 ?? null,
    trimLengthMm: outline?.trim_length_mm ?? null,
    openingsAreaMm2: list(outline?.openings).reduce<number>(
      (sum, o) => sum + Number(rec(o)?.area_mm2 ?? 0),
      0,
    ),
    footprintMm: outline?.footprint_mm ?? null,
    heightMm: outline?.height_mm ?? null,
    curvaturePerM: rec(f.curvature)?.average_per_m ?? null,
    holes: list(f.holes).flatMap((raw) => {
      const h = rec(raw) ?? {};
      const diameterMm = positive(h.diameter_mm);
      const depthMm = positive(h.depth_mm);
      return diameterMm != null && depthMm != null
        ? [
            {
              ...(typeof h.id === 'string' ? { featureId: h.id } : {}),
              diameterMm,
              depthMm,
              faceIds: (h.face_ids ?? []) as number[],
            },
          ]
        : [];
    }),
    cutouts: list(f.cutouts).flatMap((raw) => {
      const c = rec(raw) ?? {};
      const areaMm2 = positive(c.area_mm2);
      const perimeterMm = positive(c.perimeter_mm);
      return areaMm2 != null && perimeterMm != null
        ? [
            {
              ...(typeof c.id === 'string' ? { featureId: c.id } : {}),
              areaMm2,
              perimeterMm,
              faceIds: (c.face_ids ?? []) as number[],
            },
          ]
        : [];
    }),
    router: routerGeometryOf(f),
    levels: list(rec(f.thickness)?.levels).map((raw) => {
      const l = rec(raw) ?? {};
      return {
        thicknessMm: Number(l.thickness_mm),
        regionAreaMm2: Number(l.region_area_mm2),
        regionPerimeterMm: Number(l.region_perimeter_mm),
        faceIds: (l.face_ids ?? []) as number[],
      };
    }),
  };
}

const points = (v: unknown): number[][] =>
  list(v).flatMap((p) =>
    Array.isArray(p) && p.length === 2 && p.every((c) => Number.isFinite(c))
      ? [[Number(p[0]), Number(p[1])]]
      : [],
  );
const ids = (v: unknown): number[] =>
  list(v).filter((x): x is number => Number.isInteger(x) && Number(x) >= 0);
const vec3 = (v: unknown): number[] | null =>
  Array.isArray(v) && v.length === 3 && v.every((c) => Number.isFinite(c))
    ? v.map(Number)
    : null;

export function routerGeometryOf(
  f: Readonly<Record<string, unknown>>,
): CompositeRouterGeometry | null {
  const outline = rec(f.outline);
  const frame = rec(outline?.frame);
  const [u, v, n] = [vec3(frame?.u), vec3(frame?.v), vec3(frame?.n)];
  const [lo, hi] = [num(frame?.lo), num(frame?.hi)];
  const rings = list(outline?.rings_uv)
    .map(points)
    .filter((r) => r.length >= 4);
  if (!u || !v || !n || lo == null || hi == null || !(hi > lo) || rings.length === 0)
    return null;
  const trim = list(rec(f.feature_graph_v2)?.features)
    .map(rec)
    .find((x) => x?.id === TRIM_EDGE_FEATURE);
  return {
    frame: { u, v, n, lo, hi },
    outline: rings,
    holes: list(f.holes).flatMap((raw) => {
      const h = rec(raw) ?? {};
      const [d, depth] = [positive(h.diameter_mm), positive(h.depth_mm)];
      const centre = points([h.center_uv]).at(0);
      return typeof h.id === 'string' && d != null && depth != null && centre
        ? [
            {
              id: h.id,
              diameter_mm: d,
              depth_mm: depth,
              center_uv: centre,
              face_ids: ids(h.face_ids),
            },
          ]
        : [];
    }),
    cutouts: list(f.cutouts).flatMap((raw) => {
      const c = rec(raw) ?? {};
      const ring = points(c.ring_uv);
      return typeof c.id === 'string' && ring.length >= 4
        ? [{ id: c.id, ring_uv: ring, face_ids: ids(c.face_ids) }]
        : [];
    }),
    trim_face_ids: ids(rec(list(trim?.occurrences)[0])?.face_ids),
  };
}

export function compositePart(m: CompositeLaminateSummary | null | undefined): {
  part: CompositePart | null;
  missing: string[];
} {
  if (!m)
    return {
      part: null,
      missing: [
        'the laminate measurements: the part is measured as a composite laminate by its analysis, which starts by itself',
      ],
    };
  const unmeasured =
    'the laminate measurements: the analysis of this model found no laminate outline or thickness';
  const [tool, trim, outer] = [m.toolAreaMm2, m.trimLengthMm, m.outerAreaMm2].map(
    positive,
  );
  const fp =
    Array.isArray(m.footprintMm) &&
    m.footprintMm.length === 2 &&
    m.footprintMm.every((x) => Number(x) > 0)
      ? [Number(m.footprintMm[0]), Number(m.footprintMm[1])]
      : null;
  const levels: LaminateLevel[] = (m.levels ?? [])
    .filter((l) => Number(l.thicknessMm) > 0 && Number(l.regionAreaMm2) > 0)
    .map((l) => ({
      thicknessMm: Number(l.thicknessMm),
      regionAreaMm2: Number(l.regionAreaMm2),
      regionPerimeterMm: Number(l.regionPerimeterMm) || 0,
      faceIds: l.faceIds ?? [],
    }));
  if (tool == null || trim == null || outer == null || fp == null || levels.length === 0)
    return { part: null, missing: [unmeasured] };
  const flatStack = m.form === 'flat_stack';
  return {
    part: {
      toolAreaMm2: tool,
      bagAreaMm2: positive(m.bagAreaMm2) ?? tool,
      levels,
      outerAreaMm2: outer,
      trimLengthMm: trim,
      openingsAreaMm2: flatStack ? 0 : (num(m.openingsAreaMm2) ?? 0),
      footprintMm: [Math.max(fp[0]!, fp[1]!), Math.min(fp[0]!, fp[1]!)],
      heightMm: positive(m.heightMm) ?? 0,
      curvaturePerM: num(m.curvaturePerM) ?? 0,
      holes: (m.holes ?? []).flatMap((h) => {
        const [diameterMm, depthMm] = [positive(h.diameterMm), positive(h.depthMm)];
        return diameterMm != null && depthMm != null
          ? [
              {
                featureId: h.featureId ?? null,
                diameterMm,
                depthMm,
                faceIds: h.faceIds ?? [],
              },
            ]
          : [];
      }),
      cutouts: (m.cutouts ?? []).flatMap((c) => {
        const [areaMm2, perimeterMm] = [positive(c.areaMm2), positive(c.perimeterMm)];
        return areaMm2 != null && perimeterMm != null
          ? [
              {
                featureId: c.featureId ?? null,
                areaMm2,
                perimeterMm,
                faceIds: c.faceIds ?? [],
              },
            ]
          : [];
      }),
    },
    missing: [],
  };
}

export interface CompositesCostRequest {
  client: DbClient;
  accessToken: string;
  location: string;
  grade: string | null;
  laminate: CompositeLaminateSummary | null | undefined;
  forceRoute?: string;
  overrides: Record<string, unknown> | null | undefined;
  batchSize: number;
  usdToLocal: number;
  costContext: CostContext;
  camTimes?: (machineIds: string[]) => Promise<(machineId: string) => CamTime | null>;
  toUsd?: (value: number, currency: string) => number | null;
  annualVolume?: number | null;
  productionLifeYears?: number | null;
}

export interface CompositesCostResult {
  route: CompositesRoute | null;
  routes: CompositesRoute[];
  gaps: CompositesRouteGap[];
  note: string | null;
  missing: string[];
  warnings: string[];
}

function routeToLocal(route: CompositesRoute, usdToLocal: number): CompositesRoute {
  if (usdToLocal === 1) return route;
  const k = (v: number) => Math.round(v * usdToLocal * 100) / 100;
  return {
    ...route,
    lines: route.lines.map((l) => lineToLocal(l, usdToLocal)),
    material: {
      ...route.material,
      plyCostUsd: route.material.plyCostUsd * usdToLocal,
      coreCostUsd: route.material.coreCostUsd * usdToLocal,
      costUsd: route.material.costUsd * usdToLocal,
      costPerKgUsd:
        route.material.costPerKgUsd != null
          ? route.material.costPerKgUsd * usdToLocal
          : null,
    },
    totalUsd: route.totalUsd != null ? k(route.totalUsd) : null,
  };
}

@Injectable()
export class CompositesCostService {
  constructor(
    private readonly database: DatabaseService,
    private readonly machines: SandMachineService,
    private readonly catalog: CalculatorCatalogService,
  ) {}

  private cached: SandReference | null = null;

  async reference(): Promise<{ reference: SandReference | null; missing: string[] }> {
    if (this.cached) return { reference: this.cached, missing: [] };
    const read = await readStagedReference(
      this.database,
      SOURCE_VERSION,
      'Composites',
      823,
    );
    if (read.reference) this.cached = read.reference;
    return read;
  }

  async getMaterial(
    client: DbClient,
    name: string | null,
    location = 'USA',
  ): Promise<CompositeMaterial | null> {
    const g = (name ?? '').trim();
    if (!g) return null;
    const { data, error } = await client
      .from('raw_materials')
      .select(
        'id, name, grade, material_type, cost_usa, cost_units, base_cost_per_unit_usd, cost_india, density_kg_m3',
      )
      .eq('material_group', COMPOSITES_PROCESS_GROUP)
      .or(
        `name.ilike.${quoteFilterValue(escapeLikePattern(g))},grade.ilike.${quoteFilterValue(escapeLikePattern(g))}`,
      )
      .limit(2);
    if (error || !data || data.length !== 1) return null;
    const rows: MaterialRow[] = data;
    return (await this.withProperties(client, rows, location)).at(0) ?? null;
  }

  async getPlyMaterials(
    client: DbClient,
    location = 'USA',
  ): Promise<CompositeMaterial[]> {
    const { data, error } = await client
      .from('raw_materials')
      .select(
        'id, name, grade, material_type, cost_usa, cost_units, base_cost_per_unit_usd, cost_india, density_kg_m3',
      )
      .eq('material_group', COMPOSITES_PROCESS_GROUP);
    if (error) return [];
    const rows: MaterialRow[] = data;
    return (await this.withProperties(client, rows, location)).filter(
      (m) => m.form === 'Ply',
    );
  }

  private async withProperties(
    client: DbClient,
    rows: readonly MaterialRow[],
    location: string,
  ): Promise<CompositeMaterial[]> {
    if (rows.length === 0) return [];
    const { data: props, error } = await client
      .from('raw_material_properties')
      .select('raw_material_id, property_key, value_num, value_text')
      .in(
        'raw_material_id',
        rows.map((r) => r.id),
      )
      .in('property_key', [...NUMBER_KEYS, ...TEXT_KEYS]);
    if (error) return [];
    const byMaterial = new Map<string, PropertyRow[]>();
    for (const p of (props ?? []) as PropertyRow[])
      byMaterial.set(p.raw_material_id, [
        ...(byMaterial.get(p.raw_material_id) ?? []),
        p,
      ]);
    return rows.map((row) =>
      compositeMaterialOf(row, byMaterial.get(row.id) ?? [], location),
    );
  }

  async price(req: CompositesCostRequest): Promise<CompositesCostResult> {
    const warnings: string[] = [];
    const none = (...missing: string[]): CompositesCostResult => ({
      route: null,
      routes: [],
      gaps: [],
      note: null,
      missing,
      warnings,
    });
    const { part, missing: partMissing } = compositePart(req.laminate);
    if (!part) return none(...partMissing);
    const o = req.overrides ?? {};
    const [{ reference, missing: refMissing }, calculators, machines, material] =
      await Promise.all([
        this.reference(),
        this.catalog.loadCompositesCalculators(req.accessToken),
        this.machines.getMachinesByClass(
          req.client,
          COMPOSITES_ROUTE_CLASSES,
          req.location,
        ),
        this.getMaterial(req.client, req.grade, req.location),
      ]);
    if (!reference) return none(...refMissing);
    if (!material)
      return none(
        `"${req.grade ?? '(no material)'}" is not a composites material in Raw Materials (material group ${COMPOSITES_PROCESS_GROUP}): choose a prepreg in Material Grade`,
      );
    const coreName =
      (typeof o[COMPOSITES_CORE_MATERIAL_KEY] === 'string' &&
        (o[COMPOSITES_CORE_MATERIAL_KEY] as string).trim()) ||
      reference.text('defaultCoreMaterial');
    const [coreMaterial, plyMaterials, electricity] = await Promise.all([
      this.getMaterial(req.client, coreName, req.location),
      this.getPlyMaterials(req.client, req.location),
      loadLocationElectricity(req.client, req.location),
    ]);
    const energy = req.toUsd
      ? electricityUsd(electricity, req.location, req.toUsd)
      : null;
    const consumables = req.toUsd
      ? bagConsumablePrices(
          reference.table('tblBagConsumablePrices'),
          req.location,
          req.toUsd,
        )
      : { prices: null, warnings: [] };
    warnings.push(...consumables.warnings);
    const toolRows = reference.table('tblLayupToolMaterials');
    const wantedTool = o[COMPOSITES_TOOL_MATERIAL_KEY];
    const tool = layupToolMaterialOf(
      toolRows,
      typeof wantedTool === 'string' ? wantedTool : null,
    );
    if (!tool)
      warnings.push(
        toolRows.length
          ? 'The layup tool is not costed: tblLayupToolMaterials has no default material with a price, plate and life.'
          : 'The layup tool is not costed: tblLayupToolMaterials (migration 1274) is not staged.',
      );
    const lifetimeParts =
      (req.annualVolume ?? 0) > 0 && (req.productionLifeYears ?? 0) > 0
        ? (req.annualVolume ?? 0) * (req.productionLifeYears ?? 0)
        : null;
    const spec = loadCompositesCalculatorSpec();
    const absent = spec.calculators
      .filter((c) => !calculators[c.name])
      .map((c) => c.name);
    if (absent.length)
      return none(
        `the composites calculators are not in the database (run migration 1065): ${absent.slice(0, 3).join(', ')}${absent.length > 3 ? ', ...' : ''}`,
      );
    if (!Object.values(machines).some((m) => m.length > 0))
      return none(`HR Rates has no composites machines for ${req.location}`);
    if (req.location === 'India')
      warnings.push(
        'India: each material is priced at its India price (cost_india, the researched rupee price in USD/kg) where it holds one, else at its USA price.',
      );
    else if (req.location !== 'USA')
      warnings.push(
        `The material prices are the reference's USA prices (cost_usa): it holds none for ${req.location}.`,
      );

    const keyOf = (v: unknown): CompositesRouteKey | null =>
      COMPOSITES_ROUTES.find((r) => r.key === v)?.key ?? null;
    const chosen = keyOf(req.forceRoute) ?? keyOf(o[COMPOSITES_ROUTE_KEY]);
    const core = o[COMPOSITES_CORE_KEY] === 'none' ? 'none' : 'auto';
    const routerIds = (machines[COMPOSITES_CLASS.router] ?? []).map((m) => m.id);
    const camTimeOn =
      req.camTimes && routerIds.length ? await req.camTimes(routerIds) : undefined;
    const { routes, gaps, missing } = buildCompositesRoutes({
      ref: reference,
      spec,
      calculators,
      material,
      materials: plyMaterials,
      coreMaterial: coreMaterial?.form === 'Core' ? coreMaterial : null,
      part,
      machinesByClass: machines,
      costContext: req.costContext,
      camTimeOn,
      energy: energy ? { usdPerKwh: energy.usdPerKwh, source: energy.source } : null,
      consumables: consumables.prices,
      layupTool: tool ? { tool, lifetimeParts } : null,
      autoclaveEnergy: reference.table('tblAutoclaveCycleEnergy'),
      scenario: {
        batchSize: req.batchSize,
        route: chosen,
        overrides: { plyCount: positive(o[COMPOSITES_PLY_COUNT_KEY]), core },
      },
    });
    if (missing.length) return none(...missing);
    const { route, note } = chooseCompositesRoute(routes, gaps, chosen);
    if (!route) return { ...none(...gaps.map((g) => `${g.label}: ${g.reason}`)), gaps };
    const local = routes.map((r) => routeToLocal(r, req.usdToLocal));
    return {
      route: local[routes.indexOf(route)]!,
      routes: local,
      gaps,
      note,
      missing: [],
      warnings: [...warnings, ...route.warnings],
    };
  }
}
