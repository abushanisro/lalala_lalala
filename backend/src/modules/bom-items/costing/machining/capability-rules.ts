import { MACHINING_REFERENCE_SOURCE_VERSION } from './lookup/machining-lookup-tables';
import type { GrindingCamRules } from './operation/grinding-time';

export const CAPABILITY_RULES_SOURCE_VERSION = MACHINING_REFERENCE_SOURCE_VERSION;
export const GRINDING_CAM_VARIABLE_KEYS = [
  'surfaceGrindingStock',
  'internalGrindingStock',
  'cylindricalGrindingStock',
  'grindingOvertravel',
  'grindingSparkOutPasses',
] as const;
export const CAPABILITY_VARIABLE_KEYS = [
  'finishGrindingDepth',
  'jigBoreMaxPosTol',
  ...GRINDING_CAM_VARIABLE_KEYS,
] as const;
export const CAPABILITY_GTOL_TABLE = 'tblGtolProcessCapabilities';

export interface MachiningCapabilityRules {
  finishGrindingDepthMm: number;
  jigBorePositionToleranceMm: number;
  grindingRaTriggerUm: number;
  jigBoringRepetitions: number;
  jigGrindRepetitions: number;
  grindingCam?: GrindingCamRules | null;
}

type GtolRow = Record<string, unknown>;

const gtol = (rows: readonly GtolRow[], process: string, category: string) =>
  rows.find((r) => r['Process'] === process && r['GtolCategory'] === category);

export function resolveMachiningCapabilityRules(
  variables:
    ReadonlyArray<{ key: string; value: string | number | null }> | null | undefined,
  gtolRows: readonly GtolRow[] | null | undefined,
): { rules: MachiningCapabilityRules | null; missing: string[] } {
  const missing: string[] = [];
  const byKey = new Map((variables ?? []).map((v) => [v.key, Number(v.value)]));
  const variable = (k: string) => {
    const v = byKey.get(k);
    if (!Number.isFinite(v) || v! <= 0) {
      missing.push(`variables: ${k}`);
      return NaN;
    }
    return v!;
  };
  const field = (process: string, category: string, name: string) => {
    const v = Number(gtol(gtolRows ?? [], process, category)?.[name]);
    if (!Number.isFinite(v) || v <= 0) {
      missing.push(`${CAPABILITY_GTOL_TABLE}: ${process} ${category} ${name}`);
      return NaN;
    }
    return v;
  };
  const finishGrindingDepthMm = variable('finishGrindingDepth');
  const jigBorePositionToleranceMm = variable('jigBoreMaxPosTol');
  const turningRa = field('Turning', 'roughness', 'Best Achievable');
  const millingRa = field('Milling Fine', 'roughness', 'Best Achievable');
  const jigBoringRepetitions = field(
    'Jig Boring',
    'positionTolerance',
    'Num Repetitions',
  );
  const jigGrindRepetitions = field('Jig Grind', 'positionTolerance', 'Num Repetitions');
  if (missing.length > 0) return { rules: null, missing };
  const optional = (k: string) => {
    const v = byKey.get(k);
    return Number.isFinite(v) && v! >= 0 ? v! : null;
  };
  const [surface, internal, cylindrical, overtravel, sparkOut] =
    GRINDING_CAM_VARIABLE_KEYS.map(optional);
  const grindingCam: GrindingCamRules | null =
    surface && internal && cylindrical && overtravel != null && sparkOut != null
      ? {
          surfaceStockMm: surface,
          internalStockMm: internal,
          cylindricalStockMm: cylindrical,
          overtravelMm: overtravel,
          sparkOutPasses: Math.round(sparkOut),
        }
      : null;
  return {
    rules: {
      finishGrindingDepthMm,
      jigBorePositionToleranceMm,
      grindingRaTriggerUm: Math.min(turningRa, millingRa),
      jigBoringRepetitions,
      jigGrindRepetitions,
      grindingCam,
    },
    missing: [],
  };
}
