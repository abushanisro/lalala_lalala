export const DEFAULT_YIELD_PCT = 0.98;

export function resolveYieldPct(yieldPct: number | null | undefined, process: string, warnings: string[]): number {
  if (yieldPct != null) return yieldPct;
  warnings.push(`${process}: no process yield on file — ${DEFAULT_YIELD_PCT * 100}% yield assumed (DEFAULT_YIELD_PCT) for the yield-loss cost`);
  return DEFAULT_YIELD_PCT;
}

export interface InspectionStagePolicy {
  fai: boolean;
  inProcessPerN: number;
  finalPerN: number;
  finalCheckMin: number;
}

export const INSPECTION_SAMPLING_DEFAULT: InspectionStagePolicy = {
  fai: true,
  inProcessPerN: 10,
  finalPerN: 25,
  finalCheckMin: 2,
};

export const MATERIAL_OVERHEAD_PCT = 5;

export const UTILIZATION_ADVISORY_THRESHOLD_PCT = 75;

export const LASER_SPEED_MM_PER_MIN: Record<number, number> = {
  0.8: 8000, 1.0: 6000, 1.2: 5000, 1.5: 4000,
  2.0: 3000, 2.5: 2500, 3.0: 2000, 4.0: 1500,
  5.0: 1200, 6.0: 1000, 8.0: 700,  10.0: 500,
};

const LASER_MATERIAL_SPEED_FACTOR: Record<string, number> = {
  carbon_steel: 1.0,
  stainless:    0.75,
  aluminum:     0.90,
  __default__:  1.0,
};

const STAINLESS_GRADE = /STAINLESS|INOX|\bSUS\s?\d{3}|\bSS\s?[234]\d{2}|AISI\s?[234]\d{2}|\b(?:30[1-4]|31[67]|321|410|430)L?\b|17-4/;

export function classifyMaterialFamily(
  grade: string | null | undefined,
): 'aluminum' | 'stainless' | 'carbon_steel' | 'unknown' {
  const g = (grade ?? '').toUpperCase();
  if (g.trim().length === 0) return 'unknown';
  if (/ALUMIN|AA\s?\d{4}|AL\s?\d{4}|6061|6063|5052|5754|7075|2024|\bT6\b/.test(g)) return 'aluminum';
  if (STAINLESS_GRADE.test(g)) return 'stainless';
  if (/CRCA|IS\s?2062|DC01|MILD|\bMS\b|E250|E350|S235|S355|HR\b|CR[1-5]\b|SECC|SPCC|SGCC|SPHC|SPCE/.test(g)) return 'carbon_steel';
  return 'unknown';
}

const NON_SHEET_FORMABLE = /BRONZE|ALBC|AL\.?\s?BR|CU\s?AL|C9[0-5]\d|GUNMETAL|LG[124]\b|CAST\s?IRON|FG\s?\d{3}|SG\s?IRON|EN-?GJ/i;

export function isSheetFormableMaterial(grade: string | null | undefined): boolean {
  if (!grade || grade.trim().length === 0) return true;
  return !NON_SHEET_FORMABLE.test(grade);
}

export function laserSpeedFactor(grade: string | null | undefined): number {
  const family = classifyMaterialFamily(grade);
  return LASER_MATERIAL_SPEED_FACTOR[family] ?? LASER_MATERIAL_SPEED_FACTOR['__default__']!;
}

export const LASER_PIERCE_SEC: Record<number, number> = {
  0.8: 0.5, 1.0: 0.8, 1.2: 1.0, 1.5: 1.2,
  2.0: 1.5, 2.5: 1.8, 3.0: 2.2, 4.0: 3.0,
  5.0: 4.0, 6.0: 5.0, 8.0: 7.0, 10.0: 9.0,
};

export const PRESS_BRAKE_SEC_PER_BEND: Record<number, number> = {
  1.0: 10, 1.5: 13, 2.0: 15, 2.5: 18,
  3.0: 20, 4.0: 25, 5.0: 30, 6.0: 38,
  8.0: 48, 10.0: 58, 12.0: 70,
};

export const BEND_SHOULDER_RULE_SOURCE =
  'The rule of 8: the V-die opening is 8 times the sheet thickness (Bystronic, "Rules of press brake tool selection"); MISUMI calls it the die shoulder width and gives the bending coefficient 1.33 at 8 t, the coefficient the calculator uses (Sheet Metal workbook TPP!D80)';
export const BEND_COEFFICIENT = 1.33;
export const BEND_RECOMMENDED_FORCE_FACTOR = 1.25;
export const bendShoulderWidthMm = (thicknessMm: number) => 8 * thicknessMm;

export const MATERIAL_UTS_MPA: Record<string, number> = {
  CRCA:    370,  DC01: 370,
  IS2062:  410,  MS: 410,   E250: 410, E350: 490,
  SS304:   620,  SS316: 580, SS316L: 560,
  AL6061:  310,  AA6061: 310,
  AL5052:  230,  AA5052: 230,
};

