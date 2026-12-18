import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../../../common/database/database.service';
import {
  resolveGaugeRule,
  resolveInstruments,
  type GaugeRule,
  type Instrument,
} from '../../shared/inspection/gauge-selection';
import {
  resolveCheckTimes,
  type CheckTime,
} from '../../shared/inspection/inspection-time';

import type { MaterialClass } from '../process/cost-machining-engine';
import type { MillingFinishingRow } from '../operation/operation-sequencer';
import type { WorkbookTable } from './workbook-cutting-data';
import type {
  HobbingReference,
  KeywayBroachReference,
  RotaryBroachReference,
  SurfaceGrindingParams,
} from '../calculators/machining-lookup-seeds';
import type { GearQualityRow } from '../operation/gear-routing';
import {
  MACHINING_MATERIAL,
  nearestByHardness,
  nearestByDiameterThenHardness,
  nearestByDiameterKey,
} from './machining-material-hardness';
import { readAllRows } from '../../../../../common/database/read-all-rows';
import { MACHINING_REFERENCE_SOURCE_VERSION } from './machining-lookup-tables';
import type {
  WorkholderInstall,
  WorkholdingReference,
  WorkholdingRule,
} from '../workholding/workholding-selection';
import type { WorkholdingItemPrice } from '../workholding/workholding-tooling';
import { rowKeys } from '../calculators/machining-source-refs';
import {
  SETUP_AXIS_VARIABLE_KEYS,
  resolveSetupAxisRule,
  type SetupAxisRule,
} from '../setup-axis-rule';
import { ReferenceMemo } from '../../../../../common/cache/reference-memo';
import {
  SELECTION_POLICY_KEYS,
  type PolicyVariableRow,
} from '../../shared/capability/machine-selection/selection-policy';
import {
  CAPABILITY_GTOL_TABLE,
  CAPABILITY_RULES_SOURCE_VERSION,
  CAPABILITY_VARIABLE_KEYS,
  resolveMachiningCapabilityRules,
  type MachiningCapabilityRules,
} from '../capability-rules';
import { resolveMaterialClassRules, type MaterialClassRule } from '../material-class';

export { MACHINING_MATERIAL, nearestByHardness, nearestByDiameterThenHardness };

interface DrillingPhysicsParams {
  cuttingSpeedMPerMin: number;
  feedMmPerRev: number;
  dataFound: boolean;
}

interface CounterboreParams {
  cuttingSpeedMPerMin: number;
  feedMmPerRev: number;
  depthMaxMm: number | null;
  dataFound: boolean;
}

interface ReamParams {
  cuttingSpeedMPerMin: number;
  feedMm: number;
  dataFound: boolean;
}

interface EdgeToolParams {
  linearSpeedMmPerSec: number;
  dataFound: boolean;
  materialCutCode?: string;
  match?: { table: string; row: Record<string, string | number> };
}

interface CylindricalGrindingParams {
  wheelSpeedMS: number;
  workSpeedMMin: number;
  roughInfeedMm: number;
  finishInfeedMm: number;
  roughAxialFeedRevMm: number;
  finishAxialFeedRevMm: number;
  dataFound: boolean;
  materialCutCode?: string;
  match?: { table: GrindingTable; row: Record<string, string | number> };
}

type GrindingTable = 'tblCylindricalGrinding' | 'tblInternalGrinding';
const GRINDING_COLUMNS: Record<
  GrindingTable,
  {
    code: string;
    wheelSpeed: string;
    workSpeed: string;
    roughInfeed: string;
    finishInfeed: string;
    roughAxialFeed: string;
    finishAxialFeed: string;
  }
> = {
  tblCylindricalGrinding: {
    code: 'material_cut_code_name',
    wheelSpeed: 'wheel_speed_m_s',
    workSpeed: 'work_speed_m_min',
    roughInfeed: 'rough_infeed_mm',
    finishInfeed: 'finish_infeed_mm',
    roughAxialFeed: 'rough_axial_feed_rev_1',
    finishAxialFeed: 'finish_axial_feed_rev_1',
  },
  tblInternalGrinding: {
    code: 'Material Cut Code Name',
    wheelSpeed: 'Wheel Speed (m / s)',
    workSpeed: 'Work Speed (m / min)',
    roughInfeed: 'Rough Infeed (mm)',
    finishInfeed: 'Finish Infeed (mm)',
    roughAxialFeed: 'Rough Axial Feed (rev^-1)',
    finishAxialFeed: 'Finish Axial Feed (rev^-1)',
  },
};

