import type { MachineClass } from '../core/default-rates.constants';
import {
  recommendedBendTonnage,
  estimateTurretPunchTonnage,
  resolveMinHoleDiameterRatio,
} from '../core/default-rates.constants';
import type { MachineCapability } from './machine-selection/seed-registry';
import {
  classifyLaserMaterial,
  nonFerrousBaseMetal,
  TONNAGE_MARGIN,
  BED_MARGIN,
} from './machine-selection/physics';
import {
  laserThicknessLimit,
  materialThicknessLimit,
} from './machine-selection/selector';

interface MachineCapabilitySpec {
  maxThicknessMm?: number;
  maxBedLengthMm?: number;
  maxBedWidthMm?: number;
  maxTonnage?: number;
}

interface MachineCapabilityEntry {
  machineClass: MachineClass;
  spec: MachineCapabilitySpec;
}

export const MACHINE_CAPABILITY_REGISTRY: Readonly<
  Record<string, MachineCapabilityEntry>
> = {
  'SM-LASER-2K': {
    machineClass: 'fiber_laser',
    spec: { maxThicknessMm: 8, maxBedLengthMm: 3000, maxBedWidthMm: 1500 },
  },
  'SM-LASER-4K': {
    machineClass: 'fiber_laser',
    spec: { maxThicknessMm: 16, maxBedLengthMm: 4000, maxBedWidthMm: 2000 },
  },
  'SM-LASER-6K': {
    machineClass: 'fiber_laser',
    spec: { maxThicknessMm: 25, maxBedLengthMm: 6000, maxBedWidthMm: 2000 },
  },
  'SM-BRAKE-80T': {
    machineClass: 'press_brake',
    spec: { maxThicknessMm: 8, maxBedLengthMm: 2500, maxTonnage: 80 },
  },
  'SM-BRAKE-160T': {
    machineClass: 'press_brake',
    spec: { maxThicknessMm: 12, maxBedLengthMm: 3200, maxTonnage: 160 },
  },
  'SM-BRAKE-320T': {
    machineClass: 'press_brake',
    spec: { maxThicknessMm: 20, maxBedLengthMm: 4000, maxTonnage: 320 },
  },
  'SM-PUNCH-CNC': {
    machineClass: 'turret_punch',
    spec: {
      maxThicknessMm: 6,
      maxBedLengthMm: 2500,
      maxBedWidthMm: 1250,
      maxTonnage: 30,
    },
  },
  'SM-WATERJET': {
    machineClass: 'waterjet',
    spec: { maxThicknessMm: 100, maxBedLengthMm: 6000, maxBedWidthMm: 3000 },
  },
  'SM-TAP-CNC': { machineClass: 'tapping', spec: {} },
  'BENCH-DEBURR': { machineClass: 'deburring', spec: {} },
};

export interface PartGeometryForCapability {
  sheetThicknessMm: number;
  flatPatternLengthMm: number | null;
  flatPatternWidthMm: number | null;
  bendLengthMm?: number | null;
  materialUtsMpa?: number | null;
  punchCutLengthMm?: number | null;
  materialShearStrengthMpa?: number | null;
  materialGrade?: string | null;
  internalCutouts?: number | null;
  outlineRectangular?: boolean | null;
  holeDiametersMm?: readonly number[] | null;

  partDiameterMm?: number | null;
  partLengthMm?: number | null;
  partWidthMm?: number | null;
  partHeightMm?: number | null;
}

export type CapabilityReasonCode =
  | 'DIMENSIONS_UNAVAILABLE'
  | 'NO_MACHINE_SELECTED'
  | 'SPEC_NOT_ON_FILE'
  | 'CLASS_THICKNESS_LIMIT'
  | 'THICKNESS_EXCEEDED'
  | 'BED_LENGTH_EXCEEDED'
  | 'BED_WIDTH_EXCEEDED'
  | 'TONNAGE_EXCEEDED'
  | 'STRAIGHT_CUTS_ONLY'
  | 'MATERIAL_NOT_CUT'
  | 'HOLE_TOO_SMALL'
  | 'INPUT_MISSING';

export interface CapabilityCheck {
  capable: boolean;
  confidence: 'high' | 'medium' | 'low';
  reasonCodes: CapabilityReasonCode[];
  reasons: string[];
  estimatedTonnage: number | null;
}

interface Failure {
  code: CapabilityReasonCode;
  message: string;
}