function catalogAlloyKey(upper: string): string | null {
  const alloy = /\b(?:ANSI|AISI|AA)?\s*(\d{3,4}[A-Z]{0,2})\b/.exec(upper.replace(/^.*,/, ''))?.[1];
  if (!alloy) return null;
  if (/ALUMI(?:N|NI)UM/.test(upper) && /^\d{4}$/.test(alloy)) return `AL${alloy}`;
  if (/STAINLESS/.test(upper)) return `SS${alloy}`;
  return null;
}

export function resolveUtsMpa(grade: string | null | undefined): number | null {
  const upper = (grade ?? '').toUpperCase();
  const catalogKey = catalogAlloyKey(upper);
  if (catalogKey) return MATERIAL_UTS_MPA[catalogKey] ?? null;
  const g = upper.replace(/[\s\-]/g, '');
  const matched = Object.keys(MATERIAL_UTS_MPA).filter((k) => g.includes(k));
  const hit = matched.find((k) => !matched.some((m) => m !== k && m.includes(k)));
  return hit ? MATERIAL_UTS_MPA[hit]! : null;
}

export function estimateBendTonnage(
  utsMpa: number | null,
  thicknessMm: number,
  bendLengthMm: number,
): number | null {
  if (thicknessMm <= 0 || bendLengthMm <= 0 || utsMpa == null || utsMpa <= 0) return null;
  const tons = (thicknessMm * thicknessMm * bendLengthMm * utsMpa * BEND_COEFFICIENT)
    / bendShoulderWidthMm(thicknessMm) / 9810;
  return Math.round(tons * 100) / 100;
}

export function recommendedBendTonnage(
  utsMpa: number | null,
  thicknessMm: number,
  bendLengthMm: number,
): number | null {
  const theoretical = estimateBendTonnage(utsMpa, thicknessMm, bendLengthMm);
  return theoretical == null ? null : Math.round(theoretical * BEND_RECOMMENDED_FORCE_FACTOR * 100) / 100;
}

type BendRadiusMaterial =
  | 'steel' | 'stainless_steel' | 'aluminum' | 'galvanized_steel'
  | 'titanium' | 'brass' | 'copper' | 'heat_resistant_super_alloy';

export function resolveBracket<T>(brackets: ReadonlyArray<readonly [number, T]>, key: number): T {
  const hit = brackets.find(([upperBound]) => key <= upperBound);
  return (hit ?? brackets[brackets.length - 1]!)[1];
}

const BEND_RADIUS_MIN_FACTOR: Record<BendRadiusMaterial, Array<[number, number]>> = {
  steel:                     [[6, 0.8], [12, 1.2], [25, 1.5]],
  stainless_steel:           [[6, 2.0], [12, 2.5], [25, 3.0]],
  aluminum:                  [[6, 1.0], [12, 1.5], [25, 2.0]],
  galvanized_steel:          [[Infinity, 3.5]],
  titanium:                  [[Infinity, 4.5]],
  brass:                     [[Infinity, 0.5]],
  copper:                    [[Infinity, 0.5]],
  heat_resistant_super_alloy: [[1.24, 1.0], [6.35, 2.0]],
};

function classifyBendRadiusMaterial(grade: string | null | undefined): BendRadiusMaterial {
  const g = (grade ?? '').toUpperCase();
  if (/SECC|SGCC|GALV/.test(g)) return 'galvanized_steel';
  if (/ALUMIN|AA\s?\d{4}|AL\s?\d{4}|6061|6063|5052|5754|7075|2024|\bT6\b/.test(g)) return 'aluminum';
  if (STAINLESS_GRADE.test(g)) return 'stainless_steel';
  if (/TITANIUM|\bTI\b/.test(g)) return 'titanium';
  if (/BRASS/.test(g)) return 'brass';
  if (/COPPER|\bCU\b/.test(g)) return 'copper';
  if (/INCONEL|HASTELLOY|SUPER\s?ALLOY|HEAT\s?RESIST/.test(g)) return 'heat_resistant_super_alloy';
  return 'steel';
}

export function resolveBendRadiusMinFactor(grade: string | null | undefined, thicknessMm: number): number {
  const material = classifyBendRadiusMaterial(grade);
  return resolveBracket(BEND_RADIUS_MIN_FACTOR[material], thicknessMm);
}

const MIN_HOLE_DIAMETER_RATIO: Array<[number, number]> = [
  [220, 1.0],
  [345, 1.5],
  [Infinity, 2.0],
];

export function resolveMinHoleDiameterRatio(utsMpa: number): number {
  return resolveBracket(MIN_HOLE_DIAMETER_RATIO, utsMpa);
}

