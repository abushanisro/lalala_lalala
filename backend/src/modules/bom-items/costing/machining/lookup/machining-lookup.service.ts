import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../../../common/database/database.service';
import type { MaterialClass } from '../process/cost-machining-engine';
import type { MillingFinishingRow } from '../operation/operation-sequencer';
import type { WorkbookTable } from './workbook-cutting-data';
import type { HobbingReference, KeywayBroachReference, RotaryBroachReference, SurfaceGrindingParams } from '../calculators/machining-lookup-seeds';
import type { GearQualityRow } from '../operation/gear-routing';
import {
  MACHINING_MATERIAL,
  nearestByHardness,
  nearestByDiameterThenHardness,
  nearestByDiameterKey,
} from './machining-material-hardness';
import { readAllRows } from '../../../../../common/database/read-all-rows';
import { MACHINING_REFERENCE_SOURCE_VERSION } from './machining-lookup-tables';
import { TOOL_PRICE_TABLE, type ToolPriceRow } from '../tooling/tool-price';
import type { ToolDeclaration, ToolHolderRow, ToolSeriesMultiplier } from '../tooling/tool-selection';
import { toolRowsOf } from '../tooling/tool-tables';
import type { ToolWearReference } from '../tooling/tool-wear';
import type { WorkholderInstall, WorkholdingReference, WorkholdingRule } from '../workholding/workholding-selection';
import type { WorkholdingItemPrice } from '../workholding/workholding-tooling';
import { TOOL_WEAR_TABLES } from '../tooling/tool-wear-operations';
import { rowKeys } from '../calculators/machining-source-refs';
import { SETUP_AXIS_VARIABLE_KEYS, resolveSetupAxisRule, type SetupAxisRule } from '../setup-axis-rule';
import { ReferenceMemo } from '../../../../../common/cache/reference-memo';
import { SELECTION_POLICY_KEYS, type PolicyVariableRow } from '../../shared/capability/machine-selection/selection-policy';
import {
  CAPABILITY_GTOL_TABLE,
  CAPABILITY_RULES_SOURCE_VERSION,
  CAPABILITY_VARIABLE_KEYS,
  resolveMachiningCapabilityRules,
  type MachiningCapabilityRules,
} from '../capability-rules';
import { resolveMaterialClassRules, type MaterialClassRule } from '../material-class';

// The real hardness-bridge constants/matchers this service uses live in
// machining-material-hardness.ts — a plain, framework-free module (no
// NestJS @Injectable, no DatabaseService) so operation-sequencer.ts and
// cost-machining-engine.ts (pure, no-DB-calls sync engines) can import the same
// real logic directly without depending on this injectable service class.
// Re-exported here for any existing caller of this file expecting them
// from this module.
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
  /** The material cut code of the row the speed came from. */
  materialCutCode?: string;
  /** The staged table and row the speed came from (the trace's lookup match). */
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
  /** The staged table and row the values came from (the trace's lookup match). */
  match?: { table: GrindingTable; row: Record<string, string | number> };
}

/**
 * The two reference grinding tables: the same columns, different values
 * (a bore is ground with a smaller infeed and slower feed than an OD).
 * tblCylindricalGrinding is staged with snake_case columns (migration 744),
 * tblInternalGrinding with the source headers (migration 809).
 */
type GrindingTable = 'tblCylindricalGrinding' | 'tblInternalGrinding';
const GRINDING_COLUMNS: Record<GrindingTable, {
  code: string; wheelSpeed: string; workSpeed: string; roughInfeed: string; finishInfeed: string; roughAxialFeed: string; finishAxialFeed: string;
}> = {
  tblCylindricalGrinding: {
    code: 'material_cut_code_name', wheelSpeed: 'wheel_speed_m_s', workSpeed: 'work_speed_m_min',
    roughInfeed: 'rough_infeed_mm', finishInfeed: 'finish_infeed_mm',
    roughAxialFeed: 'rough_axial_feed_rev_1', finishAxialFeed: 'finish_axial_feed_rev_1',
  },
  tblInternalGrinding: {
    code: 'Material Cut Code Name', wheelSpeed: 'Wheel Speed (m / s)', workSpeed: 'Work Speed (m / min)',
    roughInfeed: 'Rough Infeed (mm)', finishInfeed: 'Finish Infeed (mm)',
    roughAxialFeed: 'Rough Axial Feed (rev^-1)', finishAxialFeed: 'Finish Axial Feed (rev^-1)',
  },
};

interface WireEdmParams {
  roughFeedRateMmPerMin: number;
  finishFeedRateMmPerMin: number;
  dataFound: boolean;
  materialCutCode?: string;
}

/** The tblDeburring row of the given deburring tool type for a material, or null (no tool type, no such tool, or no row of the material). */
export function edgeDeburrRow(rows: any[], toolType: string | null | undefined, materialClass: MaterialClass): any | null {
  if (!toolType) return null;
  const row = nearestByHardness(rows.filter((r) => r.tool_type === toolType), MACHINING_MATERIAL[materialClass]);
  return row && typeof row.linear_speed_mm_s === 'number' ? row : null;
}

@Injectable()
export class MachiningLookupService {
  constructor(private readonly database: DatabaseService) {}

