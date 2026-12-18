import { isTurnedFamily } from '../../../../../domain/part-family';
import { isReferenceOperation } from '../../shared/reference-features.generated';

type MachiningRouteFamily = 'milling' | 'turning';

const MILLING_OPERATION_BY_FEATURE: Readonly<Record<string, string>> = {
  'SimpleHole:through': 'Drilling',
  'SimpleHole:blind': 'Drilling',
  'SimpleHole:cross': 'Drilling',
  'SimpleHole:pcd_pattern': 'Drilling',
  'SimpleHole:threaded': 'Tapping',
  'MultiStepHole:counterbore': 'Multistep Holemaking',
  'MultiStepHole:stepped': 'Step Drilling',
  'Edge:countersink': 'Countersinking',
  'Edge:chamfer': 'Chamfering',
  'Edge:round': 'Rounding',
  'PocketV2:default': 'Rough Milling',
  'Slot:straight': 'Slot Milling',
  'Slot:radial': 'Slot Milling',
  'Slot:groove': 'Groove Milling',
  'Slot:dovetail': 'Finish Dovetail Milling',
  'Keyway:default': 'Obround Slot Milling',
  'Flat:default': 'Rough Milling',
  'Cutout:default': 'Perimeter Milling',
  'Void:default': 'Rough Milling',
  'PlanarFace:default': 'Fine Finish Milling',
  'CurvedWall:default': 'Contouring',
  'CurvedSurface:default': 'Contouring',
  'Ring:outer_diameter': 'Rough Turning',
  'Ring:groove': 'Plunging',
};

const TURNING_OPERATION_BY_FEATURE: Readonly<Record<string, string>> = {
  ...MILLING_OPERATION_BY_FEATURE,
  'Edge:chamfer': 'Mill Chamfering',
};

for (const table of [MILLING_OPERATION_BY_FEATURE, TURNING_OPERATION_BY_FEATURE]) {
  for (const [key, operation] of Object.entries(table)) {
    const featureType = key.split(':')[0];
    if (
      !isReferenceOperation('machining', featureType, operation) &&
      !isReferenceOperation('machining', featureType, `Setup:${operation}`)
    ) {
      throw new Error(
        `canonical-operation: "${operation} // ${featureType}" is not in the reference machining catalog`,
      );
    }
  }
}

export function machiningRouteFamilyOf(
  cadFamily: string | null | undefined,
): MachiningRouteFamily {
  return isTurnedFamily(cadFamily) ? 'turning' : 'milling';
}

export function resolveCanonicalOperation(
  featureType: string,
  variant: string | null | undefined,
  family: MachiningRouteFamily,
): string | null {
  const table =
    family === 'turning' ? TURNING_OPERATION_BY_FEATURE : MILLING_OPERATION_BY_FEATURE;
  const operation = table[`${featureType}:${variant ?? 'default'}`];
  return operation ? `${operation} // ${featureType}` : null;
}