export function estimateTurretPunchTonnage(
  shearStrengthMpa: number | null,
  thicknessMm: number,
  cutLengthMm: number,
): number | null {
  if (thicknessMm <= 0 || cutLengthMm <= 0 || shearStrengthMpa == null || shearStrengthMpa <= 0) return null;
  const theoreticalForceTon = (cutLengthMm * thicknessMm * shearStrengthMpa) / 9810;
  return Math.round(theoreticalForceTon * 1.25 * 100) / 100;
}

const HOLE_FLANGE_PUNCH_CLEARANCE = 0.95;
const HOLE_FLANGE_FORM_FACTOR = (1 / HOLE_FLANGE_PUNCH_CLEARANCE) - 0.7;

export function estimateBurlTonnage(
  utsMpa: number | null,
  thicknessMm: number,
  holeDiameterMm: number,
): number | null {
  if (thicknessMm <= 0 || holeDiameterMm <= 0 || utsMpa == null || utsMpa <= 0) return null;
  const punchPerimeterMm = HOLE_FLANGE_PUNCH_CLEARANCE * Math.PI * holeDiameterMm;
  const forceTon = (punchPerimeterMm * thicknessMm * utsMpa * HOLE_FLANGE_FORM_FACTOR) / 9810;
  return Math.round(forceTon * 100) / 100;
}

export function estimateBurlDiameterMm(
  threads: Array<{ size: string; count: number }>,
  holeDiametersMm: number[],
): number {
  const threadTotalCount = threads.reduce((s, t) => s + t.count, 0);
  if (threadTotalCount > 0) {
    const weightedSum = threads.reduce((s, t) => {
      const m = t.size.match(/M\s*(\d+(?:\.\d+)?)/i);
      return s + t.count * (m ? parseFloat(m[1]!) : 4);
    }, 0);
    return weightedSum / threadTotalCount;
  }
  return holeDiametersMm.length > 0 ? Math.min(...holeDiametersMm) : 3;
}

export const TAP_CYCLE_SEC: Record<string, number> = {
  'M2': 4, 'M2.5': 5, 'M3': 6, 'M4': 7, 'M5': 8,
  'M6': 10, 'M8': 14, 'M10': 18, 'M12': 22, 'M16': 28,
};

const ISO_261_COARSE_PITCH_MM: Record<number, number> = {
  1: 0.25, 1.1: 0.25, 1.2: 0.25, 1.4: 0.3, 1.6: 0.35, 1.8: 0.35, 2: 0.4, 2.2: 0.45, 2.5: 0.45,
  3: 0.5, 3.5: 0.6, 4: 0.7, 4.5: 0.75, 5: 0.8, 6: 1, 7: 1, 8: 1.25, 9: 1.25, 10: 1.5, 11: 1.5,
  12: 1.75, 14: 2, 16: 2, 18: 2.5, 20: 2.5, 22: 2.5, 24: 3, 27: 3, 30: 3.5, 33: 3.5,
  36: 4, 39: 4, 42: 4.5, 45: 4.5, 48: 5, 52: 5, 56: 5.5, 60: 5.5, 64: 6, 68: 6,
};

export function isoCoarsePitchMm(nominalDiameterMm: number): number | null {
  return ISO_261_COARSE_PITCH_MM[nominalDiameterMm] ?? null;
}

const ASSUMED_TAP_DIAMETER_MM = 4;
const ASSUMED_THREAD_PITCH_MM = 0.7;

const TAP_SURFACE_SPEED_M_MIN_BY_MATERIAL: Record<string, number> = {
  carbon_steel: 11.5,
  stainless: 8.5,
  aluminum: 16,
  __default__: 11.5,
};
export const TAP_SURFACE_SPEED_SOURCE: Record<string, string> = {
  carbon_steel: 'the Machining calculator workbook, Tapping sheet D39: Mild steels, HSS tapping 11 - 12 m/min (the middle, 11.5)',
  stainless: 'the Machining calculator workbook, Tapping sheet D47: Stainless steels, HSS tapping 8 - 9 m/min (the middle, 8.5)',
  aluminum: 'the Machining calculator workbook, Tapping sheet D51: Aluminium alloys, HSS tapping 14 - 18 m/min (the middle, 16)',
  __default__: 'the Machining calculator workbook, Tapping sheet D39: Mild steels, HSS tapping 11 - 12 m/min (the middle, 11.5), the baseline for a material of no known family',
};

const TAP_APPROACH_SEC = 1;
const TAP_TOOL_CHANGE_SEC = 4.2;
const TAP_UNLOAD_SEC = 1;
export const TAP_MOTION_SOURCES = {
  approach: 'Closest published basis: the spindle start of a general-purpose machining centre, Numeryx An-101 (numeryx.com/cnc/drilling51.htm): "at 2000 rpm the accel time is 1 sec" (a tapping centre: 0.15 s, Brother SPEEDIO S1000X1)',
  toolChange: 'A vertical machining centre\'s average tool-to-tool time: Haas VF-2 specification (haas.co.uk/machines/vf-2), "Tool-to-Tool (avg) 4.2 sec"',
  unload: 'Closest published basis: the spindle stop of a general-purpose machining centre, Numeryx An-101 (numeryx.com/cnc/drilling51.htm): "at 2000 rpm the accel time is 1 sec" (a tapping centre: 0.15 s, Brother SPEEDIO S1000X1)',
} as const;

