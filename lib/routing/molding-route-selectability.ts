import type { RouteResultDto } from '@/lib/api/hooks/useBOMItems';

export const MOLDING_APPLY_ROUTE_IDS: ReadonlySet<string> = new Set([
  'im-small-50t',
  'im-standard-200t',
  'im-large-500t',
  'im-structural-foam-molding',
  'im-compression-molding',
  'im-reaction-injection-molding',
  'im-vacuum-casting',
  'im-insert-manual',
  'im-insert-3-axis',
  'im-insert-6-axis',
  'ms-horizontal',
  'ms-vertical',
]);

const INJECTION_TIERS: ReadonlySet<string> = new Set([
  'im-small-50t',
  'im-standard-200t',
  'im-large-500t',
]);

export interface MoldingRouteSelectability {
  selectable: boolean;
  note: string | null;
}

type RouteForSelection = Pick<
  RouteResultDto,
  'routeId' | 'isFeasible' | 'warnings' | 'capability' | 'compatibility'
>;

export function moldingRouteSelectability(
  route: RouteForSelection,
): MoldingRouteSelectability {
  if (!MOLDING_APPLY_ROUTE_IDS.has(route.routeId)) {
    return {
      selectable: false,
      note: 'Not a molding route this part can be applied from.',
    };
  }
  const incompatibilities =
    route.compatibility?.status === 'incompatible'
      ? route.compatibility.incompatibilities
      : [];
  if (incompatibilities.length > 0) {
    const first = incompatibilities[0]!;
    return {
      selectable: false,
      note: `Cannot be set: this process cannot make ${incompatibilities.length === 1 ? 'a feature' : `${incompatibilities.length} features`} of this part (${first.count} x ${first.featureType}: ${first.reason})`,
    };
  }
  if (!route.isFeasible) {
    const why =
      route.capability.warnings[0] ??
      route.warnings[0] ??
      'it could not be priced for this part';
    return { selectable: false, note: `Cannot be set: ${why}` };
  }
  return {
    selectable: true,
    note: INJECTION_TIERS.has(route.routeId)
      ? null
      : route.routeId.startsWith('im-insert-')
        ? 'Insert molding with this load method: the Cost tab quotes it once it is applied.'
        : route.routeId.startsWith('ms-')
          ? 'Multi-shot molding on this press orientation: the Cost tab quotes it once it is applied.'
          : 'A different manufacturing process: priced by its own engine, and the Cost tab prices the part in it once it is applied.',
  };
}
