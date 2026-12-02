import type { RouteResultDto } from '@/lib/api/hooks/useBOMItems';

// Which complete routes the Workflow Builder lets an engineer set: a machining machine, a casting or forging process, each one whole quote.
// (Molding has its own rule, molding-route-selectability.ts: the apply endpoint refuses a molding process the part cannot be made by.)
//
// Manual routing is the engineer's own choice (user decision 2026-12-02): a route the engine does not recommend, because the machine is
// not capable of the part or its catalog lacks an operation, can still be set. The apply endpoint takes it and writes what the route cannot
// make as "No Cost Feature" lines at zero (backend route-application.service.ts), so the quote says what is missing instead of refusing.
// Only a route with no operation priced cannot be set: there would be nothing to apply but zeros.

export interface CompleteRouteSelectability {
  selectable: boolean;
  /** Why it cannot be set, or what setting it means; null when there is nothing to say. */
  note: string | null;
}

type RouteForSelection = Pick<RouteResultDto, 'isFeasible' | 'processLines' | 'warnings' | 'capability' | 'compatibility'>;

/** Shown on a route that can be set although the engine does not recommend it. */
export const MANUAL_OVERRIDE_NOTE = 'Not recommended, but you can set it: what it cannot make is applied as not costed.';

export function completeRouteSelectability(route: RouteForSelection): CompleteRouteSelectability {
  if (route.processLines.length === 0) {
    // A route that is not feasible already shows why on its row; one that is feasible but unpriced (a router: no feed table) has only this note.
    const why = route.capability.warnings[0] ?? route.warnings[0] ?? 'no operation of it could be priced for this part';
    return { selectable: false, note: route.isFeasible ? `Not priced, so it cannot be set: ${why}` : 'Not priced, so it cannot be set.' };
  }
  const recommended = route.isFeasible && route.compatibility?.status !== 'incompatible';
  return { selectable: true, note: recommended ? null : MANUAL_OVERRIDE_NOTE };
}