export function tapEngagementDepthMm(diameterMm: number, materialFamily: string): number {
  return (materialFamily === 'aluminum' ? 2 : 1) * diameterMm;
}
export const TAP_ENGAGEMENT_SOURCE =
  'Thread engagement: 1 x the nominal diameter in steel, 2 x in aluminium (Nord-Lock, "The experts: thread engagement in a tapped hole": "approximately 1 times the nominal diameter in steel", "2 times the nominal diameter in aluminum")';

interface TapPhysicsResult {
  rpm: number;
  machiningTimeSec: number;
  approachSec: number;
  retractSec: number;
  toolChangeSec: number;
  perHoleSec: number;
  totalSecWithoutUnload: number;
}

export function computeTapPhysics(
  diameterMm: number,
  count: number,
  pitchMm: number,
  depthMm: number,
  surfaceSpeedMMin: number,
): TapPhysicsResult {
  const rpm = (surfaceSpeedMMin * 1000) / (Math.PI * diameterMm);
  const feedMmPerMin = rpm * pitchMm;
  const machiningTimeSec = feedMmPerMin > 0 ? (depthMm / feedMmPerMin) * 60 : 0;
  const retractSec = machiningTimeSec;
  const perHoleSec = TAP_APPROACH_SEC + machiningTimeSec + retractSec;
  return {
    rpm,
    machiningTimeSec,
    approachSec: TAP_APPROACH_SEC,
    retractSec,
    toolChangeSec: TAP_TOOL_CHANGE_SEC,
    perHoleSec: Math.round(perHoleSec * 100) / 100,
    totalSecWithoutUnload: Math.round((TAP_TOOL_CHANGE_SEC + perHoleSec * count) * 100) / 100,
  };
}

interface TapCycleBreakdown {
  toolChangeSec: number;
  perHoleSec: number;
  tapSec: number;
  totalSec: number;
  pitchMm: number;
  depthMm: number;
  pitchIsAssumed: boolean;
  depthIsAssumed: boolean;
  surfaceSpeedMMin: number;
  materialFamily: string;
}

interface TapPhysicsInputs {
  diameterMm: number;
  diameterIsAssumed: boolean;
  pitchMm: number;
  pitchIsAssumed: boolean;
  depthMm: number;
  depthIsAssumed: boolean;
  surfaceSpeedMMin: number;
  materialFamily: string;
}

export function resolveTapPhysicsInputs(
  sizeStr: string,
  pitchMmIn: number | null | undefined,
  depthMmIn: number | null | undefined,
  fallbackDepthMm: number | null,
  materialGrade?: string | null,
): TapPhysicsInputs {
  const diaMatch = sizeStr.match(/M\s*(\d+(?:\.\d+)?)/i);
  const diameterIsAssumed = !diaMatch;
  const diameterMm = diaMatch ? parseFloat(diaMatch[1]) : ASSUMED_TAP_DIAMETER_MM;
  const tablePitch = isoCoarsePitchMm(diameterMm);
  const pitchIsAssumed = pitchMmIn == null && tablePitch == null;
  const pitchMm = pitchMmIn ?? tablePitch ?? ASSUMED_THREAD_PITCH_MM;
  const depthIsAssumed = depthMmIn == null || depthMmIn <= 0;
  const materialFamily = classifyMaterialFamily(materialGrade);
  const fallback = fallbackDepthMm != null && fallbackDepthMm > 0 ? fallbackDepthMm : tapEngagementDepthMm(diameterMm, materialFamily);
  const depthMm = depthIsAssumed ? Math.max(fallback, 0.1) : depthMmIn!;
  const surfaceSpeedMMin = TAP_SURFACE_SPEED_M_MIN_BY_MATERIAL[materialFamily] ?? TAP_SURFACE_SPEED_M_MIN_BY_MATERIAL['__default__']!;
  return { diameterMm, diameterIsAssumed, pitchMm, pitchIsAssumed, depthMm, depthIsAssumed, surfaceSpeedMMin, materialFamily };
}

export function computeTapCycleSec(
  sizeStr: string,
  count: number,
  pitchMmIn: number | null | undefined,
  depthMmIn: number | null | undefined,
  fallbackDepthMm: number | null,
  materialGrade?: string | null,
): TapCycleBreakdown {
  const { diameterMm, pitchMm, pitchIsAssumed, depthMm, depthIsAssumed, surfaceSpeedMMin, materialFamily } =
    resolveTapPhysicsInputs(sizeStr, pitchMmIn, depthMmIn, fallbackDepthMm, materialGrade);

  const physics = computeTapPhysics(diameterMm, count, pitchMm, depthMm, surfaceSpeedMMin);

  return {
    toolChangeSec: physics.toolChangeSec,
    perHoleSec: physics.perHoleSec,
    tapSec: Math.round(physics.machiningTimeSec * 100) / 100,
    totalSec: physics.totalSecWithoutUnload,
    pitchMm,
    pitchIsAssumed,
    depthMm: Math.round(depthMm * 100) / 100,
    depthIsAssumed,
    surfaceSpeedMMin,
    materialFamily,
  };
}