function straightCutsOnly(g: PartGeometryForCapability, machine: string): Failure[] {
  const cutouts = g.internalCutouts;
  if (cutouts == null)
    return [
      {
        code: 'INPUT_MISSING',
        message: `A ${machine} cuts straight across the sheet only, and the blank's holes and cut-outs are not known, so it cannot be judged`,
      },
    ];
  if (cutouts > 0)
    return [
      {
        code: 'STRAIGHT_CUTS_ONLY',
        message: `A ${machine} cuts straight across the sheet only: it cannot cut the blank's ${cutouts} hole${cutouts === 1 ? '' : 's'} and cut-out${cutouts === 1 ? '' : 's'}`,
      },
    ];
  if (g.outlineRectangular === false)
    return [
      {
        code: 'STRAIGHT_CUTS_ONLY',
        message: `A ${machine} cuts straight across the sheet only: the blank's outline is not a rectangle`,
      },
    ];
  if (g.outlineRectangular == null)
    return [
      {
        code: 'INPUT_MISSING',
        message: `A ${machine} cuts straight across the sheet only, and the blank's outline is not known, so it cannot be judged`,
      },
    ];
  return [];
}

export const PLASMA_MIN_HOLE_RATIO = 1.5;

function smallestHole(g: PartGeometryForCapability): number | null {
  const holes = (g.holeDiametersMm ?? []).filter((d) => Number.isFinite(d) && d > 0);
  return holes.length > 0 ? Math.min(...holes) : null;
}

const mm = (v: number): string => (Math.round(v * 100) / 100).toString();

function plasmaHoles(g: PartGeometryForCapability): Failure[] {
  const smallest = smallestHole(g);
  if (smallest == null || g.sheetThicknessMm <= 0) return [];
  const least = PLASMA_MIN_HOLE_RATIO * g.sheetThicknessMm;
  return smallest < least
    ? [
        {
          code: 'HOLE_TOO_SMALL',
          message: `Plasma cuts a round hole no smaller than about ${PLASMA_MIN_HOLE_RATIO} x the plate thickness (Kjellberg; Hypertherm's small-hole limit): the blank's ${mm(smallest)} mm hole is under ${mm(least)} mm in ${mm(g.sheetThicknessMm)} mm plate`,
        },
      ]
    : [];
}

function punchedHoles(g: PartGeometryForCapability, machine: string): Failure[] {
  const smallest = smallestHole(g);
  if (smallest == null || g.sheetThicknessMm <= 0) return [];
  if (g.materialUtsMpa == null || g.materialUtsMpa <= 0)
    return [
      {
        code: 'INPUT_MISSING',
        message: `A ${machine} punches a hole only as small as the material's strength allows (tblMinHoleDiameterRatio), and the material's tensile strength is not on file`,
      },
    ];
  const ratio = resolveMinHoleDiameterRatio(g.materialUtsMpa);
  const least = ratio * g.sheetThicknessMm;
  return smallest < least
    ? [
        {
          code: 'HOLE_TOO_SMALL',
          message: `A ${machine} punches a hole no smaller than ${ratio} x the thickness at ${mm(g.materialUtsMpa)} MPa (tblMinHoleDiameterRatio): the blank's ${mm(smallest)} mm hole is under ${mm(least)} mm`,
        },
      ]
    : [];
}

const CLASS_CONSTRAINTS: Partial<
  Record<string, (g: PartGeometryForCapability) => Failure[]>
> = {
  oxyfuel_cut: (g) => {
    const family = classifyLaserMaterial(g.materialGrade ?? null);
    return (family === 'MS' || family === 'OTHER') &&
      !nonFerrousBaseMetal(g.materialGrade)
      ? []
      : [
          {
            code: 'MATERIAL_NOT_CUT',
            message: `Oxy-fuel cuts carbon steel only (it burns the iron away): it cannot cut ${g.materialGrade ?? 'this material'}`,
          },
        ];
  },
  plasma_cut: (g) => plasmaHoles(g),
  plasma_punch: (g) => punchedHoles(g, 'plasma punch'),
  shear: (g) => straightCutsOnly(g, 'shear'),
  cut_to_length: (g) => straightCutsOnly(g, 'cut-to-length line'),
  turret_punch: (g) => [
    ...(g.sheetThicknessMm > 6
      ? [
          {
            code: 'CLASS_THICKNESS_LIMIT' as const,
            message: `Thickness ${g.sheetThicknessMm}mm exceeds turret punch limit (6mm)`,
          },
        ]
      : []),
    ...punchedHoles(g, 'turret punch'),
  ],
};

const CNC_PRIMARY_CLASSES = new Set([
  '2_axis_lathe',
  '3_axis_lathe',
  '2_axis_bar_feed_lathe_with_sub_spindle',
  '3_axis_bar_feed_lathe_with_sub_spindle',
  '3_axis_mill',
  '4_axis_mill',
  '5_axis_mill',
]);

