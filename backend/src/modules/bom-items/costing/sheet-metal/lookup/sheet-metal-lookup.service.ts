import { Injectable } from '@nestjs/common';
import type { PartSpacingRow } from '../machine/sheet-metal-nesting.engine';
import { DatabaseService } from '../../../../../common/database/database.service';
import type {
  LookupResolution,
  LookupQueryParam,
  LookupTableRow,
} from '../../../dto/cost-breakdown.dto';
import {
  classifyLaserMaterial,
  type LaserPowerRequirement,
  nonFerrousBaseMetal,
} from '../../shared/capability/machine-selection/physics';
import { ReferenceMemo } from '../../../../../common/cache/reference-memo';
import { SELECTION_POLICY_KEYS } from '../../shared/capability/machine-selection/selection-policy';
import {
  pressForceKnOf,
  pressForceTonnes,
  turretNibbleMmPerMin,
} from './turret-reference-tables';
import type { TurretPunchMachineParams } from '../../shared/core/manufacturing-process.types';

const CAST_IRON =
  /CAST\s*IRON|GR[AE]Y\s*IRON|DUCTILE|NODULAR|MALLEABLE|EN-?GJ[LSM]|\bGJ[LSM]\b|\bGGG?\s?-?\d|ASTM\s*A\s?(48|536)\b|\bFG\s?\d{3}|\bSG\s?IRON/;

export function thermalCutMaterial(
  grade: string | null | undefined,
): 'Steel' | 'Stainless Steel' | 'Cast Iron' | null {
  if (CAST_IRON.test((grade ?? '').toUpperCase())) return 'Cast Iron';
  if (nonFerrousBaseMetal(grade)) return null;
  const family = classifyLaserMaterial(grade ?? null);
  if (family === 'SS') return 'Stainless Steel';
  if (family === 'AL' || family === 'CU') return null;
  return 'Steel';
}

export const WORKBOOK_PLASMA = {
  table: 'tblThermalCutFeed',
  machine: 'Plasma Cutting Machine',
  sourceVersion: '2026-03',
} as const;

export function normaliseLaserMaterial(grade: string | null | undefined): string {
  const g = (grade ?? '').toUpperCase();
  const family = classifyLaserMaterial(grade ?? null);
  if (
    family === 'AL' ||
    /ALUMIN|AL\s*\d{4}|AA\s*\d{4}|6061|6063|5052|5754|7075|2024/.test(g)
  )
    return 'Aluminium';
  if (
    family === 'SS' ||
    /STAINLESS|SS\s*3\d{2}|SS\s*4\d{2}|AISI\s*3\d{2}|17-4|SS304|SS316/.test(g)
  )
    return 'Stainless Steel';
  if (/BRASS|CUZ|CW/.test(g)) return 'Brass';
  return 'Carbon Steel';
}

const STANDARD_PRESS_BRAKE_TONNAGE_CLASSES = [
  10, 20, 30, 50, 80, 100, 150, 200, 250, 300, 350, 400, 500, 800, 1000, 1500, 2000,
];

export function resolveNearestStandardTonnageClass(tonnage: number): {
  tonnage: number;
  roundedFrom: number | null;
} {
  if (!Number.isFinite(tonnage) || tonnage <= 0) return { tonnage, roundedFrom: null };
  const nearestClass = STANDARD_PRESS_BRAKE_TONNAGE_CLASSES.reduce(
    (best, c) => (Math.abs(c - tonnage) < Math.abs(best - tonnage) ? c : best),
    STANDARD_PRESS_BRAKE_TONNAGE_CLASSES[0],
  );
  const withinTolerance = Math.abs(nearestClass - tonnage) / tonnage <= 0.11;
  return withinTolerance && nearestClass !== tonnage
    ? { tonnage: nearestClass, roundedFrom: tonnage }
    : { tonnage, roundedFrom: null };
}

function nearestKey(value: number, keys: number[]): number {
  if (!keys.length) return value;
  return keys.reduce(
    (best, k) => (Math.abs(k - value) < Math.abs(best - value) ? k : best),
    keys[0],
  );
}

export function roundUpToStandardTonnageClass(requiredTonnage: number): number {
  if (!Number.isFinite(requiredTonnage) || requiredTonnage <= 0) return requiredTonnage;
  const adequate = STANDARD_PRESS_BRAKE_TONNAGE_CLASSES.find((c) => c >= requiredTonnage);
  return (
    adequate ??
    STANDARD_PRESS_BRAKE_TONNAGE_CLASSES[STANDARD_PRESS_BRAKE_TONNAGE_CLASSES.length - 1]
  );
}

export type LookupRowKeys = Record<string, string | number>;

export interface LaserCutParams {
  cuttingSpeedMPerMin: number;
  pierceTimeMin: number;
  kerfMm: number;
  dataFound: boolean;
  row?: LookupRowKeys;
}

interface WaterjetCutParams {
  cuttingSpeedMmPerMin: number;
  pierceTimeMin: number;
  kerfMm: number;
  dataFound: boolean;
  row?: LookupRowKeys;
}

interface RouterCutParams {
  cuttingSpeedMmPerMin: number;
  dataFound: boolean;
}

interface OxyfuelCutParams {
  feedRateLargeFeaturesMmPerMin: number;
  pierceTimeSec: number;
  dataFound: boolean;
}

interface LaserPunchMachineParams {
  punchRateCyclesPerMin: number;
  nibbleMmPerMin: number;
  toolChangeSec: number;
  dataFound: boolean;
}

export interface PlasmaCutParams {
  feedRateLargeFeaturesMmPerMin: number;
  pierceTimeSec: number;
  dataFound: boolean;
  source?: string;
}

export interface PlasmaPunchParams {
  feedRateLargeFeaturesMmPerMin: number;
  pierceTimeSec: number;
  dataFound: boolean;
  source?: string;
}

interface RollBendingMachineParams {
  rollingSpeedMmPerSec: number;
  prebendTimeSec: number;
  dataFound: boolean;
}

@Injectable()
export class SheetMetalLookupService {
  constructor(private readonly database: DatabaseService) {}

  private referenceClient() {
    return this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
  }

  private machineReferenceRowsNamed(machineName: string) {
    const pattern = machineName.trim().replace(/[\\%_]/g, (c) => '\\' + c);
    return this.database
      .getPrivilegedClient('reference-data: sheet-metal lookup tables, global shared')
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .ilike('raw->>name', pattern);
  }

  private policyCache = new Map<
    string,
    'EXACT_MATCH' | 'INTERPOLATE' | 'RANGE' | 'FORMULA'
  >();
  async resolveLookupPolicy(
    tableName: string,
    fallback: 'EXACT_MATCH' | 'INTERPOLATE' | 'RANGE' | 'FORMULA',
  ): Promise<'EXACT_MATCH' | 'INTERPOLATE' | 'RANGE' | 'FORMULA'> {
    if (this.policyCache.has(tableName)) return this.policyCache.get(tableName)!;
    try {
      const db = this.database.getPrivilegedClient(
        'reference-data: sheet-metal lookup tables, global shared',
      );
      const { data } = await db
        .from('lookup_table_policy')
        .select('policy')
        .eq('table_name', tableName)
        .maybeSingle();
      const policy = (data?.policy as any) ?? fallback;
      this.policyCache.set(tableName, policy);
      return policy;
    } catch {
      return fallback;
    }
  }