  // In-process cache: these tables are large (up to ~380KB) whole-file
  // JSONB blobs staged once per table, not per-row. A staged table does not
  // change within a running process, so it is fetched once. A table that is
  // not staged is NOT remembered: a migration can stage it while the process
  // runs, and the next request must see it without a restart.
  /** The machining reference data is global and shared (no user rows): every read of it goes through this one privileged client. */
  private get referenceDb() {
    return this.database.getPrivilegedClient('reference-data: machining lookup tables, global shared');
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
    // Neither a read error nor an absent row is cached: the next request reads again.
    if (error || !data?.raw) return null;
    const raw = data.raw as any;
    const rows: any[] | null = Array.isArray(raw) ? raw : Array.isArray(raw.rows) ? raw.rows : null;
    if (rows) this.tableCache.set(key, rows);
    return rows;
  }

  // Some real tables (deep_bore_drill_lookup.json/deep_bore_trepan_lookup.json)
  // stage their whole source-file OBJECT as `raw` (materials array nested
  // inside, not a bare/​.rows top-level array) — loadTable's array-only
  // contract would coerce these to null. Returns the raw object as-is; same
  // cache map, keyed separately from array reads by construction (no table
  // key is ever fetched through both loaders).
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
    if (error) return null; // transient read failure: not cached, retried next request
    const raw = data?.raw && typeof data.raw === 'object' && !Array.isArray(data.raw) ? data.raw : null;
    if (raw) this.tableCache.set(key, raw); // an absent table is read again next request
    return raw;
  }

  // ── The machining workbook's cutting data (migration 1137): speeds, feeds,
  // tool prices and the material map the workbook-form calculators read.
  // Rows are matched by the pure resolvers in workbook-cutting-data.ts.
  async getWorkbookTable<T>(key: WorkbookTable): Promise<T[] | null> {
    return (await this.loadTable(key)) as T[] | null;
  }

  // ── Operation size ranges (tblOperationSizeRanges): per-operation L/D and
  // diameter limits — drives deep-hole routing (deep-hole-routing.ts).
  private setupAxisRule: { rule: SetupAxisRule | null; missing: string[] } | null = null;

  /** The reference setup-axis rule (machining variables, migration 639). A
   *  read error is not cached; a genuinely missing variable is named. */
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

  /** Passes per deburred edge — defaultNumDeburrPassesEdge (machining
   *  variables, migration 639). null when not on file (never assumed). */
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
    if (error || !(passes > 0)) return null; // not cached: a read error retries next time
    this.deburrPassesPerEdge = passes;
    return passes;
  }

  private capabilityRules: { rules: MachiningCapabilityRules | null; missing: string[] } | null = null;

  /** Finishing-process capability thresholds (capability-rules.ts): machining
   *  variables plus tblGtolProcessCapabilities. A read error is not cached. */
  async getCapabilityRules(): Promise<{ rules: MachiningCapabilityRules | null; missing: string[] }> {
    if (this.capabilityRules) return this.capabilityRules;
    const { data, error } = await this.referenceDb
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', CAPABILITY_RULES_SOURCE_VERSION)
      .in('key', [...CAPABILITY_VARIABLE_KEYS]);
    const gtol = await this.loadTable(CAPABILITY_GTOL_TABLE);
    if (error || gtol == null) {
      return { rules: null, missing: [error ? `variables (${error.message})` : `${CAPABILITY_GTOL_TABLE} (not staged)`] };
    }
    this.capabilityRules = resolveMachiningCapabilityRules(data ?? [], gtol);
    return this.capabilityRules;
  }

  /** Every reference catalog operation key, "<Process>:<Operation>//<Feature>" (memory/Machining/operations_full__operations.csv); null when not staged or unreadable. */
  private operationCatalog: string[] | null = null;
  async getOperationCatalog(): Promise<string[] | null> {
    if (this.operationCatalog) return this.operationCatalog;
    // 1174 rows: more than one PostgREST page, so it is read in pages (a single read would stop at 1000).
    const db = this.referenceDb;
    const { data, error } = await readAllRows<{ key: string }>((from, to) => db
      .from('machining_reference_data').select('key')
      .eq('category', 'operation').eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .order('id').range(from, to));
    if (error || !data.length) return null;
    this.operationCatalog = data.map((r) => r.key);
    return this.operationCatalog;
  }

  /** Which machining class a database material is, by its type, material class and cut-code family (material_machining_class, migration 1200). Empty when not staged. */
  async getMaterialClassRules(): Promise<MaterialClassRule[]> {
    return resolveMaterialClassRules(await this.loadTable('material_machining_class'));
  }

  /** The material class's milling removal rate (tblMillingRemovalRate, mm^3/min), or null when the table or the row is not staged. */
  async getMillingRemovalRate(materialClass: MaterialClass): Promise<number | null> {
    const row = ((await this.loadTable('tblMillingRemovalRate')) ?? []).find((r) => r.MaterialClass === materialClass);
    const rate = Number(row?.RemovalRateMm3PerMin);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  }

  /** The material class's finishing cutter (tblMillingFinishing), or null when the table or a value of the row is not staged. */
  async getMillingFinishing(materialClass: MaterialClass): Promise<MillingFinishingRow | null> {
    const row = ((await this.loadTable('tblMillingFinishing')) ?? []).find((r) => r.MaterialClass === materialClass);
    const finishing = {
      toolDiameterMm: Number(row?.ToolDiameterMm), teeth: Number(row?.Teeth),
      cuttingSpeedMPerMin: Number(row?.CuttingSpeedMPerMin), feedPerToothPerDiameter: Number(row?.FeedPerToothPerDiameter),
    };
    return Object.values(finishing).every((v) => Number.isFinite(v) && v > 0) ? finishing : null;
  }

  private rawCache = new Map<string, unknown>();

  /** A staged table as it was staged (a row array, or the document its source file was): null when it is not staged, which is not remembered. */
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

  /**
   * What machining tool wear is costed from: each operation's reference tool rows (their tool life and the cost of one life), the
   * researched price table, the reference tool list with its series multipliers and holders, and the three tool variables. A table that
   * is not staged has no rows, and the tools it would price are named as not costed.
   */
  async getToolWearReference(): Promise<ToolWearReference> {
    const rows = async <T>(key: string): Promise<T[]> => {
      const raw = await this.loadRaw(key);
      return Array.isArray(raw) ? (raw as T[]) : [];
    };
    const [tables, prices, declarations, multipliers, holders, variables] = await Promise.all([
      Promise.all(TOOL_WEAR_TABLES.map(async (key) => [key, toolRowsOf(key, await this.loadRaw(key))] as const)),
      rows<ToolPriceRow>(TOOL_PRICE_TABLE),
      rows<ToolDeclaration>('tblSystemToolDeclarations'),
      rows<ToolSeriesMultiplier>('tblToolSeriesMultipliers'),
      rows<ToolHolderRow>('toolHolderSize'),
      this.getVariables(['toolLifeAdjustment', 'toolCostAdjustment', 'toolReplacementTimeSwitch']),
    ]);
    return {
      tables: Object.fromEntries(tables), prices, declarations, multipliers, holders,
      variables: {
        toolLifeAdjustment: variables.toolLifeAdjustment ?? null,
        toolCostAdjustment: variables.toolCostAdjustment ?? null,
        toolReplacementTimeSwitch: variables.toolReplacementTimeSwitch ?? null,
      },
    };
  }

  /** A staged lookup table by name, for a calculator whose spec names the table (specLookupSeeds). */
  async getTable(name: string): Promise<any[] | null> {
    return this.loadTable(name);
  }

  /**
   * The machine selection variables (usePreferredMachines, preferVirtualMachines) of every folder of memory/, each under its folder's
   * source_version: what selection-policy.ts narrows the capable machines by. Sheet Metal's are in its own table (SheetMetalLookupService).
   */
  @ReferenceMemo()
  async getMachineSelectionVariables(): Promise<PolicyVariableRow[]> {
    const { data } = await this.referenceDb
      .from('machining_reference_data').select('source_version, key, value')
      .eq('category', 'variable').in('key', [...SELECTION_POLICY_KEYS]);
    return ((data ?? []) as Array<{ source_version: string | null; key: string; value: unknown }>)
      .map((r) => ({ source_version: r.source_version, key: r.key, value: r.value == null ? null : String(r.value) }));
  }

  /** The named machining variables as numbers; a variable that is absent or not a number is null. */
  async getVariables(names: readonly string[]): Promise<Record<string, number | null>> {
    if (names.length === 0) return {};
    const { data } = await this.referenceDb
      .from('machining_reference_data').select('key, value')
      .eq('category', 'variable').eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION).in('key', [...names]);
    const byKey = new Map(((data ?? []) as Array<{ key: string; value: string | null }>).map((r) => [r.key, Number(r.value)]));
    return Object.fromEntries(names.map((n) => [n, Number.isFinite(byKey.get(n)) ? byKey.get(n)! : null]));
  }

  /** The material class's cut code, read from tblReaming (every cut code, each with its hardness): for tables with no hardness column. */
  async getMaterialCutCode(materialClass: MaterialClass): Promise<number | null> {
    const row = nearestByHardness((await this.loadTable('tblReaming')) ?? [], MACHINING_MATERIAL[materialClass]) as any;
    const code = Number(row?.MaterialCutCodeName);
    return Number.isFinite(code) ? code : null;
  }

  async getOperationSizeRanges(): Promise<any[] | null> {
    return this.loadTable('tblOperationSizeRanges');
  }

  /** The material class's recommended and feasible minimum wall, mm (tblMachiningMinWall), or null when the table or the row is not staged. */
  async getMachiningMinWall(materialClass: MaterialClass): Promise<{ recommendedMm: number; feasibleMm: number } | null> {
    const row = ((await this.loadTable('tblMachiningMinWall')) ?? []).find((r) => r.MaterialClass === materialClass);
    const wall = { recommendedMm: Number(row?.RecommendedMinWallMm), feasibleMm: Number(row?.FeasibleMinWallMm) };
    return Number.isFinite(wall.recommendedMm) && wall.recommendedMm > 0 && Number.isFinite(wall.feasibleMm) && wall.feasibleMm > 0 ? wall : null;
  }

  /** The standard drill diameters, mm (tblDrillSizeChart), or null when the chart is not staged. */
  async getDrillSizesMm(): Promise<number[] | null> {
    const sizes = (await this.loadObjectTable('tblDrillSizeChart'))?.sizes;
    if (!Array.isArray(sizes)) return null;
    return sizes.map((r: { drill_size_mm?: unknown }) => Number(r.drill_size_mm)).filter((d) => Number.isFinite(d) && d > 0);
  }

  // ── Part load / unload / reorientation by equipment, weight and size (componentLoadTime).
  async getComponentLoadTime(): Promise<any[] | null> {
    return this.loadTable('componentLoadTime');
  }

  /**
   * What a machined part's workholding is chosen from (workholding/workholding-selection.ts): the rules (tblWorkholdingRules, migration
   * 1188), the reference export's two workholder install tables, the vise limit (the variable maxViseSize) and the cut-code families
   * the reference lists as ferromagnetic (staged with the secondary processes, migration 817). With the rules not staged there are
   * none, and no workholder is chosen.
   */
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
      this.referenceDb.from('machining_reference_data').select('raw')
        .eq('category', 'lookup_table').eq('source_version', '2026-Secondary').eq('key', 'ferromagneticMaterials').maybeSingle(),
    ]);
    const families = ((ferromagnetic.data?.raw as { rows?: Record<string, unknown>[] } | null)?.rows ?? [])
      .map((r) => Number(r['Cut Code Family'])).filter((v) => Number.isFinite(v));
    return {
      rules,
      installs: { tblInstallingMillingWorkholders: milling, tblInstallingTurningWorkholders: turning },
      maxViseSizeMm: variables.maxViseSize ?? null,
      ferromagneticFamilies: families,
    };
  }

  /** The published prices of the workholding items made for one part (tblWorkholdingItemPrices, migration 1188); none while not staged. */
  async getWorkholdingItemPrices(): Promise<WorkholdingItemPrice[]> {
    const raw = await this.loadRaw('tblWorkholdingItemPrices');
    return Array.isArray(raw) ? (raw as WorkholdingItemPrice[]) : [];
  }

  /**
   * The rate an hour of building a fixture is costed at (USD): the fixture build rate on the reference's own machine records. Only
   * the gear cutting, broaching and spline rolling machines carry one, and they all give the same; the gear grinders give their own,
   * a grinder's. Null when no cutting machine's record carries a rate, or they disagree: a rate is never picked among several.
   */
  private fixtureBuildRate: Promise<{ usdPerHr: number; source: string } | null> | null = null;
  async getFixtureBuildRate(): Promise<{ usdPerHr: number; source: string } | null> {
    this.fixtureBuildRate ??= (async () => {
      const { data, error } = await this.referenceDb.from('machining_reference_data').select('key, raw')
        .eq('category', 'machine').eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION);
      if (error) return null;
      // The export spells the field three ways across its machine records.
      interface Accounting { fixture_build_rate_usd_per_hr?: unknown; fixtureBuildRateUsdPerHr?: unknown; fixture_build_rate_usd_hr?: unknown }
      const records = (data as { key: string; raw: { accounting?: Accounting } | null }[] | null) ?? [];
      const rates = new Set<number>();
      const kinds = new Set<string>();
      for (const row of records) {
        const kind = row.key.split(':').at(0) ?? '';
        const accounting = row.raw?.accounting;
        const rate = Number(accounting?.fixture_build_rate_usd_per_hr ?? accounting?.fixtureBuildRateUsdPerHr ?? accounting?.fixture_build_rate_usd_hr);
        if (!(rate > 0) || /grinder/i.test(kind)) continue;
        rates.add(rate);
        kinds.add(kind);
      }
      const usdPerHr = [...rates].at(0);
      if (rates.size !== 1 || usdPerHr == null) return null;
      return { usdPerHr, source: `The fixture build rate of the reference's machine records (${[...kinds].sort().join(', ')}): ${usdPerHr} USD/h on each` };
    })();
    return this.fixtureBuildRate;
  }

  // ── Workholder install/remove times (tblInstallingTurningWorkholders).
  async getWorkholderTable(): Promise<any[] | null> {
    return this.loadTable('tblInstallingTurningWorkholders');
  }

  // ── Part-off (tblVirtualPartoffInsertCutData, 181 real rows). Returned
  // whole; the insert is chosen per part in the pure engine (resolvePartoffParams).
  async getPartoffTable(): Promise<any[] | null> {
    return this.loadTable('tblVirtualPartoffInsertCutData');
  }

  // ── Grooving (tblGrooving, 182 real rows, migration 746). Returned whole; the insert is chosen per groove in the pure engine
  // (resolveGroovingParams), as the part-off insert is.
  async getGroovingTable(): Promise<any[] | null> {
    return this.loadTable('tblGrooving');
  }

  // ── Counterboring (tblCounterboring_lookup_table.json, 364 real rows) ────
  async getCounterboreParams(diameterMm: number, materialClass: MaterialClass): Promise<CounterboreParams> {
    const noData: CounterboreParams = { cuttingSpeedMPerMin: 0, feedMmPerRev: 0, depthMaxMm: null, dataFound: false };
    const rows = await this.loadTable('tblCounterboring');
    if (!rows?.length) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const row = nearestByDiameterThenHardness(rows, diameterMm, targetHb);
    if (!row || typeof row.cutting_speed_m_min !== 'number' || typeof row.feed_mm_rev !== 'number') return noData;
    return {
      cuttingSpeedMPerMin: row.cutting_speed_m_min,
      feedMmPerRev: row.feed_mm_rev,
      depthMaxMm: typeof row.depth_max_mm === 'number' ? row.depth_max_mm : null,
      dataFound: true,
    };
  }

  // ── Reaming (tblReaming.json, 316 real rows, bare top-level array,
  // CamelCase field names — a genuinely different real source-file shape
  // from tblCounterboring, not a typo) ──────────────────────────────────
  async getReamParams(diameterMm: number, materialClass: MaterialClass): Promise<ReamParams> {
    const noData: ReamParams = { cuttingSpeedMPerMin: 0, feedMm: 0, dataFound: false };
    const rows = await this.loadTable('tblReaming');
    if (!rows?.length) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const row = nearestByDiameterThenHardness(rows, diameterMm, targetHb);
    if (!row || typeof row.CuttingSpeedMPerMin !== 'number' || typeof row.FeedMm !== 'number') return noData;
    return {
      cuttingSpeedMPerMin: row.CuttingSpeedMPerMin,
      feedMm: row.FeedMm,
      dataFound: true,
    };
  }

  // ── Hobbing — tblHobbing (809), tblAnsiHobbing (740), variables
  // defaultNumStarts (639). Null when neither table is staged.
  // Memoised: these variable reads hit the database on every call otherwise.
  // A failed read and a missing table look the same here (an empty part), so
  // these lookups are kept only when EVERY part resolved; anything less is
  // simply read again next time, never remembered as "no data".
  @ReferenceMemo({
    cacheable: (v) => {
      const h = v as HobbingReference | null;
      return !!h && h.hobRows.length > 0 && h.ansiRows.length > 0 && h.defaultNumStarts != null;
    },
  })
  async getHobbingReference(): Promise<HobbingReference | null> {
    const [hobRows, ansiRows] = await Promise.all([this.loadTable('tblHobbing'), this.loadTable('tblAnsiHobbing')]);
    if (!hobRows?.length && !ansiRows?.length) return null;
    const { data } = await this.referenceDb
      .from('machining_reference_data')
      .select('value')
      .eq('category', 'variable')
      .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .eq('key', 'defaultNumStarts')
      .maybeSingle();
    const starts = Number((data as any)?.value);
    return { hobRows: hobRows ?? [], ansiRows: ansiRows ?? [], defaultNumStarts: Number.isFinite(starts) && starts > 0 ? starts : null };
  }

  // ── Gear routing and shaving — tblGearQuality (739, staged under
  // "qualities"), tblShaving (810), variables gearQualityDefaultAgmaNewStd and
  // maxShavingWorkpieceSpeed (639).
  @ReferenceMemo({
    cacheable: (v) => {
      const g = v as { qualityRows: unknown[]; defaultQuality: string | null; shaving: { rows: unknown[]; maxWorkpieceRpm: number | null } };
      return g.qualityRows.length > 0 && g.defaultQuality != null && g.shaving.rows.length > 0 && g.shaving.maxWorkpieceRpm != null;
    },
  })
  async getGearReference(): Promise<{ qualityRows: GearQualityRow[]; defaultQuality: string | null; shaving: { rows: any[]; maxWorkpieceRpm: number | null } }> {
    const [quality, shavingRows] = await Promise.all([this.loadObjectTable('tblGearQuality'), this.loadTable('tblShaving')]);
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
      shaving: { rows: shavingRows ?? [], maxWorkpieceRpm: Number.isFinite(rpm) && rpm > 0 ? rpm : null },
    };
  }

  // ── Rotary broaching — tblRotaryBroaching (750) and the rotary-broach
  // variables (639): feed adjustment and the hex / square pilot-hole ratios.
  @ReferenceMemo({
    cacheable: (v) => {
      const r = v as RotaryBroachReference | null;
      return !!r && r.feedAdjustment != null && r.pilotLengthRatio != null && Object.keys(r.pilotDiameterRatio).length === 2;
    },
  })
  async getRotaryBroachReference(): Promise<RotaryBroachReference | null> {
    const rows = await this.loadTable('tblRotaryBroaching');
    if (!rows?.length) return null;
    const keys = ['rotaryBroachFeedAdjustment', 'pilotRotaryBroachHoleDiamPercentIncreaseHex', 'pilotRotaryBroachHoleDiamPercentIncreaseSquare', 'pilotRotaryBroachHoleLengthPercentIncrease'];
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
      pilotDiameterRatio: { ...(hex != null ? { 6: hex } : {}), ...(square != null ? { 4: square } : {}) },
      pilotLengthRatio: v('pilotRotaryBroachHoleLengthPercentIncrease'),
    };
  }

  // ── Chamfering (tblChamfering_lookup_table.json, 92 real rows) ──────────
  // No diameter axis in the real source data (chamfer tools are rated by
  // linear edge speed, not a bore diameter) — hardness-only match.
  async getChamferParams(materialClass: MaterialClass): Promise<EdgeToolParams> {
    const noData: EdgeToolParams = { linearSpeedMmPerSec: 0, dataFound: false };
    const rows = await this.loadTable('tblChamfering');
    if (!rows?.length) return noData;
    const row = nearestByHardness(rows, MACHINING_MATERIAL[materialClass]);
    if (!row || typeof row.linear_speed_mm_s !== 'number') return noData;
    return { linearSpeedMmPerSec: row.linear_speed_mm_s, dataFound: true, materialCutCode: row.material_cut_code_name };
  }

  // ── Deburring (tblDeburring_lookup_table.json, 1182 real rows) ──────────
  // A material code has one row per deburring tool (13 tool types). The tool is the reference's default
  // edge-deburring tool (variables defaultExternalEdgeDeburrToolType, "Wire Wheel Brush"); the internal-edge
  // default (Wire Tube Brush) has the same speed on every material code. Taking the table's first row read the
  // "Deburring Brush", which the table itself marks deburr_type "Unused".
  async getDeburrParams(materialClass: MaterialClass): Promise<EdgeToolParams> {
    const noData: EdgeToolParams = { linearSpeedMmPerSec: 0, dataFound: false };
    const rows = await this.loadTable('tblDeburring');
    if (!rows?.length) return noData;
    const { data } = await this.referenceDb
      .from('machining_reference_data').select('value')
      .eq('category', 'variable').eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
      .eq('key', 'defaultExternalEdgeDeburrToolType').maybeSingle();
    const row = edgeDeburrRow(rows, (data as { value?: string } | null)?.value, materialClass);
    if (!row) return noData;
    const match = { table: 'tblDeburring', row: rowKeys(row, ['material_cut_code_name', 'deburr_type', 'tool_series']) };
    return { linearSpeedMmPerSec: row.linear_speed_mm_s, dataFound: true, materialCutCode: row.material_cut_code_name, match };
  }

  // ── Corner Rounding Mill (tblCornerRoundingMill.json, 91 real rows) —
  // same real hardness-only shape as tblChamfering/tblDeburring above (no
  // diameter axis; a fillet/corner-round pass is rated by real linear edge
  // speed) — just real PascalCase field names (Hardness/LinearSpeedMmPerS)
  // from this source file instead of the snake_case the other two use, a
  // real source-file difference, not a typo. Was staged (migration 743)
  // but never queried by any engine code — operation-sequencer.ts's
  // Filleting/Groove Milling cases used a flat "count * 8 sec" placeholder
  // with no real rate table behind it at all.
  async getRoundingParams(materialClass: MaterialClass): Promise<EdgeToolParams> {
    const noData: EdgeToolParams = { linearSpeedMmPerSec: 0, dataFound: false };
    const rows = await this.loadTable('tblCornerRoundingMill');
    if (!rows?.length) return noData;
    const row = nearestByHardness(rows, MACHINING_MATERIAL[materialClass]) as any;
    if (!row || typeof row.LinearSpeedMmPerS !== 'number') return noData;
    return { linearSpeedMmPerSec: row.LinearSpeedMmPerS, dataFound: true };
  }

  // ── Gun Drilling (tblGunDrilling.json, 270 real rows, flat per-(material,
  // diameter) rows with real "Diameter (mm)"/"Hardness"/"Cutting Speed (m /
  // min)"/"Feed (mm / rev)" column names transcribed verbatim from the
  // source spreadsheet — real gun_drill machine fleet is 3-50mm diameter,
  // see deep-hole-routing.ts) ────────────────────────────────────────────
  async getGunDrillingParams(diameterMm: number, materialClass: MaterialClass): Promise<DrillingPhysicsParams> {
    const noData: DrillingPhysicsParams = { cuttingSpeedMPerMin: 0, feedMmPerRev: 0, dataFound: false };
    const rows = await this.loadTable('tblGunDrilling');
    if (!rows?.length) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const row = nearestByDiameterThenHardness(rows, diameterMm, targetHb);
    const speed = row?.['Cutting Speed (m / min)'];
    const feed = row?.['Feed (mm / rev)'];
    if (!row || typeof speed !== 'number' || typeof feed !== 'number') return noData;
    return { cuttingSpeedMPerMin: speed, feedMmPerRev: feed, dataFound: true };
  }

  // Raw rows — a part can have multiple real deep-hole occurrences at
  // different diameters (see deep-hole-routing.ts), matched per-occurrence
  // in the pure, no-DB-calls cost engine rather than one DB round trip each.
  async getGunDrillingTable(): Promise<any[] | null> {
    return this.loadTable('tblGunDrilling');
  }

  // ── Deep Bore Machine (deep_bore_drill_lookup.json — the whole source
  // object staged as `raw`; a `materials` array keyed by material_cut_code
  // + real hardness, each with ONE per-material cutting_speed_m_min and a
  // real feed_mm_rev_by_diameter map nested by diameter — a genuinely
  // different real shape from tblGunDrilling's flat per-diameter rows, not
  // a typo. Real deep_bore_machine fleet is 50-600mm diameter; the drill
  // (not trepan) tooling table is used uniformly here — a disclosed
  // simplification, not a fabrication: this iteration doesn't model the
  // real drill-vs-trepan tooling choice large-diameter shops actually make.
  async getDeepBoreParams(diameterMm: number, materialClass: MaterialClass): Promise<DrillingPhysicsParams> {
    const noData: DrillingPhysicsParams = { cuttingSpeedMPerMin: 0, feedMmPerRev: 0, dataFound: false };
    const materials = await this.getDeepBoreMaterials();
    if (!materials?.length) return noData;
    const targetHb = MACHINING_MATERIAL[materialClass];
    const row = nearestByHardness(materials, targetHb);
    const speed = row?.cutting_speed_m_min;
    const feed = nearestByDiameterKey(row?.feed_mm_rev_by_diameter, diameterMm);
    if (!row || typeof speed !== 'number' || feed == null) return noData;
    return { cuttingSpeedMPerMin: speed, feedMmPerRev: feed, dataFound: true };
  }

  // Raw materials array — same multi-occurrence rationale as getGunDrillingTable.
  async getDeepBoreMaterials(): Promise<any[] | null> {
    const table = await this.loadObjectTable('deep_bore_drill_lookup');
    const materials = table?.materials;
    return Array.isArray(materials) ? materials : null;
  }

  // ── Cylindrical / Internal Grinding (tblCylindricalGrinding /
  // tblInternalGrinding, 72 rows each) — neither table has a hardness
  // column (keyed only by material cut code, per the table's own
  // data-quality note), so the normal nearestByHardness bridge can't apply
  // directly. 2-hop bridge instead: resolve the nearest material_cut_code for
  // this material class's hardness from tblGeneralTurning (which carries
  // hardness on the SAME code numbering — code "1.0" = hardness 125 in both
  // tblDrilling and tblGeneralTurning), then look up that exact code in the
  // grinding table. Codes are compared as numbers: 809 staged "1.0" as 1
  // (all 72 codes stay distinct as numbers).
  getCylindricalGrindingParams(materialClass: MaterialClass): Promise<CylindricalGrindingParams> {
    return this.getGrindingParams(materialClass, 'tblCylindricalGrinding');
  }

  getInternalGrindingParams(materialClass: MaterialClass): Promise<CylindricalGrindingParams> {
    return this.getGrindingParams(materialClass, 'tblInternalGrinding');
  }

  // ── Reciprocating Surface Grinding (tblReciprocatingSurfaceGrinding,
  // migration 749, 72 rows) — same material-code bridge as the grinding
  // tables above (no hardness column). The crossfeed per stroke is the
  // table's AbsoluteCrossfeedMm, capped at MaxFractionalCrossfeed of the
  // wheel width; the wheel is the table's own ToolSeries, whose width
  // tblGrinding gives (migration 809).
  async getSurfaceGrindingParams(materialClass: MaterialClass): Promise<SurfaceGrindingParams | null> {
    const turningTable = await this.loadObjectTable('tblGeneralTurning');
    const turningMaterials: any[] | undefined = turningTable?.materials;
    if (!Array.isArray(turningMaterials) || turningMaterials.length === 0) return null;
    const code = nearestByHardness(turningMaterials, MACHINING_MATERIAL[materialClass])?.material_cut_code;
    if (!code) return null;
    const rows = await this.loadTable('tblReciprocatingSurfaceGrinding');
    const row = rows?.find((r: any) => r.MaterialCutCodeName != null && Number(r.MaterialCutCodeName) === Number(code));
    if (!row) return null;
    const grinding = await this.loadObjectTable('tblGrinding');
    const wheelRows: any[] = (grinding?.materials?.rows ?? []).filter((r: any) => r.tool_series === row.ToolSeries);
    const widths = [...new Set(wheelRows.map((r) => r.wheel_width_mm).filter((w) => typeof w === 'number' && w > 0))];
    const wheelWidthMm = widths.length === 1 ? widths[0] as number : null;
    const nums = [row.TableSpeedMPerMin, row.RoughDownfeedMm, row.FinishDownfeedMm, row.AbsoluteCrossfeedMm, row.MaxFractionalCrossfeed];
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

  private async getGrindingParams(materialClass: MaterialClass, table: GrindingTable): Promise<CylindricalGrindingParams> {
    const noData: CylindricalGrindingParams = {
      wheelSpeedMS: 0, workSpeedMMin: 0, roughInfeedMm: 0, finishInfeedMm: 0,
      roughAxialFeedRevMm: 0, finishAxialFeedRevMm: 0, dataFound: false,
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
    const row = grindingRows.find((r: any) => r[c.code] != null && Number(r[c.code]) === Number(code));
    if (!row) return noData;
    const values = {
      wheelSpeedMS: row[c.wheelSpeed], workSpeedMMin: row[c.workSpeed],
      roughInfeedMm: row[c.roughInfeed], finishInfeedMm: row[c.finishInfeed],
      roughAxialFeedRevMm: row[c.roughAxialFeed], finishAxialFeedRevMm: row[c.finishAxialFeed],
    };
    if (Object.values(values).some((v) => typeof v !== 'number')) return noData;
    return { ...values, dataFound: true, materialCutCode: code, match: { table, row: { [c.code]: row[c.code] } } };
  }

  // ── Jig Boring (reuses tblBoringV2_lookup_table.json's real "Finish
  // Boring" rows, 1274 real rows total — Sandvik CoroBore tooling data
  // with a real hardness column, so the normal nearestByDiameterThenHardness
  // bridge applies directly, no 2-hop resolution needed). Real Jig Boring
  // achieves its tighter tolerance via real repeat passes over this same
  // real finish-boring physics (capability-rules.ts jigBoringRepetitions), not a separate
  // cutting-speed table — none exists in the reference corpus. Filtered
  // to 'Finish Boring' here so the pure cost engine's matcher never
  // accidentally resolves a Rough/Semi-Finish row (materially different
  // real cutting speeds) for what must be a precision pass.
  async getFinishBoringTable(): Promise<any[] | null> {
    const rows = await this.loadTable('tblBoringV2');
    if (!rows?.length) return null;
    const finishRows = rows.filter((r: any) => r.cut_type === 'Finish Boring');
    return finishRows.length > 0 ? finishRows : null;
  }

  // ── Keyway Broaching — the reference keyway broach tables (migration
  // 811: tblPullTypeKeywayBroach, tblShimTypeKeywayBroach) and the two
  // positioning-time variables (migration 639). The broach is chosen per
  // keyway in the pure engine (machining-lookup-seeds.ts resolveKeywayBroach).
  // Null when neither table is staged.
  @ReferenceMemo({
    cacheable: (v) => {
      const k = v as KeywayBroachReference | null;
      return (
        !!k && k.pullRows.length > 0 && k.shimRows.length > 0 &&
        k.singlePassPositioningS != null && k.multipassPositioningS != null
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
      .in('key', ['singlePassKeywayBroachingPositioningTime', 'multipassKeywayBroachingPositioningTime']);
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

  // ── Wire EDM (tblWireEDMing.json, 73 real rows) — this table has NO
  // hardness column of its own (confirmed directly), keyed only by the
  // same real material_cut_code numbering tblGeneralTurning/tblDrilling
  // use. Real 2-hop bridge, identical in structure to
  // getCylindricalGrindingParams above: resolve the nearest real
  // material_cut_code for this material class's hardness from
  // tblGeneralTurning, then EXACT-match that code here (all 37 of this
  // table's real codes are a genuine subset of tblGeneralTurning's 91,
  // verified directly — every resolvable code has a real row here, not a
  // guess). The table's own real `_status` field discloses it is a PARTIAL
  // transcription — several real material codes carry a real
  // FeedRateMmPerMin of exactly 0 (data not yet transcribed for that code,
  // not a real zero cutting speed) — treated as "no data" (dataFound:
  // false), never divided into a cycle time.
  async getWireEdmParams(materialClass: MaterialClass): Promise<WireEdmParams> {
    const noData: WireEdmParams = { roughFeedRateMmPerMin: 0, finishFeedRateMmPerMin: 0, dataFound: false };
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
    if (typeof roughFeed !== 'number' || roughFeed <= 0 || typeof finishFeed !== 'number' || finishFeed <= 0) {
      return noData;
    }
    return { roughFeedRateMmPerMin: roughFeed, finishFeedRateMmPerMin: finishFeed, dataFound: true, materialCutCode: code };
  }

  // ── Multi-spindle op-splitting (tblMultiSpindleOpSplitting /
  // tblMultiSpindleOpSplittingThresholds, staged by migration 748 under the
  // reference export's own column names: Feature, Operation, MachineSpindles,
  // NumberOfOperations, EnableOperationSplitting, Threshold. Migration 785's
  // snake_case copy never replaced those rows, so these are the names read.
  // Source: memory/machining/lookup/) — real spindle-count-driven station-split
  // rules for a Simultaneous Turning machine. Exact match on real spindle
  // count (the real table only has entries for 2/6/8, and every real
  // machine in simultaneous_turning_usa.csv reports a spindle count in
  // that same set — no interpolation needed or performed). Returns
  // dataFound:false (never a guessed split) when the feature/operation
  // pair has no real row, or the machine's real spindle count has no exact
  // real entry for that pair.
  async getMultiSpindleOpSplit(
    feature: string,
    operation: string,
    spindleCount: number,
  ): Promise<{ shouldSplit: boolean; numberOfOperations: number; thresholdRatio: number | null; dataFound: boolean }> {
    const noData = { shouldSplit: false, numberOfOperations: 1, thresholdRatio: null, dataFound: false };
    const [splitRows, thresholdRows] = await Promise.all([
      this.loadTable('tblMultiSpindleOpSplitting'),
      this.loadTable('tblMultiSpindleOpSplittingThresholds'),
    ]);
    const thresholdRow = thresholdRows?.find(
      (r: any) => r.Feature === feature && r.Operation === operation,
    );
    if (!thresholdRow || thresholdRow.EnableOperationSplitting !== true) return noData;
    const splitRow = splitRows?.find(
      (r: any) => r.Feature === feature && r.Operation === operation && Number(r.MachineSpindles) === spindleCount,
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
