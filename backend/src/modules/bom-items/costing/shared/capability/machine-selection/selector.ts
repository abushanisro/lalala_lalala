import {
  readAllRows,
  type RowPage,
} from '../../../../../../common/database/read-all-rows';
import type { DbClient } from '../../../../../../common/db/postgrest-client';
import { MACHINE_REGISTRY, type MachineClass } from '../../core/default-rates.constants';
import {
  BED_MARGIN,
  ENVELOPE_MARGIN,
  IM_TIEBAR_ADDEND_MM,
  TONNAGE_MARGIN,
  type LaserRequirement,
  type LaserMaterialFamily,
  type MachineRequirement,
  DEBURR_MACHINE_CLASSES,
  deburrCycleSec,
  deburrSecPerMm,
} from './physics';
import { machineRateUsd } from './machine-rate-usd';
import { checkPress, SHOT_NOT_DERIVABLE_REASON } from './press-checks';
import {
  EMPTY_CAPABILITY,
  MACHINE_CLASS_DEFAULTS,
  lookupSeedCapability,
  type MachineCapability,
} from './seed-registry';
import {
  type AvailabilityStatus,
  type CapabilityCheck,
  type MachineCandidate,
  type MachineRecommendation,
  type MachineRankEntry,
  type MachineSelectionDecision,
  type MachineSelectionResult,
} from '../../../../dto/machine-selection.dto';
import { getCachedMachinePool, setCachedMachinePool } from './pool-cache';
import { regionRateOverlay, type RegionRate } from '../../region/cost-region';
import {
  NO_SELECTION_POLICY,
  narrowByPolicy,
  type SelectionPolicyOf,
  type SelectionStep,
} from './selection-policy';
import { wireEdmTechOf } from '../../../machining/operation/wire-edm-time';

const FIT_FLOOR = 0.3;

const MRR_CM3_MIN_PER_KW = 20;

const CAPABILITY_COLUMNS =
  'max_x_mm, max_y_mm, max_z_mm, max_diameter_mm, max_length_mm, max_tonnage, ' +
  'max_thickness_mm, max_workpiece_weight_kg, power_kw, capability_source, ' +
  'max_thickness_ms_mm, max_thickness_ss_mm, max_thickness_al_mm, max_thickness_cu_mm, ' +
  'cuttable_materials, availability_status, next_available_at, scheduled_load_pct, ' +
  'maintenance_window_start, maintenance_window_end, ' +
  'tie_bar_x_mm, tie_bar_y_mm, shot_capacity_grams, min_mold_height_mm, max_mold_height_mm, live_tooling_power_kw';

const BASE_COLUMNS =
  'id, machine_name, commodity_code, process_group, machine_class, ' +
  'total_machine_hour_rate, manual_mhr_value, is_manual_entry, mhr_usd_per_hour, currency, fully_burdened_local_per_hr, ' +
  'capacity_utilization_rate, operators, usd_lhr_total, ' +
  'press_cycle_time_s, handling_time_const_s, handling_time_mass_coeff_s_per_kg, setup_time_hr, machine_power_kw, ' +
  'cut_to_length_cycle_const_s, cut_to_length_cycle_mass_coeff_s_per_kg, cut_to_length_cut_speed_s, ' +
  'number_spindles, drum_index_time_s, transfer_time_s, stock_feed_time_s, speed_synchronization_time_s, ' +
  'spindle_speed_rpm:specs->spindle_speed_rpm, live_tooling_speed_rpm:specs->live_tooling_speed_rpm, ' +
  'rapid_traverse_mm_per_min:specs->rapid_traverse_mm_per_min, ' +
  'is_preferred:specs->is_preferred, is_virtual_machine:specs->is_virtual_machine, ' +
  'spindle_power_kw:specs->spindle_power_kw, ' +
  'wire_edm_tech:specs->wire_edm_tech, ' +
  'max_tilt_angle_deg:specs->max_tilt_angle_deg, ' +
  'direct_overhead_rate, indirect_overhead_rate';

const ALL_CLASSES = Object.keys(MACHINE_REGISTRY) as MachineClass[];

const COMMODITY_TO_CLASS = new Map<string, MachineClass>();
for (const cls of ALL_CLASSES) {
  for (const code of MACHINE_REGISTRY[cls].commodityCodes)
    COMMODITY_TO_CLASS.set(code, cls);
}

interface RawMachineRow {
  id: string;
  machine_name: string | null;
  commodity_code: string | null;
  process_group: string | null;
  machine_class: string | null;
  total_machine_hour_rate: number | string | null;
  manual_mhr_value: number | string | null;
  is_manual_entry?: boolean | null;
  mhr_usd_per_hour?: number | string | null;
  currency?: string | null;
  fully_burdened_local_per_hr: number | string | null;
  capacity_utilization_rate: number | string | null;
  operators: number | string | null;
  usd_lhr_total: number | string | null;
  press_cycle_time_s?: number | string | null;
  handling_time_const_s?: number | string | null;
  handling_time_mass_coeff_s_per_kg?: number | string | null;
  cut_to_length_cycle_const_s?: number | string | null;
  cut_to_length_cycle_mass_coeff_s_per_kg?: number | string | null;
  cut_to_length_cut_speed_s?: number | string | null;
  number_spindles?: number | string | null;
  drum_index_time_s?: number | string | null;
  transfer_time_s?: number | string | null;
  stock_feed_time_s?: number | string | null;
  speed_synchronization_time_s?: number | string | null;
  spindle_speed_rpm?: number | string | null;
  live_tooling_speed_rpm?: number | string | null;
  rapid_traverse_mm_per_min?: number | string | null;
  is_preferred?: boolean | string | null;
  is_virtual_machine?: boolean | string | null;
  spindle_power_kw?: number | string | null;
  wire_edm_tech?: unknown;
  max_tilt_angle_deg?: number | string | null;
  setup_time_hr?: number | string | null;
  machine_power_kw?: number | string | null;
  direct_overhead_rate?: number | string | null;
  indirect_overhead_rate?: number | string | null;
  max_x_mm?: number | string | null;
  max_y_mm?: number | string | null;
  max_z_mm?: number | string | null;
  max_diameter_mm?: number | string | null;
  max_length_mm?: number | string | null;
  max_tonnage?: number | string | null;
  max_thickness_mm?: number | string | null;
  max_workpiece_weight_kg?: number | string | null;
  power_kw?: number | string | null;
  capability_source?: string | null;
  max_thickness_ms_mm?: number | string | null;
  max_thickness_ss_mm?: number | string | null;
  max_thickness_al_mm?: number | string | null;
  max_thickness_cu_mm?: number | string | null;
  cuttable_materials?: string[] | null;
  availability_status?: string | null;
  next_available_at?: string | null;
  scheduled_load_pct?: number | string | null;
  maintenance_window_start?: string | null;
  maintenance_window_end?: string | null;
  tie_bar_x_mm?: number | string | null;
  tie_bar_y_mm?: number | string | null;
  shot_capacity_grams?: number | string | null;
  min_mold_height_mm?: number | string | null;
  max_mold_height_mm?: number | string | null;
  live_tooling_power_kw?: number | string | null;
}