export function checkMachineCapability(
  machineClass: string,
  commodityCode: string | null,
  geometry: PartGeometryForCapability,
  realCapability?: MachineCapability | null,
  capabilitySource?: 'imported' | 'seed' | 'default_class',
): CapabilityCheck {
  const bendTonnage =
    machineClass === 'press_brake' &&
    geometry.materialUtsMpa != null &&
    geometry.bendLengthMm != null
      ? recommendedBendTonnage(
          geometry.materialUtsMpa,
          geometry.sheetThicknessMm,
          geometry.bendLengthMm,
        )
      : null;
  const turretTonnage =
    machineClass === 'turret_punch' &&
    geometry.materialShearStrengthMpa != null &&
    geometry.punchCutLengthMm != null
      ? estimateTurretPunchTonnage(
          geometry.materialShearStrengthMpa,
          geometry.sheetThicknessMm,
          geometry.punchCutLengthMm,
        )
      : null;
  const estimatedTonnage = bendTonnage ?? turretTonnage;

  const failures: Failure[] = [];

  const classCheck = CLASS_CONSTRAINTS[machineClass];
  if (classCheck) failures.push(...classCheck(geometry));

  const isCncClass = CNC_PRIMARY_CLASSES.has(machineClass);
  if (
    !isCncClass &&
    (geometry.flatPatternLengthMm == null || geometry.flatPatternWidthMm == null)
  ) {
    return failures.length > 0
      ? {
          capable: false,
          confidence: 'medium',
          reasonCodes: failures.map((f) => f.code),
          reasons: failures.map((f) => f.message),
          estimatedTonnage,
        }
      : {
          capable: true,
          confidence: 'low',
          reasonCodes: ['DIMENSIONS_UNAVAILABLE'],
          reasons: ['Dimensions unavailable — capability assumed'],
          estimatedTonnage,
        };
  }

  if (realCapability) {
    const isLaser = machineClass === 'fiber_laser' || machineClass === 'co2_laser';
    const isShear = machineClass === 'shear';
    const thicknessLimit = isLaser
      ? laserThicknessLimit(realCapability, {
          kind: 'laser',
          thicknessMm: geometry.sheetThicknessMm,
          materialFamily: classifyLaserMaterial(geometry.materialGrade ?? null),
          materialGrade: geometry.materialGrade ?? null,
          bedLengthMm: geometry.flatPatternLengthMm!,
          bedWidthMm: geometry.flatPatternWidthMm!,
        })
      : isShear
        ? materialThicknessLimit(
            realCapability,
            classifyLaserMaterial(geometry.materialGrade ?? null),
          )
        : realCapability.maxThicknessMm;
    if (thicknessLimit != null && geometry.sheetThicknessMm > thicknessLimit) {
      failures.push({
        code: 'THICKNESS_EXCEEDED',
        message: `Thickness ${geometry.sheetThicknessMm}mm exceeds machine limit (${thicknessLimit}mm)`,
      });
    }

    if (machineClass === 'press_brake') {
      const bendLen = geometry.bendLengthMm ?? geometry.flatPatternLengthMm;
      if (
        realCapability.maxLengthMm != null &&
        bendLen != null &&
        bendLen * BED_MARGIN > realCapability.maxLengthMm
      ) {
        failures.push({
          code: 'BED_LENGTH_EXCEEDED',
          message: `Bend length ${bendLen}mm exceeds machine bed (${realCapability.maxLengthMm}mm)`,
        });
      }
    } else if (isShear) {
      const cutLen =
        geometry.flatPatternLengthMm != null && geometry.flatPatternWidthMm != null
          ? Math.max(geometry.flatPatternLengthMm, geometry.flatPatternWidthMm)
          : geometry.flatPatternLengthMm;
      if (
        realCapability.maxLengthMm != null &&
        cutLen != null &&
        cutLen * BED_MARGIN > realCapability.maxLengthMm
      ) {
        failures.push({
          code: 'BED_LENGTH_EXCEEDED',
          message: `Cut length ${cutLen}mm exceeds machine shear bed (${realCapability.maxLengthMm}mm)`,
        });
      }
    } else if (
      machineClass === '2_axis_lathe' ||
      machineClass === '3_axis_lathe' ||
      machineClass === '2_axis_bar_feed_lathe_with_sub_spindle' ||
      machineClass === '3_axis_bar_feed_lathe_with_sub_spindle'
    ) {
      if (
        realCapability.maxDiameterMm != null &&
        geometry.partDiameterMm != null &&
        geometry.partDiameterMm * BED_MARGIN > realCapability.maxDiameterMm
      ) {
        failures.push({
          code: 'THICKNESS_EXCEEDED',
          message: `Part diameter ${geometry.partDiameterMm}mm exceeds machine swing capacity (${realCapability.maxDiameterMm}mm)`,
        });
      }
      if (
        realCapability.maxLengthMm != null &&
        geometry.partLengthMm != null &&
        geometry.partLengthMm * BED_MARGIN > realCapability.maxLengthMm
      ) {
        failures.push({
          code: 'BED_LENGTH_EXCEEDED',
          message: `Part length ${geometry.partLengthMm}mm exceeds machine turning length (${realCapability.maxLengthMm}mm)`,
        });
      }
    } else if (
      machineClass === '3_axis_mill' ||
      machineClass === '4_axis_mill' ||
      machineClass === '5_axis_mill'
    ) {
      if (
        realCapability.maxXMm != null &&
        realCapability.maxYMm != null &&
        geometry.partLengthMm != null &&
        geometry.partWidthMm != null
      ) {
        const l = geometry.partLengthMm * BED_MARGIN;
        const w = geometry.partWidthMm * BED_MARGIN;
        const fitsXY =
          (realCapability.maxXMm >= l && realCapability.maxYMm >= w) ||
          (realCapability.maxXMm >= w && realCapability.maxYMm >= l);
        if (!fitsXY) {
          failures.push({
            code: 'BED_LENGTH_EXCEEDED',
            message: `Part ${geometry.partLengthMm}x${geometry.partWidthMm}mm exceeds machine table travel (${realCapability.maxXMm}x${realCapability.maxYMm}mm)`,
          });
        }
      }
      if (
        realCapability.maxZMm != null &&
        geometry.partHeightMm != null &&
        geometry.partHeightMm * BED_MARGIN > realCapability.maxZMm
      ) {
        failures.push({
          code: 'BED_WIDTH_EXCEEDED',
          message: `Part height ${geometry.partHeightMm}mm exceeds machine Z-axis travel (${realCapability.maxZMm}mm)`,
        });
      }
    } else if (
      realCapability.maxXMm != null &&
      realCapability.maxYMm != null &&
      geometry.flatPatternLengthMm != null &&
      geometry.flatPatternWidthMm != null
    ) {
      const l = geometry.flatPatternLengthMm * BED_MARGIN;
      const w = geometry.flatPatternWidthMm * BED_MARGIN;
      const fits =
        (realCapability.maxXMm >= l && realCapability.maxYMm >= w) ||
        (realCapability.maxXMm >= w && realCapability.maxYMm >= l);
      if (!fits) {
        failures.push({
          code: 'BED_LENGTH_EXCEEDED',
          message: `Part ${geometry.flatPatternLengthMm}x${geometry.flatPatternWidthMm}mm exceeds machine bed (${realCapability.maxXMm}x${realCapability.maxYMm}mm)`,
        });
      }
    }

    const requiredTonnage =
      bendTonnage ?? (turretTonnage != null ? turretTonnage * TONNAGE_MARGIN : null);
    if (
      requiredTonnage != null &&
      realCapability.maxTonnage != null &&
      requiredTonnage > realCapability.maxTonnage
    ) {
      const message =
        bendTonnage != null
          ? `Recommended bend force ${bendTonnage}t exceeds machine capacity (${realCapability.maxTonnage}t)`
          : `Estimated punch force ${turretTonnage}t exceeds machine capacity (${realCapability.maxTonnage}t, incl. 15% margin)`;
      failures.push({ code: 'TONNAGE_EXCEEDED', message });
    }

    const confidence: 'high' | 'medium' | 'low' =
      capabilitySource === 'seed'
        ? 'medium'
        : capabilitySource === 'default_class'
          ? 'low'
          : 'high';
    const reasons = failures.map((f) => f.message);
    if (capabilitySource === 'seed') {
      reasons.push('Capability from model seed data — verify against machine plate');
    } else if (capabilitySource === 'default_class') {
      reasons.push(
        'No capability on file for this machine — conservative class defaults applied',
      );
    }

    return {
      capable: failures.length === 0,
      confidence,
      reasonCodes: failures.map((f) => f.code),
      reasons,
      estimatedTonnage,
    };
  }

  if (!commodityCode) {
    return {
      capable: failures.length === 0,
      confidence: 'low',
      reasonCodes:
        failures.length > 0 ? failures.map((f) => f.code) : ['NO_MACHINE_SELECTED'],
      reasons:
        failures.length > 0
          ? failures.map((f) => f.message)
          : ['No specific machine selected — assumed capable'],
      estimatedTonnage,
    };
  }

  const entry = MACHINE_CAPABILITY_REGISTRY[commodityCode];

  if (!entry) {
    return {
      capable: failures.length === 0,
      confidence: 'medium',
      reasonCodes:
        failures.length > 0 ? failures.map((f) => f.code) : ['SPEC_NOT_ON_FILE'],
      reasons:
        failures.length > 0
          ? failures.map((f) => f.message)
          : ['Machine spec not on file — assumed capable'],
      estimatedTonnage,
    };
  }

  const { spec } = entry;
  if (spec.maxThicknessMm != null && geometry.sheetThicknessMm > spec.maxThicknessMm) {
    failures.push({
      code: 'THICKNESS_EXCEEDED',
      message: `Thickness ${geometry.sheetThicknessMm}mm exceeds machine limit (${spec.maxThicknessMm}mm)`,
    });
  }
  if (
    spec.maxBedLengthMm != null &&
    geometry.flatPatternLengthMm != null &&
    geometry.flatPatternLengthMm > spec.maxBedLengthMm
  ) {
    failures.push({
      code: 'BED_LENGTH_EXCEEDED',
      message: `Part length ${geometry.flatPatternLengthMm}mm exceeds machine bed (${spec.maxBedLengthMm}mm)`,
    });
  }
  if (
    spec.maxBedWidthMm != null &&
    geometry.flatPatternWidthMm != null &&
    geometry.flatPatternWidthMm > spec.maxBedWidthMm
  ) {
    failures.push({
      code: 'BED_WIDTH_EXCEEDED',
      message: `Part width ${geometry.flatPatternWidthMm}mm exceeds machine bed (${spec.maxBedWidthMm}mm)`,
    });
  }
  if (
    estimatedTonnage != null &&
    spec.maxTonnage != null &&
    estimatedTonnage > spec.maxTonnage
  ) {
    const forceLabel =
      machineClass === 'turret_punch' ? 'Estimated punch force' : 'Estimated bend force';
    failures.push({
      code: 'TONNAGE_EXCEEDED',
      message: `${forceLabel} ${estimatedTonnage}t exceeds machine capacity (${spec.maxTonnage}t)`,
    });
  }

  return {
    capable: failures.length === 0,
    confidence: 'high',
    reasonCodes: failures.map((f) => f.code),
    reasons: failures.map((f) => f.message),
    estimatedTonnage,
  };
}

