import {
  recommendedBendTonnage,
  estimateBurlTonnage,
  estimateTurretPunchTonnage,
} from '../../core/default-rates.constants';
import type { SourceRef } from '../../../../dto/cost-breakdown.dto';

export const MATERIAL_MRR_CM3_MIN: Record<string, number> = {
  MS: 60,
  SS: 30,
  AL: 150,
  CU: 45,
  OTHER: 60,
};

export type LaserMaterialFamily = 'MS' | 'SS' | 'AL' | 'CU' | 'OTHER';

export const ENVELOPE_MARGIN = 1.2;
export const BED_MARGIN = 1.1;
export const TONNAGE_MARGIN = 1.15;

const IM_TIEBAR_RUNNER_ALLOWANCE_MM = 20;
const IM_TIEBAR_PLATEN_CLEARANCE_MM = 25;
export const IM_TIEBAR_ADDEND_MM =
  IM_TIEBAR_RUNNER_ALLOWANCE_MM + IM_TIEBAR_PLATEN_CLEARANCE_MM;

export function classifyLaserMaterial(grade: string | null): LaserMaterialFamily {
  if (!grade) return 'OTHER';
  const ordered = grade
    .toUpperCase()
    .replace(/([A-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Z])/g, '$1 $2')
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const tokens = new Set(ordered);
  const has = (...keys: string[]) => keys.some((k) => tokens.has(k));
  const firstOf = (...keys: string[]) => ordered.findIndex((t) => keys.includes(t));

  if (has('SS', 'STAINLESS', 'INOX', '304', '316', '321', '410', '430')) return 'SS';
  if (has('BRONZE', 'BRASS')) return 'CU';
  // metals have no laser family of their own: the grade falls through to OTHER.
  const aluminiumAt = firstOf('AL', 'ALU', 'ALUMINIUM', 'ALUMINUM');
  const otherBaseAt = firstOf(
    'TI',
    'TITANIUM',
    'MG',
    'MAGNESIUM',
    'NI',
    'NICKEL',
    'ZN',
    'ZINC',
  );
  const aluminiumIsAnAddition =
    aluminiumAt >= 0 && otherBaseAt >= 0 && otherBaseAt < aluminiumAt;
  if (
    !aluminiumIsAnAddition &&
    (aluminiumAt >= 0 || has('6061', '6063', '5052', '7075', '2024'))
  )
    return 'AL';
  if (
    has('CU', 'CUZN', 'COPPER', 'BRASS', 'BRONZE') ||
    /C\s?(110|260)|CU\s?ZN|CW\s?\d{3}/.test(grade.toUpperCase())
  )
    return 'CU';
  if (
    has(
      'MS',
      'CRCA',
      'HRC',
      'HR',
      'CR',
      'MILD',
      'STEEL',
      '2062',
      '513',
      'SPCC',
      'SPCD',
      'SPCE',
      'SECC',
      'SECD',
      'SECE',
      'SGCC',
      'SGCD',
    ) ||
    /IS\s?(2062|513)|EN\s?(8|1A)|Q\s?235|S\s?(235|355)|DC\s?0[1-6]|E\s?(250|350)/.test(
      grade.toUpperCase(),
    )
  )
    return 'MS';
  return 'OTHER';
}

const NON_FERROUS_BASE =
  /\b(TI|TITANIUM|MG|MAGNESIUM|NI|NICKEL|INCONEL|MONEL|HASTELLOY|ZN|ZINC|ZAMAK)\b/;
const FERROUS = /\b(STEEL|IRON|AISI|SAE|EN|IS|DIN|S\d{3}|C\d{2})\b/;

export function nonFerrousBaseMetal(grade: string | null | undefined): boolean {
  const g = (grade ?? '').toUpperCase().replace(/([A-Z])-(\d)/g, '$1 $2');
  const base = NON_FERROUS_BASE.exec(g);
  if (!base) return false;
  const ferrous = FERROUS.exec(g);
  return !ferrous || base.index < ferrous.index;
}

