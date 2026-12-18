import type { RouteCompatibilityVerdict } from '../../shared/core/engine-kernel';
import type {
  ProcessIncompatibility,
  RouteFeatureRecognition,
} from './route-feature-recognition';

export const NO_COMPATIBLE_PROCESS_MESSAGE = 'No compatible manufacturing process found.';

export interface RouteCompatibility extends RouteCompatibilityVerdict {
  incompatibilities: ProcessIncompatibility[];
  notAssessed: string[];
  warnings: string[];
}

export function routeCompatibility(
  recognition: RouteFeatureRecognition | null | undefined,
): RouteCompatibility | null {
  if (!recognition) return null;
  const { process, incompatibilities, notAssessed } = recognition;
  const warnings =
    notAssessed.length === 0
      ? []
      : [
          `${notAssessed.join(', ')} ${notAssessed.length === 1 ? 'is' : 'are'} not assessed from the CAD yet, so ${process} is not excluded or confirmed for ${notAssessed.length === 1 ? 'it' : 'them'}.`,
        ];
  return {
    status: incompatibilities.length > 0 ? 'incompatible' : 'compatible',
    incompatibilities: [...incompatibilities],
    notAssessed: [...notAssessed],
    warnings,
  };
}

export function noCompatibleProcess(
  routes: readonly { compatibility?: RouteCompatibilityVerdict | null }[],
): boolean {
  return (
    routes.length > 0 && routes.every((r) => r.compatibility?.status === 'incompatible')
  );
}