export { TAP_UNLOAD_SEC };

export const DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL: Record<string, number> = {
  carbon_steel: 30,
  stainless: 15,
  aluminum: 80,
  __default__: 30,
};

const DRILL_FEED_MM_PER_REV = 0.15;

export const COUNTERSINK_SPEED_FACTOR = 0.25;

export const HOLE_OP_UNLOAD_SEC = TAP_UNLOAD_SEC;

interface DrillingSpeedFeed {
  surfaceSpeedMMin: number;
  feedMmPerRev: number;
  materialFamily: string;
}

export function resolveDrillingSpeedFeed(
  materialGrade: string | null | undefined,
  speedFactor: number = 1,
): DrillingSpeedFeed {
  const materialFamily = classifyMaterialFamily(materialGrade);
  const baseSpeed = DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL[materialFamily] ?? DRILL_SURFACE_SPEED_M_MIN_BY_MATERIAL['__default__']!;
  return {
    surfaceSpeedMMin: Math.round(baseSpeed * speedFactor * 100) / 100,
    feedMmPerRev: DRILL_FEED_MM_PER_REV,
    materialFamily,
  };
}

export const DEBURR_SEC_PER_METRE = 60;
export const DEBURR_SEC_PER_PIERCE = 0.5;

export const TIGHT_TOLERANCE_REAM_THRESHOLD_MM = 0.05;

export const REAM_SURFACE_SPEED_M_MIN_BY_MATERIAL: Record<string, number> = {
  carbon_steel: 11,
  stainless: 6,
  aluminum: 12,
  __default__: 11,
};

const REAM_FEED_MM_PER_REV_PER_MM_DIAMETER = 0.02;

interface ReamPhysicsInputs {
  surfaceSpeedMMin: number;
  feedMmPerRev: number;
  materialFamily: string;
}

export function resolveReamPhysicsInputs(diameterMm: number, materialGrade: string | null | undefined): ReamPhysicsInputs {
  const materialFamily = classifyMaterialFamily(materialGrade);
  const surfaceSpeedMMin = REAM_SURFACE_SPEED_M_MIN_BY_MATERIAL[materialFamily] ?? REAM_SURFACE_SPEED_M_MIN_BY_MATERIAL['__default__']!;
  const feedMmPerRev = Math.round(REAM_FEED_MM_PER_REV_PER_MM_DIAMETER * diameterMm * 1000) / 1000;
  return { surfaceSpeedMMin, feedMmPerRev, materialFamily };
}

export interface SurfaceTreatmentDbRate {
  treatmentType: string;
  label: string;
  machineName: string | null;
  totalCostFromCalculatorLocal?: number;
  cycleTimeMin?: number;
  hourlyRateLocal?: number;
  calculatorId?: string | null;
  calculatorVersion?: number | null;
  gap?: import('../../../dto/cost-breakdown.dto').PhysicsGap | null;
  confidence?: import('../../../dto/cost-breakdown.dto').ConfidenceLevel;
  resolutionStatus?: import('../../../dto/cost-breakdown.dto').ResolutionStatus;
}

type InspectionResourceClass = 'CMM' | 'MANUAL_INSPECTION' | 'OTHER';

const MANUAL_INSPECTION_NAME_PATTERN =
  /\bmanual\s+inspection\b|\bmanual\s+bench\b|\binspection\s+bench\b|\bgauge\s+bench\b/i;

export const CMM_NAME_PATTERN = /\bcmm\b|coordinate measur|video measur|vision measur/i;

export function classifyInspectionResource(
  machineClass: string | null | undefined,
  machineName: string | null | undefined,
): InspectionResourceClass {
  const name = machineName ?? '';
  if (MANUAL_INSPECTION_NAME_PATTERN.test(name)) return 'MANUAL_INSPECTION';
  if (machineClass === 'cmm') return 'CMM';
  if (machineClass == null && CMM_NAME_PATTERN.test(name)) return 'CMM';
  return 'OTHER';
}

export const WATERJET_ABRASIVE_KG_PER_MIN = 0.5;

export const SHEARING_CUTS_PER_BLANK = 2;

export const RATES_SOURCE_LABEL = 'Location benchmark rates v2 (2026)';

export const DEFAULT_COSTING_LOCATION = 'India';

interface MachineRegistryEntry {
  commodityCodes: readonly string[];
  processGroupKeywords: readonly string[];
  machineClassKeywords: readonly string[];
}