interface PressBrakeRequirement {
  kind: 'press_brake';
  tonnage: number;
  bendLengthMm: number;
  thicknessMm: number;
}

interface HoleFormingRequirement {
  kind: 'hole_forming';
  tonnage: number;
  holeDiameterMm: number;
  thicknessMm: number;
}

export interface LaserRequirement {
  kind: 'laser';
  thicknessMm: number;
  materialFamily: LaserMaterialFamily;
  materialGrade: string | null;
  bedLengthMm: number;
  bedWidthMm: number;
  power?: LaserPowerRequirement;
}

export interface LaserPowerRequirement {
  material: string;
  tableThicknessMm: number | null;
  requiredW: number | null;
}

interface VmcRequirement {
  kind: 'vmc';
  xMm: number;
  yMm: number;
  zMm: number;
  weightKg: number;
  mrrCm3PerMin: number;
}

interface LatheRequirement {
  kind: 'lathe';
  diameterMm: number;
  lengthMm: number;
}

interface GenericRequirement {
  kind: 'generic';
}

export interface ShearRequirement {
  kind: 'shear';
  thicknessMm: number;
  materialFamily: LaserMaterialFamily;
  materialGrade: string | null;
  cutLengthMm: number;
}

export interface PlasmaCutRequirement {
  kind: 'plasma_cut';
  bedLengthMm: number;
  bedWidthMm: number;
}

export interface LaserPunchRequirement {
  kind: 'laser_punch';
  tonnage: number;
  thicknessMm: number;
  materialFamily: LaserMaterialFamily;
  materialGrade: string | null;
  bedLengthMm: number;
  bedWidthMm: number;
}

export interface PunchingRequirement {
  kind: 'turret_punch';
  tonnage: number;
  thicknessMm: number;
  bedLengthMm: number;
  bedWidthMm: number;
}

export interface WaterjetRequirement {
  kind: 'waterjet';
  thicknessMm: number;
  bedLengthMm: number;
  bedWidthMm: number;
}

interface InjectionMoldingRequirement {
  kind: 'injection_molding';
  clampTonnageRequired: number | null;
  clampNotDerivableReason: string | null;
  projectedAreaMm2: number;
  shotGppsG: number | null;
  partLengthMm: number;
  partWidthMm: number;
  estimatedToolHeightMm: number | null;
}

export interface PressRequirement {
  kind: 'press_forming';
  tonnage: number;
  thicknessMm: number;
  materialFamily: LaserMaterialFamily;
  materialGrade: string | null;
  bedLengthMm: number;
  bedWidthMm: number;
}

export interface RollBendingRequirement {
  kind: 'roll_bending';
  thicknessMm: number;
  rollLengthMm: number;
}

export type MachineRequirement =
  | PressBrakeRequirement
  | HoleFormingRequirement
  | LaserRequirement
  | PunchingRequirement
  | WaterjetRequirement
  | VmcRequirement
  | LatheRequirement
  | GenericRequirement
  | InjectionMoldingRequirement
  | ShearRequirement
  | PlasmaCutRequirement
  | LaserPunchRequirement
  | PressRequirement
  | RollBendingRequirement
  | DeburrRequirement;

export interface DeburrRequirement {
  kind: 'deburr';
  burrEdgeLengthMm: number;
  deslagSecPerMmByMachine: Record<string, number>;
  manualDeburr: { secPerMm: number; source: string; ref?: SourceRef } | null;
}

export const DEBURR_MACHINE_CLASSES = ['deburring', 'manual_deburr'] as const;

export function deburrSecPerMm(
  candidate: { machineClass: string; machineName: string | null },
  req: DeburrRequirement,
): { secPerMm: number; source: string } | null {
  if (candidate.machineClass === 'manual_deburr') return req.manualDeburr;
  const s =
    req.deslagSecPerMmByMachine[(candidate.machineName ?? '').trim().toLowerCase()];
  return s != null && s > 0
    ? {
        secPerMm: s,
        source: `"${candidate.machineName}" perimeter allowance (machine library)`,
      }
    : null;
}

