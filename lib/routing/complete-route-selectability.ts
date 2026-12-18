import type { RouteResultDto } from '@/lib/api/hooks/useBOMItems';

export interface CompleteRouteSelectability {
  selectable: boolean;
  note: string | null;
}

type RouteForSelection = Pick<
  RouteResultDto,
  'isFeasible' | 'processLines' | 'warnings' | 'capability' | 'compatibility'
>;

export const MANUAL_OVERRIDE_NOTE =
  'Not recommended, but you can set it: what it cannot make is applied as not costed.';

export function completeRouteSelectability(
  route: RouteForSelection,
): CompleteRouteSelectability {
  if (route.processLines.length === 0) {
    const why =
      route.capability.warnings[0] ??
      route.warnings[0] ??
      'no operation of it could be priced for this part';
    return {
      selectable: false,
      note: route.isFeasible
        ? `Not priced, so it cannot be set: ${why}`
        : 'Not priced, so it cannot be set.',
    };
  }
  const recommended = route.isFeasible && route.compatibility?.status !== 'incompatible';
  return { selectable: true, note: recommended ? null : MANUAL_OVERRIDE_NOTE };
}