export const MACHINE_REGISTRY = {
  fiber_laser:    { commodityCodes: ['SM-LASER-2K', 'SM-LASER-4K', 'SM-LASER-6K', 'SM-LASER-2KW', 'SM-LASER-4KW', 'SM-LASER-6KW'], processGroupKeywords: ['Laser', 'Sheet Metal', 'Sheet metal', 'Fiber Laser', 'Laser Cutting'],                                              machineClassKeywords: ['Fiber Laser'] },
  co2_laser:      { commodityCodes: [],                                                                                              processGroupKeywords: ['Laser', 'Sheet Metal', 'Sheet metal', 'CO2 Laser', 'Laser Cutting'],                                                 machineClassKeywords: ['CO2 Laser', 'CO2', 'Laser Cut', 'Laser Cutter', 'Laser Cutting Machine'] },
  laser_3d:       { commodityCodes: [],                                                                                              processGroupKeywords: ['Laser', 'Sheet Metal', 'Sheet metal', 'Laser Cutting', '3D Laser'],                                                    machineClassKeywords: ['3D Laser'] },
  press_brake:    { commodityCodes: ['SM-BRAKE-80T', 'SM-BRAKE-160T', 'SM-BRAKE-320T'],                                             processGroupKeywords: ['Press Brake', 'Bending', 'Bend Brake', 'Sheet Metal', 'Sheet metal'],                                               machineClassKeywords: ['Press Brake', 'Bending Machine', 'Bend Brake'] },
  turret_punch:   { commodityCodes: ['SM-PUNCH-CNC'],                                                                                processGroupKeywords: ['Turret', 'Punch', 'Sheet Metal', 'Sheet metal'],                                                                     machineClassKeywords: ['Turret Punch', 'CNC Punch', 'Punching'] },
  waterjet:       { commodityCodes: ['SM-WATERJET'],                                                                                 processGroupKeywords: ['Waterjet', 'Sheet Metal', 'Sheet metal'],                                                                            machineClassKeywords: ['Waterjet', 'Water Jet', 'Abrasive Jet'] },
  router_2axis:   { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Router Cutting'],                                                                      machineClassKeywords: ['2-Axis Router', '2 Axis Router'] },
  oxyfuel_cut:    { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Cutting'],                                                                             machineClassKeywords: ['Oxyfuel', 'Oxy Fuel', 'Oxy-Fuel'] },
  shear:          { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Sheet Cutting', 'Cutting'],                                                            machineClassKeywords: ['Shear', 'Shearing'] },
  cut_to_length:  { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Sheet Cutting', 'Cutting'],                                                            machineClassKeywords: ['Cut To Length', 'CTL'] },
  laser_punch:    { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Bending/Floating /Forming', 'Cutting'],                                              machineClassKeywords: ['Laser Punch'] },
  plasma_cut:     { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Cutting'],                                                                             machineClassKeywords: ['Plasma Cut', 'Plasma Cutting'] },
  plasma_punch:   { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Sheet Metal Fabrication'],                                                              machineClassKeywords: ['Plasma Punch'] },
  roll_bending_2: { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Bending/Floating /Forming'],                                                            machineClassKeywords: ['2 Roll Bender', '2-Roll Bender'] },
  roll_bending_3: { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Bending/Floating /Forming'],                                                            machineClassKeywords: ['3 Roll Bender', '3-Roll Bender'] },
  roll_bending_4: { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Bending/Floating /Forming'],                                                            machineClassKeywords: ['4 Roll Bender', '4-Roll Bender'] },
  standard_press: { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Bending', 'Forming'],                                                                   machineClassKeywords: ['Standard Press'] },
  tandem_press:   { commodityCodes: [],                                                                                              processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Bending', 'Forming'],                                                                   machineClassKeywords: ['Tandem Press'] },
  progressive_die_press: { commodityCodes: [],                                                                                       processGroupKeywords: ['Sheet Metal', 'Sheet metal', 'Bending', 'Forming'],                                                                   machineClassKeywords: ['Progressive Die Press'] },
  tapping:        { commodityCodes: ['SM-TAP-CNC'],                                                                                  processGroupKeywords: ['Tapping', 'Sheet Metal', 'Sheet metal', 'Machining'],                                                               machineClassKeywords: ['Tapping', 'Tap', 'CNC Tap'] },
  deburring:      { commodityCodes: ['BENCH-DEBURR', 'SM-DEBURR'],                                                                   processGroupKeywords: ['Deburr', 'Finishing', 'Vibratory', 'Tumbling', 'Deslag'],                                        machineClassKeywords: ['Deburring', 'Bench', 'Deburr', 'Vibratory', 'Tumbl', 'Vibro', 'Finishing Cell', 'Deslag', 'Rotary', 'Wide Belt', 'Belt Deburr'] },
  manual_deburr:  { commodityCodes: [],                                                                                              processGroupKeywords: ['Finishing', 'Deburring', 'Machining'],                                                                              machineClassKeywords: ['Manual Deburr'] },
  manual_bench_cell: { commodityCodes: [], processGroupKeywords: ['Machining', 'Finishing'], machineClassKeywords: ['Manual Bench Cell'] },
  cylindrical_grinder: { commodityCodes: [],                                                                                          processGroupKeywords: ['Grinding', 'Finishing', 'Machining'],                                                                              machineClassKeywords: ['Cylindrical Grind'] },
  jig_bore:       { commodityCodes: [],                                                                                              processGroupKeywords: ['Drilling', 'Boring', 'Machining'],                                                                                 machineClassKeywords: ['Jig Bore'] },
  jig_grind:      { commodityCodes: [],                                                                                              processGroupKeywords: ['Grinding', 'Drilling', 'Boring', 'Machining'],                                                                      machineClassKeywords: ['Jig Grind'] },
  internal_grinder: { commodityCodes: [],                                                                                           processGroupKeywords: ['Grinding', 'Finishing', 'Machining'],                                                                              machineClassKeywords: ['Internal Grind'] },
  reciprocating_surface_grinder: { commodityCodes: [],                                                                                           processGroupKeywords: ['Grinding', 'Finishing', 'Machining'],                                                                              machineClassKeywords: ['Reciprocating Surface Grind'] },
  broach:         { commodityCodes: [],                                                                                              processGroupKeywords: ['Broaching', 'Machining'],                                                                                            machineClassKeywords: ['Broach'] },
  hob_machine:    { commodityCodes: [], processGroupKeywords: ['Hobbing', 'Machining'], machineClassKeywords: ['Hob'] },
  shaver:         { commodityCodes: [], processGroupKeywords: ['Shaving', 'Machining'], machineClassKeywords: ['Shaver'] },
  wire_edm:       { commodityCodes: [],                                                                                              processGroupKeywords: ['EDM', 'Machining'],                                                                                                  machineClassKeywords: ['Wire EDM'] },
  cleaning:       { commodityCodes: [],                                                                                              processGroupKeywords: ['Cleaning'],                                                                                       machineClassKeywords: ['Ultrasonic', 'Cleaning', 'Clean', 'Degreas'] },
  cmm:            { commodityCodes: ['QA-CMM', 'SM-CMM-SM'],                                                                         processGroupKeywords: ['Inspection', 'Quality'],                                                                         machineClassKeywords: ['CMM', 'Coordinate', 'Video Measuring', 'Vision Measuring', 'Inspection'] },
  drill_press:    { commodityCodes: ['SM-DRILL', 'CNC-DRILL'],                                                                       processGroupKeywords: ['Drilling', 'Machining'],                                                                                            machineClassKeywords: ['Drill Press', 'Drilling', 'Bench Drill'] },
  pem_press:      { commodityCodes: ['SM-PEM-PRESS'],                                                                                processGroupKeywords: ['Hardware Insertion', 'Assembly'],                                                                                   machineClassKeywords: ['PEM Press', 'PEM Insertion', 'Fastener Press', 'Clinch Press'] },
  hole_forming:   { commodityCodes: [],                                                                                              processGroupKeywords: ['Forming', 'Hole Forming', 'Burring', 'Sheet Metal', 'Sheet metal'],                                                 machineClassKeywords: ['Burring', 'Hole Flanging', 'Flanging Press', 'Hole Forming', 'Burl'] },
  gun_drill:        { commodityCodes: [],                                                                                            processGroupKeywords: ['Drilling', 'Machining'],                                                                                            machineClassKeywords: ['Gun Drill', 'Gun Drilling'] },
  deep_bore_machine: { commodityCodes: [],                                                                                           processGroupKeywords: ['Drilling', 'Machining'],                                                                                            machineClassKeywords: ['Deep Bore', 'Deep Bore Machine', 'Trepan'] },
  machining_inspection: { commodityCodes: [],                                                                                        processGroupKeywords: ['Machining'],                                                                                                        machineClassKeywords: ['machining_inspection'] },
  xrf_analyzer: { commodityCodes: [], processGroupKeywords: ['Machining'], machineClassKeywords: ['xrf_analyzer'] },
  special_inspection: { commodityCodes: [],                                                                                          processGroupKeywords: ['Machining'],                                                                                                        machineClassKeywords: ['special_inspection', 'Special Inspection'] },
  '3_axis_mill':    { commodityCodes: [], processGroupKeywords: ['Machining'], machineClassKeywords: ['3 Axis Mill', '3-Axis Mill', '3-Axis', '3 Axis', '3AX', 'VMC 3', '3-axis'] },
  '4_axis_mill':    { commodityCodes: [], processGroupKeywords: ['Machining'], machineClassKeywords: ['4 Axis Mill', '4-Axis Mill', '4-Axis', '4 Axis', '4AX', 'VMC 4', '4-axis'] },
  '5_axis_mill':    { commodityCodes: [], processGroupKeywords: ['Machining'], machineClassKeywords: ['5 Axis Mill', '5-Axis Mill', '5-Axis', '5 Axis', '5AX', '5-axis'] },
  '2_axis_lathe':   { commodityCodes: [], processGroupKeywords: ['Machining'], machineClassKeywords: ['2 Axis Lathe', '2-Axis Lathe'] },
  '3_axis_lathe':   { commodityCodes: [], processGroupKeywords: ['Machining'], machineClassKeywords: ['3 Axis Lathe', '3-Axis Lathe'] },
  '2_axis_bar_feed_lathe_with_sub_spindle': { commodityCodes: [], processGroupKeywords: ['Machining'], machineClassKeywords: ['2 Axis Bar Feed Lathe with Sub Spindle'] },
  '3_axis_bar_feed_lathe_with_sub_spindle': { commodityCodes: [], processGroupKeywords: ['Machining'], machineClassKeywords: ['3 Axis Bar Feed Lathe with Sub Spindle'] },
  simultaneous_turning: { commodityCodes: [] as string[], processGroupKeywords: ['Machining'], machineClassKeywords: ['Simultaneous Turning', 'Multi-Spindle', 'Multi Spindle'] },
  machining_millturn: { commodityCodes: [],                                                                                          processGroupKeywords: ['Mill-Turn', 'Turn-Mill', 'Machining'],                                                                               machineClassKeywords: ['MillTurn'] },
  injection_molding: { commodityCodes: ['IM-SMALL', 'IM-MED', 'IM-LARGE', 'SM-IM-100T', 'SM-IM-200T', 'SM-IM-500T'],             processGroupKeywords: ['Injection Molding', 'Plastic Molding', 'Injection Mold', 'Plastics'],                            machineClassKeywords: ['Injection Molding', 'Injection Molder', 'IMM', 'Injection Mold'] },
  structural_foam_molding: { commodityCodes: [] as string[], processGroupKeywords: ['Injection Molding', 'Plastic Molding'], machineClassKeywords: ['Structural Foam', 'Foam Molder', 'Foam Molding'] },
  assembly_molding_insert_injection_molding: { commodityCodes: [] as string[], processGroupKeywords: ['Assembly Molding'], machineClassKeywords: ['Insert Injection Molding'] },
  assembly_plastic_molding_multi_shot_molding: { commodityCodes: [] as string[], processGroupKeywords: ['Assembly Plastic Molding'], machineClassKeywords: ['Multi-Shot Molding'] },
  compression_molding: { commodityCodes: [] as string[], processGroupKeywords: ['Injection Molding', 'Plastic Molding'], machineClassKeywords: ['Compression Molding', 'Compression Press'] },
  reaction_injection_molding: { commodityCodes: [] as string[], processGroupKeywords: ['Injection Molding', 'Plastic Molding'], machineClassKeywords: ['Reaction Injection', 'RIM', 'Reactor'] },
  surface_treatment: { commodityCodes: [] as string[], processGroupKeywords: ['Surface Treatment'], machineClassKeywords: [] as string[] },
} as const satisfies Record<string, MachineRegistryEntry>;

export type MachineClass = keyof typeof MACHINE_REGISTRY;

interface LocationCurrencyInfo {
  readonly code: string;
  readonly symbol: string;
  readonly materialCol: string;
}

export const LOCATION_INFO: Readonly<Record<string, LocationCurrencyInfo>> = {
  'India':     { code: 'INR', symbol: '₹', materialCol: 'cost_india'    },
  'USA':       { code: 'USD', symbol: '$', materialCol: 'cost_usa'      },
  'China':     { code: 'CNY', symbol: '¥', materialCol: 'cost_china'    },
  'Germany':   { code: 'EUR', symbol: '€', materialCol: 'cost_germany'  },
  'France':    { code: 'EUR', symbol: '€', materialCol: 'cost_france'   },
  'W. Europe': { code: 'EUR', symbol: '€', materialCol: 'cost_w_europe' },
  'E. Europe': { code: 'EUR', symbol: '€', materialCol: 'cost_e_europe' },
  'UK':        { code: 'GBP', symbol: '£', materialCol: 'cost_uk'       },
  'Vietnam':   { code: 'USD', symbol: '$', materialCol: 'cost_vietnam'  },
  'Mexico':    { code: 'MXN', symbol: 'MX$', materialCol: 'cost_mexico'   },
  'Other':     { code: 'USD', symbol: '$', materialCol: 'cost_usa'      },
} as const;

export const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(LOCATION_INFO).map((info) => [info.code, info.symbol]),
);

export function listFactoryLocations(): Array<{ location: string; code: string; symbol: string }> {
  return Object.entries(LOCATION_INFO).map(([location, info]) => ({ location, code: info.code, symbol: info.symbol }));
}