const RECTANGLE_SHARE = 0.002;

const countOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const positive = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;

export function blankHoleDiametersOf(summary: unknown): number[] | null {
  if (typeof summary !== 'object' || summary === null) return null;
  const s = summary as Record<string, unknown>;
  if (Array.isArray(s.holeDiameters)) return s.holeDiameters.filter(positive);
  if (Array.isArray(s.flatPatternHolesMm))
    return s.flatPatternHolesMm
      .map((h: unknown) =>
        typeof h === 'object' && h !== null
          ? (h as Record<string, unknown>).diameter_mm
          : null,
      )
      .filter(positive);
  return null;
}

export function blankCutoutsOf(summary: unknown): number | null {
  if (typeof summary !== 'object' || summary === null) return null;
  const s = summary as Record<string, unknown>;
  const listed = Array.isArray(s.holeDiameters)
    ? s.holeDiameters.length
    : Array.isArray(s.flatPatternHolesMm)
      ? s.flatPatternHolesMm.length
      : null;
  const holes = countOf(s.holeCount);
  const slots = countOf(s.slotCount);
  const profiles = countOf(s.internalProfileCount);
  if (listed == null && holes == null && slots == null && profiles == null) return null;
  return Math.max(listed ?? 0, holes ?? 0) + (slots ?? 0) + (profiles ?? 0);
}

export function outlineIsRectangle(outline: unknown): boolean | null {
  if (!Array.isArray(outline) || outline.length < 3) return null;
  const points = outline.filter(
    (p): p is [number, number] =>
      Array.isArray(p) &&
      p.length >= 2 &&
      typeof p[0] === 'number' &&
      typeof p[1] === 'number' &&
      Number.isFinite(p[0]) &&
      Number.isFinite(p[1]),
  );
  if (points.length < 3) return null;
  let twiceArea = 0;
  points.forEach(([x0, y0], i) => {
    const [x1, y1] = points[(i + 1) % points.length];
    twiceArea += x0 * y1 - x1 * y0;
  });
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const box = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
  if (!(box > 0)) return null;
  return Math.abs(Math.abs(twiceArea) / 2 - box) <= RECTANGLE_SHARE * box;
}