  private partSpacing: PartSpacingRow[] | null | undefined;
  async getPartSpacingTable(): Promise<PartSpacingRow[] | null> {
    if (this.partSpacing !== undefined) return this.partSpacing;
    const { data, error } = await this.database
      .getPrivilegedClient('reference-data: sheet-metal lookup tables, global shared')
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .or(
        'key.like.tblPartSpacing:%,key.eq.digital_factory_lookup_tables__tblPartSpacing',
      );
    if (error) return null;
    const entries = (data ?? []).flatMap((r: any) =>
      Array.isArray(r.raw?.rows) ? r.raw.rows : [r.raw],
    );
    const seen = new Set<string>();
    const rows = entries
      .map((r: any) => ({
        process: String(r?.Process ?? ''),
        thicknessMm: Number(r?.['Thickness (mm)']),
        spacingMm: Number(r?.['Part Spacing (mm)']),
      }))
      .filter(
        (r) =>
          r.process && Number.isFinite(r.thicknessMm) && Number.isFinite(r.spacingMm),
      )
      .filter((r) => {
        const k = `${r.process}|${r.thicknessMm}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    this.partSpacing = rows.length ? rows : null;
    return this.partSpacing;
  }

  private laserPowerRowsCache = new Map<string, { t: number; w: number }[]>();
  private async laserPowerRows(
    material: string,
    technology: 'fiber' | 'co2',
  ): Promise<{ t: number; w: number }[] | null> {
    const key = `${technology}|${material}`;
    const cached = this.laserPowerRowsCache.get(key);
    if (cached) return cached;
    const { data, error } = await this.referenceClient()
      .from('sm_lookup_laser_cut')
      .select('thickness_mm, laser_power_w')
      .eq('material', material)
      .eq('laser_technology', technology)
      .not('cutting_speed_m_per_min', 'is', null);
    if (error || !data) return null;
    const rows = data.map((r) => ({
      t: Number(r.thickness_mm),
      w: Number(r.laser_power_w),
    }));
    this.laserPowerRowsCache.set(key, rows);
    return rows;
  }

  async getMinLaserPowerRequirement(
    grade: string | null | undefined,
    thicknessMm: number,
    technology: 'fiber' | 'co2',
  ): Promise<LaserPowerRequirement | null> {
    const family = classifyLaserMaterial(grade ?? null);
    const material =
      family === 'MS'
        ? 'Carbon Steel'
        : family === 'SS'
          ? 'Stainless Steel'
          : family === 'AL'
            ? 'Aluminium'
            : family === 'CU' && normaliseLaserMaterial(grade) === 'Brass'
              ? 'Brass'
              : null;
    if (!material || !(thicknessMm > 0)) return null;

    const rows = await this.laserPowerRows(material, technology);
    if (!rows?.length) return null;

    const thicker = rows.filter((r) => r.t >= thicknessMm - 1e-9).map((r) => r.t);
    if (thicker.length === 0)
      return { material, tableThicknessMm: null, requiredW: null };
    const tableThicknessMm = Math.min(...thicker);
    const requiredW = Math.min(
      ...rows.filter((r) => r.t === tableThicknessMm).map((r) => r.w),
    );
    return { material, tableThicknessMm, requiredW };
  }

  async getCutFeedCoverage(
    machineClass: 'fiber_laser' | 'co2_laser' | 'waterjet' | 'plasma_cut' | 'oxyfuel_cut',
    grade: string | null | undefined,
  ): Promise<{
    table: string;
    material: string | null;
    minThicknessMm: number | null;
    maxThicknessMm: number | null;
  }> {
    const family = classifyLaserMaterial(grade ?? null);
    const named = CAST_IRON.test((grade ?? '').toUpperCase())
      ? 'Cast Iron'
      : family === 'MS'
        ? 'Carbon Steel'
        : family === 'SS'
          ? 'Stainless Steel'
          : family === 'AL'
            ? 'Aluminium'
            : family === 'CU' && normaliseLaserMaterial(grade) === 'Brass'
              ? 'Brass'
              : null;
    const db = this.referenceClient();
    const cut = machineClass === 'plasma_cut' ? 'PlasmaCut' : 'OxyFuelCut';
    const table =
      machineClass === 'fiber_laser'
        ? 'sm_lookup_laser_cut (fiber)'
        : machineClass === 'co2_laser'
          ? 'sm_lookup_laser_cut (co2)'
          : machineClass === 'waterjet'
            ? 'sm_lookup_waterjet_cut'
            : `sm_reference_data nestingCutRate ${cut}`;
    const none = { table, material: null, minThicknessMm: null, maxThicknessMm: null };
    if (!named) return none;
    let material = named;
    let thicknesses: number[];
    if (machineClass === 'fiber_laser' || machineClass === 'co2_laser') {
      thicknesses = (
        (await this.laserPowerRows(
          named,
          machineClass === 'fiber_laser' ? 'fiber' : 'co2',
        )) ?? []
      ).map((r) => r.t);
    } else if (machineClass === 'waterjet') {
      const { data } = await db
        .from('sm_lookup_waterjet_cut')
        .select('thickness_mm')
        .eq('material', named)
        .not('cutting_speed_mm_per_min', 'is', null);
      thicknesses = (data ?? []).map((r: { thickness_mm: unknown }) =>
        Number(r.thickness_mm),
      );
    } else {
      const thermal = thermalCutMaterial(grade);
      if (thermal == null) {
        if (machineClass !== 'plasma_cut') return none;
        const curve = await this.workbookPlasmaRows();
        if (!curve.length) return none;
        return {
          table: `${WORKBOOK_PLASMA.table} (machining workbook plasma curve)`,
          material: named,
          minThicknessMm: Math.min(...curve.map((r) => r.thicknessMm)),
          maxThicknessMm: Math.max(...curve.map((r) => r.thicknessMm)),
        };
      }
      material = thermal;
      const { data } = await db
        .from('sm_reference_data')
        .select('raw')
        .eq('category', 'lookup_table')
        .like('key', `nestingCutRate:%:${cut}:%`);
      thicknesses = (data ?? [])
        .filter((r: any) => r.raw?.materialTypeName === material)
        .map((r: any) => Number(r.raw?.thicknessMm));
      if (machineClass === 'plasma_cut' && thicknesses.length > 0) {
        const curve = await this.workbookPlasmaRows();
        const below = curve
          .map((r) => r.thicknessMm)
          .filter((t) => t < Math.min(...thicknesses));
        if (below.length > 0) {
          const listed = thicknesses.filter((t) => Number.isFinite(t) && t > 0);
          return {
            table: `${table} and ${WORKBOOK_PLASMA.table} (machining workbook plasma curve) below it`,
            material,
            minThicknessMm: Math.min(...below),
            maxThicknessMm: Math.max(...listed),
          };
        }
      }
    }
    const listed = thicknesses.filter((t) => Number.isFinite(t) && t > 0);
    return listed.length
      ? {
          table,
          material,
          minThicknessMm: Math.min(...listed),
          maxThicknessMm: Math.max(...listed),
        }
      : none;
  }

  @ReferenceMemo()
  async getLaserParams(
    grade: string | null | undefined,
    thicknessMm: number,
    powerW: number,
    technology: 'fiber' | 'co2',
  ): Promise<LaserCutParams> {
    const material = normaliseLaserMaterial(grade);
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );

    const { data, error } = await db
      .from('sm_lookup_laser_cut')
      .select(
        'cutting_speed_m_per_min, pierce_time_min, kerf_mm, laser_power_w, thickness_mm',
      )
      .eq('material', material)
      .eq('laser_technology', technology)
      .not('cutting_speed_m_per_min', 'is', null)
      .order('thickness_mm', { ascending: true });

    const noData: LaserCutParams = {
      cuttingSpeedMPerMin: 0,
      pierceTimeMin: 0,
      kerfMm: 0,
      dataFound: false,
    };

    if (error || !data?.length) {
      return noData;
    }

    const thicknesses = [...new Set(data.map((r) => Number(r.thickness_mm)))].sort(
      (a, b) => a - b,
    );
    const nearestThick = nearestKey(thicknessMm, thicknesses);
    const rowsAtThick = data.filter((r) => Number(r.thickness_mm) === nearestThick);

    if (!rowsAtThick.length) return noData;

    const powers = rowsAtThick.map((r) => Number(r.laser_power_w));
    const nearestPwr = nearestKey(powerW, powers);
    const row = rowsAtThick.find((r) => Number(r.laser_power_w) === nearestPwr);

    if (!row || row.cutting_speed_m_per_min == null) {
      return noData;
    }

    const pierceTimeMin =
      row.pierce_time_min != null ? Number(row.pierce_time_min) : null;
    if (pierceTimeMin == null) {
      return noData;
    }
    const kerfMm = row.kerf_mm != null ? Number(row.kerf_mm) : 0;
    return {
      cuttingSpeedMPerMin: Number(row.cutting_speed_m_per_min),
      pierceTimeMin,
      kerfMm,
      dataFound: true,
      row: {
        material,
        laser_technology: technology,
        thickness_mm: Number(row.thickness_mm),
        laser_power_w: Number(row.laser_power_w),
      },
    };
  }

  @ReferenceMemo()
  async getWaterjetParams(
    grade: string | null | undefined,
    thicknessMm: number,
  ): Promise<WaterjetCutParams> {
    const material = normaliseLaserMaterial(grade);
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );

    const { data, error } = await db
      .from('sm_lookup_waterjet_cut')
      .select('cutting_speed_mm_per_min, pierce_time_sec, kerf_mm, thickness_mm')
      .eq('material', material)
      .not('cutting_speed_mm_per_min', 'is', null)
      .order('thickness_mm', { ascending: true });

    if (error || !data?.length) {
      return { cuttingSpeedMmPerMin: 0, pierceTimeMin: 0, kerfMm: 0, dataFound: false };
    }

    const thicknesses = [...new Set(data.map((r) => Number(r.thickness_mm)))].sort(
      (a, b) => a - b,
    );
    const nearestThick = nearestKey(thicknessMm, thicknesses);
    const row = data.find((r) => Number(r.thickness_mm) === nearestThick);

    if (
      !row ||
      row.cutting_speed_mm_per_min == null ||
      row.pierce_time_sec == null ||
      row.kerf_mm == null
    ) {
      return { cuttingSpeedMmPerMin: 0, pierceTimeMin: 0, kerfMm: 0, dataFound: false };
    }
    return {
      cuttingSpeedMmPerMin: Number(row.cutting_speed_mm_per_min),
      pierceTimeMin: Number(row.pierce_time_sec) / 60,
      kerfMm: Number(row.kerf_mm),
      dataFound: true,
      row: { material, thickness_mm: Number(row.thickness_mm) },
    };
  }

  @ReferenceMemo()
  async getOxyfuelParams(
    grade: string | null | undefined,
    thicknessMm: number,
  ): Promise<OxyfuelCutParams> {
    const noData: OxyfuelCutParams = {
      feedRateLargeFeaturesMmPerMin: 0,
      pierceTimeSec: 0,
      dataFound: false,
    };
    const material = normaliseLaserMaterial(grade);
    const oxyfuelMaterial = thermalCutMaterial(grade) ?? 'Steel';

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .like('key', 'nestingCutRate:%:OxyFuelCut:%');
    if (error || !data?.length) return noData;

    const rowsForMaterial = data.filter(
      (r: any) => r.raw?.materialTypeName === oxyfuelMaterial,
    );
    if (!rowsForMaterial.length) return noData;

    const thicknesses = [
      ...new Set(rowsForMaterial.map((r: any) => Number(r.raw?.thicknessMm))),
    ].sort((a, b) => a - b);
    const nearestThick = nearestKey(thicknessMm, thicknesses);
    const row = rowsForMaterial.find(
      (r: any) => Number(r.raw?.thicknessMm) === nearestThick,
    );
    const feedRate = row?.raw?.feedRateLargeFeaturesMmPerMin;
    const pierceTimeS = row?.raw?.pierceTimeS;
    if (
      typeof feedRate !== 'number' ||
      !Number.isFinite(feedRate) ||
      feedRate <= 0 ||
      typeof pierceTimeS !== 'number'
    ) {
      return noData;
    }
    return {
      feedRateLargeFeaturesMmPerMin: feedRate,
      pierceTimeSec: pierceTimeS,
      dataFound: true,
    };
  }

  @ReferenceMemo()
  async getLaserPunchMachineParams(
    machineName: string | null | undefined,
  ): Promise<LaserPunchMachineParams> {
    const noData: LaserPunchMachineParams = {
      punchRateCyclesPerMin: 0,
      nibbleMmPerMin: 0,
      toolChangeSec: 0,
      dataFound: false,
    };
    if (!machineName) return noData;

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .eq('key', `laserPunchMachine:${machineName}`)
      .maybeSingle();
    if (error || !data?.raw) return noData;

    const punchRate = data.raw.punch_rate_cycles_min;
    const nibbleRate = data.raw.nibble_rate_cycles_min;
    const nibbleDia = data.raw.nibble_tool_diameter_mm;
    const nibbleOverlap = data.raw.nibble_tool_overlap_mm;
    const toolChangeSec = data.raw.tool_change_time_s;
    if (
      typeof punchRate !== 'number' ||
      punchRate <= 0 ||
      typeof nibbleRate !== 'number' ||
      nibbleRate <= 0 ||
      typeof nibbleDia !== 'number' ||
      typeof nibbleOverlap !== 'number' ||
      typeof toolChangeSec !== 'number'
    ) {
      return noData;
    }
    const nibbleStepMm = nibbleDia - nibbleOverlap;
    if (nibbleStepMm <= 0) return noData;

    return {
      punchRateCyclesPerMin: punchRate,
      nibbleMmPerMin: nibbleRate * nibbleStepMm,
      toolChangeSec,
      dataFound: true,
    };
  }

  @ReferenceMemo()
  async getStrokeRateFactor(
    tonnageT: number,
    complexity: 'simple' | 'inter' | 'complex',
  ): Promise<{
    factor: number;
    tonnageT: number;
    column: 'simple' | 'intermediate' | 'complex';
  } | null> {
    if (!(tonnageT > 0)) return null;
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .like('key', 'strokeRateFactor:%');
    if (error || !data?.length) return null;
    const column = complexity === 'inter' ? 'intermediate' : complexity;
    let best: { distance: number; factor: number; tonnageT: number } | null = null;
    for (const row of data as Array<{ raw: Record<string, unknown> | null }>) {
      const rowTonnage = row.raw?.tonnage_t;
      const factor = row.raw?.[column];
      if (typeof rowTonnage !== 'number' || typeof factor !== 'number' || factor <= 0)
        continue;
      const distance = Math.abs(rowTonnage - tonnageT);
      if (!best || distance < best.distance)
        best = { distance, factor, tonnageT: rowTonnage };
    }
    return best ? { factor: best.factor, tonnageT: best.tonnageT, column } : null;
  }

  @ReferenceMemo()
  async getTurretPunchMachineParams(
    machineName: string | null | undefined,
    complexity: 'simple' | 'inter' | 'complex',
  ): Promise<TurretPunchMachineParams> {
    const noData: TurretPunchMachineParams = {
      nibbleMmPerMin: 0,
      toolChangeSec: 0,
      dataFound: false,
      punchRateCyclesPerMin: 0,
      strokeRateFactor: null,
      machineTonnageT: null,
      strokeRateFactorRow: null,
    };
    if (!machineName) return noData;

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .eq('key', `turretPunchMachine:${machineName}`)
      .limit(1);
    const raw = data?.[0]?.raw as Record<string, unknown> | undefined;
    if (error || !raw) return noData;

    const nibbleMmPerMin = turretNibbleMmPerMin(raw);
    const toolChangeSec = raw.tool_change_time_s;
    if (nibbleMmPerMin == null || typeof toolChangeSec !== 'number') return noData;

    const punchRate =
      typeof raw.punch_rate_cycles_min === 'number' && raw.punch_rate_cycles_min > 0
        ? raw.punch_rate_cycles_min
        : 0;
    let machineTonnageT: number | null = null;
    let strokeRateFactor: number | null = null;
    let strokeRateFactorRow: TurretPunchMachineParams['strokeRateFactorRow'] = null;
    if (punchRate > 0) {
      const { data: lib } = await db
        .from('sm_reference_data')
        .select('raw')
        .eq('category', 'machine')
        .eq('key', `Turret Press (Punch Press):${machineName}`);
      machineTonnageT = pressForceTonnes(pressForceKnOf(lib ?? []));
      const factor =
        machineTonnageT != null
          ? await this.getStrokeRateFactor(machineTonnageT, complexity)
          : null;
      if (factor) {
        strokeRateFactor = factor.factor;
        strokeRateFactorRow = { tonnageT: factor.tonnageT, column: factor.column };
      }
    }

    return {
      nibbleMmPerMin,
      toolChangeSec,
      dataFound: true,
      punchRateCyclesPerMin: punchRate,
      strokeRateFactor,
      machineTonnageT,
      strokeRateFactorRow,
    };
  }

  @ReferenceMemo()
  private async getPlasmaMachinePowerWatts(
    sourceKeyPrefix: 'plasmaCutMachine' | 'plasmaPunchMachine',
    machineName: string | null | undefined,
  ): Promise<number | null> {
    if (!machineName) return null;
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .eq('key', `${sourceKeyPrefix}:${machineName}`)
      .maybeSingle();
    if (error || !data?.raw) return null;
    const powerWatts = data.raw.power_watts;
    return typeof powerWatts === 'number' && powerWatts > 0 ? powerWatts : null;
  }

  @ReferenceMemo()
  private async getPlasmaCutRateParams(
    machineTypeKeyFragment: 'PlasmaCut' | 'PlasmaPunch',
    powerWatts: number,
    grade: string | null | undefined,
    thicknessMm: number,
  ): Promise<{
    feedRateLargeFeaturesMmPerMin: number;
    pierceTimeSec: number;
    dataFound: boolean;
    source?: string;
  }> {
    const noData = {
      feedRateLargeFeaturesMmPerMin: 0,
      pierceTimeSec: 0,
      dataFound: false,
    };
    const plasmaMaterial = thermalCutMaterial(grade);
    if (plasmaMaterial == null) {
      const curve = await this.workbookPlasmaRows();
      const row = curve.find((r) => r.thicknessMm >= thicknessMm);
      if (!row) return noData;
      return {
        feedRateLargeFeaturesMmPerMin: row.feedMmPerMin,
        pierceTimeSec: 0,
        dataFound: true,
        source:
          `${machineTypeKeyFragment === 'PlasmaCut' ? 'Plasma Cut' : 'Plasma Punch'}: the plasma cut data holds no rows of ${normaliseLaserMaterial(grade)}; ` +
          `fed at the machining workbook's plasma curve (${WORKBOOK_PLASMA.table}, the same for every material): ${row.feedMmPerMin} mm/min at its ` +
          `${row.thicknessMm} mm row for ${thicknessMm} mm plate, with no pierce time (the workbook times plasma by its feed alone)`,
      };
    }

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .like('key', `nestingCutRate:%:${machineTypeKeyFragment}:%`);
    if (error || !data?.length) return noData;

    const rowsForMaterial = data.filter(
      (r: any) => r.raw?.materialTypeName === plasmaMaterial,
    );
    if (!rowsForMaterial.length) return noData;

    const powers = [
      ...new Set(rowsForMaterial.map((r: any) => Number(r.raw?.powerWatts))),
    ].sort((a, b) => a - b);
    const nearestPwr = nearestKey(powerWatts, powers);
    const rowsAtPower = rowsForMaterial.filter(
      (r: any) => Number(r.raw?.powerWatts) === nearestPwr,
    );
    if (!rowsAtPower.length) return noData;

    const thicknesses = [
      ...new Set(rowsAtPower.map((r: any) => Number(r.raw?.thicknessMm))),
    ].sort((a, b) => a - b);
    const thinnest = thicknesses[0];
    if (thinnest !== undefined && thicknessMm < thinnest - 1e-9) {
      const curve = await this.workbookPlasmaRows();
      const fed = curve.find((r) => r.thicknessMm >= thicknessMm);
      const thinRow = rowsAtPower.find(
        (r: any) => Number(r.raw?.thicknessMm) === thinnest,
      )?.raw;
      const pierce = thinRow?.pierceTimeS;
      const thinFeed = Number(thinRow?.feedRateLargeFeaturesMmPerMin);
      if (
        fed &&
        typeof pierce === 'number' &&
        Number.isFinite(thinFeed) &&
        thinFeed > 0
      ) {
        const atCurve = fed.feedMmPerMin >= thinFeed;
        const feed = atCurve ? fed.feedMmPerMin : thinFeed;
        const name =
          machineTypeKeyFragment === 'PlasmaCut' ? 'Plasma Cut' : 'Plasma Punch';
        return {
          feedRateLargeFeaturesMmPerMin: feed,
          pierceTimeSec: pierce,
          dataFound: true,
          source: atCurve
            ? `${name}: the plasma cut data's thinnest ${plasmaMaterial} row is ${thinnest} mm (${thinFeed} mm/min); ${thicknessMm} mm plate is fed at the ` +
              `machining workbook's plasma curve (${WORKBOOK_PLASMA.table}): ${fed.feedMmPerMin} mm/min at its ${fed.thicknessMm} mm row, with the ` +
              `${thinnest} mm row's pierce time ${pierce} s`
            : `${name}: the plasma cut data's thinnest ${plasmaMaterial} row is ${thinnest} mm; ${thicknessMm} mm plate is fed at that row's ` +
              `${thinFeed} mm/min, faster than the machining workbook's plasma curve (${fed.feedMmPerMin} mm/min at its ${fed.thicknessMm} mm row): ` +
              `thinner plate does not cut slower on one machine`,
        };
      }
    }
    const nearestThick = nearestKey(thicknessMm, thicknesses);
    const row = rowsAtPower.find((r: any) => Number(r.raw?.thicknessMm) === nearestThick);
    const feedRate = row?.raw?.feedRateLargeFeaturesMmPerMin;
    const pierceTimeS = row?.raw?.pierceTimeS;
    if (
      typeof feedRate !== 'number' ||
      !Number.isFinite(feedRate) ||
      feedRate <= 0 ||
      typeof pierceTimeS !== 'number'
    ) {
      return noData;
    }
    return {
      feedRateLargeFeaturesMmPerMin: feedRate,
      pierceTimeSec: pierceTimeS,
      dataFound: true,
    };
  }