export function deburrCycleSec(
  candidate: { machineClass: string; machineName: string | null },
  req: DeburrRequirement,
): number | null {
  const rate = deburrSecPerMm(candidate, req);
  return rate && req.burrEdgeLengthMm > 0 ? req.burrEdgeLengthMm * rate.secPerMm : null;
}

export function pressBrakeRequirement(input: {
  bendLengthMm: number;
  thicknessMm: number;
  utsMpa: number | null;
}): PressBrakeRequirement {
  const { bendLengthMm, thicknessMm, utsMpa } = input;
  const t = Math.max(thicknessMm, 0);
  const tonnage = recommendedBendTonnage(utsMpa, t, Math.max(bendLengthMm, 0)) ?? 0;
  return { kind: 'press_brake', tonnage, bendLengthMm, thicknessMm: t };
}

export function holeFormingRequirement(input: {
  holeDiameterMm: number;
  thicknessMm: number;
  utsMpa: number | null;
}): HoleFormingRequirement {
  const { holeDiameterMm, thicknessMm, utsMpa } = input;
  const t = Math.max(thicknessMm, 0);
  const tonnage = estimateBurlTonnage(utsMpa, t, Math.max(holeDiameterMm, 0)) ?? 0;
  return { kind: 'hole_forming', tonnage, holeDiameterMm, thicknessMm: t };
}

export function laserRequirement(input: {
  thicknessMm: number;
  materialGrade: string | null;
  bedLengthMm: number;
  bedWidthMm: number;
  power?: LaserPowerRequirement | null;
}): LaserRequirement {
  return {
    kind: 'laser',
    thicknessMm: Math.max(input.thicknessMm, 0),
    materialFamily: classifyLaserMaterial(input.materialGrade),
    materialGrade: input.materialGrade,
    bedLengthMm: Math.max(input.bedLengthMm, 0),
    bedWidthMm: Math.max(input.bedWidthMm, 0),
    ...(input.power ? { power: input.power } : {}),
  };
}

export function largestPunchHitPerimeterMm(
  holeDiametersMm: readonly number[] | null | undefined,
): number {
  const largest = Math.max(
    0,
    ...(holeDiametersMm ?? []).filter((d) => Number.isFinite(d) && d > 0),
  );
  return Math.PI * largest;
}

export function punchingRequirement(input: {
  cutLengthMm: number;
  materialShearStrengthMpa: number;
  thicknessMm: number;
  bedLengthMm: number;
  bedWidthMm: number;
}): PunchingRequirement {
  const t = Math.max(input.thicknessMm, 0);
  const tonnage =
    estimateTurretPunchTonnage(
      input.materialShearStrengthMpa,
      t,
      Math.max(input.cutLengthMm, 0),
    ) ?? 0;
  return {
    kind: 'turret_punch',
    tonnage,
    thicknessMm: t,
    bedLengthMm: Math.max(input.bedLengthMm, 0),
    bedWidthMm: Math.max(input.bedWidthMm, 0),
  };
}

export function waterjetRequirement(input: {
  thicknessMm: number;
  bedLengthMm: number;
  bedWidthMm: number;
}): WaterjetRequirement {
  return {
    kind: 'waterjet',
    thicknessMm: Math.max(input.thicknessMm, 0),
    bedLengthMm: Math.max(input.bedLengthMm, 0),
    bedWidthMm: Math.max(input.bedWidthMm, 0),
  };
}

export function shearRequirement(input: {
  thicknessMm: number;
  materialGrade: string | null;
  cutLengthMm: number;
}): ShearRequirement {
  return {
    kind: 'shear',
    thicknessMm: Math.max(input.thicknessMm, 0),
    materialFamily: classifyLaserMaterial(input.materialGrade),
    materialGrade: input.materialGrade,
    cutLengthMm: Math.max(input.cutLengthMm, 0),
  };
}

