import type { BOMItem } from '@/lib/api/hooks/useBOMItems';
import { isAssemblyItem } from '@/lib/costing/assembly-view';
import { isHydroformingItem } from '@/lib/costing/hydroforming-view';
import { isInsertMoldingItem } from '@/lib/costing/insert-molding-view';
import { isMultiShotItem } from '@/lib/costing/multi-shot-view';
import { isMultiSpindleItem } from '@/lib/costing/multi-spindle-view';
import { isPartAssemblyItem } from '@/lib/costing/part-assembly-view';
import { isRollFormingItem } from '@/lib/costing/roll-forming-view';
import { additiveRouteKeyOf } from '@/lib/routing/additive-route-id';
import { assemblyRouteKeyOf } from '@/lib/routing/assembly-route-id';
import { barTubeRouteKeyOf } from '@/lib/routing/bar-tube-route-id';
import { compositesRouteKeyOf } from '@/lib/routing/composites-route-id';
import { forgingRouteKeyOf } from '@/lib/routing/forging-route-id';
import { hydroformingRouteKeyOf } from '@/lib/routing/hydroforming-route-id';
import { insertMoldingRouteKeyOf } from '@/lib/routing/insert-molding-route-id';
import { multiShotRouteKeyOf } from '@/lib/routing/multi-shot-route-id';
import { multiSpindleRouteKeyOf } from '@/lib/routing/multi-spindle-route-id';
import { partAssemblyRouteKeyOf } from '@/lib/routing/part-assembly-route-id';
import { rollFormingRouteKeyOf } from '@/lib/routing/roll-forming-route-id';
import { rotoBlowRouteKeyOf } from '@/lib/routing/roto-blow-route-id';
import { pcbRouteKeyOf } from '@/lib/routing/pcb-route-id';
import { isPcbItem } from '@/lib/costing/pcb-view';

export type RoutePickKey =
  | 'dieCastingProcess'
  | 'forgingRoute'
  | 'compositesRoute'
  | 'additiveRoute'
  | 'barTubeRoute'
  | 'rotoBlowRoute'
  | 'assemblyRoute'
  | 'insertMoldingRoute'
  | 'multiShotRoute'
  | 'multiSpindleRoute'
  | 'partAssemblyRoute'
  | 'hydroformRoute'
  | 'rollFormCutOff'
  | 'pcbRoute';

export type RoutePicks = Partial<Record<RoutePickKey, string>>;

const BY_ROUTE_ID: readonly (readonly [
  RoutePickKey,
  (routeId: string) => string | undefined,
])[] = [
  ['forgingRoute', forgingRouteKeyOf],
  ['compositesRoute', compositesRouteKeyOf],
  ['additiveRoute', additiveRouteKeyOf],
  ['barTubeRoute', barTubeRouteKeyOf],
  ['rotoBlowRoute', rotoBlowRouteKeyOf],
  ['assemblyRoute', assemblyRouteKeyOf],
  ['insertMoldingRoute', insertMoldingRouteKeyOf],
  ['multiShotRoute', multiShotRouteKeyOf],
  ['multiSpindleRoute', multiSpindleRouteKeyOf],
  ['partAssemblyRoute', partAssemblyRouteKeyOf],
  ['hydroformRoute', hydroformingRouteKeyOf],
  ['rollFormCutOff', rollFormingRouteKeyOf],
  ['pcbRoute', pcbRouteKeyOf],
];

export function routePicksOf(
  route: { routeId: string; routeLabel: string },
  family: string | null | undefined,
): RoutePicks {
  const picks: RoutePicks = {};
  if (family === 'die_cast') picks.dieCastingProcess = route.routeLabel;
  for (const [key, of] of BY_ROUTE_ID) {
    const value = of(route.routeId);
    if (value) picks[key] = value;
  }
  return picks;
}

const KEY_OF_FAMILY: Readonly<Record<string, RoutePickKey>> = {
  die_cast: 'dieCastingProcess',
  forged: 'forgingRoute',
  composite: 'compositesRoute',
  additive: 'additiveRoute',
  bar_tube: 'barTubeRoute',
  roto_blow: 'rotoBlowRoute',
};

export function routePickKeyOf(
  item: Pick<BOMItem, 'itemType' | 'scenarioOverrides'> | null | undefined,
  family: string | null | undefined,
): RoutePickKey | null {
  if (!item) return null;
  if (isPartAssemblyItem(item)) return 'partAssemblyRoute';
  if (isMultiSpindleItem(item)) return 'multiSpindleRoute';
  if (isHydroformingItem(item)) return 'hydroformRoute';
  if (isRollFormingItem(item)) return 'rollFormCutOff';
  if (isMultiShotItem(item)) return 'multiShotRoute';
  if (isInsertMoldingItem(item)) return 'insertMoldingRoute';
  if (isAssemblyItem(item)) return 'assemblyRoute';
  if (isPcbItem(item)) return 'pcbRoute';
  return family ? (KEY_OF_FAMILY[family] ?? null) : null;
}