  @ReferenceMemo()
  async workbookPlasmaRows(): Promise<
    Array<{ thicknessMm: number; feedMmPerMin: number; kerfMm: number }>
  > {
    const { data, error } = await this.referenceClient()
      .from('machining_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .eq('source_version', WORKBOOK_PLASMA.sourceVersion)
      .eq('key', WORKBOOK_PLASMA.table)
      .maybeSingle();
    if (error || !Array.isArray(data?.raw)) return [];
    return (data!.raw as Array<Record<string, unknown>>)
      .filter((r) => r.Machine === WORKBOOK_PLASMA.machine)
      .map((r) => ({
        thicknessMm: Number(r.ThicknessMm),
        feedMmPerMin: Number(r.FeedMmPerMin),
        kerfMm: Number(r.KerfMm),
      }))
      .filter((r) => r.thicknessMm > 0 && r.feedMmPerMin > 0)
      .sort((a, b) => a.thicknessMm - b.thicknessMm);
  }

  async getPlasmaCutParams(
    machineName: string | null | undefined,
    grade: string | null | undefined,
    thicknessMm: number,
  ): Promise<PlasmaCutParams> {
    const powerWatts = await this.getPlasmaMachinePowerWatts(
      'plasmaCutMachine',
      machineName,
    );
    if (powerWatts == null)
      return { feedRateLargeFeaturesMmPerMin: 0, pierceTimeSec: 0, dataFound: false };
    return this.getPlasmaCutRateParams('PlasmaCut', powerWatts, grade, thicknessMm);
  }

  async getPlasmaPunchParams(
    machineName: string | null | undefined,
    grade: string | null | undefined,
    thicknessMm: number,
  ): Promise<PlasmaPunchParams> {
    const powerWatts = await this.getPlasmaMachinePowerWatts(
      'plasmaPunchMachine',
      machineName,
    );
    if (powerWatts == null)
      return { feedRateLargeFeaturesMmPerMin: 0, pierceTimeSec: 0, dataFound: false };
    return this.getPlasmaCutRateParams('PlasmaPunch', powerWatts, grade, thicknessMm);
  }

  @ReferenceMemo()
  async getRollBendingMachineParams(
    machineName: string | null | undefined,
  ): Promise<RollBendingMachineParams> {
    const noData: RollBendingMachineParams = {
      rollingSpeedMmPerSec: 0,
      prebendTimeSec: 0,
      dataFound: false,
    };
    if (!machineName) return noData;

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .eq('key', `rollBenderMachine:${machineName}`)
      .maybeSingle();
    if (error || !data?.raw) return noData;

    const rollingSpeed = data.raw.rolling_speed_mm_s;
    const prebendTime = data.raw.prebend_time_s;
    if (typeof rollingSpeed !== 'number' || rollingSpeed <= 0) return noData;

    return {
      rollingSpeedMmPerSec: rollingSpeed,
      prebendTimeSec: typeof prebendTime === 'number' ? prebendTime : 0,
      dataFound: true,
    };
  }

  @ReferenceMemo()
  async getProgressiveDieMachineSetupMin(
    machineName: string | null | undefined,
  ): Promise<number | null> {
    if (!machineName) return null;
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .eq('key', `progressiveDieMachine:${machineName}`)
      .maybeSingle();
    if (error || !data?.raw) return null;
    const setupTimeHr = data.raw.setup_time_hr;
    return typeof setupTimeHr === 'number' && setupTimeHr > 0 ? setupTimeHr * 60 : null;
  }

  @ReferenceMemo()
  async getMachineSelectionVariables(): Promise<
    Array<{ key: string; value: string | null }>
  > {
    const { data } = await this.referenceClient()
      .from('sm_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .in('key', [...SELECTION_POLICY_KEYS]);
    return ((data ?? []) as Array<{ key: string; value: unknown }>).map((r) => ({
      key: r.key,
      value: r.value == null ? null : String(r.value),
    }));
  }

  @ReferenceMemo()
  async getNumericVariables(keys: readonly string[]): Promise<Map<string, number>> {
    const { data, error } = await this.database
      .getPrivilegedClient('reference-data: sheet-metal lookup tables, global shared')
      .from('sm_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .in('key', [...keys]);
    const result = new Map<string, number>();
    if (error) return result;
    for (const r of data ?? []) {
      const v = Number(r.value);
      if (Number.isFinite(v)) result.set(r.key as string, v);
    }
    return result;
  }

  @ReferenceMemo()
  async getNominalSheetForMachine(
    machineName: string | null | undefined,
  ): Promise<{ widthMm: number; lengthMm: number } | null> {
    if (!machineName?.trim()) return null;
    const { data, error } = await this.machineReferenceRowsNamed(machineName);
    if (error || !data) return null;
    const nameLower = machineName.trim().toLowerCase();
    const sheets = data
      .filter(
        (r: any) =>
          String(r.raw?.name ?? '')
            .trim()
            .toLowerCase() === nameLower,
      )
      .map((r: any) => ({
        widthMm: Number(r.raw?.nominal_sheet_size_width_mm),
        lengthMm: Number(r.raw?.nominal_sheet_size_length_mm),
      }))
      .filter((s) => s.widthMm > 0 && s.lengthMm > 0);
    return sheets.length === 1 ? sheets[0]! : null;
  }

  private laserSheetSizesCache: { widthMm: number; lengthMm: number }[] | null = null;
  async getLaserNominalSheetSizes(): Promise<{ widthMm: number; lengthMm: number }[]> {
    if (this.laserSheetSizesCache) return this.laserSheetSizesCache;
    const { data, error } = await this.database
      .getPrivilegedClient('reference-data: sheet-metal lookup tables, global shared')
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .eq('raw->>machine_category', 'Fiber Laser Cutting Machine');
    if (error || !data) return [];
    const seen = new Map<string, { widthMm: number; lengthMm: number }>();
    for (const r of data as any[]) {
      const widthMm = Number(r.raw?.nominal_sheet_size_width_mm);
      const lengthMm = Number(r.raw?.nominal_sheet_size_length_mm);
      if (widthMm > 0 && lengthMm > 0)
        seen.set(`${widthMm}x${lengthMm}`, { widthMm, lengthMm });
    }
    this.laserSheetSizesCache = [...seen.values()];
    return this.laserSheetSizesCache;
  }

  private deslagAllowanceCache: Record<string, number> | null = null;
  async getDeslagSecPerMmByMachine(): Promise<Record<string, number>> {
    if (this.deslagAllowanceCache) return this.deslagAllowanceCache;
    const { data, error } = await this.database
      .getPrivilegedClient('reference-data: sheet-metal lookup tables, global shared')
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .eq('raw->>machine_category', 'Deslag Machine');
    if (error || !data) return {};
    const out: Record<string, number> = {};
    for (const r of data as any[]) {
      const name = String(r.raw?.name ?? '')
        .trim()
        .toLowerCase();
      const sPerMm = Number(r.raw?.perimeter_allowance_s_per_mm);
      if (name && sPerMm > 0) out[name] = sPerMm;
    }
    this.deslagAllowanceCache = out;
    return out;
  }

  @ReferenceMemo()
  async getStandardSheet(): Promise<{ widthMm: number; lengthMm: number } | null> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .in('key', ['standardSheetWidth', 'standardSheetLength']);
    if (error || !data) return null;
    const byKey = new Map(data.map((r) => [r.key as string, Number(r.value)]));
    const widthMm = byKey.get('standardSheetWidth');
    const lengthMm = byKey.get('standardSheetLength');
    return widthMm! > 0 && lengthMm! > 0
      ? { widthMm: widthMm!, lengthMm: lengthMm! }
      : null;
  }

  async getToolingAnnualVolumeThresholds(): Promise<{
    progressiveDie: number | null;
    stageTooling: number | null;
  }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .in('key', ['progDieAnnualVolumeLimit', 'stageToolingAnnualVolumeLimit']);
    if (error || !data?.length) return { progressiveDie: null, stageTooling: null };
    const byKey = new Map(data.map((r) => [r.key as string, Number(r.value)]));
    const progressiveDie = byKey.get('progDieAnnualVolumeLimit');
    const stageTooling = byKey.get('stageToolingAnnualVolumeLimit');
    return {
      progressiveDie:
        typeof progressiveDie === 'number' && Number.isFinite(progressiveDie)
          ? progressiveDie
          : null,
      stageTooling:
        typeof stageTooling === 'number' && Number.isFinite(stageTooling)
          ? stageTooling
          : null,
    };
  }

  async getProgressiveDieToolingVariables(): Promise<{
    dieBlockThicknessMm: number | null;
    dieBlockLengthAllowanceMm: number | null;
    dieBlockWidthAllowanceMm: number | null;
    heatTreatCostUsdPerKg: number | null;
    toolingMarkupPct: number | null;
    sgAndAPct: number | null;
    profitPct: number | null;
    dbCncSetupHrs: number | null;
    dbMillingHrs: number | null;
    dbCncHrsPerPocket: number | null;
    dbMilledPocketsPerDieBlock: number | null;
    dbGrindingHrsPerDieBlock: number | null;
    dbDrillingHrsPerDieBlock: number | null;
    dbWireEdmSetupHrs: number | null;
    designHoursPct: number | null;
    assemblyHoursPct: number | null;
    debugHoursPct: number | null;
    reworkHoursPct: number | null;
    progDieAssemblyDial: number | null;
  }> {
    const keys = [
      'dieBlockThickness',
      'dieBlockLengthAllowance',
      'dieBlockWidthAllowance',
      'stdHeatTreatCostPerKgProgDie',
      'orMarkupPercent',
      'percentSGandA',
      'percentProfit',
      'dbCncSetupHrs',
      'dbMillingHrs',
      'dbCncHrsPerPocket',
      'dbMilledPocketsPerDieBlock',
      'dbGrindingHrsPerDieBlock',
      'dbDrillingHrsPerDieBlock',
      'dbWireEdmSetupHrs',
      'orDesignPercent',
      'orAssemblyPercent',
      'orDebugPercent',
      'orReworkPercent',
      'assyHrsCompProgDie',
    ];
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .in('key', keys);
    const none = {
      dieBlockThicknessMm: null,
      dieBlockLengthAllowanceMm: null,
      dieBlockWidthAllowanceMm: null,
      heatTreatCostUsdPerKg: null,
      toolingMarkupPct: null,
      sgAndAPct: null,
      profitPct: null,
      dbCncSetupHrs: null,
      dbMillingHrs: null,
      dbCncHrsPerPocket: null,
      dbMilledPocketsPerDieBlock: null,
      dbGrindingHrsPerDieBlock: null,
      dbDrillingHrsPerDieBlock: null,
      dbWireEdmSetupHrs: null,
      designHoursPct: null,
      assemblyHoursPct: null,
      debugHoursPct: null,
      reworkHoursPct: null,
      progDieAssemblyDial: null,
    };
    if (error || !data?.length) return none;
    const byKey = new Map(data.map((r) => [r.key as string, Number(r.value)]));
    const num = (k: string) => {
      const v = byKey.get(k);
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    };
    const pct = (k: string) => {
      const v = num(k);
      return v === null ? null : v / 100;
    };
    return {
      dieBlockThicknessMm: num('dieBlockThickness'),
      dieBlockLengthAllowanceMm: num('dieBlockLengthAllowance'),
      dieBlockWidthAllowanceMm: num('dieBlockWidthAllowance'),
      heatTreatCostUsdPerKg: num('stdHeatTreatCostPerKgProgDie'),
      toolingMarkupPct: pct('orMarkupPercent'),
      sgAndAPct: num('percentSGandA'),
      profitPct: num('percentProfit'),
      dbCncSetupHrs: num('dbCncSetupHrs'),
      dbMillingHrs: num('dbMillingHrs'),
      dbCncHrsPerPocket: num('dbCncHrsPerPocket'),
      dbMilledPocketsPerDieBlock: num('dbMilledPocketsPerDieBlock'),
      dbGrindingHrsPerDieBlock: num('dbGrindingHrsPerDieBlock'),
      dbDrillingHrsPerDieBlock: num('dbDrillingHrsPerDieBlock'),
      dbWireEdmSetupHrs: num('dbWireEdmSetupHrs'),
      designHoursPct: pct('orDesignPercent'),
      assemblyHoursPct: pct('orAssemblyPercent'),
      debugHoursPct: pct('orDebugPercent'),
      reworkHoursPct: pct('orReworkPercent'),
      progDieAssemblyDial: num('assyHrsCompProgDie'),
    };
  }

  @ReferenceMemo()
  async getToolingComponentCosts(): Promise<
    Array<{
      componentName: string;
      model: string | null;
      sizeMm: number | null;
      costUsd: number;
      weightKg: number | null;
    }>
  > {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_lookup_tooling_component_costs')
      .select('component_name, model, size_mm, cost_usd, weight_kg');
    if (error || !data?.length) return [];
    return data.map((r: any) => ({
      componentName: r.component_name as string,
      model: (r.model ?? null) as string | null,
      sizeMm: r.size_mm != null ? Number(r.size_mm) : null,
      costUsd: Number(r.cost_usd),
      weightKg: r.weight_kg != null ? Number(r.weight_kg) : null,
    }));
  }

  @ReferenceMemo()
  async getToolingCoatingCostPerKg(
    toolMaterial: string,
    coatingType: string,
  ): Promise<number | null> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_lookup_tooling_coating_cost')
      .select('coating_cost_usd_per_kg')
      .eq('tool_material', toolMaterial)
      .eq('coating_type', coatingType)
      .maybeSingle();
    if (error || !data) return null;
    const v = Number(data.coating_cost_usd_per_kg);
    return Number.isFinite(v) ? v : null;
  }