export function laserPunchRequirement(input: {
  cutLengthMm: number;
  materialShearStrengthMpa: number;
  thicknessMm: number;
  materialGrade: string | null;
  bedLengthMm: number;
  bedWidthMm: number;
}): LaserPunchRequirement {
  const t = Math.max(input.thicknessMm, 0);
  const tonnage =
    estimateTurretPunchTonnage(
      input.materialShearStrengthMpa,
      t,
      Math.max(input.cutLengthMm, 0),
    ) ?? 0;
  return {
    kind: 'laser_punch',
    tonnage,
    thicknessMm: t,
    materialFamily: classifyLaserMaterial(input.materialGrade),
    materialGrade: input.materialGrade,
    bedLengthMm: Math.max(input.bedLengthMm, 0),
    bedWidthMm: Math.max(input.bedWidthMm, 0),
  };
}

export function plasmaCutRequirement(input: {
  bedLengthMm: number;
  bedWidthMm: number;
}): PlasmaCutRequirement {
  return {
    kind: 'plasma_cut',
    bedLengthMm: Math.max(input.bedLengthMm, 0),
    bedWidthMm: Math.max(input.bedWidthMm, 0),
  };
}

export function pressFormingRequirement(input: {
  cutLengthMm: number;
  materialShearStrengthMpa: number;
  thicknessMm: number;
  materialGrade: string | null;
  bedLengthMm: number;
  bedWidthMm: number;
}): PressRequirement {
  const t = Math.max(input.thicknessMm, 0);
  const tonnage =
    estimateTurretPunchTonnage(
      input.materialShearStrengthMpa,
      t,
      Math.max(input.cutLengthMm, 0),
    ) ?? 0;
  return {
    kind: 'press_forming',
    tonnage,
    thicknessMm: t,
    materialFamily: classifyLaserMaterial(input.materialGrade),
    materialGrade: input.materialGrade,
    bedLengthMm: Math.max(input.bedLengthMm, 0),
    bedWidthMm: Math.max(input.bedWidthMm, 0),
  };
}

export function rollBendingRequirement(input: {
  thicknessMm: number;
  rollLengthMm: number;
}): RollBendingRequirement {
  return {
    kind: 'roll_bending',
    thicknessMm: Math.max(input.thicknessMm, 0),
    rollLengthMm: Math.max(input.rollLengthMm, 0),
  };
}

export function vmcRequirement(input: {
  bboxXMm: number;
  bboxYMm: number;
  bboxZMm: number;
  finishedWeightKg: number;
  materialMrrCm3PerMin: number;
}): VmcRequirement {
  const [x, y] = [
    Math.max(input.bboxXMm, input.bboxYMm),
    Math.min(input.bboxXMm, input.bboxYMm),
  ];
  return {
    kind: 'vmc',
    xMm: Math.max(x, 0),
    yMm: Math.max(y, 0),
    zMm: Math.max(input.bboxZMm, 0),
    weightKg: Math.max(input.finishedWeightKg, 0),
    mrrCm3PerMin: Math.max(input.materialMrrCm3PerMin, 0),
  };
}

export function latheRequirement(input: {
  maxDiameterMm: number;
  maxLengthMm: number;
}): LatheRequirement {
  return {
    kind: 'lathe',
    diameterMm: Math.max(input.maxDiameterMm, 0),
    lengthMm: Math.max(input.maxLengthMm, 0),
  };
}

export function injectionMoldingRequirement(input: {
  projectedAreaMm2: number;
  clampTonnageRequired: number | null;
  clampNotDerivableReason: string | null;
  shotGppsG?: number | null;
  partLengthMm?: number;
  partWidthMm?: number;
  estimatedToolHeightMm?: number | null;
}): InjectionMoldingRequirement {
  return {
    kind: 'injection_molding',
    clampTonnageRequired: input.clampTonnageRequired,
    clampNotDerivableReason: input.clampNotDerivableReason,
    projectedAreaMm2: Math.max(input.projectedAreaMm2, 0),
    shotGppsG: input.shotGppsG ?? null,
    partLengthMm: Math.max(input.partLengthMm ?? 0, 0),
    partWidthMm: Math.max(input.partWidthMm ?? 0, 0),
    estimatedToolHeightMm: input.estimatedToolHeightMm ?? null,
  };
}