function flag(v: boolean | string | null | undefined): boolean | null {
  if (v == null) return null;
  const s = String(v).trim().toLowerCase();
  return s === 'true' ? true : s === 'false' ? false : null;
}

function num(v: number | string | null | undefined): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function pickRate(row: RawMachineRow): number {
  return machineRateUsd(row, 'total_then_manual');
}

const ALL_CLASSES_SET = new Set<string>(ALL_CLASSES);

function hasKeyword(haystack: string, keyword: string): boolean {
  const escaped = keyword.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}`, 'i').test(haystack);
}

export function classifyMachineRecord(row: RawMachineRow): MachineClass | null {
  const rawClass = (row.machine_class ?? '').trim().toLowerCase();
  if (rawClass && ALL_CLASSES_SET.has(rawClass)) {
    return rawClass as MachineClass;
  }

  if (row.commodity_code && COMMODITY_TO_CLASS.has(row.commodity_code)) {
    return COMMODITY_TO_CLASS.get(row.commodity_code)!;
  }

  const mcLower = (row.machine_class ?? '').toLowerCase();
  const pgLower = (row.process_group ?? '').toLowerCase();
  const mnLower = (row.machine_name ?? '').toLowerCase();
  const allText = mcLower + ' ' + pgLower + ' ' + mnLower;
  const isLatheRecord = /lathe|turning|sliding.head|sub.?spindle/i.test(allText);
  const isRouterRecord = /\brouter\b/i.test(allText);

  const isMillingClass = (cls: string) =>
    cls === '3_axis_mill' || cls === '4_axis_mill' || cls === '5_axis_mill';
  const isTurningClass = (cls: string) =>
    cls === '2_axis_lathe' ||
    cls === '3_axis_lathe' ||
    cls === '2_axis_bar_feed_lathe_with_sub_spindle' ||
    cls === '3_axis_bar_feed_lathe_with_sub_spindle';

  for (const cls of ALL_CLASSES) {
    const isMachiningClass = isMillingClass(cls) || isTurningClass(cls);
    const isVMCClass = isMillingClass(cls);
    if (isVMCClass && isLatheRecord) continue;
    if (isMachiningClass && isRouterRecord) continue;
    if (
      MACHINE_REGISTRY[cls].machineClassKeywords.some((kw) => hasKeyword(mcLower, kw))
    ) {
      return cls;
    }
  }

  for (const cls of ALL_CLASSES) {
    const isMachiningClass = isMillingClass(cls) || isTurningClass(cls);
    const isVMCClass = isMillingClass(cls);
    if (isVMCClass && isLatheRecord) continue;
    if (isMachiningClass && isRouterRecord) continue;
    const entry = MACHINE_REGISTRY[cls];
    const pgMatch = entry.processGroupKeywords.some((kw) => hasKeyword(pgLower, kw));
    const nameMatch = entry.machineClassKeywords.some((kw) => hasKeyword(mnLower, kw));
    if (pgMatch && nameMatch) return cls;
  }

  return null;
}

const MOLDING_PRESS_CLASSES: ReadonlySet<string> = new Set([
  'injection_molding',
  'structural_foam_molding',
  'reaction_injection_molding',
  'compression_molding',
  'assembly_molding_insert_injection_molding',
]);

function hydrateCapability(
  row: RawMachineRow,
  cls: MachineClass,
): {
  capability: MachineCapability;
  source: 'imported' | 'seed' | 'default_class';
} {
  const limits = hydrateCapabilityLimits(row, cls);
  return {
    ...limits,
    capability: {
      ...limits.capability,
      liveToolingPowerKw: num(row.live_tooling_power_kw),
    },
  };
}

function hydrateCapabilityLimits(
  row: RawMachineRow,
  cls: MachineClass,
): {
  capability: MachineCapability;
  source: 'imported' | 'seed' | 'default_class';
} {
  const db: MachineCapability = {
    maxXMm: num(row.max_x_mm),
    maxYMm: num(row.max_y_mm),
    maxZMm: num(row.max_z_mm),
    maxDiameterMm: num(row.max_diameter_mm),
    maxLengthMm: num(row.max_length_mm),
    maxTonnage: num(row.max_tonnage),
    maxThicknessMm: num(row.max_thickness_mm),
    maxWorkpieceWeightKg: num(row.max_workpiece_weight_kg),
    powerKw: num(row.power_kw),
    maxThicknessMsMm: num(row.max_thickness_ms_mm),
    maxThicknessSsMm: num(row.max_thickness_ss_mm),
    maxThicknessAlMm: num(row.max_thickness_al_mm),
    maxThicknessCuMm: num(row.max_thickness_cu_mm),
    cuttableMaterials: row.cuttable_materials ?? null,
    tieBarXMm: num(row.tie_bar_x_mm),
    tieBarYMm: num(row.tie_bar_y_mm),
    shotCapacityGrams: num(row.shot_capacity_grams),
    minMoldHeightMm: num(row.min_mold_height_mm),
    maxMoldHeightMm: num(row.max_mold_height_mm),
    liveToolingPowerKw: null,
  };

  const hasDbCapability = Object.entries(db).some(
    ([k, v]) => k !== 'cuttableMaterials' && v != null,
  );
  if (hasDbCapability) {
    return {
      capability: db,
      source: (row.capability_source as 'imported' | 'seed') ?? 'imported',
    };
  }

  if (MOLDING_PRESS_CLASSES.has(cls)) return { capability: db, source: 'default_class' };

  const seed = lookupSeedCapability(row.machine_name);
  if (seed) return { capability: { ...EMPTY_CAPABILITY, ...seed }, source: 'seed' };

  if (cls === 'press_brake' || cls === 'turret_punch') {
    const tonnage = parseTonnageFromName(row.machine_name);
    if (tonnage != null) {
      return {
        capability: {
          ...EMPTY_CAPABILITY,
          ...MACHINE_CLASS_DEFAULTS[cls],
          maxTonnage: tonnage,
        },
        source: 'seed',
      };
    }
  }

  return {
    capability: { ...EMPTY_CAPABILITY, ...MACHINE_CLASS_DEFAULTS[cls] },
    source: 'default_class',
  };
}

function parseTonnageFromName(name: string | null | undefined): number | null {
  if (!name) return null;
  const kn = name.match(/(\d+(?:\.\d+)?)\s*k\s*n\b/i);
  if (kn?.[1]) return Math.round((parseFloat(kn[1]) / 9.80665) * 10) / 10;
  const tons = name.match(/(\d+(?:\.\d+)?)\s*(?:tonnes?|tons?|t)\b/i);
  if (tons?.[1]) return parseFloat(tons[1]);
  return null;
}

export async function fetchMachinePool(
  client: DbClient,
  location: string,
): Promise<MachineCandidate[]> {
  const own = await readMachines(client, location, 'own');
  const overlay = await regionRateOverlay(client, location);
  const cached = getCachedMachinePool(location);
  if (cached) return [...own, ...candidatesAtRegionRates(cached, overlay)];
  const reference = await readMachines(client, location, 'reference');
  if (reference === null) return own;
  setCachedMachinePool(location, reference);
  return [...own, ...candidatesAtRegionRates(reference, overlay)];
}

export function candidatesAtRegionRates(
  candidates: MachineCandidate[],
  overlay: Map<string, RegionRate> | null,
): MachineCandidate[] {
  if (!overlay) return candidates;
  return candidates.map((c) => {
    const rate = c.machineId == null ? undefined : overlay.get(c.machineId);
    return rate
      ? {
          ...c,
          hourlyRate: rate.machineRateUsd,
          laborRateUsdHr: rate.labourRateUsd ?? c.laborRateUsdHr,
        }
      : c;
  });
}

async function readMachines(
  client: DbClient,
  location: string,
  kind: 'own',
): Promise<MachineCandidate[]>;
async function readMachines(
  client: DbClient,
  location: string,
  kind: 'reference',
): Promise<MachineCandidate[] | null>;
async function readMachines(
  client: DbClient,
  location: string,
  kind: 'own' | 'reference',
): Promise<MachineCandidate[] | null> {
  const query = (columns: string) =>
    readAllRows<Record<string, unknown>>((from, to) => {
      const rows = client.from('mhr_records').select(columns).eq('location', location);
      const ofKind =
        kind === 'own'
          ? rows.not('organization_id', 'is', null)
          : rows.is('organization_id', null);
      return ofKind.order('id').range(from, to) as unknown as PromiseLike<
        RowPage<Record<string, unknown>>
      >;
    });

  let { data, error } = await query(`${BASE_COLUMNS}, ${CAPABILITY_COLUMNS}`);
  if (error && /column|schema cache/i.test(error.message)) {
    ({ data, error } = await query(BASE_COLUMNS));
  }
  if (error || !data) return kind === 'own' ? [] : null;

  const candidates: MachineCandidate[] = [];
  for (const raw of data as unknown as RawMachineRow[]) {
    const cls = classifyMachineRecord(raw);
    if (!cls) continue;
    const rate = pickRate(raw);
    if (rate <= 0) continue;

    const { capability, source } = hydrateCapability(raw, cls);
    candidates.push({
      machineId: raw.id,
      machineName: raw.machine_name,
      commodityCode: raw.commodity_code,
      processGroup: raw.process_group || raw.commodity_code || null,
      machineClass: cls,
      hourlyRate: rate,
      utilizationPct: num(raw.capacity_utilization_rate) ?? 85,
      utilizationKnown: num(raw.capacity_utilization_rate) != null,
      scheduledLoadPct: num(raw.scheduled_load_pct),
      availabilityStatus: (raw.availability_status as AvailabilityStatus) ?? 'available',
      nextAvailableAt: raw.next_available_at ?? null,
      maintenanceWindowStart: raw.maintenance_window_start ?? null,
      maintenanceWindowEnd: raw.maintenance_window_end ?? null,
      capability,
      capabilitySource: source,
      capabilityVersion: null,
      operators: num(raw.operators),
      laborRateUsdHr: num(raw.usd_lhr_total),
      pressCycleTimeS: num(raw.press_cycle_time_s),
      handlingConstS: num(raw.handling_time_const_s),
      handlingMassCoeffSPerKg: num(raw.handling_time_mass_coeff_s_per_kg),
      cutToLengthCycleConstS: num(raw.cut_to_length_cycle_const_s),
      cutToLengthCycleMassCoeffSPerKg: num(raw.cut_to_length_cycle_mass_coeff_s_per_kg),
      cutToLengthCutSpeedS: num(raw.cut_to_length_cut_speed_s),
      numberSpindles: num(raw.number_spindles),
      drumIndexTimeS: num(raw.drum_index_time_s),
      transferTimeS: num(raw.transfer_time_s),
      stockFeedTimeS: num(raw.stock_feed_time_s),
      speedSynchronizationTimeS: num(raw.speed_synchronization_time_s),
      maxSpindleRpm: num(raw.spindle_speed_rpm),
      liveToolingMaxRpm: num(raw.live_tooling_speed_rpm),
      rapidTraverseMmPerMin: num(raw.rapid_traverse_mm_per_min),
      setupTimeHr: num(raw.setup_time_hr),
      machinePowerKw: num(raw.machine_power_kw),
      preferred: flag(raw.is_preferred),
      virtual: flag(raw.is_virtual_machine),
      own: kind === 'own',
      spindlePowerKw: num(raw.spindle_power_kw),
      wireEdmTech: wireEdmTechOf(raw.wire_edm_tech),
      maxTiltDeg: num(raw.max_tilt_angle_deg),
      directOverheadRate: num(raw.direct_overhead_rate),
      indirectOverheadRate: num(raw.indirect_overhead_rate),
    });
  }

  return candidates;
}

export function materialThicknessLimit(
  cap: MachineCapability,
  materialFamily: LaserMaterialFamily,
): number | null {
  switch (materialFamily) {
    case 'MS':
      return cap.maxThicknessMsMm ?? cap.maxThicknessMm;
    case 'SS':
      return cap.maxThicknessSsMm ?? cap.maxThicknessMm;
    case 'AL':
      return cap.maxThicknessAlMm ?? cap.maxThicknessMm;
    case 'CU':
      return cap.maxThicknessCuMm ?? cap.maxThicknessMm;
    default:
      return cap.maxThicknessMm ?? cap.maxThicknessMsMm;
  }
}

export function laserThicknessLimit(
  cap: MachineCapability,
  req: LaserRequirement,
): number | null {
  return materialThicknessLimit(cap, req.materialFamily);
}

function fitsBed(cap: MachineCapability, lengthMm: number, widthMm: number): boolean {
  const x = cap.maxXMm;
  const y = cap.maxYMm;
  if (x == null || y == null) return true;
  const l = lengthMm * BED_MARGIN;
  const w = widthMm * BED_MARGIN;
  return (x >= l && y >= w) || (x >= w && y >= l);
}

function classHasRealLaserThicknessData(
  classPool: MachineCandidate[],
  req: LaserRequirement,
): boolean {
  return classPool.some((c) => laserThicknessLimit(c.capability, req) != null);
}

interface LaserClassOpts {
  allowUnknownLaserThickness?: boolean;
  allowUnknownLaserBed?: boolean;
}

function laserClassOpts(
  classPool: MachineCandidate[],
  req: LaserRequirement,
): LaserClassOpts {
  return {
    allowUnknownLaserThickness: !classHasRealLaserThicknessData(classPool, req),
    allowUnknownLaserBed: !classPool.some(
      (c) => c.capability.maxXMm != null && c.capability.maxYMm != null,
    ),
  };
}

function fitsLaserBed(
  cap: MachineCapability,
  req: LaserRequirement,
  opts?: LaserClassOpts,
): boolean {
  if (cap.maxXMm == null || cap.maxYMm == null) return !!opts?.allowUnknownLaserBed;
  return fitsBed(cap, req.bedLengthMm, req.bedWidthMm);
}

function laserPowerOk(
  cap: MachineCapability,
  req: LaserRequirement,
): boolean | undefined {
  if (!req.power) return undefined;
  if (req.power.requiredW == null) return false;
  return cap.powerKw != null && cap.powerKw * 1000 >= req.power.requiredW;
}

export function isCapable(
  candidate: MachineCandidate,
  req: MachineRequirement,
  opts?: LaserClassOpts,
): boolean {
  const cap = candidate.capability;

  if (
    candidate.availabilityStatus === 'down' ||
    candidate.availabilityStatus === 'retired'
  ) {
    return false;
  }

  switch (req.kind) {
    case 'press_brake': {
      if (cap.maxTonnage != null && cap.maxTonnage < req.tonnage) return false;
      if (cap.maxLengthMm != null && cap.maxLengthMm < req.bendLengthMm * BED_MARGIN)
        return false;
      if (cap.maxThicknessMm != null && cap.maxThicknessMm < req.thicknessMm)
        return false;
      return true;
    }
    case 'hole_forming': {
      if (cap.maxTonnage != null && cap.maxTonnage < req.tonnage * TONNAGE_MARGIN)
        return false;
      return true;
    }
    case 'laser': {
      const limit = laserThicknessLimit(cap, req);
      const powerOk = laserPowerOk(cap, req);
      if (powerOk === false) return false;
      if (limit == null) {
        if (powerOk === undefined && !opts?.allowUnknownLaserThickness) return false;
      } else if (limit < req.thicknessMm) {
        return false;
      }
      if (
        cap.cuttableMaterials?.length &&
        req.materialGrade &&
        !cap.cuttableMaterials.some(
          (m) => m.toLowerCase() === req.materialGrade!.toLowerCase(),
        )
      ) {
        return false;
      }
      return fitsLaserBed(cap, req, opts);
    }
    case 'turret_punch': {
      if (cap.maxTonnage != null && cap.maxTonnage < req.tonnage * TONNAGE_MARGIN)
        return false;
      if (cap.maxThicknessMm != null && cap.maxThicknessMm < req.thicknessMm)
        return false;
      return fitsBed(cap, req.bedLengthMm, req.bedWidthMm);
    }
    case 'waterjet': {
      if (cap.maxThicknessMm != null && cap.maxThicknessMm < req.thicknessMm)
        return false;
      return fitsBed(cap, req.bedLengthMm, req.bedWidthMm);
    }
    case 'shear': {
      const limit = materialThicknessLimit(cap, req.materialFamily);
      if (limit != null && limit < req.thicknessMm) return false;
      if (cap.maxLengthMm != null && cap.maxLengthMm < req.cutLengthMm * BED_MARGIN)
        return false;
      return true;
    }
    case 'plasma_cut':
      return fitsBed(cap, req.bedLengthMm, req.bedWidthMm);
    case 'laser_punch': {
      if (cap.maxTonnage != null && cap.maxTonnage < req.tonnage * TONNAGE_MARGIN)
        return false;
      const limit = materialThicknessLimit(cap, req.materialFamily);
      if (limit != null && limit < req.thicknessMm) return false;
      return fitsBed(cap, req.bedLengthMm, req.bedWidthMm);
    }
    case 'press_forming': {
      if (cap.maxTonnage != null && cap.maxTonnage < req.tonnage * TONNAGE_MARGIN)
        return false;
      const limit = materialThicknessLimit(cap, req.materialFamily);
      if (limit != null && limit < req.thicknessMm) return false;
      return fitsBed(cap, req.bedLengthMm, req.bedWidthMm);
    }
    case 'roll_bending': {
      if (cap.maxThicknessMsMm != null && cap.maxThicknessMsMm < req.thicknessMm)
        return false;
      if (cap.maxLengthMm != null && cap.maxLengthMm < req.rollLengthMm * BED_MARGIN)
        return false;
      return true;
    }
    case 'vmc': {
      if (cap.maxXMm != null && cap.maxXMm < req.xMm * ENVELOPE_MARGIN) return false;
      if (cap.maxYMm != null && cap.maxYMm < req.yMm * ENVELOPE_MARGIN) return false;
      if (cap.maxZMm != null && cap.maxZMm < req.zMm * ENVELOPE_MARGIN) return false;
      if (cap.maxWorkpieceWeightKg != null && cap.maxWorkpieceWeightKg < req.weightKg)
        return false;
      if (cap.powerKw != null && cap.powerKw * MRR_CM3_MIN_PER_KW < req.mrrCm3PerMin)
        return false;
      return true;
    }
    case 'lathe': {
      if (
        cap.maxDiameterMm != null &&
        cap.maxDiameterMm < req.diameterMm * ENVELOPE_MARGIN
      )
        return false;
      if (cap.maxLengthMm != null && cap.maxLengthMm < req.lengthMm * ENVELOPE_MARGIN)
        return false;
      return true;
    }
    case 'injection_molding':
      return checkPress(cap, {
        clampTonnageRequired: req.clampTonnageRequired,
        clampNotDerivableReason: req.clampNotDerivableReason,
        shotGppsG: req.shotGppsG,
        partLengthMm: req.partLengthMm > 0 ? req.partLengthMm : null,
        partWidthMm: req.partWidthMm > 0 ? req.partWidthMm : null,
        estimatedToolHeightMm: req.estimatedToolHeightMm,
      }).capable;
    case 'deburr':
      return deburrCycleSec(candidate, req) != null;
    case 'generic':
      return true;
  }
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function ratio(need: number, have: number | null): number | null {
  if (have == null || have <= 0) return null;
  return clamp01(need / have);
}

export function fitScore(candidate: MachineCandidate, req: MachineRequirement): number {
  const cap = candidate.capability;
  const parts: number[] = [];

  switch (req.kind) {
    case 'press_brake': {
      const t = ratio(req.tonnage, cap.maxTonnage);
      const l = ratio(req.bendLengthMm * BED_MARGIN, cap.maxLengthMm);
      if (t != null) parts.push(t);
      if (l != null) parts.push(l);
      break;
    }
    case 'hole_forming': {
      const t = ratio(req.tonnage * TONNAGE_MARGIN, cap.maxTonnage);
      if (t != null) parts.push(t);
      break;
    }
    case 'laser': {
      const x = ratio(req.bedLengthMm * BED_MARGIN, cap.maxXMm);
      const y = ratio(req.bedWidthMm * BED_MARGIN, cap.maxYMm);
      const thk = ratio(req.thicknessMm, laserThicknessLimit(cap, req));
      const pwr =
        req.power?.requiredW != null
          ? ratio(req.power.requiredW, cap.powerKw != null ? cap.powerKw * 1000 : null)
          : null;
      if (x != null) parts.push(x);
      if (y != null) parts.push(y);
      if (thk != null) parts.push(thk);
      if (pwr != null) parts.push(pwr);
      break;
    }
    case 'turret_punch': {
      const t = ratio(req.tonnage * TONNAGE_MARGIN, cap.maxTonnage);
      const x = ratio(req.bedLengthMm * BED_MARGIN, cap.maxXMm);
      const y = ratio(req.bedWidthMm * BED_MARGIN, cap.maxYMm);
      const thk = ratio(req.thicknessMm, cap.maxThicknessMm);
      if (t != null) parts.push(t);
      if (x != null) parts.push(x);
      if (y != null) parts.push(y);
      if (thk != null) parts.push(thk);
      break;
    }
    case 'waterjet': {
      const x = ratio(req.bedLengthMm * BED_MARGIN, cap.maxXMm);
      const y = ratio(req.bedWidthMm * BED_MARGIN, cap.maxYMm);
      const thk = ratio(req.thicknessMm, cap.maxThicknessMm);
      if (x != null) parts.push(x);
      if (y != null) parts.push(y);
      if (thk != null) parts.push(thk);
      break;
    }
    case 'shear': {
      const thk = ratio(req.thicknessMm, materialThicknessLimit(cap, req.materialFamily));
      const len = ratio(req.cutLengthMm * BED_MARGIN, cap.maxLengthMm);
      if (thk != null) parts.push(thk);
      if (len != null) parts.push(len);
      break;
    }
    case 'plasma_cut': {
      const x = ratio(req.bedLengthMm * BED_MARGIN, cap.maxXMm);
      const y = ratio(req.bedWidthMm * BED_MARGIN, cap.maxYMm);
      if (x != null) parts.push(x);
      if (y != null) parts.push(y);
      break;
    }
    case 'laser_punch': {
      const t = ratio(req.tonnage * TONNAGE_MARGIN, cap.maxTonnage);
      const thk = ratio(req.thicknessMm, materialThicknessLimit(cap, req.materialFamily));
      const x = ratio(req.bedLengthMm * BED_MARGIN, cap.maxXMm);
      const y = ratio(req.bedWidthMm * BED_MARGIN, cap.maxYMm);
      if (t != null) parts.push(t);
      if (thk != null) parts.push(thk);
      if (x != null) parts.push(x);
      if (y != null) parts.push(y);
      break;
    }
    case 'press_forming': {
      const t = ratio(req.tonnage * TONNAGE_MARGIN, cap.maxTonnage);
      const thk = ratio(req.thicknessMm, materialThicknessLimit(cap, req.materialFamily));
      const x = ratio(req.bedLengthMm * BED_MARGIN, cap.maxXMm);
      const y = ratio(req.bedWidthMm * BED_MARGIN, cap.maxYMm);
      if (t != null) parts.push(t);
      if (thk != null) parts.push(thk);
      if (x != null) parts.push(x);
      if (y != null) parts.push(y);
      break;
    }
    case 'roll_bending': {
      const thk = ratio(req.thicknessMm, cap.maxThicknessMsMm);
      const len = ratio(req.rollLengthMm * BED_MARGIN, cap.maxLengthMm);
      if (thk != null) parts.push(thk);
      if (len != null) parts.push(len);
      break;
    }
    case 'vmc': {
      const x = ratio(req.xMm * ENVELOPE_MARGIN, cap.maxXMm);
      const y = ratio(req.yMm * ENVELOPE_MARGIN, cap.maxYMm);
      const z = ratio(req.zMm * ENVELOPE_MARGIN, cap.maxZMm);
      if (x != null) parts.push(x);
      if (y != null) parts.push(y);
      if (z != null) parts.push(z);
      break;
    }
    case 'lathe': {
      const d = ratio(req.diameterMm * ENVELOPE_MARGIN, cap.maxDiameterMm);
      const l = ratio(req.lengthMm * ENVELOPE_MARGIN, cap.maxLengthMm);
      if (d != null) parts.push(d);
      if (l != null) parts.push(l);
      break;
    }
    case 'injection_molding': {
      const t =
        req.clampTonnageRequired == null
          ? null
          : ratio(req.clampTonnageRequired, cap.maxTonnage);
      if (t != null) parts.push(t);
      break;
    }
    case 'deburr':
    case 'generic':
      return 0.7;
  }

  if (parts.length === 0) return 0.5;
  const avg = parts.reduce((s, p) => s + p, 0) / parts.length;
  return Math.max(FIT_FLOOR, avg);
}

function isInMaintenanceWindow(candidate: MachineCandidate, now: Date): boolean {
  if (candidate.availabilityStatus === 'maintenance') return true;
  if (candidate.maintenanceWindowStart && candidate.maintenanceWindowEnd) {
    const start = new Date(candidate.maintenanceWindowStart);
    const end = new Date(candidate.maintenanceWindowEnd);
    if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime())) {
      return now >= start && now <= end;
    }
  }
  return false;
}

function buildReasons(
  candidate: MachineCandidate,
  req: MachineRequirement,
  opts?: LaserClassOpts,
): string[] {
  const cap = candidate.capability;
  const reasons: string[] = [];
  const r0 = (n: number) => Math.round(n * 10) / 10;

  switch (req.kind) {
    case 'press_brake':
      reasons.push(
        `Requires ${r0(req.tonnage)} t (recommended force = theoretical × 1.25)` +
          (cap.maxTonnage != null ? ` ≤ ${r0(cap.maxTonnage)} t machine capacity` : ''),
      );
      if (cap.maxLengthMm != null)
        reasons.push(
          `Bend ${r0(req.bendLengthMm)} mm ≤ ${r0(cap.maxLengthMm)} mm bend length`,
        );
      break;
    case 'hole_forming':
      reasons.push(
        `Requires ${r0(req.tonnage * TONNAGE_MARGIN)} t (incl. 15% margin) for Ø${r0(req.holeDiameterMm)} mm hole extrusion` +
          (cap.maxTonnage != null ? ` ≤ ${r0(cap.maxTonnage)} t machine capacity` : ''),
      );
      break;
    case 'laser': {
      if (req.power?.requiredW != null) {
        reasons.push(
          `${req.power.material} ${r0(req.thicknessMm)} mm needs ≥ ${r0(req.power.requiredW / 1000)} kW (laser cut table, ${r0(req.power.tableThicknessMm!)} mm row)` +
            (cap.powerKw != null
              ? ` ≤ ${r0(cap.powerKw)} kW machine`
              : ' — machine power not on file'),
        );
      }
      if (cap.maxXMm != null && cap.maxYMm != null) {
        reasons.push(
          `Part ${r0(req.bedLengthMm)}×${r0(req.bedWidthMm)} mm fits ${r0(cap.maxXMm)}×${r0(cap.maxYMm)} mm bed`,
        );
      } else if (opts?.allowUnknownLaserBed) {
        reasons.push(
          'No bed size on file for any machine in this class — part fit assumed, not verified',
        );
      }
      if (
        !req.power &&
        opts?.allowUnknownLaserThickness &&
        laserThicknessLimit(cap, req) == null
      ) {
        reasons.push(
          'No real thickness data on file for any machine in this class — capability assumed, not verified',
        );
      }
      break;
    }
    case 'turret_punch':
      reasons.push(
        `Requires ${r0(req.tonnage * TONNAGE_MARGIN)} t (incl. 15% margin)` +
          (cap.maxTonnage != null ? ` ≤ ${r0(cap.maxTonnage)} t machine capacity` : ''),
      );
      if (cap.maxXMm != null && cap.maxYMm != null) {
        reasons.push(
          `Part ${r0(req.bedLengthMm)}×${r0(req.bedWidthMm)} mm fits ${r0(cap.maxXMm)}×${r0(cap.maxYMm)} mm bed`,
        );
      }
      break;
    case 'waterjet':
      if (cap.maxThicknessMm != null)
        reasons.push(
          `Thickness ${r0(req.thicknessMm)} mm ≤ ${r0(cap.maxThicknessMm)} mm machine limit`,
        );
      if (cap.maxXMm != null && cap.maxYMm != null) {
        reasons.push(
          `Part ${r0(req.bedLengthMm)}×${r0(req.bedWidthMm)} mm fits ${r0(cap.maxXMm)}×${r0(cap.maxYMm)} mm bed`,
        );
      }
      break;
    case 'shear': {
      const limit = materialThicknessLimit(cap, req.materialFamily);
      if (limit != null)
        reasons.push(
          `Thickness ${r0(req.thicknessMm)} mm (${req.materialFamily}) ≤ ${r0(limit)} mm machine limit`,
        );
      if (cap.maxLengthMm != null)
        reasons.push(
          `Cut length ${r0(req.cutLengthMm)} mm ≤ ${r0(cap.maxLengthMm)} mm shear bed`,
        );
      break;
    }
    case 'plasma_cut':
      if (cap.maxXMm != null && cap.maxYMm != null) {
        reasons.push(
          `Part ${r0(req.bedLengthMm)}×${r0(req.bedWidthMm)} mm fits ${r0(cap.maxXMm)}×${r0(cap.maxYMm)} mm bed`,
        );
      }
      reasons.push(
        'Thickness feasibility not gated here — see the real per-part cutting-rate table used at costing time',
      );
      break;
    case 'laser_punch': {
      reasons.push(
        `Requires ${r0(req.tonnage * TONNAGE_MARGIN)} t (incl. 15% margin)` +
          (cap.maxTonnage != null ? ` ≤ ${r0(cap.maxTonnage)} t machine capacity` : ''),
      );
      const limit = materialThicknessLimit(cap, req.materialFamily);
      if (limit != null)
        reasons.push(
          `Thickness ${r0(req.thicknessMm)} mm (${req.materialFamily}) ≤ ${r0(limit)} mm machine limit`,
        );
      if (cap.maxXMm != null && cap.maxYMm != null) {
        reasons.push(
          `Part ${r0(req.bedLengthMm)}×${r0(req.bedWidthMm)} mm fits ${r0(cap.maxXMm)}×${r0(cap.maxYMm)} mm bed`,
        );
      }
      break;
    }
    case 'press_forming': {
      reasons.push(
        `Requires ${r0(req.tonnage * TONNAGE_MARGIN)} t (incl. 15% margin, blanking-force estimate)` +
          (cap.maxTonnage != null ? ` ≤ ${r0(cap.maxTonnage)} t machine capacity` : ''),
      );
      const limit = materialThicknessLimit(cap, req.materialFamily);
      if (limit != null)
        reasons.push(
          `Thickness ${r0(req.thicknessMm)} mm (${req.materialFamily}) ≤ ${r0(limit)} mm machine limit`,
        );
      if (cap.maxXMm != null && cap.maxYMm != null) {
        reasons.push(
          `Part ${r0(req.bedLengthMm)}×${r0(req.bedWidthMm)} mm fits ${r0(cap.maxXMm)}×${r0(cap.maxYMm)} mm bed`,
        );
      }
      break;
    }
    case 'roll_bending': {
      if (cap.maxThicknessMsMm != null)
        reasons.push(
          `Thickness ${r0(req.thicknessMm)} mm (mild steel) ≤ ${r0(cap.maxThicknessMsMm)} mm machine limit`,
        );
      if (cap.maxLengthMm != null)
        reasons.push(
          `Roll length ${r0(req.rollLengthMm)} mm ≤ ${r0(cap.maxLengthMm)} mm roll capacity`,
        );
      break;
    }
    case 'vmc':
      if (cap.maxXMm != null && cap.maxYMm != null && cap.maxZMm != null) {
        reasons.push(
          `Part ${r0(req.xMm)}×${r0(req.yMm)}×${r0(req.zMm)} mm fits ` +
            `${r0(cap.maxXMm)}×${r0(cap.maxYMm)}×${r0(cap.maxZMm)} mm envelope (×1.2 margin)`,
        );
      }
      if (cap.maxWorkpieceWeightKg != null)
        reasons.push(
          `${r0(req.weightKg)} kg ≤ ${r0(cap.maxWorkpieceWeightKg)} kg table load`,
        );
      break;
    case 'lathe':
      if (cap.maxDiameterMm != null)
        reasons.push(
          `Ø${r0(req.diameterMm)} mm ≤ Ø${r0(cap.maxDiameterMm)} mm swing (×1.2 margin)`,
        );
      if (cap.maxLengthMm != null)
        reasons.push(
          `Length ${r0(req.lengthMm)} mm ≤ ${r0(cap.maxLengthMm)} mm between centres`,
        );
      break;
    case 'injection_molding':
      reasons.push(
        req.clampTonnageRequired == null
          ? (req.clampNotDerivableReason ?? 'Clamp force not derivable.')
          : `Requires ${r0(req.clampTonnageRequired)} t clamp force (reference model, incl. clampForceSafetyFactor)` +
              (cap.maxTonnage != null
                ? ` ≤ ${r0(cap.maxTonnage)} t machine capacity`
                : ''),
      );
      if (req.shotGppsG != null && req.shotGppsG > 0) {
        reasons.push(
          `Shot ${r0(req.shotGppsG)} g GPPS-equivalent incl. runner` +
            (cap.shotCapacityGrams != null
              ? ` ≤ ${r0(cap.shotCapacityGrams)} g machine shot size`
              : ' — machine shot size not on file'),
        );
      }
      if (req.partLengthMm > 0 && req.partWidthMm > 0) {
        const reqL = req.partLengthMm + IM_TIEBAR_ADDEND_MM;
        const reqW = req.partWidthMm + IM_TIEBAR_ADDEND_MM;
        reasons.push(
          cap.tieBarXMm != null && cap.tieBarYMm != null
            ? `Tie-bar: requires ${reqL.toFixed(0)}×${reqW.toFixed(0)} mm (incl. +45mm allowance), machine has ${cap.tieBarXMm}×${cap.tieBarYMm} mm`
            : `Part footprint ${r0(req.partLengthMm)}×${r0(req.partWidthMm)} mm — tie-bar spec not on file`,
        );
      }
      break;
    case 'deburr': {
      const rate = deburrSecPerMm(candidate, req);
      const sec = deburrCycleSec(candidate, req);
      if (rate && sec != null) {
        reasons.push(
          `${r0(req.burrEdgeLengthMm)} mm burr edge × ${rate.secPerMm.toPrecision(3)} s/mm (${rate.source}) = ${r0(sec)} s`,
        );
        reasons.push(
          `$${((candidate.hourlyRate * sec) / 3600).toFixed(3)} per part at $${candidate.hourlyRate.toFixed(2)}/hr`,
        );
      } else {
        reasons.push('No deburr time rate on file for this machine');
      }
      break;
    }
    case 'generic':
      reasons.push('No dimensional constraints for this process');
      break;
  }

  reasons.push(
    candidate.utilizationKnown
      ? `Utilization ${r0(candidate.utilizationPct)}%`
      : 'Utilization not on file — ranked at a neutral default',
  );
  if (candidate.capabilitySource === 'seed')
    reasons.push('Capability from model seed data — verify against machine plate');
  if (candidate.capabilitySource === 'default_class')
    reasons.push('No capability on file — conservative class defaults applied');
  return reasons;
}

function buildCapabilityCheck(
  candidate: MachineCandidate,
  req: MachineRequirement,
  opts?: LaserClassOpts,
): CapabilityCheck | null {
  if (req.kind === 'shear') {
    const limit = materialThicknessLimit(candidate.capability, req.materialFamily);
    return {
      parameter: 'Thickness',
      materialGrade: req.materialGrade,
      value: req.thicknessMm,
      limit,
      unit: 'mm',
      supported: limit != null ? limit >= req.thicknessMm : true,
    };
  }
  if (req.kind !== 'laser') return null;
  if (req.power?.requiredW != null) {
    const kw = candidate.capability.powerKw;
    return {
      parameter: `Laser power for ${req.thicknessMm} mm`,
      materialGrade: req.materialGrade,
      value: req.power.requiredW / 1000,
      limit: kw,
      unit: 'kW',
      supported: laserPowerOk(candidate.capability, req) === true,
    };
  }
  const limit = laserThicknessLimit(candidate.capability, req);
  return {
    parameter: 'Thickness',
    materialGrade: req.materialGrade,
    value: req.thicknessMm,
    limit,
    unit: 'mm',
    supported:
      limit != null ? limit >= req.thicknessMm : !!opts?.allowUnknownLaserThickness,
  };
}

export function explainCandidate(
  pool: MachineCandidate[],
  machineClass: MachineClass,
  requirement: MachineRequirement,
  machineId: string,
): {
  candidate: MachineCandidate;
  reasons: string[];
  capabilityCheck: CapabilityCheck | null;
} | null {
  const candidate = pool.find(
    (c) => c.machineClass === machineClass && c.machineId === machineId,
  );
  if (!candidate) return null;
  const opts =
    requirement.kind === 'laser'
      ? laserClassOpts(
          pool.filter((c) => c.machineClass === machineClass),
          requirement,
        )
      : undefined;
  const reasons = buildReasons(candidate, requirement, opts);
  if (!isCapable(candidate, requirement, opts)) {
    reasons.unshift('⚠ Outside computed capability for this part — verify feasibility');
  }
  return {
    candidate,
    reasons,
    capabilityCheck: buildCapabilityCheck(candidate, requirement, opts),
  };
}

function makeNoMachineCandidate(cls: MachineClass): MachineCandidate {
  return {
    machineId: null,
    machineName: null,
    commodityCode: null,
    processGroup: null,
    machineClass: cls,
    hourlyRate: 0,
    utilizationPct: 0,
    utilizationKnown: false,
    scheduledLoadPct: null,
    availabilityStatus: 'available',
    nextAvailableAt: null,
    maintenanceWindowStart: null,
    maintenanceWindowEnd: null,
    capability: { ...EMPTY_CAPABILITY },
    capabilitySource: 'default_class',
    capabilityVersion: null,
    operators: null,
    laborRateUsdHr: null,
    pressCycleTimeS: null,
    handlingConstS: null,
    handlingMassCoeffSPerKg: null,
    cutToLengthCycleConstS: null,
    cutToLengthCycleMassCoeffSPerKg: null,
    cutToLengthCutSpeedS: null,
    numberSpindles: null,
    drumIndexTimeS: null,
    transferTimeS: null,
    stockFeedTimeS: null,
    speedSynchronizationTimeS: null,
    maxSpindleRpm: null,
    liveToolingMaxRpm: null,
    rapidTraverseMmPerMin: null,
    setupTimeHr: null,
    machinePowerKw: null,
    preferred: null,
    virtual: null,
    own: false,
    spindlePowerKw: null,
    wireEdmTech: null,
    directOverheadRate: null,
    indirectOverheadRate: null,
  };
}

interface SelectMachineInput {
  pool: MachineCandidate[];
  location: string;
  machineClass: MachineClass;
  requirement: MachineRequirement;
  overrideMachineId?: string | null;
  policyOf?: SelectionPolicyOf;
  now?: Date;
}

export function selectMachine(input: SelectMachineInput): MachineSelectionResult {
  const { pool, location, machineClass, requirement } = input;
  const now = input.now ?? new Date();
  const policyOf = input.policyOf ?? (() => NO_SELECTION_POLICY);

  const lineClasses: readonly string[] =
    requirement.kind === 'deburr' ? DEBURR_MACHINE_CLASSES : [machineClass];
  const classPool = pool.filter((c) => lineClasses.includes(c.machineClass));
  const laserOpts =
    requirement.kind === 'laser' ? laserClassOpts(classPool, requirement) : undefined;
  const eligible = classPool.filter((c) => isCapable(c, requirement, laserOpts));

  if (eligible.length === 0 && !input.overrideMachineId) {
    const unsized =
      requirement.kind !== 'injection_molding'
        ? undefined
        : requirement.clampTonnageRequired == null
          ? requirement.clampNotDerivableReason
          : requirement.shotGppsG == null
            ? SHOT_NOT_DERIVABLE_REASON
            : undefined;
    const reason =
      classPool.length === 0
        ? `No machine of this class in HR Rates for ${location} — not costed; add it to memory/ and seed it`
        : unsized
          ? `${classPool.length} machine${classPool.length === 1 ? '' : 's'} of this class ${classPool.length === 1 ? 'is' : 'are'} in HR Rates for ${location}, but the part cannot be sized for ${classPool.length === 1 ? 'it' : 'them'} — not costed. ${unsized}`
          : `No machine of this class in HR Rates for ${location} can do this part — not costed`;
    const rec: MachineRecommendation = {
      candidate: makeNoMachineCandidate(machineClass),
      score: 0,
      reasons: [reason],
    };
    return {
      balanced: rec,
      cheapest: rec,
      alternatives: [],
      confidence: 0,
      requirement,
      allowOverride: true,
      overridden: false,
    };
  }

  const perPart = requirement.kind === 'deburr';
  const costBasis = (c: MachineCandidate) =>
    perPart ? c.hourlyRate * (deburrCycleSec(c, requirement) ?? Infinity) : c.hourlyRate;
  const fitOf = new Map(eligible.map((c) => [c, fitScore(c, requirement)] as const));
  const byCost = (a: MachineCandidate, b: MachineCandidate) =>
    costBasis(a) - costBasis(b) ||
    fitOf.get(b)! - fitOf.get(a)! ||
    String(a.machineName ?? '').localeCompare(String(b.machineName ?? ''));

  const { pool: choicePool, steps: narrowing } = narrowByPolicy(eligible, policyOf);
  const inPool = new Set(choicePool);
  const ranked = [...choicePool].sort(byCost);
  const outside = eligible.filter((c) => !inPool.has(c)).sort(byCost);
  const cheapestOfAll = [...eligible].sort(byCost)[0];

  const toRecommendation = (c: MachineCandidate): MachineRecommendation => ({
    candidate: c,
    score: Math.round(fitOf.get(c)! * 1000) / 1000,
    reasons: buildReasons(c, requirement, laserOpts),
    capabilityCheck: buildCapabilityCheck(c, requirement, laserOpts),
  });

  let overridden = false;
  let chosenRec: MachineRecommendation | null = null;
  if (input.overrideMachineId) {
    const forced =
      classPool.find((c) => c.machineId === input.overrideMachineId) ??
      pool.find((c) => c.machineId === input.overrideMachineId);
    if (forced) {
      overridden = true;
      const fit = fitScore(forced, requirement);
      chosenRec = {
        candidate: forced,
        score: Math.round(fit * 1000) / 1000,
        reasons: [
          'Manually selected by cost engineer',
          ...buildReasons(forced, requirement, laserOpts),
        ],
        capabilityCheck: buildCapabilityCheck(forced, requirement, laserOpts),
      };
      if (forced.machineClass !== machineClass) {
        chosenRec.reasons.unshift(
          `⚠ Manually overridden with a machine from a different class ('${forced.machineClass}', ` +
            `not '${machineClass}') — verify this is intentional before quoting`,
        );
      }
      if (!isCapable(forced, requirement, laserOpts)) {
        chosenRec.reasons.unshift(
          '⚠ Outside computed capability for this part — verify feasibility',
        );
      }
    }
  }
  if (!chosenRec && !ranked[0]) {
    const rec: MachineRecommendation = {
      candidate: makeNoMachineCandidate(machineClass),
      score: 0,
      reasons: [
        `No machine of this class in HR Rates for ${location} can do this part — not costed`,
      ],
    };
    return {
      balanced: rec,
      cheapest: rec,
      alternatives: [],
      confidence: 0,
      requirement,
      allowOverride: true,
      overridden: false,
    };
  }
  chosenRec ??= toRecommendation(ranked[0]!);
  const cheapestRec = cheapestOfAll ? toRecommendation(cheapestOfAll) : chosenRec;

  const alternatives: MachineCandidate[] = [];
  const offer = (c: MachineCandidate | undefined) => {
    if (
      c &&
      c.machineId !== chosenRec.candidate.machineId &&
      !alternatives.some((a) => a.machineId === c.machineId)
    )
      alternatives.push(c);
  };
  for (const c of ranked) {
    if (alternatives.length < 2) offer(c);
  }
  if (alternatives.length < 2) offer(cheapestOfAll);
  for (const c of outside) {
    if (alternatives.length < 2) offer(c);
  }
  if (lineClasses.length > 1) {
    for (const cls of lineClasses) {
      const shown = [chosenRec.candidate, ...alternatives].some(
        (c) => c.machineClass === cls,
      );
      const best = [...eligible].sort(byCost).find((c) => c.machineClass === cls);
      if (!shown && best) alternatives.push(best);
    }
  }

  const chosenFit = fitScore(chosenRec.candidate, requirement);
  const confidence =
    chosenRec.candidate.capabilitySource === 'default_class'
      ? 40
      : Math.round(chosenFit * 100);

  let availabilityWarning: string | undefined;
  const picked = chosenRec.candidate;
  if (isInMaintenanceWindow(picked, now)) {
    availabilityWarning = picked.nextAvailableAt
      ? `Under maintenance until ${picked.nextAvailableAt.slice(0, 10)}`
      : 'Under maintenance';
  } else if ((picked.scheduledLoadPct ?? 0) >= 90) {
    availabilityWarning = `Heavily booked (${Math.round(picked.scheduledLoadPct!)}% scheduled load)`;
  }

  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const entry = (c: MachineCandidate, chosenFrom: boolean): MachineRankEntry => ({
    machineId: c.machineId,
    machineName: c.machineName,
    hourlyRate: c.hourlyRate,
    preferred: c.preferred,
    virtual: c.virtual,
    own: c.own,
    inPool: chosenFrom,
    fit: r3(fitOf.get(c)!),
    ...(perPart ? { costPerPart: costBasis(c) / 3600 } : {}),
  });
  const ranking: MachineRankEntry[] = [
    ...ranked.map((c) => entry(c, true)),
    ...outside.map((c) => entry(c, false)),
  ];
  const rejected = classPool
    .filter((c) => !eligible.includes(c))
    .map((c) => ({
      machineId: c.machineId,
      machineName: c.machineName,
      reasons: buildReasons(c, requirement, laserOpts),
    }));

  const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
  const steps: SelectionStep[] = [
    {
      rule: 'capable',
      count: eligible.length,
      text: `${many(eligible.length, 'machine', 'machines')} of ${classPool.length} can do the part`,
    },
    ...narrowing,
    {
      rule: 'cheapest',
      count: 1,
      text:
        ranked.length > 1
          ? `the lowest ${perPart ? 'cost per part (machine hour rate x its time)' : 'machine hour rate'} of those ${ranked.length}`
          : 'the one machine left',
    },
  ];

  let decision: MachineSelectionDecision;
  if (overridden) {
    decision = {
      winnerId: chosenRec.candidate.machineId,
      runnerUpId: null,
      decidingFactor: 'override',
    };
  } else if (ranked.length < 2) {
    decision = {
      winnerId: chosenRec.candidate.machineId,
      runnerUpId: null,
      decidingFactor: eligible.length < 2 ? 'only_capable' : 'only_in_pool',
    };
  } else {
    const [a, b] = ranked as [MachineCandidate, MachineCandidate];
    decision = {
      winnerId: a.machineId,
      runnerUpId: b.machineId,
      decidingFactor:
        costBasis(a) !== costBasis(b)
          ? 'cost'
          : fitOf.get(a) !== fitOf.get(b)
            ? 'fit'
            : 'name',
    };
  }

  return {
    balanced: chosenRec,
    cheapest: cheapestRec,
    alternatives,
    confidence,
    requirement,
    allowOverride: true,
    overridden,
    availabilityWarning,
    ranking,
    rejected,
    steps,
    decision,
  };
}