  @ReferenceMemo()
  async getRouterMachineParams(
    machineName: string | null | undefined,
  ): Promise<RouterCutParams> {
    const noData: RouterCutParams = { cuttingSpeedMmPerMin: 0, dataFound: false };
    if (!machineName) return noData;
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data, error } = await db
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'machine')
      .eq('key', `routerMachine:${machineName}`)
      .maybeSingle();
    const feedMmPerSec = data?.raw?.feed_rate_mm_s;
    if (error || typeof feedMmPerSec !== 'number' || feedMmPerSec <= 0) return noData;
    return { cuttingSpeedMmPerMin: feedMmPerSec * 60, dataFound: true };
  }

  @ReferenceMemo()
  async getHandlingTime(
    weightKg: number,
  ): Promise<{ minutes: number; dataFound: boolean; row?: LookupRowKeys }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_handling_time')
      .select('weight_max_kg, handling_min')
      .gte('weight_max_kg', weightKg)
      .order('weight_max_kg', { ascending: true })
      .limit(1);

    if (!data?.length) {
      const { data: last } = await db
        .from('sm_lookup_handling_time')
        .select('weight_max_kg, handling_min')
        .order('weight_max_kg', { ascending: false })
        .limit(1);
      return last?.[0]
        ? {
            minutes: Number(last[0].handling_min),
            dataFound: true,
            row: { weight_max_kg: Number(last[0].weight_max_kg) },
          }
        : { minutes: 0, dataFound: false };
    }
    return {
      minutes: Number(data[0].handling_min),
      dataFound: true,
      row: { weight_max_kg: Number(data[0].weight_max_kg) },
    };
  }

  @ReferenceMemo()
  async getToolSetupTime(
    type: 'press' | 'brake',
    keyValue: number,
  ): Promise<{ minutes: number; dataFound: boolean; row?: LookupRowKeys }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_tool_setup')
      .select('key_value, loading_time_min')
      .eq('setup_type', type)
      .order('key_value', { ascending: true });

    if (!data?.length) {
      return { minutes: 0, dataFound: false };
    }

    const rows = data.map((r) => ({
      kv: Number(r.key_value),
      t: Number(r.loading_time_min),
    }));
    const best = rows.reduce(
      (b, r) => (Math.abs(r.kv - keyValue) < Math.abs(b.kv - keyValue) ? r : b),
      rows[0],
    );
    return {
      minutes: best.t,
      dataFound: true,
      row: { setup_type: type, key_value: best.kv },
    };
  }

  @ReferenceMemo()
  async getManualStrokeTime(
    thicknessMm: number,
    tonnage: number,
    complexity: 'simple' | 'complex',
  ): Promise<{
    secondsPerBend: number;
    dataFound: boolean;
    resolution: LookupResolution;
    roundedFromTonnage: number | null;
  }> {
    const table = 'sm_lookup_manual_stroke';
    const exactPolicy = await this.resolveLookupPolicy(table, 'EXACT_MATCH');
    const { tonnage: roundedTonnage, roundedFrom: roundedFromTonnage } =
      resolveNearestStandardTonnageClass(tonnage);
    tonnage = roundedTonnage;
    const queryParams: LookupQueryParam[] = [
      { column: 'thickness_mm', value: thicknessMm, unit: 'mm' },
      { column: 'tonnage', value: tonnage, unit: 'T' },
      { column: 'complexity', value: complexity },
    ];
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_manual_stroke')
      .select('thickness_mm, tonnage, complexity, stroke_time_sec')
      .eq('complexity', complexity);

    if (!data?.length) {
      return {
        secondsPerBend: 0,
        dataFound: false,
        resolution: {
          table,
          policy: exactPolicy,
          queryParams,
          matchedRow: null,
          nearestRows: [],
        },
        roundedFromTonnage,
      };
    }

    const rows = data.map((r) => ({
      thickness_mm: Number(r.thickness_mm),
      tonnage: Number(r.tonnage),
      complexity: String(r.complexity),
      stroke_time_sec: Number(r.stroke_time_sec),
    }));

    const toTableRow = (
      r: (typeof rows)[number],
      matchedDimensions: number,
    ): LookupTableRow => ({
      columns: {
        thickness_mm: r.thickness_mm,
        tonnage: r.tonnage,
        complexity: r.complexity,
        stroke_time_sec: r.stroke_time_sec,
      },
      matchedDimensions,
      totalDimensions: 3,
    });

    const EPS = 0.01;

    const exactRow = rows.find(
      (r) =>
        Math.abs(r.thickness_mm - thicknessMm) < EPS &&
        Math.abs(r.tonnage - tonnage) < EPS,
    );
    if (exactRow) {
      return {
        secondsPerBend: exactRow.stroke_time_sec,
        dataFound: true,
        resolution: {
          table,
          policy: exactPolicy,
          queryParams,
          matchedRow: toTableRow(exactRow, 3),
          nearestRows: [],
        },
        roundedFromTonnage,
      };
    }

    const tonnageRows = rows.filter((r) => Math.abs(r.tonnage - tonnage) < EPS);
    if (tonnageRows.length === 0) {
      const thicknesses = rows.map((r) => r.thickness_mm);
      const tonnages = rows.map((r) => r.tonnage);
      const thickSpan = Math.max(
        1e-6,
        Math.max(...thicknesses) - Math.min(...thicknesses),
      );
      const tonSpan = Math.max(1e-6, Math.max(...tonnages) - Math.min(...tonnages));
      const nearestRows: LookupTableRow[] = [...rows]
        .sort((a, b) => {
          const da =
            ((a.thickness_mm - thicknessMm) / thickSpan) ** 2 +
            ((a.tonnage - tonnage) / tonSpan) ** 2;
          const db_ =
            ((b.thickness_mm - thicknessMm) / thickSpan) ** 2 +
            ((b.tonnage - tonnage) / tonSpan) ** 2;
          return da - db_;
        })
        .slice(0, 3)
        .map((r) =>
          toTableRow(r, 1 + (Math.abs(r.thickness_mm - thicknessMm) < EPS ? 1 : 0)),
        );
      return {
        secondsPerBend: 0,
        dataFound: false,
        resolution: {
          table,
          policy: exactPolicy,
          queryParams,
          matchedRow: null,
          nearestRows,
        },
        roundedFromTonnage,
      };
    }

    const sortedByThickness = [...tonnageRows].sort(
      (a, b) => a.thickness_mm - b.thickness_mm,
    );
    const lower = [...sortedByThickness]
      .reverse()
      .find((r) => r.thickness_mm <= thicknessMm);
    const upper = sortedByThickness.find((r) => r.thickness_mm >= thicknessMm);
    if (lower && upper && lower.thickness_mm !== upper.thickness_mm) {
      const fraction =
        (thicknessMm - lower.thickness_mm) / (upper.thickness_mm - lower.thickness_mm);
      const interpolatedSec =
        lower.stroke_time_sec +
        fraction * (upper.stroke_time_sec - lower.stroke_time_sec);
      const interpolatedRow: LookupTableRow = {
        columns: {
          thickness_mm: thicknessMm,
          tonnage,
          complexity,
          stroke_time_sec: Math.round(interpolatedSec * 100) / 100,
          interpolated_between_thickness_mm: `${lower.thickness_mm}-${upper.thickness_mm}`,
        },
        matchedDimensions: 3,
        totalDimensions: 3,
      };
      return {
        secondsPerBend: interpolatedSec,
        dataFound: true,
        resolution: {
          table,
          policy: 'INTERPOLATE',
          queryParams,
          matchedRow: interpolatedRow,
          nearestRows: [toTableRow(lower, 2), toTableRow(upper, 2)],
        },
        roundedFromTonnage,
      };
    }

    // negative extrapolated result) still falls through to the report below.
    const sortedForExtrapolation = sortedByThickness;
    if (sortedForExtrapolation.length >= 2) {
      const belowMin = thicknessMm < sortedForExtrapolation[0].thickness_mm;
      const aboveMax =
        thicknessMm >
        sortedForExtrapolation[sortedForExtrapolation.length - 1].thickness_mm;
      const anchor = belowMin
        ? [sortedForExtrapolation[0], sortedForExtrapolation[1]]
        : aboveMax
          ? [
              sortedForExtrapolation[sortedForExtrapolation.length - 2],
              sortedForExtrapolation[sortedForExtrapolation.length - 1],
            ]
          : null;
      if (anchor) {
        const [a, b] = anchor;
        const slope =
          (b.stroke_time_sec - a.stroke_time_sec) / (b.thickness_mm - a.thickness_mm);
        const extrapolatedSec =
          a.stroke_time_sec + slope * (thicknessMm - a.thickness_mm);
        if (Number.isFinite(extrapolatedSec) && extrapolatedSec > 0) {
          const extrapolatedRow: LookupTableRow = {
            columns: {
              thickness_mm: thicknessMm,
              tonnage,
              complexity,
              stroke_time_sec: Math.round(extrapolatedSec * 100) / 100,
              extrapolated_from_thickness_mm: `${a.thickness_mm}-${b.thickness_mm}`,
            },
            matchedDimensions: 3,
            totalDimensions: 3,
          };
          return {
            secondsPerBend: extrapolatedSec,
            dataFound: true,
            resolution: {
              table,
              policy: 'INTERPOLATE',
              queryParams,
              matchedRow: extrapolatedRow,
              nearestRows: [toTableRow(a, 2), toTableRow(b, 2)],
            },
            roundedFromTonnage,
          };
        }
      }
    }

    const nearestRows: LookupTableRow[] = [...tonnageRows]
      .sort(
        (a, b) =>
          Math.abs(a.thickness_mm - thicknessMm) - Math.abs(b.thickness_mm - thicknessMm),
      )
      .slice(0, 3)
      .map((r) => toTableRow(r, 2));
    return {
      secondsPerBend: 0,
      dataFound: false,
      resolution: {
        table,
        policy: exactPolicy,
        queryParams,
        matchedRow: null,
        nearestRows,
      },
      roundedFromTonnage,
    };
  }

  @ReferenceMemo()
  async getBendCycleTimeForMachine(
    machineName: string | null | undefined,
  ): Promise<{ secondsPerBend: number | null; dataFound: boolean }> {
    const empty = { secondsPerBend: null, dataFound: false };
    if (!machineName?.trim()) return empty;

    const { data, error } = await this.machineReferenceRowsNamed(machineName);
    if (error || !data) return empty;

    const nameLower = machineName.trim().toLowerCase();
    const matches = data.filter(
      (r: any) =>
        String(r.raw?.name ?? '')
          .trim()
          .toLowerCase() === nameLower && typeof r.raw?.bend_cycle_time_s === 'number',
    );
    if (matches.length !== 1) return empty;

    const val = matches[0].raw?.bend_cycle_time_s;
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return empty;
    return { secondsPerBend: val, dataFound: true };
  }

  @ReferenceMemo()
  async getManualStrokeTimeForPressBrake(
    thicknessMm: number,
    tonnage: number,
    complexity: 'simple' | 'complex',
    machineName: string | null | undefined,
  ): Promise<
    Awaited<ReturnType<SheetMetalLookupService['getManualStrokeTime']>> & {
      fromMachineSpec: boolean;
    }
  > {
    const [generic, real] = await Promise.all([
      this.getManualStrokeTime(thicknessMm, tonnage, complexity),
      this.getBendCycleTimeForMachine(machineName),
    ]);
    if (!real.dataFound || real.secondsPerBend == null)
      return { ...generic, fromMachineSpec: false };
    return {
      ...generic,
      secondsPerBend: real.secondsPerBend,
      dataFound: true,
      fromMachineSpec: true,
    };
  }

  @ReferenceMemo()
  async getSamplingRate(lotSize: number): Promise<{ rate: number; dataFound: boolean }> {
    if (lotSize <= 0) return { rate: 0, dataFound: false };

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_sampling_plan')
      .select('batch_size_from, batch_size_to, sample_qty_l2')
      .lte('batch_size_from', lotSize)
      .gte('batch_size_to', lotSize)
      .limit(1);

    if (!data?.length || data[0].sample_qty_l2 == null) {
      return { rate: 0, dataFound: false };
    }
    return {
      rate: Math.min(1, Number(data[0].sample_qty_l2) / lotSize),
      dataFound: true,
    };
  }

  @ReferenceMemo()
  async getInspectionTime(
    complexity: 'simple' | 'inter' | 'complex',
  ): Promise<{ minutes: number; dataFound: boolean }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_inspection_time')
      .select('inspection_min')
      .eq('complexity', complexity)
      .limit(1);

    if (!data?.length || data[0].inspection_min == null) {
      return { minutes: 0, dataFound: false };
    }
    return { minutes: Number(data[0].inspection_min), dataFound: true };
  }

  @ReferenceMemo()
  async getOpSetupTimes(): Promise<{
    minutes: Map<string, number>;
    dataFound: Set<string>;
  }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_op_setup_time')
      .select('operation, setup_min');

    const minutes = new Map<string, number>();
    const dataFound = new Set<string>();
    for (const r of data ?? []) {
      if (r.setup_min == null) continue;
      minutes.set(r.operation, Number(r.setup_min));
      dataFound.add(r.operation);
    }
    return { minutes, dataFound };
  }

  resolveOpSetupMin(
    resolved: { minutes: Map<string, number>; dataFound: Set<string> },
    operation: string,
  ): { minutes: number | null; dataFound: boolean } {
    if (resolved.dataFound.has(operation))
      return { minutes: resolved.minutes.get(operation)!, dataFound: true };
    return { minutes: null, dataFound: false };
  }

  @ReferenceMemo()
  async getInspectionOperationDefaults(): Promise<
    import('../../shared/process/inspection-engine').InspectionOperationDefaultRow[]
  > {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db.from('inspection_operation_defaults').select('*');
    return (data ?? []).map((r: any) => ({
      feature: r.feature,
      method: r.method,
      cycle_time_sec: Number(r.cycle_time_sec),
      sampling_default: r.sampling_default ?? null,
      equipment: r.equipment ?? null,
      source: typeof r.source === 'string' && r.source.trim() ? r.source.trim() : null,
    }));
  }

  @ReferenceMemo()
  async getWaterjetAbrasiveRate(
    pumpTier = '50hp_60kpsi',
  ): Promise<{ kgPerMin: number; dataFound: boolean }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_waterjet_abrasive_rate')
      .select('abrasive_kg_per_min')
      .eq('pump_tier', pumpTier)
      .limit(1);

    if (!data?.length || data[0].abrasive_kg_per_min == null) {
      return { kgPerMin: 0, dataFound: false };
    }
    return { kgPerMin: Number(data[0].abrasive_kg_per_min), dataFound: true };
  }

  async getWaterjetAbrasiveRateForMachine(
    machineName: string | null | undefined,
  ): Promise<{ kgPerMin: number; dataFound: boolean }> {
    const empty = { kgPerMin: 0, dataFound: false };
    if (!machineName?.trim()) return empty;

    const { data, error } = await this.machineReferenceRowsNamed(machineName);
    if (error || !data) return empty;

    const nameLower = machineName.trim().toLowerCase();
    const matches = data.filter(
      (r: any) =>
        String(r.raw?.name ?? '')
          .trim()
          .toLowerCase() === nameLower &&
        typeof r.raw?.abrasive_flow_rate_kg_min === 'number',
    );
    if (matches.length !== 1) return empty;

    const rate = matches[0].raw?.abrasive_flow_rate_kg_min;
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return empty;
    return { kgPerMin: rate, dataFound: true };
  }

  async getWaterjetNozzleDelaySec(
    machineName: string | null | undefined,
  ): Promise<number | null> {
    if (!machineName?.trim()) return null;
    const { data, error } = await this.machineReferenceRowsNamed(machineName);
    if (error || !data) return null;
    const nameLower = machineName.trim().toLowerCase();
    const matches = data.filter(
      (r: any) =>
        String(r.raw?.name ?? '')
          .trim()
          .toLowerCase() === nameLower && typeof r.raw?.nozzle_delay_s === 'number',
    );
    const delay = matches.length === 1 ? matches[0].raw?.nozzle_delay_s : null;
    return typeof delay === 'number' && Number.isFinite(delay) && delay > 0
      ? delay
      : null;
  }

  async getWaterjetMixingTubeMm(
    machineName: string | null | undefined,
  ): Promise<number | null> {
    if (!machineName?.trim()) return null;
    const { data, error } = await this.machineReferenceRowsNamed(machineName);
    if (error || !data) return null;
    const nameLower = machineName.trim().toLowerCase();
    const matches = data.filter(
      (r: any) =>
        String(r.raw?.name ?? '')
          .trim()
          .toLowerCase() === nameLower &&
        typeof r.raw?.mixing_tube_diameter_mm === 'number',
    );
    const tube = matches.length === 1 ? matches[0].raw?.mixing_tube_diameter_mm : null;
    return typeof tube === 'number' && Number.isFinite(tube) && tube > 0 ? tube : null;
  }

  async getRollBendingCycleTime(
    machineName: string | null | undefined,
    developedLengthMm: number,
    thicknessMm: number,
    targetDiameterMm: number,
  ): Promise<{
    secondsPerPart: number | null;
    passMode: 'single' | 'multi' | null;
    capable: boolean;
    dataFound: boolean;
    gapReason?: string;
  }> {
    const empty = {
      secondsPerPart: null,
      passMode: null,
      capable: false,
      dataFound: false,
    };
    if (!machineName?.trim()) return empty;
    if (!(developedLengthMm > 0) || !(thicknessMm > 0) || !(targetDiameterMm > 0))
      return empty;

    const { data, error } = await this.machineReferenceRowsNamed(machineName);
    if (error || !data) return empty;

    const nameLower = machineName.trim().toLowerCase();
    const matches = data.filter(
      (r: any) =>
        String(r.raw?.name ?? '')
          .trim()
          .toLowerCase() === nameLower && typeof r.raw?.rolling_speed_mm_s === 'number',
    );
    if (matches.length !== 1) return empty;

    const raw = matches[0].raw ?? {};
    const numOrNull = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
    const rollingSpeedMmS = numOrNull(raw.rolling_speed_mm_s);
    const prebendTimeS = numOrNull(raw.prebend_time_s) ?? 0;
    const maxSinglePassThicknessMm = numOrNull(raw.max_single_pass_thickness_mm);
    const minSinglePassDiameterMm = numOrNull(raw.min_single_pass_diameter_mm);
    const maxMultiPassThicknessMm = numOrNull(raw.max_multi_pass_thickness_mm);
    const minMultiPassDiameterMm = numOrNull(raw.min_multi_pass_diameter_mm);

    if (rollingSpeedMmS == null) return empty;

    const singlePassCapable =
      maxSinglePassThicknessMm != null &&
      minSinglePassDiameterMm != null &&
      thicknessMm <= maxSinglePassThicknessMm &&
      targetDiameterMm >= minSinglePassDiameterMm;
    const multiPassCapable =
      maxMultiPassThicknessMm != null &&
      minMultiPassDiameterMm != null &&
      thicknessMm <= maxMultiPassThicknessMm &&
      targetDiameterMm >= minMultiPassDiameterMm;

    if (singlePassCapable) {
      const rollingTimeS = developedLengthMm / rollingSpeedMmS;
      const secondsPerPart = rollingTimeS + prebendTimeS * 2;
      return { secondsPerPart, passMode: 'single', capable: true, dataFound: true };
    }
    if (multiPassCapable) {
      return {
        secondsPerPart: null,
        passMode: 'multi',
        capable: true,
        dataFound: true,
        gapReason:
          'Part requires multiple rolling passes — real pass-count model not yet available (depends on target curvature vs. roll diameter and springback, not derivable from current data).',
      };
    }
    return {
      secondsPerPart: null,
      passMode: null,
      capable: false,
      dataFound: true,
      gapReason: `Exceeds this machine's real capability: thickness ${thicknessMm}mm / diameter ${targetDiameterMm}mm is outside both single-pass and multi-pass limits on file.`,
    };
  }

  @ReferenceMemo()
  async getHandlingAllowanceUsd(
    machineClass: string,
    partWeightKg: number,
  ): Promise<{ allowanceUsd: number; dataFound: boolean }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_handling_allowance_rates')
      .select('weight_kg_max, allowance_usd')
      .eq('machine_class', machineClass)
      .order('weight_kg_max', { ascending: true });

    if (!data?.length) {
      return { allowanceUsd: 0, dataFound: false };
    }
    const hit = data.find((r) => partWeightKg <= Number(r.weight_kg_max));
    const row = hit ?? data[data.length - 1]!;
    return { allowanceUsd: Number(row.allowance_usd), dataFound: true };
  }

  @ReferenceMemo()
  async getWaterjetNozzleCostPerHr(
    nozzleGrade = 'Mid-Life Composite Carbide',
  ): Promise<{ costPerHr: number; dataFound: boolean }> {
    const { data } = await this.database
      .getPrivilegedClient('reference-data: sheet-metal lookup tables, global shared')
      .from('sm_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .or(
        'key.like.tblWaterjetAbrasiveNozzle:%,key.eq.lookup_tables_combined__tblWaterjetAbrasiveNozzle',
      );
    const entries = (data ?? []).flatMap((r: any) =>
      Array.isArray(r.raw?.rows) ? r.raw.rows : [r.raw],
    );
    const nozzle = entries.find((r: any) => r?.['Nozzle Type'] === nozzleGrade);
    const costUsd = Number(nozzle?.['Nozzle Cost (USD)']);
    const lifeHours = Number(nozzle?.['Nozzle Life (hr)']);
    if (!(costUsd > 0) || !(lifeHours > 0)) return { costPerHr: 0, dataFound: false };
    return { costPerHr: costUsd / lifeHours, dataFound: true };
  }

  @ReferenceMemo()
  async getDeburrRate(
    materialFamily = '__default__',
  ): Promise<{ secPerMetre: number; secPerPierce: number; dataFound: boolean }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_deburr_rate')
      .select('sec_per_metre, sec_per_pierce')
      .eq('material_family', materialFamily)
      .limit(1);

    if (!data?.length) {
      return { secPerMetre: 0, secPerPierce: 0, dataFound: false };
    }
    return {
      secPerMetre: Number(data[0].sec_per_metre),
      secPerPierce: Number(data[0].sec_per_pierce),
      dataFound: true,
    };
  }

  async getCounterboreCycleTimes(
    diametersMm: number[],
  ): Promise<Map<number, { seconds: number; dataFound: boolean }>> {
    const result = new Map<number, { seconds: number; dataFound: boolean }>();
    if (diametersMm.length === 0) return result;

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_counterbore')
      .select('diameter_mm, cycle_time_sec')
      .order('diameter_mm', { ascending: true });

    if (!data?.length) {
      for (const d of diametersMm) result.set(d, { seconds: 0, dataFound: false });
      return result;
    }
    const rows = data.map((r) => ({
      d: Number(r.diameter_mm),
      sec: Number(r.cycle_time_sec),
    }));
    for (const d of diametersMm) {
      const best = rows.reduce(
        (b, r) => (Math.abs(r.d - d) < Math.abs(b.d - d) ? r : b),
        rows[0],
      );
      result.set(d, { seconds: best.sec, dataFound: true });
    }
    return result;
  }

  async getCountersinkCycleTimes(
    diametersMm: number[],
  ): Promise<Map<number, { seconds: number; dataFound: boolean }>> {
    const result = new Map<number, { seconds: number; dataFound: boolean }>();
    if (diametersMm.length === 0) return result;

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_countersink')
      .select('diameter_mm, cycle_time_sec')
      .order('diameter_mm', { ascending: true });

    if (!data?.length) {
      for (const d of diametersMm) result.set(d, { seconds: 0, dataFound: false });
      return result;
    }
    const rows = data.map((r) => ({
      d: Number(r.diameter_mm),
      sec: Number(r.cycle_time_sec),
    }));
    for (const d of diametersMm) {
      const best = rows.reduce(
        (b, r) => (Math.abs(r.d - d) < Math.abs(b.d - d) ? r : b),
        rows[0],
      );
      result.set(d, { seconds: best.sec, dataFound: true });
    }
    return result;
  }

  @ReferenceMemo({
    cacheable: (v) => [...(v as Map<number, unknown>).values()].some((m) => m !== null),
  })
  async getPemMatches(
    holeDiametersMm: number[],
    sheetThicknessMm: number,
  ): Promise<
    Map<
      number,
      {
        partSpec: string;
        insertionCycleSec: number;
        row: {
          hole_diameter_mm: number;
          sheet_thickness_mm: number;
          pem_part_spec: string;
        };
      } | null
    >
  > {
    const result = new Map<
      number,
      {
        partSpec: string;
        insertionCycleSec: number;
        row: {
          hole_diameter_mm: number;
          sheet_thickness_mm: number;
          pem_part_spec: string;
        };
      } | null
    >();
    if (holeDiametersMm.length === 0) return result;

    const db = this.database.getPrivilegedClient(
      'reference-data: sheet-metal lookup tables, global shared',
    );
    const { data } = await db
      .from('sm_lookup_pem_hardware')
      .select('hole_diameter_mm, sheet_thickness_mm, pem_part_spec, insertion_cycle_sec');

    if (!data?.length) {
      for (const d of holeDiametersMm) result.set(d, null);
      return result;
    }
    const DIAM_TOL_MM = 0.3;
    const THICK_TOL_MM = 0.3;
    for (const d of holeDiametersMm) {
      const match = data.find(
        (r) =>
          Math.abs(Number(r.hole_diameter_mm) - d) <= DIAM_TOL_MM &&
          Math.abs(Number(r.sheet_thickness_mm) - sheetThicknessMm) <= THICK_TOL_MM,
      );
      result.set(
        d,
        match
          ? {
              partSpec: match.pem_part_spec,
              insertionCycleSec: Number(match.insertion_cycle_sec) || 0,
              row: {
                hole_diameter_mm: Number(match.hole_diameter_mm),
                sheet_thickness_mm: Number(match.sheet_thickness_mm),
                pem_part_spec: match.pem_part_spec,
              },
            }
          : null,
      );
    }
    return result;
  }
}