interface WireEdmParams {
  roughFeedRateMmPerMin: number;
  finishFeedRateMmPerMin: number;
  dataFound: boolean;
  materialCutCode?: string;
}

export function edgeDeburrRow(
  rows: any[],
  toolType: string | null | undefined,
  materialClass: MaterialClass,
): any | null {
  if (!toolType) return null;
  const row = nearestByHardness(
    rows.filter((r) => r.tool_type === toolType),
    MACHINING_MATERIAL[materialClass],
  );
  return row && typeof row.linear_speed_mm_s === 'number' ? row : null;
}

@Injectable()
export class MachiningLookupService {
  constructor(private readonly database: DatabaseService) {}

  private get referenceDb() {
    return this.database.getPrivilegedClient(
      'reference-data: machining lookup tables, global shared',
    );
  }

  private tableCache = new Map<string, any>();

  private async loadTable(key: string): Promise<any[] | null> {
    if (this.tableCache.has(key)) return this.tableCache.get(key) as any[] | null;
    const db = this.referenceDb;
    const { data, error } = await db
      .from('machining_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .eq('key', key)
      .maybeSingle();
    if (error || !data?.raw) return null;
    const raw = data.raw as any;
    const rows: any[] | null = Array.isArray(raw)
      ? raw
      : Array.isArray(raw.rows)
        ? raw.rows
        : null;
    if (rows) this.tableCache.set(key, rows);
    return rows;
  }

  private async loadObjectTable(key: string): Promise<any | null> {
    if (this.tableCache.has(key)) return this.tableCache.get(key);
    const db = this.referenceDb;
    const { data, error } = await db
      .from('machining_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .eq('key', key)
      .maybeSingle();
    if (error) return null;
    const raw =
      data?.raw && typeof data.raw === 'object' && !Array.isArray(data.raw)
        ? data.raw
        : null;
    if (raw) this.tableCache.set(key, raw);
    return raw;
  }

  async getWorkbookTable<T>(key: WorkbookTable): Promise<T[] | null> {
    return (await this.loadTable(key)) as T[] | null;
  }

  private setupAxisRule: { rule: SetupAxisRule | null; missing: string[] } | null = null;

  async getSetupAxisRule(): Promise<{ rule: SetupAxisRule | null; missing: string[] }> {
    if (this.setupAxisRule) return this.setupAxisRule;
    const { data, error } = await this.referenceDb
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .in('key', [...SETUP_AXIS_VARIABLE_KEYS]);
    if (error) return { rule: null, missing: [...SETUP_AXIS_VARIABLE_KEYS] };
    this.setupAxisRule = resolveSetupAxisRule(data ?? []);
    return this.setupAxisRule;
  }

  private deburrPassesPerEdge: number | null = null;
  async getDeburrPassesPerEdge(): Promise<number | null> {
    if (this.deburrPassesPerEdge != null) return this.deburrPassesPerEdge;
    const { data, error } = await this.referenceDb
      .from('machining_reference_data')
      .select('value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .eq('key', 'defaultNumDeburrPassesEdge')
      .maybeSingle();
    const passes = Number((data as any)?.value);
    if (error || !(passes > 0)) return null;
    this.deburrPassesPerEdge = passes;
    return passes;
  }

  private capabilityRules: {
    rules: MachiningCapabilityRules | null;
    missing: string[];
  } | null = null;

  async getCapabilityRules(): Promise<{
    rules: MachiningCapabilityRules | null;
    missing: string[];
  }> {
    if (this.capabilityRules) return this.capabilityRules;
    const { data, error } = await this.referenceDb
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', CAPABILITY_RULES_SOURCE_VERSION)
      .in('key', [...CAPABILITY_VARIABLE_KEYS]);
    const gtol = await this.loadTable(CAPABILITY_GTOL_TABLE);
    if (error || gtol == null) {
      return {
        rules: null,
        missing: [
          error
            ? `variables (${error.message})`
            : `${CAPABILITY_GTOL_TABLE} (not staged)`,
        ],
      };
    }
    this.capabilityRules = resolveMachiningCapabilityRules(data ?? [], gtol);
    return this.capabilityRules;
  }

  private operationCatalog: string[] | null = null;
  async getOperationCatalog(): Promise<string[] | null> {
    if (this.operationCatalog) return this.operationCatalog;
    const db = this.referenceDb;
    const { data, error } = await readAllRows<{ key: string }>((from, to) =>
      db
        .from('machining_reference_data')
        .select('key')
        .eq('category', 'operation')
        .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
        .order('id')
        .range(from, to),
    );
    if (error || !data.length) return null;
    this.operationCatalog = data.map((r) => r.key);
    return this.operationCatalog;
  }

  async getMaterialClassRules(): Promise<MaterialClassRule[]> {
    return resolveMaterialClassRules(await this.loadTable('material_machining_class'));
  }

  async getMillingRemovalRate(materialClass: MaterialClass): Promise<number | null> {
    const row = ((await this.loadTable('tblMillingRemovalRate')) ?? []).find(
      (r) => r.MaterialClass === materialClass,
    );
    const rate = Number(row?.RemovalRateMm3PerMin);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  }

  async getMillingFinishing(
    materialClass: MaterialClass,
  ): Promise<MillingFinishingRow | null> {
    const row = ((await this.loadTable('tblMillingFinishing')) ?? []).find(
      (r) => r.MaterialClass === materialClass,
    );
    const finishing = {
      toolDiameterMm: Number(row?.ToolDiameterMm),
      teeth: Number(row?.Teeth),
      cuttingSpeedMPerMin: Number(row?.CuttingSpeedMPerMin),
      feedPerToothPerDiameter: Number(row?.FeedPerToothPerDiameter),
    };
    return Object.values(finishing).every((v) => Number.isFinite(v) && v > 0)
      ? finishing
      : null;
  }

  private rawCache = new Map<string, unknown>();

  private async loadRaw(key: string): Promise<unknown> {
    if (this.rawCache.has(key)) return this.rawCache.get(key);
    const { data, error } = await this.referenceDb
      .from('machining_reference_data')
      .select('raw')
      .eq('category', 'lookup_table')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .eq('key', key)
      .maybeSingle();
    if (error || data?.raw == null) return null;
    this.rawCache.set(key, data.raw);
    return data.raw;
  }

  async getTable(name: string): Promise<any[] | null> {
    return this.loadTable(name);
  }

  @ReferenceMemo()
  async getMachineSelectionVariables(): Promise<PolicyVariableRow[]> {
    const { data } = await this.referenceDb
      .from('machining_reference_data')
      .select('source_version, key, value')
      .eq('category', 'variable')
      .in('key', [...SELECTION_POLICY_KEYS]);
    return (
      (data ?? []) as Array<{
        source_version: string | null;
        key: string;
        value: unknown;
      }>
    ).map((r) => ({
      source_version: r.source_version,
      key: r.key,
      value: r.value == null ? null : String(r.value),
    }));
  }

  async getVariables(names: readonly string[]): Promise<Record<string, number | null>> {
    if (names.length === 0) return {};
    const { data } = await this.referenceDb
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .in('key', [...names]);
    const byKey = new Map(
      ((data ?? []) as Array<{ key: string; value: string | null }>).map((r) => [
        r.key,
        Number(r.value),
      ]),
    );
    return Object.fromEntries(
      names.map((n) => [n, Number.isFinite(byKey.get(n)) ? byKey.get(n)! : null]),
    );
  }

  async getMaterialCutCode(materialClass: MaterialClass): Promise<number | null> {
    const row = nearestByHardness(
      (await this.loadTable('tblReaming')) ?? [],
      MACHINING_MATERIAL[materialClass],
    ) as any;
    const code = Number(row?.MaterialCutCodeName);
    return Number.isFinite(code) ? code : null;
  }

  async getOperationSizeRanges(): Promise<any[] | null> {
    return this.loadTable('tblOperationSizeRanges');
  }

  async getMachiningMinWall(
    materialClass: MaterialClass,
  ): Promise<{ recommendedMm: number; feasibleMm: number } | null> {
    const row = ((await this.loadTable('tblMachiningMinWall')) ?? []).find(
      (r) => r.MaterialClass === materialClass,
    );
    const wall = {
      recommendedMm: Number(row?.RecommendedMinWallMm),
      feasibleMm: Number(row?.FeasibleMinWallMm),
    };
    return Number.isFinite(wall.recommendedMm) &&
      wall.recommendedMm > 0 &&
      Number.isFinite(wall.feasibleMm) &&
      wall.feasibleMm > 0
      ? wall
      : null;
  }

  async getDrillSizesMm(): Promise<number[] | null> {
    const sizes = (await this.loadObjectTable('tblDrillSizeChart'))?.sizes;
    if (!Array.isArray(sizes)) return null;
    return sizes
      .map((r: { drill_size_mm?: unknown }) => Number(r.drill_size_mm))
      .filter((d) => Number.isFinite(d) && d > 0);
  }

  async getComponentLoadTime(): Promise<any[] | null> {
    return this.loadTable('componentLoadTime');
  }

  async getInspectionReference(): Promise<{
    instruments: Instrument[];
    rule: GaugeRule | null;
    times: CheckTime[];
  }> {
    const [instruments, rule, times] = await Promise.all([
      this.loadTable('inspection_instruments'),
      this.loadTable('inspection_gauge_rule'),
      this.loadTable('inspection_check_times'),
    ]);
    return {
      instruments: resolveInstruments(instruments),
      rule: resolveGaugeRule(rule),
      times: resolveCheckTimes(times),
    };
  }

  async getWorkholdingReference(): Promise<WorkholdingReference> {
    const rows = async <T>(key: string): Promise<T[]> => {
      const raw = await this.loadRaw(key);
      return Array.isArray(raw) ? (raw as T[]) : [];
    };
    const [rules, milling, turning, variables, ferromagnetic] = await Promise.all([
      rows<WorkholdingRule>('tblWorkholdingRules'),
      rows<WorkholderInstall>('tblInstallingMillingWorkholders'),
      rows<WorkholderInstall>('tblInstallingTurningWorkholders'),
      this.getVariables(['maxViseSize']),
      this.referenceDb
        .from('machining_reference_data')
        .select('raw')
        .eq('category', 'lookup_table')
        .eq('source_version', '2026-Secondary')
        .eq('key', 'ferromagneticMaterials')
        .maybeSingle(),
    ]);
    const families = (
      (ferromagnetic.data?.raw as { rows?: Record<string, unknown>[] } | null)?.rows ?? []
    )
      .map((r) => Number(r['Cut Code Family']))
      .filter((v) => Number.isFinite(v));
    return {
      rules,
      installs: {
        tblInstallingMillingWorkholders: milling,
        tblInstallingTurningWorkholders: turning,
      },
      maxViseSizeMm: variables.maxViseSize ?? null,
      ferromagneticFamilies: families,
    };
  }

  async getWorkholdingItemPrices(): Promise<WorkholdingItemPrice[]> {
    const raw = await this.loadRaw('tblWorkholdingItemPrices');
    return Array.isArray(raw) ? (raw as WorkholdingItemPrice[]) : [];
  }

  private fixtureBuildRate: Promise<{ usdPerHr: number; source: string } | null> | null =
    null;
  async getFixtureBuildRate(): Promise<{ usdPerHr: number; source: string } | null> {
    this.fixtureBuildRate ??= (async () => {
      const { data, error } = await this.referenceDb
        .from('machining_reference_data')
        .select('key, raw')
        .eq('category', 'machine')
        .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION);
      if (error) return null;
      interface Accounting {
        fixture_build_rate_usd_per_hr?: unknown;
        fixtureBuildRateUsdPerHr?: unknown;
        fixture_build_rate_usd_hr?: unknown;
      }
      const records =
        (data as { key: string; raw: { accounting?: Accounting } | null }[] | null) ?? [];
      const rates = new Set<number>();
      const kinds = new Set<string>();
      for (const row of records) {
        const kind = row.key.split(':').at(0) ?? '';
        const accounting = row.raw?.accounting;
        const rate = Number(
          accounting?.fixture_build_rate_usd_per_hr ??
            accounting?.fixtureBuildRateUsdPerHr ??
            accounting?.fixture_build_rate_usd_hr,
        );
        if (!(rate > 0) || /grinder/i.test(kind)) continue;
        rates.add(rate);
        kinds.add(kind);
      }
      const usdPerHr = [...rates].at(0);
      if (rates.size !== 1 || usdPerHr == null) return null;
      return {
        usdPerHr,
        source: `The fixture build rate of the reference's machine records (${[...kinds].sort().join(', ')}): ${usdPerHr} USD/h on each`,
      };
    })();
    return this.fixtureBuildRate;
  }

  async getWorkholderTable(): Promise<any[] | null> {
    return this.loadTable('tblInstallingTurningWorkholders');
  }

  async getPartoffTable(): Promise<any[] | null> {
    return this.loadTable('tblVirtualPartoffInsertCutData');
  }

  async getGroovingTable(): Promise<any[] | null> {
    return this.loadTable('tblGrooving');
  }

  async getCounterboreParams(
    diameterMm: number,
    materialClass: MaterialClass,
  ): Promise<CounterboreParams> {
    const noData: CounterboreParams = {
      cuttingSpeedMPerMin: 0,
      feedMmPerRev: 0,
      depthMaxMm: null,
      dataFound: false,
    };
    const rows = await this.loadTable('tblCounterboring');
    if (!rows?.length) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const row = nearestByDiameterThenHardness(rows, diameterMm, targetHb);
    if (
      !row ||
      typeof row.cutting_speed_m_min !== 'number' ||
      typeof row.feed_mm_rev !== 'number'
    )
      return noData;
    return {
      cuttingSpeedMPerMin: row.cutting_speed_m_min,
      feedMmPerRev: row.feed_mm_rev,
      depthMaxMm: typeof row.depth_max_mm === 'number' ? row.depth_max_mm : null,
      dataFound: true,
    };
  }

  async getReamParams(
    diameterMm: number,
    materialClass: MaterialClass,
  ): Promise<ReamParams> {
    const noData: ReamParams = { cuttingSpeedMPerMin: 0, feedMm: 0, dataFound: false };
    const rows = await this.loadTable('tblReaming');
    if (!rows?.length) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const row = nearestByDiameterThenHardness(rows, diameterMm, targetHb);
    if (
      !row ||
      typeof row.CuttingSpeedMPerMin !== 'number' ||
      typeof row.FeedMm !== 'number'
    )
      return noData;
    return {
      cuttingSpeedMPerMin: row.CuttingSpeedMPerMin,
      feedMm: row.FeedMm,
      dataFound: true,
    };
  }

  @ReferenceMemo({
    cacheable: (v) => {
      const h = v as HobbingReference | null;
      return (
        !!h && h.hobRows.length > 0 && h.ansiRows.length > 0 && h.defaultNumStarts != null
      );
    },
  })
  async getHobbingReference(): Promise<HobbingReference | null> {
    const [hobRows, ansiRows] = await Promise.all([
      this.loadTable('tblHobbing'),
      this.loadTable('tblAnsiHobbing'),
    ]);
    if (!hobRows?.length && !ansiRows?.length) return null;
    const { data } = await this.referenceDb
      .from('machining_reference_data')
      .select('value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .eq('key', 'defaultNumStarts')
      .maybeSingle();
    const starts = Number((data as any)?.value);
    return {
      hobRows: hobRows ?? [],
      ansiRows: ansiRows ?? [],
      defaultNumStarts: Number.isFinite(starts) && starts > 0 ? starts : null,
    };
  }

  @ReferenceMemo({
    cacheable: (v) => {
      const g = v as {
        qualityRows: unknown[];
        defaultQuality: string | null;
        shaving: { rows: unknown[]; maxWorkpieceRpm: number | null };
      };
      return (
        g.qualityRows.length > 0 &&
        g.defaultQuality != null &&
        g.shaving.rows.length > 0 &&
        g.shaving.maxWorkpieceRpm != null
      );
    },
  })
  async getGearReference(): Promise<{
    qualityRows: GearQualityRow[];
    defaultQuality: string | null;
    shaving: { rows: any[]; maxWorkpieceRpm: number | null };
  }> {
    const [quality, shavingRows] = await Promise.all([
      this.loadObjectTable('tblGearQuality'),
      this.loadTable('tblShaving'),
    ]);
    const { data } = await this.referenceDb
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .in('key', ['gearQualityDefaultAgmaNewStd', 'maxShavingWorkpieceSpeed']);
    const v = (k: string) => (data ?? []).find((r: any) => r.key === k)?.value ?? null;
    const rpm = Number(v('maxShavingWorkpieceSpeed'));
    return {
      qualityRows: Array.isArray(quality?.qualities) ? quality.qualities : [],
      defaultQuality: v('gearQualityDefaultAgmaNewStd'),
      shaving: {
        rows: shavingRows ?? [],
        maxWorkpieceRpm: Number.isFinite(rpm) && rpm > 0 ? rpm : null,
      },
    };
  }

  @ReferenceMemo({
    cacheable: (v) => {
      const r = v as RotaryBroachReference | null;
      return (
        !!r &&
        r.feedAdjustment != null &&
        r.pilotLengthRatio != null &&
        Object.keys(r.pilotDiameterRatio).length === 2
      );
    },
  })
  async getRotaryBroachReference(): Promise<RotaryBroachReference | null> {
    const rows = await this.loadTable('tblRotaryBroaching');
    if (!rows?.length) return null;
    const keys = [
      'rotaryBroachFeedAdjustment',
      'pilotRotaryBroachHoleDiamPercentIncreaseHex',
      'pilotRotaryBroachHoleDiamPercentIncreaseSquare',
      'pilotRotaryBroachHoleLengthPercentIncrease',
    ];
    const { data } = await this.referenceDb
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .in('key', keys);
    const v = (k: string) => {
      const n = Number((data ?? []).find((r: any) => r.key === k)?.value);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const hex = v('pilotRotaryBroachHoleDiamPercentIncreaseHex');
    const square = v('pilotRotaryBroachHoleDiamPercentIncreaseSquare');
    return {
      rows,
      feedAdjustment: v('rotaryBroachFeedAdjustment'),
      pilotDiameterRatio: {
        ...(hex != null ? { 6: hex } : {}),
        ...(square != null ? { 4: square } : {}),
      },
      pilotLengthRatio: v('pilotRotaryBroachHoleLengthPercentIncrease'),
    };
  }

  async getChamferParams(materialClass: MaterialClass): Promise<EdgeToolParams> {
    const noData: EdgeToolParams = { linearSpeedMmPerSec: 0, dataFound: false };
    const rows = await this.loadTable('tblChamfering');
    if (!rows?.length) return noData;
    const row = nearestByHardness(rows, MACHINING_MATERIAL[materialClass]);
    if (!row || typeof row.linear_speed_mm_s !== 'number') return noData;
    return {
      linearSpeedMmPerSec: row.linear_speed_mm_s,
      dataFound: true,
      materialCutCode: row.material_cut_code_name,
    };
  }

  async getDeburrParams(materialClass: MaterialClass): Promise<EdgeToolParams> {
    const noData: EdgeToolParams = { linearSpeedMmPerSec: 0, dataFound: false };
    const rows = await this.loadTable('tblDeburring');
    if (!rows?.length) return noData;
    const { data } = await this.referenceDb
      .from('machining_reference_data')
      .select('value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .eq('key', 'defaultExternalEdgeDeburrToolType')
      .maybeSingle();
    const row = edgeDeburrRow(
      rows,
      (data as { value?: string } | null)?.value,
      materialClass,
    );
    if (!row) return noData;
    const match = {
      table: 'tblDeburring',
      row: rowKeys(row, ['material_cut_code_name', 'deburr_type', 'tool_series']),
    };
    return {
      linearSpeedMmPerSec: row.linear_speed_mm_s,
      dataFound: true,
      materialCutCode: row.material_cut_code_name,
      match,
    };
  }

  async getRoundingParams(materialClass: MaterialClass): Promise<EdgeToolParams> {
    const noData: EdgeToolParams = { linearSpeedMmPerSec: 0, dataFound: false };
    const rows = await this.loadTable('tblCornerRoundingMill');
    if (!rows?.length) return noData;
    const row = nearestByHardness(rows, MACHINING_MATERIAL[materialClass]) as any;
    if (!row || typeof row.LinearSpeedMmPerS !== 'number') return noData;
    return { linearSpeedMmPerSec: row.LinearSpeedMmPerS, dataFound: true };
  }

  async getGunDrillingParams(
    diameterMm: number,
    materialClass: MaterialClass,
  ): Promise<DrillingPhysicsParams> {
    const noData: DrillingPhysicsParams = {
      cuttingSpeedMPerMin: 0,
      feedMmPerRev: 0,
      dataFound: false,
    };
    const rows = await this.loadTable('tblGunDrilling');
    if (!rows?.length) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const row = nearestByDiameterThenHardness(rows, diameterMm, targetHb);
    const speed = row?.['Cutting Speed (m / min)'];
    const feed = row?.['Feed (mm / rev)'];
    if (!row || typeof speed !== 'number' || typeof feed !== 'number') return noData;
    return { cuttingSpeedMPerMin: speed, feedMmPerRev: feed, dataFound: true };
  }

  async getGunDrillingTable(): Promise<any[] | null> {
    return this.loadTable('tblGunDrilling');
  }

  async getDeepBoreParams(
    diameterMm: number,
    materialClass: MaterialClass,
  ): Promise<DrillingPhysicsParams> {
    const noData: DrillingPhysicsParams = {
      cuttingSpeedMPerMin: 0,
      feedMmPerRev: 0,
      dataFound: false,
    };
    const materials = await this.getDeepBoreMaterials();
    if (!materials?.length) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const row = nearestByHardness(materials, targetHb);
    const speed = row?.cutting_speed_m_min;
    const feed = nearestByDiameterKey(row?.feed_mm_rev_by_diameter, diameterMm);
    if (!row || typeof speed !== 'number' || feed == null) return noData;
    return { cuttingSpeedMPerMin: speed, feedMmPerRev: feed, dataFound: true };
  }

  async getDeepBoreMaterials(): Promise<any[] | null> {
    const table = await this.loadObjectTable('deep_bore_drill_lookup');
    const materials = table?.materials;
    return Array.isArray(materials) ? materials : null;
  }

  getCylindricalGrindingParams(
    materialClass: MaterialClass,
  ): Promise<CylindricalGrindingParams> {
    return this.getGrindingParams(materialClass, 'tblCylindricalGrinding');
  }

  getInternalGrindingParams(
    materialClass: MaterialClass,
  ): Promise<CylindricalGrindingParams> {
    return this.getGrindingParams(materialClass, 'tblInternalGrinding');
  }

  async getSurfaceGrindingParams(
    materialClass: MaterialClass,
  ): Promise<SurfaceGrindingParams | null> {
    const turningTable = await this.loadObjectTable('tblGeneralTurning');
    const turningMaterials: any[] | undefined = turningTable?.materials;
    if (!Array.isArray(turningMaterials) || turningMaterials.length === 0) return null;
    const code = nearestByHardness(
      turningMaterials,
      MACHINING_MATERIAL[materialClass],
    )?.material_cut_code;
    if (!code) return null;
    const rows = await this.loadTable('tblReciprocatingSurfaceGrinding');
    const row = rows?.find(
      (r: any) =>
        r.MaterialCutCodeName != null && Number(r.MaterialCutCodeName) === Number(code),
    );
    if (!row) return null;
    const grinding = await this.loadObjectTable('tblGrinding');
    const wheelRows: any[] = (grinding?.materials?.rows ?? []).filter(
      (r: any) => r.tool_series === row.ToolSeries,
    );
    const widths = [
      ...new Set(
        wheelRows
          .map((r) => r.wheel_width_mm)
          .filter((w) => typeof w === 'number' && w > 0),
      ),
    ];
    const wheelWidthMm = widths.length === 1 ? (widths[0] as number) : null;
    const nums = [
      row.TableSpeedMPerMin,
      row.RoughDownfeedMm,
      row.FinishDownfeedMm,
      row.AbsoluteCrossfeedMm,
      row.MaxFractionalCrossfeed,
    ];
    if (nums.some((v) => typeof v !== 'number' || !(v > 0))) return null;
    return {
      materialCutCode: String(row.MaterialCutCodeName),
      toolSeries: row.ToolSeries,
      tableSpeedMPerMin: row.TableSpeedMPerMin,
      roughDownfeedMm: row.RoughDownfeedMm,
      finishDownfeedMm: row.FinishDownfeedMm,
      absoluteCrossfeedMm: row.AbsoluteCrossfeedMm,
      maxFractionalCrossfeed: row.MaxFractionalCrossfeed,
      wheelWidthMm,
    };
  }

  private async getGrindingParams(
    materialClass: MaterialClass,
    table: GrindingTable,
  ): Promise<CylindricalGrindingParams> {
    const noData: CylindricalGrindingParams = {
      wheelSpeedMS: 0,
      workSpeedMMin: 0,
      roughInfeedMm: 0,
      finishInfeedMm: 0,
      roughAxialFeedRevMm: 0,
      finishAxialFeedRevMm: 0,
      dataFound: false,
    };
    const turningTable = await this.loadObjectTable('tblGeneralTurning');
    const turningMaterials: any[] | undefined = turningTable?.materials;
    if (!Array.isArray(turningMaterials) || turningMaterials.length === 0) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const code = nearestByHardness(turningMaterials, targetHb)?.material_cut_code;
    if (!code) return noData;

    const grindingRows = await this.loadTable(table);
    if (!grindingRows?.length) return noData;
    const c = GRINDING_COLUMNS[table];
    const row = grindingRows.find(
      (r: any) => r[c.code] != null && Number(r[c.code]) === Number(code),
    );
    if (!row) return noData;
    const values = {
      wheelSpeedMS: row[c.wheelSpeed],
      workSpeedMMin: row[c.workSpeed],
      roughInfeedMm: row[c.roughInfeed],
      finishInfeedMm: row[c.finishInfeed],
      roughAxialFeedRevMm: row[c.roughAxialFeed],
      finishAxialFeedRevMm: row[c.finishAxialFeed],
    };
    if (Object.values(values).some((v) => typeof v !== 'number')) return noData;
    return {
      ...values,
      dataFound: true,
      materialCutCode: code,
      match: { table, row: { [c.code]: row[c.code] } },
    };
  }

  async getFinishBoringTable(): Promise<any[] | null> {
    const rows = await this.loadTable('tblBoringV2');
    if (!rows?.length) return null;
    const finishRows = rows.filter((r: any) => r.cut_type === 'Finish Boring');
    return finishRows.length > 0 ? finishRows : null;
  }

  @ReferenceMemo({
    cacheable: (v) => {
      const k = v as KeywayBroachReference | null;
      return (
        !!k &&
        k.pullRows.length > 0 &&
        k.shimRows.length > 0 &&
        k.singlePassPositioningS != null &&
        k.multipassPositioningS != null
      );
    },
  })
  async getKeywayBroachReference(): Promise<KeywayBroachReference | null> {
    const [pullRows, shimRows] = await Promise.all([
      this.loadTable('tblPullTypeKeywayBroach'),
      this.loadTable('tblShimTypeKeywayBroach'),
    ]);
    if (!pullRows?.length && !shimRows?.length) return null;
    const { data } = await this.referenceDb
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .in('key', [
        'singlePassKeywayBroachingPositioningTime',
        'multipassKeywayBroachingPositioningTime',
      ]);
    const variable = (key: string) => {
      const v = Number((data ?? []).find((r: any) => r.key === key)?.value);
      return Number.isFinite(v) && v >= 0 ? v : null;
    };
    return {
      pullRows: pullRows ?? [],
      shimRows: shimRows ?? [],
      singlePassPositioningS: variable('singlePassKeywayBroachingPositioningTime'),
      multipassPositioningS: variable('multipassKeywayBroachingPositioningTime'),
    };
  }

  async getWireEdmParams(materialClass: MaterialClass): Promise<WireEdmParams> {
    const noData: WireEdmParams = {
      roughFeedRateMmPerMin: 0,
      finishFeedRateMmPerMin: 0,
      dataFound: false,
    };
    const turningTable = await this.loadObjectTable('tblGeneralTurning');
    const turningMaterials: any[] | undefined = turningTable?.materials;
    if (!Array.isArray(turningMaterials) || turningMaterials.length === 0) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const code = nearestByHardness(turningMaterials, targetHb)?.material_cut_code;
    if (!code) return noData;

    const edmRows = await this.loadTable('tblWireEDMing');
    if (!edmRows?.length) return noData;
    const codeRows = edmRows.filter((r: any) => r.MaterialCutCodeName === code);
    const roughRow = codeRows.find((r: any) => r.CutType === 'Roughing');
    const finishRow = codeRows.find((r: any) => r.CutType === 'Finishing');
    const roughFeed = roughRow?.FeedRateMmPerMin;
    const finishFeed = finishRow?.FeedRateMmPerMin;
    if (
      typeof roughFeed !== 'number' ||
      roughFeed <= 0 ||
      typeof finishFeed !== 'number' ||
      finishFeed <= 0
    ) {
      return noData;
    }
    return {
      roughFeedRateMmPerMin: roughFeed,
      finishFeedRateMmPerMin: finishFeed,
      dataFound: true,
      materialCutCode: code,
    };
  }

  async getMultiSpindleOpSplit(
    feature: string,
    operation: string,
    spindleCount: number,
  ): Promise<{
    shouldSplit: boolean;
    numberOfOperations: number;
    thresholdRatio: number | null;
    dataFound: boolean;
  }> {
    const noData = {
      shouldSplit: false,
      numberOfOperations: 1,
      thresholdRatio: null,
      dataFound: false,
    };
    const [splitRows, thresholdRows] = await Promise.all([
      this.loadTable('tblMultiSpindleOpSplitting'),
      this.loadTable('tblMultiSpindleOpSplittingThresholds'),
    ]);
    const thresholdRow = thresholdRows?.find(
      (r: any) => r.Feature === feature && r.Operation === operation,
    );
    if (!thresholdRow || thresholdRow.EnableOperationSplitting !== true) return noData;
    const splitRow = splitRows?.find(
      (r: any) =>
        r.Feature === feature &&
        r.Operation === operation &&
        Number(r.MachineSpindles) === spindleCount,
    );
    if (!splitRow) return noData;
    return {
      shouldSplit: true,
      numberOfOperations: Number(splitRow.NumberOfOperations) || 1,
      thresholdRatio: Number(thresholdRow.Threshold),
      dataFound: true,
    };
  }
}
